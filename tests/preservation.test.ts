import fs from 'node:fs'
import {describe, expect, it} from 'vitest'
import {errorsOf, project, repairText} from './helpers.js'

describe('protected syntax stays byte-identical', () => {
  it('fenced HTML block unchanged while normal text is repaired', () => {
    const text = 'Some text.\n\n```html\n<br>\n<Image src="x.png" alt="x" width="12" height="13" />\n```\n\nAfter<br>\n'
    const result = repairText(text)
    expect(result.repaired).toBe('Some text.\n\n```html\n<br>\n<Image src="x.png" alt="x" width="12" height="13" />\n```\n\nAfter<br />\n')
  })

  it('code fence inside a list item stays untouched', () => {
    const text = '- Example:\n\n    ~~~html\n    <br>\n    ~~~\n'
    const result = repairText(text)
    expect(result.repaired).toBe(text)
    expect(errorsOf(result)).toHaveLength(0)
  })

  it('inline code unchanged', () => {
    expect(repairText('Type `<br>` to insert a break.\n').repaired).toBe('Type `<br>` to insert a break.\n')
  })

  it('JS string in export unchanged', () => {
    expect(repairText('export const html = "<br>";\n').repaired).toBe('export const html = "<br>";\n')
  })

  it('frontmatter string unchanged, with and without prefix repair', () => {
    const text = '---\ntitle: "Example <br> tag"\n---\n\nBody\n'
    expect(repairText(text).repaired).toBe(text)
    expect(repairText(text, {fixImagePrefix: true}).repaired).toBe(text)
  })

  it('fenced JS duplicate imports unchanged', () => {
    const text = '```js\nimport A from "./a.js";\nimport A from "./a.js";\n```\n'
    expect(repairText(text).repaired).toBe(text)
  })

  it('non-identical duplicate imports skip the file and fences stay unchanged', () => {
    const text = 'import A from "./a.js";\nimport A from "./b.js";\n\n```js\nimport A from "./a.js";\nimport A from "./a.js";\n```\n\nText<br>\n'
    const result = repairText(text)
    expect(result.repaired).toBe(text)
    expect(errorsOf(result).length).toBeGreaterThan(0)
  })

  it('component attribute unchanged', () => {
    expect(repairText('<Note text="Example <br>" />\n').repaired).toBe('<Note text="Example <br>" />\n')
  })

  it('HTML comment unchanged', () => {
    const text = '<!-- <br> <Image src="x" alt="y" /> -->\n'
    expect(repairText(text).repaired).toBe(text)
  })

  it('MDX expression unchanged and clean', () => {
    const result = repairText('{foo("<br>")}\n')
    expect(result.repaired).toBe('{foo("<br>")}\n')
    expect(errorsOf(result)).toHaveLength(0)
  })

  it('repeated lines preserved', () => {
    const text = '<hr />\n<hr />\n<hr />\n\n\n\ntext\n'
    expect(repairText(text).repaired).toBe(text)
  })

  it('non-import lines never deduplicated', () => {
    const text = 'const x = 1;\nconst x = 1;\n'
    expect(repairText(text).repaired).toBe(text)
  })

  it('prose import lines are a syntax error and skip the file', () => {
    const text = 'import this illustration\n\nimport this illustration\n'
    const result = repairText(text)
    expect(result.repaired).toBe(text)
    expect(errorsOf(result).length).toBeGreaterThan(0)
  })

  it('frontmatter untouched by default', () => {
    const text = '---\nlayout: src/layouts/Base.astro\nimage: /assets/images/a.png\n---\n\nBody\n'
    expect(repairText(text).repaired).toBe(text)
  })
})

describe('byte preservation', () => {
  it('CRLF preserved on apply', () => {
    fs.writeFileSync(project.source, Buffer.from('Hello<br>\r\nWorld\r\n'))
    const result = repairText('Hello<br>\r\nWorld\r\n', {apply: true})
    expect(result.changed).toBe(true)
    expect(fs.readFileSync(project.source)).toEqual(Buffer.from('Hello<br />\r\nWorld\r\n'))
  })

  it('dry-run does not write and matches apply bytes', () => {
    fs.writeFileSync(project.source, Buffer.from('Hello<br>\r\nWorld\r\n'))
    const dry = repairText('Hello<br>\r\nWorld\r\n')
    expect(fs.readFileSync(project.source)).toEqual(Buffer.from('Hello<br>\r\nWorld\r\n'))
    expect(dry.repaired).toBe('Hello<br />\r\nWorld\r\n')
    repairText('Hello<br>\r\nWorld\r\n', {apply: true})
    expect(fs.readFileSync(project.source)).toEqual(Buffer.from(dry.repaired, 'utf8'))
  })

  it('missing final newline preserved', () => {
    fs.writeFileSync(project.source, Buffer.from('Hello<br>'))
    repairText('Hello<br>', {apply: true})
    expect(fs.readFileSync(project.source)).toEqual(Buffer.from('Hello<br />'))
  })

  it('mixed line endings preserved', () => {
    fs.writeFileSync(project.source, Buffer.from('a<br>\r\nb<br>\n'))
    repairText('a<br>\r\nb<br>\n', {apply: true})
    expect(fs.readFileSync(project.source)).toEqual(Buffer.from('a<br />\r\nb<br />\n'))
  })
})

describe('Markdown scope', () => {
  it('markdown gets only the opt-in prefix repair, body verbatim', () => {
    const text = '---\nimage: /assets/images/a.png\n---\n\nUse `<br>` inline and <br> actual.\n'
    const result = repairText(text, {fixImagePrefix: true, fileName: 'page.md'})
    expect(result.repaired).toBe('---\nimage: /src/assets/images/a.png\n---\n\nUse `<br>` inline and <br> actual.\n')
  })

  it('markdown without flag is untouched', () => {
    const text = '---\nimage: /assets/images/a.png\n---\n\nText<br>\n'
    expect(repairText(text, {fileName: 'page.md'}).repaired).toBe(text)
  })
})

describe('uncertain input handling', () => {
  it('BOM-prefixed document is skipped with error', () => {
    const result = repairText('\uFEFF---\ntitle: "Example <br> tag"\n---\n')
    expect(result.repaired).toBe('\uFEFF---\ntitle: "Example <br> tag"\n---\n')
    expect(errorsOf(result).length).toBeGreaterThan(0)
  })

  it('unterminated frontmatter with prefix repair is skipped with error', () => {
    const text = '---\nimage: /assets/images/foo.png\n'
    const result = repairText(text, {fixImagePrefix: true})
    expect(result.repaired).toBe(text)
    expect(errorsOf(result).some((issue) => issue.message.includes('unterminated frontmatter'))).toBe(true)
  })

  it('unterminated frontmatter is skipped regardless of prefix flag', () => {
    const text = '---\ntitle: x\n\nBody<br>\n'
    const result = repairText(text)
    expect(result.repaired).toBe(text)
    expect(errorsOf(result).some((issue) => issue.message.includes('unterminated frontmatter'))).toBe(true)
  })

  it('unterminated fence is valid CommonMark code and stays unchanged', () => {
    const text = '```js\ncode<br>\n'
    expect(repairText(text).repaired).toBe(text)
  })

  it('unterminated HTML comment stays unchanged', () => {
    expect(repairText('<!-- <br>\n').repaired).toBe('<!-- <br>\n')
  })

  it('unterminated MDX expression is skipped with error', () => {
    const result = repairText('Text {foo("<br>"\n')
    expect(result.repaired).toBe('Text {foo("<br>"\n')
    expect(errorsOf(result).length).toBeGreaterThan(0)
  })

  it('escaped tag open stays unchanged', () => {
    expect(repairText('\\<br>\n').repaired).toBe('\\<br>\n')
  })

  it('template literal containing fence-like lines stays unchanged', () => {
    const text = 'export const tpl = `\n```\n<br>\n```\n`;\n'
    const result = repairText(text)
    expect(result.repaired).toBe(text)
    expect(errorsOf(result)).toHaveLength(0)
  })
})

describe('YAML frontmatter fields', () => {
  it('literal block scalar content is never rewritten', () => {
    const text = '---\nbody: |\n  ---\n  <br>\n  image: /assets/images/foo.png\n---\n'
    const result = repairText(text, {fixImagePrefix: true})
    expect(result.repaired).toBe(text)
    expect(errorsOf(result)).toHaveLength(0)
  })

  it('top-level image field is still repaired', () => {
    const result = repairText('---\nimage: /assets/images/foo.png\n---\n', {fixImagePrefix: true})
    expect(result.repaired).toBe('---\nimage: /src/assets/images/foo.png\n---\n')
    expect(errorsOf(result)).toHaveLength(0)
  })
})

describe('fail closed per file', () => {
  it('file with errors is not modified even with apply', () => {
    const text = '<Image src={img} width={1} />\nText<br>\n'
    fs.writeFileSync(project.source, text, 'utf8')
    const result = repairText(text, {apply: true})
    expect(errorsOf(result).length).toBeGreaterThan(0)
    expect(fs.readFileSync(project.source, 'utf8')).toBe(text)
    expect(result.written).toBe(false)
  })
})

