// 设置面板：从横栏的"设置"或 /nest-egg 设置 打开；每一项都能改，和命令改的是同一份设置。
// 每个显示的地方下面列出它的内容，一项一项开关
import { expect, mock, test } from 'claude-code/testing'

import { en } from '../hooks/en'
import { zh } from '../hooks/zh'
import type { Prefs } from '../types'
import {
  bandLine,
  begin,
  CHINESE,
  dayAt,
  files,
  hourAt,
  MAIN,
  mountBand,
  mountSettings,
  NOW,
  panes,
  ready,
  runCommand,
  settingsAt,
  settle,
  store,
  toastsOf,
  TURN_1,
} from './helpers'
import type { Panel } from './helpers'

// 精简写法有的几项，命中率关掉了
const SHORT_NO_HIT = ['✓ 请求次数', '✓ 占 5 小时限额', '✓ 占本周限额', '✓ token 总数', '+ 命中率', '✓ 子代理']

// 一个地方下面列出的几项，按钮上的字：开着的打勾，关掉的是"+"
const partsOf = async (ui: Panel, place: 'band' | 'rows' | 'foot' | 'spin'): Promise<string[]> =>
  (await ui.findAll({ type: 'Button' }))
    .filter(b => String(b.key).startsWith(`show-${place}-`))
    .map(b => String(b.props.label))

// 每一项现在选的是哪个：一排按钮里深色的那个，或者下拉的值
const chosen = async (ui: Panel): Promise<Record<string, unknown>> => {
  const out: Record<string, unknown> = {}
  for (const b of await ui.findAll({ type: 'Button' })) {
    const i = String(b.key).lastIndexOf('-')
    if (b.props.variant === 'primary') {
      out[String(b.key).slice(0, i)] = String(b.key).slice(i + 1)
    }
  }
  for (const s of await ui.findAll({ type: 'Select' })) {
    out[String(s.key)] = s.props.value
  }
  return out
}

const optionsOf = async (ui: Panel, key: string): Promise<string[]> =>
  ((await ui.find({ type: 'Select', key }))?.props.options as { label: string }[]).map(o => o.label)

const textsOf = async (ui: Panel): Promise<string[]> => (await ui.findAll({ type: 'Text' })).map(x => x.text)

const DEFAULTS = {
  band: 'line',
  foot: 'full',
  spin: 'on',
  badge: 'off',
  lang: 'auto',
  'alert-context': '85',
  'alert-limit': '90',
  'alert-cache': '30',
  'alert-rewrite': '50000',
  'alert-take-back': 'on',
  keep: '5',
  'history-scope': 'live',
  'keep-here': 'same',
}

const SHOWN = '出现 nest-egg-settings 家底设置'
const CLOSED = '关 nest-egg-settings'

test('/nest-egg 设置：打开面板，几种说法都认', async ($, on) => {
  const { log, cross } = panes(on)
  await ready($, on, { [MAIN]: TURN_1 })

  for (const word of ['设置', '面板', 'settings']) {
    expect((await runCommand($, word)).text).toBe('设置面板已打开，改了马上生效')
    cross()
  }
  expect(log).toEqual([SHOWN, SHOWN, SHOWN])
})

test('/nest-egg 设置：打不开时说原因，列出能用的命令', async ($, on) => {
  panes(on, { isPlaced: false, reason: 'no-surface' })
  await ready($, on, { [MAIN]: TURN_1 })

  expect((await runCommand($, '设置')).text).toBe(
    ['这里打不开设置面板（no-surface），用命令改：', ...zh.usage].join('\n'),
  )
})

test('横栏右边的"设置"打开面板；点叉关掉以后再点，又打开', async ($, on) => {
  const { log, cross } = panes(on)
  await ready($, on, { [MAIN]: TURN_1 })

  const ui = await mountBand($)
  expect((await ui.findAll({ type: 'Button' })).map(b => b.props.label)).toEqual(['设置', '详情'])
  for (let i = 0; i < 3; i++) {
    await ui.press({ key: 'settings' })
    cross()
  }
  await ui.unmount()
  expect(log).toEqual([SHOWN, SHOWN, SHOWN])
})

// 收起右侧栏、切到别的标签时 app 不告诉引擎，引擎以为面板还开着
test('收起右侧栏以后再点"设置"：面板重新出现，点几次都行，用命令也行', async ($, on) => {
  const { log } = panes(on)
  const { clock } = await ready($, on, { [MAIN]: TURN_1 })

  const ui = await mountBand($)
  await ui.press({ key: 'settings' })
  await settle(clock, ui.press({ key: 'settings' }))
  await settle(clock, ui.press({ key: 'settings' }))
  await ui.unmount()
  expect(log).toEqual([SHOWN, CLOSED, SHOWN, CLOSED, SHOWN])

  expect((await settle(clock, runCommand($, '设置'))).text).toBe('设置面板已打开，改了马上生效')
  expect(log.slice(5)).toEqual([CLOSED, SHOWN])
})

test('点"设置"但打不开：弹一句，不会按了没反应', async ($, on) => {
  const toasts = toastsOf(on)
  panes(on, { isPlaced: false, reason: 'no-surface' })
  await ready($, on, { [MAIN]: TURN_1 })

  const ui = await mountBand($)
  await ui.press({ key: 'settings' })
  await ui.unmount()
  expect(toasts).toEqual(['现在打不开设置面板；也可以用命令改，输入 /nest-egg 帮助 看怎么写'])
})

test('没改过设置：每一项都选着默认的，默认的那一档标出来', async ($, on) => {
  await ready($, on, { [MAIN]: TURN_1 }, () => store(on, { settings: { historyScope: 'live' } }))

  const ui = await mountSettings($)
  expect(await chosen(ui)).toEqual(DEFAULTS)
  expect(await optionsOf(ui, 'alert-context')).toEqual(['关', '50%', '60%', '70%', '80%', '85%（默认）', '90%', '95%'])
  expect(await optionsOf(ui, 'alert-cache')).toEqual(['关', '30 秒（默认）', '1 分', '2 分', '5 分'])
  expect(await optionsOf(ui, 'alert-rewrite')).toEqual(['关', '20k token', '50k token（默认）', '100k token', '200k token'])
  expect((await optionsOf(ui, 'keep')).slice(0, 5)).toEqual([
    '关',
    '1 次，能撑 1 小时 55 分',
    '2 次，能撑 2 小时 50 分',
    '3 次，能撑 3 小时 45 分',
    '5 次，能撑 5 小时 35 分（默认）',
  ])
  expect((await optionsOf(ui, 'keep-here')).slice(0, 3)).toEqual(['跟所有会话一样', '关', '1 次，能撑 1 小时 55 分'])
  await ui.unmount()
})

// 桌面 app 把 24 个字以内、没有空格的整句当成短标签，不给换行；写了 maxLines 的不算
test('说明文字窄的时候能换行，不会被切掉', async ($, on) => {
  await ready($, on, { [MAIN]: TURN_1 })

  const ui = await mountSettings($)
  const notes = (await ui.findAll({ type: 'Text' })).filter(x => x.props.dimColor === true)
  expect(notes.length).toBeGreaterThanOrEqual(11)
  expect(notes.filter(x => typeof x.props.maxLines !== 'number').map(x => x.text)).toEqual([])
  await ui.unmount()
})

test('显示那几项：一按就改，存进所有会话共用的设置，面板跟着变', async ($, on) => {
  const saved = store(on)
  const settings = () => saved.get('settings') as Prefs
  await ready($, on, { [MAIN]: TURN_1 })
  const ui = await mountSettings($)

  await ui.press({ key: 'band-detail' })
  expect(settings()).toMatchObject({ isBandHidden: false, isBandDetailed: true })
  expect(await chosen(ui)).toEqual({ ...DEFAULTS, 'history-scope': 'session', band: 'detail' })

  // 隐藏以后横栏上的"设置"也没了，说清怎么再打开；再显示时还是详细
  await ui.press({ key: 'band-off' })
  expect(settings()).toMatchObject({ isBandHidden: true, isBandDetailed: true })
  expect((await textsOf(ui)).filter(x => x.includes('/nest-egg 设置'))).toHaveLength(1)
  await ui.press({ key: 'band-line' })
  expect(settings()).toMatchObject({ isBandHidden: false, isBandDetailed: false })
  expect((await textsOf(ui)).filter(x => x.includes('/nest-egg 设置'))).toEqual([])

  await ui.press({ key: 'foot-short' })
  expect(settings()).toMatchObject({ isFootOff: false, isFootShort: true })
  await ui.press({ key: 'foot-off' })
  expect(settings()).toMatchObject({ isFootOff: true })
  expect((await chosen(ui)).foot).toBe('off')
  await ui.press({ key: 'foot-full' })
  expect(settings()).toMatchObject({ isFootOff: false, isFootShort: false })

  await ui.press({ key: 'spin-off' })
  expect(await optionsOf(ui, 'badge')).toEqual(['关', '上下文', '5 小时限额', '本周限额'])
  await ui.select({ key: 'badge', value: 'five_hour' })
  expect(settings()).toMatchObject({ isSpinOff: true, isBadgeOn: true, badgePart: 'five_hour' })
  expect(await chosen(ui)).toEqual({ ...DEFAULTS, 'history-scope': 'session', spin: 'off', badge: 'five_hour' })
  // 关了再用命令打开，写的还是刚才选的那个数
  await ui.select({ key: 'badge', value: 'off' })
  expect((await chosen(ui)).badge).toBe('off')
  await runCommand($, '标记')
  expect((await chosen(ui)).badge).toBe('five_hour')
  await ui.unmount()
})

test('每个地方的内容一项一项开关：按一下关掉，横栏马上少一项，再按又回来', async ($, on) => {
  const saved = store(on)
  await ready($, on, { [MAIN]: TURN_1 })
  const ui = await mountSettings($)
  const line = () => bandLine($)
  const all = [
    ...['✓ 上下文', '✓ 5 小时限额', '✓ 5 小时重置时间', '✓ 本周限额', '✓ 本周重置时间'],
    ...['✓ 缓存倒计时', '✓ 本轮次数', '✓ 本轮输出', '✓ 自动压缩提示', '✓ 上次压缩时间'],
  ]
  expect(await partsOf(ui, 'band')).toEqual(all)
  expect(await line()).toBe('上下文 — · 缓存 — · 本轮 2 次 · 输出 70')

  await ui.press({ key: 'show-band-cache' })
  await ui.press({ key: 'show-band-context' })
  expect(await partsOf(ui, 'band')).toEqual(['+ 上下文', ...all.slice(1, 5), '+ 缓存倒计时', ...all.slice(6)])
  expect(await line()).toBe('本轮 2 次 · 输出 70')
  // 别的地方的同名项不动
  expect((saved.get('settings') as Prefs).hides).toEqual({ band: ['context', 'cache'], rows: [], foot: [], spin: [] })

  await ui.press({ key: 'show-band-cache' })
  await ui.press({ key: 'show-band-context' })
  expect(await partsOf(ui, 'band')).toEqual(all)
  expect(await line()).toBe('上下文 — · 缓存 — · 本轮 2 次 · 输出 70')
  await ui.unmount()
})

test('两个限额的重置时间分开开关：关掉本周的，5 小时的还在；倒过来也一样', async ($, on) => {
  const HOUR = 3_600_000
  const list = [
    { kind: 'five_hour', percent: 42, resetsAt: NOW + HOUR },
    { kind: 'seven_day', percent: 18, resetsAt: NOW + 72 * HOUR },
  ]
  const saved = store(on, { limits: { at: NOW, list } })
  await ready($, on, { [MAIN]: TURN_1 })
  const ui = await mountSettings($)
  const line = async () => (await bandLine($)).split(' · ').slice(1, 3)
  const [five, week] = [` ${hourAt(HOUR)} 重置`, ` 周${'日一二三四五六'[dayAt(72 * HOUR)]}重置`]
  expect(await line()).toEqual([`5 小时 42%${five}`, `本周 18%${week}`])

  await ui.press({ key: 'show-band-seven_day_reset' })
  expect(await line()).toEqual([`5 小时 42%${five}`, '本周 18%'])
  expect((await partsOf(ui, 'band')).filter(x => x.startsWith('+'))).toEqual(['+ 本周重置时间'])

  await ui.press({ key: 'show-band-seven_day_reset' })
  await ui.press({ key: 'show-band-five_hour_reset' })
  expect(await line()).toEqual(['5 小时 42%', `本周 18%${week}`])
  expect((saved.get('settings') as Prefs).hides.band).toEqual(['five_hour_reset'])
  await ui.unmount()
})

test('连着快点好几下：一下都不丢', async ($, on) => {
  const saved = store(on)
  await ready($, on, { [MAIN]: TURN_1 })
  const ui = await mountSettings($)

  await Promise.all([
    ui.press({ key: 'show-band-context' }),
    ui.press({ key: 'show-band-cache' }),
    ui.press({ key: 'show-foot-hit' }),
    ui.press({ key: 'show-spin-chars' }),
    ui.press({ key: 'foot-short' }),
  ])
  expect(saved.get('settings')).toMatchObject({
    isFootShort: true,
    hides: { band: ['context', 'cache'], rows: [], foot: ['hit'], spin: ['chars'] },
  })
  expect(await partsOf(ui, 'foot')).toEqual(SHORT_NO_HIT)
  await ui.unmount()
})

test('只列现在用得上的几项：关着的地方不列，三行 token 选了"详细"才列，回复统计按写法列', async ($, on) => {
  await ready($, on, { [MAIN]: TURN_1 }, () => store(on))
  const ui = await mountSettings($)

  expect(await partsOf(ui, 'rows')).toEqual([])
  await ui.press({ key: 'band-detail' })
  expect(await partsOf(ui, 'rows')).toEqual(['✓ 本次 token', '✓ 本轮 token', '✓ 会话 token'])
  await ui.press({ key: 'band-off' })
  expect([...(await partsOf(ui, 'band')), ...(await partsOf(ui, 'rows'))]).toEqual([])

  expect(await partsOf(ui, 'foot')).toEqual([
    ...['✓ 请求次数', '✓ 用时', '✓ 占 5 小时限额', '✓ 占本周限额', '✓ 输入', '✓ 输出'],
    ...['✓ 缓存读取', '✓ 缓存写入', '✓ 命中率', '✓ 上下文', '✓ 模型', '✓ 子代理'],
  ])
  // 关掉的项，换了写法也还关着
  await ui.press({ key: 'show-foot-hit' })
  await ui.press({ key: 'foot-short' })
  expect(await partsOf(ui, 'foot')).toEqual(SHORT_NO_HIT)
  await ui.press({ key: 'foot-off' })
  expect(await partsOf(ui, 'foot')).toEqual([])

  expect(await partsOf(ui, 'spin')).toEqual(['✓ 请求次数', '✓ 输出', '✓ 上下文', '✓ 在做什么', '✓ 已收字数'])
  await ui.press({ key: 'spin-off' })
  expect(await partsOf(ui, 'spin')).toEqual([])
  await ui.unmount()
})

test('存着的设置里有不认识的项：丢掉，认识的照旧', async ($, on) => {
  await ready($, on, { [MAIN]: TURN_1 }, () =>
    store(on, { settings: { hides: { band: ['cache', 'nope', 3], foot: 'hit' }, isBadgeOn: true, badgePart: 'what' } }),
  )
  const ui = await mountSettings($)
  const off = async (place: 'band' | 'foot') => (await partsOf(ui, place)).filter(x => x.startsWith('+'))

  expect(await off('band')).toEqual(['+ 缓存倒计时'])
  expect(await off('foot')).toEqual([])
  expect((await chosen(ui)).badge).toBe('context')
  await ui.unmount()
})

test('提醒和自动保温：选一档就改，别的不动；提醒马上按新的来', async ($, on) => {
  const saved = store(on)
  const toasts: string[] = []
  on('ui.toast', (_, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  await ready($, on, { [MAIN]: TURN_1 })
  const ui = await mountSettings($)

  await ui.select({ key: 'alert-context', value: '50' })
  await ui.select({ key: 'alert-limit', value: 'off' })
  await ui.select({ key: 'alert-cache', value: '120' })
  await ui.select({ key: 'alert-rewrite', value: '200000' })
  await ui.select({ key: 'keep', value: '3' })
  expect(saved.get('settings')).toEqual({
    isBandHidden: false,
    isBandDetailed: false,
    isFootOff: false,
    isFootShort: false,
    isSpinOff: false,
    isBadgeOn: false,
    badgePart: 'context',
    hides: { band: [], rows: [], foot: [], spin: [] },
    bandOrder: [],
    alerts: { context: 50, limit: null, cache: 120, rewrite: 200_000 },
    isTakeBackOff: false,
    keepTimes: 3,
    keepEpoch: 0,
    historyScope: 'session',
    keepTimesBySession: {},
    lang: 'auto',
  })
  expect(await chosen(ui)).toMatchObject({ 'alert-context': '50', 'alert-limit': 'off', keep: '3' })

  await ui.press({ key: 'alert-take-back-off' })
  expect(saved.get('settings')).toMatchObject({ isTakeBackOff: true, keepTimes: 3 })
  expect((await chosen(ui))['alert-take-back']).toBe('off')
  await ui.press({ key: 'alert-take-back-on' })
  expect(saved.get('settings')).toMatchObject({ isTakeBackOff: false, keepTimes: 3 })

  await $.session.measure({
    context: { tokens: 110_000, window: 200_000, percent: 55 },
    rateLimits: [{ kind: 'five_hour', percentUsed: 99 }],
    changed: ['context'],
  })
  expect(toasts).toEqual(['上下文已用 55%：可以输入 /compact 压缩，或者开一个新会话'])

  await ui.select({ key: 'keep', value: 'off' })
  expect(saved.get('settings')).toMatchObject({ keepTimes: 0 })
  expect((await runCommand($, '保温 自动')).text).toBe('自动保温：关（所有会话）。打开：/nest-egg 保温 自动 开')
  await ui.unmount()
})

test('自动保温的两项各管各的："这个会话"只记这个会话的编号；存着的不认识的丢掉', async ($, on) => {
  const saved = store(on, { settings: { keepTimes: 0, keepTimesBySession: { other: 0, bad: 'x', big: 99, half: 1.5 } } })
  on('session.id', () => ({ value: 'here' }))
  await ready($, on, { [MAIN]: TURN_1 })
  const ui = await mountSettings($)
  const picks = async () => {
    const { keep, 'keep-here': here } = await chosen(ui)
    return [keep, here]
  }
  const counts = () => {
    const s = saved.get('settings') as Prefs
    return [s.keepTimes, s.keepTimesBySession]
  }

  expect(await picks()).toEqual(['off', 'same'])
  await ui.select({ key: 'keep-here', value: '8' })
  expect(await picks()).toEqual(['off', '8'])
  expect(counts()).toEqual([0, { other: 0, here: 8 }])

  // 全局默认已选关时，仍可用独立按钮取消所有会话的例外
  await ui.press({ key: 'stop-all' })
  expect(await picks()).toEqual(['off', 'same'])
  expect(counts()).toEqual([0, { other: 0 }])
  await ui.select({ key: 'keep-here', value: 'off' })
  await ui.select({ key: 'keep', value: '3' })
  expect(await picks()).toEqual(['3', 'off'])
  expect(counts()).toEqual([3, { other: 0, here: 0 }])

  await ui.select({ key: 'keep-here', value: 'same' })
  expect(await picks()).toEqual(['3', 'same'])
  expect(counts()).toEqual([3, { other: 0 }])
  await ui.unmount()
})

test('单独设过次数的会话太多：忘掉最早的', async ($, on) => {
  const many = Object.fromEntries(Array.from({ length: 205 }, (_, i) => [`s${i}`, 1]))
  const saved = store(on, { settings: { keepEpoch: 0, keepTimes: 0, keepTimesBySession: many } })
  on('session.id', () => ({ value: 'here' }))
  await ready($, on, { [MAIN]: TURN_1 })
  const ui = await mountSettings($)

  await ui.press({ key: 'spin-off' })
  const kept = Object.keys((saved.get('settings') as Prefs).keepTimesBySession)
  expect([kept.length, kept[0], kept.at(-1)]).toEqual([200, 's5', 's204'])
  await ui.unmount()
})

test('用命令改的，面板跟着变；设成别的数时，下拉里也有这个数', async ($, on) => {
  await ready($, on, { [MAIN]: TURN_1 }, () => store(on))
  const ui = await mountSettings($)

  await runCommand($, '提醒 上下文 72')
  await runCommand($, '提醒 缓存 关')
  await runCommand($, '保温 自动 4')
  await runCommand($, '落款')
  expect(await chosen(ui)).toEqual({ ...DEFAULTS, 'history-scope': 'session', 'alert-context': '72', 'alert-cache': 'off', keep: '4', foot: 'short' })
  expect((await optionsOf(ui, 'alert-context')).slice(3, 6)).toEqual(['70%', '72%', '80%'])
  expect((await optionsOf(ui, 'keep'))[4]).toBe('4 次，能撑 4 小时 40 分')
  await ui.unmount()
})

test('换语言：面板、标题、命令菜单里的说明一起换', async ($, on) => {
  const descriptions: string[] = []
  const { log } = panes(on)
  mock.clock(on, { now: NOW })
  store(on)
  files(on, { [MAIN]: TURN_1 })
  on('command.register', (_, e) => {
    descriptions.push(e.description ?? '')
    return { value: { command: e.name } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await begin($)
  await runCommand($, '设置')
  const ui = await mountSettings($)
  expect((await textsOf(ui))[0]).toBe('显示')

  await ui.press({ key: 'lang-en' })
  expect((await textsOf(ui))[0]).toBe('Display')
  expect((await chosen(ui)).lang).toBe('en')
  // 面板就在眼前，不用关了再开，只换标题
  expect(log).toEqual([SHOWN, '只换标题 nest-egg-settings nest-egg settings'])
  expect(descriptions.at(-1)).toBe(en.description)

  // 英文面板里只有"中文"那个按钮是中文
  await ui.press({ key: 'band-detail' })
  await ui.press({ key: 'foot-short' })
  const short = await partsOf(ui, 'foot')
  await ui.press({ key: 'foot-full' })
  const labels = [...short, ...(await ui.findAll({ type: 'Button' })).map(b => String(b.props.label))]
  expect(labels).toContain('✓ Session tokens')
  const options = await Promise.all(
    ['badge', 'alert-context', 'alert-limit', 'alert-cache', 'alert-rewrite', 'keep', 'keep-here'].map(k => optionsOf(ui, k)),
  )
  await ui.press({ key: 'band-off' })
  expect([...(await textsOf(ui)), ...labels, ...options.flat()].filter(x => CHINESE.test(x))).toEqual(['中文'])

  await ui.press({ key: 'lang-zh' })
  expect((await textsOf(ui))[0]).toBe('显示')
  await ui.unmount()
})

test('缩成角落小窗：只写每一项现在是什么，没有按不到的按钮', async ($, on) => {
  await ready($, on, { [MAIN]: TURN_1 }, () => store(on, { settings: { isSpinOff: true, keepEpoch: 0, keepTimes: 3 } }))

  const ui = await mountSettings($, 'widget')
  expect(await textsOf(ui)).toEqual([
    ...['显示', '横栏', '一行', '回复统计', '完整', '转圈统计', '关', '小标记', '关', '界面语言', '自动', '本机记录', '当前会话'],
    ...['提醒', '上下文', '85%（默认）', '限额', '90%（默认）', '缓存', '30 秒（默认）'],
    ...['重写', '50k token（默认）', '撤回', '开'],
    ...['自动保温', '所有会话', '3 次，能撑 3 小时 45 分', '这个会话', '跟所有会话一样'],
  ])
  expect(await ui.findAll({ type: 'Button' })).toEqual([])
  await ui.unmount()
})

test('自动保温的情况读不出来：设置照样画、照样能改', async ($, on) => {
  const saved = store(on)
  on('clock.now', () => {
    throw new Error('no clock')
  })
  const ui = await mountSettings($)

  expect(await chosen(ui)).toEqual(DEFAULTS)
  await ui.press({ key: 'spin-off' })
  expect(saved.get('settings')).toMatchObject({ isSpinOff: true })
  await ui.unmount()
})

test('四种界面都画得出来', async ($, on) => {
  await ready($, on, { [MAIN]: TURN_1 })

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...settingsAt(), surface })
    expect(await ui.findAll({ type: 'Select' })).toHaveLength(7)
    expect(await partsOf(ui as Panel, 'band')).toHaveLength(10)
    await ui.unmount()
  }
})
