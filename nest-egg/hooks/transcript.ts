// 读主对话的会话记录文件（.jsonl，一行一条记录），记下每次请求、分好轮次。
// 这里只有纯函数，不碰 $，方便单独测试。
//
// 记录文件的格式不是公开约定，Claude Code 升级后可能变：
// 这里读不懂的行一律跳过，不报错。

import type { RequestTokens, Tally } from '../types'
import { add, contextOf, ZERO } from './format'
import { costsOf } from './price'
import type { Costs } from './price'
import type { Cursor } from './reader'
import { NO_TITLE, titleOf } from './title'
import type { Title } from './title'

/** 一次请求：用的模型、四项 token、估算的费用（没有这个模型的价格时为 null） */
export type Req = { model: string; tokens: RequestTokens; costs: Costs | null }

/**
 * 一次请求为什么要写缓存，和上一次请求比出来：
 * - `first` 会话的第一次请求，总要写一遍
 * - `compacted` 上一次请求之后压缩过对话，整段换了，也总要写一遍
 * - `grown` 旧内容都从缓存读到了，写入的是新加的
 * - `expired` 离上一次请求超过了缓存有效期；idleMs 是隔了多久，isNewModel 是这中间也换了模型。
 *   记录文件里没有保温，保温续过的话要看 isNewModel（见 alerts.ts）
 * - `model` 换了模型，缓存不通用
 * - `changed` 都不是：前面的内容变了（重载过插件、换了工具或设置）
 */
export type WriteCause =
  | { kind: 'first' | 'compacted' | 'grown' | 'model' | 'changed' }
  | { kind: 'expired'; idleMs: number; isNewModel: boolean }

/** 主对话的一次请求 */
export type MainReq = Req & {
  /** 什么时候发的；记录里没有时为 null */
  at: number | null
  /** 为什么写缓存；抄过来的不知道，为 null */
  cause: WriteCause | null
  /** 从上一个会话抄过来的旧请求：已经算在那边了，这个会话的合计不算它 */
  isCopied: boolean
}

/** 发出去的一次请求，下一次请求和它比 */
type Sent = {
  id: string
  /** 什么时候发的；记录里没有时为 null */
  at: number | null
  model: string
  tokens: RequestTokens
  /** 它的缓存多久过期 */
  ttlMs: number
  cause: WriteCause
}

/** 一轮（你发一条消息到 Claude 回完）的统计 */
export type TurnStats = {
  /** 这一轮第一次请求的 id，用来认是哪一轮 */
  id: string
  /** 第几轮，从 0 数；子代理的请求按它找所属的轮 */
  index: number
  title: Title
  /** 每次请求，按先后 */
  requests: readonly MainReq[]
  /** 合计 */
  tokens: RequestTokens
  /** 你发这条消息的时间；记录里没有时为 null */
  startedAt: number | null
  /** 从你发消息到最后一段回复写下的时间；不知道开头时为 null */
  durationMs: number | null
  /** 这一轮用到的模型，按先后，不重复 */
  models: readonly string[]
  /** 模型和上一轮不同（第一轮也算不同） */
  isModelChanged: boolean
  /** 这一轮结束时的上下文大小 */
  contextTokens: number
}

/**
 * 还没结束的一轮：每次请求（按请求 id，保持先后）、最后一段文字回复在界面上的 id、
 * 每条 API 消息里已经数到第几段文字、开头和最后一段回复的时间
 */
type OpenTurn = {
  index: number
  title: Title
  byRequest: Map<string, MainReq>
  lastTextKey: string | null
  textCounts: Map<string, number>
  startedAt: number | null
  endedAt: number | null
}

/** 最近一次压缩对话 */
type Compacted = {
  at: number
  /** Claude Code 自己压缩的，不是你敲的 /compact */
  isAuto: boolean
  /** 压缩以后的第一次请求在第几轮；还没有请求时为 null */
  turn: number | null
}

export type Scan = Cursor & {
  /** 已结束、有过请求的轮，按先后 */
  turns: TurnStats[]
  /** 其中能挂统计的：这一轮最后一段文字回复在界面上的 id → 这一轮的统计 */
  done: Map<string, TurnStats>
  /** 正在进行（或最后）的一轮 */
  open: OpenTurn | null
  /** 每一轮的开头时间，按先后；第 i 轮是 starts[i] */
  starts: (number | null)[]
  /**
   * 敲过、还没看到请求的斜杠命令或 ! 命令（at 是敲的时间）。/reload-plugins 这类
   * 不找模型的命令不算一轮；/compact、技能这类后面跟着请求的，从敲的时间算起
   */
  pending: { at: number | null; title: Title } | null
  /** 已结束的轮里所有请求的合计（没有文字回复、挂不了统计的轮也算；抄过来的不算） */
  closed: Tally
  /** 最近一次请求，抄过来的不算 */
  last: Req | null
  /** 它的回复写完的时间；记录里没有时为 null */
  endedAt: number | null
  /** 上一个已结束的轮用的模型，比较"换没换模型"用 */
  prevModels: string
  /** 最近几次请求，最新的在最后。抄过来的不算 */
  recent: Sent[]
  /** 最近一次请求之后压缩过对话 */
  isCompacted: boolean
  /** 最近一次压缩；没压缩过为 null */
  compacted: Compacted | null
  /** 最近一次请求之后，最新一条你发的消息或工具结果的时间：下一次请求就是这时发的 */
  sentAt: number | null
}

export const newScan = (path: string): Scan => ({
  path,
  offset: 0,
  isSkipping: false,
  turns: [],
  done: new Map(),
  open: null,
  starts: [],
  pending: null,
  closed: { requests: 0, tokens: ZERO },
  last: null,
  endedAt: null,
  prevModels: '',
  recent: [],
  isCompacted: false,
  compacted: null,
  sentAt: null,
})

const openTurn = (s: Scan, startedAt: number | null, title: Title): OpenTurn => {
  s.starts.push(startedAt)
  return {
    index: s.starts.length - 1,
    title,
    byRequest: new Map(),
    lastTextKey: null,
    textCounts: new Map(),
    startedAt,
    endedAt: null,
  }
}

const sumOf = (requests: Iterable<Req>): Tally => {
  let n = 0
  let tokens = ZERO
  for (const r of requests) {
    n++
    tokens = add(tokens, r.tokens)
  }
  return { requests: n, tokens }
}

/** 这个会话自己发的请求：去掉从上一个会话抄过来的 */
export const ownOf = (requests: Iterable<MainReq>): MainReq[] => [...requests].filter(r => !r.isCopied)

const statsOf = (t: Readonly<OpenTurn>, prevModels: string): TurnStats => {
  const requests = [...t.byRequest.values()]
  const models = [...new Set(requests.map(r => r.model))]
  return {
    id: t.byRequest.keys().next().value ?? '',
    index: t.index,
    title: t.title,
    requests,
    tokens: sumOf(requests).tokens,
    startedAt: t.startedAt,
    durationMs: t.startedAt !== null && t.endedAt !== null ? Math.max(0, t.endedAt - t.startedAt) : null,
    models,
    isModelChanged: models.join(',') !== prevModels,
    contextTokens: contextOf(requests.at(-1)?.tokens ?? ZERO),
  }
}

const hasStats = (t: Readonly<OpenTurn> | null): t is OpenTurn =>
  t !== null && t.lastTextKey !== null && t.byRequest.size > 0

/**
 * 一段回复所在那一轮的统计；不是一轮最后一段文字的，没有。
 * id 是界面上的：API 消息 id 加 `-t` 和这条消息里第几段文字（从 0 数），
 * 比如 `msg_011C…-t0`
 */
export const lookup = (s: Readonly<Scan>, key: string): TurnStats | undefined => {
  const done = s.done.get(key)
  if (done !== undefined) {
    return done
  }
  const open = s.open
  return hasStats(open) && open.lastTextKey === key ? statsOf(open, s.prevModels) : undefined
}

/** 这段回复是不是挂着最后一轮（文件里还没被下一条消息结束的那一轮）的统计 */
export const isOpenKey = (s: Readonly<Scan>, key: string): boolean =>
  hasStats(s.open) && s.open.lastTextKey === key

/** 能挂统计的轮数 */
export const turnCount = (s: Readonly<Scan>): number => s.done.size + (hasStats(s.open) ? 1 : 0)

/** 最后一轮（还没被下一条消息结束的那一轮）到目前为止的合计；还没有请求时为 null */
export const currentTurn = (s: Readonly<Scan>): Tally | null => {
  const own = ownOf(s.open?.byRequest.values() ?? [])
  return own.length === 0 ? null : sumOf(own)
}

/** 有过请求的每一轮，按先后；最后一轮可能还在进行 */
export const allTurns = (s: Readonly<Scan>): TurnStats[] =>
  s.open === null || s.open.byRequest.size === 0 ? s.turns : [...s.turns, statsOf(s.open, s.prevModels)]

/** 主对话所有请求的合计 */
export const mainTotal = (s: Readonly<Scan>): Tally => {
  const open = currentTurn(s)
  return open === null
    ? s.closed
    : { requests: s.closed.requests + open.requests, tokens: add(s.closed.tokens, open.tokens) }
}

const closeTurn = (s: Scan): void => {
  const t = s.open
  s.open = null
  if (t === null || t.byRequest.size === 0) {
    return
  }
  const stats = statsOf(t, s.prevModels)
  const own = sumOf(ownOf(stats.requests))
  s.turns.push(stats)
  s.closed = { requests: s.closed.requests + own.requests, tokens: add(s.closed.tokens, own.tokens) }
  if (t.lastTextKey !== null) {
    s.done.set(t.lastTextKey, stats)
    s.prevModels = stats.models.join(',')
  }
}

type Block = { type?: unknown; text?: unknown }
export type Usage = {
  input_tokens?: unknown
  output_tokens?: unknown
  cache_read_input_tokens?: unknown
  cache_creation_input_tokens?: unknown
  /** 写入的缓存里，5 分钟和 1 小时有效期的各多少 */
  cache_creation?: { ephemeral_5m_input_tokens?: unknown; ephemeral_1h_input_tokens?: unknown }
  /** 快速模式是 fast */
  speed?: unknown
  server_tool_use?: { web_search_requests?: unknown }
  /** 一次请求在 API 那边分了几步，每步各自的用量；加起来就是上面四项 */
  iterations?: unknown
}
/** 记录文件里的一行，只列用得到的字段 */
export type Row = {
  type?: unknown
  subtype?: unknown
  uuid?: unknown
  timestamp?: unknown
  requestId?: unknown
  isSidechain?: unknown
  isMeta?: unknown
  /** 压缩后引擎塞进来的摘要 */
  isCompactSummary?: unknown
  isVisibleInTranscriptOnly?: unknown
  /** 压缩那一行：谁压缩的 */
  compactMetadata?: { trigger?: unknown }
  toolUseResult?: unknown
  message?: {
    id?: unknown
    model?: unknown
    content?: unknown
    usage?: Usage
  }
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

export const timeOf = (row: Readonly<Pick<Row, 'timestamp'>>): number | null => {
  if (typeof row.timestamp !== 'string') {
    return null
  }
  const t = Date.parse(row.timestamp)
  return Number.isFinite(t) ? t : null
}

const blocksOf = (content: unknown): Block[] =>
  Array.isArray(content) ? content.filter((b): b is Block => typeof b === 'object' && b !== null) : []

// 只有这几种行要读：你发的、回复、压缩过对话
const MARKS = ['"type":"user"', '"type":"assistant"', '"subtype":"compact_boundary"']

/** 解析一行；先粗筛，省掉大部分行的解析。用不到的行、读不懂的行返回 null */
export const parseRow = (line: string): Row | null => {
  if (!MARKS.some(m => line.includes(m))) {
    return null
  }
  try {
    const v: unknown = JSON.parse(line)
    return typeof v === 'object' && v !== null ? (v as Row) : null
  } catch {
    return null
  }
}

/** 模型和记录里的用量 → 一次请求 */
export const reqOf = (model: string, u: Readonly<Usage>): Req => {
  const tokens = {
    input: num(u.input_tokens),
    output: num(u.output_tokens),
    cacheRead: num(u.cache_read_input_tokens),
    cacheWrite: num(u.cache_creation_input_tokens),
  }
  const costs = costsOf(model, tokens, {
    write1h: num(u.cache_creation?.ephemeral_1h_input_tokens),
    isFast: u.speed === 'fast',
    searches: num(u.server_tool_use?.web_search_requests),
  })
  return { model, tokens, costs }
}

const COUNTS = ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens'] as const

// 四项全是 0：长会话压缩以后换一个新文件接着聊时，引擎把最后几条旧消息抄过来，
// 怕重复算，把它们的四项清了零
const isZeroed = (u: Readonly<Usage>): boolean => COUNTS.every(k => num(u[k]) === 0)

// 清零的只有外面四项，每一步的还在：加起来就是原来的
const originalOf = (u: Readonly<Usage>): Usage => {
  const steps = Array.isArray(u.iterations) ? (u.iterations as (Usage | null)[]) : []
  return { ...u, ...Object.fromEntries(COUNTS.map(k => [k, steps.reduce((n, x) => n + num(x?.[k]), 0)])) }
}

/**
 * 一行回复记录里的这次请求：请求 id、模型、用量，是不是从上一个会话抄过来的。
 * 没有用量的、引擎自己编的（`<synthetic>`）不算
 */
export const requestOf = (row: Readonly<Row>): { id: string; req: Req; isCopied: boolean } | null => {
  const m = row.message
  const u = m?.usage
  if (row.type !== 'assistant' || typeof row.uuid !== 'string' || m === undefined || u === undefined) {
    return null
  }
  if (m.model === '<synthetic>') {
    return null
  }
  // 一次请求的回复分成好几行存，每行都带用量，后面的行才是最终数字：按请求 id 覆盖
  const id = typeof row.requestId === 'string' ? row.requestId : typeof m.id === 'string' ? m.id : row.uuid
  const isCopied = isZeroed(u)
  return { id, req: reqOf(typeof m.model === 'string' ? m.model : '', isCopied ? originalOf(u) : u), isCopied }
}

// 斜杠命令、! 命令和它们的输出在记录里也是"你发的"，开头是这些标签
const COMMAND_TAGS = ['<command-name>', '<command-message>', '<bash-input>']
const OUTPUT_TAGS = ['<local-command-stdout>', '<local-command-stderr>', '<bash-stdout>', '<bash-stderr>']

/** 敲的命令是 'command'，命令的输出是 'output'，别的是 null */
const commandKind = (row: Readonly<Row>): 'command' | 'output' | null => {
  const content = row.message?.content
  if (typeof content !== 'string') {
    return null
  }
  const head = content.trimStart()
  return COMMAND_TAGS.some(t => head.startsWith(t))
    ? 'command'
    : OUTPUT_TAGS.some(t => head.startsWith(t))
      ? 'output'
      : null
}

/** 你发的一条消息（新一轮的开头），不是工具结果，也不是引擎塞进来的提示 */
const isPrompt = (row: Readonly<Row>): boolean => {
  if (
    row.type !== 'user' ||
    row.isMeta === true ||
    row.isCompactSummary === true ||
    row.isVisibleInTranscriptOnly === true ||
    row.toolUseResult !== undefined
  ) {
    return false
  }
  const content = row.message?.content
  if (typeof content === 'string') {
    return true
  }
  const blocks = blocksOf(content)
  return blocks.some(b => b.type === 'text' || b.type === 'image') && !blocks.some(b => b.type === 'tool_result')
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE

/** 记住最近几次请求；够对上刚结束的那次就行 */
const RECENT = 8

/** 一次请求发过去多少 token */
const sentTokens = (t: Readonly<RequestTokens>): number => t.input + t.cacheRead + t.cacheWrite

// 这次写入的缓存多久过期；没写入时不知道
const ttlOf = (row: Readonly<Row>): number | undefined => {
  const c = row.message?.usage?.cache_creation
  return num(c?.ephemeral_5m_input_tokens) > 0
    ? 5 * MINUTE
    : num(c?.ephemeral_1h_input_tokens) > 0
      ? HOUR
      : undefined
}

const causeOf = (s: Readonly<Scan>, prev: Readonly<Sent> | undefined, req: Readonly<Req>, at: number | null): WriteCause => {
  if (s.isCompacted) {
    return { kind: 'compacted' }
  }
  if (prev === undefined) {
    return { kind: 'first' }
  }
  // 缓存按段存，末尾差一点也算读到了
  if (req.tokens.cacheRead >= sentTokens(prev.tokens) * 0.9) {
    return { kind: 'grown' }
  }
  const idleMs = at === null || prev.at === null ? 0 : at - prev.at
  const isNewModel = req.model !== prev.model
  if (idleMs >= prev.ttlMs) {
    return { kind: 'expired', idleMs, isNewModel }
  }
  return { kind: isNewModel ? 'model' : 'changed' }
}

// 记下一次新的请求：什么时候发的，为什么写缓存。一次请求分几行存，只在第一行记
const noteRequest = (s: Scan, row: Readonly<Row>, id: string, req: Readonly<Req>): Pick<MainReq, 'at' | 'cause'> => {
  const known = s.recent.find(r => r.id === id)
  if (known !== undefined) {
    return known
  }
  const at = s.sentAt ?? timeOf(row)
  const prev = s.recent.at(-1)
  const sent: Sent = {
    id,
    at,
    model: req.model,
    tokens: req.tokens,
    ttlMs: ttlOf(row) ?? prev?.ttlMs ?? HOUR,
    cause: causeOf(s, prev, req, at),
  }
  s.recent.push(sent)
  if (s.recent.length > RECENT) {
    s.recent.shift()
  }
  s.isCompacted = false
  s.sentAt = null
  return sent
}

/** 刚结束的这次请求（按用量认）为什么写缓存；记录文件里还没有它时是 undefined */
export const writeCauseOf = (s: Readonly<Scan>, t: Readonly<RequestTokens>): WriteCause | undefined =>
  s.recent.find(r => r.tokens.cacheRead === t.cacheRead && r.tokens.cacheWrite === t.cacheWrite)?.cause

/** 读一行记录 */
export const feedLine = (s: Scan, line: string): void => {
  const row = parseRow(line)
  // 子代理的请求在它们自己的文件里，这里遇到也不算
  if (row === null || row.isSidechain === true) {
    return
  }
  if (row.type === 'system') {
    const at = timeOf(row)
    if (row.subtype === 'compact_boundary' && at !== null) {
      s.compacted = { at, isAuto: row.compactMetadata?.trigger === 'auto', turn: null }
    }
    return
  }
  if (row.isCompactSummary === true) {
    // 这一行的时间是写摘要的时候，可能早得多，不当成下一次请求的时间
    s.isCompacted = true
  } else if (row.type === 'user') {
    s.sentAt = timeOf(row) ?? s.sentAt
  }
  if (isPrompt(row)) {
    const kind = commandKind(row)
    if (kind !== null) {
      // 新敲的命令换掉前一个没找模型的；命令的输出不改它
      if (kind === 'command') {
        s.pending = { at: timeOf(row), title: titleOf(row.message?.content) }
      }
      return
    }
    s.pending = null
    closeTurn(s)
    s.open = openTurn(s, timeOf(row), titleOf(row.message?.content))
    return
  }
  const found = requestOf(row)
  if (found === null) {
    return
  }
  // 命令后面真有请求：从敲命令那时起算新的一轮
  if (s.pending !== null) {
    closeTurn(s)
    s.open = openTurn(s, s.pending.at, s.pending.title)
    s.pending = null
  }
  const { id, req, isCopied } = found
  const m = row.message!
  const t = (s.open ??= openTurn(s, null, NO_TITLE))
  // Map 覆盖不改先后顺序
  if (isCopied) {
    t.byRequest.set(id, { ...req, at: timeOf(row), cause: null, isCopied })
    s.sentAt = null
  } else {
    const { at, cause } = noteRequest(s, row, id, req)
    t.byRequest.set(id, { ...req, at, cause, isCopied })
    s.last = req
    s.endedAt = timeOf(row)
  }
  if (s.compacted !== null) {
    s.compacted.turn ??= t.index
  }
  t.endedAt = timeOf(row) ?? t.endedAt

  // 界面上每段文字的 id：API 消息 id + `-t` + 这条消息里第几段文字。
  // 一条消息的几段分在好几行里存，所以按消息累计着数
  const messageId = typeof m.id === 'string' ? m.id : (row.uuid as string)
  for (const b of blocksOf(m.content)) {
    if (b.type !== 'text') {
      continue
    }
    const n = t.textCounts.get(messageId) ?? 0
    t.textCounts.set(messageId, n + 1)
    if (typeof b.text === 'string' && b.text.trim() !== '') {
      t.lastTextKey = `${messageId}-t${n}`
    }
  }
}

const encoder = new TextEncoder()

/** 一个字符串按 UTF-8 占几个字节。不要自己一个字一个字数：那样读记录文件要慢十倍 */
export const utf8Bytes = (text: string): number => encoder.encode(text).length

/**
 * 读一段文字里完整的行（最后一个换行之前的），交给 feed，返回读掉了多少字节。
 * 最后一行没写完的留到下次；一个换行都没有就返回 0。
 * 给了 mark 就只交含有它的行，别的行直接跳过
 */
export const feedLines = (text: string, feed: (line: string) => void, mark = ''): number => {
  const end = text.lastIndexOf('\n')
  let hit = text.indexOf(mark)
  while (hit >= 0 && hit <= end) {
    const to = text.indexOf('\n', hit)
    const line = text.slice(text.lastIndexOf('\n', hit) + 1, to)
    if (line !== '') {
      feed(line)
    }
    hit = text.indexOf(mark, to + 1)
  }
  return end < 0 ? 0 : utf8Bytes(text.slice(0, end + 1))
}

/** 主记录文件的一段 */
export const feedChunk = (s: Scan, text: string): number => feedLines(text, line => feedLine(s, line))
