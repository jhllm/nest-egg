// 消息框旁边空白处的小标记：一个百分比，越过 70% 变黄、90% 变红。写上下文占用，或者一种限额，在设置面板里选。
// 默认不显示（/nest-egg 标记 打开）。宽度固定，数字变了不挤动别的东西；地方不够就不画

import type { On } from 'claude-code'

import { cells } from './format'
import { getGauge, getNow, limitPercent } from './gauge'
import { limitName, t } from './lang'
import { getSettings } from './settings'

/** 小标记的字：放得下就带名字，否则只有百分比；都放不下为 null */
export const badgeText = (name: string, percent: number | null, maxColumns: number): string | null => {
  const p = (percent === null ? '—' : `${percent}%`).padStart(4)
  const full = `${name}${p}`
  return maxColumns >= cells(full) ? full : maxColumns >= 4 ? p : null
}

export const badge = (on: On): void => {
  on('ui.render', { component: 'BesidePrompt' }, async ($, e, next) => {
    const { isBadgeOn, badgePart } = await getSettings($)
    if (e.surface !== 'desktop' || !isBadgeOn) {
      return next(e)
    }
    const g = await getGauge($)
    const limit = g.limits.find(l => l.kind === badgePart)
    const raw =
      badgePart === 'context' ? g.context?.percent : limit === undefined ? null : limitPercent(limit, await getNow($))
    const percent = raw === null || raw === undefined ? null : Math.round(raw)
    const text = badgeText(badgePart === 'context' ? t().badge : limitName(badgePart), percent, e.props.maxColumns)
    if (text === null) {
      return next(e)
    }
    const { Text } = $.ui.resolve(e)
    const p = percent ?? 0
    return p >= 90 ? (
      <Text color="error" tabular>
        {text}
      </Text>
    ) : p >= 70 ? (
      <Text color="warning" tabular>
        {text}
      </Text>
    ) : (
      <Text dimColor tabular>
        {text}
      </Text>
    )
  })
}
