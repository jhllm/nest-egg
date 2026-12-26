// 费用估算：官方 API 价格，一次请求按它算要多少钱。纯函数，不碰 $。
// 只是估算，不是账单：用订阅的话，套餐里的用量不另外收钱。
//
// 价格抄自 https://platform.claude.com/docs/en/about-claude/pricing（2026-12-23）。
// 出了新模型、改了价，只改这里

import type { RequestTokens, Tally } from '../types'
import { add, modelName, ZERO } from './format'

/** 价格是哪天抄的 */
export const PRICE_DATE = '2026-12-23'

/** 美元 / 百万 token。写缓存分 5 分钟和 1 小时两种有效期 */
type Price = { input: number; read: number; write5m: number; write1h: number; output: number }

// 所有模型写缓存都是输入价的 1.25 倍（5 分钟）和 2 倍（1 小时）
const price = (input: number, read: number, output: number): Price => ({
  input,
  read,
  write5m: input * 1.25,
  write1h: input * 2,
  output,
})

/** Opus 5.5 和 5.6 一个价 */
export const OPUS = price(4, 0.2, 20)

const PRICES: Readonly<Record<string, Price>> = {
  'Fable 5.2': price(8, 0.2, 40),
  'Mythos 5.2': price(8, 0.2, 40),
  'Fable 5.1': price(10, 0.25, 50),
  'Mythos 5.1': price(10, 0.25, 50),
  'Fable 5': price(10, 1, 50),
  'Mythos 5': price(10, 1, 50),
  'Opus 5.6': OPUS,
  'Opus 5.5': OPUS,
  'Opus 5': price(5, 0.5, 25),
  'Opus 4.8': price(5, 0.5, 25),
  'Opus 4.7': price(5, 0.5, 25),
  'Opus 4.6': price(5, 0.5, 25),
  'Opus 4.5': price(5, 0.5, 25),
  'Sonnet 5.6': price(2, 0.1, 10),
  'Sonnet 5.5': price(2, 0.1, 10),
  'Sonnet 5': price(2, 0.2, 10),
  'Sonnet 4.6': price(3, 0.3, 15),
  'Sonnet 4.5': price(3, 0.3, 15),
  'Haiku 5.5': price(0.1, 0.01, 0.5),
  'Haiku 4.5': price(1, 0.1, 5),
}

// Haiku 5.5 一次发过去的超过 10 万 token，整次按贵的一档算
const LONG_PROMPT = 100_000
const LONG_PRICES: Readonly<Record<string, Price>> = { 'Haiku 5.5': price(0.5, 0.05, 2.5) }

// 快速模式所有项都是两倍价，只有这几个模型有
const FAST = ['Fable 5.2', 'Mythos 5.2', 'Opus 5.6', 'Opus 5.5', 'Opus 5']

/** 网页搜索另外按次收：一千次 10 美元 */
const SEARCH = 10 / 1000

/** 费用（美元）：四项 token 各多少，加上网页搜索按次收的 */
export type Costs = RequestTokens & { search: number }

/** 一次请求里影响价格、四项 token 里又看不出来的 */
export type Terms = {
  /** 写入的缓存里有多少是 1 小时有效期的，其余是 5 分钟的 */
  write1h: number
  /** 快速模式 */
  isFast: boolean
  /** 搜了几次网页 */
  searches: number
}

/** 一次请求按官方价格要多少钱；没有这个模型的价格时为 null */
export const costsOf = (model: string, t: Readonly<RequestTokens>, x: Readonly<Terms>): Costs | null => {
  const name = modelName(model)
  const isLong = t.input + t.cacheRead + t.cacheWrite > LONG_PROMPT
  const p = (isLong ? LONG_PRICES[name] : undefined) ?? PRICES[name]
  if (p === undefined || (x.isFast && !FAST.includes(name))) {
    return null
  }
  const unit = (x.isFast ? 2 : 1) / 1e6
  const write1h = Math.min(x.write1h, t.cacheWrite)
  return {
    input: t.input * p.input * unit,
    output: t.output * p.output * unit,
    cacheRead: t.cacheRead * p.read * unit,
    cacheWrite: ((t.cacheWrite - write1h) * p.write5m + write1h * p.write1h) * unit,
    search: x.searches * SEARCH,
  }
}

/** 若干次请求的合计，加上估算的费用 */
export type Bill = Tally & {
  costs: Costs
  /** 其中几次用的模型没有价格，费用里没算 */
  unpriced: number
}

export const NO_BILL: Bill = { requests: 0, tokens: ZERO, costs: { ...ZERO, search: 0 }, unpriced: 0 }

export const addBills = (a: Readonly<Bill>, b: Readonly<Bill>): Bill => ({
  requests: a.requests + b.requests,
  tokens: add(a.tokens, b.tokens),
  costs: { ...add(a.costs, b.costs), search: a.costs.search + b.costs.search },
  unpriced: a.unpriced + b.unpriced,
})

export const sumBills = (list: Iterable<Bill>): Bill => {
  let sum = NO_BILL
  for (const b of list) {
    sum = addBills(sum, b)
  }
  return sum
}

/** 几次请求加起来 */
export const billOf = (requests: Iterable<{ tokens: RequestTokens; costs: Costs | null }>): Bill => {
  let sum = NO_BILL
  for (const r of requests) {
    sum = addBills(sum, {
      requests: 1,
      tokens: r.tokens,
      costs: r.costs ?? NO_BILL.costs,
      unpriced: r.costs === null ? 1 : 0,
    })
  }
  return sum
}

/** 搜了几次网页 */
export const searchesOf = (c: Readonly<Costs>): number => Math.round(c.search / SEARCH)

/** 一共多少钱（美元） */
export const totalCost = (c: Readonly<Costs>): number =>
  c.input + c.output + c.cacheRead + c.cacheWrite + c.search
