#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import {createTwoFilesPatch} from 'diff'
import {processFile} from './engine.js'
import {collectFiles, isContained} from './files.js'
import type {RepairResult} from './types.js'

const USAGE = `Usage: mdx-repair [options] <paths...>

Safe MDX/Astro repair CLI built on a real MDX parser (unified/remark).
Dry-run by default; writes only with --apply.

Options:
  --root DIR           project root for containment and asset resolution
  --apply              write repairs atomically (default: dry-run with diffs)
  --fix-image-prefix   rewrite top-level frontmatter image: /assets/images/
                       prefixes (also scans .md files)
  --assets-dir DIR     asset directory for bare image filenames
                       (default: <root>/src/assets/images)

Exit codes: 0 clean/applied, 1 repairs needed or errors/skipped files, 2 fatal.`

interface CliOptions {
  root: string
  apply: boolean
  fixImagePrefix: boolean
  assetsDir?: string
  inputs: string[]
}

function parseArguments(argv: string[]): CliOptions | null {
  const options: CliOptions = {root: process.cwd(), apply: false, fixImagePrefix: false, inputs: []}
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg === '--apply') options.apply = true
    else if (arg === '--fix-image-prefix') options.fixImagePrefix = true
    else if (arg === '--root') {
      const value = argv[++index]
      if (value === undefined) return null
      options.root = value
    } else if (arg === '--assets-dir') {
      const value = argv[++index]
      if (value === undefined) return null
      options.assetsDir = value
    } else if (arg === '-h' || arg === '--help') {
      console.log(USAGE)
      return null
    } else if (arg.startsWith('-')) {
      console.error(`error: unknown option: ${arg}\n${USAGE}`)
      return null
    } else {
      options.inputs.push(arg)
    }
  }
  return options
}

export function main(argv: string[] = process.argv.slice(2)): number {
  const options = parseArguments(argv)
  if (!options) return 2
  if (options.inputs.length === 0) {
    console.error(`error: no paths provided\n${USAGE}`)
    return 2
  }

  const root = path.resolve(options.root)
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    console.error(`error: root is not a directory: ${options.root}`)
    return 2
  }
  const assetsDir = options.assetsDir
    ? path.resolve(root, options.assetsDir)
    : path.join(root, 'src', 'assets', 'images')

  const {files, fatal} = collectFiles(options.inputs, options.fixImagePrefix)
  if (fatal) return 2
  if (files.length === 0) {
    console.error('error: no .mdx files found')
    return 2
  }

  const results: RepairResult[] = []
  let needed = false
  let errors = false
  for (const file of files) {
    if (!isContained(path.resolve(file), root)) {
      console.error(`error: ${file}: outside project root; skipped`)
      errors = true
      continue
    }
    let result: RepairResult
    try {
      result = processFile(file, {
        root,
        assetsDir,
        fixImagePrefix: options.fixImagePrefix,
        apply: options.apply,
      })
    } catch (error) {
      console.error(`error: ${file}: ${(error as Error).message}`)
      errors = true
      continue
    }
    results.push(result)
    for (const issue of result.issues) {
      if (issue.severity === 'error') {
        console.error(`error: ${issue.message}`)
        errors = true
      } else {
        console.log(`warning: ${issue.message}`)
      }
    }
    if (!result.changed) continue
    needed = true
    if (!options.apply) {
      console.log(
        createTwoFilesPatch(file, `${file} (repaired)`, result.original, result.repaired, '', '', {context: 3}),
      )
    }
  }

  if (options.apply) {
    const blocked = results.filter(
      (result) =>
        result.changed && !result.written && result.issues.some((issue) => issue.severity === 'error'),
    ).length
    const skipped = results.filter((result) => result.skipped).length
    console.log(
      `checked: ${files.length} file(s) processed` +
        (blocked ? `; ${blocked} file(s) with errors were not modified` : '') +
        (skipped ? `; ${skipped} file(s) skipped` : ''),
    )
  } else {
    console.log(
      `dry-run: ${files.length} file(s) checked` +
        (needed ? '; repairs needed (rerun with --apply)' : '; no changes needed'),
    )
  }

  if (errors) return 1
  if (needed && !options.apply) return 1
  return 0
}
