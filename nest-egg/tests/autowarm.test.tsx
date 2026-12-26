// 自动保温：空闲时缓存快过期就自己续，续够次数就停；你一发消息就从头数
import { expect, mock, test } from 'claude-code/testing'
import type { On, TurnStepInput } from 'claude-code'

import { en } from '../hooks/en'
import type { Prefs } from '../types'
import {
  begin,
  complete,
  engine as stepAnswers,
  files,
  lines,
  MAIN,
  NOW,
  prompt,
  reply,
  runCommand,
  SLOW,
  step,
  stepUsage,
  store,
  text,
  TURN_1,
  usage,
} from './helpers'
import type { Engine } from './helpers'

const MIN = 60_000
const HOUR = 60 * MIN
/** 对话有多大：缓存过期后要重写这么多 */
const CTX = 150_000
/** 这个会话的编号 */
const SESSION = 's1'

type Cache = { isWarm: boolean; expiresAt?: number; ttl: '5m' | '1h'; recacheTokens?: number }
type Limit = { kind: string; percentUsed: number; resetsAt?: string }
/** 续一次引擎怎么答：读到多少缓存（剩下的重写）、接口报错、不让发、一直不回（等到时限）；late 是过多久才答 */
type Answer = { read: number; late?: number } | { status: number } | { refuse: string } | 'silent'

const HIT: Answer = { read: CTX }

type AnyHook = ($: unknown, e: unknown, next: unknown) => Promise<{ value: number }> | { value: number }

/** 测试的钟；skew 往前拨就是电脑睡了一觉：钟走了，计时器没响 */
const nightClock = (on: On, state: { skew: number }) =>
  mock.clock(
    ((event: string, hook: AnyHook) => {
      const wrapped: AnyHook =
        event === 'clock.now'
          ? async ($, e, next) => ({ value: (await hook($, e, next)).value + state.skew })
          : hook
      ;(on as unknown as (event: string, hook: AnyHook) => void)(event, wrapped)
    }) as unknown as On,
    { now: NOW },
  )

/**
 * 开一个会话，NOW 那一刻刚回复完一次请求，缓存一小时后过期。
 * 引擎的读数可以中途改，改完 push 推过来
 */
const session = async (
  $: Engine,
  on: On,
  {
    answers = [HIT, HIT, HIT, HIT, HIT, HIT],
    saved: initial = {},
    settings = {},
  }: { answers?: Answer[]; saved?: Record<string, unknown>; settings?: object } = {},
) => {
  const state: {
    cache: Cache
    tokens: number
    limits: Limit[]
    skew: number
    /** 会话现在用的模型、下一次请求的强度 */
    model: string
    effort: TurnStepInput['effort']
  } = {
    cache: { isWarm: true, expiresAt: NOW + HOUR, ttl: '1h', recacheTokens: CTX },
    tokens: CTX,
    limits: [],
    skew: 0,
    model: 'claude-opus-5-6',
    effort: 'high',
  }
  const clock = nightClock(on, state)
  // 续期路径的大多数测试需要先选择开启。默认和升级另测。
  const saved = store(on, {
    ...initial,
    settings: { keepEpoch: 0, keepTimes: 5, historyScope: 'session', ...(initial.settings as object) },
  })
  const fs = files(on, { [MAIN]: TURN_1 })
  const queue = stepAnswers(on)
  const reading = () => ({
    context: { tokens: state.tokens, window: 1_000_000, percent: Math.round(state.tokens / 10_000) },
    rateLimits: state.limits,
    promptCache: state.cache,
  })
  /** 每次续是第几分钟发的；请求里写了什么 */
  const calls: number[] = []
  const asks: { effort?: unknown; timeoutMs?: unknown; maxTokens?: unknown; model?: unknown }[] = []
  const toasts: string[] = []
  const logs: string[] = []
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('session.model', () => ({ value: state.model }))
  on('session.id', () => ({ value: SESSION }))
  on('settings.read', () => ({ value: settings as never }))
  on('session.usage', () => ({ value: { startedAt: 0, ...reading() } as never }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('ui.toast', (_, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  on('ui.log', (_, e) => {
    logs.push(e.text)
    return { value: undefined }
  })
  on('model.complete', async (_, e) => {
    calls.push((clock.now() - NOW) / MIN)
    asks.push({ effort: e.effort, timeoutMs: e.timeoutMs, maxTokens: e.maxTokens, model: e.model })
    const a = answers[calls.length - 1]!
    if (a === 'silent') {
      await clock.sleep(e.timeoutMs ?? 24 * HOUR)
      return { value: { isAnswered: false, reason: 'aborted', usage: usage(0, 0, 0, 0) } as never }
    }
    if ('refuse' in a) {
      throw new Error(a.refuse)
    }
    if ('late' in a && a.late !== undefined) {
      await clock.sleep(a.late)
    }
    const isError = 'status' in a
    const u = isError ? usage(0, 0, 0, 0) : usage(40, 3, a.read, CTX - a.read)
    return {
      value: (isError
        ? { isAnswered: false, reason: 'api-error', status: a.status, error: 'overloaded', usage: u }
        : { isAnswered: true, text: '好', usage: u }) as never,
    }
  })
  /** 引擎写摘要：花多久、写成没有（ok 写成，fail 失败，skip 被别的插件拦下） */
  const writing: { takes: number; end: 'ok' | 'fail' | 'skip' } = { takes: 0, end: 'ok' }
  on('session.compact', async () => {
    const { takes, end } = writing
    if (takes > 0) {
      await clock.sleep(takes)
    }
    if (end === 'fail') {
      throw new Error('the summary did not settle ok')
    }
    return end === 'skip' ? { skip: 'off' } : { messages: [{ role: 'user', text: '摘要', toolUses: [] }] }
  })
  await begin($)
  await clock.advance(0)

  const push = () => $.session.measure({ ...reading(), changed: ['promptCache'] } as never)
  /** 你发一条消息，一次请求回完：读到 read、写入 write */
  const talk = async (turnId: string, read = CTX, write = 500) => {
    await $.turn.start({ turnId, text: 'hi' })
    queue.push(stepUsage(10, 10, read, write))
    await step($, turnId, 0, undefined, state.effort)
    state.cache = { isWarm: true, expiresAt: clock.now() + state.skew + HOUR, ttl: '1h', recacheTokens: CTX }
    await push()
    await complete($, turnId)
    await clock.advance(300)
  }
  await talk('t1')
  /** 走到这段空闲的第几分钟（从上一条消息算） */
  const pass = (min: number) => clock.advance(min * MIN - 300)
  /** 对话有这么大了 */
  const grow = async (tokens: number) => {
    state.tokens = tokens
    await push()
  }
  /** Claude Code 提前给主对话写摘要；takes 不是 0 时不等它写完 */
  const summarize = async (end: (typeof writing)['end'] = 'ok', takes = 0, input: object = {}) => {
    Object.assign(writing, { end, takes })
    const work = $.session.compact({ trigger: 'precompute', messages: [{ role: 'user', text: 'hi', toolUses: [] }], ...input } as never).catch(() => undefined)
    await (takes === 0 ? work : clock.advance(10))
  }
  return { state, calls, asks, toasts, logs, clock, saved, fs, queue, push, talk, pass, grow, summarize }
}

/**
 * 记录文件里：第 3600 秒的一次大请求，隔了 min 分钟又一次，没读到多少缓存、写入了 11 万。
 * 光看记录文件，隔了一小时以上就是缓存过期了
 */
const missed = (min: number) => {
  const sec = 3600 + min * 60
  return lines(
    prompt('p1b', 'go', 3599),
    reply('b0', 'r8', text('ok'), usage(10, 10, CTX, 500), { sec: 3600 }),
    prompt('p2', 'hi', sec),
    reply('b1', 'r9', text('ok'), usage(10, 10, 40_000, 110_000), { sec }),
  )
}

const bandLine = async ($: Engine) => {
  const ui = await $.ui.mount({
    plugin: 'nest-egg',
    component: 'AbovePrompt',
    surface: 'desktop',
    props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns: 160, scroll: { offset: 0, bodyRows: 9 }, view: {} },
  })
  const line = (await ui.findAll({ type: 'Text' })).map(t => t.text).join('')
  await ui.unmount()
  return line
}

const status = async ($: Engine, args = '') => (await runCommand($, `保温 自动 ${args}`)).text ?? ''

/** 存着的次数：所有会话的，和单独设过的那几个 */
const countsIn = (saved: ReadonlyMap<string, unknown>) => {
  const s = saved.get('settings') as Prefs
  return [s.keepTimes, s.keepTimesBySession]
}

const mountPanel = ($: Engine) =>
  $.ui.mount({
    plugin: 'nest-egg',
    component: 'Pane',
    requestId: 'nest-egg-settings',
    surface: 'desktop',
    props: {
      title: '家底设置',
      isFocused: false,
      bodyColumns: 40,
      placement: 'dock',
      scroll: { offset: 0, bodyRows: 30 },
      view: {},
    },
  })

test('过期前 5 分钟自己续，之后每 55 分钟一次；横栏写续了几次，引擎的老读数盖不掉', async ($, on) => {
  const { state, calls, clock, saved, push, pass } = await session($, on)

  await pass(54)
  expect(calls).toEqual([])
  expect(await bandLine($)).toContain('缓存 热 6 分 ·')
  await clock.advance(2 * MIN)
  expect(calls).toEqual([55])
  expect(await bandLine($)).toContain('缓存 热 59 分（续 1/5）')

  // 引擎不算 mod 发的请求：照旧报原来的过期时间，过了就说冷了
  await push()
  await clock.advance(5 * MIN)
  state.cache = { ...state.cache, isWarm: false }
  await push()
  expect(await bandLine($)).toContain('缓存 热 54 分（续 1/5）')

  await clock.advance(50 * MIN)
  expect(calls).toEqual([55, 110])
  expect(await bandLine($)).toContain('（续 2/5）')
  expect(saved.get('keepTotal')).toEqual({
    since: NOW + 55 * MIN,
    times: 2,
    spent: expect.any(Number),
    saves: 0,
    saved: 0,
  })
})

test('一直不回来：开启后连着续 5 次就停，让缓存自己过期', SLOW, async ($, on) => {
  const { calls, clock, pass } = await session($, on)

  await pass(276)
  expect(calls).toEqual([55, 110, 165, 220, 275])
  expect(await status($)).toContain('· 这段空闲已经续了 5/5 次，约 $0.15\n· 这个会话现在不续：这段空闲已经续满了')
  await clock.advance(120 * MIN)
  expect(calls).toHaveLength(5)
  expect(await bandLine($)).toContain('缓存 冷')
})

test('过了原来的过期时间才回来：对话里写一行省了多少；之后从头数', async ($, on) => {
  const { calls, logs, saved, talk, pass } = await session($, on)

  await pass(120)
  await talk('t2')
  expect(logs).toEqual([
    'nest-egg：空闲了 2 小时，自动保温续了 2 次（约 $0.06）；缓存还热着，这次最多少重写 150k token（约 $1.17）',
  ])
  expect(saved.get('keepTotal')).toMatchObject({ times: 2, saves: 1, saved: 1.17 })
  expect(await bandLine($)).not.toContain('续')

  await pass(56)
  expect(calls).toEqual([55, 110, 175])
  expect(await bandLine($)).toContain('（续 1/5）')
  expect(await status($)).toContain('续了 3 次，约 $0.09；1 次回来时缓存还热着，最多省了约 $1.17')
})

test('没到原来的过期时间就回来：续不续都一样，不写', async ($, on) => {
  const { calls, logs, talk, pass } = await session($, on)

  await pass(57)
  await talk('t2')
  expect(calls).toEqual([55])
  expect(logs).toEqual([])
})

test('一轮里有好几次请求：从最后一次算，回复的时候不续', async ($, on) => {
  const { calls, clock, queue, pass } = await session($, on)

  await pass(30)
  await $.turn.start({ turnId: 't2', text: 'hi' })
  queue.push(stepUsage(10, 10, CTX, 500), stepUsage(10, 10, CTX, 500))
  await step($, 't2', 0)
  // 一个工具跑了 58 分钟：离过期只有 2 分钟了，可这一轮还没完
  await clock.advance(58 * MIN)
  expect(calls).toEqual([])
  expect(await status($)).toContain('现在不续：正在回复')
  await step($, 't2', 1)
  await complete($, 't2')

  await clock.advance(54 * MIN)
  expect(calls).toEqual([])
  await clock.advance(2 * MIN)
  expect(calls).toEqual([30 + 58 + 55])
})

test('引擎自己的请求把它报的过期时间往后挪：照样按主对话的请求算', async ($, on) => {
  const { state, calls, toasts, clock, fs, push, pass, talk } = await session($, on)
  // 重新加载插件、写摘要之类：不一定读过这段对话的缓存
  const hidden = async () => {
    state.cache = { ...state.cache, isWarm: true, expiresAt: clock.now() + HOUR }
    await push()
  }

  await pass(30)
  await hidden()
  await clock.advance(26 * MIN)
  expect(calls).toEqual([55])
  await clock.advance(4 * MIN)
  await hidden()
  await clock.advance(49 * MIN)
  expect(calls).toEqual([55])
  await clock.advance(2 * MIN)
  expect(calls).toEqual([55, 110])

  // 这时候回来、没读到缓存：续过，不能说是过期
  await clock.advance(MIN)
  await hidden()
  fs.append(MAIN, missed(112))
  await talk('t2', 40_000, 110_000)
  expect(toasts).toEqual(['这次请求写入了 110k token 缓存，比平时贵：前面的内容变了，比如重载过插件、换了工具或设置'])
})

test('续过、回来还是没读到：照实写没省下来；写入很多的提醒不说是过期', async ($, on) => {
  const { logs, toasts, fs, talk, pass } = await session($, on)

  await pass(100)
  fs.append(MAIN, missed(100))
  await talk('t2', 40_000, 110_000)
  expect(logs).toEqual(['nest-egg：空闲了 1 小时 40 分，自动保温续了 1 次（约 $0.03），但这次还是没读到缓存，没省下来'])
  expect(toasts).toEqual(['这次请求写入了 110k token 缓存，比平时贵：前面的内容变了，比如重载过插件、换了工具或设置'])
})

test('没续过、过期后回来：写入很多的提醒照旧说是过期', async ($, on) => {
  const { calls, logs, toasts, fs, talk, pass } = await session($, on, { saved: { settings: { keepTimes: 0 } } })

  await pass(100)
  fs.append(MAIN, missed(100))
  await talk('t2', 40_000, 110_000)
  expect(calls).toEqual([])
  expect(logs).toEqual([])
  // 过期前 30 秒先弹过一次
  expect(toasts).toHaveLength(2)
  expect(toasts[0]).toContain('缓存还有 30 秒过期')
  expect(toasts[1]).toMatch(/离上一次请求 1 小时 40 分.*过期了/)
})

test('不该续的时候不续，写明原因；都正常了就续', SLOW, async ($, on) => {
  const { state, calls, clock, push, talk } = await session($, on)
  let n = 1
  /** 发一条消息，改掉引擎的读数，再等一小时：答不续的原因 */
  const why = async (change: Partial<typeof state>, cache: Partial<Cache> = {}) => {
    await talk(`w${n++}`)
    Object.assign(state, { tokens: CTX, limits: [] }, change)
    state.cache = { ...state.cache, ...cache }
    await push()
    const s = await status($)
    await clock.advance(61 * MIN)
    return s
  }

  expect(await why({}, { ttl: '5m' })).toContain('现在不续：现在的缓存只有 5 分钟有效期')
  expect(await why({}, { recacheTokens: undefined })).toContain('现在不续：缓存已经冷了、刚压缩过对话')
  expect(calls).toEqual([])

  const limit = (percentUsed: number, hours: number): Partial<typeof state> => ({
    limits: [{ kind: 'five_hour', percentUsed, resetsAt: new Date(clock.now() + hours * HOUR).toISOString() }],
  })
  // 用完的那项半小时后重置了：手上的读数是旧的，到时候照样续
  expect(await why(limit(100, 0.5))).toContain('现在不续：有限额用完了')
  expect(calls).toHaveLength(1)
  expect(await why(limit(100, 24))).toContain('现在不续：有限额用完了')
  expect(calls).toHaveLength(1)
  expect(await why({ ...limit(3, 48), tokens: 199_999 })).toContain('· 这个会话下一次：')
  expect(calls).toHaveLength(2)
})

// ---- 上下文 20 万以上：先等 Claude Code 写摘要，没写才续 ----

test('上下文到 20 万，Claude Code 一直没写摘要：过期前 2 分钟才续，之后每 58 分钟一次，续满 5 次停', SLOW, async ($, on) => {
  const { calls, clock, pass, grow } = await session($, on)
  await grow(200_000)
  const d = new Date(NOW + 58 * MIN)
  const at = `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}:00`
  expect(await status($)).toContain(`· 这个会话下一次：${at} 左右；Claude Code 在那之前写了摘要就不续`)

  await pass(57)
  expect(calls).toEqual([])
  await clock.advance(10 * HOUR)
  expect(calls).toEqual([58, 116, 174, 232, 290])
})

test('不到 20 万：还是提前 5 分钟，不等摘要', async ($, on) => {
  const { calls, pass, grow } = await session($, on)
  await grow(199_999)
  expect(await status($)).not.toContain('写了摘要就不续')
  await pass(60)
  expect(calls).toEqual([55])
})

test('上下文的读数小、要重写的有 20 万：一样先等摘要', async ($, on) => {
  const { state, calls, push, pass } = await session($, on)
  state.cache = { ...state.cache, recacheTokens: 200_000 }
  await push()
  await pass(60)
  expect(calls).toEqual([58])
})

test('Claude Code 写了摘要：不续，写明原因', async ($, on) => {
  const { calls, clock, pass, grow, summarize } = await session($, on)
  await grow(250_000)
  await pass(54)
  await summarize()
  expect(await status($)).toContain('现在不续：Claude Code 已经写了摘要，你离开久了回来会直接换上，续了也用不上')
  await clock.advance(10 * MIN)
  expect(calls).toEqual([])
})

test('摘要正在写也不续；写失败了、还来得及，就马上续', async ($, on) => {
  const { calls, clock, pass, grow, summarize } = await session($, on)
  await grow(250_000)
  await pass(54)
  await summarize('fail', 4.5 * MIN)
  await clock.advance(4.4 * MIN)
  expect(calls).toEqual([])
  await clock.advance(MIN)
  expect(calls).toHaveLength(1)
  expect(calls[0]).toBeGreaterThan(58.4)
})

test('写摘要被别的插件拦下了：当没有，照样续', async ($, on) => {
  const { calls, clock, pass, grow, summarize } = await session($, on)
  await grow(250_000)
  await pass(54)
  await summarize('skip')
  await clock.advance(6 * MIN)
  expect(calls).toEqual([58])
})

test('干活时写好的摘要一直留着：再发几条消息，离开时还是不续', async ($, on) => {
  const { calls, talk, pass, grow, summarize } = await session($, on)
  await grow(330_000)
  await summarize()
  await talk('t2', 331_000)
  // 比写的时候短一点点，还是同一段对话
  await talk('t3', 320_000)
  await pass(62)
  expect(calls).toEqual([])
})

test('压缩过、清空过，原来那份摘要就不算数了：又长到 20 万，照样续', async ($, on) => {
  const { calls, talk, pass, grow, summarize } = await session($, on)
  await grow(330_000)
  await summarize()
  await grow(40_000)
  await talk('t2', 40_000)
  await grow(250_000)
  await talk('t3', 250_000)
  await pass(62)
  expect(calls).toHaveLength(1)
})

test('压缩成了，摘要就用掉了：压缩后没短多少，也照样续', async ($, on) => {
  const { calls, talk, pass, grow, summarize } = await session($, on)
  await grow(220_000)
  await summarize()
  await summarize('ok', 0, { trigger: 'auto' })
  await talk('t2', 205_000)
  await pass(62)
  expect(calls).toHaveLength(1)
})

test('压缩没成、被拦下，摘要还在：不续', async ($, on) => {
  const { calls, pass, grow, summarize } = await session($, on)
  await grow(250_000)
  await summarize()
  await summarize('fail', 0, { trigger: 'auto' })
  await summarize('skip', 0, { trigger: 'manual' })
  await pass(62)
  expect(calls).toEqual([])
})

test('刚回复完就写摘要，新读数还没推来：记的也是新的大小，清空以后照样续', async ($, on) => {
  const { state, calls, talk, pass, summarize } = await session($, on)
  state.tokens = 330_000
  await summarize()
  // 清空以后读回来的，比上一次的读数（15 万）没短多少
  await talk('t2', 140_000)
  await pass(62)
  expect(calls).toHaveLength(1)
})

test('设置里关了闲置压缩：回来不会换上摘要，有摘要也照样续', async ($, on) => {
  const { calls, pass, grow, summarize } = await session($, on, { settings: { idleCompaction: false } })
  await grow(330_000)
  await summarize()
  await pass(62)
  expect(calls).toEqual([58])
})

test('窗口小，16 万就写好了摘要：不到 20 万，回来不会换上，照样提前 5 分钟续', async ($, on) => {
  const { calls, pass, grow, summarize } = await session($, on)
  await grow(160_000)
  await summarize()
  expect(await status($)).not.toContain('写了摘要')
  await pass(62)
  expect(calls).toEqual([55])
})

test('不到 20 万时写好的摘要，后来对话涨到了 20 万：算数，不续', async ($, on) => {
  const { calls, talk, pass, grow, summarize } = await session($, on)
  await grow(190_000)
  await summarize()
  await talk('t2', 200_000)
  await grow(200_000)
  await pass(62)
  expect(calls).toEqual([])
})

test('子代理的摘要、平常的压缩，都不算主对话有摘要', async ($, on) => {
  const { calls, clock, pass, grow, summarize } = await session($, on)
  await grow(250_000)
  await pass(54)
  await summarize('ok', 0, { trigger: 'auto' })
  await summarize('ok', 0, { agentId: 'a1' })
  await clock.advance(6 * MIN)
  expect(calls).toEqual([58])
})

test('子代理自己压缩了，主对话的摘要还在：不续', async ($, on) => {
  const { calls, pass, grow, summarize } = await session($, on)
  await grow(250_000)
  await summarize()
  await summarize('ok', 0, { agentId: 'a1', trigger: 'auto' })
  await pass(62)
  expect(calls).toEqual([])
})

test('续过以后它才写摘要：从这时起不再续', SLOW, async ($, on) => {
  const { calls, clock, pass, grow, summarize } = await session($, on)
  await grow(250_000)
  await pass(70)
  expect(calls).toEqual([58])
  await summarize()
  await clock.advance(2 * HOUR)
  expect(calls).toEqual([58])
})

test('别的会话把额度用完了：这边跟着知道，不续', async ($, on) => {
  const { calls, clock, pass, saved } = await session($, on)
  const at = clock.now()
  saved.set('limits', { at, list: [{ kind: 'five_hour', percent: 100, resetsAt: at + 3 * HOUR }] })
  await clock.advance(30_000)
  expect(await status($)).toContain('现在不续：有限额用完了')
  await pass(61)
  expect(calls).toEqual([])
})

test('刚打开、还没发过消息：不知道缓存从什么时候算，不续', async ($, on) => {
  const calls: number[] = []
  const clock = mock.clock(on, { now: NOW })
  store(on, { settings: { keepEpoch: 0, keepTimes: 5 } })
  files(on, { [MAIN]: TURN_1 })
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      context: { tokens: CTX, window: 1_000_000, percent: 15 },
      rateLimits: [],
      promptCache: { isWarm: true, expiresAt: NOW + HOUR, ttl: '1h', recacheTokens: CTX },
    } as never,
  }))
  on('model.complete', () => {
    calls.push(clock.now())
    throw new Error('nothing to fork')
  })
  await begin($)
  await clock.advance(61 * MIN)

  expect(calls).toEqual([])
  expect(await status($)).toContain('或者会话刚打开；你发下一条消息后开始算')
})

test('发的请求照着上一次：强度写明是那次的，最多等 30 秒，只要 16 个 token', async ($, on) => {
  const { state, asks, talk, pass } = await session($, on)

  // 闲着的时候换了强度：照默认发会用新的，那就读不到缓存
  await pass(10)
  state.effort = 'low'
  await pass(46)
  expect(asks).toEqual([{ effort: 'high', timeoutMs: 30_000, maxTokens: 16, model: '' }])

  await talk('t2')
  await pass(56)
  expect(asks[1]).toMatchObject({ effort: 'low' })

  // 模型不分强度、或者不是那五档：不写
  state.effort = undefined
  await talk('t3')
  await pass(56)
  expect(asks[2]).toMatchObject({ effort: undefined })
})

test('闲着的时候换了模型：缓存是旧模型的，不续；在新模型上发过消息再续', async ($, on) => {
  const { state, calls, clock, talk, pass } = await session($, on)

  await pass(10)
  state.model = 'claude-sonnet-5-6'
  await clock.advance(46 * MIN)
  expect(calls).toEqual([])
  expect(await status($)).toContain('现在不续：换过模型，缓存是旧模型的')
  // 又换回来了：还赶得上
  state.model = 'claude-opus-5-6'
  await clock.advance(MIN)
  expect(calls).toHaveLength(1)

  state.model = 'claude-sonnet-5-6'
  await talk('t2')
  await pass(56)
  expect(calls).toHaveLength(2)
})

test('续过以后压缩了对话：续的是旧内容，不再当它热着', SLOW, async ($, on) => {
  const { state, calls, clock, push, pass } = await session($, on)

  await pass(57)
  expect(calls).toEqual([55])
  state.cache = { ...state.cache, recacheTokens: undefined }
  await push()
  await clock.advance(5 * MIN)
  expect(await bandLine($)).toContain('缓存 冷')
  await clock.advance(120 * MIN)
  expect(calls).toEqual([55])
})

test('电脑睡过头：醒来时已经过期、或者只剩几秒，不发；没过期就赶上续', async ($, on) => {
  const { state, calls, clock, talk, pass } = await session($, on)

  await pass(20)
  state.skew += 45 * MIN
  await clock.advance(5 * MIN)
  expect(calls).toEqual([])
  expect(await status($)).toContain('现在不续：缓存已经冷了')

  await talk('t2')
  await pass(20)
  state.skew += 40 * MIN - 25_000
  await clock.advance(5 * MIN)
  expect(calls).toEqual([])

  await talk('t3')
  await pass(20)
  state.skew += 38 * MIN
  await clock.advance(MIN)
  expect(calls).toHaveLength(1)
})

test('没读到缓存：等于重写了一遍，这个会话停下；敲"开"再试', SLOW, async ($, on) => {
  const { calls, logs, talk, pass } = await session($, on, { answers: [{ read: 40_000 }, HIT] })

  await pass(120)
  expect(calls).toEqual([55])
  expect(logs).toEqual([
    'nest-egg：自动保温没读到缓存，等于把对话重写了一遍（约 $0.89）；这个会话先不再自动续，要再试敲 /nest-egg 保温 自动 开',
  ])
  // 重写是保温花的钱，回来时读到了也不算省
  await talk('t2')
  expect(logs).toHaveLength(1)
  expect(await status($)).toContain('现在不续：上次续的时候没读到缓存')
  await pass(61)
  expect(calls).toEqual([55])

  await talk('t3')
  expect(await status($, '开')).toContain('· 这个会话下一次：')
  await pass(56)
  expect(calls).toHaveLength(2)
})

test('没发成：隔一分钟再试，成了接着数', async ($, on) => {
  const { calls, clock, pass } = await session($, on, { answers: [{ status: 529 }, { status: 529 }, HIT] })

  await pass(55.5)
  expect(await status($)).toContain('· 上一次没发成：接口报错 529（overloaded）')
  await clock.advance(4 * MIN)
  expect(calls).toEqual([55, 56, 57])
  expect(await status($)).not.toContain('没发成')
  expect(await bandLine($)).toContain('（续 1/5）')
})

test('发出去一直没有回应：等 30 秒算没发成，再试', async ($, on) => {
  const { calls, clock, pass } = await session($, on, { answers: ['silent', HIT] })

  await pass(55.6)
  expect(calls).toEqual([55])
  expect(await status($)).toContain('· 上一次没发成：30 秒没有回应')
  await clock.advance(MIN)
  expect(calls).toEqual([55, 56])
  expect(await bandLine($)).toContain('（续 1/5）')
})

test('一直没发成：来不及了就算了，不在过期以后发', async ($, on) => {
  const busy: Answer = { status: 529 }
  const { calls, pass } = await session($, on, { answers: [busy, busy, busy, busy, busy, busy, busy] })

  await pass(120)
  expect(calls).toEqual([55, 56, 57])
})

test('引擎不让发：这段空闲不再试，下一段再说', async ($, on) => {
  const { calls, clock, talk, pass } = await session($, on, { answers: [{ refuse: 'nothing to fork' }, HIT] })

  await pass(57)
  expect(calls).toEqual([55])
  expect(await status($)).toMatch(/现在不续：引擎不让发；你发下一条消息后再试\n· 上一次没发成：/)
  await clock.advance(30 * MIN)
  expect(calls).toEqual([55])
  await talk('t2')
  await pass(56)
  expect(calls).toHaveLength(2)
  expect(await status($)).not.toContain('没发成')
})

test('续的时候你正好回来了：不算进新的这段', async ($, on) => {
  const { calls, clock, saved, talk, pass } = await session($, on, { answers: [{ read: CTX, late: 5000 }, HIT] })

  await pass(55)
  await clock.advance(1000)
  expect(calls).toEqual([55])
  await talk('t2')
  await clock.advance(10_000)
  expect(await status($)).not.toContain('这段空闲已经续了')
  expect(await bandLine($)).not.toContain('续')
  expect(saved.get('keepTotal')).toBeUndefined()
})

test('续的时候你正好回来了，那次又没发成：不算到新的这段头上', async ($, on) => {
  const { calls, clock, talk, pass } = await session($, on, { answers: ['silent', HIT] })

  await pass(55)
  await clock.advance(1000)
  expect(calls).toEqual([55])
  await talk('t2')
  await clock.advance(MIN)
  expect(await status($)).not.toContain('没发成')
  await clock.advance(55 * MIN)
  expect(calls).toHaveLength(2)
})

test('别的会话关掉了：发之前看到，不发', async ($, on) => {
  const { calls, saved, clock, pass } = await session($, on)

  await pass(30)
  saved.set('settings', { keepTimes: 0 })
  await clock.advance(40 * MIN)
  expect(calls).toEqual([])
  expect(await status($)).toBe('自动保温：关（所有会话）。打开：/nest-egg 保温 自动 开')
})

test('续过以后把次数改少、关掉：马上按新的来', async ($, on) => {
  const { calls, clock, pass } = await session($, on)

  await pass(111)
  expect(calls).toEqual([55, 110])
  expect(await status($, '1')).toContain('现在不续：这段空闲已经续满了')
  expect(await bandLine($)).toContain('（续 2/2）')
  await status($, '关')
  expect(await bandLine($)).not.toContain('续')
  await clock.advance(60 * MIN)
  expect(calls).toHaveLength(2)
})

test('/nest-egg 保温 自动：看情况、改次数、关、开；对所有会话生效', async ($, on) => {
  const { saved } = await session($, on)
  const d = new Date(NOW + 55 * MIN)
  const at = `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}:00`

  expect((await status($)).split('\n')).toEqual([
    '自动保温：开。你不在时，缓存快过期就自己续，最多连着续 5 次（能撑 5 小时 35 分）；你一发消息就从头数',
    `· 这个会话下一次：${at} 左右`,
    '· 预计复用 150k token。按标准价，读缓存约 $0.03，全部重写约 $1.20',
    '· 改次数：/nest-egg 保温 自动 3；关掉：/nest-egg 保温 自动 关。对所有会话生效；只改这一个会话的，在设置面板里选',
  ])
  expect(await status($, '3')).toContain('最多连着续 3 次（能撑 3 小时 45 分）')
  expect(saved.get('settings')).toMatchObject({ keepTimes: 3 })
  expect(await status($, '关')).toContain('自动保温：关')
  expect(saved.get('settings')).toMatchObject({ keepTimes: 0 })
  expect(await status($, 'on')).toContain('最多连着续 5 次')
  expect(await status($, '8次')).toContain('最多连着续 8 次')
  expect(await status($, '开')).toContain('最多连着续 8 次')

  expect(await status($, '99')).toBe('次数要在 1 到 24 之间')
  expect(await status($, '多一点')).toMatch(/^没看懂。\n自动保温：开/)
  expect(saved.get('settings')).toMatchObject({ keepTimes: 8 })
})

test('设置面板里写着这个会话的情况，跟着变；改次数就重新来过，关掉就没有', async ($, on) => {
  const { clock, saved, queue, pass } = await session($, on, { answers: [HIT, { read: 0 }] })
  const ui = await mountPanel($)
  // 自动保温是最后一组：它的说明后面、最后那行"对所有会话生效"前面
  const lines = async () => {
    const texts = (await ui.findAll({ type: 'Text' })).map(x => x.text)
    return texts.slice(texts.indexOf('只改这一个会话，别的不变') + 1, -1)
  }
  const d = new Date(NOW + 55 * MIN)
  expect(await lines()).toEqual([
    `这个会话下一次：${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}:00 左右`,
    '预计复用 150k token。按标准价，读缓存约 $0.03，全部重写约 $1.20',
  ])

  // 你发消息：回复时写"正在回复"，回复完又写下一次
  await $.turn.start({ turnId: 't2', text: 'hi' })
  queue.push(stepUsage(10, 10, CTX, 500))
  await step($, 't2', 0)
  expect(await lines()).toEqual(['这个会话现在不续：正在回复，这一轮结束后开始算'])
  await complete($, 't2')
  await clock.advance(300)
  expect((await lines())[0]).toMatch(/^这个会话下一次：/)

  // 续了一次：写花了多少，和所有会话的总数
  await pass(56)
  expect((await lines())[0]).toBe('这段空闲已经续了 1/5 次，约 $0.03')
  expect((await lines()).at(-1)).toMatch(/^所有会话从 .+ 起：续了 1 次，约 \$0\.03；还没有省下来的（按模型标准 API 价格估算）$/)

  // 没读到缓存，停了；换个次数就再试
  await clock.advance(55 * MIN)
  expect((await lines()).join()).toContain('现在不续：上次续的时候没读到缓存')
  await ui.select({ key: 'keep', value: '8' })
  expect((await lines()).join()).toContain('这个会话下一次：')
  expect(saved.get('settings')).toMatchObject({ keepTimes: 8 })

  await ui.select({ key: 'keep', value: 'off' })
  expect(await lines()).toEqual([])
  await ui.unmount()
})

test('在面板里给这个会话单独选次数：续满自己的就停，横栏也按它写；能再改、能关、能改回跟所有会话一样', async ($, on) => {
  const { calls, clock, saved, talk, pass } = await session($, on)
  const ui = await mountPanel($)
  const pick = (value: string) => ui.select({ key: 'keep-here', value })
  const texts = async () => (await ui.findAll({ type: 'Text' })).map(x => x.text)

  await pick('1')
  expect(countsIn(saved)).toEqual([5, { [SESSION]: 1 }])
  await pass(56)
  expect(calls).toEqual([55])
  expect(await bandLine($)).toContain('（续 1/1）')
  // 第 115 分钟过期：只让续 1 次，到了该续的时候就不续了
  await clock.advance(56 * MIN)
  expect(calls).toEqual([55])
  expect(await texts()).toContain('这个会话现在不续：这段空闲已经续满了，你发消息后从头数')

  // 改成 3 次，还赶得上
  await pick('3')
  await clock.advance(MIN)
  expect(calls).toHaveLength(2)
  expect(await bandLine($)).toContain('（续 2/3）')

  await pick('off')
  expect(countsIn(saved)).toEqual([5, { [SESSION]: 0 }])
  expect(await texts()).toContain('这个会话现在不续：单独关掉了')
  expect(await bandLine($)).not.toContain('续')
  await clock.advance(56 * MIN)
  // 你发了消息，这个会话还是关着
  await talk('t2')
  await pass(61)
  expect(calls).toHaveLength(2)

  await pick('same')
  expect(countsIn(saved)).toEqual([5, {}])
  await talk('t3')
  await pass(56)
  expect(calls).toHaveLength(3)
  expect(await bandLine($)).toContain('（续 1/5）')
  await ui.unmount()
})

test('所有会话都关着，只给这个会话设了次数：照样续，看情况时写明是单独设的', async ($, on) => {
  const { calls, pass } = await session($, on, {
    saved: { settings: { keepTimes: 0, keepTimesBySession: { [SESSION]: 2 } } },
  })
  const lines = (await status($)).split('\n')

  expect(lines).toHaveLength(4)
  expect(lines[0]).toContain('仍有 1 个会话单独开启')
  expect(lines[1]).toBe('· 这个会话单独设了：最多连着续 2 次（能撑 2 小时 50 分）')
  expect(lines[2]).toMatch(/^· 这个会话下一次：/)
  await pass(56)
  expect(calls).toEqual([55])
  expect(await bandLine($)).toContain('（续 1/2）')
})

test('用命令改的是所有会话的次数，单独设过的还按自己的；敲"关"，这个会话也跟着关', async ($, on) => {
  const { saved } = await session($, on, { saved: { settings: { keepTimesBySession: { s0: 0, [SESSION]: 8 } } } })

  const lines = (await status($, '3')).split('\n')
  expect(lines[0]).toContain('最多连着续 3 次')
  expect(lines[1]).toBe('· 这个会话单独设了：最多连着续 8 次（能撑 8 小时 20 分）')
  await status($, '开')
  expect(countsIn(saved)).toEqual([3, { s0: 0, [SESSION]: 8 }])

  expect(await status($, '关')).toBe('自动保温：关（所有会话）。打开：/nest-egg 保温 自动 开')
  expect(countsIn(saved)).toEqual([0, { s0: 0 }])
})

test('单独关掉的会话重新打开：还是关着；改次数打不开它，"开"可以', async ($, on) => {
  const { calls, clock, saved, pass } = await session($, on, {
    saved: { settings: { keepTimesBySession: { s0: 8, [SESSION]: 0 } } },
  })

  await pass(56)
  expect(calls).toEqual([])
  expect(await status($, '3')).toContain('· 这个会话现在不续：单独关掉了')
  await clock.advance(MIN)
  expect(calls).toEqual([])

  expect(await status($, '开')).toContain('· 这个会话下一次：')
  expect(countsIn(saved)).toEqual([3, { s0: 8 }])
  await clock.advance(MIN)
  expect(calls).toHaveLength(1)
})

test('单独设的是别的会话：这个会话按所有会话的来', async ($, on) => {
  const { calls, pass } = await session($, on, { saved: { settings: { keepTimesBySession: { s0: 0, s2: 1 } } } })

  await pass(56)
  expect(calls).toEqual([55])
  expect(await bandLine($)).toContain('（续 1/5）')
})

test('没读到缓存停了的：给这个会话另选一个次数，就再试', async ($, on) => {
  const { calls, clock, pass } = await session($, on, { answers: [{ read: 0 }, HIT] })
  const ui = await mountPanel($)

  await pass(56)
  await clock.advance(55 * MIN)
  expect(calls).toEqual([55])
  await ui.select({ key: 'keep-here', value: '8' })
  await clock.advance(MIN)
  expect(calls).toHaveLength(2)
  await ui.unmount()
})

test('英文：自动保温的每句话都是英文', () => {
  const w = en.auto
  const all = [
    w.log(w.back('2h', 2, '$0.06', '150k', '$1.17')),
    w.lost('2h', 1, '$0.03'),
    w.missed('$0.89'),
    w.on(5, '5h 35m'),
    w.off,
    w.own(3, '3h 45m'),
    w.kept(1, 5, '$0.03'),
    w.next('14:30:00'),
    w.nextUnlessSummary('14:30:00'),
    ...Object.values(w.why).map(x => w.notNow(x)),
    w.lastError(w.timedOut(30)),
    w.total(12, 22, 3, '$0.09', 1, '$1.17'),
    w.total(12, 22, 3, '$0.09', 0, '$0'),
    w.help,
    w.unknown,
    w.range(1, 24),
    en.band.renewed(1, 5),
  ]
  expect(all.filter(x => /[\u3400-\u9fff\u3000-\u303f\uff00-\uffef]/.test(x))).toEqual([])
  expect(w.total(12, 22, 1, '$0.03', 1, '$1.17')).toBe(
    'All sessions since Dec 22: renewed 1 time, about $0.03. The cache was still warm on 1 return, which saved up to about $1.17 (estimated at standard API prices)',
  )
})
