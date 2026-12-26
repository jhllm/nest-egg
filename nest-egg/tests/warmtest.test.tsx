// 保温自动测：/nest-egg 保温 自动测 自己掐时间，过期前保温、过期后探测
import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { begin, files, MAIN, NOW, runCommand, SLOW, store, TURN_1 } from './helpers'
import type { Engine } from './helpers'

const MIN = 60_000
const HOUR = 60 * MIN

type Cache = { isWarm: boolean; expiresAt?: number; ttl: '5m' | '1h'; recacheTokens?: number }
type Usage = { input: number; output: number; read: number; write: number }

const HIT: Usage = { input: 40, output: 3, read: 200_000, write: 0 }
const MISS: Usage = { input: 40, output: 3, read: 40_000, write: 160_000 }

// 引擎显示缓存 50 分钟后过期：35 分钟时保温，60 分钟时（过期后 10 分钟）探测
const EXPIRES = NOW + 50 * MIN
const WARM: Cache = { isWarm: true, expiresAt: EXPIRES, ttl: '1h', recacheTokens: 200_000 }

const clockOf = (ms: number) => {
  const d = new Date(ms)
  const two = (n: number) => String(n).padStart(2, '0')
  return `${d.getHours()}:${two(d.getMinutes())}:${two(d.getSeconds())}`
}

// 开一个会话：引擎的缓存读数可以中途改（模拟新请求），每次小请求按顺序答
const session = async ($: Engine, on: On, o: { cache: Cache; answers: Usage[]; saved?: Record<string, unknown> }) => {
  const engine = { cache: o.cache }
  const calls: number[] = []
  const toasts: string[] = []
  const logs: string[] = []
  const clock = mock.clock(on, { now: NOW })
  const saved = store(on, o.saved)
  on('session.id', () => ({ value: 's1' }))
  on('session.model', () => ({ value: 'claude-opus-5-6' }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  files(on, { [MAIN]: TURN_1 })
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      context: { window: 200_000, breakdown: { apiUsage: null } },
      rateLimits: [],
      promptCache: engine.cache,
    } as never,
  }))
  on('ui.toast', (_, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  on('ui.log', (_, e) => {
    logs.push(e.text)
    return { value: undefined }
  })
  on('model.complete', () => {
    calls.push(clock.now())
    const a = o.answers[calls.length - 1]!
    return {
      value: {
        isAnswered: true,
        text: '好',
        usage: {
          input_tokens: a.input,
          output_tokens: a.output,
          cache_read_input_tokens: a.read,
          cache_creation_input_tokens: a.write,
        },
      } as never,
    }
  })
  await begin($)
  await clock.advance(0)
  return { engine, calls, toasts, logs, clock, saved }
}

const run = async ($: Engine, args: string) => ((await runCommand($, args)).text ?? '').split('\n')

test('续上了：35 分钟时保温，过期后 10 分钟探测还读得到缓存', SLOW, async ($, on) => {
  const { calls, toasts, logs, clock, saved } = await session($, on, { cache: WARM, answers: [HIT, HIT] })

  expect(await run($, '保温 自动测')).toEqual([
    '保温自动测已开始，不用你盯：',
    `· ${clockOf(NOW + 35 * MIN)} 自动保温一次（过期前 15 分钟）`,
    `· ${clockOf(EXPIRES + 10 * MIN)} 再发一次同样的小请求探测（原过期时间过后 10 分钟）：读得到缓存就是续上了`,
    '· 要是没续上，探测会把约 200k token 重写一遍（约 $1.60），跟回来发第一条消息花的一样',
    '· 这期间别在这个会话发消息、敲命令（敲命令后应用可能也会发请求）；保温前有新请求会自动顺延，保温后有就作废',
    '· 别重新加载插件、别关应用、电脑别睡：定时器会没，或者延后',
    '· 发小请求和出结论时，对话里会多一行灰色的 nest-egg 提示（不发给模型）',
    '· 结果到时弹提示，也会存下来：测完敲 /nest-egg 保温 结果 看；要中止敲 /nest-egg 保温 取消',
  ])
  expect(calls).toEqual([])

  await clock.advance(35 * MIN)
  expect(calls).toEqual([NOW + 35 * MIN])
  const progress = await run($, '保温 结果')
  expect(progress[0]).toBe('保温自动测进行中：')
  expect(progress).toContain(`· ${clockOf(NOW + 35 * MIN)} 保温：读到缓存 200k，新写入 0，约 $0.04`)
  expect(progress.at(-1)).toBe(`· 下一步：${clockOf(EXPIRES + 10 * MIN)} 探测`)

  await clock.advance(25 * MIN)
  expect(calls).toEqual([NOW + 35 * MIN, EXPIRES + 10 * MIN])
  expect(toasts).toContain('保温自动测：结论：续上了。过了原过期时间还读得到缓存，只能是保温续上的（/nest-egg 保温 结果 看详情）')
  const result = await run($, '保温 结果')
  expect(result).toEqual([
    '保温自动测：',
    `· ${clockOf(NOW)} 开始：引擎显示缓存 ${clockOf(EXPIRES)} 过期（1h 缓存）`,
    `· ${clockOf(NOW + 35 * MIN)} 保温：读到缓存 200k，新写入 0，约 $0.04`,
    `· ${clockOf(EXPIRES + 10 * MIN)} 探测（原过期时间 ${clockOf(EXPIRES)} 已过 10 分钟）：读到缓存 200k，新写入 0，约 $0.04`,
    '· 结论：续上了。过了原过期时间还读得到缓存，只能是保温续上的',
    '· 不保温的话，这时第一条消息要把约 200k token 重写一遍（约 $1.60）',
    '· 这次一共约 $0.08（按模型标准 API 价格估算）',
  ])
  expect(saved.get('warmTest')).toMatchObject({ isRunning: false, owner: 's1' })
  // 对话里每一步都留了一行
  expect(logs).toEqual([
    'nest-egg：保温自动测保温了一次（读到缓存 200k，新写入 0，约 $0.04）',
    'nest-egg：保温自动测探测了一次（读到缓存 200k，新写入 0，约 $0.04）',
    'nest-egg：保温自动测结论：续上了。过了原过期时间还读得到缓存，只能是保温续上的',
  ])
})

test('没续上：探测只读到一小部分', SLOW, async ($, on) => {
  const { toasts, clock } = await session($, on, { cache: WARM, answers: [HIT, MISS] })

  await run($, '保温 自动测')
  await clock.advance(60 * MIN)
  expect(toasts[0]).toContain('结论：没续上')
  expect(await run($, '保温 结果')).toContain(
    `· ${clockOf(EXPIRES + 10 * MIN)} 探测（原过期时间 ${clockOf(EXPIRES)} 已过 10 分钟）：读到缓存 40k，新写入 160k，约 $1.29`,
  )
})

test('保温之前来了新请求：整个计划顺延', SLOW, async ($, on) => {
  const { engine, calls, clock } = await session($, on, { cache: WARM, answers: [HIT, HIT] })

  await run($, '保温 自动测')
  await clock.advance(20 * MIN)
  // 20 分钟时发了一条消息：引擎显示的过期时间变成 80 分钟
  engine.cache = { ...WARM, expiresAt: NOW + 80 * MIN }
  await clock.advance(15 * MIN)
  expect(calls).toEqual([])
  const progress = await run($, '保温 结果')
  expect(progress).toContain(`· ${clockOf(NOW + 35 * MIN)} 引擎显示的过期时间变成 ${clockOf(NOW + 80 * MIN)}（中间有新请求），顺延`)
  expect(progress.at(-1)).toBe(`· 下一步：${clockOf(NOW + 65 * MIN)} 保温`)

  await clock.advance(30 * MIN)
  expect(calls).toEqual([NOW + 65 * MIN])
  await clock.advance(25 * MIN)
  expect(calls).toEqual([NOW + 65 * MIN, NOW + 90 * MIN])
})

test('保温之后来了新请求：测试作废，不探测', SLOW, async ($, on) => {
  const { engine, calls, toasts, clock } = await session($, on, { cache: WARM, answers: [HIT, HIT] })

  await run($, '保温 自动测')
  await clock.advance(40 * MIN)
  engine.cache = { ...WARM, expiresAt: NOW + 100 * MIN }
  await clock.advance(20 * MIN)
  expect(calls).toEqual([NOW + 35 * MIN])
  expect(toasts[0]).toBe(
    `保温自动测：保温之后有新请求（引擎显示的过期时间 ${clockOf(EXPIRES)} → ${clockOf(NOW + 100 * MIN)}），` +
      '分不出是谁续上的，测试作废（/nest-egg 保温 结果 看详情）',
  )
})

test('缓存已经冷了：不开始', SLOW, async ($, on) => {
  const { calls, clock } = await session($, on, { cache: { isWarm: false, expiresAt: NOW - 1000, ttl: '1h' }, answers: [] })

  expect((await run($, '保温 自动测'))[0]).toBe('缓存已经冷了（或者这个会话还没有请求），没法测；先发一条消息，回复结束后再开始')
  await clock.advance(2 * HOUR)
  expect(calls).toEqual([])
})

test('取消：之后什么也不发；进行中手动保温会被拦下', SLOW, async ($, on) => {
  const { calls, clock } = await session($, on, { cache: WARM, answers: [HIT] })

  await run($, '保温 自动测')
  expect((await run($, '保温'))[0]).toBe('保温自动测正在进行，手动保温会打乱它；要手动保温，先敲 /nest-egg 保温 取消')
  expect((await run($, '保温 取消'))[0]).toBe('保温自动测已取消：')
  await clock.advance(2 * HOUR)
  expect(calls).toEqual([])
  expect((await run($, '保温 结果'))[0]).toBe('保温自动测已取消：')
  expect((await run($, '保温 取消'))[0]).toBe('没有进行中的保温自动测')
})

test('插件重新加载过：说明上一次没做完就停了', async ($, on) => {
  await session($, on, {
    cache: WARM,
    answers: [],
    saved: { warmTest: { at: NOW, text: '保温自动测进行中：\n· 下一步：1:35:00 保温', isRunning: true } },
  })

  expect(await run($, '保温 结果')).toEqual([
    '上一次保温自动测没做完就停了（插件重新加载过，或者应用关过），下面是停之前的进度：',
    '保温自动测进行中：',
    '· 下一步：1:35:00 保温',
  ])
})

test('别的会话在测：不说成"停了"，让去那个会话看', async ($, on) => {
  await session($, on, {
    cache: WARM,
    answers: [],
    saved: { warmTest: { at: NOW, text: '保温自动测进行中：', isRunning: true, owner: '/other.jsonl' } },
  })

  expect((await run($, '保温 结果'))[0]).toBe(
    '别的会话在做保温自动测（或者做到一半停了），到那个会话里敲 /nest-egg 保温 结果 看；下面是它最近存下的进度：',
  )
})

test('没测过：说明怎么开始', async ($, on) => {
  await session($, on, { cache: WARM, answers: [] })

  expect(await run($, '保温 结果')).toEqual(['还没有保温自动测的结果；敲 /nest-egg 保温 自动测 开始'])
})
