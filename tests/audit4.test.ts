import fs from 'node:fs'
import {describe, expect, it, vi} from 'vitest'
import {main} from '../src/cli.js'
import {errorsOf, project, repairText} from './helpers.js'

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

describe('fourth-round audit: ESM via ESTree only', () => {
  it('import lines inside a template literal are never deleted', () => {
    const text = 'export const demo = `\nimport T from "./t.js";\nimport T from "./t.js";\n`;\n'
    const result = repairText(text)
    expect(result.repaired).toBe(text)
    expect(errorsOf(result)).toHaveLength(0)
  })

  it('import lines inside an ESM comment are never deleted', () => {
    const text = 'export const demo = /* \nimport T from "./t.js";\nimport T from "./t.js";\n*/ 1;\n'
    const result = repairText(text)
    expect(result.repaired).toBe(text)
    expect(errorsOf(result)).toHaveLength(0)
  })

  it('duplicate recovery never deletes an import just because a line exists in documentation', () => {
    const text = '```js\nimport T from "./b.js";\n```\n\nimport T from "./a.js";\nimport T from "./b.js";\n\n<T />\n'
    fs.writeFileSync(project.source, text, 'utf8')
    const {code} = runCli([project.source, '--root', project.root, '--apply'])
    expect(code).toBe(1)
    expect(fs.readFileSync(project.source, 'utf8')).toBe(text)
  })

  it('non-identical duplicate import declarations skip the file with nonzero status', () => {
    const text = 'import T from "./a.js";\nimport T from "./b.js";\n'
    fs.writeFileSync(project.source, text, 'utf8')
    const {code} = runCli([project.source, '--root', project.root, '--apply'])
    expect(code).toBe(1)
    expect(fs.readFileSync(project.source, 'utf8')).toBe(text)
  })
})

describe('fourth-round audit: YAML via real YAML AST', () => {
  it('multiline quoted scalar containing image line is never rewritten', () => {
    const text = '---\ntext: "string\nimage: /assets/images/foo.png\ncontinued"\n---\n'
    fs.writeFileSync(project.source, text, 'utf8')
    const {code} = runCli([project.source, '--root', project.root, '--apply', '--fix-image-prefix'])
    expect(fs.readFileSync(project.source, 'utf8')).toBe(text)
    expect(code).toBe(1) // npm YAML reports errors -> uncertain, skipped nonzero
  })

  it('top-level image field is still repaired through the YAML AST', () => {
    const result = repairText('---\nimage: /assets/images/foo.png\n---\n', {fixImagePrefix: true})
    expect(result.repaired).toBe('---\nimage: /src/assets/images/foo.png\n---\n')
    expect(errorsOf(result)).toHaveLength(0)
  })

  it('unterminated frontmatter is skipped regardless of prefix flag', () => {
    const text = '---\nimage: /assets/images/foo.png\nText<br>\n'
    fs.writeFileSync(project.source, text, 'utf8')
    const {code} = runCli([project.source, '--root', project.root, '--apply'])
    expect(code).toBe(1)
    expect(fs.readFileSync(project.source, 'utf8')).toBe(text)
  })
})

describe('fourth-round audit: recovery scope, precision and encoding', () => {
  it('bare numeric attributes on non-Image elements are never rewritten', () => {
    const text = '<Widget width=32 height=20 />\n'
    fs.writeFileSync(project.source, text, 'utf8')
    const {code} = runCli([project.source, '--root', project.root, '--apply'])
    expect(code).toBe(1)
    expect(fs.readFileSync(project.source, 'utf8')).toBe(text)
  })

  it('out-of-range integers are never rounded', () => {
    const text = '<Image src="none.png" alt="x" width="9007199254740993" height={20} />\n'
    const result = repairText(text)
    expect(result.repaired).toBe(text)
    expect(result.repaired).not.toContain('9007199254740992')
    expect(result.issues.some((issue) => issue.message.includes('out-of-range'))).toBe(true)
  })

  it('invalid UTF-8 bytes are never replaced or rewritten', () => {
    const original = Buffer.from([0x45, 0x78, 0x61, 0x6d, 0x70, 0x6c, 0x65, 0x20, 0xff, 0x20, 0x3c, 0x62, 0x72, 0x3e, 0x0a])
    fs.writeFileSync(project.source, original)
    const {code} = runCli([project.source, '--root', project.root, '--apply'])
    expect(code).toBe(1)
    expect(fs.readFileSync(project.source)).toEqual(original)
  })
})
