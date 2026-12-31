import fs from 'node:fs'
import path from 'node:path'
import {imageSize} from 'image-size'
import {isMap, isPair, isScalar, parseDocument} from 'yaml'
import type {Root} from 'mdast'
import {isContained} from './files.js'
import type {Edit, Issue, PlanContext} from './types.js'

interface Position {
  start: {offset: number}
  end: {offset: number}
}

interface NodeWithChildren {
  type: string
  children?: unknown[]
  position?: Position
  data?: {estree?: EstreeProgram}
  value?: string
}

interface JsxAttribute {
  type: string
  name?: string
  value?: unknown
  position?: Position
}

interface JsxElement extends NodeWithChildren {
  name?: string
  attributes?: JsxAttribute[]
}

interface EstreeStatement {
  type: string
  start: number
  end: number
  source?: {value: string}
  specifiers?: {type: string; local?: {name: string}}[]
}

interface EstreeProgram {
  body: EstreeStatement[]
}

const FRONTMATTER_IMAGE_PREFIX = '/assets/images/'
const NUMERIC_ATTRIBUTE_RE = /^(width|height)\s*=\s*(\{[^{}]*\}|"[^"]*"|'[^']*'|[^\s>]+)$/
const NUMERIC_VALUE_RE = /^\{?["']?([0-9][0-9_]*)["']?\}?$/
const VARIABLE_RE = /^[A-Za-z_$][\w$]*$/
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER)

function offsetsOf(position: Position | undefined): {start: number; end: number} | null {
  const start = position?.start.offset
  const end = position?.end.offset
  if (typeof start !== 'number' || typeof end !== 'number') return null
  return {start, end}
}

function walk(node: NodeWithChildren, visit: (node: NodeWithChildren) => void): void {
  visit(node)
  if (Array.isArray(node.children)) {
    for (const child of node.children) walk(child as NodeWithChildren, visit)
  }
}

/** Canonical decimal string for a safe integer, or null when not numeric or out of range. */
function parseNumeric(raw: string): string | null {
  const match = raw.trim().match(NUMERIC_VALUE_RE)
  if (!match) return null
  const value = BigInt(match[1].replace(/_/g, ''))
  if (value > MAX_SAFE) return null
  return value.toString()
}

/** Normalize a width/height attribute to braced integer form, if provable. */
function normalizeNumericAttribute(raw: string, key: string): string | null {
  const match = raw.match(NUMERIC_ATTRIBUTE_RE)
  if (!match || match[1] !== key) return null
  const numeric = parseNumeric(match[2])
  if (numeric === null) return null
  return `${key}={${numeric}}`
}

function resolveDimensions(
  srcAttr: JsxAttribute,
  imports: Map<string, string>,
  ctx: PlanContext,
  issues: Issue[],
): {width: number; height: number} | null {
  const name = path.basename(ctx.sourcePath)
  const warn = (): null => {
    issues.push({message: `${name}: cannot resolve image source for dimensions`, severity: 'warning'})
    return null
  }
  let value: string | null = null
  if (typeof srcAttr.value === 'string') {
    value = srcAttr.value
  } else if (
    srcAttr.value !== null &&
    typeof srcAttr.value === 'object' &&
    (srcAttr.value as {type?: string}).type === 'mdxJsxAttributeValueExpression'
  ) {
    const expression = (srcAttr.value as {value: string}).value.trim()
    if (imports.has(expression)) value = imports.get(expression) ?? null
    else if (!VARIABLE_RE.test(expression)) return warn()
    // A bare variable without a matching static import cannot be resolved.
  }
  if (value === null) return warn()
  // Remote, protocol-relative or unknown-scheme URLs are never resolved.
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(value) || value.startsWith('//')) return warn()
  let candidate: string
  if (value.startsWith('/')) candidate = path.resolve(ctx.root, `.${value}`)
  else if (value.startsWith('./') || value.startsWith('../'))
    candidate = path.resolve(path.dirname(ctx.sourcePath), value)
  else if (/^[\w.-]+$/.test(value)) candidate = path.resolve(ctx.assetsDir, value)
  // A true bare filename only: never strip subdirectories, aliases or any
  // other path components from the source value.
  else return warn()
  if (!isContained(candidate, ctx.root)) {
    issues.push({message: `${name}: image path escapes project root; ignored`, severity: 'error'})
    return null
  }
  if (!fs.existsSync(candidate)) {
    issues.push({message: `${name}: image file not found: ${candidate}`, severity: 'warning'})
    return null
  }
  try {
    const dimensions = imageSize(fs.readFileSync(candidate))
    if (!dimensions.width || !dimensions.height) {
      issues.push({message: `${name}: cannot read dimensions of ${candidate}`, severity: 'warning'})
      return null
    }
    return {width: dimensions.width, height: dimensions.height}
  } catch {
    issues.push({message: `${name}: cannot read dimensions of ${candidate}`, severity: 'warning'})
    return null
  }
}

/**
 * Plan byte-preserving edits from parser syntax nodes only:
 * - ESM import bindings come from ESTree ImportDeclaration nodes
 * - frontmatter image fields come from a real YAML AST with source ranges
 * - JSX repairs use mdast JSX element/attribute source spans
 * Anything else is copied byte for byte.
 */
export function planRepairs(
  tree: Root,
  source: string,
  ctx: PlanContext,
): {edits: Edit[]; issues: Issue[]; fatal?: string} {
  const edits: Edit[] = []
  const issues: Issue[] = []
  const imports = new Map<string, string>()
  const name = path.basename(ctx.sourcePath)
  const markdownOnly = ctx.sourcePath.endsWith('.md')
  let fatal: string | undefined

  walk(tree as unknown as NodeWithChildren, (node) => {
    if (fatal) return
    if (markdownOnly && node.type !== 'yaml') return

    if (node.type === 'mdxjsEsm') {
      const estree = node.data?.estree
      if (!estree) return
      for (const statement of estree.body) {
        if (statement.type !== 'ImportDeclaration') continue
        const sourceValue = statement.source?.value
        if (typeof sourceValue !== 'string') continue
        for (const specifier of statement.specifiers ?? []) {
          if (specifier.type === 'ImportDefaultSpecifier' && specifier.local?.name) {
            imports.set(specifier.local.name, sourceValue)
          }
        }
      }
      return
    }

    if (node.type === 'yaml') {
      if (!ctx.fixImagePrefix) return
      const offsets = offsetsOf(node.position)
      if (!offsets || typeof node.value !== 'string') return
      const lineEnd = source.indexOf('\n', offsets.start)
      if (lineEnd === -1) return
      const valueStart = lineEnd + 1 // after the opening --- delimiter line
      const yamlValue = node.value
      const document = parseDocument(yamlValue)
      if (document.errors.length > 0) {
        fatal = `${name}: invalid YAML frontmatter: ${document.errors[0].message}; file skipped`
        return
      }
      if (!isMap(document.contents)) return
      for (const pair of document.contents.items) {
        if (!isPair(pair)) continue
        const key = pair.key
        const value = pair.value
        if (!isScalar(key) || key.value !== 'image') continue
        if (!isScalar(value) || typeof value.value !== 'string') continue
        if (!value.value.startsWith(FRONTMATTER_IMAGE_PREFIX)) continue
        const range = value.range
        if (!range) continue
        const raw = yamlValue.slice(range[0], range[1])
        const prefixIndex = raw.indexOf(FRONTMATTER_IMAGE_PREFIX)
        if (prefixIndex === -1) continue
        const absolute = valueStart + range[0] + prefixIndex
        edits.push({
          start: absolute,
          end: absolute + FRONTMATTER_IMAGE_PREFIX.length,
          text: '/src/assets/images/',
        })
      }
      return
    }

    if (node.type !== 'mdxJsxTextElement' && node.type !== 'mdxJsxFlowElement') return
    const element = node as unknown as JsxElement
    const offsets = offsetsOf(element.position)
    if (!offsets) return

    // Flow elements do not expose selfClosing; detect it from the source span.
    const rawElement = source.slice(offsets.start, offsets.end)
    const selfClosing = rawElement.endsWith('/>')

    if (element.name === 'br') {
      const attributes = element.attributes ?? []
      const children = element.children ?? []
      if (!selfClosing && attributes.length === 0 && children.length === 0) {
        edits.push({start: offsets.start, end: offsets.end, text: '<br />'})
      }
      return
    }
    if (element.name !== 'Image') return
    if (!selfClosing) {
      issues.push({message: `${name}: non-self-closing <Image> tag; not repaired`, severity: 'warning'})
      return
    }

    const attributes = (element.attributes ?? []).filter((attr) => attr.type === 'mdxJsxAttribute')
    const byName = new Map(attributes.map((attr) => [attr.name, attr]))
    const srcAttr = byName.get('src')
    if (!srcAttr) {
      issues.push({message: `${name}: <Image> without 'src'; left unchanged`, severity: 'error'})
      return
    }
    if (!byName.has('alt')) {
      issues.push({message: `${name}: <Image> without 'alt'; left unchanged`, severity: 'error'})
      return
    }

    for (const key of ['width', 'height']) {
      const attr = byName.get(key)
      const attrOffsets = offsetsOf(attr?.position)
      if (!attr || !attrOffsets) continue
      const raw = source.slice(attrOffsets.start, attrOffsets.end)
      const attributeMatch = raw.match(NUMERIC_ATTRIBUTE_RE)
      if (!attributeMatch || attributeMatch[1] !== key) continue
      const numeric = parseNumeric(attributeMatch[2])
      if (numeric === null) {
        if (NUMERIC_VALUE_RE.test(attributeMatch[2].trim())) {
          issues.push({message: `${name}: out-of-range numeric attribute ${key}; left unchanged`, severity: 'warning'})
        }
        continue
      }
      const normalized = `${key}={${numeric}}`
      if (normalized !== raw) {
        edits.push({start: attrOffsets.start, end: attrOffsets.end, text: normalized})
      }
    }

    const missing = ['width', 'height'].filter((key) => !byName.has(key))
    if (missing.length > 0) {
      const hasSpread = (element.attributes ?? []).some((attr) => attr.type !== 'mdxJsxAttribute')
      if (hasSpread) {
        // A spread may override src/width/height: the effective image and its
        // dimensions are uncertain, so nothing is inserted.
        issues.push({
          message: `${name}: <Image> has spread attributes; effective dimensions uncertain; left unchanged`,
          severity: 'warning',
        })
        return
      }
      const dimensions = resolveDimensions(srcAttr, imports, ctx, issues)
      if (dimensions) {
        let insertAt = offsets.end - 2 // before '/>'
        while (
          insertAt > offsets.start &&
          (source[insertAt - 1] === ' ' || source[insertAt - 1] === '\t')
        ) {
          insertAt -= 1
        }
        const addition = missing
          .map((key) => ` ${key}={${key === 'width' ? dimensions.width : dimensions.height}}`)
          .join('')
        edits.push({start: insertAt, end: insertAt, text: addition})
      }
    }
  })

  return {edits, issues, fatal}
}
