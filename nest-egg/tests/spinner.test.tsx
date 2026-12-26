// 转圈那一行：这一轮到目前为止的统计，和这次请求正在收什么
import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { ZERO } from '../hooks/format'
import { endTurn, spinnerText, startTurn } from '../hooks/live'
import type { Parts } from '../types'
import { complete, engine, runCommand, speaks, step, stepUsage, store } from './helpers'
import type { Engine, StepUsage } from './helpers'

// 代替引擎把这一行的步骤文字（state 盖过时是 message）和后面那一小段画出来
const SPINNER = {
  plugin: 'nest-egg',
  component: 'Spinner',
  props: { word: 'Working', message: null, suffix: '…', mode: 'requesting' },
} as const

const spinnerOf = async ($: Engine, surface: 'desktop' | 'terminal' = 'desktop') => {
  const ui = await $.ui.mount({ ...SPINNER, surface })
  const texts = (await ui.findAll({ type: 'Text' })).map(t => t.text)
  await ui.unmount()
  return texts.join(' | ')
}

const drawSpinner = (on: On) => {
  on('ui.render', { component: 'Spinner' }, ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>{`${e.props.message ?? e.props.word}${e.props.suffix}`}</Text>
  })
}

const spinnerEngine = (on: On) => {
  mock.clock(on)
  speaks(on)
  const queue = engine(on)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  drawSpinner(on)
  return queue
}

test('这一轮有请求结束后，"正在…"前面加上请求次数、输出、上下文，回完就去掉', async ($, on) => {
  const queue = spinnerEngine(on)

  // 还没有请求结束：照引擎原样
  await $.turn.start({ turnId: 't1', text: 'hi' })
  expect(await spinnerOf($)).toBe('Working…')

  queue.push(stepUsage(1000, 100, 9000, 0))
  await step($, 't1', 0)
  // 没开会话，不知道窗口大小，上下文写 token 数
  expect(await spinnerOf($)).toBe('1 次请求 · 输出 100 · 上下文 10.1k · Working…')

  queue.push(stepUsage(500, 1200, 10000, 500))
  await step($, 't1', 1)
  expect(await spinnerOf($)).toBe('2 次请求 · 输出 1.3k · 上下文 12.2k · Working…')
  // 终端上不改
  expect(await spinnerOf($, 'terminal')).toBe('Working…')

  // 回完了不写；下一轮开始、还没有请求结束时，也不拿上一轮的数冒充
  await complete($, 't1')
  expect(await spinnerOf($)).toBe('Working…')
  await $.turn.start({ turnId: 't2', text: 'more' })
  expect(await spinnerOf($)).toBe('Working…')
})

test('子代理的请求不算进转圈那一行', async ($, on) => {
  const queue = spinnerEngine(on)
  await $.turn.start({ turnId: 't1', text: 'hi' })
  queue.push(stepUsage(1000, 100, 9000, 0), stepUsage(5, 5, 5, 5))
  await step($, 't1', 0)
  await step($, 't1', 0, 'agent-1')

  expect(await spinnerOf($)).toBe('1 次请求 · 输出 100 · 上下文 10.1k · Working…')
})

test('/nest-egg 转圈 开关转圈那一行的统计，记进所有会话共用的设置', async ($, on) => {
  const saved = store(on)
  const queue = spinnerEngine(on)
  await $.turn.start({ turnId: 't1', text: 'hi' })
  queue.push(stepUsage(1000, 100, 9000, 0))
  await step($, 't1', 0)

  expect((await runCommand($, '转圈')).text).toBe('转圈那一行的统计：关（所有会话）')
  expect(await spinnerOf($)).toBe('Working…')
  expect((saved.get('settings') as { isSpinOff: boolean }).isSpinOff).toBe(true)

  expect((await runCommand($, '转圈')).text).toBe('转圈那一行的统计：开（所有会话）')
  expect(await spinnerOf($)).toBe('1 次请求 · 输出 100 · 上下文 10.1k · Working…')
})

test('转圈那一行：每一项都能单独关掉，全关了就照引擎原样', async ($, on) => {
  const saved = store(on)
  const queue = spinnerEngine(on)
  await $.turn.start({ turnId: 't1', text: 'hi' })
  queue.push(stepUsage(1000, 100, 9000, 0))
  await step($, 't1', 0)
  const without = async (...spin: Parts['spin'][]) => {
    saved.set('settings', { hides: { spin } })
    await runCommand($, '提醒 开')
    return spinnerOf($)
  }

  expect(await without('requests')).toBe('输出 100 · 上下文 10.1k · Working…')
  expect(await without('output', 'context')).toBe('1 次请求 · Working…')
  expect(await without('requests', 'output', 'context', 'phase', 'chars')).toBe('Working…')
})

test('转圈那一行：在做什么、已收字数分开关', () => {
  startTurn('t1')
  const live = { turnId: 't1', phase: 'text', tool: '', chars: 5 } as const
  const none = { last: null, turn: null, durationMs: null, session: { requests: 0, tokens: ZERO }, agents: { requests: 0, tokens: ZERO } }
  expect(spinnerText(none, live, [])).toBe('在写回复 · 已收 5 字')
  expect(spinnerText(none, live, ['chars'])).toBe('在写回复')
  expect(spinnerText(none, live, ['phase'])).toBe('已收 5 字')
  expect(spinnerText(none, live, ['phase', 'chars'])).toBeNull()
  endTurn()
})

test('流进来的每一块原样往上传，最后拿到这次请求的结果', async ($, on) => {
  mock.clock(on)
  const chunks = [
    { kind: 'thinking', index: 0, text: '' },
    { kind: 'thinking', index: 0, text: '先看看' },
    { kind: 'text', index: 1, text: '好的' },
  ] as const
  on('turn.step', async function* (_, e) {
    for (const c of chunks) {
      yield c
    }
    return {
      turnId: e.turnId,
      index: e.index,
      answer: '好的',
      toolUses: [],
      stopReason: 'end_turn' as const,
      usage: stepUsage(1, 2, 3, 4),
    }
  })

  const stream = $.turn.step({ turnId: 't1', index: 0, model: 'claude-opus-5-5', messageCount: 1 })
  // 一块块读，最后一下拿到这次请求的结果
  const got: unknown[] = []
  let x = await stream.next()
  while (x.done !== true) {
    got.push(x.value)
    x = await stream.next()
  }
  expect(got).toEqual([...chunks])
  expect(x.value.answer).toBe('好的')
})

test('请求进行中写上在想、在准备调用哪个工具、在写回复，和已收字数', async ($, on) => {
  speaks(on)
  mock.clock(on)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  drawSpinner(on)
  // 代替引擎：第一次请求先想、再调 MCP 工具；第二次请求写回复
  const replies: { chunks: object[]; usage: StepUsage }[] = [
    {
      chunks: [
        { kind: 'thinking', index: 0, text: '' },
        { kind: 'tool', index: 1, id: 'x', name: 'mcp__ccd_turn__update_plan' },
        { kind: 'input', index: 1, json: '{"advance":true}' },
      ],
      usage: stepUsage(1000, 100, 9000, 0),
    },
    { chunks: [{ kind: 'text', index: 0, text: '好的，开始' }], usage: stepUsage(10, 20, 10000, 0) },
  ]
  on('turn.step', async function* (_, e) {
    const reply = replies[e.index]!
    for (const c of reply.chunks) {
      yield c as never
    }
    return {
      turnId: e.turnId,
      index: e.index,
      answer: '',
      toolUses: [],
      stopReason: 'end_turn' as const,
      usage: reply.usage,
    }
  })

  await $.turn.start({ turnId: 't1', text: 'hi' })
  const first = $.turn.step({ turnId: 't1', index: 0, model: 'claude-opus-5-5', messageCount: 1 })
  // 每拉一块，看一次这一行；第一次请求还没结束，没有准确统计
  await first.next()
  expect(await spinnerOf($)).toBe('在想 · Working…')
  await first.next()
  expect(await spinnerOf($)).toBe('在准备调用 update_plan · Working…')
  await first.next()
  let x = await first.next()
  expect(x.done).toBe(true)
  // 请求结束：状态去掉，换成准确统计
  expect(await spinnerOf($)).toBe('1 次请求 · 输出 100 · 上下文 10.1k · Working…')

  const second = $.turn.step({ turnId: 't1', index: 1, model: 'claude-opus-5-5', messageCount: 3 })
  await second.next()
  expect(await spinnerOf($)).toBe('1 次请求 · 输出 100 · 上下文 10.1k · 在写回复 · 已收 5 字 · Working…')
  x = await second.next()
  expect(x.done).toBe(true)
  expect(await spinnerOf($)).toBe('2 次请求 · 输出 120 · 上下文 10k · Working…')
})
