// 每一轮占了 5 小时限额、本周限额的百分之几：1% 值多少怎么算、什么时候算、读哪些文件，回复下面怎么写
import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { shareOf } from '../hooks/share'
import type { Rate, Rates, WeekStep } from '../types'
import {
  ask,
  begin,
  call,
  comeBack,
  complete,
  dollars,
  files,
  lines,
  NOW,
  prompt,
  reply,
  runCommand,
  secOf,
  SLOW,
  store,
  stubStart,
  text,
  tool,
  viewers,
} from './helpers'
import type { Engine } from './helpers'

const MINUTE = 60_000
const HOUR = 60 * MINUTE

// 现在这个 5 小时窗口：3 小时前开始，2 小时后重置
const RESETS = NOW + 2 * HOUR
const START = RESETS - 5 * HOUR
/** 这一周什么时候重置：离现在还有三天多 */
const WEEK_RESETS = NOW + 90 * HOUR
/** 现在往前几分钟 */
const ago = (minutes: number) => NOW - minutes * MINUTE

const MINE = '/p/a/s.jsonl'
const OTHER = '/p/b/t.jsonl'
const SIDE = '/p/b/t/subagents'

/** 一轮：你发消息，一分钟以后回复，花了多少美元 */
const turn = (id: string, ms: number, cost: number, model?: string) =>
  lines(prompt(`p-${id}`, '问', secOf(ms - MINUTE)), ask(id, ms, cost, model))

type Extra = {
  /** 全局存储里原来有什么 */
  saved?: Record<string, unknown>
  /** 这个会话的记录文件；空的是不存记录 */
  main?: string
}

// 开一个会话。记录文件不说就是刚改动过的
const boot = async ($: Engine, on: On, initial: Record<string, string>, { saved, main = MINE }: Extra = {}) => {
  const clock = mock.clock(on, { now: NOW })
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  viewers(on)
  const fs = files(on, initial, main)
  Object.keys(initial).forEach(path => fs.touch(path, NOW))
  const kept = store(on, { ...saved, settings: { historyScope: 'all', ...(saved?.settings as object) } })
  stubStart(on)
  await begin($)
  await clock.advance(0)

  const push = (...limits: [kind: string, percentUsed: number, resetsAt: number][]) =>
    $.session.measure({
      context: { window: 200_000 },
      rateLimits: limits.map(([kind, percentUsed, ms]) => ({ kind, percentUsed, resetsAt: new Date(ms).toISOString() })),
      changed: ['rateLimits'],
    })
  const report = async (...limits: Parameters<typeof push>) => {
    await push(...limits)
    await clock.advance(300)
  }
  const savedAs = (key: string) =>
    (kept.get(key) as Rate[] | undefined)?.map(r => `${r.percent}% $${r.cost.toFixed(4)}`)
  let n = 0
  return {
    clock,
    fs,
    kept,
    /** 引擎报来新读数：哪种限额、用了百分之几、什么时候重置 */
    push,
    /** 存下的每个窗口：读数、花了多少美元 */
    rates: () => savedAs('rates'),
    /** 回复了一轮，引擎报来 5 小时限额用了 percent；本周的一直没变 */
    finish: async (percent: number, resetsAt = RESETS) => {
      await complete($, `t${n++}`)
      await report(['seven_day', 90, WEEK_RESETS], ['five_hour', percent, resetsAt])
    },
    /** 存下的本周的每一段：涨了几格、花了多少美元 */
    sections: () => savedAs('weekRates'),
    /** 回复还在进行，引擎报来本周限额用了 percent */
    week: (percent: number, resetsAt = WEEK_RESETS) => report(['seven_day', percent, resetsAt]),
    /** 过一分钟，别的会话花了 cost 美元 */
    spend: async (cost: number, model?: string) => {
      await clock.advance(MINUTE)
      fs.append(OTHER, lines(ask(`x${n++}`, clock.now(), cost, model)))
      fs.touch(OTHER, clock.now())
    },
    /** 读过哪些别的会话的文件，各从第几个字节起；看完清掉 */
    reads: () => fs.reads.splice(0).filter(x => !x.startsWith(main)),
  }
}

/** 回复下面那一行里写占限额多少的那一段；没有是 null */
const shareIn = async ($: Engine, id: string): Promise<string | null> => {
  const ui = await $.ui.mount({
    plugin: 'nest-egg',
    component: 'AssistantMessage',
    surface: 'desktop',
    requestId: `m-${id}-t0`,
    props: { text: '好', isFirstOfReply: true },
  })
  const line = (await ui.find({ key: 'line' }))?.text ?? ''
  await ui.unmount()
  return line.split(' · ').filter(x => x.includes('限额')).join(' · ') || null
}

const about = (percent: number) => `占 5 小时限额约 ${percent}%`
const aboutWeek = (percent: number) => `占本周限额约 ${percent}%`

/** 存着的一个窗口：1% 就是 1 美元 */
const ONE: Rate = { resetsAt: RESETS, percent: 100, cost: 100 }
/** 存着的本周的一段：1% 就是 10 美元 */
const WEEK_TEN: Rate = { resetsAt: WEEK_RESETS, percent: 1, cost: 10 }

// ---- 1% 值多少 ----

test('一轮占多少：这个窗口里这台电脑上所有请求花的钱，除以读数，是 1% 值多少', async ($, on) => {
  const { finish, rates, kept } = await boot($, on, {
    [MINE]: turn('old', START - HOUR, 1) + turn('r1', ago(120), 2) + turn('r2', ago(60), 1),
    // 窗口开始以前的不算
    [OTHER]: lines(ask('o0', START - 1000, 100), ask('o1', START, 4)),
    [`${SIDE}/agent-a1.jsonl`]: lines(ask('oa', ago(30), 2)),
    [`${SIDE}/model-calls/calls.jsonl.record`]: call('oc', 'compact', dollars(1), { sec: secOf(ago(20)) }),
  })
  expect(await shareIn($, 'r2')).toBeNull()

  // 一共 2 + 1 + 4 + 2 + 1 = 10 美元，读数 20%：1% 是 0.5 美元
  await finish(20)
  expect(rates()).toEqual(['20% $10.0000'])
  expect(kept.get('rates')).toMatchObject([{ resetsAt: RESETS }])
  expect(await shareIn($, 'r2')).toBe(about(2))
  expect(await shareIn($, 'r1')).toBe(about(4))
  // 更早的窗口不知道那时 1% 值多少，不写
  expect(await shareIn($, 'old')).toBeNull()
})

test('一次都没算过时，读数到 5% 就先算；算过以后，读数多了 20% 才再算，别的时候不读文件', async ($, on) => {
  const { finish, reads, rates, fs, clock } = await boot($, on, {
    [MINE]: turn('r1', ago(60), 1),
    [OTHER]: lines(ask('o1', ago(30), 9)),
  })
  await finish(4)
  expect(reads()).toEqual([])
  expect(await shareIn($, 'r1')).toBeNull()

  await finish(5)
  expect(reads()).toEqual([`${OTHER} 0`])
  expect(await shareIn($, 'r1')).toBe(about(0.5))

  await finish(24)
  expect(reads()).toEqual([])
  await finish(25)
  expect(reads()).toEqual([`${OTHER} 0`])
  expect(await shareIn($, 'r1')).toBe(about(2.5))

  // 换了窗口也一样，到 20% 才算，在那以前用上一个窗口的；上一个窗口的那份还留着
  const later = RESETS + HOUR
  await clock.advance(later - clock.now())
  fs.append(MINE, turn('r2', later, 2))
  fs.append(OTHER, lines(ask('o2', later, 8)))
  fs.touch(MINE, later)
  fs.touch(OTHER, later)
  await finish(19, RESETS + 5 * HOUR)
  expect(reads()).toEqual([])
  expect(await shareIn($, 'r2')).toBe(about(5))
  await finish(20, RESETS + 5 * HOUR)
  expect(reads()).toEqual([`${OTHER} 0`])
  expect(await shareIn($, 'r2')).toBe(about(4))
  expect(await shareIn($, 'r1')).toBe(about(2.5))
  // 一个窗口只留最近算的那份
  expect(rates()).toEqual(['25% $10.0000', '20% $10.0000'])
})

test('打开会话时，存着的读数够用就马上算，不用等下一轮；读数以后花的不算在内', async ($, on) => {
  const { rates } = await boot(
    $,
    on,
    { [MINE]: turn('r1', ago(60), 1), [OTHER]: lines(ask('o1', ago(40), 9), ask('o2', ago(29), 50)) },
    { saved: { limits: { at: ago(30), list: [{ kind: 'five_hour', percent: 40, resetsAt: RESETS }] } } },
  )
  expect(rates()).toEqual(['40% $10.0000'])
  expect(await shareIn($, 'r1')).toBe(about(4))
})

test('按那时的窗口换算，没算过的用更早的；读数小的不准，有别的就不用它；不拿后来的算以前的', () => {
  const share = (list: Rate[], hour: number) => shareOf({ five_hour: list, seven_day: [] }, 'five_hour', 1, hour * HOUR)
  const list: Rate[] = [
    { resetsAt: 10 * HOUR, percent: 50, cost: 50 },
    { resetsAt: 20 * HOUR, percent: 8, cost: 1 },
    { resetsAt: 30 * HOUR, percent: 40, cost: 10 },
  ]
  expect([4.9, 5, 9, 12, 16, 24.9, 25, 50].map(hour => share(list, hour))).toEqual([null, 1, 1, 1, 1, 1, 4, 4])
  // 只有读数小的，也先用着
  expect(share(list.slice(1, 2), 16)).toBe(8)
  expect(share([], 0)).toBeNull()
})

test('有会话的记录读不了，花的钱就不全：这次不算，读数再多一些再试', async ($, on) => {
  const { finish, rates, reads, fs } = await boot($, on, {
    [MINE]: turn('r1', ago(60), 1),
    [OTHER]: lines(ask('o1', ago(30), 9)),
  })
  fs.broken.add(OTHER)
  await finish(20)
  expect(rates()).toBeUndefined()
  expect(await shareIn($, 'r1')).toBeNull()

  // 没算成也不是每一轮都重读
  fs.broken.clear()
  await finish(24)
  expect(reads()).toEqual([])
  await finish(25)
  expect(await shareIn($, 'r1')).toBe(about(2.5))
})

test('用了没有价格的模型：那一轮不写，那个窗口也不拿来算', async ($, on) => {
  const { finish, rates } = await boot(
    $,
    on,
    { [MINE]: turn('r1', ago(60), 1) + turn('r2', ago(30), 1, 'some-new-model') },
    { saved: { rates: [{ ...ONE, resetsAt: START }] } },
  )
  await finish(50)
  expect(rates()).toEqual(['100% $100.0000'])
  expect(await shareIn($, 'r1')).toBe(about(1))
  expect(await shareIn($, 'r2')).toBeNull()
})

test('不存记录的会话：别的会话在哪里都不知道，不算，也不出错', async ($, on) => {
  const { finish, rates, reads } = await boot($, on, { [OTHER]: lines(ask('o1', ago(30), 9)) }, { main: '' })
  await finish(50)
  expect(rates()).toBeUndefined()
  expect(reads()).toEqual([])
})

// ---- 本周的 ----

test('本周的：从读数跳一格算到再跳一格，花的钱就是 1% 值多少；一下涨了好几格是中间没看着，不算', async ($, on) => {
  const { week, spend, sections, reads, kept, clock } = await boot($, on, {
    [MINE]: turn('r0', ago(6 * 24 * 60), 2) + turn('r1', ago(60), 2),
    [OTHER]: lines(ask('o1', ago(30), 50)),
  })
  // 头一次看到，不知道是几点跳到 40 的：等它跳一格
  await week(40)
  await spend(3)
  await week(41)
  expect(kept.get('weekStep')).toEqual({ resetsAt: WEEK_RESETS, percent: 41, at: clock.now() - 300 })
  expect(sections()).toBeUndefined()

  // 没跳的时候不读文件
  await spend(4)
  await week(41)
  expect(reads()).toEqual([])
  expect(await shareIn($, 'r1')).toBeNull()

  await spend(1)
  await week(42)
  expect(sections()).toEqual(['1% $5.0000'])
  expect(await shareIn($, 'r1')).toBe(aboutWeek(0.4))
  // 这一周里更早的也写，上一周的不知道
  expect(await shareIn($, 'r0')).toBeNull()

  // 45 多少，是几点到 45 的，都不知道：等它再跳一格
  await spend(12)
  await week(45)
  await spend(3)
  await week(46)
  expect(sections()).toEqual(['1% $5.0000'])
  await spend(4)
  await week(47)
  expect(sections()).toEqual(['1% $5.0000', '1% $4.0000'])
})

test('本周的看最近五段里居中的：在别处用掉一大截的那一段不作数；真的变了，过三格就跟上', () => {
  const share = (...costs: number[]) =>
    shareOf(
      { five_hour: [ONE], seven_day: costs.map(cost => ({ resetsAt: WEEK_RESETS, percent: 2, cost })) },
      'seven_day',
      20,
      NOW,
    )
  // 2% 值 10 美元，20 美元就是 4%
  expect(share(10)).toBe(4)
  expect(share(10, 0.1)).toBe(4)
  expect(share(0.1, 10)).toBe(4)
  expect(share(10, 0.1, 10, 0.1, 10)).toBe(4)
  expect(share(10, 10, 10, 10, 10, 20, 20)).toBe(4)
  expect(share(10, 10, 10, 10, 10, 20, 20, 20)).toBe(2)
  expect(share()).toBeNull()
  // 比的是 1% 值多少，不是一段花了多少：这三段是 5、6、1
  const uneven = [[4, 20], [1, 6], [1, 1]].map(([percent, cost]) => ({ resetsAt: WEEK_RESETS, percent, cost }) as Rate)
  expect(shareOf({ five_hour: [], seven_day: uneven }, 'seven_day', 20, NOW)).toBe(4)
})

test('一次读数里两种限额都到了该算的时候：都算；这次请求的记录晚一点才写进文件，也算得到', async ($, on) => {
  const { push, rates, sections, clock, fs } = await boot(
    $,
    on,
    { [MINE]: turn('r1', ago(60), 2) },
    { saved: { weekStep: { resetsAt: WEEK_RESETS, percent: 40, at: ago(30) } } },
  )
  await push(['five_hour', 10, RESETS], ['seven_day', 41, WEEK_RESETS])
  await clock.advance(200)
  fs.append(OTHER, lines(ask('o1', NOW, 3)))
  fs.touch(OTHER, NOW)
  await clock.advance(100)
  expect(rates()).toEqual(['10% $5.0000'])
  expect(sections()).toEqual(['1% $3.0000'])
})

test('一周留最近五段，更早的那几周也留着；一周以前的回复用那时候的', async ($, on) => {
  const before = { resetsAt: WEEK_RESETS - 7 * 24 * HOUR, percent: 1, cost: 1 }
  const { week, spend, sections } = await boot(
    $,
    on,
    { [MINE]: turn('r0', before.resetsAt - HOUR, 2) + turn('r1', ago(60), 2) },
    { saved: { weekRates: [before], weekStep: { resetsAt: WEEK_RESETS, percent: 10, at: NOW } } },
  )
  expect(await shareIn($, 'r1')).toBe(aboutWeek(2))
  for (const percent of [11, 12, 13, 14, 15, 16]) {
    await spend(percent)
    await week(percent)
  }
  expect(sections()).toEqual(['1% $1.0000', ...[12, 13, 14, 15, 16].map(cost => `1% $${cost}.0000`)])
  expect(await shareIn($, 'r0')).toBe(aboutWeek(2))
  expect(await shareIn($, 'r1')).toBe(aboutWeek(0.1))
})

test('换了一周、提前清了零，都从头来；小一格是晚到的旧读数，不理它；旧读数小得多，也不会算错', async ($, on) => {
  const { week, spend, sections, clock, kept } = await boot($, on, { [MINE]: turn('r1', ago(60), 2) })
  const step = () => (kept.get('weekStep') as WeekStep).percent
  await week(40)
  await week(41)
  await spend(2)
  // 差了五分钟以上的，横栏就照新的来
  await clock.advance(6 * MINUTE)
  await week(40)
  expect(step()).toBe(41)
  await spend(3)
  await week(42)
  expect(sections()).toEqual(['1% $5.0000'])

  // 闲了很久的会话把自己的旧读数又报了一遍，后来又回到 42
  await clock.advance(6 * MINUTE)
  await week(37)
  await spend(100)
  await week(42)
  await spend(1)
  await week(43)
  expect(sections()).toEqual(['1% $5.0000'])

  // 清零：清以前花的不能算进来
  await spend(100)
  await clock.advance(6 * MINUTE)
  await week(1)
  await spend(100)
  await week(2)
  await spend(6)
  await week(3)
  expect(sections()).toEqual(['1% $5.0000', '1% $6.0000'])

  await spend(100)
  const later = WEEK_RESETS + 7 * 24 * HOUR
  await week(4, later)
  await spend(100)
  await week(5, later)
  await spend(7)
  await week(6, later)
  expect(sections()).toEqual(['1% $5.0000', '1% $6.0000', '1% $7.0000'])
})

test('这一格没读全、有没价格的模型，就不算，从下一格接着来', async ($, on) => {
  const { week, spend, sections, fs, reads } = await boot($, on, { [MINE]: turn('r1', ago(60), 2) })
  await week(40)
  await week(41)
  await spend(100)
  fs.broken.add(OTHER)
  await week(42)
  expect(sections()).toBeUndefined()
  // 没算成的也不反复读
  fs.broken.clear()
  await week(42)
  expect(reads()).toEqual([])

  await spend(100, 'some-new-model')
  await week(43)
  expect(sections()).toBeUndefined()
  await spend(6)
  await week(44)
  expect(sections()).toEqual(['1% $6.0000'])
})

test('几个会话都看到了这一格：头一个记下以后，别的不再读；存坏了的当没见过', async ($, on) => {
  const { week, spend, sections, kept, reads, fs, clock } = await boot($, on, { [MINE]: turn('r1', ago(60), 2) })
  await week(40)
  await week(41)
  await spend(5)
  // 读文件要一会儿，先记下
  const release = fs.hold()
  await week(42)
  expect(kept.get('weekStep')).toMatchObject({ percent: 42 })
  expect(sections()).toBeUndefined()
  release()
  await clock.advance(0)
  expect(sections()).toEqual(['1% $5.0000'])

  await spend(6)
  reads()
  kept.set('weekStep', { resetsAt: WEEK_RESETS, percent: 43, at: NOW })
  await week(43)
  expect(reads()).toEqual([])
  expect(sections()).toEqual(['1% $5.0000'])

  // 正好差一格，当真的话就会以为是刚跳的
  const good = { resetsAt: WEEK_RESETS, percent: 43, at: NOW }
  for (const bad of ['坏了', null, { ...good, percent: '43' }, { ...good, at: '坏了' }, { percent: 43, at: NOW }]) {
    kept.set('weekStep', bad)
    await week(44)
    expect(kept.get('weekStep')).toEqual({ resetsAt: WEEK_RESETS, percent: 44, at: null })
  }
})

test('别的会话读到了新的限额，自己没算（比如还是旧版本）：开着的会话半分钟内替它算，按那次读数的时间', async ($, on) => {
  const { week, spend, sections, kept, clock } = await boot($, on, { [MINE]: turn('r1', ago(60), 2) })
  await week(40)
  await week(41)
  await spend(5)
  const at = clock.now()
  await spend(100)
  kept.set('limits', { at, list: [{ kind: 'seven_day', percent: 42, resetsAt: WEEK_RESETS }] })
  await clock.advance(30_000)
  expect(sections()).toEqual(['1% $5.0000'])
  expect(kept.get('weekStep')).toEqual({ resetsAt: WEEK_RESETS, percent: 42, at })
})

// ---- 几个会话共用 ----

test('别的会话算出了新的：切回来马上换上，开着的最多等半分钟；存坏了的不要', async ($, on) => {
  const { kept, clock } = await boot($, on, { [MINE]: turn('r1', ago(60), 1) })
  expect(await shareIn($, 'r1')).toBeNull()

  kept.set('rates', [null, ONE, { ...ONE, percent: '50' }, { ...ONE, cost: 0 }, { ...ONE, percent: 0 }])
  await comeBack($)
  expect(await shareIn($, 'r1')).toBe(about(1))

  kept.set('rates', [{ ...ONE, cost: 50 }])
  await clock.advance(30_000)
  expect(await shareIn($, 'r1')).toBe(about(2))

  kept.set('rates', '坏了')
  kept.set('weekRates', [WEEK_TEN, { ...WEEK_TEN, percent: 0 }])
  await comeBack($)
  expect(await shareIn($, 'r1')).toBe(aboutWeek(0.1))
})

test('读文件的时候别的会话也存了：两份都留着，按先后排', async ($, on) => {
  const { finish, kept, fs, clock } = await boot(
    $,
    on,
    { [MINE]: turn('r1', ago(60), 1), [OTHER]: lines(ask('o1', ago(30), 9)) },
    { saved: { rates: [{ ...ONE, resetsAt: START }] } },
  )
  const release = fs.hold()
  await finish(20)
  const later = { ...ONE, resetsAt: RESETS + 5 * HOUR }
  kept.set('rates', [{ ...ONE, resetsAt: START }, later])
  release()
  await clock.advance(0)
  expect((kept.get('rates') as Rate[]).map(r => r.resetsAt)).toEqual([START, RESETS, later.resetsAt])
  expect(await shareIn($, 'r1')).toBe(about(2))
})

// ---- 一轮花了多少 ----

test('一轮花的：主对话、它开的子代理、这段时间里的幕后请求；轮与轮之间的不算', async ($, on) => {
  const side = '/p/a/s/subagents'
  await boot(
    $,
    on,
    {
      [MINE]:
        lines(
          prompt('p1', '查', secOf(ago(60))),
          reply('a1', 'r1', tool, dollars(1), { sec: secOf(ago(59)) }),
          reply('a2', 'r2', text('好'), dollars(1), { sec: secOf(ago(50)) }),
        ) + turn('r3', ago(20), 1),
      // 第一轮开的，回完那一轮以后才跑完
      [`${side}/agent-a1.jsonl`]: lines(ask('sa1', ago(58), 2), ask('sa2', ago(45), 3)),
      [`${side}/model-calls/calls.jsonl.record`]:
        call('c1', 'WebSearch', dollars(4), { sec: secOf(ago(55)) }) +
        call('c2', 'compact', dollars(10), { sec: secOf(ago(40)) }) +
        call('c3', 'complete', dollars(20), { sec: secOf(ago(30)), plugin: 'nest-egg' }),
    },
    { saved: { rates: [ONE] } },
  )
  expect(await shareIn($, 'r2')).toBe(about(11))
  expect(await shareIn($, 'r3')).toBe(about(1))
})

// ---- 回复下面怎么写 ----

test('不到 10% 写一位小数，再多写整数；不到 0.1% 就说不到', async ($, on) => {
  const costs = [0.04, 0.05, 0.96, 2, 2.14, 9.94, 9.96, 57.8]
  await boot(
    $,
    on,
    { [MINE]: costs.map((cost, i) => turn(`r${i}`, ago(60 - i), cost)).join('') },
    { saved: { rates: [ONE] } },
  )
  const seen = []
  for (const i of costs.keys()) {
    seen.push(await shareIn($, `r${i}`))
  }
  expect(seen).toEqual(['占 5 小时限额不到 0.1%', ...[0.1, 1, 2, 2.1, 9.9, 10, 58].map(about)])
})

test('两种限额都有就写在一起', async ($, on) => {
  const costs = [2.14, 0.4, 0.04]
  await boot(
    $,
    on,
    { [MINE]: costs.map((cost, i) => turn(`r${i}`, ago(60 - i), cost)).join('') },
    { saved: { rates: [ONE], weekRates: [WEEK_TEN] } },
  )
  expect(await shareIn($, 'r0')).toBe('占 5 小时限额约 2.1%、本周约 0.2%')
  expect(await shareIn($, 'r1')).toBe('占 5 小时限额约 0.4%、本周不到 0.1%')
  expect(await shareIn($, 'r2')).toBe('占 5 小时限额不到 0.1%、本周不到 0.1%')
})

test('完整和精简写法都有，两种限额在设置里各关各的', async ($, on) => {
  const { kept } = await boot(
    $,
    on,
    { [MINE]: turn('r1', ago(60), 2) },
    { saved: { rates: [ONE], weekRates: [WEEK_TEN] } },
  )
  const seen = async (hidden: string[], isFootShort: boolean) => {
    kept.set('settings', { historyScope: 'all', isFootShort, hides: { foot: hidden } })
    await runCommand($, '提醒 开')
    return shareIn($, 'r1')
  }
  for (const isShort of [false, true]) {
    expect(await seen([], isShort)).toBe('占 5 小时限额约 2%、本周约 0.2%')
    expect(await seen(['share'], isShort)).toBe('占本周限额约 0.2%')
    expect(await seen(['week_share'], isShort)).toBe('占 5 小时限额约 2%')
    expect(await seen(['share', 'week_share'], isShort)).toBeNull()
  }
})

// ---- 记录文件很大：只读末尾一段 ----

const MB = 1024 * 1024
/** 别的行，多半是工具结果；汉字占三个字节，从中间读起时正好切开一个字 */
const filler = (mb: number) => `${JSON.stringify({ type: 'user', uuid: 'x', text: '字'.repeat((mb * MB) / 3) })}\n`
/** 几点起，每隔 0.5 MB 有一次请求 */
const long = (id: string, ms: number, mb: number, cost: number) =>
  Array.from({ length: mb * 2 }, (_, i) => filler(0.5) + lines(ask(`${id}${i}`, ms + i, cost))).join('')

test('记录文件很大：从末尾往回找到窗口开始的地方，前面的不读，一次请求都不漏', SLOW, async ($, on) => {
  const others = {
    // 要的是末尾 1 MB、3 MB，前面还有好几兆旧的
    '/p/b/near.jsonl': long('a', START - HOUR, 6, 100) + long('b', ago(60), 1, 1),
    '/p/b/far.jsonl': long('c', START - HOUR, 6, 100) + long('d', ago(60), 3, 0.5),
    // 往回找时正好落在一行 5 MB 的中间，看不到请求：再往回
    '/p/b/hole.jsonl': long('e', START - HOUR, 9, 100) + lines(ask('f1', ago(50), 2)) + filler(5) + lines(ask('f2', ago(40), 2)),
    // 都是新的：从头读
    '/p/b/new.jsonl': long('g', ago(60), 5, 0.1),
  }
  const { finish, rates, reads } = await boot($, on, { [MINE]: turn('r1', ago(60), 1), ...others })
  await finish(50)
  // 1 + 2×1 + 6×0.5 + 2×2 + 10×0.1
  expect(rates()).toEqual(['50% $11.0000'])

  const first = new Map<string, number>()
  for (const x of reads()) {
    const [path, offset] = x.split(' ') as [string, string]
    first.set(path, Math.min(first.get(path) ?? Infinity, Number(offset) / MB))
  }
  expect([...first].map(([path, mb]) => `${path} ${Math.round(mb)}`)).toEqual([
    '/p/b/near.jsonl 5',
    '/p/b/far.jsonl 5',
    '/p/b/hole.jsonl 6',
    '/p/b/new.jsonl 0',
  ])
})

test('占比和落款全部关闭时，用量达到 5% 也不读取其他项目', async ($, on) => {
  const s = await boot($, on, {
    [MINE]: turn('r1', ago(60), 1),
    [OTHER]: lines(ask('o1', ago(30), 9)),
  }, { saved: { settings: { isFootOff: true, hides: { foot: ['share', 'week_share'] } } } })
  await s.finish(5)
  expect(s.reads()).toEqual([])
  expect(s.rates()).toBeUndefined()
})

test('只授权本会话时占比不读取其他项目，即使存在旧估算也不显示', async ($, on) => {
  const s = await boot($, on, {
    [MINE]: turn('r1', ago(60), 1),
    [OTHER]: lines(ask('o1', ago(30), 9)),
  }, { saved: { settings: { historyScope: 'session' }, rates: [ONE] } })
  await s.finish(40)
  expect(s.reads()).toEqual([])
  expect(await shareIn($, 'r1')).toBeNull()
})
