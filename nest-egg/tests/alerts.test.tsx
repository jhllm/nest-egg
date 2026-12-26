// 五种提醒：上下文、限额、缓存快过期、一次写入很多缓存、撤回消息后横栏不见了；/nest-egg 提醒 调提醒线
import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import type { Prefs } from '../types'
import {
  comeBack,
  complete,
  engine,
  lines,
  MAIN,
  NOW,
  prompt,
  ready,
  reply,
  runCommand,
  step,
  stepUsage,
  store,
  text,
  tool,
  toolResult,
  TURN_1,
  usage,
  viewers,
} from './helpers'
import type { Engine } from './helpers'

const HOUR = 3_600_000

const toasts = (on: On) => {
  const list: string[] = []
  on('ui.toast', (_, e) => {
    list.push(e.text)
    return { value: undefined }
  })
  return list
}

// 引擎每次回复后推来的读数
const measure = (
  $: Engine,
  o: {
    percent?: number
    limits?: [string, number, number][]
    cacheLeft?: number
    recache?: number
    ttl?: '5m' | '1h'
  },
) =>
  $.session.measure({
    context:
      o.percent === undefined
        ? { window: 200_000 }
        : { tokens: o.percent * 2000, window: 200_000, percent: o.percent },
    rateLimits: (o.limits ?? []).map(([kind, percentUsed, resetsAt]) => ({
      kind,
      percentUsed,
      resetsAt: new Date(resetsAt).toISOString(),
    })),
    ...(o.cacheLeft === undefined
      ? {}
      : {
          promptCache: {
            isWarm: true,
            expiresAt: NOW + o.cacheLeft,
            ttl: o.ttl ?? '5m',
            ...(o.recache === undefined ? {} : { recacheTokens: o.recache }),
          },
        }),
    changed: ['context'],
  })

// 和提醒里一样的写法：今天的写 14:30，别的日子写 1月4日 14:30
const clockOf = (ms: number) => {
  const d = new Date(ms)
  const hm = `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`
  return new Date(NOW).toDateString() === d.toDateString() ? hm : `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`
}

test('上下文：越过 85% 提醒一次；降回去（压缩后）再越过会再提醒', async ($, on) => {
  const seen = toasts(on)
  await ready($, on, { [MAIN]: TURN_1 })

  await measure($, { percent: 80 })
  expect(seen).toEqual([])
  await measure($, { percent: 86 })
  await measure($, { percent: 90 })
  expect(seen).toEqual(['上下文已用 86%：可以输入 /compact 压缩，或者开一个新会话'])

  await measure($, { percent: 20 })
  await measure($, { percent: 88 })
  expect(seen).toHaveLength(2)
  expect(seen[1]).toBe('上下文已用 88%：可以输入 /compact 压缩，或者开一个新会话')
})

// 按模型的 100 万算要到 85 万才弹，早就自动压缩了
test('上下文：按自动压缩的大小算，压缩之前就提醒', async ($, on) => {
  const seen = toasts(on)
  const context = { window: 1_000_000, breakdown: { rawMaxTokens: 400_000 } }
  await ready($, on, { [MAIN]: TURN_1 }, undefined, context)
  const push = (tokens: number) =>
    $.session.measure({
      context: { tokens, window: 1_000_000, percent: Math.round(tokens / 10_000) },
      rateLimits: [],
      changed: ['context'],
    })

  await push(330_000)
  expect(seen).toEqual([])
  await push(340_000)
  expect(seen).toEqual(['上下文已用 85%：可以输入 /compact 压缩，或者开一个新会话'])
})

test('上下文：会话重新打开时已经过了提醒线，打开就提醒，不用等第一条回复', async ($, on) => {
  const seen = toasts(on)
  store(on, { windows: { 'claude-opus-5-6': { size: 400_000, at: NOW } } })
  on('session.model', () => ({ value: 'claude-opus-5-6' }))
  await ready($, on, { [MAIN]: TURN_1 }, undefined, {
    tokens: 350_000,
    window: 1_000_000,
    breakdown: { rawMaxTokens: 1_000_000, autocompactSource: 'model-default' },
  })
  expect(seen).toEqual(['上下文已用 88%：可以输入 /compact 压缩，或者开一个新会话'])
})

test('限额：越过 90% 提醒，附重置时间；每个窗口各一次，重置后再越过会再提醒', async ($, on) => {
  const seen = toasts(on)
  await ready($, on, { [MAIN]: TURN_1 })
  const soon = NOW + HOUR
  const later = NOW + 72 * HOUR

  await measure($, {
    limits: [
      ['five_hour', 91.5, soon],
      ['seven_day', 40, later],
    ],
  })
  await measure($, {
    limits: [
      ['five_hour', 93, soon],
      ['seven_day', 95, later],
    ],
  })
  expect(seen).toEqual([`5 小时限额已用 92%，${clockOf(soon)} 重置`, `本周限额已用 95%，${clockOf(later)} 重置`])

  // 5 小时窗口重置了，又用到 90%
  await measure($, {
    limits: [
      ['five_hour', 3, soon + 5 * HOUR],
      ['seven_day', 96, later],
    ],
  })
  await measure($, {
    limits: [
      ['five_hour', 90, soon + 5 * HOUR],
      ['seven_day', 96, later],
    ],
  })
  expect(seen).toHaveLength(3)
  expect(seen[2]).toBe(`5 小时限额已用 90%，${clockOf(soon + 5 * HOUR)} 重置`)
})

// 用掉额度的那个会话已经弹过，开着的会话都弹一遍就太吵了
test('限额：跟着别的会话过了 90% 不弹，自己用了才弹，只弹一次', async ($, on) => {
  const seen = toasts(on)
  const soon = NOW + HOUR
  const theirs = (at: number, percent: number) => ({ at, list: [{ kind: 'five_hour', percent, resetsAt: soon }] })
  const saved = store(on, { limits: theirs(NOW - 1000, 91) })
  const { clock } = await ready($, on, { [MAIN]: TURN_1 })
  saved.set('limits', theirs(NOW, 92))
  await clock.advance(30_000)
  // 引擎只说了上下文
  await measure($, { percent: 20 })
  expect(seen).toEqual([])

  await measure($, { limits: [['five_hour', 93, soon]] })
  await measure($, { percent: 21 })
  await measure($, { limits: [['five_hour', 94, soon]] })
  expect(seen).toEqual([`5 小时限额已用 93%，${clockOf(soon)} 重置`])
})

test('缓存：没在回复时，离过期还剩 30 秒提醒一次，说清过期后要重新写入多少', async ($, on) => {
  const seen = toasts(on)
  const { clock } = await ready($, on, { [MAIN]: TURN_1 })

  await measure($, { cacheLeft: 45_000, recache: 123_456 })
  await clock.advance(10_000)
  expect(seen).toEqual([])

  await clock.advance(5_000)
  expect(seen).toEqual(['缓存还有 30 秒过期；过期后下一条消息要重新写入约 123k token 缓存，比现在发贵'])
  await clock.advance(20_000)
  expect(seen).toHaveLength(1)

  // 发了消息（现在是第 35 秒），缓存续到第 80 秒；这段空闲又会提醒
  await measure($, { cacheLeft: 80_000 })
  await clock.advance(55_000)
  expect(seen).toHaveLength(2)
  expect(seen[1]).toBe('缓存还有 30 秒过期；过期后下一条消息要重新写入缓存，比现在发贵')
})

type Summed = { ttl?: '5m' | '1h'; settings?: object | null; end?: string; tokens?: number }

/** 对话有 tokens 这么大，Claude Code 写摘要：写成了，或者 end 不是空的就没写成。之后离过期 45 秒，缓存有效期 ttl */
const summed = async ($: Engine, on: On, { ttl = '1h', settings = {}, end = '', tokens = 250_000 }: Summed = {}) => {
  const seen = toasts(on)
  const compaction = { end }
  on('session.compact', () => {
    if (compaction.end !== '') {
      throw new Error(compaction.end)
    }
    return { messages: [{ role: 'user', text: '摘要', toolUses: [] }] }
  })
  if (settings !== null) {
    on('settings.read', () => ({ value: settings as never }))
  }
  const { clock } = await ready($, on, { [MAIN]: TURN_1 }, undefined, { tokens, window: 1_000_000 })
  const compactNow = (trigger: 'precompute' | 'auto') =>
    $.session.compact({ trigger, messages: [{ role: 'user', text: 'hi', toolUses: [] }] } as never).catch(() => undefined)
  await compactNow('precompute')
  await measure($, { cacheLeft: 45_000, recache: tokens, ttl })
  await clock.advance(15_000)
  return { seen, clock, compactNow }
}

const TO_SUMMARY = '缓存还有 30 秒过期；过期后再发消息，前面的对话一般会换成 Claude Code 写的摘要。想接着用完整的对话，就现在发'
const TO_REWRITE = '缓存还有 30 秒过期；过期后下一条消息要重新写入约 250k token 缓存，比现在发贵'

test('缓存：Claude Code 写了摘要的，说过期后会换成摘要；压缩用掉以后，又说要重新写入多少', async ($, on) => {
  const { seen, clock, compactNow } = await summed($, on)
  expect(seen).toEqual([TO_SUMMARY])
  await clock.advance(10_000)
  expect(seen).toHaveLength(1)

  // 现在是第 25 秒
  await compactNow('auto')
  await measure($, { cacheLeft: 80_000, recache: 250_000, ttl: '1h' })
  await clock.advance(25_000)
  expect(seen).toEqual([TO_SUMMARY, TO_REWRITE])
})

test('缓存：读不到设置，当闲置压缩开着', async ($, on) => {
  const { seen } = await summed($, on, { settings: null })
  expect(seen).toEqual([TO_SUMMARY])
})

test('缓存：摘要没写成，照旧说要重新写入多少', async ($, on) => {
  const { seen } = await summed($, on, { end: 'the summary did not settle ok' })
  expect(seen).toEqual([TO_REWRITE])
})

test('缓存：关了闲置压缩的，回来不换摘要，照旧说要重新写入多少', async ($, on) => {
  const { seen } = await summed($, on, { settings: { idleCompaction: false } })
  expect(seen).toEqual([TO_REWRITE])
})

test('缓存：只有 5 分钟的，有摘要也不换，照旧说要重新写入多少', async ($, on) => {
  const { seen } = await summed($, on, { ttl: '5m' })
  expect(seen).toEqual([TO_REWRITE])
})

test('缓存：不到 20 万的，有摘要也不换，照旧说要重新写入多少', async ($, on) => {
  const { seen } = await summed($, on, { tokens: 199_999 })
  expect(seen).toEqual([TO_REWRITE.replace('250k', '200k')])
})

test('缓存：回复进行中不提醒', async ($, on) => {
  const seen = toasts(on)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  const { clock } = await ready($, on, { [MAIN]: TURN_1 })

  await $.turn.start({ turnId: 't9', text: 'go' })
  await measure($, { cacheLeft: 20_000 })
  await clock.advance(5_000)
  expect(seen).toEqual([])
})

// ---- 重写 ----

// 记录文件里的一次请求；没写时间的从上一行算
const heavyReply = (id: string, sec: number, read: number, write: number, model?: string) =>
  reply(`a-${id}`, id, tool, usage(10, 10, read, write), { sec, ...(model === undefined ? {} : { model }) })
const compacted = (sec: number) =>
  prompt(`c${sec}`, 'summary', sec, { isCompactSummary: true, isVisibleInTranscriptOnly: true })

/** 打开第一轮已经结束的会话，之后一次次发请求：先写进记录文件，再结束请求、等记录读完 */
const session = async ($: Engine, on: On, initial: Record<string, string> = { [MAIN]: TURN_1 }) => {
  const seen = toasts(on)
  const queue = engine(on)
  const { clock, fs } = await ready($, on, initial)
  let index = 0
  const request = async (turnId: string, read: number, write: number, rows: string[], agentId?: string) => {
    fs.append(MAIN, lines(...rows))
    queue.push(stepUsage(10, 10, read, write))
    await step($, turnId, index++, agentId)
    await clock.advance(300)
  }
  return { seen, clock, fs, request }
}

const wrote = (tokens: string, why: string) => `这次请求写入了 ${tokens} token 缓存，比平时贵：${why}`
const CHANGED = '前面的内容变了，比如重载过插件、换了工具或设置'

test('重写：主对话一次请求写入超过 5 万 token 缓存时提醒，每轮最多一次；子代理的不算', async ($, on) => {
  const { seen, request } = await session($, on)

  await request('t2', 0, 49_000, [prompt('p2', 'go', 70), heavyReply('r3', 71, 0, 49_000)])
  expect(seen).toEqual([])
  await request('t2', 0, 80_000, [], 'agent-1')
  expect(seen).toEqual([])
  await request('t2', 0, 90_000, [heavyReply('r4', 80, 0, 90_000)])
  await request('t2', 0, 91_000, [heavyReply('r5', 90, 0, 91_000)])
  expect(seen).toEqual([wrote('90k', CHANGED)])

  await request('t3', 0, 60_000, [prompt('p3', 'go', 100), heavyReply('r6', 101, 0, 60_000)])
  expect(seen).toEqual([wrote('90k', CHANGED), wrote('60k', CHANGED)])
})

test('重写：离上一次请求超过缓存有效期，写明隔了多久', async ($, on) => {
  const { seen, request } = await session($, on)

  // 上一次请求是第 65 秒；隔 59 分钟还没过期，隔 72 分钟过期了
  await request('t2', 0, 80_000, [prompt('p2', 'back', 65 + 59 * 60), heavyReply('r3', 65 + 60 * 60, 0, 80_000)])
  expect(seen).toEqual([wrote('80k', CHANGED)])
  const later = 65 + 59 * 60 + 72 * 60
  await request('t3', 0, 80_010, [prompt('p3', 'back', later), heavyReply('r4', later + 20, 0, 80_010)])
  expect(seen[1]).toBe(wrote('80k', '离上一次请求 1 小时 12 分，缓存过期了'))
})

test('重写：换了模型；旧内容都读到了、是新加的内容多', async ($, on) => {
  const { seen, request } = await session($, on)

  await request('t2', 0, 80_000, [prompt('p2', 'go', 70), heavyReply('r3', 71, 0, 80_000, 'claude-sonnet-5-6')])
  await request('t3', 80_000, 54_000, [
    prompt('p3', 'read it', 90),
    heavyReply('r4', 91, 80_000, 54_000, 'claude-sonnet-5-6'),
  ])
  expect(seen).toEqual([
    wrote('80k', '换了模型，缓存不能接着用'),
    wrote('54k', '新加进来的内容多，比如读了大文件'),
  ])
})

test('重写：刚压缩过对话的那一次不提醒，也不占这一轮的一次', async ($, on) => {
  const { seen, request } = await session($, on)

  await request('t2', 0, 69_000, [prompt('p2', 'go', 70), compacted(60), heavyReply('r3', 90, 0, 69_000)])
  expect(seen).toEqual([])
  await request('t2', 0, 70_000, [toolResult('t2'), heavyReply('r4', 95, 0, 70_000)])
  expect(seen).toEqual([wrote('70k', CHANGED)])
})

test('重写：压缩后第一次请求出错（用量是 0），下一次也算刚压缩过', async ($, on) => {
  const { seen, request } = await session($, on)

  await request('t2', 0, 0, [
    prompt('p2', 'go', 70),
    compacted(60),
    reply('a-r3', 'r3', text(''), usage(0, 0, 0, 0), { sec: 80 }),
  ])
  await request('t2', 0, 69_000, [heavyReply('r4', 90, 0, 69_000)])
  expect(seen).toEqual([])
})

test('重写：会话第一次请求不提醒', async ($, on) => {
  const { seen, request } = await session($, on, { [MAIN]: '' })

  await request('t1', 0, 60_000, [prompt('p1', 'hi', 0), heavyReply('r1', 5, 0, 60_000)])
  expect(seen).toEqual([])
})

test('重写：记录写得晚，过两秒再看一次；一直读不到就不提醒，不猜原因', async ($, on) => {
  const { seen, clock, fs, request } = await session($, on)

  await request('t2', 0, 80_000, [])
  expect(seen).toEqual([])
  fs.append(MAIN, lines(prompt('p2', 'go', 70), heavyReply('r3', 71, 0, 80_000)))
  await clock.advance(2000)
  expect(seen).toEqual([wrote('80k', CHANGED)])

  await request('t3', 0, 90_000, [])
  await clock.advance(60_000)
  expect(seen).toHaveLength(1)
})

// ---- 撤回 ----

const TAKEN_BACK = '横栏不见了？撤回消息时，app 会把它藏起来。先把消息发出去，再按 ⌘R，横栏就回来'

/**
 * 一个会话，刚发出 p2 这条消息；rows 是引擎记着的对话，删掉后面几行就是撤回。
 * onEnd 在引擎自己收尾这一轮的时候做
 */
const talking = async ($: Engine, on: On, onEnd: (rows: string[]) => void = () => {}) => {
  const rows = ['p1', 'a1', 'p2', 'stopped']
  const asked: string[] = []
  const seen: string[] = []
  on('ui.toast', (_, e) => {
    seen.push(`${e.text}（${e.timeoutMs} 毫秒）`)
    return { value: undefined }
  })
  on('session.messages', (_, e) => {
    asked.push(e.after ?? '最后一行')
    const at = e.after === undefined ? rows.length - (e.last ?? rows.length) : rows.indexOf(e.after) + 1
    if (e.after !== undefined && at === 0) {
      return { value: { deny: `no row ${e.after}` } } as never
    }
    return { value: rows.slice(at).map(uuid => ({ role: 'user', text: '', toolUses: [], uuid })) } as never
  })
  on('turn.complete', () => {
    onEnd(rows)
    return { text: '' }
  })
  viewers(on)
  store(on)
  const { clock } = await ready($, on, { [MAIN]: TURN_1 })
  return { rows, asked, seen, clock }
}

const stopTurn = ($: Engine, agentId?: string) =>
  $.turn.complete({
    turnId: 't2',
    answer: '',
    durationMs: 10,
    isAborted: true,
    reason: 'aborted',
    ...(agentId === undefined ? {} : { agentId }),
  })

test('撤回：消息被删掉以后，说横栏去哪了、怎么让它回来；多留一会儿，只说一次', async ($, on) => {
  const { rows, seen, clock } = await talking($, on)
  await comeBack($)

  await stopTurn($)
  rows.splice(2)
  await clock.advance(499)
  expect(seen).toEqual([])
  await clock.advance(1)
  expect(seen).toEqual([`${TAKEN_BACK}（10000 毫秒）`])
  await clock.advance(60_000)
  expect(seen).toHaveLength(1)

  // 改好再发，又撤回一次
  rows.push('p3', 'stopped-3')
  await stopTurn($)
  rows.splice(2)
  await clock.advance(500)
  expect(seen).toHaveLength(2)
})

test('撤回：app 一听说这轮结束就删，也认得出来', async ($, on) => {
  const { seen, clock } = await talking($, on, rows => rows.splice(2))
  await comeBack($)

  await stopTurn($)
  await clock.advance(500)
  expect(seen).toHaveLength(1)
})

test('撤回：删得晚一点也认得出来；第一条消息就撤回也是', async ($, on) => {
  const { rows, seen, clock } = await talking($, on)
  await comeBack($)

  await stopTurn($)
  await clock.advance(1499)
  rows.splice(2)
  await clock.advance(1)
  expect(seen).toHaveLength(1)

  rows.push('p3', 'stopped-3')
  await stopTurn($)
  await clock.advance(3999)
  rows.splice(2)
  await clock.advance(1)
  expect(seen).toHaveLength(2)

  rows.splice(0, rows.length, 'p1', 'stopped-1')
  await stopTurn($)
  rows.splice(0)
  await clock.advance(500)
  expect(seen).toHaveLength(3)
})

test('撤回：只是按停止的话消息还在，什么都不说；看三次就不看了', async ($, on) => {
  const { rows, asked, seen, clock } = await talking($, on)
  await comeBack($)

  await stopTurn($)
  await clock.advance(700)
  // 停下以后马上又发了一条
  rows.push('p3', 'a3')
  await clock.advance(60_000)
  expect(seen).toEqual([])
  expect(asked).toEqual(['最后一行', 'stopped', 'stopped', 'stopped'])
})

test('撤回：正常说完的一轮、子代理被停下，都不看', async ($, on) => {
  const { rows, asked, seen, clock } = await talking($, on)
  await comeBack($)

  await complete($, 't2')
  await stopTurn($, 'agent-1')
  // 比如说完以后，再回退到更早的一条消息
  rows.splice(2)
  await clock.advance(60_000)
  expect(asked).toEqual([])
  expect(seen).toEqual([])
})

test('撤回：没有桌面端开着、横栏本来就隐藏着、这种提醒关了，都不提醒', async ($, on) => {
  const { rows, seen, clock } = await talking($, on)
  const takeBack = async () => {
    rows.splice(0, rows.length, 'p1', 'a1', 'p2', 'stopped')
    await stopTurn($)
    rows.splice(2)
    await clock.advance(5000)
    return seen.length
  }

  await $.session.attach({ surface: 'mobile', clientId: 'phone' })
  expect(await takeBack()).toBe(0)
  await comeBack($)
  expect(await takeBack()).toBe(1)

  await runCommand($, '横栏')
  expect(await takeBack()).toBe(1)
  await runCommand($, '横栏')
  expect(await takeBack()).toBe(2)

  expect((await runCommand($, '提醒 撤回 关')).text).toBe('撤回提醒：关（所有会话）')
  expect(await takeBack()).toBe(2)
  expect((await runCommand($, '提醒 撤回 开')).text).toBe('撤回提醒：开（所有会话）')
  expect(await takeBack()).toBe(3)
})

test('/nest-egg 提醒：列出提醒线；改一种、关一种、全部关和开，记进所有会话共用的设置', async ($, on) => {
  const saved = store(on)
  const lines = () => (saved.get('settings') as Prefs).alerts
  const isTakeBackOff = () => (saved.get('settings') as Prefs).isTakeBackOff
  const seen = toasts(on)
  await ready($, on, { [MAIN]: TURN_1 })

  expect((await runCommand($, '提醒')).text).toMatch(
    /^提醒：上下文 85% · 限额 90% · 缓存 过期前 30 秒 · 重写 写入超过 50k token · 撤回 开。/,
  )

  expect((await runCommand($, '提醒 上下文 70%')).text).toBe('上下文提醒：70%（所有会话）')
  expect(lines()).toEqual({ context: 70, limit: 90, cache: 30, rewrite: 50_000 })
  await measure($, { percent: 72 })
  expect(seen).toEqual(['上下文已用 72%：可以输入 /compact 压缩，或者开一个新会话'])

  expect((await runCommand($, '提醒 重写 10万')).text).toBe('重写提醒：写入超过 100k token（所有会话）')
  expect((await runCommand($, '提醒 限额 关')).text).toBe('限额提醒：关（所有会话）')
  expect((await runCommand($, '提醒 限额 开')).text).toBe('限额提醒：90%（所有会话）')
  expect((await runCommand($, '提醒 上下文 200')).text).toBe('上下文的提醒线要在 1 到 100 之间')
  expect((await runCommand($, '提醒 别的')).text).toMatch(/^没看懂。提醒：/)
  // 这一种没有提醒线，只有开和关
  expect((await runCommand($, '提醒 撤回 80')).text).toMatch(/^没看懂。提醒：/)
  expect(isTakeBackOff()).toBe(false)

  expect((await runCommand($, '提醒 关')).text).toBe('五种提醒都关了（所有会话）')
  expect(lines()).toEqual({ context: null, limit: null, cache: null, rewrite: null })
  expect(isTakeBackOff()).toBe(true)
  expect((await runCommand($, '提醒')).text).toMatch(/^提醒：上下文 关 · 限额 关 · 缓存 关 · 重写 关 · 撤回 关。/)
  await measure($, { percent: 20 })
  await measure($, { percent: 99, limits: [['five_hour', 99, NOW + HOUR]] })
  expect(seen).toHaveLength(1)

  expect((await runCommand($, '提醒 开')).text).toBe('五种提醒都打开了，提醒线回到默认（所有会话）')
  expect(lines()).toEqual({ context: 85, limit: 90, cache: 30, rewrite: 50_000 })
  expect(isTakeBackOff()).toBe(false)
})

test('别的会话关掉的提醒：新会话一开始就不提醒', async ($, on) => {
  store(on, { settings: { alerts: { context: null, limit: 90, cache: 30, rewrite: 50_000 } } })
  const seen = toasts(on)
  await ready($, on, { [MAIN]: TURN_1 })

  await measure($, { percent: 95 })
  expect(seen).toEqual([])
})
