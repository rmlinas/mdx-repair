import fs from 'node:fs'
import path from 'node:path'
import {describe, expect, it, vi} from 'vitest'
import {main} from '../src/cli.js'
import {errorsOf, makePng, project, repairText} from './helpers.js'

function runCli(args: string[]): {code: number; stdout: string; stderr: string} {
  const logs: string[] = []
  const errors: string[] = []
  const logSpy = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    logs.push(args.join(' '))
  })
  const errorSpy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    errors.push(args.join(' '))
  })
  try {
    const code = main(args)
    return {code, stdout: logs.join('\n'), stderr: errors.join('\n')}
  } finally {
    logSpy.mockRestore()
    errorSpy.mockRestore()
  }
}

describe('fifth-round audit: image dimension provenance', () => {
  it('a true bare filename still resolves from the assets dir', () => {
    fs.writeFileSync(path.join(project.assetsDir, 'hero.png'), makePng(640, 480))
    const result = repairText('<Image src="hero.png" alt="x" />\n', {apply: true})
    expect(result.repaired).toBe('<Image src="hero.png" alt="x" width={640} height={480} />\n')
    expect(errorsOf(result)).toHaveLength(0)
  })

  it('a subdirectory source never falls back to basename lookup', () => {
    fs.writeFileSync(path.join(project.assetsDir, 'hero.png'), makePng(640, 480))
    const text = '<Image src="nonexistent/hero.png" alt="x" />\n'
    const result = repairText(text, {apply: true})
    expect(result.repaired).toBe(text)
    expect(fs.readFileSync(project.source, 'utf8')).toBe(text)
    expect(result.issues.some((issue) => issue.severity === 'warning')).toBe(true)
  })

  it('two distinct assets: only the exact matching source is used', () => {
    fs.writeFileSync(path.join(project.assetsDir, 'hero.png'), makePng(640, 480))
    fs.writeFileSync(path.join(project.assetsDir, 'other.png'), makePng(800, 600))
    const missing = '<Image src="missing/other.png" alt="x" />\n'
    expect(repairText(missing, {apply: true}).repaired).toBe(missing)
    const exact = repairText('<Image src="other.png" alt="x" />\n', {apply: true, fileName: 'exact.mdx'})
    expect(exact.repaired).toBe('<Image src="other.png" alt="x" width={800} height={600} />\n')
  })

  it('remote and protocol-relative URLs are never resolved', () => {
    fs.writeFileSync(path.join(project.assetsDir, 'hero.png'), makePng(640, 480))
    for (const src of ['https://example.com/hero.png', '//cdn.example.com/hero.png', 'data:image/png;base64,x']) {
      const text = `<Image src="${src}" alt="x" />\n`
      expect(repairText(text, {apply: true, fileName: 'url.mdx'}).repaired).toBe(text)
    }
  })

  it('spread attributes leave dimensions unchanged', () => {
    fs.writeFileSync(path.join(project.assetsDir, 'hero.png'), makePng(640, 480))
    const text = '<Image src="hero.png" alt="x" {...props} />\n'
    const result = repairText(text, {apply: true})
    expect(result.repaired).toBe(text)
    expect(fs.readFileSync(project.source, 'utf8')).toBe(text)
    expect(result.issues.some((issue) => issue.severity === 'warning')).toBe(true)
  })
})

describe('fifth-round audit: provably identical duplicate top-level imports', () => {
  it('identical duplicates in one block are removed', () => {
    const text = 'import T from "./a.js";\nimport T from "./a.js";\n\nimport T from "./a.js";\n\n<T />\n'
    const result = repairText(text, {apply: true})
    expect(result.repaired).toBe('import T from "./a.js";\n\n<T />\n')
    expect(errorsOf(result)).toHaveLength(0)
  })

  it('identical duplicates across blank-line blocks are removed without double blanks', () => {
    const text = 'import T from "./a.js";\n\nimport T from "./a.js";\n\n<T />\n'
    const result = repairText(text, {apply: true})
    expect(result.repaired).toBe('import T from "./a.js";\n\n<T />\n')
    expect(errorsOf(result)).toHaveLength(0)
  })

  it('differing modules with the same binding skip nonzero and stay byte-identical', () => {
    const text = 'import T from "./a.js";\nimport T from "./b.js";\n\n<T />\n'
    const result = repairText(text, {apply: true})
    expect(result.repaired).toBe(text)
    expect(result.skipped).toBe(true)
    expect(errorsOf(result).length).toBeGreaterThan(0)
  })

  it('multiline identical import duplicates are removed', () => {
    const text = 'import {\n  T\n} from "./a.js";\nimport {\n  T\n} from "./a.js";\n\n<T />\n'
    const result = repairText(text, {apply: true})
    expect(result.repaired).toBe('import {\n  T\n} from "./a.js";\n\n<T />\n')
    expect(errorsOf(result)).toHaveLength(0)
  })

  it('comment lines between identical duplicates are preserved', () => {
    const text = 'import T from "./a.js";\n// import T from "./fake.js";\nimport T from "./a.js";\n\n<T />\n'
    const result = repairText(text, {apply: true})
    expect(result.repaired).toBe('import T from "./a.js";\n// import T from "./fake.js";\n\n<T />\n')
    expect(errorsOf(result)).toHaveLength(0)
  })

  it('CRLF duplicates are removed preserving CRLF bytes', () => {
    const text = 'import T from "./a.js";\r\nimport T from "./a.js";\r\n\r\n<T />\r\n'
    const result = repairText(text, {apply: true})
    expect(result.repaired).toBe('import T from "./a.js";\r\n\r\n<T />\r\n')
    expect(errorsOf(result)).toHaveLength(0)
  })

  it('real-world pattern: repeated import block after an astro:assets import', () => {
    const text =
      'import A from "./a.js";\nimport B from "./b.js";\n\nimport { Image } from "astro:assets";\nimport A from "./a.js";\nimport B from "./b.js";\n\n<Image src="hero.png" alt="x" />\n'
    const result = repairText(text, {apply: true})
    expect(result.repaired).toBe(
      'import A from "./a.js";\nimport B from "./b.js";\n\nimport { Image } from "astro:assets";\n\n<Image src="hero.png" alt="x" />\n',
    )
    expect(errorsOf(result)).toHaveLength(0)
  })

  it('CLI repairs a corpus-like file with twelve extra identical lines', () => {
    const repeated = Array.from({length: 13}, () => 'import T from "./a.js";').join('\n')
    const text = `${repeated}\n\n<T />\n`
    fs.writeFileSync(project.source, text, 'utf8')
    const {code} = runCli([project.source, '--root', project.root, '--apply'])
    expect(code).toBe(0)
    expect(fs.readFileSync(project.source, 'utf8')).toBe('import T from "./a.js";\n\n<T />\n')
  })
})
