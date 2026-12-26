// 详情面板：从横栏的"详情"或 /nest-egg 打开；额度、花了多少、花在哪、每一轮和每次请求、子代理、幕后请求
import { expect, test } from 'claude-code/testing'

import { clockText, whenText } from '../hooks/format'
import { zh } from '../hooks/zh'
import {
  AGENTS,
  barsIn,
  call,
  CALLS,
  CHINESE,
  complete,
  engine,
  lines,
  linesOf,
  MAIN,
  mountBand,
  mountDetail,
  NOW,
  paneOf,
  panes,
  press,
  prompt,
  ready,
  reply,
  runCommand,
  settle,
  step,
  stepUsage,
  store,
  text,
  toastsOf,
  tool,
  TURN_1,
  usage,
  zeroed,
} from './helpers'
import type { Drawn, Panel } from './helpers'

// 记录文件里时间的起点（见 helpers 的 at）
const T0 = Date.UTC(2026, 0, 1)
const when = (sec: number) => whenText(T0 + sec * 1000, NOW)
const clockAt = (sec: number) => clockText(T0 + sec * 1000)

type Surface = 'desktop' | 'terminal' | 'vscode' | 'mobile'

const barsOf = async (ui: Panel) => barsIn((await ui.drawn()) as Drawn)

// 从某一行（标题）开始，到下一个标题前面
const TITLES = [zh.detail.session, zh.detail.kinds.title, zh.detail.turns.title, zh.detail.agents.title, zh.detail.calls.title]
const sectionOf = async (ui: Panel, title: string) => {
  const all = await linesOf(ui)
  const rest = all.slice(all.indexOf(title) + 1)
  const end = rest.findIndex(x => TITLES.includes(x))
  return end < 0 ? rest : rest.slice(0, end)
}

// 每一轮的头一行（▸ 名字 | 费用），新的在前
const heads = async (ui: Panel) => (await linesOf(ui)).filter(x => /^[▸▾]/.test(x))

// 两轮、一个子代理、三次幕后请求。单价见 price.ts：Opus 每百万输入 4、输出 20、读 0.2、写（5 分钟）5 美元
const STORY = {
  [MAIN]: lines(
    prompt('p1', '先看看价格\n第二行不显示', 0),
    reply('a1', 'r1', tool, usage(1000, 500, 0, 100_000), { sec: 10 }), // 0.514
    reply('a2', 'r2', text('看完了'), usage(1000, 1500, 100_000, 2000), { sec: 65 }), // 0.064
    prompt('p2', '继续', 100),
    reply('b1', 'r3', text('好了'), usage(1000, 500, 102_000, 1000), { sec: 110 }), // 0.0394
  ),
  // 第 30 秒开的，算在第一轮里
  [`${AGENTS}/agent-a1.jsonl`]: lines(
    prompt('s0', '去查', 30, { isSidechain: true }),
    reply('s1', 'ra1', tool, usage(10_000, 1000, 0, 0), { sec: 31, isSidechain: true }), // 0.06
    reply('s2', 'ra2', text('查到了'), usage(10_000, 1000, 90_000, 0), { sec: 40, isSidechain: true }), // 0.078
  ),
  [`${AGENTS}/agent-a1.meta.json`]: JSON.stringify({ agentType: 'general-purpose', description: '查一下价目' }),
  [CALLS]:
    call('c1', 'compact', usage(0, 5000, 100_000, 0), { sec: 90, model: 'claude-opus-5-6' }) + // 0.12
    // 0.00035，加一次搜索 0.01
    call('c2', 'WebSearch', { ...usage(1000, 500, 0, 0), ...{ server_tool_use: { web_search_requests: 1 } } }, {
      sec: 91,
      model: 'claude-haiku-5-5',
    }) +
    call('c3', 'complete', usage(10, 5, 103_000, 0), { sec: 95, plugin: 'nest-egg' }), // 0.02074
}

test('一打开看到的：花了多少、花在哪、最近几轮、子代理、幕后请求，每个数配一句说明', async ($, on) => {
  await ready($, on, STORY)
  const ui = await mountDetail($)
  const w = zh.detail
  const k = w.kinds

  expect(await linesOf(ui)).toEqual([
    '这个会话',
    '约 $0.91',
    '8 次请求 · 共 632k token · 命中 80%',
    w.estimate,
    '主对话  3 次 | $0.62',
    '子代理 1 个  2 次 | $0.14',
    '幕后请求  3 次 | $0.15',
    '花在哪',
    ...['输入  24k | $0.09', k.input.note],
    ...['输出  10k | $0.19', k.output.note],
    ...['缓存读取  495k | $0.10', k.cacheRead.note],
    ...['缓存写入  103k | $0.52', k.cacheWrite.note],
    ...['搜索费  1 次 | $0.01', k.search.note],
    ...['命中率  80% | ', k.hit.note],
    '最近几轮',
    w.turns.note,
    ...['▸ 继续 | $0.04', `${when(100)} · 1 次 · 命中 98%`],
    // 第一轮的费用连它开的子代理一起算
    ...['▸ 先看看价格 | $0.72', `${when(0)} · 2 次 · 命中 49% · 子代理 1 个 · 1 次命中低`],
    '子代理',
    w.agents.note,
    ...['查一下价目 | $0.14', 'Opus 5.5 · 2 次 · 命中 82%'],
    '幕后请求',
    w.calls.note,
    ...['写压缩摘要  1 次 | $0.12', '保温  1 次 | $0.02', '网页搜索  1 次 | $0.01'],
    w.missing,
    w.prices('2026-12-23'),
  ])
  await ui.unmount()
})

// ---- 额度 ----

const HOUR = 3_600_000
const time = (ms: number) => whenText(ms, NOW)

// 别的会话 12 分钟前存下的读数
const LIMITS = {
  at: NOW - 12 * 60_000,
  list: [
    { kind: 'seven_day', percent: 71.6, resetsAt: NOW + 72 * HOUR },
    { kind: 'five_hour', percent: 42, resetsAt: NOW + HOUR },
  ],
}
const QUOTA = [
  '额度',
  `所有会话共用；这是 ${time(LIMITS.at)} 的读数`,
  `5 小时 | ${time(NOW + HOUR)} 重置  42%`,
  `本周 | ${time(NOW + 72 * HOUR)} 重置  72%`,
]

test('额度在最上面：每种一条进度条，写明几点重置、用了多少、几点的读数', async ($, on) => {
  await ready($, on, STORY, () => store(on, { limits: LIMITS }))
  const ui = await mountDetail($)

  expect((await linesOf(ui)).slice(0, 6)).toEqual([...QUOTA, '这个会话', '约 $0.91'])
  expect(await barsOf(ui)).toEqual(['42% rate_limit_fill', '72% warning'])
  await ui.unmount()
})

test('额度：面板开着时，来了新读数就跟着变；到了重置时间自己变成"—"，不用等下一次回复', async ($, on) => {
  const { clock } = await ready($, on, STORY)
  const ui = await mountDetail($)
  // 没有限额的账号不写这一块
  expect((await linesOf(ui))[0]).toBe('这个会话')

  const resetsAt = NOW + 60_000
  await $.session.measure({
    context: { window: 200_000 },
    rateLimits: [
      { kind: 'five_hour', percentUsed: 93, resetsAt: new Date(resetsAt).toISOString() },
      { kind: 'spend_limit', percentUsed: 5 },
    ],
    changed: ['rateLimits'],
  })
  expect((await linesOf(ui)).slice(2, 4)).toEqual([`5 小时 | ${time(resetsAt)} 重置  93%`, '额度 | 5%'])
  expect(await barsOf(ui)).toEqual(['93% error', '5% rate_limit_fill'])
  expect((await ui.find({ type: 'Text', text: /^93%$/ }))?.props.color).toBe('error')

  await clock.advance(90_000)
  expect((await linesOf(ui))[2]).toBe(`5 小时 | ${time(resetsAt)} 已重置  —`)
  expect(await barsOf(ui)).toEqual(['空', '5% rate_limit_fill'])
  await ui.unmount()
})

test('额度：面板开着时，别的会话读到了新的也跟着变，几点的读数一起换', async ($, on) => {
  const saved = store(on, { limits: LIMITS })
  const { clock } = await ready($, on, STORY)
  const ui = await mountDetail($)

  const at = NOW + 60_000
  await clock.advance(60_000)
  saved.set('limits', { at, list: [{ kind: 'five_hour', percent: 77, resetsAt: NOW + HOUR }] })
  await clock.advance(30_000)
  expect((await linesOf(ui)).slice(0, 4)).toEqual([
    '额度',
    `所有会话共用；这是 ${time(at)} 的读数`,
    `5 小时 | ${time(NOW + HOUR)} 重置  77%`,
    '这个会话',
  ])
  expect(await barsOf(ui)).toEqual(['77% warning'])
  await ui.unmount()
})

test('额度：还没有请求时也看得到；缩成角落小窗时不写', async ($, on) => {
  await ready($, on, { [MAIN]: lines(prompt('p1', '你好', 0)) }, () => store(on, { limits: LIMITS }))
  const ui = await mountDetail($)
  expect(await linesOf(ui)).toEqual([...QUOTA, zh.detail.empty])
  await ui.unmount()

  const small = await mountDetail($, 'widget')
  expect(await linesOf(small)).toEqual([zh.detail.empty])
  await small.unmount()
})

// ---- 每一轮、每次请求 ----

test('点一轮看每次请求，再点收起；命中低的变黄、写明原因', async ($, on) => {
  await ready($, on, STORY)
  const ui = await mountDetail($)
  await press(ui, 'turn-r1')

  const turns = await sectionOf(ui, '最近几轮')
  expect(turns.slice(turns.indexOf('▾ 先看看价格 | $0.72') + 2)).toEqual([
    '用时 1 分 5 秒 · Opus 5.5 · 上下文 52%',
    '输入 2k · 输出 2k · 缓存读取 100k · 缓存写入 102k · 命中 49%',
    '另有子代理 1 个，2 次请求，$0.14',
    `1. ${clockAt(0)} | $0.51`,
    '入 1k 出 500 读 0 写 100k 命中 0%',
    '命中低：会话的第一次请求，总要从头写一遍缓存',
    // 工具结果没写时间，按收到回复的时间
    `2. ${clockAt(65)} | $0.06`,
    '入 1k 出 1.5k 读 100k 写 2k 命中 97%',
  ])
  const inkOf = async (t: RegExp) => (await ui.find({ type: 'Text', text: t }))?.props
  expect((await inkOf(/^入 1k 出 500 读 0/))?.color).toBe('warning')
  expect((await inkOf(/^命中低：/))?.color).toBe('warning')
  expect((await inkOf(/^入 1k 出 1\.5k/))?.dimColor).toBe(true)

  await press(ui, 'turn-r1')
  expect(await heads(ui)).toEqual(['▸ 继续 | $0.04', '▸ 先看看价格 | $0.72'])
  expect(await ui.find({ type: 'Text', text: /^命中低：/ })).toBeUndefined()
  await ui.unmount()
})

test('命中低的原因：缓存过期写隔了多久；靠保温还热着的，就是前面的内容变了', async ($, on) => {
  const TWO_HOURS = 7200
  const main = lines(
    prompt('p1', '早上', 0),
    reply('a1', 'r1', text('好'), usage(10, 10, 0, 50_000), { sec: 5 }),
    prompt('p2', '下午', TWO_HOURS),
    reply('b1', 'r2', text('好'), usage(10, 10, 0, 60_000), { sec: TWO_HOURS + 5 }),
  )
  const { fs, clock } = await ready($, on, { [MAIN]: main }, () => {
    on('turn.complete', (_, e) => ({ text: e.answer }))
  })
  const ui = await mountDetail($)
  await press(ui, 'turn-r2')
  const why = async () => (await ui.find({ type: 'Text', text: /^命中低：/ }))?.text
  expect(await why()).toBe('命中低：离上一次请求 2 小时，缓存过期了')

  // 半小时前保温读到过缓存：没过期
  fs.set(CALLS, call('c1', 'complete', usage(1, 1, 50_000, 0), { sec: TWO_HOURS - 1800, plugin: 'nest-egg' }))
  await complete($, 't2')
  await clock.advance(300)
  expect(await why()).toBe('命中低：前面的内容变了，比如重载过插件、换了工具或设置')
  await ui.unmount()
})

test('先列 10 轮，点"更早的"再加；最多同时点开 5 轮', async ($, on) => {
  const many = Array.from({ length: 23 }, (_, i) =>
    lines(prompt(`p${i}`, `第 ${i} 轮`, i * 10), reply(`a${i}`, `r${i}`, text('好'), usage(1, 1, 100, 1), { sec: i * 10 + 5 })),
  ).join('')
  await ready($, on, { [MAIN]: many })
  const ui = await mountDetail($)
  const moreLabel = async () => (await ui.find({ type: 'Button', key: 'more-turns' }))?.props.label

  expect((await heads(ui)).map(x => x.split(' | ')[0])).toEqual(
    Array.from({ length: 10 }, (_, i) => `▸ 第 ${22 - i} 轮`),
  )
  expect(await moreLabel()).toBe('更早的 13 轮')
  await press(ui, 'more-turns')
  expect(await heads(ui)).toHaveLength(20)
  expect(await moreLabel()).toBe('更早的 3 轮')
  await press(ui, 'more-turns')
  expect(await heads(ui)).toHaveLength(23)
  expect(await moreLabel()).toBeUndefined()

  await press(ui, 'turn-r22', 'turn-r21', 'turn-r20', 'turn-r19', 'turn-r18', 'turn-r17')
  const open = (await heads(ui)).filter(x => x.startsWith('▾')).map(x => x.split(' | ')[0])
  expect(open).toEqual(['▾ 第 21 轮', '▾ 第 20 轮', '▾ 第 19 轮', '▾ 第 18 轮', '▾ 第 17 轮'])
  await ui.unmount()
})

test('一轮的请求太多时只列最后 100 次，说明前面还有几次；换过模型的每次写上模型', async ($, on) => {
  const requests = Array.from({ length: 130 }, (_, i) =>
    reply(`a${i}`, `r${i}`, tool, usage(1, 1, 1000, 1), {
      sec: i,
      model: i < 40 ? 'claude-opus-5-6' : 'claude-sonnet-5-6',
    }),
  )
  await ready($, on, { [MAIN]: lines(prompt('p1', '长任务', 0), ...requests) })
  const ui = await mountDetail($)
  await press(ui, 'turn-r0')

  const all = await linesOf(ui)
  expect(all).toContain('前面还有 30 次请求，没列')
  const listed = all.filter(x => /^\d+\. /.test(x)).map(x => x.split(' | ')[0]!)
  expect(listed).toHaveLength(100)
  expect(listed[0]).toBe(`31. ${clockAt(30)} · Opus 5.6`)
  expect(listed.at(-1)).toBe(`130. ${clockAt(129)} · Sonnet 5.6`)
  await ui.unmount()
})

test('子代理：工作流开的记在更深的文件夹里，也算进来', async ($, on) => {
  await ready($, on, {
    ...STORY,
    [`${AGENTS}/workflows/w1/agent-b1.jsonl`]: lines(
      prompt('w0', '去查', 120, { isSidechain: true }),
      reply('w1', 'rw1', text('好'), usage(10_000, 1000, 0, 0), { sec: 121, isSidechain: true }), // 0.06
    ),
    [`${AGENTS}/workflows/w1/agent-b1.meta.json`]: JSON.stringify({ description: '分头查' }),
  })
  const ui = await mountDetail($)
  expect(await linesOf(ui)).toContain('子代理 2 个  3 次 | $0.20')
  expect(await sectionOf(ui, '子代理')).toContain('分头查 | $0.06')
  await ui.unmount()
})

test('子代理：没有任务名写种类，都没有就说没有名字；多了先列 10 个', async ($, on) => {
  const files: Record<string, string> = { [MAIN]: TURN_1 }
  for (let i = 10; i < 22; i++) {
    files[`${AGENTS}/agent-x${i}.jsonl`] = lines(
      prompt(`s${i}`, '去查', i, { isSidechain: true }),
      reply(`t${i}`, `rx${i}`, text('好'), usage(1, 1, 1, 1), { sec: i + 1, isSidechain: true }),
    )
  }
  files[`${AGENTS}/agent-x21.meta.json`] = JSON.stringify({ agentType: 'Explore' })
  files[`${AGENTS}/agent-x20.meta.json`] = '写坏了'
  files[`${AGENTS}/agent-x19.meta.json`] = JSON.stringify({ description: '第 19 个', agentType: 'Explore' })
  await ready($, on, files)

  const ui = await mountDetail($)
  const names = async () =>
    (await sectionOf(ui, '子代理')).filter(x => x.includes(' | ')).map(x => x.split(' | ')[0])
  const none = '（没有名字）'
  expect(await names()).toEqual(['Explore', none, '第 19 个', ...Array.from({ length: 7 }, () => none)])
  expect((await ui.find({ type: 'Button', key: 'more-agents' }))?.props.label).toBe('更早的 2 个')
  await press(ui, 'more-agents')
  expect(await names()).toHaveLength(12)
  await ui.unmount()
})

test('接着上一个会话聊的：抄过来的旧请求不算、不列，说一句上一个会话的没算', async ($, on) => {
  const main = lines(
    prompt('p1', '以前的', 0),
    reply('a1', 'old1', text('以前答的'), zeroed(1000, 500, 0, 100_000), { sec: 5 }),
    prompt('p2', '说到一半', 10),
    reply('b1', 'old2', tool, zeroed(1, 1, 100_000, 1), { sec: 15 }),
    reply('b2', 'new1', text('接着答'), usage(1000, 500, 100_000, 1000), { sec: 20 }),
  )
  await ready($, on, { [MAIN]: main })
  const ui = await mountDetail($)

  const all = await linesOf(ui)
  // 0.004 + 0.01 + 0.02 + 0.005
  expect(all.slice(1, 3)).toEqual(['约 $0.04', '1 次请求 · 共 103k token · 命中 98%'])
  expect(await heads(ui)).toEqual(['▸ 说到一半 | $0.04'])
  expect(all).toContain(zh.detail.continued)
  await press(ui, 'turn-old2')
  expect((await linesOf(ui)).filter(x => /^\d+\. /.test(x))).toEqual([`1. ${clockAt(20)} | $0.04`])
  await ui.unmount()
})

test('没有价格的模型：写"没有价格"，说明几次没算进去', async ($, on) => {
  const unknown = reply('a1', 'r1', text('好'), usage(1, 2, 3, 4), { sec: 5, model: 'some-new-model' })
  const { fs, clock } = await ready($, on, { [MAIN]: lines(prompt('p1', '新模型', 0), unknown) }, () => {
    on('turn.complete', (_, e) => ({ text: e.answer }))
  })
  const ui = await mountDetail($)
  expect((await linesOf(ui))[1]).toBe('没有价格')
  expect(await heads(ui)).toEqual(['▸ 新模型 | 没有价格'])

  fs.append(MAIN, lines(prompt('p2', '换回来', 10), reply('b1', 'r2', text('好'), usage(100_000, 0, 0, 0), { sec: 15 })))
  await complete($, 't2')
  await clock.advance(300)
  const all = await linesOf(ui)
  expect(all[1]).toBe('约 $0.40')
  expect(all).toContain('有 1 次请求用的模型没有价格，没算进去')
  await ui.unmount()
})

test('还没有请求、记录文件读不懂：各说各的', async ($, on) => {
  const { clock } = await ready($, on, { [MAIN]: lines(prompt('p1', '你好', 0)) }, () => {
    engine(on).push(stepUsage(1, 2, 3, 4))
  })
  const ui = await mountDetail($)
  expect(await linesOf(ui)).toEqual([zh.detail.empty])

  // 收到了请求，记录文件里却没有
  await step($, 't1', 0)
  await clock.advance(300)
  expect(await linesOf(ui)).toEqual([zh.detail.unread])
  await ui.unmount()
})

test('开着的时候跟着变：正在回复的那一轮标"进行中"，新请求马上算进来', async ($, on) => {
  const { clock, fs } = await ready($, on, STORY, () => {
    engine(on)
    on('turn.start', (_, e) => ({ turnId: e.turnId }))
    on('turn.complete', (_, e) => ({ text: e.answer }))
  })
  const ui = await mountDetail($)

  await $.turn.start({ turnId: 't3', text: '再来' })
  fs.append(MAIN, lines(prompt('p3', '再来', 200), reply('c1', 'r4', tool, usage(1000, 500, 103_000, 1000), { sec: 210 })))
  await step($, 't3', 0)
  await clock.advance(300)
  expect((await sectionOf(ui, '最近几轮')).slice(1, 3)).toEqual([
    '▸ 再来 | $0.04',
    `${when(200)} · 进行中 · 1 次 · 命中 98%`,
  ])
  expect((await linesOf(ui))[1]).toBe('约 $0.95')

  await complete($, 't3')
  await clock.advance(300)
  expect((await sectionOf(ui, '最近几轮'))[2]).toBe(`${when(200)} · 1 次 · 命中 98%`)
  await ui.unmount()
})

test('刚发出消息、第一次请求还没回来时打开：上一轮不会被标成"进行中"', async ($, on) => {
  await ready($, on, STORY, () => {
    on('turn.start', (_, e) => ({ turnId: e.turnId }))
  })
  await $.turn.start({ turnId: 't3', text: '再来' })

  const ui = await mountDetail($)
  expect((await sectionOf(ui, '最近几轮')).slice(1, 3)).toEqual(['▸ 继续 | $0.04', `${when(100)} · 1 次 · 命中 98%`])
  await ui.unmount()
})

test('缩成角落小窗：一句概要，没有按不到的按钮', async ($, on) => {
  await ready($, on, STORY)
  const ui = await mountDetail($, 'widget')
  expect(await linesOf(ui)).toEqual(['约 $0.91 · 8 次请求 · 命中 80%'])
  expect(await ui.findAll({ type: 'Button' })).toEqual([])
  await ui.unmount()
})

test('英文界面：除了你自己的话，每处都是英文', async ($, on) => {
  await ready($, on, STORY, () => store(on, { settings: { lang: 'en' }, limits: LIMITS }))
  const ui = await mountDetail($)
  await press(ui, 'turn-r1')

  const all = await linesOf(ui)
  expect(all[0]).toBe('Limits')
  expect(all[1]).toMatch(/^Shared by all sessions, as of \S/)
  expect(all[2]).toMatch(/^5h \| resets \S.* {2}42%$/)
  expect(all.slice(4, 7)).toEqual(['This session', 'About $0.91', '8 requests · 632k tokens · Hit 80%'])
  expect(all).toContain('Search fee  1 search | $0.01')
  expect(all.filter(x => CHINESE.test(x)).map(x => x.split(' | ')[0])).toEqual(['▸ 继续', '▾ 先看看价格', '查一下价目'])
  await ui.unmount()
})

test('开着的时候换语言：里面的字马上跟着换，不用等下一次请求', async ($, on) => {
  await ready($, on, STORY, () => store(on))
  const ui = await mountDetail($)
  expect((await linesOf(ui))[0]).toBe('这个会话')

  await runCommand($, '语言 English')
  expect((await linesOf(ui))[0]).toBe('This session')
  await runCommand($, '语言 中文')
  expect((await linesOf(ui))[0]).toBe('这个会话')
  await ui.unmount()
})

test('四种界面都画得出来', async ($, on) => {
  await ready($, on, STORY, () => store(on, { limits: LIMITS }))
  for (const surface of ['desktop', 'terminal', 'vscode', 'mobile'] as Surface[]) {
    const ui = await $.ui.mount({ ...paneOf('dock'), surface })
    expect((await linesOf(ui)).slice(2, 6)).toEqual([...QUOTA.slice(2), '这个会话', '约 $0.91'])
    // 圆头靠边框画，别处的边框会真画出一圈：只有桌面端有
    const framed = (await ui.findAll({ type: 'Box' })).filter(b => b.props.borderStyle !== undefined)
    expect(framed).toHaveLength(surface === 'desktop' ? 4 : 0)
    await ui.unmount()
  }
})

// ---- 怎么打开 ----

const SHOWN = '出现 nest-egg-detail 家底详情'
const CLOSED = '关 nest-egg-detail'

test('/nest-egg 打开详情面板，几种说法都认；横栏隐藏着时先让它回来，加"详情"的直接打开', async ($, on) => {
  const saved = store(on)
  const { log, cross } = panes(on)
  await ready($, on, STORY)

  for (const args of ['', '详情', '用量', 'usage', 'Stats']) {
    expect((await runCommand($, args)).text).toBe('详情面板已打开')
    cross()
  }
  expect(log).toEqual([SHOWN, SHOWN, SHOWN, SHOWN, SHOWN])

  await runCommand($, '横栏')
  expect(saved.get('settings')).toMatchObject({ isBandHidden: true })
  expect((await runCommand($, '详情')).text).toBe('详情面板已打开')
  expect(saved.get('settings')).toMatchObject({ isBandHidden: true })
  expect(log).toHaveLength(6)
  expect((await runCommand($)).text).toBe('用量横栏已显示（所有会话）')
  expect(log).toHaveLength(6)
})

test('横栏右边的"详情"打开面板；收起右侧栏以后再点，面板重新出现', async ($, on) => {
  const { log } = panes(on)
  const { clock } = await ready($, on, STORY)

  const ui = await mountBand($)
  await ui.press({ key: 'detail' })
  await settle(clock, ui.press({ key: 'detail' }))
  // 两个面板各开各的
  await ui.press({ key: 'settings' })
  await ui.unmount()
  expect(log).toEqual([SHOWN, CLOSED, SHOWN, '出现 nest-egg-settings 家底设置'])
})

test('打不开面板：命令说原因和一句概要，按钮弹一句', async ($, on) => {
  const toasts = toastsOf(on)
  panes(on, { isPlaced: false, reason: 'no-surface' })
  await ready($, on, STORY)

  expect((await runCommand($)).text).toBe('这里打不开详情面板（no-surface）\n约 $0.91 · 8 次请求 · 命中 80%')
  const ui = await mountBand($)
  await ui.press({ key: 'detail' })
  await ui.unmount()
  expect(toasts).toEqual([zh.detail.noRoom])
})

test('换语言：开着的两个面板都换标题，没开的不会冒出来', async ($, on) => {
  const { log, cross } = panes(on)
  await ready($, on, STORY)

  await runCommand($, '详情')
  await runCommand($, '语言 English')
  expect(log.slice(1)).toEqual(['只换标题 nest-egg-detail nest-egg usage'])
  await runCommand($, '设置')
  await runCommand($, '语言 中文')
  expect(log.slice(3)).toEqual(['只换标题 nest-egg-settings 家底设置', '只换标题 nest-egg-detail 家底详情'])
  cross()
  await runCommand($, '语言 English')
  expect(log).toHaveLength(5)
})
