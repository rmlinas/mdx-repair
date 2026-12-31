import {parse as acornParse} from 'acorn'
import {parse as acornLooseParse} from 'acorn-loose'
import type {MdxParseError} from './processor.js'
import type {Edit} from './types.js'

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER)

const DUPLICATE_BINDING_RE = /^Identifier '([^']+)' has already been declared/
const ALLOWED_ESM_TYPES = new Set([
  'ImportDeclaration',
  'ExportNamedDeclaration',
  'ExportDefaultDeclaration',
  'ExportAllDeclaration',
])

interface LooseNode {
  type: string
  start: number
  end: number
  specifiers?: {local?: {name: string}}[]
}

interface LooseRegion {
  text: string
  body: LooseNode[]
}

function lineStartsOf(source: string): number[] {
  const starts = [0]
  for (let index = 0; index < source.length; index++) {
    if (source[index] === '\n') starts.push(index + 1)
  }
  return starts
}

function lineIndexOfOffset(starts: number[], offset: number): number {
  let low = 0
  let high = starts.length - 1
  while (low < high) {
    const mid = (low + high + 1) >> 1
    if (starts[mid] <= offset) low = mid
    else high = mid - 1
  }
  return low
}

/**
 * Parse a line range with acorn-loose. Valid only when the range is a
 * non-empty sequence of import/export declarations (blank lines and
 * comments included); anything else — markdown, frontmatter, fenced code,
 * JSX, partial statements — is rejected.
 */
function looseRegion(source: string, starts: number[], lo: number, hi: number): LooseRegion | null {
  const end = hi + 1 < starts.length ? starts[hi + 1] - 1 : source.length
  const text = source.slice(starts[lo], end)
  try {
    const loose = acornLooseParse(text, {ecmaVersion: 'latest', sourceType: 'module'}) as unknown as {
      body: LooseNode[]
    }
    if (!Array.isArray(loose.body) || loose.body.length === 0) return null
    if (!loose.body.every((node) => ALLOWED_ESM_TYPES.has(node.type))) return null
    return {text, body: loose.body}
  } catch {
    return null
  }
}

function startOfLine(source: string, offset: number): number {
  if (offset <= 0) return 0
  const index = source.lastIndexOf('\n', offset - 1)
  return index === -1 ? 0 : index + 1
}

function endOfLine(source: string, offset: number): number {
  const index = source.indexOf('\n', offset)
  return index === -1 ? source.length : index
}

function isBlankLine(text: string): boolean {
  return /^[ \t]*\r?$/.test(text)
}

/**
 * Narrow recovery for Acorn "Identifier ... has already been declared"
 * errors: only provably identical *actual top-level imports* are removed.
 *
 * The parser error proves the flagged position is real top-level ESM code
 * (Acorn only validates genuine ESM blocks, never comments, strings or
 * fenced code). A region around the error line is grown until acorn-loose
 * sees only import/export declarations, then expanded maximally while it
 * stays valid: blank lines and further ESM blocks are included, while
 * markdown, frontmatter, fenced code and other content stop the expansion.
 * Strict verification below is the final guard. Recovery proceeds only when:
 * - every top-level statement in the region is an import/export declaration;
 * - every binding declared by more than one import declaration has ALL of
 *   those declarations byte-identical (same module and bindings);
 * - the error position lies inside a later duplicate of the reported binding;
 * - strict Acorn successfully parses the region with all exact duplicates
 *   removed, leaving every duplicated binding exactly once with its original
 *   text.
 * Any anomaly returns null and the file is left untouched with a nonzero exit.
 */
function duplicateImportEdits(source: string, error: MdxParseError): Edit[] | null {
  if (error.ruleId !== 'acorn' || !error.causeMessage) return null
  const match = error.causeMessage.match(DUPLICATE_BINDING_RE)
  if (!match) return null
  const binding = match[1]
  const errorOffset = error.causePos
  if (typeof errorOffset !== 'number' || errorOffset < 0 || errorOffset > source.length) return null

  // Breadth-first search for the smallest valid region containing the error
  // line (a multiline statement may need several lines together).
  const starts = lineStartsOf(source)
  const errorLine = lineIndexOfOffset(starts, errorOffset)
  const queue: Array<[number, number]> = [[errorLine, errorLine]]
  const visited = new Set<string>([`${errorLine},${errorLine}`])
  let region: LooseRegion | null = null
  let lo = errorLine
  let hi = errorLine
  for (let iterations = 0; queue.length > 0 && iterations < 2000; iterations++) {
    const [l, h] = queue.shift() as [number, number]
    const candidate = looseRegion(source, starts, l, h)
    if (candidate !== null) {
      region = candidate
      lo = l
      hi = h
      break
    }
    if (l > 0 && !visited.has(`${l - 1},${h}`)) {
      visited.add(`${l - 1},${h}`)
      queue.push([l - 1, h])
    }
    if (h < starts.length - 1 && !visited.has(`${l},${h + 1}`)) {
      visited.add(`${l},${h + 1}`)
      queue.push([l, h + 1])
    }
  }
  if (region === null) return null
  // Expand maximally; when a single line cannot be added because it belongs
  // to a multiline statement, jump over the whole fragment in one step.
  let expanded = true
  while (expanded) {
    expanded = false
    for (let k = 1; k <= 50 && lo - k >= 0; k++) {
      const candidate = looseRegion(source, starts, lo - k, hi)
      if (candidate !== null) {
        lo -= k
        region = candidate
        expanded = true
        break
      }
    }
    for (let k = 1; k <= 50 && hi + k < starts.length; k++) {
      const candidate = looseRegion(source, starts, lo, hi + k)
      if (candidate !== null) {
        hi += k
        region = candidate
        expanded = true
        break
      }
    }
  }
  const regionStart = starts[lo]
  const regionText = region.text
  const body = region.body

  interface ImportInfo {
    start: number
    end: number
    text: string
    names: string[]
  }
  const imports: ImportInfo[] = []
  for (const node of body) {
    if (node.type !== 'ImportDeclaration') continue
    imports.push({
      start: regionStart + node.start,
      end: regionStart + node.end,
      text: source.slice(regionStart + node.start, regionStart + node.end),
      names: (node.specifiers ?? [])
        .map((specifier) => specifier.local?.name)
        .filter((name): name is string => Boolean(name)),
    })
  }
  const byBinding = new Map<string, ImportInfo[]>()
  for (const imp of imports) {
    for (const name of imp.names) {
      const group = byBinding.get(name) ?? []
      group.push(imp)
      byBinding.set(name, group)
    }
  }
  // Every duplicated binding must consist of byte-identical declarations
  // (same module and bindings); anything differing is never rewritten.
  const removalMap = new Map<number, ImportInfo>()
  for (const group of byBinding.values()) {
    if (group.length < 2) continue
    const first = group[0]
    for (const other of group.slice(1)) {
      if (other.text !== first.text) return null
      removalMap.set(other.start, other)
    }
  }
  const reported = byBinding.get(binding) ?? []
  const reportedRemovals = reported.filter((imp) => removalMap.has(imp.start))
  if (reported.length < 2 || reportedRemovals.length === 0) return null
  if (!reportedRemovals.some((imp) => errorOffset >= imp.start && errorOffset <= imp.end)) return null
  const removals = [...removalMap.values()]

  // Strict verification: with all exact duplicates removed, the region must
  // parse as a valid module and every duplicated binding must remain exactly
  // once with its original text.
  let reduced = regionText
  const relative = removals
    .map((imp) => ({start: imp.start - regionStart, end: imp.end - regionStart}))
    .sort((a, b) => b.start - a.start)
  for (const span of relative) reduced = reduced.slice(0, span.start) + reduced.slice(span.end)
  try {
    const strict = acornParse(reduced, {ecmaVersion: 'latest', sourceType: 'module'}) as unknown as {
      body: LooseNode[]
    }
    if (!strict.body.every((node) => ALLOWED_ESM_TYPES.has(node.type))) return null
    const strictByBinding = new Map<string, string[]>()
    for (const node of strict.body) {
      if (node.type !== 'ImportDeclaration') continue
      const text = reduced.slice(node.start, node.end)
      for (const specifier of node.specifiers ?? []) {
        const name = specifier.local?.name
        if (!name) continue
        const texts = strictByBinding.get(name) ?? []
        texts.push(text)
        strictByBinding.set(name, texts)
      }
    }
    for (const [name, group] of byBinding) {
      if (group.length < 2) continue
      const remaining = strictByBinding.get(name) ?? []
      if (remaining.length !== 1 || remaining[0] !== group[0].text) return null
    }
  } catch {
    return null
  }

  const edits: Edit[] = []
  for (const candidate of removals) {
    let {start, end} = candidate
    const atLineStart = start === startOfLine(source, start)
    const previousBlank =
      atLineStart && start > 0 && isBlankLine(source.slice(startOfLine(source, start - 1), start - 1))
    const lineEnd = endOfLine(source, end)
    const nextBlank =
      lineEnd >= source.length || isBlankLine(source.slice(lineEnd + 1, endOfLine(source, lineEnd + 1)))
    let consumedFollowingBreak = false
    if (source.startsWith('\r\n', end)) {
      end += 2
      consumedFollowingBreak = true
    } else if (source[end] === '\n') {
      end += 1
      consumedFollowingBreak = true
    }
    if (!consumedFollowingBreak) {
      // Statement at end of file or before EOF: remove the preceding break.
      if (start === 0 || source[start - 1] !== '\n') return null
      start -= 1
      if (source[start - 1] === '\r') start -= 1
    } else if (previousBlank && nextBlank && atLineStart && start > 0 && source[start - 1] === '\n') {
      // Isolated between blank lines: also drop one surrounding blank line
      // so the repair does not leave a double blank line behind.
      start -= 1
      if (source[start - 1] === '\r') start -= 1
    }
    edits.push({start, end, text: ''})
  }
  return edits
}

function offsetFromLineColumn(source: string, line: number, column: number): number | null {
  let currentLine = 1
  let lineStart = 0
  for (let index = 0; index < source.length; index++) {
    if (currentLine === line) break
    if (source[index] === '\n') {
      currentLine += 1
      lineStart = index + 1
    }
  }
  if (currentLine !== line) return null
  const offset = lineStart + column - 1
  return offset <= source.length ? offset : null
}

/**
 * Design the recovery path for malformed input: only coherent, local,
 * provable repairs at parser-reported positions, each verified by reparsing
 * in the engine. Anything else returns null and the file is left untouched
 * with a nonzero exit.
 *
 * Supported local repairs, both restricted to the tool's Image scope:
 * - an unclosed simple `<br>` tag -> `<br />`
 * - a bare numeric width/height attribute value on an actual <Image> element
 *   -> braced safe integer
 */
export function recoverLocalEdit(source: string, error: MdxParseError): Edit | null {
  const spanMatch = error.message.match(/\((\d+):(\d+)-(\d+):(\d+)\)/)
  if (spanMatch) {
    const start = offsetFromLineColumn(source, Number(spanMatch[1]), Number(spanMatch[2]))
    const end = offsetFromLineColumn(source, Number(spanMatch[3]), Number(spanMatch[4]))
    if (start !== null && end !== null && start < end) {
      if (/^<br\s*>$/.test(source.slice(start, end))) return {start, end, text: '<br />'}
      return null
    }
  }

  if (error.line !== undefined && error.column !== undefined) {
    const offset = offsetFromLineColumn(source, error.line, error.column)
    if (offset === null || offset >= source.length) return null
    const attribute = source.slice(0, offset).match(/([A-Za-z_][\w:.-]*)\s*=\s*$/)
    if (!attribute || attribute.index === undefined) return null
    const name = attribute[1]
    if (name !== 'width' && name !== 'height') return null

    // The attribute must belong to an actual <Image> element, not any tag.
    const tagStart = source.lastIndexOf('<', attribute.index)
    if (tagStart === -1) return null
    const between = source.slice(tagStart, attribute.index)
    if (between.includes('>')) return null
    const tagMatch = between.match(/^<([A-Za-z][\w.-]*)/)
    if (!tagMatch || tagMatch[1] !== 'Image') return null

    const valueMatch = source.slice(offset).match(/^[0-9][0-9_]*/)
    if (!valueMatch) return null
    const value = valueMatch[0]
    const after = source[offset + value.length]
    if (after !== undefined && !/[\s/>]/.test(after)) return null
    const numeric = BigInt(value.replace(/_/g, ''))
    if (numeric > MAX_SAFE) return null
    return {start: offset, end: offset + value.length, text: `{${numeric.toString()}}`}
  }

  return null
}

/**
 * Recovery entry point for the engine: returns all edits for one parser
 * error, or null when no provable local repair exists.
 */
export function recoverLocalEdits(source: string, error: MdxParseError): Edit[] | null {
  const duplicateEdits = duplicateImportEdits(source, error)
  if (duplicateEdits) return duplicateEdits
  const edit = recoverLocalEdit(source, error)
  return edit ? [edit] : null
}
