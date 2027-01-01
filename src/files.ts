import fs from 'node:fs'
import path from 'node:path'

export function isContained(candidate: string, root: string): boolean {
  const real = (target: string): string => {
    try {
      return fs.realpathSync(target)
    } catch {
      return path.resolve(target)
    }
  }
  const relative = path.relative(real(root), real(candidate))
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

const strictUtf8 = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true})

export function readSource(filePath: string): string {
  // Strict UTF-8 decoding: invalid bytes throw instead of being replaced with
  // U+FFFD, so original bytes are never silently destroyed. CRLF and a missing
  // final newline are preserved exactly.
  return strictUtf8.decode(fs.readFileSync(filePath))
}

/** Atomic write in the same directory, preserving the original file mode. */
export function atomicWrite(filePath: string, content: string): void {
  const mode = fs.statSync(filePath).mode
  const temporary = path.join(
    path.dirname(filePath),
    `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`,
  )
  try {
    fs.writeFileSync(temporary, content, {encoding: 'utf8', mode})
    fs.chmodSync(temporary, mode)
    fs.renameSync(temporary, filePath)
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary)
  }
}

export function collectFiles(inputs: string[], includeMarkdown: boolean): {files: string[]; fatal: boolean} {
  const suffixes = includeMarkdown ? new Set(['.mdx', '.md']) : new Set(['.mdx'])
  const files: string[] = []
  const seen = new Set<string>()
  let fatal = false
  for (const input of inputs) {
    let candidates: string[]
    if (fs.existsSync(input) && fs.statSync(input).isDirectory()) {
      candidates = []
      const walk = (dir: string): void => {
        for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
          const full = path.join(dir, entry.name)
          if (entry.isDirectory()) walk(full)
          else if (entry.isFile()) candidates.push(full)
        }
      }
      walk(input)
      candidates.sort()
    } else if (fs.existsSync(input) && fs.statSync(input).isFile()) {
      candidates = [input]
    } else {
      console.error(`error: path not found: ${input}`)
      fatal = true
      continue
    }
    for (const candidate of candidates) {
      if (!suffixes.has(path.extname(candidate))) continue
      const key = path.resolve(candidate)
      if (!seen.has(key)) {
        seen.add(key)
        files.push(candidate)
      }
    }
  }
  return {files, fatal}
}
