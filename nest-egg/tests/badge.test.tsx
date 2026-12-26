// 消息框旁边的小标记：上下文占用，或者一种限额
import { expect, test } from 'claude-code/testing'

import { MAIN, NOW, ready, runCommand, store, TURN_1 } from './helpers'
import type { Engine } from './helpers'

const badgeOf = async ($: Engine, maxColumns = 20, surface: 'desktop' | 'terminal' = 'desktop') => {
  const ui = await $.ui.mount({
    plugin: 'nest-egg',
    component: 'BesidePrompt',
    surface,
    props: { maxColumns, floatRows: 0, floatColumns: 0, isWorking: false, view: {} },
  })
  const el = await ui.find({ type: 'Text', text: /%|—/ })
  await ui.unmount()
  return el === undefined ? undefined : { text: el.text, tone: el.props.dimColor === true ? 'dim' : el.props.color }
}

const context = ($: Engine, percent: number) =>
  $.session.measure({ context: { tokens: percent * 2000, window: 200_000, percent }, rateLimits: [], changed: ['context'] })

const ON = { settings: { isBadgeOn: true } }

test('显示上下文占用；宽度固定，地方不够时只写百分比，再不够就不画', async ($, on) => {
  store(on, ON)
  await ready($, on, { [MAIN]: TURN_1 })
  expect(await badgeOf($)).toEqual({ text: '上下文   —', tone: 'dim' })

  await context($, 5)
  expect(await badgeOf($)).toEqual({ text: '上下文  5%', tone: 'dim' })
  expect(await badgeOf($, 5)).toEqual({ text: '  5%', tone: 'dim' })
  expect(await badgeOf($, 3)).toBeUndefined()
  expect(await badgeOf($, 20, 'terminal')).toBeUndefined()
})

test('越过 70% 变黄、90% 变红', async ($, on) => {
  store(on, ON)
  await ready($, on, { [MAIN]: TURN_1 })

  await context($, 72)
  expect(await badgeOf($)).toEqual({ text: '上下文 72%', tone: 'warning' })
  await context($, 95)
  expect(await badgeOf($)).toEqual({ text: '上下文 95%', tone: 'error' })
})

test('可以改成写一种限额；过了重置时间、没有读数时写"—"', async ($, on) => {
  store(on, { settings: { isBadgeOn: true, badgePart: 'five_hour' } })
  const { clock } = await ready($, on, { [MAIN]: TURN_1 })
  expect(await badgeOf($)).toEqual({ text: '5 小时   —', tone: 'dim' })

  await $.session.measure({
    context: { tokens: 190_000, window: 200_000, percent: 95 },
    rateLimits: [
      { kind: 'five_hour', percentUsed: 72.4, resetsAt: new Date(NOW + 60_000).toISOString() },
      { kind: 'seven_day', percentUsed: 10, resetsAt: new Date(NOW + 60_000).toISOString() },
    ],
    changed: ['context'],
  })
  expect(await badgeOf($)).toEqual({ text: '5 小时 72%', tone: 'warning' })
  expect(await badgeOf($, 5)).toEqual({ text: ' 72%', tone: 'warning' })

  await clock.advance(90_000)
  expect(await badgeOf($)).toEqual({ text: '5 小时   —', tone: 'dim' })
})

test('默认不显示；/nest-egg 标记 打开、再关上，记进所有会话共用的设置', async ($, on) => {
  // 0.5.0 存下的旧开关（isBadgeOff）不再认
  const saved = store(on, { settings: { isBadgeOff: false } })
  await ready($, on, { [MAIN]: TURN_1 })
  expect(await badgeOf($)).toBeUndefined()

  expect((await runCommand($, '标记')).text).toBe('小标记：开（所有会话）')
  expect(await badgeOf($)).toEqual({ text: '上下文   —', tone: 'dim' })
  expect((saved.get('settings') as { isBadgeOn: boolean }).isBadgeOn).toBe(true)

  expect((await runCommand($, '标记')).text).toBe('小标记：关（所有会话）')
  expect(await badgeOf($)).toBeUndefined()
})
