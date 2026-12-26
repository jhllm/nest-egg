// 详情面板里的"所有会话"：读这台电脑上的会话记录，按天加起来，画最近 7 天、30 天的用量图
import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { PRICE_DATE } from '../hooks/price'
import { zh } from '../hooks/zh'
import {
  ask,
  begin,
  call,
  CHINESE,
  comeBack,
  complete,
  dollars,
  engine,
  files,
  layout,
  lines,
  linesOf,
  mountDetail,
  paneOf,
  panes,
  press,
  prompt,
  reply,
  runCommand,
  secOf,
  store,
  stubStart,
  text,
  viewers,
  zeroed,
} from './helpers'
import type { Drawn, Engine, Panel } from './helpers'

// 现在是 2026 年 1 月 31 日下午 3 点，本机时间：7 天从 1 月 25 日算起，30 天从 1 月 2 日算起
const NOW = new Date(2026, 0, 31, 15).getTime()
/** 往前数 back 天的几点几分 */
const day = (back: number, hour = 12, minute = 0) => new Date(2026, 0, 31 - back, hour, minute).getTime()

const MINE = '/p/a/s.jsonl'
const OTHER = '/p/b/t.jsonl'
const SIDE = '/p/b/t/subagents'

type Extra = {
  /** 全局存储里原来有什么 */
  saved?: Record<string, unknown>
  now?: number
  /** 这个会话的记录文件 */
  main?: string
  /** 会话开始时面板已经开着 */
  isOpen?: boolean
}

// 开一个会话。除了它自己的，别的记录文件不说就是刚改动过的
const boot = async (
  $: Engine,
  on: On,
  initial: Record<string, string>,
  { saved, now = NOW, main = MINE, isOpen = false }: Extra = {},
) => {
  const clock = mock.clock(on, { now })
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  engine(on)
  viewers(on)
  const fs = files(on, { [main]: lines(prompt('p0', '你好')), ...initial }, main)
  Object.keys(initial).forEach(path => fs.touch(path, now))
  const kept = store(on, { ...saved, settings: { historyScope: 'all', ...(saved?.settings as object) } })
  const pane = panes(on, { isPlaced: true }, isOpen ? [paneOf('dock').requestId] : [])
  stubStart(on)
  await begin($)
  await clock.advance(0)

  let turn = 0
  return {
    clock,
    fs,
    kept,
    pane,
    /** 回复了一轮 */
    finish: async () => {
      await complete($, `t${turn++}`)
      await clock.advance(300)
    },
    /** 别的会话又写了一些 */
    write: (path: string, ...rows: string[]) => {
      fs.append(path, lines(...rows))
      fs.touch(path, now)
    },
    /** 读过哪些别的会话的文件，各从第几个字节起；看完清掉 */
    reads: () => fs.reads.splice(0).filter(x => !x.startsWith(main)),
  }
}

const openPanel = async ($: Engine) => {
  await runCommand($, '详情')
  return mountDetail($)
}

const partOf = (n: Drawn, key: string): Exclude<Drawn, string> | null => {
  if (typeof n === 'string') {
    return null
  }
  if (n.props?.key === key) {
    return n
  }
  for (const c of n.children ?? []) {
    const found = partOf(c, key)
    if (found !== null) {
      return found
    }
  }
  return null
}
const inside = (n: Drawn | undefined): readonly Drawn[] => (n === undefined || typeof n === 'string' ? [] : (n.children ?? []))
const propsOf = (n: Drawn | undefined) => (n === undefined || typeof n === 'string' ? {} : (n.props ?? {}))

/** 图上画的：最高的那根标了多少、标在哪边，每天指着时写什么、柱子多高，横轴的字；没有图是 null */
const chartOf = async (ui: Panel) => {
  const chart = partOf((await ui.drawn()) as Drawn, 'chart')
  if (chart === null) {
    return null
  }
  const [head, plot, , ticks] = inside(chart)
  const [before, label, after, ...strips] = inside(head)
  return {
    top: layout(label!)[0],
    at: [propsOf(before).flexGrow, propsOf(label).justifyContent, propsOf(after).flexGrow],
    days: strips.map((s, i) => `${layout(s)[0]} | ${propsOf(inside(inside(plot)[i])[0]).height ?? '空'}`),
    ticks: inside(ticks).flatMap(layout),
  }
}

// 除了图，"所有会话"那一块写着的
const wordsOf = async (ui: Panel) => {
  const part = partOf((await ui.drawn()) as Drawn, 'history')
  return part === null ? null : inside(part).filter(c => propsOf(c).key !== 'chart').flatMap(layout)
}

const HEAD = '所有会话 | [7 天] | [30 天]'
const MORE = '▸ 每天多少'
const { note, reading } = zh.detail.history

// ---- 加得对不对 ----

const SESSIONS = {
  [OTHER]: lines(
    ask('r1', day(0, 1), 3),
    ask('r2', day(0, 14), 1),
    ask('r3', day(1, 23, 59), 2),
    ask('r4', day(6, 0), 0.5), // 7 天的头一分钟
    ask('r5', day(7, 23, 59), 10), // 7 天以外
    ask('r6', day(29, 0), 4), // 30 天的头一分钟
    ask('r7', day(30, 23, 59), 100), // 30 天以外
  ),
  // 子代理，工作流开的还在更深的文件夹里
  [`${SIDE}/agent-a1.jsonl`]: lines(ask('ra1', day(1), 1)),
  [`${SIDE}/workflows/w1/agent-a2.jsonl`]: lines(ask('ra2', day(1), 1)),
  // 同一个文件夹里别的记录，不是子代理的
  [`${SIDE}/workflows/w1/journal.jsonl`]: lines(ask('x1', day(1), 50)),
  // 幕后请求没写模型，按那个会话用的算
  [`${SIDE}/model-calls/calls.jsonl.record`]: call('c1', 'complete', dollars(1), { sec: secOf(day(1)) }),
}

test('每天多少：别的会话、它们的子代理、幕后请求都算，按本机时间的零点分天', async ($, on) => {
  await boot($, on, SESSIONS)
  const ui = await openPanel($)

  expect(await linesOf(ui)).toContain(HEAD)
  expect(await wordsOf(ui)).toEqual([
    HEAD,
    '约 $9.50',
    '7 次请求 · 共 475k token · 命中 —',
    note,
    'Opus 5.5  7 次 | $9.50',
    MORE,
  ])
  expect(await chartOf(ui)).toEqual({
    top: '$5.00',
    at: [5, 'center', 1],
    days: [
      '1月25日 | $0.50 · 1 次 | 10%',
      '1月26日 | $0 · 0 次 | 空',
      '1月27日 | $0 · 0 次 | 空',
      '1月28日 | $0 · 0 次 | 空',
      '1月29日 | $0 · 0 次 | 空',
      '1月30日 | $5.00 · 4 次 | 100%',
      '1月31日 | $4.00 · 2 次 | 80%',
    ],
    ticks: ['25', '26', '27', '28', '29', '30', '今天'],
  })
  await ui.unmount()
})

test('Windows 上的路径用反斜杠：别的会话、它们的子代理照样找得到', async ($, on) => {
  const root = 'C:\\fixtures\\.claude\\projects'
  const others = {
    [`${root}\\b\\t.jsonl`]: lines(ask('r1', day(1), 3)),
    [`${root}\\b\\t\\subagents\\agent-1.jsonl`]: lines(ask('r2', day(0, 9), 2)),
  }
  await boot($, on, others, { main: `${root}\\a\\s.jsonl` })
  const ui = await openPanel($)

  expect((await wordsOf(ui))?.slice(1, 3)).toEqual(['约 $5.00', '2 次请求 · 共 250k token · 命中 —'])
  await ui.unmount()
})

test('换成 30 天，再换回来；每天的表点开、收起，没有请求的日子不列', async ($, on) => {
  await boot($, on, SESSIONS)
  const ui = await openPanel($)
  const chosen = async () => {
    const all = await ui.findAll({ type: 'Button', text: /天$/ })
    return all.map(b => `${b.props.label} ${b.props.variant}`)
  }
  expect(await chosen()).toEqual(['7 天 primary', '30 天 secondary'])

  await press(ui, 'days-30', 'day-list')
  expect(await chosen()).toEqual(['7 天 secondary', '30 天 primary'])
  expect(await wordsOf(ui)).toEqual([
    HEAD,
    '约 $23.50',
    '9 次请求 · 共 1.2M token · 命中 —',
    note,
    'Opus 5.5  9 次 | $23.50',
    '▾ 每天多少',
    '1月31日  2 次 | $4.00',
    '1月30日  4 次 | $5.00',
    '1月25日  1 次 | $0.50',
    '1月24日  1 次 | $10.00',
    '1月2日  1 次 | $4.00',
  ])
  const chart = await chartOf(ui)
  expect(chart?.days).toHaveLength(30)
  expect(chart?.days[0]).toBe('1月2日 | $4.00 · 1 次 | 40%')
  expect(chart?.days[22]).toBe('1月24日 | $10.00 · 1 次 | 100%')
  expect(chart?.at).toEqual([22, 'center', 7])
  // 三十个日子写不下，只写头尾
  expect(chart?.ticks).toEqual(['1月2日', '今天'])

  await press(ui, 'day-list', 'days-7')
  expect((await wordsOf(ui))?.at(-1)).toBe(MORE)
  expect((await chartOf(ui))?.days).toHaveLength(7)
  await ui.unmount()
})

test('同一次请求只算一次：分几行存的、抄到别的会话里的、清了零的', async ($, on) => {
  const at = { sec: secOf(day(0)) }
  await boot($, on, {
    [OTHER]: lines(
      reply('a1', 'r1', text('想'), dollars(0.1), at),
      reply('a2', 'r1', text('好'), dollars(2), at),
      // 抄来的时候还没回完，回完的在后面那个文件里
      reply('a3', 'r2', text('半句'), dollars(0.1), at),
    ),
    '/p/b/u.jsonl': lines(
      reply('b1', 'r1', text('半句'), dollars(0.1), at),
      reply('b2', 'r2', text('好'), dollars(3), at),
      // 接着聊的新文件：抄来的清了零，新的照算
      reply('b3', 'r3', text('旧的'), zeroed(0, 5_000_000, 0, 0), at),
      reply('b4', 'r4', text('新的'), dollars(1), at),
      // 引擎自己编的
      reply('b5', 'r5', text('出错了'), dollars(9), { ...at, model: '<synthetic>' }),
    ),
  })
  const ui = await openPanel($)
  expect((await wordsOf(ui))?.slice(1, 3)).toEqual(['约 $6.00', '3 次请求 · 共 300k token · 命中 —'])
  await ui.unmount()
})

test('各个模型：花得多的在前；没有价格的照样列出来，不算进钱里', async ($, on) => {
  const at = day(0)
  await boot($, on, {
    [OTHER]: lines(
      ask('r1', at, 2, 'claude-haiku-5-5'), // 10 万输出，0.05 美元
      ask('r2', at, 1, 'claude-sonnet-5-6'), // 0.5 美元
      ask('r3', at, 1, 'claude-sonnet-5-6'),
      ask('r4', at, 1, 'some-new-model'),
    ),
    // 没写模型的幕后请求：按这个会话最后用的 some-new-model，也没有价格
    [`${SIDE}/model-calls/calls.jsonl.record`]: call('c1', 'complete', dollars(1), { sec: secOf(at) }),
  })
  const ui = await openPanel($)
  expect((await wordsOf(ui))?.slice(1)).toEqual([
    '约 $1.05',
    '5 次请求 · 共 300k token · 命中 —',
    note,
    '有 2 次请求用的模型没有价格，没算进去',
    'Sonnet 5.6  2 次 | $1.00',
    'Haiku 5.5  1 次 | $0.05',
    'some-new-model  2 次 | 没有价格',
    MORE,
  ])
  await ui.unmount()
})

test('用的模型都没有价格：不画图，几次请求照样写', async ($, on) => {
  await boot($, on, { [OTHER]: lines(ask('r1', day(0), 1, 'some-new-model')) })
  const ui = await openPanel($)
  await press(ui, 'day-list')
  expect(await chartOf(ui)).toBeNull()
  expect((await wordsOf(ui))?.slice(1)).toEqual([
    '没有价格',
    '1 次请求 · 共 50k token · 命中 —',
    note,
    '有 1 次请求用的模型没有价格，没算进去',
    'some-new-model  1 次 | 没有价格',
    '▾ 每天多少',
    '1月31日  1 次 | 没有价格',
  ])
  await ui.unmount()
})

// ---- 什么时候读，读哪些 ----

test('只打开 30 天里动过的文件', async ($, on) => {
  const { fs, reads } = await boot($, on, {
    ...SESSIONS,
    '/p/b/old.jsonl': lines(ask('o1', day(0), 7)),
    '/p/b/old/subagents/agent-o2.jsonl': lines(ask('o2', day(0), 7)),
    [`${SIDE}/agent-old.jsonl`]: lines(ask('o3', day(0), 7)),
    '/p/b/notes.txt': 'x',
    '/p/readme.md': 'x',
  })
  fs.touch('/p/b/old.jsonl', day(30, 23, 59))
  fs.touch(`${SIDE}/agent-old.jsonl`, day(30, 23, 59))
  expect(reads()).toEqual([])

  const ui = await openPanel($)
  expect(reads()).toEqual([
    `${OTHER} 0`,
    `${SIDE}/agent-a1.jsonl 0`,
    `${SIDE}/workflows/w1/agent-a2.jsonl 0`,
    `${SIDE}/model-calls/calls.jsonl.record 0`,
  ])
  expect((await wordsOf(ui))?.[1]).toBe('约 $9.50')
  await ui.unmount()
})

test('开着时，一轮结束、切回这个会话都读新增的部分；关了就不读', async ($, on) => {
  const first = lines(ask('r1', day(0), 1))
  const { pane, reads, finish, write } = await boot($, on, { [OTHER]: first })
  await finish()
  await comeBack($)
  expect(reads()).toEqual([])

  const ui = await openPanel($)
  const total = async () => (await wordsOf(ui))?.[1]
  expect(await total()).toBe('约 $1.00')
  expect(reads()).toEqual([`${OTHER} 0`])

  write(OTHER, ask('r2', day(0), 2))
  await finish()
  expect(await total()).toBe('约 $3.00')
  expect(reads()).toEqual([`${OTHER} ${first.length + 2}`])

  write('/p/c/new.jsonl', ask('r3', day(0), 4))
  await comeBack($)
  expect(await total()).toBe('约 $7.00')
  expect(reads()).toEqual(['/p/c/new.jsonl 0'])

  // 没有新的就不用读，也不用重画
  await finish()
  expect(reads()).toEqual([])

  pane.cross()
  write(OTHER, ask('r4', day(0), 8))
  await finish()
  await comeBack($)
  expect(reads()).toEqual([])

  // 再打开就补上
  await runCommand($, '详情')
  expect(await total()).toBe('约 $15.00')
  await ui.unmount()
})

test('重新加载插件时面板开着：自己读，不用再打开一次', async ($, on) => {
  const { kept } = await boot($, on, SESSIONS, { isOpen: true })
  expect(kept.get('history')).toMatchObject({ day: day(0, 0) })
  const ui = await mountDetail($)
  expect((await wordsOf(ui))?.[1]).toBe('约 $9.50')
  await ui.unmount()
})

test('头一次要读几秒：先写着正在读，读完换成数', async ($, on) => {
  const { fs, clock } = await boot($, on, SESSIONS)
  const release = fs.hold()
  const ui = await openPanel($)
  expect(await linesOf(ui)).toEqual([HEAD, reading, zh.detail.empty])

  release()
  await clock.advance(0)
  expect((await wordsOf(ui))?.[1]).toBe('约 $9.50')
  await ui.unmount()
})

// ---- 存下来的 ----

const TAG = `1 ${PRICE_DATE}`
const billOf = (requests: number, cost: number) => ({
  'Opus 5.5': {
    requests,
    tokens: { input: 0, output: cost * 50_000, cacheRead: 0, cacheWrite: 0 },
    costs: { input: 0, output: cost, cacheRead: 0, cacheWrite: 0, search: 0 },
    unpriced: 0,
  },
})

test('存下的先画出来，不用等；以前的日子不再读，只读那天起动过的文件', async ($, on) => {
  const history = { tag: TAG, day: day(0, 0), days: { '2026-01-28': billOf(6, 8), '2026-01-31': billOf(1, 1) } }
  const { fs, kept, clock, reads } = await boot(
    $,
    on,
    {
      [OTHER]: lines(ask('r0', day(3), 99), ask('r1', day(0, 1), 1), ask('r2', day(0, 14), 2)),
      '/p/b/yesterday.jsonl': lines(ask('r3', day(3), 99)),
    },
    { saved: { history } },
  )
  fs.touch('/p/b/yesterday.jsonl', day(1, 23, 59))

  const release = fs.hold()
  const ui = await openPanel($)
  expect((await wordsOf(ui))?.slice(1, 3)).toEqual(['约 $9.00', '7 次请求 · 共 450k token · 命中 —'])

  release()
  await clock.advance(0)
  // 1 月 28 日用存下的，今天用刚读到的
  expect((await wordsOf(ui))?.slice(1, 3)).toEqual(['约 $11.00', '8 次请求 · 共 550k token · 命中 —'])
  expect(reads()).toEqual([`${OTHER} 0`])
  expect(kept.get('history')).toEqual({ ...history, days: { '2026-01-28': billOf(6, 8), '2026-01-31': billOf(2, 3) } })
  await ui.unmount()
})

test('会话删掉了，花过的还在；过了 30 天的不再留着', async ($, on) => {
  const days = { '2026-01-01': billOf(1, 50), '2026-01-02': billOf(1, 2), '2026-01-31': billOf(3, 4) }
  const { kept } = await boot($, on, { [OTHER]: lines(ask('r1', day(0), 1)) }, {
    saved: { history: { tag: TAG, day: day(0, 0), days } },
  })
  const ui = await openPanel($)
  await press(ui, 'days-30')
  expect((await wordsOf(ui))?.[1]).toBe('约 $6.00')
  expect(kept.get('history')).toMatchObject({ days: { '2026-01-02': billOf(1, 2), '2026-01-31': billOf(3, 4) } })
  expect(Object.keys((kept.get('history') as { days: object }).days)).toEqual(['2026-01-02', '2026-01-31'])
  await ui.unmount()
})

test('价格换过了，存下的作废：重新读全', async ($, on) => {
  const { kept } = await boot($, on, SESSIONS, {
    saved: { history: { tag: '1 2025-01-01', day: day(0, 0), days: { '2026-01-28': billOf(6, 8) } } },
  })
  const ui = await openPanel($)
  expect((await wordsOf(ui))?.[1]).toBe('约 $9.50')
  expect(kept.get('history')).toMatchObject({ tag: TAG, day: day(0, 0) })
  await ui.unmount()
})

test('存下的日子比今天还晚（改过钟）：不能信它读全了，重新读全', async ($, on) => {
  const { kept } = await boot($, on, SESSIONS, {
    saved: { history: { tag: TAG, day: day(-400, 0), days: {} } },
  })
  const ui = await openPanel($)
  expect((await wordsOf(ui))?.[1]).toBe('约 $9.50')
  expect(kept.get('history')).toMatchObject({ day: day(0, 0) })
  await ui.unmount()
})

test('有的读不了：别的照样算，但不当成读全了，读得了再补上', async ($, on) => {
  const { fs, kept, finish } = await boot($, on, {
    ...SESSIONS,
    '/p/c/one.jsonl': lines(ask('c1-1', day(2), 20)),
    '/p/c/two.jsonl': lines(ask('c2-1', day(3), 30)),
  })
  const got = async (ui: Panel) => [(await wordsOf(ui))?.[1], (kept.get('history') as { day: number }).day]

  // 有个项目的文件夹看不了
  fs.broken.add('/p/c')
  const ui = await openPanel($)
  expect(await got(ui)).toEqual(['约 $9.50', 0])

  // 文件夹能看了，里面有个会话读不了
  fs.broken.delete('/p/c')
  fs.broken.add('/p/c/one.jsonl')
  await finish()
  expect(await got(ui)).toEqual(['约 $39.50', 0])

  fs.broken.clear()
  await finish()
  expect(await got(ui)).toEqual(['约 $59.50', day(0, 0)])
  await ui.unmount()
})

test('整个记录文件夹都看不了：存下的不动', async ($, on) => {
  const history = { tag: TAG, day: day(2, 0), days: { '2026-01-28': billOf(6, 8) } }
  const { fs, kept } = await boot($, on, SESSIONS, { saved: { history } })
  fs.broken.add('/p')
  const ui = await openPanel($)
  expect((await wordsOf(ui))?.[1]).toBe('约 $8.00')
  expect(kept.get('history')).toEqual(history)
  await ui.unmount()
})

test('这个会话不存记录，不知道别的在哪里：有存下的就画存下的', async ($, on) => {
  const history = { tag: TAG, day: day(0, 0), days: { '2026-01-28': billOf(6, 8) } }
  const { kept } = await boot($, on, {}, { main: '/s.jsonl', saved: { history } })
  const ui = await openPanel($)
  expect((await wordsOf(ui))?.[1]).toBe('约 $8.00')
  expect(kept.get('history')).toEqual(history)
  await ui.unmount()
})

test('这个会话不存记录，也没有存下的：不画这一块，也不存一份空的', async ($, on) => {
  const { kept, finish } = await boot($, on, {}, { main: '/s.jsonl' })
  const ui = await openPanel($)
  expect(await wordsOf(ui)).toBeNull()
  expect(await linesOf(ui)).toEqual([zh.detail.empty])
  expect(kept.has('history')).toBe(false)

  await finish()
  expect(kept.has('history')).toBe(false)
  await ui.unmount()
})

test('过了半夜：多出新的一天，前一天的还是那么多', async ($, on) => {
  const before = day(0, 23, 59)
  const { clock, write, finish, kept } = await boot($, on, { [OTHER]: lines(ask('r1', day(0, 23), 4)) }, { now: before })
  const ui = await openPanel($)
  expect((await chartOf(ui))?.days.at(-1)).toBe('1月31日 | $4.00 · 1 次 | 100%')

  await clock.advance(120_000)
  write(OTHER, ask('r2', day(-1, 0, 1), 1))
  await finish()
  expect((await chartOf(ui))?.days.slice(-2)).toEqual(['1月31日 | $4.00 · 1 次 | 100%', '2月1日 | $1.00 · 1 次 | 25%'])
  expect((await chartOf(ui))?.ticks).toEqual(['26', '27', '28', '29', '30', '31', '今天'])
  expect(kept.get('history')).toMatchObject({ day: day(-1, 0) })
  await ui.unmount()
})

// ---- 画 ----

test('最高的那根标着数，靠边时往里收；花得再少也看得见一点', async ($, on) => {
  const { write, finish } = await boot($, on, { [OTHER]: lines(ask('r1', day(6), 1)) })
  const ui = await openPanel($)
  const peak = async () => {
    const chart = await chartOf(ui)
    return [chart?.top, ...(chart?.at ?? [])]
  }
  expect(await peak()).toEqual(['$1.00', 0, 'flex-start', 6])

  write(OTHER, ask('r2', day(3), 2))
  await finish()
  expect(await peak()).toEqual(['$2.00', 3, 'center', 3])

  write(OTHER, ask('r3', day(0), 400))
  await finish()
  expect(await peak()).toEqual(['$400.00', 6, 'flex-end', 0])
  expect((await chartOf(ui))?.days[3]).toBe('1月28日 | $2.00 · 1 次 | 2%')
  await ui.unmount()
})

test('鼠标指着哪一天，那一天的底色变深，图上面换成那一天的数', async ($, on) => {
  await boot($, on, SESSIONS)
  const ui = await openPanel($)
  const chart = partOf((await ui.drawn()) as Drawn, 'chart')
  const [head, plot] = inside(chart!)
  const strips = inside(head).slice(3)
  const hoverOf = (n: Drawn) => (typeof n === 'string' ? undefined : n.hover)
  expect(strips).toHaveLength(7)
  strips.forEach((strip, i) => {
    const slot = inside(plot)[i]!
    const scope = propsOf(slot).key
    expect(hoverOf(slot)).toEqual({ scope, backgroundColor: 'userMessageBackground' })
    // 平时藏着，盖住上面标的那个数
    expect(propsOf(strip)).toMatchObject({ display: 'none', position: 'absolute', left: 0, right: 0 })
    expect(hoverOf(strip)).toEqual({ scope, display: 'flex' })
  })
  await ui.unmount()
})

test('30 天里用过、最近 7 天没用过：写一句，不画空图；30 天都没有就不画这一块', async ($, on) => {
  const { write, finish } = await boot($, on, { [OTHER]: lines(ask('r0', day(30), 5)) })
  const ui = await openPanel($)
  expect(await wordsOf(ui)).toBeNull()

  write(OTHER, ask('r1', day(10), 5))
  await finish()
  expect(await wordsOf(ui)).toEqual([HEAD, '最近 7 天没有请求'])
  await press(ui, 'days-30')
  expect((await wordsOf(ui))?.[1]).toBe('约 $5.00')
  await ui.unmount()
})

test('放在这个会话前面；缩成角落小窗时不写', async ($, on) => {
  await boot($, on, { ...SESSIONS, [MINE]: lines(prompt('p1', '你好'), ask('m1', day(0), 1)) })
  const ui = await openPanel($)
  const all = await linesOf(ui)
  expect(all[0]).toBe(HEAD)
  expect(all[1]).toBe('约 $10.50')
  expect(all.indexOf('这个会话')).toBeGreaterThan(all.indexOf(MORE))
  expect(all[all.indexOf('这个会话') + 1]).toBe('约 $1.00')
  await ui.unmount()

  const small = await mountDetail($, 'widget')
  expect(await linesOf(small)).toEqual(['约 $1.00 · 1 次请求 · 命中 —'])
  await small.unmount()
})

test('英文界面没有中文', async ($, on) => {
  const { fs, clock } = await boot($, on, SESSIONS, { saved: { settings: { lang: 'en' } } })
  const release = fs.hold()
  const ui = await openPanel($)
  expect((await linesOf(ui)).filter(x => CHINESE.test(x))).toEqual([])
  release()
  await clock.advance(0)

  await press(ui, 'day-list')
  expect((await linesOf(ui)).filter(x => CHINESE.test(x))).toEqual([])
  expect((await wordsOf(ui))?.slice(0, 3)).toEqual([
    'All sessions | [7 days] | [30 days]',
    'About $9.50',
    '7 requests · 475k tokens · Hit —',
  ])
  expect((await chartOf(ui))?.days.at(-1)).toBe('Jan 31 | $4.00 · 2 requests | 80%')
  expect((await chartOf(ui))?.ticks.at(-1)).toBe('Today')
  await press(ui, 'days-30')
  expect((await chartOf(ui))?.ticks).toEqual(['Jan 2', 'Today'])
  await ui.unmount()
})

test('四种界面都画得出来；柱子的圆头靠边框，只有桌面端有', async ($, on) => {
  await boot($, on, SESSIONS)
  await runCommand($, '详情')
  for (const surface of ['desktop', 'terminal', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...paneOf('dock'), surface })
    expect((await linesOf(ui)).slice(0, 2)).toEqual([HEAD, '约 $9.50'])
    const framed = (await ui.findAll({ type: 'Box' })).filter(b => b.props.borderStyle !== undefined)
    expect(framed).toHaveLength(surface === 'desktop' ? 3 : 0)
    await ui.unmount()
  }
})
