import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import {afterEach, beforeEach} from 'vitest'
import {processFile} from '../src/engine.js'
import type {RepairResult} from '../src/types.js'

export interface Project {
  root: string
  assetsDir: string
  source: string
}

export let project: Project

beforeEach(() => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mdx-repair-'))
  const assetsDir = path.join(root, 'src', 'assets', 'images')
  fs.mkdirSync(assetsDir, {recursive: true})
  const source = path.join(root, 'src', 'content', 'page.mdx')
  fs.mkdirSync(path.dirname(source), {recursive: true})
  project = {root, assetsDir, source}
})

afterEach(() => {
  fs.rmSync(project.root, {recursive: true, force: true})
})

export function makePng(width: number, height: number): Buffer {
  const chunk = (tag: string, data: Buffer): Buffer => {
    const length = Buffer.alloc(4)
    length.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(tag, 'ascii'), data])
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(zlib.crc32(body))
    return Buffer.concat([length, body, crc])
  }
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  const raw = Buffer.alloc((width * 3 + 1) * height)
  return Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

export interface RepairOptions {
  fixImagePrefix?: boolean
  apply?: boolean
  fileName?: string
}

export function repairText(text: string, options: RepairOptions = {}): RepairResult {
  const filePath = options.fileName
    ? path.join(path.dirname(project.source), options.fileName)
    : project.source
  fs.writeFileSync(filePath, text, 'utf8')
  return processFile(filePath, {
    root: project.root,
    assetsDir: project.assetsDir,
    fixImagePrefix: options.fixImagePrefix ?? false,
    apply: options.apply ?? false,
  })
}

export function errorsOf(result: RepairResult) {
  return result.issues.filter((issue) => issue.severity === 'error')
}
