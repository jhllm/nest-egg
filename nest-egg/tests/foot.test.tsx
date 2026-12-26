// 每条消息的统计：读会话记录文件，挂到每轮最后一段回复下面，"明细"展开每次请求
import { expect, mock, test } from 'claude-code/testing'

import { PARTS } from '../hooks/settings'
import type { Parts } from '../types'
import {
  AGENT_1,
  AGENTS,
  complete,
  lines,
  MAIN,
  prompt,
  ready,
  reply,
  runCommand,
  start,
  store,
  text,
  tool,
  TURN_1,
  TURN_1_LINE,
  usage,
} from './helpers'
import type { Engine } from './helpers'

const message = (requestId: string, surface: 'desktop' | 'terminal' = 'desktop') =>
  ({
    plugin: 'nest-egg',
    component: 'AssistantMessage',
    surface,
    requestId,
    props: { text: 'done', isFirstOfReply: true },
  }) as const

// 回复下面有什么：统计那一行（没有就是 undefined）、它的每一项、展开的明细
const drawn = async ($: Engine, requestId: string, surface: 'desktop' | 'terminal' = 'desktop') => {
  const ui = await $.ui.mount(message(requestId, surface))
  const line = await ui.find({ key: 'line' })
  const texts = await ui.findAll({ type: 'Text' })
  await ui.unmount()
  // 每一项排在最前面，连起来正好是那一行
  let n = 0
  for (let rest = line?.text ?? ''; rest !== ''; n++) {
    rest = rest.slice(texts[n]!.text.length)
  }
  return { line, parts: texts.slice(0, n), rows: texts.slice(n) }
}

// 统计那一行：字，和它的样子；没有就是 undefined
const footElement = async ($: Engine, requestId: string, surface: 'desktop' | 'terminal' = 'desktop') => {
  const { line, parts } = await drawn($, requestId, surface)
  if (line === undefined) {
    return undefined
  }
  // 每一项一个颜色
  expect(new Set(parts.map(p => JSON.stringify([p.props.color, p.props.dimColor]))).size).toBe(1)
  return { text: line.text, props: parts[0]!.props }
}

const footOf = async ($: Engine, requestId: string, surface: 'desktop' | 'terminal' = 'desktop') =>
  (await footElement($, requestId, surface))?.text

// 这段回复下面所有的字（统计行和展开的明细）
const textsOf = async ($: Engine, requestId: string) => {
  const { line, rows } = await drawn($, requestId)
  return [line, ...rows].filter(x => x !== undefined).map(x => x.text)
}

const pressDetail = async ($: Engine, requestId: string) => {
  const ui = await $.ui.mount(message(requestId))
  await ui.press({ key: 'detail' })
  await ui.unmount()
}

const turnHooks = (on: Parameters<typeof ready>[1]) => () => {
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
}

test('打开会话后读记录文件，在每轮最后一段回复下面挂统计', async ($, on) => {
  await ready($, on, { [MAIN]: TURN_1 })

  expect(await footOf($, 'm-r2-t0')).toBe(TURN_1_LINE)
  // 平时是灰字
  expect((await footElement($, 'm-r2-t0'))?.props.dimColor).toBe(true)
  // 不是最后一段的、终端上的，都不挂
  expect(await footOf($, 'm-r1-t0')).toBeUndefined()
  expect(await footOf($, 'm-r2-t0', 'terminal')).toBeUndefined()
})

test('地方不够时整项换到下一行，不从一项的中间断开', async ($, on) => {
  await ready($, on, { [MAIN]: TURN_1 })

  const { line, parts } = await drawn($, 'm-r2-t0')
  expect(line?.props).toMatchObject({ flexDirection: 'row', flexWrap: 'wrap', flexShrink: 1 })
  expect(parts.slice(0, 2).map(p => p.text)).toEqual(['2 次请求 · ', '用时 1 分 5 秒 · '])
  expect(parts).toHaveLength(TURN_1_LINE.split(' · ').length)
})

test('一轮结束后读新增的部分；命中率低的那一轮变黄，模型没换就不写', async ($, on) => {
  const { clock, fs } = await ready($, on, { [MAIN]: TURN_1 }, turnHooks(on))

  fs.append(MAIN, lines(prompt('p2', 'more', 100), reply('b1', 'r3', text('ok'), usage(1, 2, 3, 4), { sec: 145 })))
  await complete($, 't2')
  await clock.advance(300)

  const foot = await footElement($, 'm-r3-t0')
  expect(foot?.text).toBe('1 次请求 · 用时 45 秒 · 输入 1 · 输出 2 · 缓存读取 3 · 缓存写入 4 · 命中 38% · 上下文 0%')
  expect(foot?.props.color).toBe('warning')
  expect(await footOf($, 'm-r2-t0')).toBe(TURN_1_LINE)
})

test('上下文按自动压缩的大小算；中途改了大小，已经画出来的也跟着变', async ($, on) => {
  const context = { window: 1_000_000, breakdown: { rawMaxTokens: 10_000 } }
  await ready($, on, { [MAIN]: TURN_1 }, undefined, context)
  const ui = await $.ui.mount(message('m-r2-t0'))
  const foot = async () => (await ui.find({ key: 'line' }))?.text
  // 这一轮结束时的上下文是 1225 token
  expect(await foot()).toContain(' · 上下文 12% · ')

  context.breakdown.rawMaxTokens = 2450
  await $.session.measure({ context: { window: 1_000_000 }, rateLimits: [], changed: ['cost'] })
  expect(await foot()).toContain(' · 上下文 50% · ')
  await ui.unmount()
})

test('换了模型的那一轮写上模型；一轮里用了两个模型都写', async ($, on) => {
  const { clock, fs } = await ready($, on, { [MAIN]: TURN_1 }, turnHooks(on))

  fs.append(
    MAIN,
    lines(
      prompt('p2', 'switch'),
      reply('b1', 'r3', tool, usage(1, 1, 1000, 0), { model: 'claude-haiku-4-5-20251001' }),
      reply('b2', 'r4', text('ok'), usage(1, 1, 1000, 0), { model: 'claude-sonnet-5-5' }),
    ),
  )
  await complete($, 't2')
  await clock.advance(300)

  expect(await footOf($, 'm-r4-t0')).toMatch(/ · Haiku 4\.5、Sonnet 5\.5$/)
})

test('点"明细"展开这一轮每次请求，再点收起', async ($, on) => {
  await ready($, on, { [MAIN]: TURN_1 })

  expect(await textsOf($, 'm-r2-t0')).toEqual([TURN_1_LINE])

  await pressDetail($, 'm-r2-t0')
  expect(await textsOf($, 'm-r2-t0')).toEqual([
    TURN_1_LINE,
    '1. 输入 10 · 输出 50 · 缓存读取 1k · 缓存写入 0 · 命中 99%',
    '2. 输入 5 · 输出 20 · 缓存读取 1.1k · 缓存写入 100 · 命中 91%',
  ])

  await pressDetail($, 'm-r2-t0')
  expect(await textsOf($, 'm-r2-t0')).toEqual([TURN_1_LINE])
})

test('这一轮开的子代理：统计行写上几个、几次请求，明细里合成一行', async ($, on) => {
  await ready($, on, { [MAIN]: TURN_1, [`${AGENTS}/agent-a1.jsonl`]: AGENT_1 })

  const line = `${TURN_1_LINE} · 子代理 1 个共 2 次请求`
  expect(await footOf($, 'm-r2-t0')).toBe(line)

  await pressDetail($, 'm-r2-t0')
  expect((await textsOf($, 'm-r2-t0')).slice(-1)).toEqual([
    '子代理 1 个 · 2 次请求 · 输入 200 · 输出 20 · 缓存读取 0 · 缓存写入 0 · 命中 0%',
  ])
})

test('/nest-egg 落款 轮换完整、精简、关，记进所有会话共用的设置', async ($, on) => {
  const saved = store(on)
  await ready($, on, { [MAIN]: TURN_1, [`${AGENTS}/agent-a1.jsonl`]: AGENT_1 })
  const full = `${TURN_1_LINE} · 子代理 1 个共 2 次请求`
  expect(await footOf($, 'm-r2-t0')).toBe(full)

  // 精简：四项 token 加起来 15+70+2100+100；明细照样是完整的
  expect((await runCommand($, '落款')).text).toBe('每条消息的统计：精简（所有会话）')
  expect(await footOf($, 'm-r2-t0')).toBe('2 次请求 · 共 2.3k token · 命中 95% · 子代理 1 个')
  await pressDetail($, 'm-r2-t0')
  expect((await textsOf($, 'm-r2-t0'))[1]).toBe('1. 输入 10 · 输出 50 · 缓存读取 1k · 缓存写入 0 · 命中 99%')
  expect((saved.get('settings') as { isFootShort: boolean }).isFootShort).toBe(true)

  expect((await runCommand($, '落款')).text).toBe('每条消息的统计：关（所有会话）')
  expect(await footOf($, 'm-r2-t0')).toBeUndefined()

  expect((await runCommand($, '落款')).text).toBe('每条消息的统计：完整（所有会话）')
  expect(await footOf($, 'm-r2-t0')).toBe(full)
})

test('统计里的每一项都能单独关掉，完整和精简写法一起；展开的明细还是全写', async ($, on) => {
  const saved = store(on)
  await ready($, on, { [MAIN]: TURN_1, [`${AGENTS}/agent-a1.jsonl`]: AGENT_1 })
  const without = async (isFootShort: boolean, ...foot: Parts['foot'][]) => {
    saved.set('settings', { historyScope: 'session', isFootShort, hides: { foot } })
    await runCommand($, '提醒 开')
    return (await textsOf($, 'm-r2-t0'))[0]
  }

  expect(await without(false, 'time', 'input', 'write', 'context', 'model')).toBe(
    '2 次请求 · 输出 70 · 缓存读取 2.1k · 命中 95% · 子代理 1 个共 2 次请求',
  )
  expect(await without(false, 'requests', 'output', 'read', 'hit', 'agents')).toBe(
    '用时 1 分 5 秒 · 输入 15 · 缓存写入 100 · 上下文 1% · Opus 5.5',
  )
  expect(await without(true, 'hit')).toBe('2 次请求 · 共 2.3k token · 子代理 1 个')
  expect(await without(true, 'requests', 'total', 'agents')).toBe('命中 95%')

  // 全关了：只剩"明细"按钮，展开照样全写
  expect(await without(false, ...PARTS.foot)).toBeUndefined()
  await pressDetail($, 'm-r2-t0')
  expect((await textsOf($, 'm-r2-t0'))[0]).toBe('1. 输入 10 · 输出 50 · 缓存读取 1k · 缓存写入 0 · 命中 99%')
})

test('命中率关掉了就不变黄：没写命中率，黄色没有来由', async ($, on) => {
  const low = lines(prompt('p1', 'hi', 0), reply('a1', 'r1', text('ok'), usage(1, 2, 3, 4), { sec: 5 }))
  const saved = store(on)
  await ready($, on, { [MAIN]: low })
  expect((await footElement($, 'm-r1-t0'))?.props.color).toBe('warning')

  saved.set('settings', { historyScope: 'session', hides: { foot: ['hit'] } })
  await runCommand($, '提醒 开')
  expect((await footElement($, 'm-r1-t0'))?.props.dimColor).toBe(true)
})

test('读不到记录文件时不挂统计，回复照常', async ($, on) => {
  const clock = mock.clock(on)
  on('session.info', () => ({ value: { transcriptPath: MAIN } as never }))
  on('fs.stat', () => {
    throw new Error('ENOENT')
  })
  await start($, on)
  await clock.advance(0)

  expect(await footOf($, 'm-r2-t0')).toBeUndefined()
  expect(await textsOf($, 'm-r2-t0')).toEqual([])
})

test('回复进行中也显示统计，标"进行中"；这一轮回完后去掉', async ($, on) => {
  const { clock, fs } = await ready($, on, { [MAIN]: TURN_1 }, () => {
    turnHooks(on)()
    on('turn.step', async function* (_, e) {
      return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn' as const, usage: null }
    })
  })

  await $.turn.start({ turnId: 't2', text: 'more' })
  // 第一次请求还没回来：这时重画，上一轮不会被标成"进行中"
  await pressDetail($, 'm-r2-t0')
  expect(await footOf($, 'm-r2-t0')).toBe(TURN_1_LINE)
  await pressDetail($, 'm-r2-t0')

  // 第一次请求：先写了一段文字，又要调工具，这一轮还没完
  fs.append(
    MAIN,
    lines(
      prompt('p2', 'more', 100),
      reply('b1', 'r3', text('先看看'), usage(1, 2, 3, 4), { sec: 110 }),
      reply('b2', 'r3', tool, usage(1, 2, 3, 4), { sec: 111 }),
    ),
  )
  const stream = $.turn.step({ turnId: 't2', index: 0, model: 'claude-opus-5-5', messageCount: 1 })
  for await (const _ of stream) {
    // 把流读完
  }
  await clock.advance(300)

  const rest = '1 次请求 · 用时 11 秒 · 输入 1 · 输出 2 · 缓存读取 3 · 缓存写入 4 · 命中 38% · 上下文 0%'
  expect(await footOf($, 'm-r3-t0')).toBe(`进行中 · ${rest}`)
  // 已经回完的上一轮不标
  expect(await footOf($, 'm-r2-t0')).toBe(TURN_1_LINE)

  await complete($, 't2')
  expect(await footOf($, 'm-r3-t0')).toBe(rest)
})
