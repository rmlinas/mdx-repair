import remarkFrontmatter from 'remark-frontmatter'
import remarkMdx from 'remark-mdx'
import remarkParse from 'remark-parse'
import {unified} from 'unified'
import type {Root} from 'mdast'

/** Full MDX processor for .mdx files. */
export function createProcessor() {
  return unified().use(remarkParse).use(remarkMdx).use(remarkFrontmatter)
}

/** CommonMark processor for .md files: raw HTML is valid Markdown, bodies stay verbatim. */
export function createMarkdownProcessor() {
  return unified().use(remarkParse).use(remarkFrontmatter)
}

export class MdxParseError extends Error {
  constructor(
    message: string,
    public readonly line?: number,
    public readonly column?: number,
    public readonly ruleId?: string,
    public readonly causeMessage?: string,
    public readonly causePos?: number,
  ) {
    super(message)
    this.name = 'MdxParseError'
  }
}

/** Parse source. Throws MdxParseError with parser position on failure. */
export function parseMdx(
  processor: ReturnType<typeof createProcessor> | ReturnType<typeof createMarkdownProcessor>,
  text: string,
): Root {
  try {
    return processor.parse(text) as Root
  } catch (error) {
    const failure = error as Error & {
      line?: number
      column?: number
      ruleId?: string
      cause?: {message?: string; pos?: number}
    }
    throw new MdxParseError(
      failure.message,
      failure.line,
      failure.column,
      failure.ruleId,
      failure.cause?.message,
      failure.cause?.pos,
    )
  }
}
