// 五种提醒（弹一下就消失的小提示）。前四种越过提醒线时弹一次：
//   上下文：占用到 85%，建议压缩或开新会话；降回去（比如压缩后）再越过会再提醒
//   限额：5 小时或每周用到 90%，附重置时间；每个窗口各提醒一次，重置后再越过会再提醒。
//         只在自己刚用过的会话里弹，跟着别的会话变的不弹
//   缓存：没在回复时，离过期还剩 30 秒，写明过期后要重写多少，或者会换成摘要；每次空闲提醒一次
//   重写：主对话一次请求写入超过 5 万 token 缓存，写明原因（过期、换模型……）；每轮最多一次。
//         刚压缩过对话、会话第一次请求总要写一遍，不提醒
//   撤回：撤回刚发的消息以后，app 会把横栏藏起来；告诉你怎么让它回来。没有提醒线，只有开和关
// 提醒线和开关在设置里，所有会话共用；在设置面板或用 /nest-egg 提醒 改

import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { Alerted, Gauge, Prefs, RequestTokens } from '../types'
import { compact, durationText, whenText } from './format'
import { allWords, limitName, t } from './lang'
import { rescan, writeCause } from './ledger'
import { ALERT_KINDS, ALERT_RANGE, canCheckTakeBack, changeSettings, DEFAULT_SETTINGS, getSettings, loadSettings } from './settings'
import type { AlertKind } from './settings'
import type { WriteCause } from './transcript'

// 本会话已经提醒过的，免得同一件事反复弹。存在会话里，模块重新加载也不丢
const NONE: Alerted = { context: false, limits: [], cacheAt: null, rewriteTurn: null }
const alerted = atom({ plugin: 'nest-egg', key: 'alerted' } as const, NONE, { shape: 'alerted-1' })

async function toast($: EngineInterface, text: string, timeoutMs?: number): Promise<void> {
  try {
    await $.ui.toast(text, timeoutMs === undefined ? undefined : { timeoutMs })
  } catch {
    // 弹不出来就算了
  }
}

/**
 * 引擎推来新读数后（会话开始时也算一次）：上下文和限额。
 * hasLimits 是这次报了限额；没报的话，手上那份可能是别的会话读到的，那边已经提醒过
 */
export async function alertOnReading(
  $: EngineInterface,
  g: Readonly<Gauge>,
  at: number,
  hasLimits: boolean,
): Promise<void> {
  const lines = (await getSettings($)).alerts
  const a = await read($, alerted)
  const texts: string[] = []
  let isContext = a.context
  const line = lines.context
  const p = g.context?.percent
  if (line !== null && p !== undefined) {
    if (p >= line && !a.context) {
      texts.push(t().alerts.context(p))
      isContext = true
    } else if (p < line) {
      isContext = false
    }
  }

  const limits: string[] = hasLimits ? [] : [...a.limits]
  for (const l of hasLimits ? g.limits : []) {
    const isReset = l.resetsAt !== null && l.resetsAt <= at
    const isOver = lines.limit !== null && !isReset && l.percent >= lines.limit
    if (!isOver) {
      continue
    }
    limits.push(l.kind)
    if (!a.limits.includes(l.kind)) {
      const reset = l.resetsAt === null ? '' : whenText(l.resetsAt, at)
      texts.push(t().alerts.limit(limitName(l.kind), Math.round(l.percent), reset))
    }
  }

  const isSame = isContext === a.context && limits.join() === a.limits.join()
  if (!isSame) {
    await update($, alerted, x => ({ ...x, context: isContext, limits }))
  }
  for (const text of texts) {
    await toast($, text)
  }
}

/**
 * 看倒计时的时候：没在回复、缓存快过期就提醒；这次空闲（这个过期时间）只提醒一次。
 * hasSummary 是 Claude Code 已经写了摘要，过期后下一条消息会换上它
 */
export async function alertOnTick(
  $: EngineInterface,
  g: Readonly<Gauge>,
  at: number,
  isWorking: boolean,
  hasSummary: boolean,
): Promise<void> {
  const c = g.cache
  if (c === null || !c.isWarm || c.expiresAt === null || isWorking) {
    return
  }
  const line = (await getSettings($)).alerts.cache
  const left = c.expiresAt - at
  if (line === null || left <= 0 || left > line * 1000) {
    return
  }
  const a = await read($, alerted)
  if (a.cacheAt === c.expiresAt) {
    return
  }
  const expiresAt = c.expiresAt
  await update($, alerted, x => ({ ...x, cacheAt: expiresAt }))
  const w = t().alerts
  const seconds = Math.ceil(left / 1000)
  // 5 分钟的缓存过期了，有摘要也不换，照样整段重写
  await toast(
    $,
    hasSummary && c.ttl === '1h'
      ? w.cacheToSummary(seconds)
      : w.cache(seconds, c.recache === null ? '' : compact(c.recache)),
  )
}

/** 这次请求还没写进记录文件时，过这么久再看一次 */
const CAUSE_RETRY = 2000

/**
 * 写很多缓存的原因；总要写一遍的那两种没什么可提醒的，是 null。
 * isKept 是缓存靠保温还热着：那就不是过期，是别的变了
 */
export const causeText = (cause: WriteCause, isKept: boolean): string | null => {
  const why = t().alerts.why
  const c: WriteCause =
    isKept && cause.kind === 'expired' ? { kind: cause.isNewModel ? 'model' : 'changed' } : cause
  switch (c.kind) {
    case 'first':
    case 'compacted':
      return null
    case 'expired':
      return why.expired(durationText(c.idleMs))
    default:
      return why[c.kind]
  }
}

/**
 * 主对话每次请求结束、记录文件新增的部分读完以后：写入的缓存超过提醒线时提醒，每轮最多一次。
 * 原因从记录文件里比出来；再看一次还比不出来就不提醒，不猜。
 * isKept 是这次请求发出时，缓存靠保温还热着
 */
export async function alertOnRequest(
  $: EngineInterface,
  turnId: string,
  req: Readonly<RequestTokens>,
  isKept = false,
  isRetry = false,
): Promise<void> {
  const line = (await getSettings($)).alerts.rewrite
  if (line === null || req.cacheWrite < line) {
    return
  }
  const cause = writeCause(req)
  if (cause === undefined) {
    if (!isRetry) {
      $.clock.after(CAUSE_RETRY, () => {
        void rescan($)
          .then(() => alertOnRequest($, turnId, req, isKept, true))
          .catch(() => undefined)
      })
    }
    return
  }
  const why = causeText(cause, isKept)
  if (why === null) {
    return
  }
  const a = await read($, alerted)
  if (a.rewriteTurn === turnId) {
    return
  }
  await update($, alerted, x => ({ ...x, rewriteTurn: turnId }))
  await toast($, t().alerts.rewrite(compact(req.cacheWrite), why))
}

// ---- 撤回消息以后，横栏不见了 ----

/** 一轮被打断以后，隔这么久看一次那条消息还在不在，一共看三次。app 一般不到半秒就删掉了 */
const TAKE_BACK_LOOKS = [500, 1000, 2500]
/** 要照着去按键，多留一会儿 */
const TAKE_BACK_STAY = 10_000

/**
 * 主对话的一轮被打断时。撤回刚发的消息，app 是先打断这一轮，再让引擎删掉那条消息，然后误以为会话结束了，
 * 把横栏藏起来。横栏其实一直在画，插件清不掉那个标记；发消息、重载插件都没用，重新加载窗口才回来。
 * 引擎不会来说"撤回了"，所以先记下对话的最后一行，过一会儿看它还在不在：没了就是撤回，提醒怎么恢复；
 * 还在就只是按了停止，横栏没事，不用说
 */
export async function alertOnTakeBack($: EngineInterface): Promise<void> {
  if (!canCheckTakeBack()) {
    return
  }
  const [surfaces, rows] = await Promise.all([$.session.surfaces(), $.session.messages({ last: 1 })])
  const last = Array.isArray(rows) ? rows.at(-1)?.uuid : undefined
  if (last === undefined || !surfaces.includes('desktop')) {
    return
  }
  for (const ms of TAKE_BACK_LOOKS) {
    await new Promise<void>(resolve => {
      $.clock.after(ms, resolve)
    })
    const current = await getSettings($)
    if (current.isTakeBackOff || current.isBandHidden || current.historyScope === 'live') {
      return
    }
    // 那一行还在的话，答的是它后面的几行；不在了，答的是为什么读不了
    if (!Array.isArray(await $.session.messages({ after: last }))) {
      await toast($, t().alerts.takeBack, TAKE_BACK_STAY)
      return
    }
  }
}

// ---- /nest-egg 提醒 ----

const lineText = (k: AlertKind, v: number | null): string => {
  const w = t().alerts
  if (v === null) {
    return w.off
  }
  return k === 'cache' ? w.cacheLine(v) : k === 'rewrite' ? w.rewriteLine(compact(v)) : `${v}%`
}

const statusText = (s: Readonly<Prefs>): string => {
  const w = t().alerts
  const lines = ALERT_KINDS.map(k => `${w.kinds[k]} ${lineText(k, s.alerts[k])}`)
  return w.status([...lines, `${w.kinds.takeBack} ${s.isTakeBackOff ? w.off : w.on}`].join(' · '))
}

// 哪种语言的名字都认：上下文、context
const isNameOf = (key: AlertKind | 'takeBack', word: string): boolean =>
  allWords().some(w => w.alerts.kinds[key].toLowerCase() === word.toLowerCase())
export const isOffWord = (word: string): boolean => ['关', 'off'].includes(word.toLowerCase())
export const isOnWord = (word: string): boolean => ['开', 'on'].includes(word.toLowerCase())

// 数字：50000、50k、5万、30秒、30s、80%
const numberOf = (s: string): number | null => {
  const m = /^(\d+(?:\.\d+)?)\s*(k|K|万|秒|s|%)?$/.exec(s)
  if (m === null) {
    return null
  }
  const n = Number(m[1])
  return m[2] === 'k' || m[2] === 'K' ? n * 1000 : m[2] === '万' ? n * 10_000 : n
}

/** 改一种提醒的提醒线；null 是关掉 */
export async function setAlertLine($: EngineInterface, kind: AlertKind, line: number | null): Promise<void> {
  await changeSettings($, s => ({ ...s, alerts: { ...s.alerts, [kind]: line } }))
}

/** 开关"撤回"那一种 */
export async function setTakeBackAlert($: EngineInterface, isOn: boolean): Promise<void> {
  await changeSettings($, s => ({ ...s, isTakeBackOff: !isOn }))
}

/** /nest-egg 提醒 [种类 数字|开|关]：不带参数时列出现在的提醒线 */
export async function alertCommand($: EngineInterface, args: readonly string[]): Promise<string> {
  // 别的会话可能刚改过
  await loadSettings($)
  const now = await getSettings($)
  if (args.length === 0) {
    return statusText(now)
  }
  const w = t().alerts
  if (args.length === 1 && (isOffWord(args[0]!) || isOnWord(args[0]!))) {
    const isOff = isOffWord(args[0]!)
    const alerts = isOff ? { context: null, limit: null, cache: null, rewrite: null } : DEFAULT_SETTINGS.alerts
    await changeSettings($, s => ({ ...s, alerts, isTakeBackOff: isOff }))
    return isOff ? w.allOff : w.allOn
  }
  const kind = ALERT_KINDS.find(k => isNameOf(k, args[0]!))
  const value = args[1]
  if (value !== undefined && isNameOf('takeBack', args[0]!) && (isOffWord(value) || isOnWord(value))) {
    await setTakeBackAlert($, isOnWord(value))
    return w.set(w.kinds.takeBack, isOnWord(value) ? w.on : w.off)
  }
  if (kind === undefined || value === undefined) {
    return `${w.unknown}${statusText(now)}`
  }
  const name = w.kinds[kind]
  let line: number | null
  if (isOffWord(value)) {
    line = null
  } else if (isOnWord(value)) {
    line = now.alerts[kind] ?? DEFAULT_SETTINGS.alerts[kind]
  } else {
    const { min, max } = ALERT_RANGE[kind]
    const n = numberOf(value)
    if (n === null || n < min || n > max) {
      return w.range(name, min, max)
    }
    line = n
  }
  await setAlertLine($, kind, line)
  return w.set(name, lineText(kind, line))
}
