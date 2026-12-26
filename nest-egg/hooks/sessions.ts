// 这台电脑上所有会话从某个时间起的每一次请求：主对话的、子代理的、幕后请求的记录文件都读。
// 详情面板的用量图（history.ts）和每一轮占多少限额（share.ts）用。
//
// 分叉、恢复一个会话时，引擎把旧请求整段抄进新文件，所以全部文件放在一起，按请求 id 去重。
// 记录文件常有几百兆，要的多半只是末尾一段，所以先从末尾往回找到从哪里读起

import type { EngineInterface } from 'claude-code'

import { agentIdOf } from './agents'
import { CALLS_NAME, feedCallChunk, newCallFile } from './calls'
import type { CallFile } from './calls'
import { sideDir } from './ledger'
import { checkRead, cursorBack, fileGeneration, filesUnder, listOf, readNew } from './reader'
import type { Cursor, Found } from './reader'
import { feedLines, parseRow, requestOf, timeOf } from './transcript'
import type { Req } from './transcript'

/** 主对话、子代理的记录文件读到哪里了，最近用的什么模型 */
type ReplyFile = Cursor & { model: string }

/** 读到的请求，和每个文件读到哪里了：再读时只读新增的 */
export type Pile = {
  /** 从什么时候起（毫秒），更早的不要 */
  from: number
  /** 每一次请求，按请求 id */
  requests: Map<string, Req & { at: number }>
  replyFiles: Map<string, ReplyFile>
  callFiles: Map<string, CallFile>
}

export const newPile = (from: number): Pile => ({
  from,
  requests: new Map(),
  replyFiles: new Map(),
  callFiles: new Map(),
})

// 记下一次请求。一次请求分几行存，抄到别的文件里的也是同一个 id：都只算一次。
// 最后一行才是最终数字；抄走的时候可能还没回完，所以取输出多的
const note = (pile: Pile, id: string, at: number | null, req: Req): void => {
  const known = pile.requests.get(id)
  if (at !== null && at >= pile.from && (known === undefined || req.tokens.output >= known.tokens.output)) {
    pile.requests.set(id, { ...req, at })
  }
}

const feedReply = (pile: Pile, f: ReplyFile, line: string): void => {
  const row = parseRow(line)
  const found = row === null ? null : requestOf(row)
  // 清了零的是从上一个会话抄过来的，已经算在那边了
  if (row === null || found === null || found.isCopied) {
    return
  }
  f.model = found.req.model
  note(pile, found.id, timeOf(row), found.req)
}

// 只看写着回复的行，别的（多半是工具结果，占绝大部分）跳过
const REPLY = '"type":"assistant"'

// 这一段里头一次请求比 from 早：从这里读起，from 以后的都在后面，不会漏
const startsBefore = (text: string, from: number): boolean => {
  let first: number | null = null
  const feed = (line: string) => {
    const row = first === null ? parseRow(line) : null
    if (row !== null && requestOf(row) !== null) {
      first = timeOf(row)
    }
  }
  feedLines(text, feed, REPLY)
  return first !== null && first < from
}

async function readReplies($: EngineInterface, pile: Pile, file: Readonly<Found>): Promise<ReplyFile> {
  const { path, size } = file
  const ticket = fileGeneration()
  let f = pile.replyFiles.get(path)
  if (f === undefined || size < f.offset) {
    f = { ...(await cursorBack($, file, text => startsBefore(text, pile.from))), model: '' }
    checkRead(ticket)
    pile.replyFiles.set(path, f)
  }
  const target = f
  await readNew($, target, size, text => feedLines(text, line => feedReply(pile, target, line), REPLY))
  return target
}

// usual 是那个会话的对话用的模型
async function readCalls($: EngineInterface, pile: Pile, file: Readonly<Found>, usual: string): Promise<void> {
  const { path, size } = file
  let f = pile.callFiles.get(path)
  if (f === undefined || size < f.offset) {
    f = newCallFile(path)
    pile.callFiles.set(path, f)
  }
  const target = f
  const before = target.offset
  await readNew($, target, size, text => feedCallChunk(target, text, usual))
  if (target.offset !== before) {
    target.calls.forEach((call, id) => note(pile, id, call.at, call))
  }
}

// 一个会话：它自己的记录文件、它的子代理的、幕后请求的
async function readSession($: EngineInterface, pile: Pile, main: Readonly<Found>): Promise<void> {
  const ticket = fileGeneration()
  const { model } = await readReplies($, pile, main)
  checkRead(ticket)
  for (const f of await filesUnder($, sideDir(main.path))) {
    checkRead(ticket)
    if (f.mtimeMs < pile.from) {
      continue
    }
    if (agentIdOf(f.name) !== null) {
      await readReplies($, pile, f)
    } else if (f.name === CALLS_NAME) {
      await readCalls($, pile, f, model)
    }
  }
}

/** 会话记录都在哪个文件夹：/…/projects/<项目>/<会话>.jsonl 往上两层，Windows 上隔开的是反斜杠；这个会话不存记录时是 null */
export const rootOf = (path: string): string | null =>
  /^(.+)[\\/][^\\/]+[\\/][^\\/]+\.jsonl$/.exec(path)?.[1] ?? null

/** 读每个项目文件夹里动过的会话，全都读到了是 true。连有哪些项目都看不了时抛出错误 */
export async function readSessions($: EngineInterface, pile: Pile, root: string): Promise<boolean> {
  const ticket = fileGeneration()
  let isWhole = true
  for (const project of await listOf($, root)) {
    checkRead(ticket)
    if (project.kind !== 'dir') {
      continue
    }
    let files: Found[] = []
    try {
      files = await listOf($, project.path)
    } catch {
      isWhole = false
    }
    for (const x of files) {
      checkRead(ticket)
      if (x.kind !== 'file' || !x.name.endsWith('.jsonl') || x.mtimeMs < pile.from) {
        continue
      }
      try {
        await readSession($, pile, x)
      } catch {
        // 这个会话读不了（比如刚被删掉）：别的照样读
        isWhole = false
      }
    }
  }
  checkRead(ticket)
  return isWhole
}
