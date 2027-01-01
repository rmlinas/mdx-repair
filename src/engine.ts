import type {Root} from 'mdast'
import {atomicWrite, readSource} from './files.js'
import {planRepairs} from './planner.js'
import {createMarkdownProcessor, createProcessor, MdxParseError, parseMdx} from './processor.js'
import {applyEdits} from './patch.js'
import {recoverLocalEdits} from './recovery.js'
import type {Issue, PlanContext, RepairResult} from './types.js'

const MAX_RECOVERY_STEPS = 50

export interface EngineOptions {
  root: string
  assetsDir: string
  fixImagePrefix: boolean
  apply: boolean
}

function skippedResult(filePath: string, original: string, issues: Issue[]): RepairResult {
  return {path: filePath, original, repaired: original, changed: false, written: false, skipped: true, issues}
}

/**
 * Process one file: parse (with parser-guided local recovery for malformed
 * input), plan AST-span edits, apply them byte-preserving, then reparse the
 * output. Any uncertainty leaves the original bytes untouched and produces
 * an error issue (nonzero check status).
 */
export function processFile(filePath: string, options: EngineOptions): RepairResult {
  const isMarkdown = filePath.endsWith('.md')
  const processor = isMarkdown ? createMarkdownProcessor() : createProcessor()
  let original: string
  try {
    original = readSource(filePath)
  } catch (error) {
    return skippedResult(filePath, '', [
      {
        message: `${filePath}: cannot read as strict UTF-8: ${(error as Error).message}; file skipped`,
        severity: 'error',
      },
    ])
  }

  if (original.startsWith('\uFEFF')) {
    return skippedResult(filePath, original, [
      {message: `${filePath}: BOM-prefixed documents are unsupported; file skipped`, severity: 'error'},
    ])
  }

  let working = original
  let tree: Root | null = null
  for (let step = 0; step < MAX_RECOVERY_STEPS; step++) {
    try {
      tree = parseMdx(processor, working)
      break
    } catch (error) {
      if (!(error instanceof MdxParseError)) throw error
      if (isMarkdown) {
        // .md bodies are verbatim CommonMark content; no MDX recovery applies.
        return {
          path: filePath,
          original,
          repaired: original,
          changed: false,
          written: false,
          skipped: false,
          issues: [{message: `${filePath}: parse note for Markdown file; body left unchanged`, severity: 'warning'}],
        }
      }
      const edits = recoverLocalEdits(working, error)
      if (!edits || edits.length === 0) {
        return skippedResult(filePath, original, [
          {message: `${filePath}: parse error: ${error.message}; file skipped`, severity: 'error'},
        ])
      }
      working = applyEdits(working, edits)
    }
  }
  if (!tree) {
    return skippedResult(filePath, original, [
      {message: `${filePath}: too many recovery steps; file skipped`, severity: 'error'},
    ])
  }

  // Frontmatter boundary is validated regardless of the opt-in prefix repair:
  // a document starting with --- must yield a real yaml node.
  const firstNewline = working.indexOf('\n')
  const firstLine = (firstNewline === -1 ? working : working.slice(0, firstNewline)).replace(/\r$/, '')
  const hasYaml = tree.children.some((node) => node.type === 'yaml')
  if (firstLine === '---' && !hasYaml) {
    return skippedResult(filePath, original, [
      {message: `${filePath}: unterminated frontmatter; file skipped`, severity: 'error'},
    ])
  }

  const context: PlanContext = {
    sourcePath: filePath,
    root: options.root,
    assetsDir: options.assetsDir,
    fixImagePrefix: options.fixImagePrefix,
  }
  const issues: Issue[] = []
  let plan: ReturnType<typeof planRepairs>
  try {
    plan = planRepairs(tree, working, context)
  } catch (error) {
    return skippedResult(filePath, original, [
      {message: `${filePath}: planning failed: ${(error as Error).message}; file skipped`, severity: 'error'},
    ])
  }
  issues.push(...plan.issues)
  if (plan.fatal) {
    return skippedResult(filePath, original, [...issues, {message: plan.fatal, severity: 'error'}])
  }

  let repaired: string
  try {
    repaired = applyEdits(working, plan.edits)
  } catch (error) {
    return skippedResult(filePath, original, [
      ...issues,
      {message: `${filePath}: ${(error as Error).message}; file skipped`, severity: 'error'},
    ])
  }

  if (repaired !== working) {
    try {
      parseMdx(processor, repaired) // re-syntax-check after repair
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return skippedResult(filePath, original, [
        ...issues,
        {message: `${filePath}: repaired output failed to parse: ${message}; file not written`, severity: 'error'},
      ])
    }
  }

  const changed = repaired !== original
  const hasErrors = issues.some((issue) => issue.severity === 'error')
  let written = false
  if (options.apply && changed && !hasErrors) {
    atomicWrite(filePath, repaired)
    written = true
  }
  return {path: filePath, original, repaired, changed, written, skipped: false, issues}
}
