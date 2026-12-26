// 保温试验：/nest-egg 保温 把主对话上一次请求原样再发一次，回报读到多少缓存、花了多少
import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { CAP } from '../hooks/warm'
import { begin, engine, files, MAIN, NOW, runCommand, step, stepUsage, TURN_1 } from './helpers'
import type { Engine } from './helpers'

const HOUR = 3_600_000

type Cache = { isWarm: boolean; expiresAt?: number; ttl: '5m' | '1h' }
type Usage = { input: number; output: number; read: number; write: number }

// 开一个会话：引擎的缓存读数和单次调用的回答都由测试给
const session = async (
  $: Engine,
  on: On,
  o: {
    cache: Cache
    answers: Array<{ usage: Usage; text?: string; status?: number }>
    after?: Cache
    reject?: string
    limits?: Array<{ kind: string; percentUsed: number }>
  },
) => {
  const calls: Array<{ from?: object; maxTokens?: number; model: string }> = []
  /** 每次发的时候写明的强度；会话现在用的模型，可以中途改 */
  const efforts: unknown[] = []
  const now = { model: 'claude-opus-5-6' }
  let cache = o.cache
  const clock = mock.clock(on, { now: NOW })
  on('session.measure', (_, e) => ({ changed: e.changed }))
  files(on, { [MAIN]: TURN_1 })
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.model', () => ({ value: now.model }))
  const queue = engine(on)
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      context: { window: 200_000, breakdown: { apiUsage: null } },
      rateLimits: o.limits ?? [],
      promptCache: cache,
    } as never,
  }))
  on('model.complete', (_, e) => {
    calls.push({ from: e.from, maxTokens: e.maxTokens, model: e.model })
    efforts.push(e.effort)
    if (o.reject !== undefined) {
      throw new Error(o.reject)
    }
    const a = o.answers[calls.length - 1]!
    const usage = {
      input_tokens: a.usage.input,
      output_tokens: a.usage.output,
      cache_read_input_tokens: a.usage.read,
      cache_creation_input_tokens: a.usage.write,
    }
    if (o.after !== undefined) {
      cache = o.after
    }
    return {
      value: (a.status === undefined
        ? { isAnswered: true, text: a.text ?? '好', usage }
        : { isAnswered: false, reason: 'api-error', status: a.status, error: 'invalid_request', usage }) as never,
    }
  })
  await begin($)
  await clock.advance(0)
  /** 主对话一次请求 */
  const request = async (effort: 'low' | 'high') => {
    queue.push(stepUsage(10, 10, 200_000, 100))
    await step($, 't1', 0, undefined, effort)
  }
  return { calls, efforts, now, clock, request }
}

const WARM: Cache = { isWarm: true, expiresAt: NOW + 50 * 60_000, ttl: '1h' }
const HIT: Usage = { input: 40, output: 3, read: 200_000, write: 0 }

// 和命令里一样的时间写法
const clockOf = (ms: number) => {
  const d = new Date(ms)
  const two = (n: number) => String(n).padStart(2, '0')
  return `${d.getHours()}:${two(d.getMinutes())}:${two(d.getSeconds())}`
}

test('读到缓存：回报读了多少、花了多少、重写要多少；引擎的过期时间跟着续了', async ($, on) => {
  const { calls } = await session($, on, {
    cache: WARM,
    answers: [{ usage: HIT }],
    after: { isWarm: true, expiresAt: NOW + HOUR, ttl: '1h' },
  })

  const text = (await runCommand($, '保温')).text ?? ''
  // 不写模型名（用对话自己的，才能读到缓存），回复限长
  expect(calls).toEqual([{ from: {}, maxTokens: CAP, model: expect.any(String) }])
  expect(text.split('\n')).toEqual([
    '保温试验：',
    '· 读到缓存 200k token，新写入 0，没走缓存的输入 40，输出 3（回复"好"）',
    '· 按模型标准 API 价格约 $0.04；同样内容过期后重写约 $1.60（1h 缓存）',
    `· 引擎显示的过期时间：${clockOf(NOW + 50 * 60_000)} → ${clockOf(NOW + HOUR)}（跟着续上了）`,
    `· 要确认真续上了：等过了 ${clockOf(NOW + 50 * 60_000)} 再发一条消息，看那一轮的命中率（接近 100% 就是续上了）`,
  ])
})

test('引擎的过期时间没变：横栏改按这次保温算', async ($, on) => {
  await session($, on, { cache: WARM, answers: [{ usage: HIT }] })

  const text = (await runCommand($, '保温')).text
  expect(text).toContain(`引擎显示的过期时间没变（${clockOf(NOW + 50 * 60_000)}）；横栏改按这次保温算，到 ${clockOf(NOW + HOUR)}`)

  const ui = await $.ui.mount({
    plugin: 'nest-egg',
    component: 'AbovePrompt',
    surface: 'desktop',
    props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns: 160, scroll: { offset: 0, bodyRows: 9 }, view: {} },
  })
  const line = (await ui.findAll({ type: 'Text' })).map(t => t.text).join('')
  await ui.unmount()
  expect(line).toContain('缓存 热 60 分')
})

test('参数被拒：不能取消上限再发', async ($, on) => {
  const { calls } = await session($, on, {
    cache: WARM,
    answers: [{ usage: { input: 0, output: 0, read: 0, write: 0 }, status: 400 }, { usage: { ...HIT, output: 120 } }],
  })

  const text = (await runCommand($, '保温')).text
  expect(calls.map(c => c.maxTokens)).toEqual([CAP])
  expect(text).toContain('400')
  expect(text).not.toContain('输出 120')
})

test('大部分没读到缓存：说明这次等于重写', async ($, on) => {
  await session($, on, { cache: WARM, answers: [{ usage: { input: 40, output: 3, read: 1000, write: 199_000 } }] })

  const text = (await runCommand($, '保温')).text
  expect(text).toContain('大部分没读到缓存：这次等于重写了一遍，按模型标准 API 价格约 $1.59')
})

test('缓存已经冷了：不发', async ($, on) => {
  const { calls } = await session($, on, {
    cache: { isWarm: false, expiresAt: NOW - 1000, ttl: '1h' },
    answers: [],
  })

  expect((await runCommand($, '保温')).text).toBe(
    '缓存已经冷了（或者这个会话还没有请求）：现在保温等于把对话重写一遍，没有发\n' +
      `· 引擎显示：不热，过期时间 ${clockOf(NOW - 1000)}，现在 ${clockOf(NOW)}`,
  )
  expect(calls).toEqual([])
})

test('和上一次请求对不上就读不到缓存：强度照上一次的写，换过模型就不发', async ($, on) => {
  const { calls, efforts, now, request } = await session($, on, { cache: WARM, answers: [{ usage: HIT }] })

  await request('high')
  await runCommand($, '保温')
  expect(efforts).toEqual(['high'])

  now.model = 'claude-sonnet-5-6'
  expect((await runCommand($, '保温')).text).toBe(
    '换过模型了：缓存是旧模型的，现在保温等于在新模型上把对话重写一遍，没有发。发一条消息以后再试',
  )
  expect(calls).toHaveLength(1)
})

test('引擎标着不热、但过期时间还没到（比如重新加载后那次只读不写）：照发', async ($, on) => {
  const { calls } = await session($, on, {
    cache: { isWarm: false, expiresAt: NOW + 50 * 60_000, ttl: '1h' },
    answers: [{ usage: HIT }],
  })

  const text = (await runCommand($, '保温')).text ?? ''
  expect(calls.length).toBe(1)
  expect(text.split('\n').slice(0, 3)).toEqual([
    '保温试验：',
    `· 引擎标着缓存"不热"，但过期时间 ${clockOf(NOW + 50 * 60_000)} 还没到，照发了`,
    '· 读到缓存 200k token，新写入 0，没走缓存的输入 40，输出 3（回复"好"）',
  ])
})

test('限额已满：手动也不发请求', async ($, on) => {
  const { calls } = await session($, on, {
    cache: WARM,
    answers: [],
    reject: 'usage limit reached',
    limits: [
      { kind: 'five_hour', percentUsed: 100 },
      { kind: 'seven_day', percentUsed: 40 },
    ],
  })

  const lines = ((await runCommand($, '保温')).text ?? '').split('\n')
  expect(calls).toEqual([])
  expect(lines.length).toBe(2)
  expect(lines[0]).toBe('保温试验：')
  expect(lines[1]).toBe('· 限额（5 小时）已用完，恢复后再试')
})
