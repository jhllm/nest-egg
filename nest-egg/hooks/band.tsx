// 输入框上方的横栏，只在桌面端画。平时是往前看的一行：
//   上下文 85% · 5 小时 ▬▬ 42% 15:20 重置 · 本周 ▬▬ 18% 周六重置 · 缓存 热 52 分 · 本轮 3 次 · 输出 1.2k · 离自动压缩 27k   设置  详情
// 越过 70% 变黄、90% 变红；没有数据写"—"。上面是默认的先后，在设置面板里能拖着调。
// 最后那句自动压缩的提示什么时候写什么，见 autocompact.ts。
// 挤的时候怎么让，见 STEPS。
// 点"设置"、"详情"打开两个面板。设置里选"详细"（或 /nest-egg 详细），
// 下面再加上本次请求、本轮、会话三行 token。那一行的每一项、下面的每一行，都能在设置面板里单独关掉

import type { On } from 'claude-code'

import type { Gauge, Limit, Parts, RequestTokens, Tally } from '../types'
import { compactHint } from './autocompact'
import type { Hint } from './autocompact'
import { getKeep, keepTimesHere } from './autowarm'
import { bar, toneOf } from './bar'
import type { Tone } from './bar'
import { openDetail } from './detail'
import { cells, compact, leftText, longText, resetText, shortText, widthOf } from './format'
import { getGauge, getNow, inOrder, limitPercent, summaryTime } from './gauge'
import { limitName, t } from './lang'
import { bandData, compactData, watchScan } from './ledger'
import type { BandData } from './ledger'
import { getMeter } from './live'
import { openPanel } from './panel'
import { bandOrder, changeSettings, getSettings, PARTS } from './settings'

// ---- 那一行 ----

/**
 * 一行里的一项；isAttached 的紧跟在上一项后面，不加分隔。
 * 有 level 的（限额）在名字和百分比中间画一条进度条；text 是不画进度条时的整段字
 */
export type Seg = {
  key: string
  text: string
  tone: Tone
  isAttached?: boolean
  level?: { name: string; percent: number }
}

// 读数多久以前：（12 分钟前）、（3 小时前）、（2 天前）
const ageText = (ms: number): string => {
  const min = Math.floor(ms / 60_000)
  const { ago } = t().band
  return min < 60 ? ago(min, 'minute') : min < 24 * 60 ? ago(Math.floor(min / 60), 'hour') : ago(Math.floor(min / 1440), 'day')
}

// 读数超过这么久就标出是多久前的
const STALE = 5 * 60_000
// 缓存离过期不到这么久变黄
const CACHE_SOON = 30_000
// 重置时间那几项的 key 这样开头
const RESET = 'reset-'

// 缓存那一项：还没有读数、冷了、热着（没在回复时带倒计时）
const cacheOf = (
  k: Readonly<Gauge['cache']>,
  at: number,
  isWorking: boolean,
  renewed: string,
): Pick<Seg, 'text' | 'tone'> => {
  const w = t().band
  if (k === null) {
    return { text: w.cache, tone: 'dim' }
  }
  const left = k.expiresAt === null || at === 0 ? null : k.expiresAt - at
  if (!k.isWarm || (left !== null && left <= 0)) {
    return { text: w.cacheCold, tone: 'dim' }
  }
  if (isWorking || left === null) {
    return { text: w.cacheWarm(''), tone: 'dim' }
  }
  return { text: w.cacheWarm(leftText(left)) + renewed, tone: left < CACHE_SOON ? 'warning' : 'dim' }
}

type LineOptions = {
  /** 正在回复：缓存不倒计时，每次请求都会续上 */
  isWorking?: boolean
  /** 自动保温续了几次，跟在倒计时后面 */
  renewed?: string
  /** 自动压缩那句；没什么可说的时是 null */
  hint?: Readonly<Hint> | null
  /** 各项的先后 */
  order?: readonly Parts['band'][]
  /** 不画哪几项：关掉的、挤的时候让位的 */
  hides?: readonly string[]
}

const isLimit = (part: string): boolean => /^(five_hour|seven_day)/.test(part)

// 认不得的限额（比如网关的额度）没有自己的位子，跟在认得的后面
const withOthers = (order: readonly string[], limits: readonly Limit[]): string[] => {
  const others = limits.filter(l => !order.includes(l.kind)).flatMap(l => [l.kind, `${l.kind}_reset`])
  const end = order.findLastIndex(isLimit) + 1
  return [...order.slice(0, end), ...others, ...order.slice(end)]
}

/**
 * 往前看的那一行。at 是现在几点（0 表示还不知道：不倒计时、不判断过期）。
 * 有两项的写法要看前面紧挨着谁：重置时间没跟着自己的百分比，就写上是哪个限额；
 * 输出没跟着"本轮几次"，就写上是这一轮的
 */
export const lineOf = (
  g: Readonly<Gauge>,
  turn: Readonly<Tally> | null,
  at: number,
  { isWorking = false, renewed = '', hint = null, order = PARTS.band, hides = [] }: LineOptions = {},
): Seg[] => {
  const w = t().band
  const limits = inOrder(g.limits)
  const parts = withOthers(order, limits).filter(p => !hides.includes(p))
  // "多久前"说的是百分比，跟在最后一个百分比后面
  const lastPercent = parts.findLast(p => limits.some(l => l.kind === p))

  const percentOf = (l: Readonly<Limit>): Seg[] => {
    const key = `limit-${l.kind}`
    const name = limitName(l.kind)
    const raw = limitPercent(l, at)
    const percent = Math.round(raw ?? 0)
    const isOld = l.kind === lastPercent && at > 0 && g.limitsAt !== null && at - g.limitsAt > STALE
    return [
      raw === null
        ? { key, text: `${name} —`, tone: 'dim' }
        : { key, text: `${name} ${percent}%`, tone: toneOf(raw), level: { name, percent } },
      ...(isOld
        ? [{ key: 'limit-age', text: ageText(at - (g.limitsAt ?? 0)), tone: 'dim' as const, isAttached: true }]
        : []),
    ]
  }

  const resetOf = (l: Readonly<Limit>, before: string): Seg[] => {
    const name = limitName(l.kind)
    if (limitPercent(l, at) === null) {
      return parts.includes(l.kind) ? [] : [{ key: `limit-${l.kind}`, text: `${name} —`, tone: 'dim' }]
    }
    if (at === 0 || l.resetsAt === null) {
      return []
    }
    const when = resetText(l.resetsAt, at)
    const isAttached = before === l.kind
    return [{ key: `${RESET}${l.kind}`, text: isAttached ? when : `${name}${when}`, tone: 'dim', isAttached }]
  }

  const segsOf = (part: string, before: string): Seg[] => {
    switch (part) {
      case 'context':
        return g.context === null
          ? [{ key: part, text: t().context('—'), tone: 'dim' }]
          : [{ key: part, text: t().context(`${g.context.percent}%`), tone: toneOf(g.context.percent) }]
      case 'cache':
        return [{ key: part, ...cacheOf(g.cache, at, isWorking, renewed) }]
      case 'requests':
        return [{ key: part, text: turn === null ? w.noTurn : w.turnRequests(turn.requests), tone: 'dim' }]
      case 'output': {
        if (turn === null) {
          return parts.includes('requests') ? [] : [{ key: part, text: w.noTurn, tone: 'dim' }]
        }
        const output = compact(turn.tokens.output)
        const text = before === 'requests' ? t().longTokens.output(output) : w.turnOutput(output)
        return [{ key: part, text, tone: 'dim' }]
      }
      case 'compact':
      case 'compacted':
        return hint?.key === part ? [hint] : []
      default: {
        const own = limits.find(l => l.kind === part)
        const ofReset = limits.find(l => `${l.kind}_reset` === part)
        return own !== undefined ? percentOf(own) : ofReset !== undefined ? resetOf(ofReset, before) : []
      }
    }
  }

  const segs: Seg[] = []
  let before = ''
  for (const part of parts) {
    const own = segsOf(part, before)
    if (own.length > 0) {
      segs.push(...own)
      before = part
    }
  }
  return segs
}

const SEP = ' · '

const isReset = (s: Readonly<Seg>): boolean => s.key.startsWith(RESET)
const isHint = (s: Readonly<Seg>): boolean => s.key === 'compact' || s.key === 'compacted'
// 以前是几点压缩的；刚自动压缩完、标黄的那句不算
const isPast = (s: Readonly<Seg>): boolean => s.key === 'compacted' && s.tone === 'dim'

type Step = {
  /** 进度条画多宽，0 是不画 */
  bar: number
  /** 写前几个重置时间 */
  resets: number
  /** 写不写以前是几点压缩的 */
  hasPast: boolean
}

/**
 * 挤的时候一步一步让，用头一个放得下的：进度条变短；只留头一个重置时间；不写以前是几点压缩的；
 * 不画进度条；重置时间都不写。从第二步起，每一步还不够就去掉"输出"，再去掉"本轮"
 */
const STEPS: readonly Step[] = [
  { bar: 6, resets: Infinity, hasPast: true },
  { bar: 4, resets: Infinity, hasPast: true },
  { bar: 4, resets: 1, hasPast: true },
  { bar: 4, resets: 1, hasPast: false },
  { bar: 0, resets: 1, hasPast: false },
  { bar: 0, resets: 0, hasPast: false },
]

// 这两项每条回复下面也有，地方不够时先走，不管排在哪
const SPARES: readonly (readonly string[])[] = [[], ['output'], ['output', 'requests']]

// 一行有多宽；画进度条的那几项多出一条和一个空格
const lineWidth = (segs: readonly Seg[], bar: number): number =>
  segs.reduce(
    (n, s, i) =>
      n +
      widthOf(s.text) +
      (s.level === undefined || bar === 0 ? 0 : bar + widthOf(' ')) +
      (i > 0 && s.isAttached !== true ? widthOf(SEP) : 0),
    0,
  )

/**
 * 放得下的那些项，和进度条画多宽（0 是不画）。line 画那一行，给它的几项不画。
 * 怎么让都放不下时，从后往前去掉几项；自动压缩那句留到最后
 */
export const fit = (
  line: (without: readonly string[]) => Seg[],
  room: number,
): { segs: Seg[]; bar: number } => {
  const all = line([])
  const resets = all.filter(isReset).map(s => `${s.key.slice(RESET.length)}_reset`)
  const past = all.some(isPast) ? ['compacted'] : []
  let segs = all
  for (const [i, { bar, resets: n, hasPast }] of STEPS.entries()) {
    for (const spare of i === 0 ? SPARES.slice(0, 1) : SPARES) {
      segs = line([...resets.slice(n), ...(hasPast ? [] : past), ...spare])
      if (lineWidth(segs, bar) <= room) {
        return { segs, bar }
      }
    }
  }
  segs = segs.filter(s => !isHint(s) || widthOf(s.text) <= room)
  for (const s of segs.toReversed()) {
    if (!isHint(s) && lineWidth(segs, 0) > room) {
      segs = segs.filter(x => x !== s)
    }
  }
  return { segs, bar: 0 }
}

// ---- 详细模式的三行 ----

type Row = { key: Parts['rows']; label: string; tokens: Readonly<RequestTokens>; requests: number }

// 本次请求、本轮合计、会话累计（含子代理），一个包着一个：
// 请求次数和上面某一行一样，数字就也一样，不重复写
export const rowsOf = (d: Readonly<BandData>, hides: readonly Parts['rows'][] = []): Row[] => {
  if (d.last === null) {
    return []
  }
  const w = t().band
  const turn = d.turn ?? { requests: 0, tokens: d.last }
  const all: Row[] = [
    { key: 'request', label: w.rowRequest, tokens: d.last, requests: 1 },
    { key: 'turn', label: w.rowTurn(turn.requests), tokens: turn.tokens, requests: turn.requests },
    {
      key: 'session',
      label: w.rowSession(d.session.requests, d.agentRequests),
      tokens: d.session.tokens,
      requests: d.session.requests,
    },
  ]
  const rows: Row[] = []
  for (const r of all) {
    if (r.requests > 0 && !hides.includes(r.key) && !rows.some(x => x.requests === r.requests)) {
      rows.push(r)
    }
  }
  return rows
}

// 右边按钮占多宽：每个按钮名两边还有一点空
const buttonsWidth = (...names: string[]): number => names.reduce((n, name) => n + widthOf(name) + 1.5, 0)

const ink = (tone: Tone) => (tone === 'dim' ? { dimColor: true } : { color: tone })

export const band = (on: On): void => {
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.surface !== 'desktop' || e.props.hasSurvey) {
      return next(e)
    }
    const prefs = await getSettings($)
    if (prefs.isBandHidden) {
      return next(e)
    }
    // 记录文件每读到新内容、每次请求结束、每次引擎推来读数、倒计时每走一秒，都重画
    await watchScan($)
    const meter = await getMeter($)
    const data = bandData(meter)
    const g = await getGauge($)
    const at = await getNow($)
    const { isWorking } = e.props
    // 5 分钟的缓存过期了，有摘要也不换
    const summaryAt = g.cache?.ttl === '1h' ? await summaryTime($) : null
    const { times } = await getKeep($)
    const w = t().band
    const max = await keepTimesHere($)
    const renewed = times === 0 || max === 0 ? '' : w.renewed(times, Math.max(times, max))
    const hides = prefs.hides.band
    const hint = compactHint(compactData(meter), { summaryAt, at, isWorking }, hides)
    const order = bandOrder(prefs.bandOrder)
    const { segs, bar: barWidth } = fit(
      without => lineOf(g, data.turn, at, { isWorking, renewed, hint, order, hides: [...hides, ...without] }),
      e.props.bodyColumns - buttonsWidth(w.settings, w.more),
    )
    // 详细模式的三行，总行数不超过横栏给的
    const rows = prefs.isBandDetailed ? rowsOf(data, prefs.hides.rows).slice(0, Math.max(0, e.props.maxRows - 1)) : []

    const labelCells = rows.length === 0 ? 0 : Math.max(...rows.map(r => cells(r.label))) + 2
    const room = e.props.bodyColumns - labelCells - buttonsWidth(w.hide)
    const tokensText = rows.every(r => cells(longText(r.tokens)) <= room) ? longText : shortText

    const ui = $.ui.resolve(e)
    const { Box, Button, Text } = ui
    // 一项：平时一段字；要画进度条的，名字、进度条、百分比
    const item = (s: Readonly<Seg>) =>
      barWidth === 0 || s.level === undefined
        ? [
            <Text key={s.key} {...ink(s.tone)} tabular>
              {s.text}
            </Text>,
          ]
        : [
            <Text key={`${s.key}-name`} {...ink(s.tone)}>
              {`${s.level.name} `}
            </Text>,
            bar(ui, e.surface, `${s.key}-bar`, s.level.percent, barWidth),
            <Text key={s.key} {...ink(s.tone)} tabular>
              {` ${s.level.percent}%`}
            </Text>,
          ]
    // 那一行的宽度是估的：万一估少了，里面这层不缩、外面那层切掉末尾一点，免得每一项都折成两行
    return (
      <Box flexDirection="column">
        <Box key="line" flexDirection="row">
          <Box flexGrow={1} flexShrink={1} overflow="hidden" flexDirection="row">
            <Box flexShrink={0} flexDirection="row" alignItems="center">
              {segs.flatMap((s, i) => [
                ...(i > 0 && s.isAttached !== true
                  ? [
                      <Text key={`sep-${s.key}`} dimColor>
                        {SEP}
                      </Text>,
                    ]
                  : []),
                ...item(s),
              ])}
            </Box>
          </Box>
          <Button
            key="settings"
            label={w.settings}
            plain
            dimColor
            onPress={async () => {
              if (!(await openPanel($)).isPlaced) {
                await $.ui.toast(t().panel.noRoom)
              }
            }}
          />
          <Button
            key="detail"
            label={w.more}
            plain
            dimColor
            onPress={async () => {
              if (!(await openDetail($)).isPlaced) {
                await $.ui.toast(t().detail.noRoom)
              }
            }}
          />
        </Box>
        {rows.map((r, i) => (
          <Box key={r.key} flexDirection="row">
            <Box width={labelCells} flexShrink={0}>
              <Text dimColor>{r.label}</Text>
            </Box>
            <Box flexGrow={1} flexShrink={1}>
              <Text dimColor tabular wrap="truncate">
                {tokensText(r.tokens)}
              </Text>
            </Box>
            {i === 0 ? (
              <Button
                key="hide"
                label={w.hide}
                plain
                dimColor
                onPress={async () => {
                  await changeSettings($, s => ({ ...s, isBandHidden: true }))
                  $.ui.toast(t().band.hidden)
                }}
              />
            ) : null}
          </Box>
        ))}
      </Box>
    )
  })
}
