// 读只往后写的文件（会话记录）：一段段读，每次从上次停下的地方读到末尾；只要末尾一段时，往回找从哪里读起；
// 找一个文件夹里有哪些文件

import type { EngineInterface, FsEntry } from 'claude-code'

// 范围缩小或切换会话后，上一批异步读取不得继续翻页或发布过期结果。
let generation = 0
export const fileGeneration = (): number => generation
export function invalidateFiles(): void {
  generation++
}
export function checkRead(ticket: number): void {
  if (ticket !== generation) {
    throw new Error('File access cancelled')
  }
}

/** 读到哪里了 */
export type Cursor = {
  /** 读的是哪个文件 */
  path: string
  /** 读到第几个字节，总停在一行的开头 */
  offset: number
  /** 正在跳过一行特别长的记录 */
  isSkipping: boolean
}

export const newCursor = (path: string): Cursor => ({ path, offset: 0, isSkipping: false })

// 每块最多读 2 MiB（引擎一次最多给 4 MiB）
const CHUNK = 2 * 1024 * 1024

// base64 里第一个换行字节的位置，跳过特别长的一行时用
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const B64_VALUE = new Int16Array(128).fill(-1)
for (let i = 0; i < B64.length; i++) {
  B64_VALUE[B64.charCodeAt(i)] = i
}
const firstNewline = (base64: string): number => {
  let bits = 0
  let nbits = 0
  let pos = 0
  for (let i = 0; i < base64.length; i++) {
    const v = B64_VALUE[base64.charCodeAt(i) & 127] ?? -1
    if (v < 0) {
      continue
    }
    bits = ((bits << 6) | v) & 0xffffff
    nbits += 6
    if (nbits >= 8) {
      nbits -= 8
      if (((bits >> nbits) & 0xff) === 10) {
        return pos
      }
      pos++
    }
  }
  return -1
}

/**
 * 只要末尾一段时，从哪里读起：从末尾往回找，一次比一次远一倍，到 isEnough 说够了为止；找不到就从头读。
 * isEnough 拿到那里的一块文字，头一行多半只有后半截
 */
export async function cursorBack(
  $: EngineInterface,
  { path, size }: Readonly<Pick<Found, 'path' | 'size'>>,
  isEnough: (text: string) => boolean,
): Promise<Cursor> {
  const ticket = fileGeneration()
  for (let back = CHUNK; back < size; back *= 2) {
    checkRead(ticket)
    const offset = size - back
    if (isEnough(await $.fs.read(path, { offset, length: CHUNK }))) {
      // 停在一行的中间：先跳到下一行的开头
      return { path, offset, isSkipping: true }
    }
  }
  return newCursor(path)
}

/** 一个文件夹里的一项 */
export type Found = Pick<FsEntry, 'name' | 'kind' | 'size' | 'mtimeMs'> & { path: string }

/** 一个文件夹里有什么，只看这一层；没有这个文件夹、读不了时抛出错误 */
export async function listOf($: EngineInterface, dir: string): Promise<Found[]> {
  return (await $.fs.list(dir)).filter(e => !e.isLink).map(e => ({ ...e, path: `${dir}/${e.name}` }))
}

/** 一个文件夹里的所有文件，一层层往下找；没有这个文件夹、读不了就是空的 */
export async function filesUnder($: EngineInterface, dir: string): Promise<Found[]> {
  const ticket = fileGeneration()
  const found: Found[] = []
  let inside: Found[] = []
  try {
    inside = await listOf($, dir)
  } catch {
    // 多半是没有这个文件夹：没开过子代理的会话就没有
  }
  for (const x of inside) {
    checkRead(ticket)
    if (x.kind === 'file') {
      found.push(x)
    } else if (x.kind === 'dir') {
      found.push(...(await filesUnder($, x.path)))
    }
  }
  return found
}

/**
 * 从 c.offset 读到 size。feed 拿到一段文字，读掉其中完整的行，返回读掉的字节数
 * （见 transcript.ts 的 feedLines）。最后一行没写完的留到下次
 */
export async function readNew(
  $: EngineInterface,
  c: Cursor,
  size: number,
  feed: (text: string) => number,
): Promise<void> {
  const ticket = fileGeneration()
  while (c.offset < size) {
    checkRead(ticket)
    const length = Math.min(CHUNK, size - c.offset)
    if (c.isSkipping) {
      const { base64 } = await $.fs.read(c.path, { as: 'bytes', offset: c.offset, length })
      const nl = firstNewline(base64)
      if (nl < 0) {
        c.offset += length
      } else {
        c.offset += nl + 1
        c.isSkipping = false
      }
      continue
    }
    const text = await $.fs.read(c.path, { offset: c.offset, length })
    checkRead(ticket)
    const used = feed(text)
    if (used > 0) {
      c.offset += used
    } else if (length < CHUNK) {
      // 最后一行还没写完，下次再读
      break
    } else {
      // 一行比 2 MiB 还长（多半是很大的工具输出）：跳过这一行
      c.isSkipping = true
    }
  }
}
