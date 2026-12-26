// 引擎报来的上下文占用、用量限额、提示缓存（session.measure，每次回复后推送），和它提前写的摘要。
// 限额是账号共用的：哪个会话读到了都存进全局存储，别的会话隔一会儿看一眼（见 register.tsx），换上最新的那份；
// 新会话一打开也能显示，并标明是多久前的。
// 缓存倒计时要自己走：计时器把"现在几点"写进 now，读它的横栏跟着重画。
// 新读数和计时器也交给 alerts.ts 看要不要提醒

import { atom, read, update } from 'claude-code'
import type { EngineInterface, SessionPromptCache, SessionUsage, Timer } from 'claude-code'

import type { Gauge, Limit } from '../types'
import { alertOnReading, alertOnTick } from './alerts'
import { leftText } from './format'
import { redraw, refreshWindow, windowSize } from './ledger'
import { isTurnRunning } from './live'
import { getSettings } from './settings'

const LIMITS_KEY = 'limits'

const EMPTY: Gauge = { context: null, limits: [], limitsAt: null, cache: null }

const gauge = atom({ plugin: 'nest-egg', key: 'gauge' } as const, EMPTY, { shape: 'gauge-3' })
const now = atom({ plugin: 'nest-egg', key: 'now' } as const, 0)

// Claude Code 提前写摘要时上下文有多大，0 是没有摘要。写好的一直留着，到压缩时才用掉
const summarySize = atom({ plugin: 'nest-egg', key: 'summarySize' } as const, 0)
// 那份摘要是几点开始写的，0 是不知道
const summaryAt = atom({ plugin: 'nest-egg', key: 'summaryAt' } as const, 0)

/** 画界面时调用：上下文、限额、缓存 */
export async function getGauge($: EngineInterface): Promise<Gauge> {
  return read($, gauge)
}

/** 画界面时调用：现在几点（毫秒）。缓存倒计时的字要变时走，平时每 SLOW 毫秒走 */
export async function getNow($: EngineInterface): Promise<number> {
  return read($, now)
}

/** 一个限额用了百分之几；过了重置时间，旧读数作废，为 null。at 是现在几点，0 表示还不知道 */
export const limitPercent = (l: Readonly<Limit>, at: number): number | null =>
  at > 0 && l.resetsAt !== null && l.resetsAt <= at ? null : l.percent

const LIMIT_ORDER = ['five_hour', 'seven_day']

/** 限额按 5 小时、本周、其余的顺序排 */
export const inOrder = (limits: readonly Limit[]): Limit[] => {
  const rank = ({ kind }: Limit) => (LIMIT_ORDER.includes(kind) ? LIMIT_ORDER.indexOf(kind) : LIMIT_ORDER.length)
  return [...limits].sort((a, b) => rank(a) - rank(b))
}

type Reading = Pick<SessionUsage, 'context' | 'rateLimits' | 'promptCache' | 'cost'>

/** 限额的一份读数：几点读到的，每个窗口用了多少 */
type Limits = { at: number; list: Limit[] }

const limitOf = (l: Readonly<SessionUsage['rateLimits'][number]>): Limit => {
  const t = l.resetsAt === undefined ? NaN : Date.parse(l.resetsAt)
  return { kind: l.kind, percent: l.percentUsed, resetsAt: Number.isFinite(t) ? t : null }
}

// 保温续过、之后没有新请求：引擎报的过期时间还是老的，用续到的那个。
// 新请求的过期时间总比续到的晚；对话压缩过（没报 recacheTokens）的话，续的是旧内容，不算
const cacheOf = (p: Readonly<SessionPromptCache>, before: Readonly<Gauge['cache']>): Gauge['cache'] => {
  const own = p.expiresAt ?? null
  const kept = before?.keptUntil ?? null
  const isKept = kept !== null && p.recacheTokens !== undefined && (own === null || own < kept)
  return {
    isWarm: p.isWarm || isKept,
    expiresAt: isKept ? kept : own,
    ttl: p.ttl,
    recache: p.recacheTokens ?? null,
    keptUntil: isKept ? kept : null,
  }
}

function lastMiss(cache: SessionPromptCache): Gauge['lastMiss'] {
  const why = cache.lastMissCauses?.find(c => c !== 'unknown')
  if (why === undefined) {
    return null
  }
  if (why === 'model_changed') {
    return 'model'
  }
  if (why === 'likely_server_side') {
    return 'server'
  }
  return why === 'ttl_expired_5m' || why === 'ttl_expired_1h' ? 'cacheExpired' : 'changed'
}

/**
 * 引擎的一次读数，换成横栏要的样子；limits 是要换上的限额，没有就留着原来的。
 * size 是上下文按多大算百分比；引擎自己给的百分比是按模型的窗口算的，不用
 */
const gaugeOf = (
  r: Readonly<Reading>,
  before: Readonly<Gauge>,
  limits: Readonly<Limits> | null,
  size: number,
): Gauge => {
  const c = r.context
  const p = r.promptCache
  return {
    lastMiss: p === undefined ? before.lastMiss ?? null : lastMiss(p),
    sessionUsd: r.cost === undefined ? before.sessionUsd ?? null : r.cost.hasUnknownPrice ? null : r.cost.usd,
    context:
      c.tokens !== undefined && size > 0
        ? { tokens: c.tokens, window: size, percent: Math.round((c.tokens / size) * 100) }
        : before.context,
    limits: limits?.list ?? before.limits,
    limitsAt: limits?.at ?? before.limitsAt,
    cache: p === undefined ? before.cache : cacheOf(p, before.cache),
  }
}

// 全局存储里的限额读数；不认识的丢掉
const storedLimits = (v: unknown): Limits | null => {
  const o = typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : null
  if (o === null || typeof o.at !== 'number' || !Array.isArray(o.list)) {
    return null
  }
  const list = o.list.filter(
    (l): l is Limit =>
      typeof l === 'object' &&
      l !== null &&
      typeof (l as Limit).kind === 'string' &&
      typeof (l as Limit).percent === 'number' &&
      ((l as Limit).resetsAt === null || typeof (l as Limit).resetsAt === 'number'),
  )
  return list.length > 0 ? { at: o.at, list } : null
}

async function savedLimits($: EngineInterface): Promise<Limits | null> {
  try {
    return storedLimits(await $.store.get(LIMITS_KEY))
  } catch {
    return null
  }
}

/** 晚到的读数，最多当它晚这么久 */
const LATE = 5 * 60_000

/**
 * 这个会话刚报来的 own，是不是比存着的旧。引擎等一次回复结束才报限额，报的却是回复开始时的：
 * 回复很长、别的会话同时也在用，刚报来的就可能更旧，换上去数字会往回跳。
 * 同一个窗口里额度只会越用越多，所以没有哪个窗口变多、却有变少或者不见了的，就是晚到的。
 * 存着的已经过了一阵，那是真的变少了（比如换了套餐），照新的来
 */
const isLate = (own: Readonly<Limits>, saved: Readonly<Limits>): boolean => {
  const moves = saved.list.map(s => {
    const l = own.list.find(x => x.kind === s.kind)
    return l === undefined ? -1 : Math.sign((l.resetsAt ?? 0) - (s.resetsAt ?? 0)) || Math.sign(l.percent - s.percent)
  })
  return own.at - saved.at < LATE && moves.includes(-1) && !moves.includes(1)
}

async function apply($: EngineInterface, r: Readonly<Reading>): Promise<void> {
  // 推来的读数里没有自动压缩的大小，另外问
  const engineCost = await refreshWindow($)
  const at = await $.clock.now()
  const own = r.rateLimits.length > 0 ? { at, list: r.rateLimits.map(limitOf) } : null
  const saved = own === null ? null : await savedLimits($)
  const newest = own !== null && saved !== null && isLate(own, saved) ? saved : own
  const reading = r.cost !== undefined ? r : { ...r, cost: engineCost }
  const next = await update($, gauge, g => gaugeOf(reading, g, newest, windowSize() || r.context.window))
  await update($, now, () => Math.floor(at / 1000) * 1000)
  if (own !== null && newest === own) {
    try {
      await $.store.set(LIMITS_KEY, own)
    } catch {
      // 存不了就只在本会话显示
    }
  }
  await alertOnReading($, next, at, own !== null)
}

/**
 * 别的会话读到了更新的限额，就换上。没有更新的就不写，免得界面白白重画。
 * 这里不提醒：用掉额度的那个会话自己会弹，开着的会话都弹一遍就太吵了
 */
export async function followLimits($: EngineInterface): Promise<void> {
  const saved = await savedLimits($)
  if (saved === null) {
    return
  }
  const isNewer = ({ limitsAt }: Readonly<Gauge>) => limitsAt === null || saved.at > limitsAt
  if (isNewer(await read($, gauge))) {
    await update($, gauge, g => (isNewer(g) ? { ...g, limits: saved.list, limitsAt: saved.at } : g))
  }
}

// 缓存还热、没在回复时，倒计时的字一变就走；平时每 SLOW 毫秒走一次，"多久前"和重置时间够用
const SLOW = 30_000
let lastTick = 0
// 下一次什么时候看；一共看过几次
let timer: Timer | null = null
let looks = 0

// 从 before 到 at，倒计时写出来的字变没变
const isNewText = (cache: Readonly<Gauge['cache']>, before: number, at: number): boolean =>
  cache !== null &&
  cache.isWarm &&
  cache.expiresAt !== null &&
  leftText(cache.expiresAt - before) !== leftText(cache.expiresAt - at)

// 有没有人在看这个会话：切到别的会话时 app 会离开，切回来再接上。问不到就当有人在看
async function isWatched($: EngineInterface): Promise<boolean> {
  try {
    return (await $.session.surfaces()).length > 0
  } catch {
    return true
  }
}

// 从 t 起过多少毫秒再看：倒计时的字要变（有人在看才算）、该提醒缓存快过期（离过期 line 秒），
// 哪个先到算哪个
const untilNext = (
  cache: Readonly<Gauge['cache']>,
  t: number,
  isShown: boolean,
  line: number | null,
): number => {
  if (cache === null || !cache.isWarm || cache.expiresAt === null || isTurnRunning()) {
    return SLOW
  }
  const at = Math.floor(t / 1000) * 1000
  let wait = SLOW
  for (let ms = 1000; isShown && ms < SLOW; ms += 1000) {
    if (isNewText(cache, at, at + ms)) {
      wait = at + ms - t
      break
    }
  }
  const alertIn = line === null ? 0 : cache.expiresAt - line * 1000 - t
  return alertIn > 0 ? Math.min(wait, alertIn) : wait
}

/**
 * 看一次：倒计时的字要不要变，要不要提醒缓存快过期。看完算好下一次什么时候看，不每秒醒来；
 * 所以读数变了、一轮结束、切回这个会话时，都要马上看一次，从那时重新算
 */
export async function tick($: EngineInterface): Promise<void> {
  const look = ++looks
  let wait = SLOW
  try {
    const t = await $.clock.now()
    const at = Math.floor(t / 1000) * 1000
    const g = await read($, gauge)
    const before = await read($, now)
    if ((!isTurnRunning() && isNewText(g.cache, before, at)) || t - lastTick >= SLOW) {
      lastTick = t
      await update($, now, () => at)
      // 详情面板不读 now（跟着倒计时重画的话，点击会落空）：有限额刚到重置时间，叫它重画这一次
      if (g.limits.some(l => l.resetsAt !== null && l.resetsAt > before && l.resetsAt <= at)) {
        await redraw($)
      }
    }
    await alertOnTick($, g, t, isTurnRunning(), await hasSummary($))
    wait = untilNext(g.cache, t, await isWatched($), (await getSettings($)).alerts.cache)
  } catch {
    // 这次没看成，过 SLOW 毫秒再看
  }
  // 看的时候又有人来看：由后来的那一次定，它看到的更新
  if (look === looks) {
    timer?.cancel()
    timer = $.clock.after(wait, () => {
      void tick($)
    })
  }
}

export function stopGauge(): void {
  looks++
  lastTick = 0
  timer?.cancel()
  timer = null
}

/**
 * 会话开始后调用（不阻塞）：先拿一次读数，然后开始走倒计时。限额有存着的就用存着的：
 * 重新加载插件也会走到这里，那时引擎给的还是上一次回复的，可能是几小时以前的，不能当成刚读到的
 */
export async function startGauge($: EngineInterface): Promise<void> {
  try {
    const usage = await $.session.usage()
    const hasSaved = (await savedLimits($)) !== null
    await apply($, hasSaved ? { ...usage, rateLimits: [] } : usage)
    await followLimits($)
  } catch {
    // 拿不到就先显示"—"，等下一次回复后的推送
  }
  await tick($)
}

/** 保温之后引擎的读数没跟着续时：按 mod 自己算的过期时间来，直到有新请求 */
export async function extendCache($: EngineInterface, expiresAt: number): Promise<void> {
  await update($, gauge, g =>
    g.cache === null ? g : { ...g, cache: { ...g.cache, isWarm: true, expiresAt, keptUntil: expiresAt } },
  )
}

// ---- Claude Code 提前写的摘要 ----

/** 上下文到这么多，Claude Code 才会趁你不在写摘要，你回来时才会换上摘要 */
export const BIG = 200_000

/** 下一条消息要带上多少 token */
export const sizeOf = (g: Readonly<Gauge>): number => Math.max(g.context?.tokens ?? 0, g.cache?.recache ?? 0)

/**
 * 有没有摘要（正在写也算）：有的话，缓存过期以后下一条消息会换上它，不用整段重写。
 * 对话不到 BIG 的不算：窗口小的，没到 BIG 就提前写好了，可是只在快满时用，回来时不换
 */
export async function hasSummary($: EngineInterface): Promise<boolean> {
  return (await read($, summarySize)) > 0 && sizeOf(await read($, gauge)) >= BIG
}

/** 手上那份摘要是几点开始写的；没有摘要是 null，不知道几点写的是 0 */
export async function summaryTime($: EngineInterface): Promise<number | null> {
  return (await hasSummary($)) ? read($, summaryAt) : null
}

// 设置里关了闲置压缩的，回来不会换上摘要，照样整段重写
async function isIdleCompactOn($: EngineInterface): Promise<boolean> {
  try {
    return (await $.settings.read({ key: 'idleCompaction' })) !== false
  } catch {
    // 读不了就当没改过，平常是开着的
    return true
  }
}

/** 主对话的摘要开始写时记下来；没写成、压缩时用掉了，就划掉 */
export async function noteSummary($: EngineInterface, isWritten: boolean): Promise<void> {
  // 一回复完就开始写，那时新读数还没推来，所以直接问
  const size = isWritten && (await isIdleCompactOn($)) ? ((await $.session.usage()).context.tokens ?? 0) : 0
  const at = await $.clock.now()
  await update($, summarySize, () => size)
  await update($, summaryAt, () => at)
}

/** 主对话的请求带了 size 个 token：比写摘要那时短了很多，就是清空过、退回去过，那份摘要用不上了 */
export async function dropStaleSummary($: EngineInterface, size: number): Promise<void> {
  if (size < (await read($, summarySize)) * 0.9) {
    await noteSummary($, false)
  }
}

/** 引擎推来了新读数：换上，重新对准倒计时 */
export async function takeReading($: EngineInterface, r: Readonly<Reading>): Promise<void> {
  try {
    await apply($, r)
  } catch {
    // 忽略，不挡引擎
  }
  await tick($)
}
