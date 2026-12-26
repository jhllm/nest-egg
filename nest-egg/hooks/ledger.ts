// 请求账本：以会话记录文件为准。打开会话后读一遍（不耽误第一条消息），
// 之后每次请求结束、每轮结束再读新增的部分。主对话、子代理、幕后请求各自的文件都读。
//
// 读到的东西放在模块变量里（模块重新加载时清空，下次从头读一遍），
// 每读到新内容就把 scanVersion 加 1，读它的横栏和回复跟着重画。
// 画界面时只读这里的变量，不调用会写东西的功能

import { atom, read, update } from 'claude-code'
import type { EngineInterface, SessionUsage } from 'claude-code'

import type { Meter, RequestTokens, Tally } from '../types'
import {
  agentIdOf,
  agentsByTurn,
  feedAgentChunk,
  metaNameOf,
  newAgentFile,
  NO_AGENTS,
  sumAgents,
  taskNameOf,
  turnOf,
} from './agents'
import type { AgentFile, AgentSum } from './agents'
import { callKindOf, CALLS_NAME, feedCallChunk, newCallFile } from './calls'
import type { CallFile, CallKind } from './calls'
import { add, contextOf } from './format'
import { getLast, modelNow } from './last'
import { addBills, billOf, NO_BILL, sumBills, totalCost } from './price'
import type { Bill } from './price'
import { checkRead, fileGeneration, filesUnder, readNew } from './reader'
import { getSettings } from './settings'
import type { Found } from './reader'
import {
  allTurns,
  currentTurn,
  feedChunk,
  isOpenKey,
  lookup,
  mainTotal,
  newScan,
  ownOf,
  writeCauseOf,
} from './transcript'
import type { MainReq, Scan, TurnStats, WriteCause } from './transcript'

const scanVersion = atom({ plugin: 'nest-egg', key: 'scanVersion' } as const, 0)

let scan: Scan | null = null
let scanError = ''
let agentFiles = new Map<string, AgentFile>()
let agentTotal: AgentSum = NO_AGENTS
let agentTurns = new Map<number, AgentSum>()
let callFile: CallFile | null = null
let contextWindow = 0
let compactLine = 0
let scanning: Promise<void> | null = null
let isQueued = false

// 记住新一轮开始前的文件累计。落盘时直接切回账本，不把同一次请求再加一次。
let baseline: { id: string; source: Scan; main: Tally } | null = null
export function beginLedgerTurn(id: string): void {
  baseline = scan !== null && hasTranscript() ? { id, source: scan, main: mainTotal(scan) } : null
}

export function resetLedger(): void {
  baseline = null
  scan = null
  scanError = ''
  isQueued = false
  agentFiles = new Map()
  agentTotal = NO_AGENTS
  agentTurns = new Map()
  callFile = null
}

/** 画界面时调用：记录文件每读到新内容就重画 */
export async function watchScan($: EngineInterface): Promise<void> {
  await read($, scanVersion)
}

/** 让读账本的横栏和回复重画一次 */
export async function redraw($: EngineInterface): Promise<void> {
  await update($, scanVersion, v => v + 1)
}

/** 上下文按多大算百分比；还不知道时为 0 */
export const windowSize = (): number => contextWindow

/** 记录文件读得到、也读出了请求。否则（读不到，或者格式变了读不懂）退回实时数据 */
export const hasTranscript = (): boolean =>
  scan !== null && scanError === '' && mainTotal(scan).requests > 0

/** 横栏要的数字 */
export type BandData = {
  /** 主对话最近一次请求 */
  last: RequestTokens | null
  /** 主对话最近一轮的合计 */
  turn: Tally | null
  /** 整个会话：主对话加子代理 */
  session: Tally
  /** 其中子代理的请求次数 */
  agentRequests: number
}

/** 横栏的数字：记录文件读得到就用它，读不到用实时收到的 */
export const bandData = (m: Readonly<Meter>): BandData => {
  if (scan !== null && hasTranscript()) {
    const main = mainTotal(scan)
    if (baseline?.source === scan && m.turn?.turnId === baseline.id &&
        main.requests < baseline.main.requests + m.turn.requests) {
      return {
        last: m.last, turn: m.turn, agentRequests: agentTotal.requests,
        session: {
          requests: baseline.main.requests + m.turn.requests + agentTotal.requests,
          tokens: add(add(baseline.main.tokens, m.turn.tokens), agentTotal.tokens),
        },
      }
    }
    return {
      last: scan.last?.tokens ?? null,
      turn: currentTurn(scan),
      session: { requests: main.requests + agentTotal.requests, tokens: add(main.tokens, agentTotal.tokens) },
      agentRequests: agentTotal.requests,
    }
  }
  return {
    last: m.last,
    turn: m.turn,
    session: { requests: m.session.requests + m.agents.requests, tokens: add(m.session.tokens, m.agents.tokens) },
    agentRequests: m.agents.requests,
  }
}

/** 自动压缩：离压缩线还有多远，上次是什么时候 */
export type CompactData = {
  /** 上下文到多大就自动压缩；关了自动压缩、还不知道时为 0 */
  line: number
  /** 最近一次请求以后上下文有多大；刚压缩过、还没有请求时不知道，为 null */
  used: number | null
  /** 最近一次回复写完的时间；不知道时为 null */
  endedAt: number | null
  /** 最近一次请求是几点发出的；不知道时为 null */
  sentAt: number | null
  /** 最近一次压缩：几点，是不是自动的，是不是头一轮（之后你还没发过新消息） */
  last: { at: number; isAuto: boolean; isFresh: boolean } | null
}

/** 横栏上的自动压缩提示要的数字：记录文件读得到就用它，读不到用实时收到的 */
export const compactData = (m: Readonly<Meter>): CompactData => {
  if (scan === null || !hasTranscript()) {
    return { line: compactLine, used: m.last === null ? null : contextOf(m.last), endedAt: null, sentAt: null, last: null }
  }
  const { last, isCompacted, endedAt, compacted: c, open, recent } = scan
  return {
    line: compactLine,
    used: last === null || isCompacted ? null : contextOf(last.tokens),
    endedAt,
    sentAt: recent.at(-1)?.at ?? null,
    last: c === null ? null : { at: c.at, isAuto: c.isAuto, isFresh: c.turn === null || c.turn === open?.index },
  }
}

/** 一段回复下面要挂的统计 */
export type FootData = {
  /** 这一轮主对话的 */
  stats: TurnStats
  /** 它开始的子代理的 */
  agents: AgentSum
  /** 主对话、子代理、这段时间里的幕后请求一共多少美元；有一次没有价格就是 null */
  cost: number | null
  /** 是不是最后一轮 */
  isLast: boolean
}

// 这一轮进行的时候发的幕后请求，比如搜网页、压缩对话。保温在两轮之间，不会算进来
const callsIn = ({ startedAt, durationMs }: Readonly<TurnStats>): Bill =>
  startedAt === null || durationMs === null
    ? NO_BILL
    : billOf(
        [...(callFile?.calls.values() ?? [])].filter(
          c => c.at !== null && c.at >= startedAt && c.at <= startedAt + durationMs,
        ),
      )

export const footData = (key: string): FootData | undefined => {
  const s = scan
  const stats = s === null ? undefined : lookup(s, key)
  if (s === null || stats === undefined) {
    return undefined
  }
  const agents = agentTurns.get(stats.index) ?? NO_AGENTS
  const { costs, unpriced } = sumBills([billOf(stats.requests), agents, callsIn(stats)])
  return { stats, agents, cost: unpriced > 0 ? null : totalCost(costs), isLast: isOpenKey(s, key) }
}

/** 主对话刚结束的这次请求为什么写缓存；记录文件读不到、还没写到它时是 undefined */
export const writeCause = (t: Readonly<RequestTokens>): WriteCause | undefined =>
  scan === null ? undefined : writeCauseOf(scan, t)

/** 一个子代理：任务名、用的模型、哪一轮开的（不知道是 -1）、合计 */
export type AgentDetail = { id: string; name: string; models: string[]; turn: number; bill: Bill }

/** 一轮：主对话自己的合计，和这一轮开的子代理。从上一个会话抄过来的请求不在里面 */
export type TurnDetail = { stats: TurnStats; bill: Bill; agents: AgentDetail[] }

/** 一种幕后请求的合计 */
export type CallDetail = CallKind & { bill: Bill }

/** 详情面板要的：每一轮、每个子代理（都是旧的在前）、每种幕后请求，和各自的合计 */
export type DetailData = {
  turns: TurnDetail[]
  agents: AgentDetail[]
  calls: CallDetail[]
  total: { main: Bill; agents: Bill; calls: Bill }
  /** 是接着上一个会话聊的：更早的轮在那边，不在这里 */
  isContinued: boolean
}

/** 记录文件读不到，或者还没有请求时是 null */
export const detailData = (): DetailData | null => {
  const s = scan
  if (s === null || !hasTranscript()) {
    return null
  }
  const agents = [...agentFiles.values()]
    .filter(a => a.byRequest.size > 0)
    .sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0))
    .map(a => {
      const requests = [...a.byRequest.values()]
      return {
        id: a.id,
        name: a.name ?? '',
        models: [...new Set(requests.map(r => r.model))],
        turn: turnOf(a, s.starts),
        bill: billOf(requests),
      }
    })
  const all = allTurns(s)
  const turns = all.flatMap(stats => {
    const requests = ownOf(stats.requests)
    const bill = billOf(requests)
    const own = agents.filter(a => a.turn === stats.index)
    return requests.length === 0 ? [] : [{ stats: { ...stats, requests, tokens: bill.tokens }, bill, agents: own }]
  })
  const calls: CallDetail[] = []
  for (const c of callFile?.calls.values() ?? []) {
    const kind = callKindOf(c)
    const same = calls.find(x => x.kind === kind.kind && x.name === kind.name)
    if (same === undefined) {
      calls.push({ ...kind, bill: billOf([c]) })
    } else {
      same.bill = addBills(same.bill, billOf([c]))
    }
  }
  const totalOf = (list: readonly { bill: Bill }[]) => sumBills(list.map(x => x.bill))
  return {
    turns,
    agents,
    calls,
    total: { main: totalOf(turns), agents: totalOf(agents), calls: totalOf(calls) },
    isContinued: all.some(x => x.requests.some(r => r.isCopied)),
  }
}

/** 自动保温只续有效期 1 小时的缓存 */
const KEPT_MS = 60 * 60_000

/** 这次请求发出时，缓存靠保温还热着：读不到就不是过期，是别的变了 */
export const wasKept = (r: Readonly<MainReq>): boolean => {
  const at = r.at
  return (
    at !== null &&
    [...(callFile?.calls.values() ?? [])].some(
      c => callKindOf(c).kind === 'keep' && c.tokens.cacheRead > 0 && c.at !== null && c.at < at && at - c.at < KEPT_MS,
    )
  )
}

// ---- 读文件 ----

/** 主记录文件旁边放子代理和幕后请求的文件夹：/…/<会话>.jsonl → /…/<会话>/subagents */
export const sideDir = (path: string): string => `${path.replace(/\.jsonl$/, '')}/subagents`

async function readSide($: EngineInterface, path: string): Promise<boolean> {
  const ticket = fileGeneration()
  const dir = sideDir(path)
  const files = await filesUnder($, dir)
  let isChanged = false
  for (const f of files) {
    checkRead(ticket)
    const id = agentIdOf(f.name)
    if (id !== null) {
      const meta = f.path.slice(0, -f.name.length) + metaNameOf(id)
      isChanged = (await readAgent($, f, id, files.some(x => x.path === meta) ? meta : null)) || isChanged
    } else if (f.path === `${dir}/model-calls/${CALLS_NAME}`) {
      isChanged = (await readCalls($, f)) || isChanged
    }
  }
  return isChanged
}

// meta 是写着任务名的文件；没有时为 null
async function readAgent($: EngineInterface, f: Readonly<Found>, id: string, meta: string | null): Promise<boolean> {
  const ticket = fileGeneration()
  let a = agentFiles.get(f.path)
  if (a === undefined || f.size < a.offset) {
    a = newAgentFile(f.path, id)
    agentFiles.set(f.path, a)
  }
  const target = a
  const before = target.offset
  await readNew($, target, f.size, text => feedAgentChunk(target, text))
  checkRead(ticket)
  if (target.name === null && meta !== null) {
    try {
      target.name = taskNameOf(await $.fs.read(meta))
      return true
    } catch {
      // 下次再读
    }
  }
  return target.offset !== before
}

async function readCalls($: EngineInterface, { path, size }: Readonly<Found>): Promise<boolean> {
  if (callFile === null || callFile.path !== path || size < callFile.offset) {
    callFile = newCallFile(path)
  }
  const f = callFile
  const before = f.offset
  await readNew($, f, size, text => feedCallChunk(f, text, scan?.last?.model ?? ''))
  return f.offset !== before
}

// 从上次停下的地方读到文件末尾；读到新内容时返回 true
async function readAll($: EngineInterface): Promise<boolean> {
  const ticket = fileGeneration()
  if ((await getSettings($)).historyScope === 'live') {
    return false
  }
  checkRead(ticket)
  const { transcriptPath: path } = await $.session.info()
  checkRead(ticket)
  if (path === '') {
    // 这个会话不存记录文件
    const wasRead = scan !== null
    scan = null
    return wasRead
  }
  const { size, isLink } = await $.fs.stat(path)
  checkRead(ticket)
  if (isLink) {
    resetLedger()
    return true
  }
  let isChanged = false
  // 换了文件（/clear 之后），或者文件变短了：从头读
  if (scan === null || scan.path !== path || size < scan.offset) {
    scan = newScan(path)
    agentFiles = new Map()
    callFile = null
    isChanged = true
  }
  const s = scan
  const before = s.offset
  await readNew($, s, size, text => feedChunk(s, text))
  checkRead(ticket)
  isChanged ||= s.offset !== before
  isChanged = (await readSide($, path)) || isChanged
  checkRead(ticket)
  if (isChanged) {
    agentTotal = sumAgents(agentFiles.values())
    agentTurns = agentsByTurn(agentFiles.values(), s.starts)
  }
  return isChanged
}

async function readUntilDone($: EngineInterface): Promise<void> {
  try {
    while (isQueued) {
      isQueued = false
      const ticket = fileGeneration()
      let isChanged: boolean
      let error = ''
      try {
        isChanged = await readAll($)
      } catch (err) {
        error = err instanceof Error ? err.message : String(err)
        isChanged = true
      }
      if (ticket !== fileGeneration()) {
        continue
      }
      isChanged ||= error !== scanError
      scanError = error
      if (isChanged) {
        await update($, scanVersion, v => v + 1)
      }
    }
  } finally {
    scanning = null
  }
}

/** 读新增的部分，读完才返回。同一时间只读一遍；读的时候又有人要读，读完再来一遍 */
export async function rescan($: EngineInterface): Promise<void> {
  isQueued = true
  scanning ??= readUntilDone($)
  await scanning
}

// ---- 上下文按多大算百分比 ----

const WINDOWS_KEY = 'windows'
const DAY = 86_400_000

/** 记下的大小这么久没再见到就不用了：服务器可能已经改了 */
const SEEN_KEEP = 30 * DAY

/** 某个模型的自动压缩大小，最近一次是几点见到的 */
type Seen = { size: number; at: number }

// 全局存储里每个模型记下的大小；不认识的丢掉
const seenWindows = (v: unknown): Record<string, Seen> =>
  Object.fromEntries(
    Object.entries(typeof v === 'object' && v !== null ? (v as Record<string, Partial<Seen> | null>) : {}).filter(
      (x): x is [string, Seen] => typeof x[1]?.size === 'number' && typeof x[1].at === 'number',
    ),
  )

/** 本会话刚记过的，没变就不碰存储 */
let noted: (Seen & { model: string }) | null = null

// 记下这个模型的自动压缩大小，所有会话共用。没变的话一天写一次。
// 更大的不记：开头就很长的对话，引擎会单独给它放宽，别的会话用不上
async function noteWindow($: EngineInterface, model: string, size: number): Promise<void> {
  const at = await $.clock.now()
  if (model === '' || (noted?.model === model && noted.size === size && at - noted.at < DAY)) {
    return
  }
  try {
    const all = seenWindows(await $.store.get(WINDOWS_KEY))
    const before = all[model]
    const age = before === undefined ? Infinity : at - before.at
    if (before === undefined || size < before.size || age >= (size === before.size ? DAY : SEEN_KEEP)) {
      await $.store.set(WINDOWS_KEY, { ...all, [model]: { size, at } })
    }
    noted = { model, size, at }
  } catch {
    // 记不了的话，会话重新打开时按引擎报的算
  }
}

// 记下的大小；没有、太旧都是 null
async function seenWindow($: EngineInterface, model: string): Promise<number | null> {
  try {
    const seen = seenWindows(await $.store.get(WINDOWS_KEY))[model]
    return seen !== undefined && (await $.clock.now()) - seen.at < SEEN_KEEP ? seen.size : null
  } catch {
    return null
  }
}

/**
 * 问引擎上下文按多大算百分比（本地估算，不发请求，不花 token）：和 Claude 自带的明细一样，
 * 按自动压缩的大小；引擎没说时按模型自己的窗口。变了就重画。
 * 会话重新打开以后，引擎要发过一次请求才按服务器定的大小压缩，在那之前报的是模型自己的窗口，
 * 所以先用记下的。你自己设的大小一打开就报得对；比记下的还长的对话，引擎不会按它压缩：都照引擎的。
 * 压缩线也在这时问到：总比大小少那么多，换成记下的大小就跟着挪
 */
export async function refreshWindow($: EngineInterface): Promise<SessionUsage['cost']> {
  try {
    const { context, cost } = await $.session.usage({ breakdown: 'summary' })
    const b = context.breakdown
    let size = b?.rawMaxTokens ?? context.window
    // 关了自动压缩的，没有压缩线
    const spare = b?.autoCompactThreshold === undefined ? null : size - b.autoCompactThreshold
    const source = b?.autocompactSource
    if (source === 'experiment' || source === 'clientdata') {
      await noteWindow($, await modelNow($), size)
    } else if (source === 'model-default' && (await getLast($)) === null) {
      const seen = await seenWindow($, await modelNow($))
      size = seen !== null && seen < size && (context.tokens ?? 0) < seen ? seen : size
    }
    const line = spare === null ? 0 : size - spare
    if (size !== contextWindow || line !== compactLine) {
      contextWindow = size
      compactLine = line
      await redraw($)
    }
    return cost
  } catch {
    // 拿不到就写 token 数
  }
}
