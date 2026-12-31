import type {Edit} from './types.js'

/**
 * Byte-preserving patch application: edits are spliced into the original
 * source by character offsets. Overlapping edits are rejected instead of
 * being applied ambiguously.
 */
export function applyEdits(source: string, edits: Edit[]): string {
  const sorted = [...edits].sort((a, b) => b.start - a.start)
  let previousStart = source.length + 1
  for (const edit of sorted) {
    if (edit.end > previousStart) {
      throw new Error(`overlapping edits at ${edit.start}-${edit.end}`)
    }
    previousStart = edit.start
  }
  let result = source
  for (const edit of sorted) {
    result = result.slice(0, edit.start) + edit.text + result.slice(edit.end)
  }
  return result
}
