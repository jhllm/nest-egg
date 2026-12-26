// 横栏上的自动压缩提示：什么时候写什么、什么颜色，压缩过以后怎么写，挤的时候谁让谁
import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { compactHint } from '../hooks/autocompact'
import type { Hint } from '../hooks/autocompact'
import { fit, lineOf } from '../hooks/band'
import { widthOf } from '../hooks/format'
import type { CompactData } from '../hooks/ledger'
import type { Parts } from '../types'
import {
  compaction,
  engine,
  hourAt,
  lines,
  MAIN,
  mountBand,
  NOW,
  prompt,
  ready,
  reply,
  start,
  step,
  stepUsage,
  store,
  toolResult,
  text,
  tool,
  TURN_1,
  usage,
} from './helpers'
import type { Engine } from './helpers'

const MINUTE = 60_000
const HOUR = 60 * MINUTE

/** 引擎答的：上下文按 40 万算，到 36.7 万就压缩 */
const says = (tokens = 100_000, breakdown: object = {}) => ({
  tokens,
  window: 1_000_000,
  breakdown: { rawMaxTokens: 400_000, autoCompactThreshold: 367_000, autocompactSource: 'experiment', ...breakdown },
})

/** 横栏上自动压缩那一项：写着什么、什么颜色；没有就是 null */
const hintOf = async ($: Engine, isWorking = false) => {
  const ui = await mountBand($, 160, isWorking)
  const found = (await ui.findAll({ type: 'Text' })).find(x => /压缩|compact/i.test(x.text))
  await ui.unmount()
  return found === undefined ? null : `${found.text}（${found.props.dimColor === true ? 'dim' : found.props.color}）`
}

const lineText = async ($: Engine) => {
  const ui = await mountBand($)
  const texts = (await ui.findAll({ type: 'Text' })).map(x => x.text)
  await ui.unmount()
  return texts.join('')
}

/** 引擎推来读数：缓存有效期多长 */
const measure = ($: Engine, tokens: number, ttl: '1h' | '5m' = '1h') =>
  $.session.measure({
    context: { tokens, window: 1_000_000 },
    rateLimits: [],
    promptCache: { isWarm: true, expiresAt: NOW + 50 * MINUTE, ttl, recacheTokens: tokens },
    changed: ['context'],
  })

// ---- 什么时候写什么 ----

type Options = Parameters<typeof compactHint>[1]
const ago = (minutes: number) => NOW - minutes * MINUTE
const auto = (isFresh: boolean, at = ago(19)) => ({ at, isAuto: true, isFresh })
const AT = hourAt(-19 * MINUTE)
const OTHER_DAY = new Date(ago(3 * 24 * 60))
const DATE = `${OTHER_DAY.getMonth() + 1}月${OTHER_DAY.getDate()}日`

const hint = (c: Partial<CompactData>, o: Partial<Options> = {}, hides: Parts['band'][] = []) => {
  const h = compactHint(
    { line: 367_000, used: 100_000, sentAt: ago(12), endedAt: ago(10), last: null, ...c },
    { summaryAt: null, at: NOW, isWorking: false, ...o },
    hides,
  )
  return h === null ? null : `${h.text}（${h.tone}）`
}

for (const [what, c, o, expected] of [
  ['离压缩线还远，不写', { used: 322_900 }, {}, null],
  ['剩下不到 12%，写还差多少', { used: 323_000 }, {}, '离自动压缩 44k（warning）'],
  ['差一点点，不写成 0', { used: 366_999 }, {}, '离自动压缩 1k（warning）'],
  ['到了线，没在回复', { used: 367_000 }, {}, '发消息会先压缩（warning）'],
  ['到了线，正在回复', { used: 380_000 }, { isWorking: true }, '马上自动压缩（warning）'],
  ['关了自动压缩、不知道线在哪', { line: 0, used: 390_000 }, {}, null],
  ['刚压缩过，还不知道多大', { used: null }, {}, null],
  ['趁你不在写的摘要，请求发出不到一小时', { used: 250_000, sentAt: ago(59), endedAt: ago(57) }, { summaryAt: ago(3) }, '闲满 1 小时会压缩（dim）'],
  ['趁你不在写的摘要，请求发出满一小时了，回完还没满', { used: 250_000, sentAt: ago(60), endedAt: ago(57) }, { summaryAt: ago(3) }, '发消息会先压缩（warning）'],
  ['早写好的摘要，请求发出满一小时了，回完还没满', { used: 250_000, sentAt: ago(70), endedAt: ago(59) }, { summaryAt: ago(65) }, '闲满 1 小时会压缩（dim）'],
  ['一回完就写的摘要，也从回完算', { used: 250_000, sentAt: ago(70), endedAt: ago(59) }, { summaryAt: ago(58.9) }, '闲满 1 小时会压缩（dim）'],
  ['早写好的摘要，回完满一小时', { used: 250_000, sentAt: ago(70), endedAt: ago(60) }, { summaryAt: ago(65) }, '发消息会先压缩（warning）'],
  ['不知道摘要几点写的，从回完算', { used: 250_000, sentAt: ago(70), endedAt: ago(59) }, { summaryAt: 0 }, '闲满 1 小时会压缩（dim）'],
  ['趁你不在写的，不知道请求几点发出，从回完算', { used: 250_000, sentAt: null, endedAt: ago(60) }, { summaryAt: ago(3) }, '发消息会先压缩（warning）'],
  ['有摘要，也快到线了，闲着不到一小时', { used: 340_000, endedAt: ago(59) }, { summaryAt: ago(59) }, '离自动压缩 27k（warning）'],
  ['有摘要，也快到线了，闲满一小时', { used: 340_000, endedAt: ago(60) }, { summaryAt: ago(60) }, '发消息会先压缩（warning）'],
  ['有摘要，正在回复', { used: 250_000, endedAt: ago(90) }, { summaryAt: ago(90), isWorking: true }, null],
  ['没有摘要，闲多久都不压缩', { used: 250_000, endedAt: ago(600) }, {}, null],
  ['有摘要，不知道上次几点回完', { used: 250_000, endedAt: null }, { summaryAt: ago(5) }, null],
  ['刚自动压缩过，头一轮标黄', { last: auto(true) }, {}, `${AT} 自动压缩过（warning）`],
  ['你又发过消息，变灰', { last: auto(false) }, {}, `${AT} 自动压缩过（dim）`],
  ['你敲 /compact 压缩的，不标黄', { last: { ...auto(true), isAuto: false } }, {}, `${AT} 压缩过（dim）`],
  ['不是今天的，写哪天', { last: auto(false, OTHER_DAY.getTime()) }, {}, `${DATE} 自动压缩过（dim）`],
  ['快到线了，不写上次的', { used: 340_000, last: auto(true) }, {}, '离自动压缩 27k（warning）'],
  ['还不知道现在几点，不写上次的', { last: auto(true) }, { at: 0 }, null],
] as const) {
  test(`自动压缩提示：${what}`, () => {
    expect(hint(c, o)).toBe(expected)
  })
}

test('自动压缩提示：两项各关各的；关了"还差多少"，快到线时也写上次的', () => {
  const c = { used: 340_000, last: auto(false) }
  expect(hint(c, {}, ['compact'])).toBe(`${AT} 自动压缩过（dim）`)
  expect(hint(c, {}, ['compacted'])).toBe('离自动压缩 27k（warning）')
  expect(hint({ ...c, used: 100_000 }, {}, ['compacted'])).toBeNull()
  expect(hint(c, {}, ['compact', 'compacted'])).toBeNull()
})

// ---- 接上记录文件和引擎 ----

/** 打开第一轮已经结束的会话，之后一次次发请求：先写进记录文件，再结束请求、等记录读完 */
const session = async ($: Engine, on: On, context: object, before?: () => void) => {
  const queue = engine(on)
  on('session.compact', () => ({ messages: [{ role: 'user', text: '摘要', toolUses: [] }] }))
  const { clock, fs } = await ready($, on, { [MAIN]: TURN_1 }, before, context)
  let n = 0
  /** 一次请求，回完以后上下文有 total 这么大；说了 ask 就是你新发的一条消息 */
  const request = async (sec: number, total: number, ask?: string) => {
    n += 1
    const u = usage(2, 100, total - 102, 0)
    const rows = ask === undefined ? [] : [prompt(`q${n}`, ask, sec - 1)]
    fs.append(MAIN, lines(...rows, reply(`x${n}`, `rx${n}`, tool, u, { sec })))
    queue.push(stepUsage(2, 100, total - 102, 0))
    await step($, `t${n}`, 0)
    await clock.advance(300)
  }
  const compactNow = (trigger: 'precompute' | 'auto' | 'manual', input: object = {}) =>
    $.session.compact({ trigger, messages: [{ role: 'user', text: 'hi', toolUses: [] }], ...input } as never)
  return { clock, fs, request, compactNow }
}

test('横栏：快到压缩线时在最后写还差多少，压缩完马上换成几点压缩过，你再发一条就变灰', async ($, on) => {
  const { clock, fs, request, compactNow } = await session($, on, says())
  expect(await hintOf($)).toBeNull()

  await request(3000, 340_000, '接着做')
  expect(await hintOf($, true)).toBe('离自动压缩 27k（warning）')
  expect(await lineText($)).toBe('上下文 25% · 缓存 — · 本轮 1 次 · 输出 100 · 离自动压缩 27k')
  await request(3100, 367_500)
  expect(await hintOf($, true)).toBe('马上自动压缩（warning）')

  // 3300 秒是 0:55
  fs.append(MAIN, lines(...compaction(3300, 'auto', 3100)))
  await compactNow('auto')
  await clock.advance(300)
  const done = `${hourAt(-5 * MINUTE)} 自动压缩过`
  expect(await hintOf($, true)).toBe(`${done}（warning）`)
  await request(3310, 20_000)
  expect(await hintOf($)).toBe(`${done}（warning）`)
  await request(3400, 30_000, '下一件')
  expect(await hintOf($)).toBe(`${done}（dim）`)
})

// 设置里没关闲置压缩；快过期的提醒弹出来也不管
const readSettings = (on: On) => () => {
  on('settings.read', () => ({ value: {} as never }))
  on('ui.toast', () => ({ value: undefined }))
}

test('横栏：趁你不在写的摘要，那一小时从最后一次请求发出算', async ($, on) => {
  const { clock, fs, request, compactNow } = await session($, on, says(250_000), readSettings(on))
  // 第 30 秒发的话，最后一次请求是第 60 秒发的，第 100 秒回完；摘要是第 3600 秒写的
  await request(31, 240_000, '接着做')
  fs.append(MAIN, lines(toolResult('t9', 60)))
  await request(100, 250_000)
  await measure($, 250_000)
  expect(await hintOf($)).toBeNull()
  await compactNow('precompute')
  expect(await hintOf($)).toBe('闲满 1 小时会压缩（dim）')
  await clock.advance(58_000)
  expect(await hintOf($)).toBe('闲满 1 小时会压缩（dim）')
  await clock.advance(3000)
  expect(await hintOf($)).toBe('发消息会先压缩（warning）')

  // 5 分钟的缓存，有摘要也不换
  await measure($, 250_000, '5m')
  expect(await hintOf($)).toBeNull()
})

test('横栏：一回完就写好的摘要，那一小时从回完算', async ($, on) => {
  const { clock, fs, request, compactNow } = await session($, on, says(250_000), readSettings(on))
  // 第 3399 秒发的话，最后一次请求是第 3500 秒发的，第 3590 秒回完，跟着就写摘要；从回完算满一小时是第 7190 秒
  await request(3400, 240_000, '接着做')
  fs.append(MAIN, lines(toolResult('t9', 3500)))
  await request(3590, 250_000)
  await measure($, 250_000)
  await compactNow('precompute')
  await clock.advance(3_588_000)
  expect(await hintOf($)).toBe('闲满 1 小时会压缩（dim）')
  // 缓存过期以后 30 秒看一次
  await clock.advance(30_000)
  expect(await hintOf($)).toBe('发消息会先压缩（warning）')
})

test('横栏：子代理压缩自己的对话，不去读记录', async ($, on) => {
  const { clock, fs, compactNow } = await session($, on, says())
  await clock.advance(1000)
  const before = fs.reads.length
  fs.append(MAIN, lines(...compaction(3300)))
  await compactNow('auto', { agentId: 'a1' })
  await clock.advance(1000)
  expect(fs.reads.slice(before)).toEqual([])
})

test('横栏：关了自动压缩的，快满了也不提示；你敲 /compact 压缩过，照样写几点', async ($, on) => {
  const { clock, fs, request, compactNow } = await session($, on, says(100_000, { autoCompactThreshold: undefined }))
  await request(3000, 390_000, '接着做')
  expect(await hintOf($)).toBeNull()

  fs.append(MAIN, lines(...compaction(3300, 'manual')))
  await compactNow('manual')
  await clock.advance(300)
  expect(await hintOf($)).toBe(`${hourAt(-5 * MINUTE)} 压缩过（dim）`)
})

test('横栏：中途关了自动压缩，"还差多少"跟着没有；再打开又有', async ($, on) => {
  const context = says()
  const { request } = await session($, on, context)
  await request(3000, 340_000, '接着做')
  expect(await hintOf($)).toBe('离自动压缩 27k（warning）')
  const line = context.breakdown.autoCompactThreshold
  Object.assign(context.breakdown, { autoCompactThreshold: undefined })
  await measure($, 340_000)
  expect(await hintOf($)).toBeNull()
  context.breakdown.autoCompactThreshold = line
  await measure($, 340_000)
  expect(await hintOf($)).toBe('离自动压缩 27k（warning）')
})

test('横栏：会话重新打开、还没发消息，压缩线也按记下的大小算', async ($, on) => {
  const reopened = says(340_000, { rawMaxTokens: 1_000_000, autoCompactThreshold: 967_000, autocompactSource: 'model-default' })
  store(on, { windows: { 'claude-opus-5-6': { size: 400_000, at: NOW } } })
  on('session.model', () => ({ value: 'claude-opus-5-6' }))
  const long = lines(prompt('p1', 'hi', 0), reply('a1', 'r1', text('ok'), usage(2, 100, 339_898, 0), { sec: 10 }))
  await ready($, on, { [MAIN]: long }, undefined, reopened)
  expect(await hintOf($)).toBe('离自动压缩 27k（warning）')
})

test('横栏：没有记录文件的会话，按实时收到的写还差多少', async ($, on) => {
  const queue = engine(on)
  const clock = mock.clock(on, { now: NOW })
  await start($, on, says())
  await clock.advance(0)
  queue.push(stepUsage(2, 100, 339_898, 0))
  await step($, 't1', 0)
  expect(await hintOf($)).toBe('离自动压缩 27k（warning）')
})

test('横栏：英文界面里几种写法都是英文', async ($, on) => {
  store(on, { settings: { lang: 'en' } })
  const { clock, fs, request, compactNow } = await session($, on, says(250_000))
  await request(2900, 250_000, 'start')
  await measure($, 250_000)
  await compactNow('precompute')
  expect(await hintOf($)).toBe('Compacts after 1h idle（dim）')
  await request(3000, 340_000, 'go')
  expect(await hintOf($)).toBe('Auto-compacts in 27k（warning）')
  await request(3100, 370_000)
  expect(await hintOf($)).toBe('Next message compacts first（warning）')
  expect(await hintOf($, true)).toBe('About to auto-compact（warning）')
  fs.append(MAIN, lines(...compaction(3300)))
  await compactNow('auto')
  await clock.advance(300)
  expect(await hintOf($)).toBe(`Auto-compacted ${hourAt(-5 * MINUTE)}（warning）`)
})

// ---- 挤的时候 ----

test('挤的时候：提示写在最后，先让位的是它前面的；灰的在进度条前头让位，标黄的一直留着', () => {
  const tokens = { input: 0, output: 70, cacheRead: 0, cacheWrite: 0 }
  const line = (hint: Hint | null, hides: readonly string[] = []) =>
    lineOf(
      {
        context: { tokens: 1, window: 2, percent: 50 },
        limits: [
          { kind: 'five_hour', percent: 42, resetsAt: NOW + HOUR },
          { kind: 'seven_day', percent: 18, resetsAt: NOW + 72 * HOUR },
        ],
        limitsAt: NOW,
        cache: null,
      },
      { requests: 2, tokens },
      NOW,
      { hint, hides },
    )
  const FIVE = ` ${hourAt(HOUR)} 重置`
  const note = '0:41 自动压缩过'
  const at = (room: number, tone: 'dim' | 'warning', key: 'compact' | 'compacted' = 'compacted') => {
    const { segs, bar } = fit(hides => line({ key, text: note, tone }, hides), room)
    return { texts: segs.map(s => s.text), bar }
  }
  const wide = (texts: string[]) => widthOf(texts.join(' · ').replaceAll(' ·  ', ' '))
  const bars = (width: number) => 2 * (width + widthOf(' '))
  const all = line(null).map(s => s.text)
  const noTurn = ['上下文 50%', '5 小时 42%', FIVE, '本周 18%', '缓存 —']

  // 都放得下：提示在最后；差一点，去掉的是它前面的"输出"
  expect(at(wide([...all, note]) + bars(6) + 0.1, 'dim')).toEqual({ texts: [...all, note], bar: 6 })
  expect(at(wide([...all, note]) + bars(4) - 0.1, 'dim')).toEqual({ texts: [...all.slice(0, -1), note], bar: 4 })
  // "本轮"、本周的重置时间也让了，正好放得下
  const tight = wide([...noTurn, note]) + bars(4)
  expect(at(tight + 0.1, 'dim')).toEqual({ texts: [...noTurn, note], bar: 4 })
  // 再差一点：灰的让位，进度条还在；标黄的留着，不画进度条。腾出来的地方都写回"本轮"
  expect(at(tight - 0.1, 'dim')).toEqual({ texts: [...noTurn, '本轮 2 次'], bar: 4 })
  for (const key of ['compact', 'compacted'] as const) {
    expect(at(tight - 0.1, 'warning', key)).toEqual({ texts: [...noTurn, '本轮 2 次', note], bar: 0 })
  }
  // 很窄：只放得下一项和标黄的；连它自己都放不下，就不写它
  expect(at(wide(['上下文 50%', note]) + 0.1, 'warning')).toEqual({ texts: ['上下文 50%', note], bar: 0 })
  expect(at(wide(['上下文 50%', note]) + 0.1, 'dim').texts).not.toContain(note)
  expect(at(widthOf(note) - 0.1, 'warning')).toEqual({ texts: ['上下文 50%'], bar: 0 })
})
