// 一轮占了限额的百分之几，5 小时的和本周的，每条回复下面的统计用。
//
// 引擎只报整个账号用了百分之几，可能带小数，没有每一轮的，所以是推算的。限额差不多照官方价格扣：
// 一段时间里，这台电脑上所有请求一共多少美元，除以读数涨了多少，就是 1% 值多少；
// 一轮花的钱除以它，就是这一轮占的。
// 别的电脑、claude.ai 网页上用掉的，这台电脑的记录里没有：那样算出来会偏大。
//
// 5 小时限额从窗口开头算起。周限额可能提前清零而重置时间不变，
// 所以按相邻两次读数变化之间的费用估算，避免每次都扫描整周记录。
//
// 1% 值多少会变（换套餐、有活动），所以每个窗口都重新算，不写死；算好的存进全局存储，所有会话共用

import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { Rate, Rates, WeekStep } from '../types'
import { getGauge } from './gauge'
import { billOf, totalCost } from './price'
import { newPile, readSessions, rootOf } from './sessions'
import { getSettings } from './settings'
import { checkRead, fileGeneration } from './reader'
import { mergeStored } from './store'

type Kind = keyof Rates

const HOUR = 60 * 60_000

/** 5 小时的：读数比上次算的时候多了这么多个百分点，再算一次。读数小的时候，四舍五入就差很多 */
const STEP = 20
/** 5 小时的：一次都没算过时，到这么多就先算一次，免得等太久 */
const FIRST = 5
/** 本周的：看最近这么多段 */
const SECTIONS = 5
/** 每种最多记这么多份：5 小时的大约是一个月，本周的二十周 */
const RATES_MAX = 100

const perPercent = (r: Readonly<Rate>): number => r.cost / r.percent

type Rule = {
  /** 存在全局存储的哪一项 */
  key: string
  /** 窗口多长 */
  window: number
  /** 一个窗口留最近几份 */
  keep: number
  /** 那时和更早的里，按哪一份换算 */
  pick: (past: readonly Rate[]) => Rate | undefined
}

const RULES: Readonly<Record<Kind, Rule>> = {
  five_hour: {
    key: 'rates',
    window: 5 * HOUR,
    keep: 1,
    // 最近的一个窗口；读数还小的不准，有别的就不用它
    pick: past => past.findLast(r => r.percent >= STEP) ?? past.at(-1),
  },
  seven_day: {
    key: 'weekRates',
    window: 7 * 24 * HOUR,
    keep: SECTIONS,
    // 居中的一段：别处用掉一大截的那一段会算得特别低，不能只看它；真的变了，过几格也就跟上
    pick: past => {
      const last = past.slice(-SECTIONS).sort((a, b) => perPercent(a) - perPercent(b))
      return last[Math.floor(last.length / 2)]
    },
  },
}

const rates = atom({ plugin: 'nest-egg', key: 'rates' } as const, { five_hour: [], seven_day: [] } as Rates, {
  shape: 'rates-2',
})

/** 画界面时调用：1% 值多少，算过的每一份；算出新的就重画 */
export async function getRates($: EngineInterface): Promise<Rates> {
  return read($, rates)
}

/**
 * at 那时花掉的 cost 美元，占这种限额的百分之几；那时 1% 值多少还不知道时是 null。
 * 那个窗口没算过，就用更早的。不拿后来的算以前的：中间可能变过
 */
export const shareOf = (all: Readonly<Rates>, kind: Kind, cost: number, at: number): number | null => {
  const { window, pick } = RULES[kind]
  const rate = pick(all[kind].filter(r => r.resetsAt - window <= at))
  return rate === undefined ? null : (cost / rate.cost) * rate.percent
}

// 全局存储里的；不认识的丢掉
const ratesOf = (v: unknown): Rate[] =>
  (Array.isArray(v) ? (v as (Partial<Rate> | null)[]) : []).filter(
    (r): r is Rate =>
      typeof r?.resetsAt === 'number' &&
      typeof r.percent === 'number' &&
      r.percent > 0 &&
      typeof r.cost === 'number' &&
      r.cost > 0,
  )

/** 别的会话算出了新的，就换上；没有新的不写，免得界面白白重画 */
async function followRates($: EngineInterface): Promise<Rates> {
  const saved: Rates = {
    five_hour: ratesOf(await $.store.get(RULES.five_hour.key)),
    seven_day: ratesOf(await $.store.get(RULES.seven_day.key)),
  }
  if (JSON.stringify(saved) !== JSON.stringify(await read($, rates))) {
    await update($, rates, () => saved)
  }
  return saved
}

/** 限额的一次读数：哪个窗口、用了百分之几、几点读到的 */
type Reading = { resetsAt: number; percent: number; at: number }

/** 从 from 到 now，读数涨了 percent：读记录文件，看花了多少钱，算好存起来 */
async function learn(
  $: EngineInterface,
  kind: Kind,
  from: number,
  now: Readonly<Reading>,
  percent: number,
): Promise<void> {
  const ticket = fileGeneration()
  const root = rootOf((await $.session.info()).transcriptPath)
  checkRead(ticket)
  const pile = newPile(from)
  if (root === null || !(await readSessions($, pile, root))) {
    return
  }
  // 读数是几点的，就算到几点
  const { costs, unpriced } = billOf([...pile.requests.values()].filter(r => r.at <= now.at))
  const cost = totalCost(costs)
  if (cost === 0 || unpriced > 0) {
    return
  }
  const { key, keep } = RULES[kind]
  const { resetsAt } = now
  const next = await mergeStored($, key, value => {
    checkRead(ticket)
    const known = ratesOf(value)
    const same = known.filter(r => r.resetsAt === resetsAt)
    if (kind === 'five_hour' && same.some(r => r.percent >= percent)) {
      return undefined
    }
    const mine = [...same, { resetsAt, percent, cost }].slice(-keep)
    return [...known.filter(r => r.resetsAt !== resetsAt), ...mine]
      .sort((a, b) => a.resetsAt - b.resetsAt)
      .slice(-RATES_MAX)
  })
  checkRead(ticket)
  if (next !== undefined) {
    await update($, rates, all => ({ ...all, [kind]: next }))
  }
}

// ---- 5 小时的 ----

/** 本会话上次算的是哪个窗口、读数是多少。没算成的也记：不然每来一次读数都要白读一遍 */
let tried = { resetsAt: 0, percent: 0 }

async function learnFiveHour($: EngineInterface, known: readonly Rate[], now: Readonly<Reading>): Promise<void> {
  const { resetsAt, percent } = now
  const before = [tried, ...known].filter(r => r.resetsAt === resetsAt).map(r => r.percent)
  if (percent - Math.max(0, ...before) < (known.length === 0 ? FIRST : STEP)) {
    return
  }
  tried = { resetsAt, percent }
  await learn($, 'five_hour', resetsAt - RULES.five_hour.window, now, percent)
}

export function resetRates(): void {
  tried = { resetsAt: 0, percent: 0 }
}

// ---- 本周的 ----

const WEEK_STEP = 'weekStep'

const weekStepOf = (v: unknown): WeekStep | null => {
  const s = v as Partial<WeekStep> | null | undefined
  return typeof s?.resetsAt === 'number' &&
    typeof s.percent === 'number' &&
    (s.at === null || typeof s.at === 'number')
    ? { resetsAt: s.resetsAt, percent: s.percent, at: s.at }
    : null
}

async function learnWeek($: EngineInterface, now: Readonly<Reading>): Promise<void> {
  const { resetsAt, percent, at } = now
  const ticket = fileGeneration()
  let from: number | null = null
  let risen = 0
  // 只有实际写入跳点的那个会话扫描，冲突时重新判断是否有新跳点。
  const claimed = await mergeStored<WeekStep>($, WEEK_STEP, value => {
    checkRead(ticket)
    const saved = weekStepOf(value)
    const last = saved?.resetsAt === resetsAt ? saved : null
    risen = last === null ? Infinity : percent - last.percent
    if (risen >= -1 && risen < 1) {
      return undefined
    }
    const isStep = risen >= 1 && risen < 2
    from = isStep ? last?.at ?? null : null
    return { resetsAt, percent, at: isStep ? at : null }
  })
  if (claimed !== undefined && from !== null) {
    checkRead(ticket)
    await learn($, 'seven_day', from + 1, now, risen)
  }
}

/** 换上别的会话算好的；再按最近一次限额读数，看要不要重新算 1% 值多少 */
export async function learnRates($: EngineInterface): Promise<void> {
  const ticket = fileGeneration()
  const prefs = await getSettings($)
  if (prefs.historyScope !== 'all' || prefs.isFootOff ||
      (prefs.hides.foot.includes('share') && prefs.hides.foot.includes('week_share'))) {
    return
  }
  const known = await followRates($)
  const { limits, limitsAt } = await getGauge($)
  for (const { kind, resetsAt, percent } of limits) {
    if (resetsAt === null || limitsAt === null) {
      continue
    }
    const now = { resetsAt, percent, at: limitsAt }
    checkRead(ticket)
    if (kind === 'five_hour' && !prefs.hides.foot.includes('share')) {
      await learnFiveHour($, known.five_hour, now)
    } else if (kind === 'seven_day' && !prefs.hides.foot.includes('week_share')) {
      await learnWeek($, now)
    }
  }
}
