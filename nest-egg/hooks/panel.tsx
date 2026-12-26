// 设置面板：各项功能都在这里调，停靠在对话旁边。每个显示的地方下面列出它的内容，一项一项开关；
// 横栏的先后也在这里拖着调（列表在 order.tsx）。
// 从横栏右边的"设置"，或者 /nest-egg 设置 打开。改的是所有会话共用的设置，和命令改的是同一份

import { atom, read, update } from 'claude-code'
import type { EngineInterface, On, UiOpenResult } from 'claude-code'

import type { BadgePart, LangPref, Parts, Place, Prefs } from '../types'
import { setAlertLine, setTakeBackAlert } from './alerts'
import { keepSpan, keepStatus, ownKeepTimes, setKeepHere, setKeepTimes } from './autowarm'
import { compact, durationText } from './format'
import { t } from './lang'
import { watchScan } from './ledger'
import { setLang } from './menu'
import { NOTE_LINES, openPane } from './pane'
import {
  ALERT_KINDS,
  BADGE_PARTS,
  bandOrder,
  changeSettings,
  DEFAULT_SETTINGS,
  flipPart,
  footParts,
  getSettings,
  orderBand,
  PARTS,
} from './settings'
import type { AlertKind } from './settings'

const PANEL = 'nest-egg-settings'
/** 排先后的那个列表 */
const ORDER = 'band-order'

const isOrdering = atom({ plugin: 'nest-egg', key: 'isOrdering' } as const, false)

/** 拖不了：那个列表在这里出过错。改用按钮；重新加载插件以后再试 */
let isDragBroken = false

/** 打开设置面板，让它出现在眼前 */
export async function openPanel($: EngineInterface): Promise<UiOpenResult> {
  return openPane($, PANEL)
}

// ---- 面板里有什么 ----

type Option = { value: string; text: string }

/** 一个地方显示的内容里的一项：按一下关掉，再按一下又显示 */
type Part = { key: string; name: string; isOn: boolean; flip: () => Promise<unknown> }

/** 一项设置：从几个选项里选一个 */
type Item = {
  key: string
  name: string
  note: string
  options: Option[]
  /** 现在选的那个 */
  value: string
  pick: (value: string) => Promise<unknown>
  /** 这个地方显示的内容，一组画成一排 */
  parts?: Part[][]
}

type Section = { key: string; title: string; items: Item[]; status: string[] }

/** 不超过这么多个选项时排成一排按钮，再多就用下拉 */
const MAX_BUTTONS = 3

const OFF = 'off'
const ON = 'on'
/** 这个会话没单独设，跟所有会话一样 */
const SAME = 'same'

// 每种提醒给哪几档；命令设过别的数的话也列进去
const LEVELS: Readonly<Record<AlertKind, readonly number[]>> = {
  context: [50, 60, 70, 80, 85, 90, 95],
  limit: [50, 60, 70, 80, 90, 95],
  cache: [30, 60, 120, 300],
  rewrite: [20_000, 50_000, 100_000, 200_000],
}
const TIMES = [1, 2, 3, 5, 8, 12, 24]

const levelText = (kind: AlertKind, line: number): string =>
  kind === 'cache' ? durationText(line * 1000) : kind === 'rewrite' ? `${compact(line)} token` : `${line}%`

// 关，加上几档数字；默认的那档标出来
const levelsOf = (
  levels: readonly number[],
  now: number | null,
  usual: number | null,
  textOf: (n: number) => string,
): Option[] => [
  { value: OFF, text: usual === 0 ? t().panel.usual(t().panel.off) : t().panel.off },
  ...[...new Set(now === null ? levels : [...levels, now])]
    .sort((a, b) => a - b)
    .map(n => ({ value: String(n), text: n === usual ? t().panel.usual(textOf(n)) : textOf(n) })),
]

const onOff = (): Option[] => [
  { value: OFF, text: t().panel.off },
  { value: ON, text: t().panel.on },
]

const partsOf = <P extends Place>(
  $: EngineInterface,
  s: Readonly<Prefs>,
  place: P,
  parts: readonly Parts[P][] = PARTS[place],
): Part[] => {
  const names: Readonly<Record<string, string>> = t().panel.parts[place]
  const hidden: readonly Parts[P][] = s.hides[place]
  return parts.map(p => ({
    key: `show-${place}-${p}`,
    name: names[p] ?? p,
    isOn: !hidden.includes(p),
    flip: () => flipPart($, place, p),
  }))
}

const displayItems = ($: EngineInterface, s: Readonly<Prefs>): Item[] => {
  const w = t().panel
  const change = (part: Partial<Prefs>) => changeSettings($, x => ({ ...x, ...part }))
  return [
    {
      key: 'band',
      name: w.band.name,
      note: s.isBandHidden ? w.band.hiddenNote : w.band.note,
      options: [
        { value: OFF, text: w.band.hidden },
        { value: 'line', text: w.band.line },
        { value: 'detail', text: w.band.detail },
      ],
      value: s.isBandHidden ? OFF : s.isBandDetailed ? 'detail' : 'line',
      pick: v => change({ isBandHidden: v === OFF, ...(v === OFF ? {} : { isBandDetailed: v === 'detail' }) }),
      parts: s.isBandHidden
        ? []
        : [partsOf($, s, 'band'), ...(s.isBandDetailed ? [partsOf($, s, 'rows')] : [])],
    },
    {
      key: 'foot',
      name: w.foot.name,
      note: s.isFootShort ? w.foot.shortNote : w.foot.note,
      options: [
        { value: OFF, text: w.off },
        { value: 'short', text: w.foot.short },
        { value: 'full', text: w.foot.full },
      ],
      value: s.isFootOff ? OFF : s.isFootShort ? 'short' : 'full',
      pick: v => change({ isFootOff: v === OFF, isFootShort: v === 'short' }),
      parts: s.isFootOff ? [] : [partsOf($, s, 'foot', footParts(s.isFootShort))],
    },
    {
      key: 'spin',
      name: w.spin.name,
      note: w.spin.note,
      options: onOff(),
      value: s.isSpinOff ? OFF : ON,
      pick: v => change({ isSpinOff: v === OFF }),
      parts: s.isSpinOff ? [] : [partsOf($, s, 'spin')],
    },
    {
      key: 'badge',
      name: w.badge.name,
      note: w.badge.note,
      // 只放得下一个数，选写哪个
      options: [
        { value: OFF, text: w.off },
        ...BADGE_PARTS.map(p => ({ value: p, text: w.parts.band[p] })),
      ],
      value: s.isBadgeOn ? s.badgePart : OFF,
      pick: v => change(v === OFF ? { isBadgeOn: false } : { isBadgeOn: true, badgePart: v as BadgePart }),
    },
    {
      key: 'lang',
      name: w.lang.name,
      note: w.lang.note,
      // 语言名用它自己的文字写，看不懂现在的界面也找得到
      options: [
        { value: 'auto', text: w.lang.auto },
        { value: 'zh', text: '中文' },
        { value: 'en', text: 'English' },
      ],
      value: s.lang,
      pick: v => setLang($, v as LangPref),
    },
    {
      key: 'history-scope',
      name: w.scopeName,
      note: w.scopeNote,
      options: Object.entries(w.scopes).map(([value, text]) => ({ value, text })),
      value: s.historyScope,
      pick: v => change({ historyScope: v as Prefs['historyScope'] }),
    },
  ]
}

const alertItems = ($: EngineInterface, s: Readonly<Prefs>): Item[] => {
  const w = t()
  const lines = ALERT_KINDS.map((kind): Item => {
    const line = s.alerts[kind]
    return {
      key: `alert-${kind}`,
      name: w.alerts.kinds[kind],
      note: w.panel.alerts[kind],
      options: levelsOf(LEVELS[kind], line, DEFAULT_SETTINGS.alerts[kind], n => levelText(kind, n)),
      value: line === null ? OFF : String(line),
      pick: v => setAlertLine($, kind, v === OFF ? null : Number(v)),
    }
  })
  return [
    ...lines,
    {
      key: 'alert-take-back',
      name: w.alerts.kinds.takeBack,
      note: w.panel.alerts.takeBack,
      options: onOff(),
      value: s.isTakeBackOff ? OFF : ON,
      pick: v => setTakeBackAlert($, v === ON),
    },
  ]
}

// 自动保温的两项：所有会话的次数，和这个会话自己的（没单独设过是 null）
const keepItems = ($: EngineInterface, all: number, own: number | null): Item[] => {
  const w = t().panel.keep
  const levels = (now: number | null, usual: number | null) =>
    levelsOf(TIMES, now === 0 ? null : now, usual, n => w.times(n, keepSpan(n)))
  const valueOf = (times: number) => (times === 0 ? OFF : String(times))
  const timesOf = (value: string) => (value === OFF ? 0 : Number(value))
  return [
    {
      key: 'keep',
      ...w.all,
      options: levels(all, DEFAULT_SETTINGS.keepTimes),
      value: valueOf(all),
      pick: v => setKeepTimes($, () => timesOf(v)),
    },
    {
      key: 'keep-here',
      ...w.here,
      options: [{ value: SAME, text: w.same }, ...levels(own, null)],
      value: own === null ? SAME : valueOf(own),
      pick: v => setKeepHere($, v === SAME ? null : timesOf(v)),
    },
  ]
}

async function sectionsOf($: EngineInterface): Promise<Section[]> {
  const s = await getSettings($)
  const w = t().panel
  // 情况读不出来就不写，设置照样能改
  const status = await keepStatus($).catch(() => [])
  return [
    { key: 'display', title: w.display, items: displayItems($, s), status: [] },
    { key: 'alerts', title: w.alertsTitle, items: alertItems($, s), status: [] },
    { key: 'keep', title: w.keepTitle, items: keepItems($, s.keepTimes, await ownKeepTimes($)), status },
  ]
}

const chosenText = (item: Readonly<Item>): string => item.options.find(o => o.value === item.value)?.text ?? ''

// ---- 画 ----

// 把第 i 项和它后面那项对调
const swapped = <T,>(list: readonly T[], i: number): T[] => [
  ...list.slice(0, i),
  ...list.slice(i, i + 2).reverse(),
  ...list.slice(i + 2),
]

export const panel = (on: On): void => {
  // 排先后的列表松了手，发来新的先后
  on('ui.message', { component: 'Pane', requestId: PANEL, element: ORDER }, async ($, e, next) => {
    await orderBand($, e.data)
    return next(e)
  })

  // 它在界面那边出错了：引擎接着会让面板重画，这时换成按钮
  on('ui.fault', { component: 'Pane', requestId: PANEL, element: ORDER }, (_, e, next) => {
    isDragBroken = true
    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANEL }, async ($, e) => {
    const ui = $.ui.resolve(e)
    const { Box, Button, Select, Text } = ui
    // 自动保温的情况跟着每次请求、每轮结束变
    await watchScan($)
    const sections = await sectionsOf($)

    // 缩成角落小窗时按不到按钮，只写现在各是什么
    if (e.props.placement === 'widget') {
      return (
        <Box flexDirection="column">
          {sections.flatMap(s => [
            <Text key={s.key} weight="semibold">
              {s.title}
            </Text>,
            ...s.items.map(item => (
              <Box key={item.key} flexDirection="row" justifyContent="space-between" columnGap="md">
                <Text dimColor>{item.name}</Text>
                <Text>{chosenText(item)}</Text>
              </Box>
            )),
          ])}
        </Box>
      )
    }

    const note = (key: string, text: string) => (
      <Text key={key} dimColor size="footnote" maxLines={NOTE_LINES}>
        {text}
      </Text>
    )
    const control = (item: Readonly<Item>) =>
      item.options.length > MAX_BUTTONS ? (
        <Select
          key={item.key}
          options={item.options.map(o => ({ value: o.value, label: o.text }))}
          value={item.value}
          onSelect={v => item.pick(v)}
        />
      ) : (
        <Box flexDirection="row" gap="xs">
          {item.options.map(o => (
            <Button
              key={`${item.key}-${o.value}`}
              label={o.text}
              variant={o.value === item.value ? 'primary' : 'secondary'}
              onPress={() => item.pick(o.value)}
            />
          ))}
        </Box>
      )

    // 横栏的先后：列出显示着的几项，拖着排。手机和 VS Code 里画不出能拖的列表（引擎不报错，只给个空的），
    // 改成一行一行按 ↑ ↓
    const canDrag = (e.surface === 'desktop' || e.surface === 'terminal') && !isDragBroken
    const prefs = await getSettings($)
    const w = t().panel
    const shown = bandOrder(prefs.bandOrder).filter(p => !prefs.hides.band.includes(p))
    const isOpen = await read($, isOrdering)
    const orderRows = () => {
      if (canDrag && 'Client' in ui) {
        const { Client } = ui
        return (
          <Client
            key={ORDER}
            module="./order.tsx"
            props={{
              rows: shown.map(p => ({ key: p, name: w.parts.band[p] })),
              rowHeight: e.surface === 'terminal' ? 1 : 1.5,
            }}
            width="100%"
          />
        )
      }
      return shown.map((p, i) => (
        <Box key={p} flexDirection="row" alignItems="center" justifyContent="space-between">
          <Text>{w.parts.band[p]}</Text>
          <Box flexDirection="row" gap="xs">
            {i === 0 ? null : (
              <Button
                key={`up-${p}`}
                label="↑"
                variant="secondary"
                onPress={() => orderBand($, swapped(shown, i - 1))}
              />
            )}
            {i === shown.length - 1 ? null : (
              <Button
                key={`down-${p}`}
                label="↓"
                variant="secondary"
                onPress={() => orderBand($, swapped(shown, i))}
              />
            )}
          </Box>
        </Box>
      ))
    }
    const order =
      shown.length < 2 ? null : (
        <Box key="order" flexDirection="column" gap="xs">
          <Box flexDirection="row" gap="xs">
            <Button
              key="order-open"
              label={isOpen ? w.order.close : w.order.open}
              variant="secondary"
              onPress={() => update($, isOrdering, x => !x)}
            />
            {isOpen && prefs.bandOrder.length > 0 ? (
              <Button
                key="order-usual"
                label={w.order.usual}
                variant="secondary"
                onPress={() => orderBand($, PARTS.band)}
              />
            ) : null}
          </Box>
          {isOpen ? note('order-note', canDrag ? w.order.drag : w.order.press) : null}
          {isOpen ? orderRows() : null}
        </Box>
      )

    return (
      <Box flexDirection="column" gap="xl">
        {sections.map(s => (
          <Box key={s.key} flexDirection="column" gap="md">
            <Text weight="semibold">{s.title}</Text>
            {s.items.map(item => (
              <Box key={item.key} flexDirection="column" gap="xs">
                <Box
                  flexDirection="row"
                  flexWrap="wrap"
                  alignItems="center"
                  justifyContent="space-between"
                  columnGap="md"
                  rowGap="xs"
                >
                  <Text>{item.name}</Text>
                  {control(item)}
                </Box>
                {note('note', item.note)}
                {(item.parts ?? []).flatMap((parts, i) => [
                  <Box key={`parts-${i}`} flexDirection="row" flexWrap="wrap" gap="xs">
                    {parts.map(p => (
                      <Button
                        key={p.key}
                        label={`${p.isOn ? '✓' : '+'} ${p.name}`}
                        variant="secondary"
                        dimColor={!p.isOn}
                        onPress={() => p.flip()}
                      />
                    ))}
                  </Box>,
                  item.key === 'band' && i === 0 ? order : null,
                ])}
              </Box>
            ))}
            {s.key === 'keep' ? (
              <Button
                key="stop-all"
                label={w.stopAll}
                variant="secondary"
                onPress={() => setKeepTimes($, () => 0)}
              />
            ) : null}
            {s.status.length === 0 ? null : (
              <Box flexDirection="column" gap="xs">
                {s.status.map(line => note(line, line))}
              </Box>
            )}
          </Box>
        ))}
        {note('scope', t().panel.scope)}
      </Box>
    )
  })
}
