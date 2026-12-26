// 每条消息的统计：挂在每一轮最后一段文字回复的下面，旧消息也有。
// 右边"明细"按钮展开这一轮的每次请求，子代理合成一行。
// 统计里的每一项都能在设置面板里单独关掉；展开的明细总是全写
// 画界面时只查表，不调用会写东西的功能

import { atom, read, update } from 'claude-code'
import type { On } from 'claude-code'

import type { Parts, Rates, RequestTokens } from '../types'
import type { AgentSum } from './agents'
import { compact, contextOf, contextText, durationText, isLowHit, longText, modelName, tokenTexts } from './format'
import { footData, watchScan, windowSize } from './ledger'
import { t as words } from './lang'
import { isLastTurnRunning } from './live'
import { footParts, getSettings } from './settings'
import { getRates, shareOf } from './share'
import type { Req, TurnStats } from './transcript'

// 展开了明细的回复（界面上的 id），最多记 EXPANDED_MAX 个
const expanded = atom({ plugin: 'nest-egg', key: 'expanded' } as const, [] as string[])
const EXPANDED_MAX = 50

const toggled = (list: readonly string[], id: string): string[] =>
  list.includes(id) ? list.filter(x => x !== id) : [...list.slice(-(EXPANDED_MAX - 1)), id]

// 占限额百分之几。本来就是估的，最多写一位小数
const percentText = (percent: number): string => {
  const tenths = Math.round(percent * 10) / 10
  const w = words().foot
  return tenths === 0 ? w.tiny : w.about(String(tenths < 10 ? tenths : Math.round(percent)))
}

type FootOptions = {
  /** 占两种限额各百分之几；算不出来时是 null */
  shares: Readonly<Record<keyof Rates, number | null>>
  /** 这一轮还没回完，数字是到目前为止的 */
  isLive: boolean
  /** 精简写法 */
  isShort: boolean
  /** 关掉了哪几项 */
  hides: readonly Parts['foot'][]
}

// 这一行写哪几项，每项的字
const footTexts = (
  t: Readonly<TurnStats>,
  agents: Readonly<AgentSum>,
  { shares, isLive, isShort, hides }: FootOptions,
): string[] => {
  const w = words().foot
  const parts = footParts(isShort).filter(p => !hides.includes(p))
  const five = shares.five_hour === null || !parts.includes('share') ? null : percentText(shares.five_hour)
  const week = shares.seven_day === null || !parts.includes('week_share') ? null : percentText(shares.seven_day)
  // null 是这一轮没有这一项
  const texts: Record<Parts['foot'], string | null> = {
    requests: w.requests(t.requests.length),
    time: t.durationMs === null ? null : w.time(durationText(t.durationMs)),
    // 两种限额都有就写在一起
    share: five === null ? null : week === null ? w.share(five) : w.shares(five, week),
    week_share: five !== null || week === null ? null : w.weekShare(week),
    total: w.total(compact(contextOf(t.tokens))),
    ...tokenTexts(t.tokens),
    context: contextText(t.contextTokens, windowSize()),
    // 模型只在和上一轮不同时写
    model: t.isModelChanged && t.models.length > 0 ? t.models.map(modelName).join(words().listSep) : null,
    agents:
      agents.agents === 0
        ? null
        : isShort
          ? w.agents(agents.agents)
          : w.agentsRequests(agents.agents, agents.requests),
  }
  return [isLive ? w.live : null, ...parts.map(p => texts[p])].filter(x => x !== null)
}

// 明细里的一行；这一轮用了不止一个模型时，每行写上模型
const requestText = (r: Readonly<Req>, i: number, isMixed: boolean): string =>
  `${i + 1}. ${isMixed ? `${modelName(r.model)} · ` : ''}${longText(r.tokens)}`

const agentsText = (a: Readonly<AgentSum>): string =>
  words().foot.agentsRow(a.agents, a.requests, longText(a.tokens))

// 平时灰字；命中率低时变黄
const ink = (t: Readonly<RequestTokens>) => (isLowHit(t) ? { color: 'warning' } : { dimColor: true })

export const foot = (on: On): void => {
  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    if (e.surface !== 'desktop') {
      return next(e)
    }
    const id = e.requestId
    try {
      const prefs = await getSettings($)
      if (prefs.isFootOff || prefs.historyScope === 'live') {
        return next(e)
      }
      // 记录文件每读到新内容就重画
      await watchScan($)
      const data = footData(id)
      if (data === undefined) {
        return next(e)
      }
      const isOpen = (await read($, expanded)).includes(id)
      const { stats, agents, cost } = data
      const sentAt = stats.requests.at(-1)?.at ?? stats.startedAt
      const rates = await getRates($)
      const share = (kind: keyof Rates) =>
        prefs.historyScope !== 'all' || cost === null || sentAt === null ? null : shareOf(rates, kind, cost, sentAt)
      const hides = prefs.hides.foot
      const line = footTexts(stats, agents, {
        shares: { five_hour: share('five_hour'), seven_day: share('seven_day') },
        isLive: data.isLast && isLastTurnRunning(),
        isShort: prefs.isFootShort,
        hides,
      })

      const tone = hides.includes('hit') ? { dimColor: true } : ink(stats.tokens)

      const { Box, Button, Text } = $.ui.resolve(e)
      const reply = await next(e)
      const isMixed = stats.models.length > 1
      return (
        <Box flexDirection="column">
          {reply}
          <Box flexDirection="row">
            {/* 一项一个 Text：地方不够时整项换到下一行，不从一项的中间断开 */}
            {line.length === 0 ? null : (
              <Box key="line" flexDirection="row" flexWrap="wrap" flexShrink={1}>
                {line.map((text, i) => (
                  <Text key={`part-${i}`} {...tone} tabular>
                    {i < line.length - 1 ? `${text} · ` : text}
                  </Text>
                ))}
              </Box>
            )}
            <Button
              key="detail"
              label={isOpen ? words().foot.less : words().foot.more}
              plain
              dimColor
              onPress={async () => {
                await update($, expanded, list => toggled(list, id))
              }}
            />
          </Box>
          {isOpen
            ? stats.requests.map((r, i) => (
                <Box key={`request-${i}`}>
                  <Text {...ink(r.tokens)} tabular>
                    {requestText(r, i, isMixed)}
                  </Text>
                </Box>
              ))
            : null}
          {isOpen && agents.agents > 0 ? (
            <Box key="agents">
              <Text {...ink(agents.tokens)} tabular>
                {agentsText(agents)}
              </Text>
            </Box>
          ) : null}
        </Box>
      )
    } catch {
      // 出了问题就照原样画回复，不挡住内容
      return next(e)
    }
  })
}
