// 横栏上的自动压缩提示：快要压缩了就先说一声，平时写上次是几点压缩的。
//
// Claude Code 什么时候自动压缩（2.1.358 上核对过，见 PLAN.md 的 0.9.3、0.9.7、0.9.13 三节）：
// - 上下文到了压缩线，下一次请求之前
// - 上下文 20 万以上、1 小时的缓存、摘要写好了：闲满一小时，你再发消息的时候。趁你不在写的摘要，
//   从最后一次请求发出算起；干活时就写好的（快到压缩线了），从最后一次回复写完算起

import type { Parts } from '../types'
import type { Tone } from './bar'
import { compact, pastText } from './format'
import { t } from './lang'
import type { CompactData } from './ledger'

/** 离压缩线还剩这么多（占压缩线的比例）就开始提示：Claude Code 也差不多从这时起提前写摘要 */
const NEAR = 0.12

const HOUR = 3_600_000

/** 回复写完过了这么久才写的摘要，是趁你不在写的（Claude Code 等 54 分钟才写） */
const AWAY = 5 * 60_000

/** 横栏上的一句：快要压缩了（compact），或者上次是几点压缩的（compacted） */
export type Hint = { key: Extract<Parts['band'], 'compact' | 'compacted'>; text: string; tone: Tone }

type HintOptions = {
  /** 摘要是几点开始写的：有了它，你闲满一小时再发消息就会换上。没有、用不上是 null，不知道几点写的是 0 */
  summaryAt: number | null
  /** 现在几点，0 是还不知道 */
  at: number
  /** 正在回复 */
  isWorking: boolean
}

// 快要压缩了：写什么；还早就是 null
const soonOf = (
  { line, used, sentAt, endedAt }: Readonly<CompactData>,
  { summaryAt, at, isWorking }: Readonly<HintOptions>,
): Hint | null => {
  const w = t().band
  const hint = (text: string, tone: Tone = 'warning'): Hint => ({ key: 'compact', text, tone })
  const left = line === 0 || used === null ? Infinity : line - used
  if (left <= 0) {
    return hint(isWorking ? w.compactNow : w.compactNext)
  }
  const isAway = summaryAt !== null && endedAt !== null && summaryAt - endedAt > AWAY
  const from = isAway ? (sentAt ?? endedAt) : endedAt
  const idle = summaryAt !== null && !isWorking && at > 0 && from !== null ? at - from : null
  if (idle !== null && idle >= HOUR) {
    return hint(w.compactNext)
  }
  if (left <= line * NEAR) {
    return hint(w.compactIn(compact(Math.ceil(left / 1000) * 1000)))
  }
  return idle === null ? null : hint(w.compactIdle, 'dim')
}

/** 横栏上写哪一句；没什么可说的、都关掉了，就是 null */
export const compactHint = (
  c: Readonly<CompactData>,
  options: Readonly<HintOptions>,
  hides: readonly Parts['band'][],
): Hint | null => {
  const soon = hides.includes('compact') ? null : soonOf(c, options)
  if (soon !== null || c.last === null || options.at === 0 || hides.includes('compacted')) {
    return soon
  }
  // 自动压缩以后，头一轮标黄：这一轮起，前面的对话只剩摘要了
  const { at, isAuto, isFresh } = c.last
  const text = t().band.compacted(pastText(at, options.at), isAuto)
  return { key: 'compacted', text, tone: isAuto && isFresh ? 'warning' : 'dim' }
}
