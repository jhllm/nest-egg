// 读幕后请求的记录文件（主记录文件旁边 subagents/model-calls/calls.jsonl.record）：
// 对话里看不到、一样算用量的请求，比如写压缩摘要、网页搜索、自动保温。纯函数，不碰 $。
// 引擎的幕后请求不是每一种都记在这里：没记的数不到

import type { Cursor } from './reader'
import { feedLines, reqOf, timeOf } from './transcript'
import type { Req, Usage } from './transcript'

/** 幕后请求的记录文件叫什么 */
export const CALLS_NAME = 'calls.jsonl.record'

/** 一次幕后请求 */
export type Call = Req & {
  /** 什么时候收到的；记录里没有时为 null */
  at: number | null
  /** 谁发的：compact、WebSearch、WebFetch；插件发的是 complete */
  source: string
  /** 哪个插件发的；不是插件发的是空的 */
  plugin: string
}

export type CallFile = Cursor & {
  /** 发出去的记录和它后面那几行 → 用的模型：收到的记录里没写模型，要顺着 parentUuid 往回找 */
  models: Map<string, string>
  /** 每次请求，按请求 id */
  calls: Map<string, Call>
}

export const newCallFile = (path: string): CallFile => ({
  path,
  offset: 0,
  isSkipping: false,
  models: new Map(),
  calls: new Map(),
})

type CallRow = {
  uuid?: unknown
  parentUuid?: unknown
  timestamp?: unknown
  attachment?: {
    type?: unknown
    source?: unknown
    plugin?: unknown
    /** 发出去的 */
    sent?: { model?: unknown }
    /** 收到的 */
    came?: { requestId?: unknown; usage?: Usage }
  }
}

const textOf = (v: unknown): string => (typeof v === 'string' ? v : '')

/** 读一行。usual 是对话用的模型：有的版本不记插件的请求用了什么模型，用的就是它 */
export const feedCallLine = (f: CallFile, line: string, usual: string): void => {
  let row: CallRow | null
  try {
    row = JSON.parse(line) as CallRow | null
  } catch {
    return
  }
  const uuid = textOf(row?.uuid)
  if (row === null || uuid === '') {
    return
  }
  const a = row.attachment?.type === 'model_call' ? row.attachment : undefined
  const model = a?.sent === undefined ? (f.models.get(textOf(row.parentUuid)) ?? '') : textOf(a.sent.model)
  f.models.set(uuid, model)

  const usage = a?.came?.usage
  if (a === undefined || usage === undefined) {
    return
  }
  const req = reqOf(model || usual, usage)
  const t = req.tokens
  if (t.input + t.output + t.cacheRead + t.cacheWrite > 0) {
    f.calls.set(textOf(a.came?.requestId) || uuid, {
      ...req,
      at: timeOf(row),
      source: textOf(a.source),
      plugin: textOf(a.plugin),
    })
  }
}

export const feedCallChunk = (f: CallFile, text: string, usual: string): number =>
  feedLines(text, line => feedCallLine(f, line, usual))

/**
 * 幕后请求分成几种：
 * - `compact` 写压缩摘要
 * - `search` 网页搜索，`fetch` 读网页（用小模型看网页内容）
 * - `keep` 保温（自动的、手动的都算）
 * - `plugin` 别的插件发的，name 是插件名
 * - `other` 不认识的，name 是引擎那边的名字
 */
export type CallKind = {
  kind: 'compact' | 'search' | 'fetch' | 'keep' | 'plugin' | 'other'
  name: string
}

// 这个插件以前叫 token-meter，旧记录里是老名字
const MY_NAMES = ['nest-egg', 'token-meter']

export const callKindOf = (c: Readonly<Call>): CallKind => {
  if (c.plugin !== '') {
    return MY_NAMES.includes(c.plugin) ? { kind: 'keep', name: '' } : { kind: 'plugin', name: c.plugin }
  }
  switch (c.source) {
    case 'compact':
      return { kind: 'compact', name: '' }
    case 'WebSearch':
      return { kind: 'search', name: '' }
    case 'WebFetch':
      return { kind: 'fetch', name: '' }
    default:
      return { kind: 'other', name: c.source }
  }
}
