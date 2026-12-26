// 横栏各项的先后：设置面板里"调整顺序"拖着排，横栏照着画
import { expect, test } from 'claude-code/testing'
import type { Plugin } from 'claude-code/testing'

import { fit, lineOf } from '../hooks/band'
import { widthOf } from '../hooks/format'
import { bandOrder, PARTS } from '../hooks/settings'
import type { Gauge, Parts, Prefs } from '../types'
import {
  bandLine,
  CHINESE,
  dayAt,
  hourAt,
  layout,
  MAIN,
  mountBand,
  mountSettings,
  NOW,
  ready,
  settingsAt,
  store,
  TURN_1,
} from './helpers'
import type { Drawn, Engine, Panel } from './helpers'

type Part = Parts['band']

const HOUR = 3_600_000
const FIVE = `${hourAt(HOUR)} 重置`
const WEEK = `周${'日一二三四五六'[dayAt(72 * HOUR)]}重置`

// ---- 那一行 ----

const GAUGE: Gauge = {
  context: { tokens: 1, window: 2, percent: 50 },
  limits: [
    { kind: 'five_hour', percent: 42, resetsAt: NOW + HOUR },
    { kind: 'seven_day', percent: 18, resetsAt: NOW + 72 * HOUR },
  ],
  limitsAt: NOW,
  cache: null,
}
const TURN = { requests: 2, tokens: { input: 0, output: 70, cacheRead: 0, cacheWrite: 0 } }
const NOTE = '0:41 自动压缩过'

// 只写 order 里的几项，别的都关着
const others = (order: readonly Part[]): Part[] => PARTS.band.filter(p => !order.includes(p))

type Line = Parameters<typeof lineOf>[3] & { at?: number }
const textsOf = (order: Part[], { at = NOW, hides = [], ...rest }: Line = {}) =>
  lineOf(GAUGE, TURN, at, { order: bandOrder(order), hides: [...others(order), ...hides], ...rest }).map(s => s.text)

test('那一行照排好的先后写；重置时间没跟着自己的百分比、输出没跟着"本轮几次"，就写上是谁的', () => {
  expect(textsOf([...PARTS.band])).toEqual([
    ...['上下文 50%', '5 小时 42%', ` ${FIVE}`, '本周 18%', ` ${WEEK}`, '缓存 —', '本轮 2 次', '输出 70'],
  ])
  expect(textsOf([...PARTS.band].reverse())).toEqual([
    ...['本轮输出 70', '本轮 2 次', '缓存 —', `本周 ${WEEK}`, '本周 18%', `5 小时 ${FIVE}`, '5 小时 42%', '上下文 50%'],
  ])
  // 两个百分比在前，两个重置时间在后
  expect(textsOf(['five_hour', 'seven_day', 'five_hour_reset', 'seven_day_reset'])).toEqual([
    ...['5 小时 42%', '本周 18%', `5 小时 ${FIVE}`, `本周 ${WEEK}`],
  ])
  // 隔着的那项关掉了，或者现在没有要说的，就算紧跟着
  expect(textsOf(['five_hour', 'cache', 'five_hour_reset'], { hides: ['cache'] })).toEqual(['5 小时 42%', ` ${FIVE}`])
  expect(textsOf(['requests', 'compact', 'compacted', 'output'])).toEqual(['本轮 2 次', '输出 70'])
})

test('那一行：自动压缩那句排在哪就写在哪，不说话的那句不占地方', () => {
  const order: Part[] = ['compact', 'context', 'compacted', 'cache']
  const hint = (key: 'compact' | 'compacted') => ({ key, text: NOTE, tone: 'dim' as const })
  expect(textsOf(order, { hint: hint('compact') })).toEqual([NOTE, '上下文 50%', '缓存 —'])
  expect(textsOf(order, { hint: hint('compacted') })).toEqual(['上下文 50%', NOTE, '缓存 —'])
  expect(textsOf(order, { hint: null })).toEqual(['上下文 50%', '缓存 —'])
  // 默认都在最后
  for (const key of ['compact', 'compacted'] as const) {
    expect(textsOf([...PARTS.band], { hint: hint(key) }).at(-1)).toBe(NOTE)
  }
})

test('那一行："多久前"跟在排在最后的那个百分比后面，不把它和重置时间隔开', () => {
  const at = NOW + 12 * 60_000
  const old = '（12 分钟前）'
  expect(textsOf(['seven_day', 'seven_day_reset', 'five_hour', 'five_hour_reset'], { at })).toEqual([
    ...['本周 18%', ` ${WEEK}`, '5 小时 42%', old, ` ${FIVE}`],
  ])
  expect(textsOf(['seven_day', 'five_hour', 'seven_day_reset'], { at })).toEqual([
    ...['本周 18%', '5 小时 42%', old, `本周 ${WEEK}`],
  ])
})

test('那一行：还没有读数时，"本轮 —"只写一次，写在"本轮几次"那里；认不得的限额跟在认得的后面', () => {
  const empty = (order: Part[]) => lineOf(GAUGE, null, NOW, { order, hides: others(order) }).map(s => s.text)
  expect(empty(['output', 'cache', 'requests'])).toEqual(['缓存 —', '本轮 —'])
  expect(empty(['output', 'cache'])).toEqual(['本轮 —', '缓存 —'])

  const limits = [...GAUGE.limits, { kind: 'overage', percent: 7, resetsAt: NOW + HOUR }]
  const order: Part[] = ['seven_day', 'five_hour', 'cache']
  const line = lineOf({ ...GAUGE, limits }, TURN, NOW, { order, hides: others(order) })
  expect(line.map(s => s.text)).toEqual(['本周 18%', '5 小时 42%', 'overage 7%', ` ${FIVE}`, '缓存 —'])
})

test('挤的时候：不管排在哪，先走的还是输出、本轮；标黄的那句一直留着，别的从后往前去掉', () => {
  const order: Part[] = ['output', 'compact', 'requests', 'cache', 'context']
  const at = (room: number, tone: 'dim' | 'warning' = 'warning', key: 'compact' | 'compacted' = 'compact') =>
    fit(
      hides =>
        lineOf(GAUGE, TURN, NOW, {
          order: order.map(p => (p === 'compact' ? key : p)),
          hint: { key, text: NOTE, tone },
          hides: [...others(order), ...hides],
        }),
      room,
    ).segs.map(s => s.text)
  const wide = (...texts: string[]) => widthOf(texts.join(' · '))
  const all = ['本轮输出 70', NOTE, '本轮 2 次', '缓存 —', '上下文 50%']

  expect(at(wide(...all) + 0.1)).toEqual(all)
  expect(at(wide(...all) - 0.1)).toEqual(all.slice(1))
  expect(at(wide(...all.slice(1)) - 0.1)).toEqual([NOTE, '缓存 —', '上下文 50%'])
  expect(at(wide(NOTE, '缓存 —', '上下文 50%') - 0.1)).toEqual([NOTE, '缓存 —'])
  expect(at(wide(NOTE, '缓存 —') - 0.1)).toEqual([NOTE])
  // 连它自己都放不下：不写它，别的照放
  expect(at(widthOf(NOTE) - 0.1)).toEqual(['缓存 —'])
  // 灰的那句先让位，腾出来的地方留给别的
  expect(at(wide(NOTE, '缓存 —', '上下文 50%') - 0.1, 'dim', 'compacted')).toEqual(['本轮 2 次', '缓存 —', '上下文 50%'])
})

test('挤的时候：去掉夹在中间的"输出"以后，重置时间又紧跟着自己的百分比', () => {
  const order: Part[] = ['five_hour', 'output', 'five_hour_reset', 'context']
  const at = (room: number) => fit(hides => lineOf(GAUGE, TURN, NOW, { order, hides: [...others(order), ...hides] }), room)
  const texts = ['5 小时 42%', '本轮输出 70', `5 小时 ${FIVE}`, '上下文 50%']
  const bar = (width: number) => width + widthOf(' ')
  const full = widthOf(texts.join(' · '))
  expect(at(full + bar(4) + 0.1).segs.map(s => s.text)).toEqual(texts)
  expect(at(full + bar(4) - 0.1).segs.map(s => s.text)).toEqual(['5 小时 42%', ` ${FIVE}`, '上下文 50%'])
})

// ---- 设置里存的 ----

test('存着的先后缺了哪项（以后新加的），就插在它默认的前一项后面', () => {
  expect(bandOrder([])).toEqual([...PARTS.band])
  expect(bandOrder([...PARTS.band].reverse())).toEqual([...PARTS.band].reverse())
  const without = (...gone: Part[]) => bandOrder([...PARTS.band].reverse().filter(p => !gone.includes(p)))
  expect(without('cache').slice(0, 6)).toEqual([
    ...(['compacted', 'compact', 'output', 'requests', 'seven_day_reset', 'cache'] as const),
  ])
  expect(without('compact', 'compacted').slice(0, 4)).toEqual(['output', 'compact', 'compacted', 'requests'])
  expect(without('context')[0]).toBe('context')
})

const orderIn = (saved: Map<string, unknown>) => (saved.get('settings') as Prefs).bandOrder

// ---- 面板里拖 ----

const NAMES = ['上下文', '5 小时限额', '5 小时重置时间', '本周限额', '本周重置时间', '缓存倒计时']
const MORE = ['本轮次数', '本轮输出', '自动压缩提示', '上次压缩时间']
const LIST = 'band-order'
/** 面板里一行多高 */
const ROW = 1.5

// 列表里现在的先后
const rowsIn = async (ui: Panel) =>
  layout((await ui.drawn({ in: LIST })) as Drawn).map(line => line.replace('⠿ | ', ''))

// 有底色的那一行：正按着的
const heldIn = async (ui: Panel) =>
  (await ui.findAll({ type: 'Box', in: LIST }))
    .filter(b => b.props.backgroundColor === 'selectionBg')
    .map(b => b.text.replace('⠿', ''))

type Hand = Omit<Parameters<Panel['pointer']>[0], 'x' | 'y' | 'in'>
// 鼠标在第几行的中间（从 0 数，可以在列表外面）；fine 是带小数的位置
const hand = (ui: Panel, row: number, event: Hand) => {
  const y = (row + 0.5) * ROW
  return ui.pointer({ ...event, x: 3, y: Math.floor(y), fine: { x: 3.2, y }, in: LIST })
}
const drag = async (ui: Panel, ...rows: number[]) => {
  await hand(ui, rows[0]!, { type: 'down', button: 'left' })
  for (const row of rows.slice(1)) {
    await hand(ui, row, { type: 'move', button: 'left' })
  }
  await hand(ui, rows.at(-1)!, { type: 'up', button: 'left' })
}

const openOrder = async ($: Engine) => {
  const ui = await mountSettings($)
  await ui.press({ key: 'order-open' })
  return ui
}

const labelsOf = async (ui: Pick<Panel, 'findAll'>, start: string) =>
  (await ui.findAll({ type: 'Button' })).filter(b => String(b.key).startsWith(start)).map(b => String(b.props.label))

test('"调整顺序"按了才展开：按住一行拖到别处，松手就存、横栏马上照着画；能恢复默认', async ($, on) => {
  const saved = store(on)
  await ready($, on, { [MAIN]: TURN_1 })
  const ui = await mountSettings($)
  expect(await labelsOf(ui, 'order-')).toEqual(['调整顺序'])
  expect(await ui.find({ type: 'Client' })).toBeUndefined()

  await ui.press({ key: 'order-open' })
  expect(await labelsOf(ui, 'order-')).toEqual(['收起'])
  expect(await ui.find({ text: '按住一行上下拖，松手就生效' })).toBeDefined()
  expect(await rowsIn(ui)).toEqual([...NAMES, ...MORE])
  expect(await bandLine($)).toBe('上下文 — · 缓存 — · 本轮 2 次 · 输出 70')

  // 把"本轮输出"拖到最上面
  await drag(ui, 7, 5, 2, 0)
  expect(await rowsIn(ui)).toEqual(['本轮输出', ...NAMES, '本轮次数', '自动压缩提示', '上次压缩时间'])
  expect(orderIn(saved)).toEqual(['output', ...PARTS.band.filter(p => p !== 'output')])
  expect(await bandLine($)).toBe('本轮输出 70 · 上下文 — · 缓存 — · 本轮 2 次')
  expect(await labelsOf(ui, 'order-')).toEqual(['收起', '恢复默认顺序'])

  await ui.press({ key: 'order-usual' })
  expect(orderIn(saved)).toEqual([])
  expect(await rowsIn(ui)).toEqual([...NAMES, ...MORE])

  // 接着拖，从新的先后算起：第 2 行"上下文"拖到"缓存倒计时"下面
  await drag(ui, 7, 0)
  await drag(ui, 1, 6)
  expect(await bandLine($)).toBe('本轮输出 70 · 缓存 — · 上下文 — · 本轮 2 次')

  await ui.press({ key: 'order-usual' })
  expect(await rowsIn(ui)).toEqual([...NAMES, ...MORE])
  expect(await bandLine($)).toBe('上下文 — · 缓存 — · 本轮 2 次 · 输出 70')
  expect(await labelsOf(ui, 'order-')).toEqual(['收起'])

  await ui.press({ key: 'order-open' })
  expect(await ui.find({ type: 'Client' })).toBeUndefined()
  await ui.unmount()
})

test('拖着的时候：别的行让开，拖着的那行有底色；没松手就不存', async ($, on) => {
  const saved = store(on)
  await ready($, on, { [MAIN]: TURN_1 })
  const ui = await openOrder($)
  expect(await heldIn(ui)).toEqual([])

  await hand(ui, 0, { type: 'down', button: 'left' })
  expect(await heldIn(ui)).toEqual(['上下文'])
  await hand(ui, 2, { type: 'move', button: 'left' })
  expect((await rowsIn(ui)).slice(0, 4)).toEqual(['5 小时限额', '5 小时重置时间', '上下文', '本周限额'])
  expect(await heldIn(ui)).toEqual(['上下文'])
  expect(saved.get('settings')).toEqual({ historyScope: 'session' })

  // 拖回原处再松手：没有要存的
  await hand(ui, 0, { type: 'move', button: 'left' })
  await hand(ui, 0, { type: 'up', button: 'left' })
  expect(await heldIn(ui)).toEqual([])

  // 按在一行的上边沿：按带小数的位置算，不差一行
  await ui.pointer({ type: 'down', button: 'left', x: 3, y: 4, fine: { x: 3.2, y: 4.6 }, in: LIST })
  expect(await heldIn(ui)).toEqual(['本周限额'])
  await hand(ui, 3, { type: 'up', button: 'left' })
  expect(await rowsIn(ui)).toEqual([...NAMES, ...MORE])
  expect(await heldIn(ui)).toEqual([])
  expect(saved.get('settings')).toEqual({ historyScope: 'session' })
  await ui.unmount()
})

test('拖到列表外面松手：算第一行、最后一行；右键不拖；没收到松手的，下次移动时算没拖', async ($, on) => {
  const saved = store(on)
  await ready($, on, { [MAIN]: TURN_1 })
  const ui = await openOrder($)

  await drag(ui, 0, 99)
  expect(orderIn(saved).at(-1)).toBe('context')
  await drag(ui, 9, -5)
  expect(orderIn(saved)).toEqual([])
  expect(await rowsIn(ui)).toEqual([...NAMES, ...MORE])

  saved.delete('settings')
  await hand(ui, 0, { type: 'down', button: 'right' })
  expect(await heldIn(ui)).toEqual([])
  await hand(ui, 4, { type: 'move', button: 'right' })
  await hand(ui, 4, { type: 'up', button: 'right' })
  expect(await rowsIn(ui)).toEqual([...NAMES, ...MORE])

  await hand(ui, 0, { type: 'down', button: 'left' })
  await hand(ui, 4, { type: 'move', button: 'left' })
  await hand(ui, 5, { type: 'move' })
  expect(await rowsIn(ui)).toEqual([...NAMES, ...MORE])
  await hand(ui, 5, { type: 'up', button: 'left' })
  expect(saved.get('settings')).toBeUndefined()
  await ui.unmount()
})

test('拖得很快、按下和松手挤在一起：照样按松手的地方算；连着拖两次，两次都算', async ($, on) => {
  const saved = store(on)
  await ready($, on, { [MAIN]: TURN_1 })
  const ui = await openOrder($)

  // 中间一次移动都没有
  await Promise.all([hand(ui, 9, { type: 'down', button: 'left' }), hand(ui, 0, { type: 'up', button: 'left' })])
  expect(orderIn(saved)[0]).toBe('compacted')

  // 第一次还没存好就拖第二次
  await Promise.all([
    hand(ui, 9, { type: 'down', button: 'left' }),
    hand(ui, 0, { type: 'up', button: 'left' }),
    hand(ui, 1, { type: 'down', button: 'left' }),
    hand(ui, 9, { type: 'up', button: 'left' }),
  ])
  expect((await rowsIn(ui)).filter(x => MORE.includes(x))).toEqual(['自动压缩提示', '本轮次数', '本轮输出', '上次压缩时间'])
  expect(orderIn(saved)[0]).toBe('compact')
  expect(orderIn(saved).at(-1)).toBe('compacted')
  await ui.unmount()
})

test('关掉的项不在列表里，也不挪地方：再打开时还在原来的位子', async ($, on) => {
  const saved = store(on)
  await ready($, on, { [MAIN]: TURN_1 })
  const ui = await openOrder($)
  await ui.press({ key: 'show-band-cache' })
  await ui.press({ key: 'show-band-context' })
  expect(await rowsIn(ui)).toEqual([...NAMES.slice(1, 5), ...MORE])

  // "本轮次数"拖到最上面：它占的是显示着的头一个位子，"上下文"还在它前面
  await drag(ui, 4, 0)
  await ui.press({ key: 'show-band-context' })
  await ui.press({ key: 'show-band-cache' })
  expect(orderIn(saved)).toEqual([
    ...(['context', 'requests', 'five_hour', 'five_hour_reset', 'seven_day', 'cache'] as const),
    ...(['seven_day_reset', 'output', 'compact', 'compacted'] as const),
  ])
  expect(await bandLine($)).toBe('上下文 — · 本轮 2 次 · 缓存 — · 本轮输出 70')

  // 上面那几个开关不跟着换先后：不然换行变了，下面的列表会上下跳
  expect(await labelsOf(ui, 'show-band-')).toEqual([...NAMES, ...MORE].map(x => `✓ ${x}`))
  await ui.unmount()
})

test('只剩一项时没有"调整顺序"；横栏整个关着时也没有', async ($, on) => {
  const hides = { band: PARTS.band.filter(p => p !== 'cache') }
  await ready($, on, { [MAIN]: TURN_1 }, () => store(on, { settings: { hides } }))
  const ui = await mountSettings($)
  expect(await labelsOf(ui, 'order-')).toEqual([])
  await ui.press({ key: 'show-band-context' })
  expect(await labelsOf(ui, 'order-')).toEqual(['调整顺序'])
  await ui.press({ key: 'band-off' })
  expect(await labelsOf(ui, 'order-')).toEqual([])
  await ui.unmount()
})

test('发来的不对：不认识的、重复的丢掉，不是列表就不改', async ($, on) => {
  const saved = store(on)
  await ready($, on, { [MAIN]: TURN_1 })
  const ui = await openOrder($)

  await ui.post(['output', 'nope', 3, 'requests', 'output'], { in: LIST })
  const swapped = ['output', 'requests'] as const
  expect(orderIn(saved)).toEqual([...PARTS.band.slice(0, 6), ...swapped, ...PARTS.band.slice(8)])
  for (const data of ['output', { order: ['compact', 'context'] }, null, 7]) {
    await ui.post(data, { in: LIST })
  }
  expect(orderIn(saved)).toEqual([...PARTS.band.slice(0, 6), ...swapped, ...PARTS.band.slice(8)])
  await ui.unmount()
})

test('存着的先后：不认识的丢掉，没提到的补上；和默认一样的算没调过', async ($, on) => {
  await ready($, on, { [MAIN]: TURN_1 }, () =>
    store(on, { settings: { bandOrder: ['requests', 'nope', 'cache', 5, 'cache', 'context'] } }),
  )
  const ui = await openOrder($)
  expect(await bandLine($)).toBe('本轮 2 次 · 输出 70 · 缓存 — · 上下文 —')
  expect(await labelsOf(ui, 'order-')).toEqual(['收起', '恢复默认顺序'])
  await ui.unmount()
})

// ---- 拖不了的地方 ----

test('手机和 VS Code 里没有能拖的列表：一行两个按钮 ↑ ↓，按一下挪一行', async ($, on) => {
  const saved = store(on)
  await ready($, on, { [MAIN]: TURN_1 })

  for (const surface of ['mobile', 'vscode'] as const) {
    const ui = (await $.ui.mount({ ...settingsAt(), surface })) as unknown as Panel
    if ((await labelsOf(ui, 'order-'))[0] === '调整顺序') {
      await ui.press({ key: 'order-open' })
    }
    expect(await ui.find({ type: 'Client' })).toBeUndefined()
    expect(await ui.find({ text: '按 ↑ ↓ 挪动一行，马上生效' })).toBeDefined()
    // 第一行没有 ↑，最后一行没有 ↓
    const keys = async (start: string) =>
      (await ui.findAll({ type: 'Button' })).map(b => String(b.key)).filter(k => k.startsWith(start))
    expect(await keys('up-')).toEqual(PARTS.band.slice(1).map(p => `up-${p}`))
    expect(await keys('down-')).toEqual(PARTS.band.slice(0, -1).map(p => `down-${p}`))

    await ui.press({ key: 'down-context' })
    await ui.press({ key: 'up-output' })
    expect(orderIn(saved)).toEqual(['five_hour', 'context', ...PARTS.band.slice(2, 6), 'output', 'requests', 'compact', 'compacted'])
    // 关掉的项跳过去，不会按了没动静
    await ui.press({ key: 'show-band-requests' })
    await ui.press({ key: 'up-compact' })
    expect(orderIn(saved).slice(6)).toEqual(['compact', 'requests', 'output', 'compacted'])
    await ui.press({ key: 'show-band-requests' })
    await ui.press({ key: 'order-usual' })
    await ui.unmount()
  }
})

// 让列表画的时候出错：把给它的几行换成一个数
const breaker: Plugin = {
  name: 'breaker',
  tier: 'prepend',
  register(on) {
    type Node = { type?: string; props?: { props?: object }; children?: unknown[] }
    const broken = (n: Node): Node =>
      n?.type === 'Client'
        ? { ...n, props: { ...n.props, props: { ...n.props?.props, rows: 1 } } }
        : Array.isArray(n?.children)
          ? { ...n, children: n.children.map(c => broken(c as Node)) }
          : n
    on('ui.render', { component: 'Pane' }, async (_, e, next) => broken((await next(e)) as Node) as never)
  },
}

test('那个列表在界面那边出了错：换成按钮，照样能调', { plugins: [breaker] }, async ($, on) => {
  const saved = store(on)
  await ready($, on, { [MAIN]: TURN_1 })
  await (await openOrder($)).unmount()
  const ui = await mountSettings($)
  expect(await ui.find({ type: 'Client' })).toBeUndefined()
  expect(await ui.find({ text: '按 ↑ ↓ 挪动一行，马上生效' })).toBeDefined()
  await ui.press({ key: 'up-cache' })
  expect(orderIn(saved).slice(4, 6)).toEqual(['cache', 'seven_day_reset'])
  await ui.unmount()
})

test('英文界面：几个字都是英文，列表里的名字也是', async ($, on) => {
  await ready($, on, { [MAIN]: TURN_1 }, () => store(on, { settings: { lang: 'en' } }))
  const ui = await openOrder($)
  await drag(ui, 1, 0)
  const texts = [...(await rowsIn(ui)), ...(await labelsOf(ui, 'order-'))]
  expect(texts.slice(0, 2)).toEqual(['5-hour limit', 'Context'])
  expect(texts.slice(-2)).toEqual(['Done', 'Default order'])
  expect(texts.filter(x => CHINESE.test(x))).toEqual([])
  expect(await ui.find({ text: 'Drag a row up or down; it takes effect when you let go' })).toBeDefined()
  await ui.unmount()
})
