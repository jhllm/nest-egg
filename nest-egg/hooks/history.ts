// 所有会话每天用了多少：读这台电脑上的会话记录，按天、按模型加起来，详情面板的用量图用。
// 只在面板开着时读。
//
// 不让每个会话往全局存储里累加，因为记录文件里本来就有：装这个 mod 之前的也算得出来，
// 几个会话同时写也不会乱。
//
// 过去的日子不会再变，加好就存进全局存储，以后只读最近动过的文件：30 天的记录有一千多兆，
// 读一遍要好几秒，只在头一次读全。存下的还有两个用处：新会话先画它，不用等；
// 删掉的会话花过的钱还在里面

import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import { modelName } from './format'
import { addBills, billOf, NO_BILL, PRICE_DATE, sumBills } from './price'
import type { Bill } from './price'
import { newPile, readSessions, rootOf } from './sessions'
import type { Pile } from './sessions'
import { checkRead, fileGeneration } from './reader'
import { getSettings } from './settings'

/** 最多往前看多少天，今天也算一天 */
const HISTORY_DAYS = 30

/** 哪一天（2026-12-23，本机时间）→ 模型名 → 合计 */
type Days = Record<string, Record<string, Bill>>

/** 全局存储里那份。day 是读的时候是哪天（零点，毫秒）：这天以前的都全了，这天的可能还会多 */
type Saved = { tag: string; day: number; days: Days }

const KEY = 'history'
// 存的样子变了，或者价格换了，旧的就作废，重新读全
const TAG = `1 ${PRICE_DATE}`

/** 每读到新内容加 1，让面板重画 */
const historyVersion = atom({ plugin: 'nest-egg', key: 'historyVersion' } as const, 0)

/** 读到的每一次请求，从哪天的零点起；这个会话还没读过是 null */
let pile: Pile | null = null
/** 加好的，画图用；还没有是 null */
let days: Days | null = null
let reading: Promise<void> | null = null
let isAgain = false

export function resetHistory(): void {
  pile = null
  days = null
  isAgain = false
}

// ---- 画图用 ----

/** 一天的合计 */
export type DayUse = {
  /** 那天零点（毫秒） */
  start: number
  /** 模型名 → 合计 */
  models: Readonly<Record<string, Bill>>
  bill: Bill
}

/** at 那天往前数 back 天，零点（毫秒）；0 是当天 */
const dayStart = (at: number, back = 0): number => {
  const d = new Date(at)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - back).getTime()
}

const dayKey = (at: number): string => {
  const d = new Date(at)
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, '0')).join('-')
}

/** 画面板时调用：读到新内容就重画 */
export async function watchHistory($: EngineInterface): Promise<void> {
  await read($, historyVersion)
}

/** 头一次，正在把 30 天的读全 */
export const isFirstRead = (): boolean => days === null && reading !== null

/** 最近 n 天，旧的在前，最后一个是今天；还没读过、30 天里都没有请求时是 null */
export const lastDays = (n: number, now: number): DayUse[] | null => {
  const all = days
  if (all === null || Object.keys(all).length === 0) {
    return null
  }
  return Array.from({ length: n }, (_, i) => {
    const start = dayStart(now, n - 1 - i)
    const models = all[dayKey(start)] ?? {}
    return { start, models, bill: sumBills(Object.values(models)) }
  })
}

// ---- 加起来，存一份 ----

// 每次请求，按天、按模型加起来
const sumDays = ({ requests }: Readonly<Pile>): Days => {
  const all: Days = {}
  for (const r of requests.values()) {
    const models = (all[dayKey(r.at)] ??= {})
    const name = modelName(r.model) || '?'
    models[name] = addBills(models[name] ?? NO_BILL, billOf([r]))
  }
  return all
}

const countOf = (models: Days[string] | undefined): number => sumBills(Object.values(models ?? {})).requests

// 存下的和刚读出来的，每一天取请求多的那份：删掉一个会话，它的记录文件就没了，可是钱已经花了
const merge = (old: Days, fresh: Days, now: number): Days => {
  const all: Days = {}
  for (let back = HISTORY_DAYS - 1; back >= 0; back--) {
    const key = dayKey(dayStart(now, back))
    const best = countOf(old[key]) > countOf(fresh[key]) ? old[key] : fresh[key]
    if (best !== undefined) {
      all[key] = best
    }
  }
  return all
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

async function savedOf($: EngineInterface): Promise<Saved | null> {
  try {
    const v = (await $.store.get(KEY)) as Saved | null | undefined
    return v?.tag === TAG ? v : null
  } catch {
    return null
  }
}

async function redraw($: EngineInterface): Promise<void> {
  await update($, historyVersion, v => v + 1)
}

async function readOnce($: EngineInterface): Promise<void> {
  const ticket = fileGeneration()
  if ((await getSettings($)).historyScope !== 'all') {
    return
  }
  const now = await $.clock.now()
  const today = dayStart(now)
  const saved = await savedOf($)
  checkRead(ticket)
  // 哪天以前的已经读全了。比今天还晚是钟改过，或者换了时区：不能信，重新读全
  const done = saved === null || saved.day > today ? 0 : saved.day
  const p = (pile ??= newPile(Math.max(dayStart(now, HISTORY_DAYS - 1), done)))
  const root = rootOf((await $.session.info()).transcriptPath)
  checkRead(ticket)
  if (days === null) {
    // 先画存下的；没有的话要读全，写着正在读。
    // 这个会话不存记录的话，不知道别的会话的在哪里，只能画存下的
    days = saved?.days ?? (root === null ? {} : null)
    await redraw($)
  }
  if (root === null) {
    return
  }
  checkRead(ticket)
  const isWhole = await readSessions($, p, root)
  checkRead(ticket)
  const next: Saved = {
    tag: TAG,
    day: isWhole ? today : done,
    days: merge(saved?.days ?? {}, sumDays(p), now),
  }
  if (!same(next, saved)) {
    try {
      await $.store.set(KEY, next)
    } catch {
      // 存不了就只有这个会话看得到
    }
  }
  checkRead(ticket)
  if (!same(next.days, days)) {
    days = next.days
    await redraw($)
  }
}

async function readUntilDone($: EngineInterface): Promise<void> {
  try {
    while (isAgain) {
      isAgain = false
      const ticket = fileGeneration()
      try {
        await readOnce($)
      } catch {
        if (ticket === fileGeneration()) {
          days ??= {}
          await redraw($)
        }
      }
    }
  } finally {
    reading = null
  }
}

/** 读新增的部分，读完才返回。同一时间只读一遍；读的时候又有人要读，读完再来一遍 */
export async function refreshHistory($: EngineInterface): Promise<void> {
  isAgain = true
  reading ??= readUntilDone($)
  await reading
}
