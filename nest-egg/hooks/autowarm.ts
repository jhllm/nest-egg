// 自动保温：回复结束后一直没有新消息，缓存快过期时自己续一次；连着续够次数就停，你一发消息就从头数。
// 次数是所有会话共用的设置，也可以给某一个会话单独设。
// 只管有效期 1 小时的缓存。
//
// Claude Code 写好了摘要就不续：你回来时会直接换上摘要，续了也用不上。上下文到 20 万 token，
// 它一般在你离开后第 54 分钟写；可是限额快用完、写失败的时候没有，你回来就要整段重写。
// 所以这么大的晚一点续，先等它写，快过期了还没有摘要才续
//
// 每次只约下一次检查，唤醒后重新核对实际时间。睡过头已过期不发。
// 什么时候过期自己算，只认主对话的请求和保温，不照引擎报的：回复结束后、重新加载插件后，
// 引擎自己还会发请求，它报的时间跟着往后挪，可那些请求不一定读过这段对话，照着掐点可能就晚了。
// 发的是主对话上一次请求加一句话（见 warm.ts），不写进对话

import { atom, read, update } from 'claude-code'
import type { EngineInterface, Timer, TurnStepInput } from 'claude-code'

import type { Gauge, Keep, LastRequest, RequestTokens } from '../types'
import { isOffWord, isOnWord } from './alerts'
import { clockText, compact, durationText } from './format'
import { BIG, dropStaleSummary, extendCache, followLimits, getGauge, hasSummary, sizeOf } from './gauge'
import { t } from './lang'
import { getLast, lastEnded, lastStarted, modelNow, resetLast } from './last'
import { isTurnRunning } from './live'
import { changeSettings, getSettings, KEEP_DEFAULT, KEEP_MAX, loadSettings } from './settings'
import { abortWarm, costOf, errorText, estimate, failText, plus, readPrice, rewrite, savedBy, send, TTL_MS } from './warm'
import { cancelAutoTest, isAutoTestRunning, resetAutoTest } from './warmtest'
import { mergeStored } from './store'

/** 离过期不到这么久就续；留出没发成时再试几次的时间 */
const LEAD = 5 * 60_000

/**
 * 离过期不到这么久就不续了；一次请求也最多等这么久。
 * 两个一样，引擎自己重试、电脑半路睡着，都不会拖到过期以后才发（那就是重写一遍）
 */
const TOO_LATE = 30_000

/** 只有短暂的服务故障允许重试。包括首次在内，每次续期最多尝试三次。 */
const RETRY = 60_000
const MAX_ATTEMPTS = 3
let attempts = 0
let timer: Timer | null = null
let wakeAt = 0
let generation = 0

/** 上下文到 BIG 的，离过期不到这么久才续：先等 Claude Code 写摘要。两边都做了只多花几美分，都没做就要整段重写 */
const BIG_LEAD = 2 * 60_000

const TOTAL_KEY = 'keepTotal'

const NONE: Keep = { renewedAt: null, times: 0, spent: 0, wouldExpire: null, error: '', isBroken: false }

// 存在会话里，模块重新加载也接着数
const keep = atom({ plugin: 'nest-egg', key: 'keep' } as const, NONE, { shape: 'keep-3' })

let isSending = false
/** 几点以前不再试 */
let retryAt = 0
/** 第几段空闲：续的时候你正好回来了，就不算进新的这段 */
let idle = 0
/** 过了原来的过期时间才回来：等这次请求结束，看保温省没省下来 */
let back: { times: number; spent: number | null; tokens: number; idleMs: number } | null = null

/** 画界面时调用：这段空闲续了几次 */
export async function getKeep($: EngineInterface): Promise<Keep> {
  return read($, keep)
}

/** 给这个会话单独设的次数，0 是关掉；没单独设过的是 null，跟所有会话一样 */
export async function ownKeepTimes($: EngineInterface): Promise<number | null> {
  const { keepTimesBySession: own } = await getSettings($)
  return Object.keys(own).length === 0 ? null : (own[await $.session.id()] ?? null)
}

/** 这个会话最多连着续几次，0 是不续 */
export async function keepTimesHere($: EngineInterface): Promise<number> {
  return (await ownKeepTimes($)) ?? (await getSettings($)).keepTimes
}

/** 续不续要看的几样；model 是会话现在用的模型 */
type Now = { at: number; g: Gauge; k: Keep; isSummed: boolean; last: LastRequest | null; model: string }

async function readNow($: EngineInterface): Promise<Now> {
  return {
    at: await $.clock.now(),
    g: await getGauge($),
    k: await read($, keep),
    isSummed: await hasSummary($),
    last: await getLast($),
    model: await modelNow($),
  }
}

// 主对话的缓存到几点过期：从它最近一次请求、或者之后的保温算起。
// 没有缓存、刚压缩过（没有 recache，续的会是压缩前的旧内容）时为 null
const expiryOf = ({ g: { cache: c }, k, last }: Readonly<Now>): number | null =>
  c === null || c.recache === null || last === null
    ? null
    : Math.max(Math.max(last.at, k.renewedAt ?? 0) + TTL_MS[c.ttl], c.keptUntil ?? 0)

const leadOf = (g: Readonly<Gauge>): number => (sizeOf(g) >= BIG ? BIG_LEAD : LEAD)

/** 现在不续的原因 */
type Why = 'broken' | 'testing' | 'busy' | 'cold' | 'model' | 'refused' | 'short' | 'summary' | 'full' | 'limit'

const whyNot = (s: Readonly<Now>, max: number): Why | null => {
  const { at, g, k } = s
  const c = g.cache
  const expiry = expiryOf(s)
  if (k.isBroken) {
    return 'broken'
  }
  if (isAutoTestRunning()) {
    return 'testing'
  }
  if (isTurnRunning()) {
    return 'busy'
  }
  if (c === null || expiry === null || expiry <= at) {
    return 'cold'
  }
  // 换了模型，下一条消息总要在新模型上重写一遍
  if (s.last?.model !== s.model || !s.model) {
    return 'model'
  }
  if (retryAt === Infinity) {
    return 'refused'
  }
  if (c.ttl !== '1h') {
    return 'short'
  }
  if (s.isSummed) {
    return 'summary'
  }
  if (k.times >= max) {
    return 'full'
  }
  // 限额用完了发不出去，或者要另外花钱
  return g.limits.some(l => l.percent >= 100 && (l.resetsAt === null || l.resetsAt > at)) ? 'limit' : null
}

// ---- 所有会话一共续了多少、省了多少 ----

type Total = { since: number; times: number; spent: number | null; saves: number; saved: number | null }

const totalOf = (v: unknown): Total | null => {
  const o = typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {}
  const { since, times, spent, saves, saved } = o
  return typeof since === 'number' &&
    typeof times === 'number' &&
    (spent === null || typeof spent === 'number') &&
    typeof saves === 'number' &&
    (saved === null || typeof saved === 'number')
    ? { since, times, spent, saves, saved }
    : null
}

async function addTotal($: EngineInterface, more: Partial<Omit<Total, 'since'>>): Promise<void> {
  try {
    const since = await $.clock.now()
    await mergeStored($, TOTAL_KEY, value => {
      const x = totalOf(value) ?? { since, times: 0, spent: 0, saves: 0, saved: 0 }
      return {
        since: x.since,
        times: x.times + (more.times ?? 0),
        spent: plus(x.spent, more.spent === undefined ? 0 : more.spent),
        saves: x.saves + (more.saves ?? 0),
        saved: plus(x.saved, more.saved === undefined ? 0 : more.saved),
      }
    })
  } catch {
    // 记不了总数不影响续
  }
}

// 对话里记一行（灰色提示，不发给模型）
function log($: EngineInterface, text: string): void {
  try {
    $.ui.log(t().auto.log(text))
  } catch {
    // 记不了就算了
  }
}

// ---- 续 ----

async function renew($: EngineInterface, s: Now, expiry: number): Promise<void> {
  const mine = idle
  const { at } = s
  const ttl = '1h'
  const failed = async (temporary: boolean, error: string) => {
    if (mine === idle) {
      retryAt = temporary && attempts < MAX_ATTEMPTS ? at + RETRY : Infinity
      await update($, keep, k => ({ ...k, error }))
    }
  }
  let sent: Awaited<ReturnType<typeof send>>
  try {
    const id = s.last?.sessionId
    if (!id) {
      return failed(false, t().warm.stopped)
    }
    const { keepEpoch } = await getSettings($)
    if (mine !== idle) {
      return
    }
    attempts++
    sent = await send($, {
      kind: 'auto', id, model: s.model, times: s.k.times, epoch: keepEpoch, deadline: expiry - TOO_LATE + 1,
    })
  } catch (err) {
    return failed(false, errorText(err))
  }
  const { r, model } = sent
  const { total, isHit, cost } = costOf(r.usage, ttl, model)
  if (!r.isAnswered) {
    const timeout = r.reason === 'aborted'
    const transient = timeout || (r.reason === 'api-error' && [500, 502, 503, 504, 529].includes(r.status ?? 0))
    return failed(total === 0 && transient, timeout ? t().auto.timedOut(TOO_LATE / 1000) : failText(r))
  }
  attempts = 0
  retryAt = 0
  await addTotal($, { times: 1, spent: cost })
  if (mine !== idle) {
    return
  }
  if (!isHit) {
    // 等于把对话重写了一遍。不知道为什么没对上，这个会话不再自动续，免得每次都这样
    await update($, keep, k => ({ ...k, isBroken: true }))
    log($, t().auto.missed(estimate(cost)))
  }
  if (mine !== idle) {
    return
  }
  await update($, keep, k => ({
    ...k,
    renewedAt: at,
    times: k.times + 1,
    spent: plus(k.spent, cost),
    wouldExpire: k.wouldExpire ?? expiry,
    error: '',
  }))
  await extendCache($, at + TTL_MS[ttl])
}

function disarm(): void {
  generation++
  timer?.cancel()
  timer = null
  wakeAt = 0
}

/** 停止已排队和正在执行的请求。主会话开始说话时保留未到点的独立自动测。 */
export function interruptWarm(): void {
  disarm()
  idle++
  abortWarm()
}

export async function resetWarm($: EngineInterface): Promise<void> {
  interruptWarm()
  resetAutoTest()
  retryAt = attempts = 0
  back = null
  await resetLast($)
  await update($, keep, () => NONE)
}

async function look($: EngineInterface, ticket: number): Promise<void> {
  if (ticket !== generation || isSending) {
    return
  }
  disarm()
  const mine = idle
  isSending = true
  try {
    await loadSettings($)
    const max = await keepTimesHere($)
    if (max <= 0 || mine !== idle) {
      return
    }
    await followLimits($)
    const s = await readNow($)
    const expiry = expiryOf(s)
    if (expiry === null || mine !== idle || whyNot(s, max) !== null || s.at < retryAt) {
      return
    }
    const left = expiry - s.at
    if (left >= TOO_LATE && left <= leadOf(s.g)) {
      await renew($, s, expiry)
    }
  } finally {
    isSending = false
    scheduleWarm($)
  }
}

async function arm($: EngineInterface, ticket: number): Promise<void> {
  const max = await keepTimesHere($)
  if (max <= 0 || isSending || ticket !== generation || isTurnRunning() || retryAt === Infinity) {
    return
  }
  const s = await readNow($)
  const expiry = expiryOf(s)
  if (ticket !== generation || expiry === null || s.k.isBroken || s.k.times >= max ||
      s.g.cache?.ttl !== '1h' || expiry - s.at < TOO_LATE) {
    return
  }
  const due = Math.max(expiry - leadOf(s.g), retryAt)
  if (due > expiry - TOO_LATE) {
    return
  }
  // 被暂时阻止时不排零延时循环。读数变化或原有的跨窗口同步会再检查。
  if (due <= s.at && whyNot(s, max) !== null) {
    wakeAt = due
    return
  }
  wakeAt = due
  timer = $.clock.after(Math.max(0, due - s.at), () => {
    void look($, ticket).catch(() => undefined)
  })
}

export function scheduleWarm($: EngineInterface): void {
  disarm()
  void arm($, generation).catch(() => undefined)
}

/** 借用跨窗口同步纠正休眠时的时钟跳跃。关闭时不读时钟，也没有保温定时器。 */
export async function checkWake($: EngineInterface): Promise<void> {
  if (wakeAt > 0 && (await $.clock.now()) >= wakeAt) {
    await look($, generation)
  }
}

// ---- 你回来了 ----

/**
 * 主对话发出请求时：这段空闲结束，从头数。
 * 回答缓存这时是不是靠保温还热着（自动、手动都算）
 */
export async function requestStarted($: EngineInterface, effort: TurnStepInput['effort']): Promise<boolean> {
  interruptWarm()
  retryAt = attempts = 0
  const s = await readNow($)
  await lastStarted($, effort)
  const { at, k } = s
  const c = s.g.cache
  const expiry = expiryOf(s)
  const tokens = c?.recache ?? 0
  if (k.times > 0 && !k.isBroken && k.wouldExpire !== null && at >= k.wouldExpire && tokens > 0) {
    back = { times: k.times, spent: k.spent, tokens, idleMs: at - (k.wouldExpire - TTL_MS['1h']) }
  }
  if (k.times > 0 || k.error !== '') {
    await update($, keep, x => ({ ...NONE, isBroken: x.isBroken }))
  }
  return (k.times > 0 || (c?.keptUntil ?? null) !== null) && expiry !== null && at < expiry
}

/** 主对话的请求结束：从它发出时重新算一小时；是回来后的第一次的话，在对话里写一行保温花了多少、省没省下来 */
export async function requestEnded($: EngineInterface, req: Readonly<RequestTokens>): Promise<void> {
  const size = req.input + req.cacheRead + req.cacheWrite
  // 用量全是 0 是没发成（出错、被打断），缓存没动
  if (size === 0) {
    return
  }
  await dropStaleSummary($, size)
  await lastEnded($)
  const b = back
  if (b === null) {
    return
  }
  back = null
  const w = t().auto
  const idleText = durationText(b.idleMs)
  if (req.cacheRead < b.tokens * 0.9) {
    log($, w.lost(idleText, b.times, estimate(b.spent)))
    return
  }
  const saved = savedBy(await modelNow($), b.tokens, '1h')
  log($, w.back(idleText, b.times, estimate(b.spent), compact(b.tokens), estimate(saved)))
  await addTotal($, { saves: 1, saved })
}

// ---- 看情况、改次数：/nest-egg 保温 自动 和设置面板 ----

/** 连着续这么多次，从最后一条消息算能撑多久 */
export const keepSpan = (times: number): string => durationText(TTL_MS['1h'] + times * (TTL_MS['1h'] - LEAD))

/** 这个会话下一次什么时候续（或为什么不续），和所有会话一共续了多少、省了多少；都关着时没有 */
export async function keepStatus($: EngineInterface): Promise<string[]> {
  const w = t().auto
  const max = await keepTimesHere($)
  if (max === 0 && (await getSettings($)).keepTimes === 0) {
    return []
  }
  const s = await readNow($)
  const { at, k } = s
  const why = max === 0 ? 'off' : whyNot(s, max)
  const expiry = expiryOf(s) ?? at
  const lines: string[] = []
  if (k.times > 0) {
    lines.push(w.kept(k.times, Math.max(k.times, max), estimate(k.spent)))
  }
  const next = clockText(Math.max(at, retryAt === Infinity ? 0 : retryAt, expiry - leadOf(s.g)))
  lines.push(why !== null ? w.notNow(w.why[why]) : sizeOf(s.g) >= BIG ? w.nextUnlessSummary(next) : w.next(next))
  const tokens = s.g.cache?.recache ?? 0
  if (why === null && tokens > 0) {
    lines.push(w.estimate(compact(tokens), estimate(readPrice(s.model, tokens)), estimate(rewrite(s.model, tokens, '1h'))))
  }
  if (k.error !== '') {
    lines.push(w.lastError(k.error))
  }
  let total: Total | null = null
  try {
    total = totalOf(await $.store.get(TOTAL_KEY))
  } catch {
    // 读不了就不写总数
  }
  if (total !== null) {
    const d = new Date(total.since)
    lines.push(w.total(d.getMonth() + 1, d.getDate(), total.times, estimate(total.spent), total.saves, estimate(total.saved)))
  }
  return lines
}

// 重新来过：之前没读到缓存停掉的，也再试
async function startOver($: EngineInterface): Promise<void> {
  retryAt = attempts = 0
  await update($, keep, k => ({ ...k, isBroken: false, error: '' }))
  scheduleWarm($)
}

/** 全局关闭会清除其他会话的开启例外。代次使其他窗口挂起的旧测试也立即失效。 */
export async function setKeepTimes($: EngineInterface, change: (times: number) => number): Promise<void> {
  if (change((await getSettings($)).keepTimes) === 0) {
    interruptWarm()
    await cancelAutoTest($)
  }
  await changeSettings($, s => {
    const keepTimes = change(s.keepTimes)
    if (keepTimes !== 0) {
      return { ...s, keepTimes }
    }
    const off = Object.entries(s.keepTimesBySession).filter(([, n]) => n === 0)
    return { ...s, keepTimes: 0, keepEpoch: s.keepEpoch + 1, keepTimesBySession: Object.fromEntries(off) }
  }, true)
  await startOver($)
}

/**
 * 只改这个会话最多连着续几次（0 是关掉），别的会话不变；null 是改回跟所有会话一样。
 * 按会话编号记在设置里，不跟着对话保存：那要等下一轮才写下来，改完就走的话会丢
 */
export async function setKeepHere($: EngineInterface, times: number | null): Promise<void> {
  if (times === 0) {
    interruptWarm()
    await cancelAutoTest($)
  }
  const id = await $.session.id()
  await changeSettings($, s => {
    const others = Object.fromEntries(Object.entries(s.keepTimesBySession).filter(([x]) => x !== id))
    return { ...s, keepTimesBySession: times === null ? others : { ...others, [id]: times } }
  }, true)
  await startOver($)
}

async function statusText($: EngineInterface): Promise<string> {
  const w = t().auto
  const { keepTimes, keepTimesBySession } = await getSettings($)
  const exceptions = Object.values(keepTimesBySession).filter(n => n > 0).length
  const off = exceptions === 0 ? w.off : w.exceptions(exceptions)
  const own = await ownKeepTimes($)
  const lines = [
    ...(own === null || own === 0 ? [] : [w.own(own, keepSpan(own))]),
    ...(await keepStatus($)),
    ...(keepTimes === 0 ? [] : [w.help]),
  ]
  return [keepTimes === 0 ? off : w.on(keepTimes, keepSpan(keepTimes)), ...lines.map(line => `· ${line}`)].join('\n')
}

/** /nest-egg 保温 自动 [次数|开|关]：不带参数时看现在的情况；改的是所有会话的次数 */
export async function autoWarmCommand($: EngineInterface, args: readonly string[]): Promise<string> {
  const word = args[0]
  if (word === undefined) {
    return statusText($)
  }
  const n = /^(\d+)次?$/.exec(word)
  if (args.length > 1 || !(isOffWord(word) || isOnWord(word) || n !== null)) {
    return `${t().auto.unknown}\n${await statusText($)}`
  }
  const times = n === null ? null : Number(n[1])
  if (times !== null && (times < 1 || times > KEEP_MAX)) {
    return t().auto.range(1, KEEP_MAX)
  }
  await setKeepTimes($, now => times ?? (isOffWord(word) ? 0 : now > 0 ? now : KEEP_DEFAULT))
  // 只有明确说“开”才取消当前会话先前的单独关闭。
  if (isOnWord(word) && (await ownKeepTimes($)) === 0) {
    await setKeepHere($, null)
  }
  return statusText($)
}
