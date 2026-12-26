// 输入框上方的横栏：往前看的一行（上下文、限额、缓存、本轮），设置里选"详细"再加三行 token。
// 三行 token 读得到记录文件时按记录文件算（含子代理），读不到时用实时收到的
import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { fit, lineOf, rowsOf } from '../hooks/band'
import type { Seg } from '../hooks/band'
import { resetText, widthOf } from '../hooks/format'
import { PARTS } from '../hooks/settings'
import { zh } from '../hooks/zh'
import type { Gauge, Parts } from '../types'
import {
  AGENT_1,
  AGENTS,
  bandAt,
  barsIn,
  begin,
  comeBack,
  complete,
  dayAt,
  engine,
  files,
  hourAt,
  lines,
  MAIN,
  mountBand,
  NOW,
  prompt,
  ready,
  reply,
  runCommand,
  speaks,
  step,
  stepUsage,
  store,
  stubStart,
  text,
  toastsOf,
  TURN_1,
  usage,
  viewers,
} from './helpers'
import type { Drawn, Engine } from './helpers'

// 横栏上的字：那一行（各项连起来；进度条两边各有一个空格，只算一个）和详细模式的三行（标签和数字交替）
const bandOf = async ($: Engine, bodyColumns = 160, isWorking = false) => {
  const ui = await mountBand($, bodyColumns, isWorking)
  const texts = (await ui.findAll({ type: 'Text' })).map(t => t.text)
  const bars = barsIn((await ui.drawn()) as Drawn)
  await ui.unmount()
  const i = texts.indexOf('本次请求')
  const line = (i < 0 ? texts : texts.slice(0, i)).join('').replace(/ {2}/g, ' ')
  return { line, bars, rows: i < 0 ? [] : texts.slice(i), count: texts.length }
}
const rowTexts = async ($: Engine, bodyColumns = 160) => (await bandOf($, bodyColumns)).rows
const lineText = async ($: Engine, isWorking = false) => (await bandOf($, 160, isWorking)).line

// 某一项的颜色：dim、warning 或 error
const toneOf = async ($: Engine, item: string) => {
  const ui = await mountBand($)
  const el = await ui.find({ type: 'Text', text: item })
  await ui.unmount()
  return el?.props.dimColor === true ? 'dim' : el?.props.color
}

// 引擎每次回复后推来的读数；限额的第三个数是多久以后重置，不写就是不知道
const measure = (
  $: Engine,
  o: { percent?: number; limits?: [string, number, number?][]; cacheLeft?: number; isWarm?: boolean },
) =>
  $.session.measure({
    context:
      o.percent === undefined
        ? { window: 200_000 }
        : { tokens: o.percent * 2000, window: 200_000, percent: o.percent },
    rateLimits: (o.limits ?? []).map(([kind, percentUsed, resetIn]) => ({
      kind,
      percentUsed,
      ...(resetIn === undefined ? {} : { resetsAt: new Date(NOW + resetIn).toISOString() }),
    })),
    ...(o.cacheLeft === undefined
      ? {}
      : { promptCache: { isWarm: o.isWarm ?? true, expiresAt: NOW + o.cacheLeft, ttl: '5m' as const } }),
    changed: ['context'],
  })

const HOUR = 3_600_000
// 1 小时以后、3 天以后重置，横栏上写的字
const FIVE = `${hourAt(HOUR)} 重置`
const WEEK = `周${'日一二三四五六'[dayAt(72 * HOUR)]}重置`

// 第一轮之后又一轮，一次请求
const TWO_TURNS = TURN_1 + lines(prompt('p2', 'more', 100), reply('b1', 'r3', text('ok'), usage(1, 2, 3, 4), { sec: 110 }))

const DETAILED = { settings: { isBandDetailed: true } }

// ---- 那一行 ----

test('那一行：还没有读数时写"—"，本轮按记录文件', async ($, on) => {
  await ready($, on, { [MAIN]: TURN_1 })

  expect(await lineText($)).toBe('上下文 — · 缓存 — · 本轮 2 次 · 输出 70')
})

test('那一行：上下文、限额和重置时间、缓存倒计时、本轮；限额按 5 小时、本周排', async ($, on) => {
  await ready($, on, { [MAIN]: TURN_1 })
  await measure($, {
    percent: 25,
    limits: [
      ['seven_day', 18, 72 * HOUR],
      ['five_hour', 42, HOUR],
    ],
    cacheLeft: 192_000,
  })

  const limits = `5 小时 42% ${FIVE} · 本周 18% ${WEEK}`
  expect(await lineText($)).toBe(`上下文 25% · ${limits} · 缓存 热 3:12 · 本轮 2 次 · 输出 70`)
  // 回复进行中不倒计时（每次请求都会续上）
  expect(await lineText($, true)).toBe(`上下文 25% · ${limits} · 缓存 热 · 本轮 2 次 · 输出 70`)
})

// 引擎推来的百分比是按模型的窗口算的，离自动压缩还有多远看不出来
test('那一行：上下文按自动压缩的大小算，和 Claude 自带的明细一样；中途改了大小，跟着变', async ($, on) => {
  const context = { window: 1_000_000, breakdown: { rawMaxTokens: 400_000 } }
  await ready($, on, { [MAIN]: TURN_1 }, undefined, context)
  const push = () =>
    $.session.measure({
      context: { tokens: 336_790, window: 1_000_000, percent: 34 },
      rateLimits: [],
      changed: ['context'],
    })
  await push()
  expect(await lineText($)).toContain('上下文 84%')
  expect(await toneOf($, '上下文 84%')).toBe('warning')

  context.breakdown.rawMaxTokens = 800_000
  await push()
  expect(await lineText($)).toContain('上下文 42%')
})

// 真引擎：会话重新打开以后，发过一次请求才按服务器定的大小压缩，在那之前报的是模型自己的窗口
const OPUS = 'claude-opus-5-6'
const DAY = 86_400_000
const engineSays = (rawMaxTokens: number, autocompactSource: string, tokens = 250_000) => ({
  tokens,
  window: 1_000_000,
  breakdown: { rawMaxTokens, autocompactSource },
})
const REOPENED = engineSays(1_000_000, 'model-default')

// 打开一个 25 万 token 的会话，windows 是别的会话记下的；返回存储
const openWith = async ($: Engine, on: On, windows: object, context: object = REOPENED) => {
  const saved = store(on, { windows })
  on('session.model', () => ({ value: OPUS }))
  await ready($, on, { [MAIN]: TURN_1 }, undefined, context)
  return saved
}
const pushAgain = ($: Engine) =>
  $.session.measure({
    context: { tokens: 250_000, window: 1_000_000, percent: 25 },
    rateLimits: [],
    changed: ['context'],
  })
const seen = (size: number, age: number) => ({ [OPUS]: { size, at: NOW - age } })

test('那一行：会话重新打开、还没发消息时，上下文按记下的自动压缩大小算；发过就照引擎的', async ($, on) => {
  const queue = engine(on)
  await openWith($, on, seen(400_000, DAY))
  expect(await lineText($)).toContain('上下文 63%')

  // 发过以后还报模型的窗口，那就真是这么大（比如定时任务的会话）
  queue.push(stepUsage(10, 5, 0, 0))
  await step($, 't2', 0)
  await pushAgain($)
  expect(await lineText($)).toContain('上下文 25%')
})

for (const [when, windows, percent, context] of [
  ['没记过', {}, 25, REOPENED],
  ['记下的是别的模型', { 'claude-haiku-5-5': { size: 400_000, at: NOW } }, 25, REOPENED],
  ['记下的过了 30 天', seen(400_000, 30 * DAY), 25, REOPENED],
  ['对话比记下的还长', seen(400_000, DAY), 45, engineSays(1_000_000, 'model-default', 450_000)],
  ['大小是你自己设的', seen(400_000, DAY), 25, engineSays(1_000_000, 'settings')],
  ['记下的认不出来', { [OPUS]: 400_000 }, 25, REOPENED],
] as const) {
  test(`那一行：会话重新打开，${when}，上下文照引擎报的算`, async ($, on) => {
    await openWith($, on, windows, context)
    expect(await lineText($)).toContain(`上下文 ${percent}%`)
  })
}

for (const [what, before, size, after] of [
  ['没记过就记下', {}, 400_000, seen(400_000, 0)],
  ['一天以内没变，不重新写', seen(400_000, DAY - 1), 400_000, seen(400_000, DAY - 1)],
  ['没变，满一天重新写', seen(400_000, DAY), 400_000, seen(400_000, 0)],
  ['变小了就换', seen(500_000, 1), 400_000, seen(400_000, 0)],
  ['更大的不记', seen(400_000, 29 * DAY), 531_414, seen(400_000, 29 * DAY)],
  ['更大的，记下的过了 30 天才换', seen(400_000, 30 * DAY), 500_000, seen(500_000, 0)],
] as const) {
  test(`自动压缩的大小记给别的会话：${what}`, async ($, on) => {
    const saved = await openWith($, on, before, engineSays(size, 'experiment'))
    expect(saved.get('windows')).toEqual(after)
    // 自己这个会话照引擎的
    expect(await lineText($)).toContain(`上下文 ${Math.round((250_000 / size) * 100)}%`)

    // 后面每次读数，没变就不再碰存储
    saved.delete('windows')
    await pushAgain($)
    expect(saved.has('windows')).toBe(false)
  })
}

test('那一行：问不到自动压缩的大小时，上下文按模型的窗口算', async ($, on) => {
  mock.clock(on, { now: NOW })
  on('session.measure', (_, e) => ({ changed: e.changed }))
  await measure($, { percent: 25 })

  expect(await lineText($)).toContain('上下文 25%')
})

test('那一行：越过 70% 变黄、90% 变红', async ($, on) => {
  await ready($, on, { [MAIN]: TURN_1 })
  await measure($, {
    percent: 72,
    limits: [
      ['five_hour', 93, HOUR],
      ['seven_day', 10],
    ],
  })

  expect(await toneOf($, '上下文 72%')).toBe('warning')
  expect(await toneOf($, ' 93%')).toBe('error')
  expect(await toneOf($, ' 10%')).toBe('dim')
  // 要看的是百分比，重置时间不跟着变色
  expect(await toneOf($, ` ${FIVE}`)).toBe('dim')
})

test('重置时间离得越近写得越细：今天的、12 小时以内的写几点，再远写明天、周几，满一星期写哪天', () => {
  // 2026-12-24 是星期四
  const on = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).getTime()
  const seen = (...at: Parameters<typeof on>) => resetText(on(...at), on(24, 15))

  expect(seen(24, 15, 20)).toBe(' 15:20 重置')
  expect(seen(24, 23, 5)).toBe(' 23:05 重置')
  expect(seen(25, 2, 59)).toBe(' 2:59 重置')
  expect(seen(25, 3)).toBe(' 明天重置')
  expect(seen(25, 23, 59)).toBe(' 明天重置')
  expect(seen(26, 0)).toBe(' 周六重置')
  expect(seen(30, 23, 59)).toBe(' 周三重置')
  expect(seen(31, 0)).toBe(' 12月31日重置')
})

// 横栏一变，上面的按钮就全部换新，正好那一刻的点击会落空：时间还多的时候一分钟只变一次
test('那一行：缓存剩得多时只写分钟，一分钟变一次；最后 5 分钟写到秒', async ($, on) => {
  const { clock } = await ready($, on, { [MAIN]: TURN_1 })
  await measure($, { cacheLeft: HOUR })
  const seen: string[] = []
  const look = async () => {
    const text = /缓存 热 [\d:]+(?: 分)?/.exec(await lineText($))?.[0] ?? '没有'
    if (text !== seen.at(-1)) {
      seen.push(text)
    }
  }
  await look()
  for (let i = 0; i < 125; i++) {
    await clock.advance(1000)
    await look()
  }
  expect(seen).toEqual(['缓存 热 60 分', '缓存 热 59 分', '缓存 热 58 分', '缓存 热 57 分'])

  await clock.advance(HOUR - 125_000 - 302_000)
  seen.length = 0
  for (let i = 0; i < 5; i++) {
    await look()
    await clock.advance(1000)
  }
  expect(seen).toEqual(['缓存 热 5 分', '缓存 热 4:59', '缓存 热 4:58'])
})

test('那一行：缓存倒计时最后几分钟每秒走，不到 30 秒变黄，过期后写"冷"', async ($, on) => {
  const { clock } = await ready($, on, { [MAIN]: TURN_1 })
  await measure($, { cacheLeft: 40_000 })
  expect(await lineText($)).toContain('缓存 热 0:40')

  await clock.advance(1000)
  expect(await lineText($)).toContain('缓存 热 0:39')
  await clock.advance(10_000)
  expect(await lineText($)).toContain('缓存 热 0:29')
  expect(await toneOf($, '缓存 热 0:29')).toBe('warning')

  await clock.advance(30_000)
  expect(await lineText($)).toContain('缓存 冷')
})

// 倒计时每看一次，都要读一回上次画的是几点（没画横栏时，别处不读它）
const countLooks = (on: On) => {
  let n = 0
  on('state.get', (_, e, next) => {
    n += (e as unknown as { key: string }).key === 'now' ? 1 : 0
    return next(e)
  })
  return () => n
}

test('倒计时不每秒醒来：一小时的缓存，十分钟里只看几十次', async ($, on) => {
  const looks = countLooks(on)
  const { clock } = await ready($, on, { [MAIN]: TURN_1 })
  await measure($, { cacheLeft: HOUR })
  const before = looks()
  await clock.advance(600_000)

  // 半分钟一次，加上一分钟变一次字；要写新的几点时多读一回
  expect(looks() - before).toBeGreaterThan(15)
  expect(looks() - before).toBeLessThan(60)
  expect(await lineText($)).toContain('缓存 热 50 分')
})

test('没人看的时候倒计时不走，缓存快过期照样提醒；切回来马上对准', async ($, on) => {
  const looks = countLooks(on)
  const toasts = toastsOf(on)
  viewers(on)
  const { clock } = await ready($, on, { [MAIN]: TURN_1 })
  await measure($, { cacheLeft: 200_000 })
  const before = looks()
  await clock.advance(169_000)
  expect(looks() - before).toBeLessThan(20)
  expect(toasts).toEqual([])

  await clock.advance(1000)
  expect(toasts).toHaveLength(1)
  expect(toasts[0]).toContain('缓存还有 30 秒过期')

  await clock.advance(7000)
  expect(await lineText($)).toContain('缓存 热 0:30')
  await comeBack($)
  await clock.advance(0)
  expect(await lineText($)).toContain('缓存 热 0:23')
  await clock.advance(1000)
  expect(await lineText($)).toContain('缓存 热 0:22')
})

test('回复的时候不走倒计时；一轮结束马上接着走，不用等新的读数', async ($, on) => {
  const { clock } = await ready($, on, { [MAIN]: TURN_1 }, () => {
    on('turn.start', (_, e) => ({ turnId: e.turnId }))
    on('turn.complete', (_, e) => ({ text: e.answer }))
  })
  await measure($, { cacheLeft: 200_000 })
  await $.turn.start({ turnId: 't2', prompt: 'hi' } as never)
  await clock.advance(7000)
  expect(await lineText($)).toContain('缓存 热 3:20')

  await complete($, 't2')
  await clock.advance(0)
  expect(await lineText($)).toContain('缓存 热 3:13')
  await clock.advance(1000)
  expect(await lineText($)).toContain('缓存 热 3:12')
})

test('那一行：别的会话存下的限额读数，新会话一打开就显示，标明多久前；过了重置时间写"—"，不再写几点重置', async ($, on) => {
  store(on, {
    limits: {
      at: NOW - 12 * 60_000,
      list: [
        { kind: 'five_hour', percent: 42, resetsAt: NOW - 1000 },
        { kind: 'seven_day', percent: 18, resetsAt: NOW + 72 * HOUR },
      ],
    },
  })
  await ready($, on, { [MAIN]: TURN_1 })

  const { line, bars } = await bandOf($)
  // "12 分钟前"紧跟着百分比：说的是读数，不是重置
  expect(line).toBe(`上下文 — · 5 小时 — · 本周 18%（12 分钟前） ${WEEK} · 缓存 — · 本轮 2 次 · 输出 70`)
  // 没有读数的那一项不画进度条
  expect(bars).toEqual(['18% rate_limit_fill'])
})

test('那一行：这个会话报来的限额存进全局存储', async ($, on) => {
  const saved = store(on)
  await ready($, on, { [MAIN]: TURN_1 })
  await measure($, { limits: [['five_hour', 42, HOUR]] })

  expect(saved.get('limits')).toEqual({ at: NOW, list: [{ kind: 'five_hour', percent: 42, resetsAt: NOW + HOUR }] })
})

// 限额是账号共用的，每个会话读到了都存进共用的那一份；没有人来通知别的会话
const readAt = (at: number, ...list: [string, number, number][]) => ({
  at,
  list: list.map(([kind, percent, resetIn]) => ({ kind, percent, resetsAt: NOW + resetIn })),
})

test('限额：别的会话读到了新的，闲着的这个半分钟以内跟上；重置以后的新窗口也跟上', async ($, on) => {
  const saved = store(on)
  const { clock } = await ready($, on, { [MAIN]: TURN_1 })
  await measure($, { limits: [['five_hour', 42, HOUR]] })
  await clock.advance(12 * 60_000)
  expect(await lineText($)).toMatch(/5 小时 42%（1\d 分钟前）/)

  saved.set('limits', readAt(clock.now(), ['five_hour', 77, HOUR]))
  await clock.advance(30_000)
  expect(await lineText($)).toContain(`5 小时 77% ${FIVE}`)

  await clock.advance(HOUR)
  expect(await lineText($)).toContain('5 小时 —')
  saved.set('limits', readAt(clock.now(), ['five_hour', 3, 6 * HOUR]))
  await clock.advance(30_000)
  expect(await lineText($)).toContain(`5 小时 3% ${hourAt(6 * HOUR)} 重置`)
})

test('限额：切回来马上跟上，不用等半分钟', async ($, on) => {
  const saved = store(on)
  viewers(on)
  const { clock } = await ready($, on, { [MAIN]: TURN_1 })
  saved.set('limits', readAt(NOW, ['five_hour', 77, HOUR]))

  await comeBack($)
  await clock.advance(0)
  expect(await lineText($)).toContain('5 小时 77%')
})

test('限额：存着的不比手上的新，就不换，也不白写一遍；只看，不往回存', async ($, on) => {
  let writes = 0
  on('state.set', (_, e, next) => {
    writes += (e as unknown as { key: string }).key === 'gauge' ? 1 : 0
    return next(e)
  })
  const saved = store(on)
  const { clock } = await ready($, on, { [MAIN]: TURN_1 })
  await clock.advance(1000)
  await measure($, { limits: [['five_hour', 42, HOUR]] })

  const before = writes
  const old = readAt(NOW, ['five_hour', 30, HOUR])
  saved.set('limits', old)
  await clock.advance(5 * 60_000)
  expect(await lineText($)).toContain('5 小时 42%')
  expect(writes).toBe(before)
  expect(saved.get('limits')).toBe(old)
})

// 引擎等一次回复结束才报限额，报的是回复开始时的
test('限额：两个会话同时在用，晚到的读数不让数字往回跳，也不存；隔了一阵还是变少，照新的来', async ($, on) => {
  const saved = store(on)
  const { clock } = await ready($, on, { [MAIN]: TURN_1 })
  const theirs = readAt(NOW, ['five_hour', 55, HOUR], ['seven_day', 34, 72 * HOUR])
  saved.set('limits', theirs)
  const mine = async (five: [number, number] | null, week: number) => {
    await measure($, { limits: [...(five === null ? [] : [['five_hour', ...five] as [string, number, number]]), ['seven_day', week, 72 * HOUR]] })
    return (await lineText($)).match(/5 小时 (\d+)%/)?.[1]
  }

  expect(await mine([53, HOUR], 34)).toBe('55')
  // 回复开始以后 5 小时窗口重置了，引擎把那一项拿掉了
  expect(await mine(null, 34)).toBe('55')
  expect(saved.get('limits')).toBe(theirs)

  // 有一个窗口变多了，就是新的
  expect(await mine([56, HOUR], 33.9)).toBe('56')
  // 下一个窗口从头用起
  expect(await mine([2, 6 * HOUR], 33.9)).toBe('2')
  // 换了套餐：同样的用量，占得少了
  expect(await mine([1, 6 * HOUR], 17)).toBe('2')
  await clock.advance(5 * 60_000)
  expect(await mine([1, 6 * HOUR], 17)).toBe('1')
  expect(saved.get('limits')).toEqual(readAt(clock.now(), ['five_hour', 1, 6 * HOUR], ['seven_day', 17, 72 * HOUR]))
})

/** 重新加载插件：引擎给的限额还是这个会话上一次回复时的，可能是几小时以前的 */
const reload = async ($: Engine, on: On) => {
  const clock = mock.clock(on, { now: NOW })
  files(on, { [MAIN]: TURN_1 })
  stubStart(on, undefined, [{ kind: 'five_hour', percentUsed: 42, resetsAt: new Date(NOW + HOUR).toISOString() }])
  await begin($)
  await clock.advance(0)
}

test('限额：重新加载插件，引擎给的旧读数不当成刚读到的，用存着的', async ($, on) => {
  const theirs = readAt(NOW - 12 * 60_000, ['five_hour', 77, HOUR])
  const saved = store(on, { limits: theirs })
  await reload($, on)
  expect(await lineText($)).toContain('5 小时 77%（12 分钟前）')
  expect(saved.get('limits')).toBe(theirs)
})

test('限额：重新加载插件，一份都没存过，就用引擎给的', async ($, on) => {
  store(on)
  await reload($, on)
  expect(await lineText($)).toContain('5 小时 42%')
})

test('那一行：限额带一条进度条，长短和颜色跟着百分比，超过 100 的画满', async ($, on) => {
  await ready($, on, { [MAIN]: TURN_1 })
  await measure($, {
    percent: 95,
    limits: [
      ['spend_limit', 104],
      ['seven_day', 71.6],
      ['five_hour', 42.4],
    ],
  })
  const { line, bars } = await bandOf($)
  expect(line).toContain('上下文 95% · 5 小时 42% · 本周 72% · 额度 104%')
  expect(bars).toEqual(['42% rate_limit_fill', '72% warning', '100% error'])

  await measure($, { limits: [['five_hour', 0, HOUR]] })
  expect((await bandOf($)).bars).toEqual(['空'])
})

test('额度的字和进度条同一种颜色，按写出来的整数算：69.6 写成 70%，是黄的', async ($, on) => {
  await ready($, on, { [MAIN]: TURN_1 })
  const at = async (percent: number) => {
    await measure($, { limits: [['five_hour', percent, HOUR]] })
    return [(await bandOf($)).bars[0], await toneOf($, ` ${Math.round(percent)}%`)]
  }
  expect(await at(69.4)).toEqual(['69% rate_limit_fill', 'dim'])
  expect(await at(69.6)).toEqual(['70% warning', 'warning'])
  expect(await at(89.6)).toEqual(['90% error', 'error'])
})

test('那一行：放不下时进度条先变短，再去掉本轮，还放不下就不画进度条，从后往前去掉几项', () => {
  const g: Gauge = {
    context: { tokens: 1, window: 2, percent: 50 },
    limits: [
      { kind: 'five_hour', percent: 42, resetsAt: null },
      { kind: 'seven_day', percent: 18, resetsAt: null },
    ],
    limitsAt: NOW,
    cache: null,
  }
  const texts = ['上下文 50%', '5 小时 42%', '本周 18%', '缓存 —', '本轮 —']
  const wide = (n: number) => widthOf(texts.slice(0, n).join(' · '))
  const at = (room: number) => {
    const { segs: shown, bar } = fit(hides => lineOf(g, null, NOW, { hides }), room)
    return { texts: shown.map(s => s.text), bar }
  }

  // 两条进度条，每条多一个空格
  const bars = (width: number) => 2 * (width + widthOf(' '))
  expect(at(wide(5) + bars(6) + 0.1)).toEqual({ texts, bar: 6 })
  expect(at(wide(5) + bars(6) - 0.1)).toEqual({ texts, bar: 4 })
  expect(at(wide(5) + bars(4) - 0.1)).toEqual({ texts: texts.slice(0, 4), bar: 4 })
  expect(at(wide(4) + bars(4) + 0.1)).toEqual({ texts: texts.slice(0, 4), bar: 4 })
  expect(at(wide(4) + bars(4) - 0.1)).toEqual({ texts, bar: 0 })
  expect(at(wide(5) - 0.1)).toEqual({ texts: texts.slice(0, 4), bar: 0 })
  expect(at(wide(2) + 0.1)).toEqual({ texts: texts.slice(0, 2), bar: 0 })
})

test('那一行：重置时间给谁让、谁给它让：先去掉输出、本轮，再去掉本周的，再不画进度条，最后才去掉 5 小时的', () => {
  const tokens = { input: 0, output: 70, cacheRead: 0, cacheWrite: 0 }
  const g: Gauge = {
    context: { tokens: 1, window: 2, percent: 50 },
    limits: [
      { kind: 'five_hour', percent: 42, resetsAt: NOW + HOUR },
      { kind: 'seven_day', percent: 18, resetsAt: NOW + 72 * HOUR },
    ],
    limitsAt: NOW,
    cache: null,
  }
  const [five, week] = [` ${FIVE}`, ` ${WEEK}`]
  const all = ['上下文 50%', '5 小时 42%', five, '本周 18%', week, '缓存 —', '本轮 2 次', '输出 70']
  const noOutput = all.slice(0, 7)
  const noTurn = all.slice(0, 6)
  const onlyFive = noTurn.filter(x => x !== week)
  const none = onlyFive.filter(x => x !== five)
  // 重置时间紧跟在百分比后面，前面没有分隔
  const wide = (texts: string[]) => widthOf(texts.join(' · ').replaceAll(' ·  ', ' '))
  const bars = (width: number) => 2 * (width + widthOf(' '))
  const at = (room: number) => {
    const { segs: shown, bar } = fit(hides => lineOf(g, { requests: 2, tokens }, NOW, { hides }), room)
    return { texts: shown.map(s => s.text), bar }
  }

  expect(at(wide(all) + bars(6) + 0.1)).toEqual({ texts: all, bar: 6 })
  expect(at(wide(all) + bars(6) - 0.1)).toEqual({ texts: all, bar: 4 })
  expect(at(wide(all) + bars(4) - 0.1)).toEqual({ texts: noOutput, bar: 4 })
  expect(at(wide(noOutput) + bars(4) - 0.1)).toEqual({ texts: noTurn, bar: 4 })
  expect(at(wide(noTurn) + bars(4) - 0.1)).toEqual({ texts: onlyFive, bar: 4 })
  expect(at(wide(onlyFive) + bars(4) + 0.1)).toEqual({ texts: onlyFive, bar: 4 })
  expect(at(wide(onlyFive) + 0.1)).toEqual({ texts: onlyFive, bar: 0 })
  expect(at(wide(none) + 0.1)).toEqual({ texts: none, bar: 0 })
})

// app 默认的对话列是 768 像素，横栏有 84 到 88 格
test('那一行：平常宽度的窗口里，进度条、两个重置时间、本轮都在；宽窗口里什么都在；窄窗口里只剩字', async ($, on) => {
  await ready($, on, { [MAIN]: TURN_1 })
  await measure($, {
    percent: 84,
    limits: [
      ['five_hour', 42, HOUR],
      ['seven_day', 18, 72 * HOUR],
    ],
    cacheLeft: 52 * 60_000,
  })
  const usual = await bandOf($, 84)
  expect(usual.line).toBe(`上下文 84% · 5 小时 42% ${FIVE} · 本周 18% ${WEEK} · 缓存 热 52 分 · 本轮 2 次`)
  expect(usual.bars).toHaveLength(2)

  const wide = await bandOf($, 100)
  expect(wide.line).toBe(`${usual.line} · 输出 70`)
  expect(wide.bars).toHaveLength(2)

  const narrow = await bandOf($, 60)
  expect(narrow.line).toBe(`上下文 84% · 5 小时 42% ${FIVE} · 本周 18% · 缓存 热 52 分`)
  expect(narrow.bars).toEqual([])
})

test('那一行：万一宽度估少了，切掉末尾一点，不会每一项都折成两行', async ($, on) => {
  await ready($, on, { [MAIN]: TURN_1 })
  const ui = await mountBand($)
  const boxes = (n: Drawn): Exclude<Drawn, string>[] =>
    typeof n === 'string' ? [] : [n, ...(n.children ?? []).flatMap(boxes)]
  const cut = boxes((await ui.drawn()) as Drawn).filter(b => b.props?.overflow === 'hidden')
  await ui.unmount()

  expect(cut).toHaveLength(1)
  expect(cut[0]?.props).toMatchObject({ flexShrink: 1 })
  expect(cut[0]?.children?.map(x => (typeof x === 'string' ? x : x.props))).toMatchObject([{ flexShrink: 0 }])
})

test('那一行：离开一阵再回来，多出"几分钟前"，平常宽度里进度条和 5 小时的重置时间还在', async ($, on) => {
  const { clock } = await ready($, on, { [MAIN]: TURN_1 })
  await measure($, {
    percent: 84,
    limits: [
      ['five_hour', 42, HOUR],
      ['seven_day', 18, 72 * HOUR],
    ],
    cacheLeft: HOUR,
  })
  await clock.advance(12 * 60_000)
  const { line, bars } = await bandOf($, 84)
  // 这两个数最多晚 30 秒
  expect(line.replace(/（1\d 分钟前） · 缓存 热 4\d 分$/, '…')).toBe(`上下文 84% · 5 小时 42% ${FIVE} · 本周 18%…`)
  expect(bars).toHaveLength(2)
})

test('那一行：每一项都能单独关掉；前面没写"本轮几次"时，输出写明是本轮的', async ($, on) => {
  const saved = store(on)
  await ready($, on, { [MAIN]: TURN_1 })
  await measure($, {
    percent: 25,
    limits: [
      ['five_hour', 42, HOUR],
      ['seven_day', 18, 72 * HOUR],
    ],
    cacheLeft: 192_000,
  })
  const five = `5 小时 42% ${FIVE}`
  const week = `本周 18% ${WEEK}`
  const without = async (...band: Parts['band'][]) => {
    saved.set('settings', { historyScope: 'session', hides: { band } })
    await runCommand($, '提醒 开')
    return lineText($)
  }

  expect(await without('context')).toBe(`${five} · ${week} · 缓存 热 3:12 · 本轮 2 次 · 输出 70`)
  const rest = '缓存 热 3:12 · 本轮 2 次 · 输出 70'
  // 只关百分比，重置时间还在，写上是哪个限额的；两个重置时间各关各的
  expect(await without('five_hour')).toBe(`上下文 25% · 5 小时 ${FIVE} · ${week} · ${rest}`)
  expect(await without('seven_day')).toBe(`上下文 25% · ${five} · 本周 ${WEEK} · ${rest}`)
  expect(await without('five_hour_reset')).toBe(`上下文 25% · 5 小时 42% · ${week} · ${rest}`)
  expect(await without('seven_day_reset')).toBe(`上下文 25% · ${five} · 本周 18% · ${rest}`)
  expect(await without('five_hour', 'five_hour_reset')).toBe(`上下文 25% · ${week} · ${rest}`)
  expect(await without('seven_day', 'seven_day_reset')).toBe(`上下文 25% · ${five} · ${rest}`)
  expect(await without('cache')).toBe(`上下文 25% · ${five} · ${week} · 本轮 2 次 · 输出 70`)
  expect(await without('output')).toBe(`上下文 25% · ${five} · ${week} · 缓存 热 3:12 · 本轮 2 次`)
  expect(await without('requests')).toBe(`上下文 25% · ${five} · ${week} · 缓存 热 3:12 · 本轮输出 70`)
  expect(await without('context', 'cache', 'requests', 'output')).toBe(`${five} · ${week}`)
  // 全关了只剩右边的按钮
  expect(await without(...PARTS.band)).toBe('')
})

test('那一行：限额读数旧了，"多久前"跟在还显示着的限额后面；限额都关了就不写', () => {
  const g = {
    context: null,
    limits: [
      { kind: 'five_hour', percent: 42, resetsAt: null },
      { kind: 'seven_day', percent: 18, resetsAt: null },
    ],
    limitsAt: NOW - 12 * 60_000,
    cache: null,
  }
  const text = (...hides: Parts['band'][]) => lineOf(g, null, NOW, { hides }).map(s => s.text)
  expect(text('context', 'seven_day', 'cache', 'requests', 'output')).toEqual(['5 小时 42%', '（12 分钟前）'])
  expect(text('five_hour', 'seven_day', 'cache')).toEqual(['上下文 —', '本轮 —'])
})

test('那一行：只留重置时间也行：不画进度条，过了那个时间写"—"，"多久前"只跟百分比，挤的时候先去掉本周的', () => {
  const g = {
    context: null,
    limits: [
      { kind: 'five_hour', percent: 42, resetsAt: NOW + HOUR },
      { kind: 'seven_day', percent: 18, resetsAt: NOW + 72 * HOUR },
    ],
    limitsAt: NOW - 12 * 60_000,
    cache: null,
  }
  const segs = (at: number, ...hides: Parts['band'][]) =>
    lineOf(g, null, at, { hides: ['context', 'cache', 'requests', 'output', ...hides] })
  const texts = (list: Seg[]) => list.map(s => s.text)

  expect(texts(segs(NOW, 'five_hour'))).toEqual([`5 小时 ${FIVE}`, '本周 18%', '（12 分钟前）', ` ${WEEK}`])
  expect(texts(segs(NOW, 'seven_day'))).toEqual(['5 小时 42%', '（12 分钟前）', ` ${FIVE}`, `本周 ${WEEK}`])

  const both = segs(NOW, 'five_hour', 'seven_day')
  const all = [`5 小时 ${FIVE}`, `本周 ${WEEK}`]
  expect(texts(both)).toEqual(all)
  expect(both.filter(s => s.level !== undefined || s.isAttached === true)).toEqual([])
  expect(texts(segs(NOW + 2 * HOUR, 'five_hour', 'seven_day'))).toEqual(['5 小时 —', all[1]])
  // 两样都关了的，过了时间也不写
  expect(texts(segs(NOW + 2 * HOUR, 'five_hour', 'five_hour_reset', 'seven_day'))).toEqual([all[1]])

  const wide = widthOf(all.join(' · '))
  const at = (room: number) =>
    texts(fit(hides => segs(NOW, 'five_hour', 'seven_day', ...(hides as Parts['band'][])), room).segs)
  expect(at(wide + 0.1)).toEqual(all)
  expect(at(wide - 0.1)).toEqual(all.slice(0, 1))
  expect(at(widthOf(all[0]!) - 0.1)).toEqual([])
})

test('三行 token：每一行都能单独关掉；和上面那行数字一样的不重复写', () => {
  const one = { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 }
  const labels = (turn: number, session: number, ...hides: Parts['rows'][]) =>
    rowsOf(
      {
        last: one,
        turn: { requests: turn, tokens: one },
        session: { requests: session, tokens: one },
        agentRequests: 0,
      },
      hides,
    ).map(r => r.label)

  expect(labels(2, 5)).toEqual(['本次请求', '本轮 2 次', '会话 5 次'])
  expect(labels(2, 5, 'turn')).toEqual(['本次请求', '会话 5 次'])
  expect(labels(2, 5, 'request', 'session')).toEqual(['本轮 2 次'])
  // 这一轮只有一次请求：平时和"本次请求"一样，不写；"本次请求"关掉了就要写
  expect(labels(1, 5)).toEqual(['本次请求', '会话 5 次'])
  expect(labels(1, 5, 'request')).toEqual(['本轮 1 次', '会话 5 次'])
  expect(labels(2, 2)).toEqual(['本次请求', '本轮 2 次'])
  expect(labels(2, 2, 'turn')).toEqual(['本次请求', '会话 2 次'])
  expect(labels(2, 5, 'request', 'turn', 'session')).toEqual([])
})

test('终端、VS Code、手机上不显示', async ($, on) => {
  await ready($, on, { [MAIN]: TURN_1 })

  for (const surface of ['terminal', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...bandAt(), surface })
    expect(await ui.find({ type: 'Text', text: /上下文/ })).toBeUndefined()
    await ui.unmount()
  }
})

// ---- 详细模式的三行 ----

test('/nest-egg 详细：在下面加上三行 token，再敲一次去掉；记进所有会话共用的设置', async ($, on) => {
  const saved = store(on)
  await ready($, on, { [MAIN]: TWO_TURNS })
  expect(await rowTexts($)).toEqual([])

  expect((await runCommand($, '详细')).text).toBe(zh.command.detailOn)
  expect(await rowTexts($)).toEqual([
    '本次请求',
    '输入 1 · 输出 2 · 缓存读取 3 · 缓存写入 4 · 命中 38%',
    '会话 3 次',
    '输入 16 · 输出 72 · 缓存读取 2.1k · 缓存写入 104 · 命中 95%',
  ])
  expect((saved.get('settings') as { isBandDetailed: boolean }).isBandDetailed).toBe(true)

  expect((await runCommand($, '详细')).text).toBe(zh.command.detailOff)
  expect(await rowTexts($)).toEqual([])
})

test('记录文件：子代理的请求算进会话累计，标出其中几次是子代理的', async ($, on) => {
  store(on, DETAILED)
  await ready($, on, { [MAIN]: TWO_TURNS, [`${AGENTS}/agent-a1.jsonl`]: AGENT_1 })

  expect((await rowTexts($)).slice(2)).toEqual([
    '会话 5 次 含子代理 2',
    '输入 216 · 输出 92 · 缓存读取 2.1k · 缓存写入 104 · 命中 87%',
  ])
})

test('记录文件：每次请求结束后读新增的部分', async ($, on) => {
  store(on, DETAILED)
  const { clock, fs } = await ready($, on, { [MAIN]: TURN_1 }, () => {
    engine(on).push(stepUsage(9, 9, 9, 9))
  })
  expect((await rowTexts($)).slice(2)).toEqual([
    '本轮 2 次',
    '输入 15 · 输出 70 · 缓存读取 2.1k · 缓存写入 100 · 命中 95%',
  ])

  fs.append(MAIN, lines(prompt('p2', 'more', 100), reply('b1', 'r3', text('ok'), usage(1, 2, 3, 4), { sec: 110 })))
  await step($, 't2', 0)
  await clock.advance(300)

  // 以记录文件为准，不是 turn.step 答的那份
  expect(await rowTexts($)).toEqual([
    '本次请求',
    '输入 1 · 输出 2 · 缓存读取 3 · 缓存写入 4 · 命中 38%',
    '会话 3 次',
    '输入 16 · 输出 72 · 缓存读取 2.1k · 缓存写入 104 · 命中 95%',
  ])
  expect(await lineText($)).toContain('本轮 1 次 · 输出 2')
})

test('记录文件读不懂（格式变了）：退回实时收到的', async ($, on) => {
  store(on, DETAILED)
  const queue = engine(on)
  const { clock } = await ready($, on, { [MAIN]: lines(prompt('p1', 'hi', 0), '{"type":"assistant","odd":1}') })

  queue.push(stepUsage(1234, 567, 89012, 3456))
  await step($, 't1', 0)
  await clock.advance(300)
  expect(await rowTexts($)).toEqual(['本次请求', '输入 1.2k · 输出 567 · 缓存读取 89k · 缓存写入 3.5k · 命中 95%'])
})

// 下面几条没有开会话、没有记录文件：三行 token 用实时收到的数字

const detailed = async ($: Engine) => {
  await runCommand($, '详细')
}

test('实时：同一轮两次请求多出本轮合计；新的一轮出现会话累计', async ($, on) => {
  speaks(on)
  store(on)
  engine(on).push(stepUsage(1000, 100, 9000, 0), stepUsage(500, 200, 10000, 500), stepUsage(200, 50, 9800, 0))
  await detailed($)
  await step($, 't1', 0)
  expect(await rowTexts($)).toEqual(['本次请求', '输入 1k · 输出 100 · 缓存读取 9k · 缓存写入 0 · 命中 90%'])

  await step($, 't1', 1)
  expect(await rowTexts($)).toEqual([
    '本次请求',
    '输入 500 · 输出 200 · 缓存读取 10k · 缓存写入 500 · 命中 91%',
    '本轮 2 次',
    '输入 1.5k · 输出 300 · 缓存读取 19k · 缓存写入 500 · 命中 90%',
  ])

  await step($, 't2', 0)
  expect(await rowTexts($)).toEqual([
    '本次请求',
    '输入 200 · 输出 50 · 缓存读取 9.8k · 缓存写入 0 · 命中 98%',
    '会话 3 次',
    '输入 1.7k · 输出 350 · 缓存读取 28.8k · 缓存写入 500 · 命中 93%',
  ])
})

test('实时：子代理的请求不算本次请求，算进会话累计', async ($, on) => {
  speaks(on)
  store(on)
  engine(on).push(stepUsage(100, 10, 0, 0), stepUsage(1000, 100, 9000, 0))
  await detailed($)
  await step($, 't1', 0, 'agent-1')
  expect(await rowTexts($)).toEqual([])

  await step($, 't1', 0)
  expect(await rowTexts($)).toEqual([
    '本次请求',
    '输入 1k · 输出 100 · 缓存读取 9k · 缓存写入 0 · 命中 90%',
    '会话 2 次 含子代理 1',
    '输入 1.1k · 输出 110 · 缓存读取 9k · 缓存写入 0 · 命中 89%',
  ])
})

test('实时：读不到记录文件时，数字跟着对话保存；读得到时不保存', async ($, on) => {
  const kept: unknown[] = []
  on('state.set', (_, e, next) => {
    const w = e as unknown as { key: string; lasts?: string }
    if (w.key === 'meter') {
      kept.push(w.lasts ?? null)
    }
    return next(e)
  })
  engine(on).push(stepUsage(1, 1, 1, 1), stepUsage(2, 2, 2, 2))
  const clock = mock.clock(on)
  files(on, { [MAIN]: TURN_1 })
  store(on, { settings: { historyScope: 'session' } })
  stubStart(on)

  // 还没开会话、没读记录文件
  await step($, 't1', 0)
  expect(kept).toEqual(['transcript'])

  await begin($)
  await clock.advance(0)
  await step($, 't1', 1)
  expect(kept).toEqual(['transcript', null])
})

test('三行 token：太窄时换短写法；大数字和零', async ($, on) => {
  speaks(on)
  store(on)
  engine(on).push(stepUsage(1234, 567, 89012, 3456), stepUsage(999, 999_600, 1_234_567, 0), stepUsage(0, 3, 0, 0))
  await detailed($)
  await step($, 't1', 0)
  expect(await rowTexts($, 50)).toEqual(['本次请求', '入 1.2k 出 567 读 89k 写 3.5k 命中 95%'])

  await step($, 't2', 0)
  expect((await rowTexts($))[1]).toBe('输入 999 · 输出 1M · 缓存读取 1.2M · 缓存写入 0 · 命中 100%')
  await step($, 't3', 0)
  expect((await rowTexts($))[1]).toBe('输入 0 · 输出 3 · 缓存读取 0 · 缓存写入 0 · 命中 —')
})

// ---- 隐藏 ----

test('详细模式里的隐藏按钮收起横栏，记进所有会话共用的设置；/nest-egg 再打开，/nest-egg 横栏 也能开关', async ($, on) => {
  const saved = store(on, DETAILED)
  const toasts = toastsOf(on)
  await ready($, on, { [MAIN]: TURN_1 })

  const ui = await mountBand($)
  await ui.press({ key: 'hide' })
  await ui.unmount()
  expect((await bandOf($)).count).toBe(0)
  expect(toasts).toEqual(['用量横栏已隐藏（所有会话），输入 /nest-egg 重新显示'])
  expect((saved.get('settings') as { isBandHidden: boolean }).isBandHidden).toBe(true)

  expect((await runCommand($)).text).toBe('用量横栏已显示（所有会话）')
  expect(await lineText($)).toContain('上下文')
  expect((await runCommand($, '横栏')).text).toBe('用量横栏已隐藏（所有会话）')
  expect((await bandOf($)).count).toBe(0)
  expect((await runCommand($, 'band')).text).toBe('用量横栏已显示（所有会话）')
  expect(await lineText($)).toContain('上下文')
  expect((await runCommand($, '帮助')).text).toContain('/nest-egg 详细')
})

test('别的会话隐藏了横栏：这个会话一开始就不显示', async ($, on) => {
  store(on, { settings: { isBandHidden: true } })
  await ready($, on, { [MAIN]: TURN_1 })

  expect((await bandOf($)).count).toBe(0)
})
