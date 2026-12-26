// 实时数据：每次请求结束时收到的用量（Meter），请求进行中收到了什么（Live），
// 主对话这一轮是不是还在进行。转圈那一行读这些；读不到记录文件时横栏也读 Meter

import { atom, read, update } from 'claude-code'
import type { EngineInterface, ModelUsage, TurnStepChunk } from 'claude-code'

import type { Live, Meter, Parts, RequestTokens } from '../types'
import { add, compact, contextOf, contextText, toolName, ZERO } from './format'
import { t as words } from './lang'
import { beginLedgerTurn, hasTranscript, windowSize } from './ledger'
import { PARTS } from './settings'

const EMPTY: Meter = {
  last: null,
  turn: null,
  durationMs: null,
  session: { requests: 0, tokens: ZERO },
  agents: { requests: 0, tokens: ZERO },
}

// 每个会话各自一份。改了 Meter 的字段就换 shape 标记：旧版本存下的值会被丢掉
const meter = atom({ plugin: 'nest-egg', key: 'meter' } as const, EMPTY, { shape: 'meter-4' })

// 主对话这次请求正在收什么。换了状态马上写，只是字数变了时最多每 LIVE_EVERY 毫秒写一次，
// 免得每流进一小块就让转圈那一行重画
const live = atom({ plugin: 'nest-egg', key: 'live' } as const, null as Live | null)
export const LIVE_EVERY = 300

/** 画界面时调用：每次请求结束时的用量 */
export async function getMeter($: EngineInterface): Promise<Meter> {
  return read($, meter)
}

/** 画界面时调用：主对话这次请求正在收什么 */
export async function getLive($: EngineInterface): Promise<Live | null> {
  return read($, live)
}

/** 写主对话这次请求的状态；写不进去也不耽误请求 */
export async function setLive($: EngineInterface, value: Live | null): Promise<void> {
  try {
    await update($, live, () => value)
  } catch {
    // 忽略
  }
}

// 主对话正在进行的那一轮：turn.start 到 turn.complete 之间
let runningTurnId: string | null = null
// 这一轮已经有请求结束了
let hasRequestEnded = false

export const startTurn = (turnId: string): void => {
  beginLedgerTurn(turnId)
  runningTurnId = turnId
  hasRequestEnded = false
}
/** 主对话的一次请求结束了 */
export const endRequest = (): void => {
  hasRequestEnded = true
}
export const endTurn = (): void => {
  runningTurnId = null
}
export const isTurnRunning = (): boolean => runningTurnId !== null

/** 记录文件里最后一轮是不是正在进行的这一轮：第一次请求结束以前，文件里最后的还是上一轮 */
export const isLastTurnRunning = (): boolean => runningTurnId !== null && hasRequestEnded

export const fromUsage = (u: Readonly<ModelUsage>): RequestTokens => ({
  input: u.input_tokens,
  output: u.output_tokens,
  cacheRead: u.cache_read_input_tokens,
  cacheWrite: u.cache_creation_input_tokens,
})

/**
 * 记下一次请求结束时的用量。读不到记录文件时跟着对话保存（lasts），
 * 恢复、分叉时带回来；读得到时不保存，免得每轮往记录文件里多写一份
 */
export async function recordRequest(
  $: EngineInterface,
  turnId: string,
  agentId: string | undefined,
  req: RequestTokens,
): Promise<void> {
  const change = (m: Meter): Meter => {
    if (agentId !== undefined) {
      return { ...m, agents: { requests: m.agents.requests + 1, tokens: add(m.agents.tokens, req) } }
    }
    return {
      ...m,
      last: req,
      durationMs: null,
      turn:
        m.turn !== null && m.turn.turnId === turnId
          ? { turnId, requests: m.turn.requests + 1, tokens: add(m.turn.tokens, req) }
          : { turnId, requests: 1, tokens: req },
      session: { requests: m.session.requests + 1, tokens: add(m.session.tokens, req) },
    }
  }
  if (hasTranscript()) {
    await update($, meter, change)
  } else {
    await update($, meter, change, { lasts: 'transcript' })
  }
}

/** 整轮读数含各步，补差额而非再累计一次。只有整轮读数时不把它当最后一次请求的上下文。 */
export async function finishMeter(
  $: EngineInterface, turnId: string, durationMs: number, usage?: ModelUsage,
): Promise<void> {
  const m = await getMeter($)
  if (m.turn?.turnId !== turnId && usage === undefined) {
    return
  }
  await update($, meter, current => {
    const own = current.turn?.turnId === turnId ? current.turn : null
    if (usage === undefined) {
      return own === null ? current : { ...current, durationMs }
    }
    const tokens = fromUsage(usage)
    const previous = own?.tokens ?? ZERO
    const delta = {
      input: tokens.input - previous.input,
      output: tokens.output - previous.output,
      cacheRead: tokens.cacheRead - previous.cacheRead,
      cacheWrite: tokens.cacheWrite - previous.cacheWrite,
    }
    return {
      ...current,
      durationMs,
      last: own === null ? null : current.last,
      turn: { turnId, requests: own?.requests ?? 0, tokens },
      session: { ...current.session, tokens: add(current.session.tokens, delta) },
    }
  }, hasTranscript() ? {} : { lasts: 'transcript' })
}

// 转圈那一行现在有的几项
type SpinTexts = Partial<Record<Parts['spin'], string>>

// 这一轮到目前为止的请求次数、输出，最近一次请求后的上下文。
// 这一行的文字一直在换，只放三个数；完整的在回复下面和横栏里
const statsTexts = (m: Readonly<Meter>): SpinTexts => {
  const t = m.turn
  if (t === null || m.last === null || t.turnId !== runningTurnId) {
    return {}
  }
  const w = words()
  return {
    requests: w.foot.requests(t.requests),
    output: w.longTokens.output(compact(t.tokens.output)),
    context: contextText(contextOf(m.last), windowSize()),
  }
}

// 这次请求的状态：在想 / 在准备调用 Bash / 在写回复，和已收字数（不是 token 数）
const liveTexts = (l: Readonly<Live> | null): SpinTexts => {
  if (l === null || l.turnId !== runningTurnId) {
    return {}
  }
  const w = words().spin
  return {
    phase: l.phase === 'tool' ? w.tool(toolName(l.tool)) : w[l.phase],
    ...(l.chars > 0 ? { chars: w.chars(compact(l.chars)) } : {}),
  }
}

/**
 * 转圈那一行加的字：准确统计在前（位置不动），这次请求的状态在后；一样都没有时为 null。
 * hides 是关掉了的那几项
 */
export const spinnerText = (
  m: Readonly<Meter>,
  l: Readonly<Live> | null,
  hides: readonly Parts['spin'][],
): string | null => {
  const texts: SpinTexts = { ...statsTexts(m), ...liveTexts(l) }
  const parts = PARTS.spin.filter(p => !hides.includes(p)).flatMap(p => texts[p] ?? [])
  return parts.length > 0 ? parts.join(' · ') : null
}

/** 流进来的一块：这次请求接下来的状态和字数 */
export const nextLive = (l: Readonly<Live>, chunk: TurnStepChunk): Live => {
  switch (chunk.kind) {
    case 'thinking':
      return { ...l, phase: 'thinking', chars: l.chars + chunk.text.length }
    case 'text':
      return { ...l, phase: 'text', chars: l.chars + chunk.text.length }
    case 'tool':
      return { ...l, phase: 'tool', tool: chunk.name }
    case 'input':
      return { ...l, chars: l.chars + chunk.json.length }
    default:
      return { ...l }
  }
}
