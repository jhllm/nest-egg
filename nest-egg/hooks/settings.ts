// 设置：所有会话共用，存在 $.store。界面读会话里抄的一份（atom），这样一改就重画。
// 别的开着的会话什么时候再抄一次，在 register.tsx 里：切回去、发消息时，还有每半分钟

import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { AlertLines, BadgePart, Parts, Place, Prefs } from '../types'
import { applyLang, isLangPref, t } from './lang'
import { settingsChanged } from './changes'
import { mergeStored } from './store'

const KEY = 'settings'

/** 新安装及重新打开时，每段空闲最多成功续几次 */
export const KEEP_DEFAULT = 5
export const KEEP_MAX = 24
/** 单独设过次数的会话最多记这么多个，再多就忘掉最早的 */
const KEEP_SESSIONS_MAX = 200

export type AlertKind = keyof AlertLines

/** 每种提醒的提醒线能设的范围 */
export const ALERT_RANGE: Readonly<Record<AlertKind, { min: number; max: number }>> = {
  context: { min: 1, max: 100 },
  limit: { min: 1, max: 100 },
  cache: { min: 5, max: 300 },
  rewrite: { min: 1000, max: 10_000_000 },
}
export const ALERT_KINDS = Object.keys(ALERT_RANGE) as AlertKind[]

/** 每个地方有哪几项，按显示的先后；横栏的能在设置面板里改，见 bandOrder */
export const PARTS: { readonly [P in Place]: readonly Parts[P][] } = {
  band: [
    'context',
    'five_hour',
    'five_hour_reset',
    'seven_day',
    'seven_day_reset',
    'cache',
    'requests',
    'output',
    'compact',
    'compacted',
  ],
  rows: ['request', 'turn', 'session'],
  foot: [
    'requests',
    'time',
    'share',
    'week_share',
    'total',
    'input',
    'output',
    'read',
    'write',
    'hit',
    'context',
    'model',
    'agents',
  ],
  spin: ['requests', 'output', 'context', 'phase', 'chars'],
}
export const BADGE_PARTS: readonly BadgePart[] = ['context', 'five_hour', 'seven_day']

const SHORT_FOOT: readonly Parts['foot'][] = ['requests', 'share', 'week_share', 'total', 'hit', 'agents']

/** 回复下面的统计，这种写法里有哪几项 */
export const footParts = (isShort: boolean): Parts['foot'][] =>
  PARTS.foot.filter(p => (isShort ? SHORT_FOOT.includes(p) : p !== 'total'))

export const DEFAULT_SETTINGS: Prefs = {
  isBandHidden: false,
  isBandDetailed: false,
  isFootOff: false,
  isFootShort: false,
  isSpinOff: false,
  isBadgeOn: false,
  badgePart: 'context',
  hides: { band: [], rows: [], foot: [], spin: [] },
  bandOrder: [],
  alerts: { context: 85, limit: 90, cache: 30, rewrite: 50_000 },
  isTakeBackOff: false,
  keepTimes: KEEP_DEFAULT,
  keepEpoch: 0,
  historyScope: 'live',
  keepTimesBySession: {},
  lang: 'auto',
}

/** 开关那几项 */
export type Switch = { [K in keyof Prefs]: Prefs[K] extends boolean ? K : never }[keyof Prefs]
const SWITCHES = (Object.keys(DEFAULT_SETTINGS) as (keyof Prefs)[]).filter(
  (k): k is Switch => typeof DEFAULT_SETTINGS[k] === 'boolean',
)

const settings = atom({ plugin: 'nest-egg', key: 'settings' } as const, DEFAULT_SETTINGS, {
  shape: 'settings-14',
})

const recordOf = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {}

// 每个地方关掉的那几项；不认识的丢掉
const hidesOf = (v: unknown): Prefs['hides'] => {
  const o = recordOf(v)
  const known = <P extends Place>(place: P): Parts[P][] => {
    const list: unknown = o[place]
    return Array.isArray(list) ? PARTS[place].filter(p => list.includes(p)) : []
  }
  return { band: known('band'), rows: known('rows'), foot: known('foot'), spin: known('spin') }
}

/** 横栏各项的先后。存着的缺了哪项（以后新加的），就插在它默认的前一项后面 */
export const bandOrder = (saved: readonly Parts['band'][]): Parts['band'][] => {
  const order = [...saved]
  PARTS.band.forEach((p, i) => {
    if (!order.includes(p)) {
      order.splice(i === 0 ? 0 : order.indexOf(PARTS.band[i - 1]!) + 1, 0, p)
    }
  })
  return order
}

// 不认识的、重复的丢掉
const knownParts = (v: unknown): Parts['band'][] => {
  const list: unknown[] = Array.isArray(v) ? v : []
  return [...new Set(list)].filter((p): p is Parts['band'] => (PARTS.band as readonly unknown[]).includes(p))
}

// 和默认的一样就当没调过
const orderOf = (list: readonly Parts['band'][]): Parts['band'][] =>
  bandOrder(list).every((p, i) => p === PARTS.band[i]) ? [] : [...list]

const isKeepTimes = (n: unknown): n is number =>
  typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= KEEP_MAX

// 存的东西不认识（旧版本、手改坏了）的那一项用默认值
const parse = (v: unknown): Prefs => {
  const o = recordOf(v)
  const s: Prefs = {
    ...DEFAULT_SETTINGS,
    alerts: { ...DEFAULT_SETTINGS.alerts },
    hides: hidesOf(o.hides),
    bandOrder: orderOf(knownParts(o.bandOrder)),
  }
  for (const k of SWITCHES) {
    if (typeof o[k] === 'boolean') {
      s[k] = o[k] as boolean
    }
  }
  if (BADGE_PARTS.includes(o.badgePart as BadgePart)) {
    s.badgePart = o.badgePart as BadgePart
  }
  const lines = recordOf(o.alerts)
  for (const k of ALERT_KINDS) {
    const x = lines[k]
    const { min, max } = ALERT_RANGE[k]
    if (x === null || (typeof x === 'number' && x >= min && x <= max)) {
      s.alerts[k] = x
    }
  }
  if (o.historyScope === 'session' || o.historyScope === 'all') {
    s.historyScope = o.historyScope
  }
  // 旧版没有取消代次。只在未设置次数时采用默认值，损坏的设置不启动定时请求。
  const legacy = o.keepEpoch === undefined
  const epoch = legacy ? 0 : o.keepEpoch
  const validEpoch = typeof epoch === 'number' && Number.isSafeInteger(epoch) && epoch >= 0
  const validRecord = v === undefined || (typeof v === 'object' && v !== null && !Array.isArray(v))
  const times = legacy && o.keepTimes === undefined ? KEEP_DEFAULT : o.keepTimes
  const valid = validRecord && validEpoch && isKeepTimes(times)
  s.keepEpoch = validEpoch ? epoch : 0
  s.keepTimes = valid ? times : 0
  // 老版本没有代次时，全局关闭优先于旧会话留下的开启例外。
  const allowOverrides = valid && (!legacy || s.keepTimes > 0)
  const own = Object.entries(recordOf(o.keepTimesBySession)).filter(
    (x): x is [string, number] => isKeepTimes(x[1]) && (x[1] === 0 || allowOverrides),
  )
  s.keepTimesBySession = Object.fromEntries(own.slice(-KEEP_SESSIONS_MAX))
  if (isLangPref(o.lang)) {
    s.lang = o.lang
  }
  return s
}

const same = (a: Readonly<Prefs>, b: Readonly<Prefs>): boolean => JSON.stringify(a) === JSON.stringify(b)

// 关闭失败后，即使下一次同步读到原来的“开”，这个会话也不能自己重新开始。
let paused = false
export const isWarmPaused = (): boolean => paused
const stopped = (s: Prefs): Prefs => ({ ...s, keepTimes: 0, keepTimesBySession: {} })

/** 定时任务在发送前必须成功重读配置，不能依赖界面上的旧值。 */
export async function confirmedSettings($: EngineInterface): Promise<Prefs> {
  const s = parse(await $.store.get(KEY))
  return paused ? stopped(s) : s
}

async function stored($: EngineInterface): Promise<Prefs> {
  return confirmedSettings($).catch(() => stopped(DEFAULT_SETTINGS))
}

/** 本会话抄的那份设置；画界面时读它，设置一改就重画 */
export async function getSettings($: EngineInterface): Promise<Prefs> {
  return read($, settings)
}

/** 会话一开始就定下语言：命令菜单里的说明也要用 */
export async function loadLang($: EngineInterface): Promise<void> {
  await applyLang($, (await stored($)).lang, true)
}

// 读设置、改设置都排着队来。改一项是读出来、改、写回去：几次挤在一起的话（比如面板里连着点几下），
// 后一次读到的还是前一次改之前的，前一次就白改了
let queue: Promise<unknown> = Promise.resolve()

const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
  const mine = queue.then(work)
  queue = mine.catch(() => undefined)
  return mine
}

// 撤回检测必须在事件继续前读最后一行，不能为查开关而等一轮异步读。
let mayInspect = false
export const canCheckTakeBack = (): boolean => mayInspect

async function publish($: EngineInterface, next: Prefs): Promise<void> {
  mayInspect = next.historyScope !== 'live' && !next.isTakeBackOff && !next.isBandHidden
  const prev = await getSettings($)
  await applyLang($, next.lang)
  if (!same(next, prev)) {
    await update($, settings, () => next)
    settingsChanged($, next, prev)
  }
}

export async function loadSettings($: EngineInterface): Promise<void> {
  await inTurn(async () => publish($, await stored($)))
}

/** 改设置：写入成功后才报成功。失败时保留界面偏好，暂停保温并告知用户。 */
export async function changeSettings(
  $: EngineInterface,
  change: (s: Readonly<Prefs>) => Prefs,
  isWarmChoice = false,
): Promise<Prefs> {
  return inTurn(async () => {
    let next: Prefs | undefined
    try {
      next = await mergeStored($, KEY, v => change(parse(v)))
      if (next === undefined) {
        throw new Error('Missing settings')
      }
    } catch {
      paused = true
      await publish($, stopped(await getSettings($)))
      const message = t().panel.saveFailed
      try {
        $.ui.toast(message, { timeoutMs: 10_000 })
      } catch {
        // 命令也会报告失败
      }
      throw new Error(message)
    }
    if (isWarmChoice) {
      paused = false
    }
    const visible = paused ? stopped(next) : next
    await publish($, visible)
    return visible
  })
}

/** 一个地方的一项：显示着就关掉，关着就再显示 */
export async function flipPart<P extends Place>($: EngineInterface, place: P, part: Parts[P]): Promise<void> {
  await changeSettings($, s => {
    const hidden: readonly Parts[P][] = s.hides[place]
    // 按显示的先后存，和读出来时一样
    const next = PARTS[place].filter(p => hidden.includes(p) !== (p === part))
    return { ...s, hides: { ...s.hides, [place]: next } }
  })
}

/** 改横栏各项的先后。list 是其中几项新的先后；没列的（关掉的）留在原来的位子上 */
export async function orderBand($: EngineInterface, list: unknown): Promise<void> {
  const moved = knownParts(list)
  await changeSettings($, s => {
    const next = moved.values()
    const order = bandOrder(s.bandOrder).map(p => (moved.includes(p) ? next.next().value! : p))
    return { ...s, bandOrder: orderOf(order) }
  })
}
