// 详情面板。先是所有会话共用的：账号的额度用了多少，最近几天每天约花了多少（history.ts）；
// 再是这个会话的：花了多少、花在哪，最近几轮、每次请求，子代理和幕后请求，数字都来自账本
// （ledger.ts），和横栏、回复下面的统计是同一份。费用是按官方价格估算的，只在这里显示。
// 从横栏右边的"详情"，或者 /nest-egg 打开

import { atom, read, update } from 'claude-code'
import type { EngineInterface, On, UiOpenResult } from 'claude-code'

import type { DetailView, Limit } from '../types'
import { causeText } from './alerts'
import { bar, toneOf } from './bar'
import type { CallKind } from './calls'
import { chart } from './chart'
import {
  add,
  clockText,
  compact,
  contextOf,
  contextText,
  dateText,
  durationText,
  hitRate,
  isLowHit,
  longText,
  modelName,
  shortText,
  whenText,
} from './format'
import { getGauge, inOrder, limitPercent } from './gauge'
import { isFirstRead, lastDays, refreshHistory, watchHistory } from './history'
import type { DayUse } from './history'
import { limitName, t } from './lang'
import { detailData, wasKept, watchScan, windowSize } from './ledger'
import type { AgentDetail, DetailData, TurnDetail } from './ledger'
import { getMeter, isLastTurnRunning } from './live'
import { isPaneOpen, NOTE_LINES, openPane } from './pane'
import { addBills, NO_BILL, PRICE_DATE, searchesOf, sumBills, totalCost } from './price'
import type { Bill } from './price'
import { getSettings } from './settings'
import type { Title } from './title'
import type { MainReq } from './transcript'

const DETAIL = 'nest-egg-detail'

/** 先列这么多轮、这么多个子代理，点"更早的"再加这么多 */
const PAGE = 10
/** 最多同时点开这么多轮；一轮里最多列这么多次请求（一个面板最多画 10 万字） */
const OPEN_MAX = 5
const REQUESTS_MAX = 100

/** 用量图能选的天数 */
const RANGES = [7, 30] as const

const START: DetailView = { open: [], turns: PAGE, agents: PAGE, days: 7, isDayListOpen: false }
const view = atom({ plugin: 'nest-egg', key: 'detail' } as const, START, { shape: 'detail-2' })

/** 打开详情面板，让它出现在眼前 */
export async function openDetail($: EngineInterface): Promise<UiOpenResult> {
  // 所有会话的用量在后面读，不等它
  void refreshHistory($).catch(() => undefined)
  return openPane($, DETAIL)
}

/** 面板开着的话，所有会话的用量再读一遍新增的部分；没开着就不读 */
export async function followHistory($: EngineInterface): Promise<void> {
  try {
    if (await isPaneOpen($, DETAIL)) {
      await refreshHistory($)
    }
  } catch {
    // 问不到面板开没开着：下次再读
  }
}

// ---- 数字写成字 ----

const money = (x: number): string => (x === 0 ? '$0' : x < 0.01 ? '<$0.01' : `$${x.toFixed(2)}`)

// 用的模型都没有价格
const isUnpriced = (b: Readonly<Bill>): boolean => b.unpriced > 0 && b.unpriced === b.requests

const costOf = (b: Readonly<Bill>): string => (isUnpriced(b) ? t().detail.noPrice : money(totalCost(b.costs)))

const aboutText = (b: Readonly<Bill>): string => (isUnpriced(b) ? costOf(b) : t().detail.about(costOf(b)))

const joined = (parts: readonly (string | null)[]): string => parts.filter(x => x !== null && x !== '').join(' · ')

const totalOf = (d: Readonly<DetailData>): Bill => sumBills([d.total.main, d.total.agents, d.total.calls])

/** 一句概要：约 $12.34 · 320 次请求 · 命中 97%；还没有请求时为 null */
export const summaryText = (): string | null => {
  const d = detailData()
  if (d === null) {
    return null
  }
  const w = t()
  const all = totalOf(d)
  return joined([aboutText(all), w.foot.requests(all.requests), w.longTokens.hit(hitRate(all.tokens))])
}

const titleText = ({ kind, text }: Readonly<Title>): string => {
  const w = t().detail.titles
  switch (kind) {
    case 'text':
    case 'command':
      return text
    case 'task':
      return w.task(text)
    case 'schedule':
      return w.schedule(text)
    case 'image':
      return w.image
    case 'none':
      return w.none
  }
}

const modelsText = (models: readonly string[]): string => models.map(modelName).join(t().listSep)

const callName = ({ kind, name }: Readonly<CallKind>): string => {
  const w = t().detail.calls.kinds
  return kind === 'plugin' ? w.plugin(name) : kind === 'other' ? name : w[kind]
}

// 命中率低的那次请求，为什么没读到缓存
const lowText = (r: Readonly<MainReq>): string | null => {
  if (!isLowHit(r.tokens) || r.cause === null) {
    return null
  }
  const w = t().detail.turns
  const { kind } = r.cause
  return w.low(kind === 'first' || kind === 'compacted' ? w.why[kind] : (causeText(r.cause, wasKept(r)) ?? ''))
}

// ---- 画 ----

export const detail = (on: On): void => {
  on('ui.render', { component: 'Pane', requestId: DETAIL }, async ($, e) => {
    const ui = $.ui.resolve(e)
    const { Box, Button, Text } = ui
    // 记录文件每读到新内容、每次改设置（比如换语言）、每次引擎推来读数都重画
    await watchScan($)
    await watchHistory($)
    const prefs = await getSettings($)
    const { limits, limitsAt, sessionUsd, lastMiss } = await getGauge($)
    const w = t().detail
    const isWidget = e.props.placement === 'widget'

    const note = (key: string, text: string) => (
      <Text key={key} dimColor size="footnote" maxLines={NOTE_LINES}>
        {text}
      </Text>
    )

    const section = (key: string, title: string, children: unknown[]) => (
      <Box key={key} flexDirection="column" gap="md">
        <Text weight="semibold">{title}</Text>
        {children as never}
      </Box>
    )

    // 额度：每种限额一条进度条，写明几点重置、用了多少；没有限额的账号不写
    const now = await $.clock.now()
    const limit = (l: Readonly<Limit>) => {
      const percent = limitPercent(l, now)
      const tone = toneOf(percent ?? 0)
      const reset = percent === null ? w.quota.wasReset : w.quota.resets
      return (
        <Box key={l.kind} flexDirection="column" gap="xs">
          <Box flexDirection="row" justifyContent="space-between" columnGap="md">
            <Text>{limitName(l.kind)}</Text>
            <Text tabular>
              {l.resetsAt === null ? null : <Text dimColor>{`${reset(whenText(l.resetsAt, now))}  `}</Text>}
              <Text {...(tone === 'dim' ? {} : { color: tone })}>{percent === null ? '—' : `${Math.round(percent)}%`}</Text>
            </Text>
          </Box>
          {bar(ui, e.surface, 'bar', percent, '100%')}
        </Box>
      )
    }
    const quota =
      limits.length === 0 || limitsAt === null
        ? null
        : section('quota', w.quota.title, [
            note('note', w.quota.note(whenText(limitsAt, now))),
            ...inOrder(limits).map(limit),
          ])

    const v = await read($, view)

    // 左边是名字和数，右边是费用
    const row = (key: string, name: string, count: string, cost: string) => (
      <Box key={key} flexDirection="row" justifyContent="space-between" columnGap="md">
        <Text>
          {name}
          <Text dimColor tabular>{`  ${count}`}</Text>
        </Text>
        <Text tabular>{cost}</Text>
      </Box>
    )

    // 一共约多少钱，下面是几次请求、多少 token、命中率
    const sum = (b: Readonly<Bill>, notes: unknown[]) => (
      <Box key="total" flexDirection="column" gap="xs">
        <Text size="title" weight="semibold" tabular>
          {aboutText(b)}
        </Text>
        <Text key="line" dimColor tabular>
          {joined([
            t().foot.requests(b.requests),
            t().foot.total(compact(contextOf(b.tokens))),
            t().longTokens.hit(hitRate(b.tokens)),
          ])}
        </Text>
        {notes as never}
        {b.unpriced === 0 ? null : note('unpriced', w.unpriced(b.unpriced))}
      </Box>
    )

    // 所有会话：最近几天一共多少，每天一根柱子，各个模型多少，每天的数
    const words = w.history
    const usage = (list: readonly DayUse[]) => {
      const bill = sumBills(list.map(d => d.bill))
      if (bill.requests === 0) {
        return [note('none', words.none(list.length))]
      }
      const models = new Map<string, Bill>()
      for (const d of list) {
        for (const [name, b] of Object.entries(d.models)) {
          models.set(name, addBills(models.get(name) ?? NO_BILL, b))
        }
      }
      const cost = (d: Readonly<DayUse>) => totalCost(d.bill.costs)
      const top = Math.max(...list.map(cost))
      const last = list.length - 1
      return [
        sum(bill, [note('note', words.note)]),
        ...(top === 0
          ? []
          : [
              chart(
                ui,
                e.surface,
                list.map(d => ({
                  key: `day-${d.start}`,
                  value: cost(d),
                  name: dateText(d.start),
                  about: `${costOf(d.bill)} · ${w.times(d.bill.requests)}`,
                })),
                money(top),
                // 天数少时每根下面写几号，多了只写头尾
                list.length === RANGES[0]
                  ? list.map((d, i) => (i === last ? words.today : String(new Date(d.start).getDate())))
                  : [dateText(list[0]!.start), words.today],
              ),
            ]),
        <Box key="models" flexDirection="column" gap="xs">
          {[...models]
            .sort((a, b) => totalCost(b[1].costs) - totalCost(a[1].costs))
            .map(([name, b]) => row(name, name, w.times(b.requests), costOf(b)))}
        </Box>,
        <Box key="list" flexDirection="column" gap="xs">
          <Button
            key="day-list"
            plain
            onPress={async () => {
              await update($, view, s => ({ ...s, isDayListOpen: !s.isDayListOpen }))
            }}
          >
            <Text>{`${v.isDayListOpen ? '▾' : '▸'} ${words.list}`}</Text>
          </Button>
          {v.isDayListOpen
            ? [...list]
                .reverse()
                .filter(d => d.bill.requests > 0)
                .map(d => row(`list-${d.start}`, dateText(d.start), w.times(d.bill.requests), costOf(d.bill)))
            : null}
        </Box>,
      ]
    }
    const list = lastDays(v.days, now)
    const history =
      prefs.historyScope !== 'all' || (list === null && !isFirstRead()) ? null : (
        <Box key="history" flexDirection="column" gap="md">
          <Box flexDirection="row" flexWrap="wrap" alignItems="center" justifyContent="space-between" columnGap="md">
            <Text weight="semibold">{words.title}</Text>
            <Box flexDirection="row" gap="xs">
              {RANGES.map(n => (
                <Button
                  key={`days-${n}`}
                  label={words.range(n)}
                  variant={n === v.days ? 'primary' : 'secondary'}
                  onPress={async () => {
                    await update($, view, s => ({ ...s, days: n }))
                  }}
                />
              ))}
            </Box>
          </Box>
          {list === null ? note('reading', words.reading) : usage(list)}
        </Box>
      )

    if (prefs.historyScope === 'live') {
      const m = await getMeter($)
      const wBand = t().band
      const turn = m.turn
      const live = turn === null ? null : section('live', joined([
        turn.requests > 0 ? wBand.rowTurn(turn.requests) : w.liveTurn,
        m.durationMs === null ? null : t().foot.time(durationText(m.durationMs)),
      ]), [
        note('tokens', longText(turn.tokens)),
        note('count', wBand.rowSession(m.session.requests + m.agents.requests, m.agents.requests)),
        note('usage', longText(add(m.session.tokens, m.agents.tokens))),
      ])
      return (
        <Box flexDirection="column" gap="md">
          {quota}
          {live}
          {sessionUsd == null ? null : note('engine', w.engineCost(money(sessionUsd)))}
          {lastMiss == null ? null : note('miss', w.lastMiss(t().alerts.why[lastMiss]))}
          {note('privacy', w.liveOnly)}
        </Box>
      )
    }
    const data = detailData()
    if (data === null) {
      // 收到过请求、记录文件里却没有：读不到，或者格式变了读不懂
      const isUnread = (await getMeter($)).session.requests > 0
      const empty = note('empty', isUnread ? w.unread : w.empty)
      return isWidget || (quota === null && history === null) ? (
        empty
      ) : (
        <Box flexDirection="column" gap="xl">
          {quota}
          {history}
          {empty}
        </Box>
      )
    }
    if (isWidget) {
      return <Text tabular>{summaryText()}</Text>
    }

    const all = totalOf(data)

    // 一共多少，谁花的
    const { main, agents, calls } = data.total
    const parts = [
      row('main', w.main, w.times(main.requests), costOf(main)),
      ...(agents.requests === 0
        ? []
        : [row('agents', t().foot.agents(data.agents.length), w.times(agents.requests), costOf(agents))]),
      ...(calls.requests === 0 ? [] : [row('calls', w.calls.title, w.times(calls.requests), costOf(calls))]),
    ]
    const overview = section('overview', w.session, [
      sum(all, [note('estimate', w.estimate)]),
      ...(parts.length === 1
        ? []
        : [
            <Box key="parts" flexDirection="column" gap="xs">
              {parts}
            </Box>,
          ]),
    ])

    // 花在哪：四项 token、网页搜索、命中率，每个数字配一句说明
    const kind = (key: string, x: { name: string; note: string }, count: string, cost: string) => (
      <Box key={key} flexDirection="column">
        {row('row', x.name, count, cost)}
        {note('note', x.note)}
      </Box>
    )
    const k = w.kinds
    const kinds = section('kinds', k.title, [
      kind('input', k.input, compact(all.tokens.input), money(all.costs.input)),
      kind('output', k.output, compact(all.tokens.output), money(all.costs.output)),
      kind('cacheRead', k.cacheRead, compact(all.tokens.cacheRead), money(all.costs.cacheRead)),
      kind('cacheWrite', k.cacheWrite, compact(all.tokens.cacheWrite), money(all.costs.cacheWrite)),
      ...(all.costs.search === 0
        ? []
        : [kind('search', k.search, w.searches(searchesOf(all.costs)), money(all.costs.search))]),
      kind('hit', k.hit, hitRate(all.tokens), ''),
    ])

    // 一次请求：第几次、几点、费用，下面是四项 token
    const request = (r: Readonly<MainReq>, i: number, isMixed: boolean) => {
      const low = lowText(r)
      const ink = isLowHit(r.tokens) ? { color: 'warning' } : { dimColor: true }
      return (
        <Box key={`request-${i}`} flexDirection="column">
          <Box flexDirection="row" justifyContent="space-between" columnGap="md">
            <Text size="footnote" tabular>
              {joined([`${i + 1}. ${r.at === null ? '' : clockText(r.at)}`, isMixed ? modelName(r.model) : null])}
            </Text>
            <Text size="footnote" tabular>
              {r.costs === null ? w.noPrice : money(totalCost(r.costs))}
            </Text>
          </Box>
          <Text size="footnote" {...ink} tabular maxLines={NOTE_LINES}>
            {shortText(r.tokens)}
          </Text>
          {low === null ? null : (
            <Text size="footnote" color="warning" maxLines={NOTE_LINES}>
              {low}
            </Text>
          )}
        </Box>
      )
    }

    // 点开的一轮：合计、子代理，再是每次请求
    const opened = ({ stats, agents: own }: Readonly<TurnDetail>) => {
      const skipped = Math.max(0, stats.requests.length - REQUESTS_MAX)
      const isMixed = stats.models.length > 1
      const ownBill = sumBills(own.map(a => a.bill))
      return (
        <Box key="opened" flexDirection="column" gap="xs" paddingLeft="md">
          {note(
            'about',
            joined([
              stats.durationMs === null ? null : t().foot.time(durationText(stats.durationMs)),
              modelsText(stats.models),
              contextText(stats.contextTokens, windowSize()),
            ]),
          )}
          {note('tokens', longText(stats.tokens))}
          {own.length === 0 ? null : note('agents', w.turns.agents(own.length, ownBill.requests, costOf(ownBill)))}
          {skipped === 0 ? null : note('skipped', w.turns.skipped(skipped))}
          {stats.requests.slice(skipped).map((r, i) => request(r, skipped + i, isMixed))}
        </Box>
      )
    }

    const turn = (x: Readonly<TurnDetail>, isLast: boolean) => {
      const { stats } = x
      const isOpen = v.open.includes(stats.id)
      const at = stats.startedAt ?? stats.requests[0]?.at ?? null
      const lows = stats.requests.filter(r => isLowHit(r.tokens)).length
      return (
        <Box key={stats.id} flexDirection="column" gap="xs">
          <Button
            key={`turn-${stats.id}`}
            plain
            onPress={async () => {
              await update($, view, s => ({
                ...s,
                open: s.open.includes(stats.id)
                  ? s.open.filter(id => id !== stats.id)
                  : [...s.open.slice(-(OPEN_MAX - 1)), stats.id],
              }))
            }}
          >
            <Box flexDirection="column">
              <Box flexDirection="row" justifyContent="space-between" columnGap="md">
                <Text wrap="truncate-end">{`${isOpen ? '▾' : '▸'} ${titleText(stats.title)}`}</Text>
                <Text tabular>{costOf(sumBills([x.bill, ...x.agents.map(a => a.bill)]))}</Text>
              </Box>
              <Text size="footnote" dimColor tabular>
                {joined([
                  at === null ? null : whenText(at, now),
                  isLast && isLastTurnRunning() ? t().foot.live : null,
                  w.times(stats.requests.length),
                  t().longTokens.hit(hitRate(stats.tokens)),
                  x.agents.length === 0 ? null : t().foot.agents(x.agents.length),
                ])}
                {lows === 0 ? null : <Text color="warning">{` · ${w.turns.lows(lows)}`}</Text>}
              </Text>
            </Box>
          </Button>
          {isOpen ? opened(x) : null}
        </Box>
      )
    }

    // 旧的在前的一列，取最近几个，新的在前
    const newest = <T,>(list: readonly T[], n: number): T[] => list.slice(-n).reverse()
    const more = (key: 'turns' | 'agents', total: number, label: (n: number) => string) =>
      total <= v[key]
        ? []
        : [
            <Box key="more" flexDirection="row">
              <Button
                key={`more-${key}`}
                label={label(total - v[key])}
                onPress={async () => {
                  await update($, view, s => ({ ...s, [key]: s[key] + PAGE }))
                }}
              />
            </Box>,
          ]
    const last = data.turns.at(-1)
    const turns = section('turns', w.turns.title, [
      note('note', w.turns.note),
      ...newest(data.turns, v.turns).map(x => turn(x, x === last)),
      ...more('turns', data.turns.length, w.turns.more),
    ])

    const agent = (a: Readonly<AgentDetail>) => (
      <Box key={a.id} flexDirection="column">
        <Box flexDirection="row" justifyContent="space-between" columnGap="md">
          <Text wrap="truncate-end">{a.name === '' ? w.agents.unnamed : a.name}</Text>
          <Text tabular>{costOf(a.bill)}</Text>
        </Box>
        {note(
          'line',
          joined([modelsText(a.models), w.times(a.bill.requests), t().longTokens.hit(hitRate(a.bill.tokens))]),
        )}
      </Box>
    )

    return (
      <Box flexDirection="column" gap="xl">
        {quota}
        {history}
        {overview}
        {kinds}
        {turns}
        {data.agents.length === 0
          ? null
          : section('agents', w.agents.title, [
              note('note', w.agents.note),
              ...newest(data.agents, v.agents).map(agent),
              ...more('agents', data.agents.length, w.agents.more),
            ])}
        {data.calls.length === 0
          ? null
          : section('calls', w.calls.title, [
              note('note', w.calls.note),
              ...[...data.calls]
                .sort((a, b) => totalCost(b.bill.costs) - totalCost(a.bill.costs))
                .map(c => row(`${c.kind}-${c.name}`, callName(c), w.times(c.bill.requests), costOf(c.bill))),
            ])}
        <Box key="notes" flexDirection="column" gap="xs">
          {data.isContinued ? note('continued', w.continued) : null}
          {note('missing', w.missing)}
          {note('prices', w.prices(PRICE_DATE))}
        </Box>
      </Box>
    )
  })
}
