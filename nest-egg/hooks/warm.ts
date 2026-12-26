// 手动保温（/nest-egg 保温）：把主对话上一次请求原样再发一次，后面接一句话。
// 前面整段从缓存读，读一次就续上有效期；这一问一答不写进对话。
// 回报读到多少缓存、花了多少、引擎显示的过期时间变没变。自动保温和自动测也用这里的 send

import type { EngineInterface, ModelCompleteResult, SessionPromptCache, SessionUsage } from 'claude-code'

import { clockText, compact, dollars, ZERO } from './format'
import { extendCache, followLimits, getGauge, limitPercent } from './gauge'
import { limitName, t } from './lang'
import { getLast, modelNow } from './last'
import { isTurnRunning } from './live'
import { costsOf, totalCost } from './price'
import { confirmedSettings, isWarmPaused } from './settings'

/** 回复上限：只要缓存被读一次，回复越短越省 */
export const CAP = 16

export const TTL_MS = { '5m': 5 * 60_000, '1h': 60 * 60_000 } as const

// 复用普通账本的模型表，包括长上下文分档。未知价格不能按零或按 Opus 代替。
export const estimate = (amount: number | null): string => amount === null ? '—' : dollars(amount)
export const plus = (a: number | null, b: number | null): number | null =>
  a === null || b === null ? null : a + b

export const rewrite = (model: string, tokens: number, ttl: '5m' | '1h'): number | null =>
  costsOf(model, { ...ZERO, cacheWrite: tokens }, {
    isFast: false, searches: 0, write1h: ttl === '1h' ? tokens : 0,
  })?.cacheWrite ?? null

export const readPrice = (model: string, tokens: number): number | null =>
  costsOf(model, { ...ZERO, cacheRead: tokens }, { isFast: false, searches: 0, write1h: 0 })?.cacheRead ?? null

export const savedBy = (model: string, tokens: number, ttl: '5m' | '1h'): number | null => {
  const write = rewrite(model, tokens, ttl)
  const read = readPrice(model, tokens)
  return write === null || read === null ? null : write - read
}

// 引擎报的缓存读数原样写出来，没发的时候看得清为什么
export const cacheText = (c: Readonly<SessionPromptCache> | undefined, at: number): string =>
  c === undefined
    ? t().warm.noReading
    : t().warm.reading(c.isWarm, c.expiresAt === undefined ? '' : clockText(c.expiresAt), clockText(at))

// 用满的限额各写一行：发不出去多半是这个
export const limitLines = (limits: SessionUsage['rateLimits'], at: number): string[] =>
  limits.filter(l => l.percentUsed >= 100 && !(l.resetsAt !== undefined && Date.parse(l.resetsAt) <= at))
    .map(l => t().warm.limitUsed(limitName(l.kind)))

export const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err))

/** 一次保温请求的花费：读没读到缓存（读到九成以上算读到）、花了多少、同样内容过期后重写要多少 */
export const costOf = (u: ModelCompleteResult['usage'], ttl: '5m' | '1h', model: string) => {
  const total = u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens
  const costs = costsOf(model, {
    input: u.input_tokens, output: u.output_tokens,
    cacheRead: u.cache_read_input_tokens, cacheWrite: u.cache_creation_input_tokens,
  }, { isFast: false, searches: 0, write1h: ttl === '1h' ? u.cache_creation_input_tokens : 0 })
  return {
    total,
    isHit: total > 0 && u.cache_read_input_tokens / total >= 0.9,
    cost: costs === null ? null : totalCost(costs),
    redo: rewrite(model, u.cache_read_input_tokens, ttl),
  }
}

/** 没发成的原因 */
export const failText = (r: ModelCompleteResult): string =>
  r.isAnswered ? '' : r.reason === 'api-error' ? t().warm.apiError(String(r.status ?? ''), r.error) : r.reason

type Check = { kind: 'auto' | 'test'; epoch: number; id: string; model: string; deadline: number; times?: number }

let active: AbortController | null = null
export function abortWarm(): void {
  active?.abort()
}

/** 三个入口共用闸门。绝不因 400 移除输出上限重发。 */
export async function send($: EngineInterface, check?: Check): Promise<{ r: ModelCompleteResult; model: string }> {
  const w = t().warm
  if (active !== null || isTurnRunning()) {
    throw new Error(w.busy)
  }
  const controller = new AbortController()
  active = controller
  try {
    const last = await getLast($)
    const effort = last?.effort ?? null
    const model = await modelNow($)
    if (model === '' || (last !== null && last.model !== model)) {
      throw new Error(w.newModel)
    }
    const usage = await $.session.usage()
    if (check !== undefined) {
      const id = await $.session.id()
      const s = await confirmedSettings($)
      const max = s.keepTimesBySession[id] ?? s.keepTimes
      if (isWarmPaused() || s.keepEpoch !== check.epoch || check.id !== id || model !== check.model ||
        (check.kind === 'auto' && (max <= (check.times ?? 0) || usage.promptCache?.ttl !== '1h'
          || usage.promptCache.recacheTokens === undefined))) {
        throw new Error(w.stopped)
      }
    }
    await followLimits($)
    const shared = await getGauge($)
    const now = await $.clock.now()
    const full = limitLines(usage.rateLimits, now)
    if (shared.limits.some(l => (limitPercent(l, now) ?? 0) >= 100)) {
      throw new Error(t().auto.why.limit)
    }
    // 长工具调用后引擎的到期读数可能仍属于上一轮。比最近主请求还早的读数不能否定新命中。
    const reported = usage.promptCache?.expiresAt
    if (check?.kind === 'auto' && check.times === 0 && (shared.cache?.keptUntil ?? 0) <= now &&
        (reported === undefined || last === null || (reported > last.at && reported <= now))) {
      throw new Error(w.cold)
    }
    if (full.length > 0) {
      throw new Error(full.join('\n'))
    }
    if (controller.signal.aborted || isTurnRunning() ||
        (check === undefined ? (usage.promptCache?.expiresAt ?? 0) <= now : now >= check.deadline)) {
      throw new Error(w.stopped)
    }
    const r = await $.model.complete({
      from: {}, prompt: w.prompt, maxTokens: CAP, timeoutMs: 30_000,
      ...(effort === null ? {} : { effort }),
    }, { signal: controller.signal })
    if (controller.signal.aborted) {
      throw new Error(w.stopped)
    }
    return { r, model: r.isAnswered ? r.model || model : model }
  } finally {
    active = null
  }
}

/** 手动保温一次，回一段说明 */
export async function keepWarm($: EngineInterface): Promise<string> {
  const w = t().warm
  if (isTurnRunning()) {
    return w.turnRunning
  }
  const usage = await $.session.usage()
  const before = usage.promptCache
  const at = await $.clock.now()
  // 只看过期时间：引擎的"热"还要求上一次请求写入过新缓存，只读缓存的请求（比如重新加载后那次）会被标成不热
  if (before?.expiresAt === undefined || before.expiresAt <= at) {
    return `${w.cold}\n· ${cacheText(before, at)}`
  }
  const last = await getLast($)
  if (last !== null && last.model !== (await modelNow($))) {
    return w.newModel
  }
  const limits = limitLines(usage.rateLimits, at)
  if (limits.length > 0) {
    return [w.title, ...limits].join('\n')
  }
  const lines = [w.title]
  if (!before.isWarm) {
    lines.push(w.notWarm(clockText(before.expiresAt)))
  }

  let sent: Awaited<ReturnType<typeof send>>
  try {
    sent = await send($)
  } catch (err) {
    return [...lines, w.refused(errorText(err))].join('\n')
  }
  const { r, model } = sent
  const u = r.usage
  const { total, isHit, cost, redo } = costOf(u, before.ttl, model)

  if (!r.isAnswered && total === 0) {
    lines.push(
      w.failed(failText(r)),
      ...limitLines(usage.rateLimits, at),
    )
    return lines.join('\n')
  }
  lines.push(
    w.tokens({
      read: compact(u.cache_read_input_tokens),
      write: compact(u.cache_creation_input_tokens),
      input: compact(u.input_tokens),
      output: compact(u.output_tokens),
    }) + (r.isAnswered ? w.reply(r.text.trim().slice(0, 10)) : w.reason(r.reason)),
  )
  try {
    // 对话里记一行（灰色提示，不发给模型）：这次请求本身不写进对话，不记就翻不到
    $.ui.log(w.log(compact(u.cache_read_input_tokens), compact(u.cache_creation_input_tokens), estimate(cost)))
  } catch {
    // 记不了就算了，命令输出里有
  }
  if (cost === null || redo === null) {
    lines.push(w.unpriced)
  } else if (isHit) {
    lines.push(w.hit(estimate(cost), estimate(redo), before.ttl))
  } else {
    lines.push(w.miss(estimate(cost)))
  }

  // 若失败时仍有用量，照实显示，但不据此延长本机的倒计时。
  if (!r.isAnswered) {
    lines.push(w.failed(failText(r)))
    return lines.join('\n')
  }

  // 引擎那边的过期时间跟着续了没有
  const after = (await $.session.usage()).promptCache
  const moved = after?.expiresAt !== undefined && after.expiresAt > before.expiresAt + 1000
  const was = clockText(before.expiresAt)
  if (moved) {
    lines.push(w.moved(was, clockText(after.expiresAt!)))
  } else if (isHit) {
    const mine = at + TTL_MS[before.ttl]
    await extendCache($, mine)
    lines.push(w.kept(was, clockText(mine)))
  } else {
    lines.push(w.still(was))
  }
  lines.push(w.confirm(was))
  return lines.join('\n')
}
