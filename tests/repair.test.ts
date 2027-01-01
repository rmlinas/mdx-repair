import fs from 'node:fs'
import path from 'node:path'
import {describe, expect, it} from 'vitest'
import {errorsOf, makePng, project, repairText} from './helpers.js'

describe('br repair (parser-guided recovery)', () => {
  it('repairs an unclosed <br> and is idempotent', () => {
    const result = repairText('first line<br>second line\n')
    expect(result.repaired).toBe('first line<br />second line\n')
    expect(result.changed).toBe(true)
    expect(errorsOf(result)).toHaveLength(0)
    const second = repairText(result.repaired)
    expect(second.changed).toBe(false)
  })

  it('leaves self-closing br tags untouched', () => {
    const text = 'a<br />b<br/>c<br />\n'
    expect(repairText(text).repaired).toBe(text)
  })

  it('repairs multiple br tags in one document', () => {
    expect(repairText('a<br>b<br  >c\n').repaired).toBe('a<br />b<br />c\n')
  })
})

describe('Image attribute normalization', () => {
  it('normalizes quoted dimensions to braced integers', () => {
    const result = repairText('<Image src="x.png" alt="x" width="123" height="456" />\n')
    expect(result.repaired).toBe('<Image src="x.png" alt="x" width={123} height={456} />\n')
  })

  it('removes digit separators inside expressions', () => {
    const result = repairText('<Image src="x.png" alt="x" width={1_000} />\n')
    expect(result.repaired).toBe('<Image src="x.png" alt="x" width={1000} />\n')
  })

  it('repairs bare numeric attributes through parser-guided recovery', () => {
    const result = repairText('<Image src="x.png" alt="x" width=123 />\n')
    expect(result.repaired).toBe('<Image src="x.png" alt="x" width={123} />\n')
    expect(errorsOf(result)).toHaveLength(0)
  })

  it('leaves expressions and other attributes verbatim', () => {
    const text = '<Image src={img} alt="x" width={someVar} loading="lazy" class="big" />\n'
    expect(repairText(text).repaired).toBe(text)
  })

  it('leaves already normalized tags unchanged', () => {
    const text = '<Image src={img} alt="x" width={123} height={456} />\n'
    expect(repairText(text).changed).toBe(false)
  })

  it('reports missing alt as error and stays unchanged', () => {
    const result = repairText('<Image src={img} width={1} />\n')
    expect(result.repaired).toBe('<Image src={img} width={1} />\n')
    expect(errorsOf(result)).toHaveLength(1)
    expect(errorsOf(result)[0].message).toContain('alt')
  })

  it('reports missing src as error and stays unchanged', () => {
    const result = repairText('<Image alt="x" width={1} />\n')
    expect(result.repaired).toBe('<Image alt="x" width={1} />\n')
    expect(errorsOf(result)).toHaveLength(1)
  })

  it('never fabricates default dimensions', () => {
    const text = 'import img from "./missing.png";\n\n<Image src={img} alt="x" />\n'
    const result = repairText(text)
    expect(result.changed).toBe(false)
    expect(result.repaired).not.toContain('width=')
    expect(result.issues.length).toBeGreaterThan(0)
  })

  it('does not treat other components as Image', () => {
    expect(repairText('<Image2 src="x.png" alt="x" width="32" height={20} />\n').changed).toBe(false)
    expect(repairText('<Image.Foo src="x.png" alt="x" width="32" />\n').changed).toBe(false)
  })

  it('warns on non-self-closing Image and stays unchanged', () => {
    const result = repairText('<Image src={img} alt="x"></Image>\n')
    expect(result.changed).toBe(false)
    expect(result.issues.some((issue) => issue.message.includes('non-self-closing'))).toBe(true)
  })

  it('leaves nested attribute expressions untouched', () => {
    const text = '<Image src="x.png" alt="x" data={{value: " width=32 "}} height={20} />\n'
    expect(repairText(text).repaired).toBe(text)
  })

  it('leaves br tags with quoted attributes untouched', () => {
    const text = '<br title="literal <br>" />\n'
    expect(repairText(text).repaired).toBe(text)
  })

  it('never rewrites namespaced attributes', () => {
    const text = '<Image src="x.png" alt="x" ns:width="32" height={20} />\n'
    const result = repairText(text)
    expect(result.repaired).toBe(text)
    expect(result.repaired).toContain('ns:width="32"')
  })
})

describe('dimensions from real files', () => {
  it('fills missing dimensions from a real PNG', () => {
    fs.writeFileSync(path.join(project.assetsDir, 'pic.png'), makePng(640, 480))
    const text = 'import pic from "../assets/images/pic.png";\n\n<Image src={pic} alt="x" />\n'
    const result = repairText(text)
    expect(result.repaired).toBe(
      'import pic from "../assets/images/pic.png";\n\n<Image src={pic} alt="x" width={640} height={480} />\n',
    )
  })

  it('adds only the missing dimension', () => {
    fs.writeFileSync(path.join(project.assetsDir, 'pic.png'), makePng(640, 480))
    const text = 'import pic from "../assets/images/pic.png";\n\n<Image src={pic} alt="x" width={100} />\n'
    expect(repairText(text).repaired).toContain('width={100} height={480}')
  })

  it('resolves root-relative sources', () => {
    fs.writeFileSync(path.join(project.assetsDir, 'pic.png'), makePng(320, 200))
    const result = repairText('<Image src="/src/assets/images/pic.png" alt="x" />\n')
    expect(result.repaired).toContain('width={320} height={200}')
  })

  it('resolves bare filenames from the assets dir', () => {
    fs.writeFileSync(path.join(project.assetsDir, 'pic.png'), makePng(111, 222))
    const result = repairText('<Image src="pic.png" alt="x" />\n')
    expect(result.repaired).toContain('width={111} height={222}')
  })

  it('never reads dimensions for remote sources', () => {
    const result = repairText('<Image src="https://example.com/pic.png" alt="x" />\n')
    expect(result.changed).toBe(false)
    expect(result.issues.length).toBeGreaterThan(0)
  })

  it('rejects image paths escaping the project root', () => {
    const text = 'import img from "../../../../outside-secret.png";\n\n<Image src={img} alt="x" />\n'
    const result = repairText(text)
    expect(result.changed).toBe(false)
    expect(result.issues.some((issue) => issue.message.includes('escapes project root'))).toBe(true)
  })
})

describe('dry-run and apply correspondence', () => {
  it('dry-run does not write; apply writes exactly the dry-run result', () => {
    fs.writeFileSync(project.source, 'Text<br>\n', 'utf8')
    const dry = repairText('Text<br>\n')
    expect(fs.readFileSync(project.source, 'utf8')).toBe('Text<br>\n')
    const applied = repairText('Text<br>\n', {apply: true})
    expect(applied.repaired).toBe(dry.repaired)
    expect(fs.readFileSync(project.source, 'utf8')).toBe(dry.repaired)
    expect(applied.written).toBe(true)
  })

  it('is idempotent after apply', () => {
    repairText('Text<br>\n', {apply: true})
    const second = repairText('Text<br />\n')
    expect(second.changed).toBe(false)
  })
})
