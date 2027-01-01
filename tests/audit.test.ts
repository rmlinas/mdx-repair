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

describe('second-round audit fixtures (byte-identical or explicit nonzero)', () => {
  it('blockquoted tilde fence stays unchanged', () => {
    const result = repairText('> ~~~html\n> <br>\n> ~~~\n')
    expect(result.repaired).toBe('> ~~~html\n> <br>\n> ~~~\n')
    expect(errorsOf(result)).toHaveLength(0)
  })

  it('regex braces expression stays unchanged', () => {
    const text = '{ /}/.test("<br>") ? "x" : "y" }\n'
    expect(repairText(text).repaired).toBe(text)
  })

  it('JS comment braces expression stays unchanged', () => {
    const text = '{ /* } <br> */ 42 }\n'
    expect(repairText(text).repaired).toBe(text)
  })

  it('multiline export string stays unchanged', () => {
    const text = 'export const x =\n  "<br>";\n'
    const result = repairText(text)
    expect(result.repaired).toBe(text)
    expect(errorsOf(result)).toHaveLength(0)
  })

  it('escaped tag open stays unchanged', () => {
    expect(repairText('\\<br>\n').repaired).toBe('\\<br>\n')
  })

  it('unterminated frontmatter is never rewritten even with prefix flag', () => {
    const text = '---\nimage: /assets/images/foo.png\n'
    const result = repairText(text, {fixImagePrefix: true})
    expect(result.repaired).toBe(text)
    expect(errorsOf(result).length).toBeGreaterThan(0)
  })
})

describe('third-round audit CLI acceptance fixtures', () => {
  it('list-contained code fence: apply exits 0 with byte-identical content', () => {
    const text = '- Example:\n\n    ~~~html\n    <br>\n    ~~~\n'
    fs.writeFileSync(project.source, text, 'utf8')
    const {code} = runCli([project.source, '--root', project.root, '--apply'])
    expect(code).toBe(0)
    expect(fs.readFileSync(project.source, 'utf8')).toBe(text)
  })

  it('YAML literal scalar containing --- stays unchanged', () => {
    const text = '---\nbody: |\n  ---\n  <br>\n---\n'
    fs.writeFileSync(project.source, text, 'utf8')
    const {code} = runCli([project.source, '--root', project.root, '--apply', '--fix-image-prefix'])
    expect(code).toBe(0)
    expect(fs.readFileSync(project.source, 'utf8')).toBe(text)
  })

  it('multi-line JS comment in export stays unchanged', () => {
    const text = 'export const x = /* ;\n<br>\n*/ 1;\n'
    fs.writeFileSync(project.source, text, 'utf8')
    const {code} = runCli([project.source, '--root', project.root, '--apply'])
    expect(code).toBe(0)
    expect(fs.readFileSync(project.source, 'utf8')).toBe(text)
  })

  it('namespaced attribute is never rewritten', () => {
    const text = '<Image src="x.png" alt="x" ns:width="32" height={20} />\n'
    fs.writeFileSync(project.source, text, 'utf8')
    const {code} = runCli([project.source, '--root', project.root, '--apply'])
    expect(code).toBe(0)
    expect(fs.readFileSync(project.source, 'utf8')).toBe(text)
  })

  it('valid adjacent repair still works when context is known', () => {
    const text = '- Example:\n\n    ~~~html\n    <br>\n    ~~~\n\nReal<br> text\n'
    fs.writeFileSync(project.source, text, 'utf8')
    const {code} = runCli([project.source, '--root', project.root, '--apply'])
    expect(code).toBe(0)
    expect(fs.readFileSync(project.source, 'utf8')).toBe(
      '- Example:\n\n    ~~~html\n    <br>\n    ~~~\n\nReal<br /> text\n',
    )
  })

  it('unterminated frontmatter exits nonzero and does not write', () => {
    const text = '---\nimage: /assets/images/foo.png\n'
    fs.writeFileSync(project.source, text, 'utf8')
    const {code} = runCli([project.source, '--root', project.root, '--apply', '--fix-image-prefix'])
    expect(code).toBe(1)
    expect(fs.readFileSync(project.source, 'utf8')).toBe(text)
  })
})

describe('CLI behavior', () => {
  it('dry-run default does not write and reports a diff', () => {
    fs.writeFileSync(project.source, 'first<br>second\n', 'utf8')
    const {code, stdout} = runCli([project.source, '--root', project.root])
    expect(code).toBe(1)
    expect(fs.readFileSync(project.source, 'utf8')).toBe('first<br>second\n')
    expect(stdout).toContain('+first<br />second')
    expect(stdout).toContain('dry-run')
  })

  it('clean file exits zero', () => {
    fs.writeFileSync(project.source, 'first<br />second\n', 'utf8')
    const {code, stdout} = runCli([project.source, '--root', project.root])
    expect(code).toBe(0)
    expect(stdout).toContain('no changes needed')
  })

  it('apply writes and second run is clean', () => {
    fs.writeFileSync(project.source, 'first<br>second\n', 'utf8')
    expect(runCli([project.source, '--root', project.root, '--apply']).code).toBe(0)
    expect(fs.readFileSync(project.source, 'utf8')).toBe('first<br />second\n')
    expect(runCli([project.source, '--root', project.root]).code).toBe(0)
  })

  it('apply leaves no temporary files', () => {
    fs.writeFileSync(project.source, 'first<br>second\n', 'utf8')
    runCli([project.source, '--root', project.root, '--apply'])
    const leftovers = fs.readdirSync(project.root).filter((name) => name !== 'src')
    expect(leftovers).toEqual([])
  })

  it('directory recursion scans mdx only by default', () => {
    const nested = `${project.root}/nested`
    fs.mkdirSync(nested, {recursive: true})
    fs.writeFileSync(`${project.root}/a.mdx`, 'a<br>\n', 'utf8')
    fs.writeFileSync(`${nested}/b.mdx`, 'b<br>\n', 'utf8')
    fs.writeFileSync(`${nested}/c.md`, 'c<br>\n', 'utf8')
    expect(runCli([project.root, '--root', project.root, '--apply']).code).toBe(0)
    expect(fs.readFileSync(`${project.root}/a.mdx`, 'utf8')).toBe('a<br />\n')
    expect(fs.readFileSync(`${nested}/b.mdx`, 'utf8')).toBe('b<br />\n')
    expect(fs.readFileSync(`${nested}/c.md`, 'utf8')).toBe('c<br>\n')
  })

  it('fix-image-prefix includes markdown files', () => {
    const content = '---\nimage: /assets/images/a.png\n---\n\nBody\n'
    fs.writeFileSync(`${project.root}/post.md`, content, 'utf8')
    expect(runCli([project.root, '--root', project.root, '--fix-image-prefix', '--apply']).code).toBe(0)
    expect(fs.readFileSync(`${project.root}/post.md`, 'utf8')).toContain('/src/assets/images/a.png')
  })

  it('file outside root is rejected without writes', () => {
    const outside = `${project.root}-outside.mdx`
    fs.writeFileSync(outside, 'Text<br>\n', 'utf8')
    const {code, stderr} = runCli([outside, '--root', project.root, '--apply'])
    expect(code).toBe(1)
    expect(stderr).toContain('outside project root')
    expect(fs.readFileSync(outside, 'utf8')).toBe('Text<br>\n')
    fs.rmSync(outside, {force: true})
  })

  it('symlink escape is rejected', () => {
    const outside = `${project.root}-outside.mdx`
    fs.writeFileSync(outside, 'Text<br>\n', 'utf8')
    const link = `${project.root}/link.mdx`
    try {
      fs.symlinkSync(outside, link)
    } catch {
      return
    }
    const {code} = runCli([link, '--root', project.root, '--apply'])
    expect(code).toBe(1)
    expect(fs.readFileSync(outside, 'utf8')).toBe('Text<br>\n')
    fs.rmSync(outside, {force: true})
  })

  it('missing path is fatal', () => {
    const {code, stderr} = runCli([`${project.root}/missing.mdx`, '--root', project.root])
    expect(code).toBe(2)
    expect(stderr).toContain('not found')
  })

  it('no matching files is fatal', () => {
    fs.writeFileSync(`${project.root}/notes.txt`, 'hello', 'utf8')
    const {code, stderr} = runCli([project.root, '--root', project.root])
    expect(code).toBe(2)
    expect(stderr).toContain('no .mdx files')
  })

  it('invalid root is fatal', () => {
    fs.writeFileSync(project.source, 'Text<br>\n', 'utf8')
    expect(runCli([project.source, '--root', `${project.root}/nope`]).code).toBe(2)
  })

  it('no arguments exits 2', () => {
    expect(runCli([]).code).toBe(2)
  })

  it('repair error reports and exits 1 without writing', () => {
    const text = '<Image src={img} width={1} />\n'
    fs.writeFileSync(project.source, text, 'utf8')
    const {code, stderr} = runCli([project.source, '--root', project.root])
    expect(code).toBe(1)
    expect(stderr).toContain('alt')
    expect(fs.readFileSync(project.source, 'utf8')).toBe(text)
  })

  it('fail closed per file: error file unchanged, valid file applied', () => {
    const bad = `${project.root}/bad.mdx`
    const good = `${project.root}/good.mdx`
    fs.writeFileSync(bad, '<Image src={img} width={1} />\nText<br>\n', 'utf8')
    fs.writeFileSync(good, 'Good<br>\n', 'utf8')
    const {code, stdout} = runCli([bad, good, '--root', project.root, '--apply'])
    expect(code).toBe(1)
    expect(fs.readFileSync(bad, 'utf8')).toBe('<Image src={img} width={1} />\nText<br>\n')
    expect(fs.readFileSync(good, 'utf8')).toBe('Good<br />\n')
    expect(stdout).toContain('not modified')
  })
})
