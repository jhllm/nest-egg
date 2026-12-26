// /nest-egg 命令：打开详情面板、设置面板，或者直接开关横栏和各处统计、换写法、调提醒、换语言。
// 设置都是所有会话共用的
// 中文和英文的说法都认，跟现在是哪种界面语言无关

import type { EngineInterface, On } from 'claude-code'

import type { Prefs } from '../types'
import { alertCommand } from './alerts'
import { autoWarmCommand } from './autowarm'
import { openDetail, summaryText } from './detail'
import { langPrefOf, t } from './lang'
import { COMMAND, setLang } from './menu'
import { openPanel } from './panel'
import { changeSettings, getSettings } from './settings'
import type { Switch } from './settings'
import { keepWarm } from './warm'
import { autoTestResult, cancelAutoTest, isAutoTestRunning, startAutoTest } from './warmtest'

const SUBS = {
  usage: ['详情', '明细', '用量', 'usage', 'stats'],
  settings: ['设置', '面板', 'settings', 'setting', 'panel'],
  band: ['横栏', 'bar', 'band'],
  detail: ['详细', 'detail', 'details'],
  foot: ['落款', 'footer', 'foot'],
  spin: ['转圈', 'spinner', 'spin'],
  badge: ['标记', 'badge'],
  alert: ['提醒', 'alert', 'alerts'],
  lang: ['语言', 'lang', 'language'],
  warm: ['保温', 'warm'],
  clearStats: ['清理统计', 'clear-stats'],
}

const WARM_SUBS = {
  auto: ['自动', 'auto'],
  test: ['自动测', 'test'],
  result: ['结果', 'result'],
  cancel: ['取消', 'cancel'],
}

// 这个词是哪个子命令
const subOf = <K extends string>(subs: Readonly<Record<K, readonly string[]>>, word: string): K | undefined =>
  (Object.keys(subs) as K[]).find(k => subs[k].includes(word.toLowerCase()))

const usage = (): string => t().usage.join('\n')

// 每条消息的统计：完整 → 精简 → 关 → 完整
const nextFoot = (s: Readonly<Prefs>): Prefs =>
  s.isFootOff
    ? { ...s, isFootOff: false, isFootShort: false }
    : s.isFootShort
      ? { ...s, isFootOff: true, isFootShort: false }
      : { ...s, isFootShort: true }

const flip = (s: Readonly<Prefs>, key: Switch): Prefs => ({ ...s, [key]: !s[key] })

async function langCommand($: EngineInterface, words: readonly string[]): Promise<string> {
  const pref = words.length === 1 ? langPrefOf(words[0]!) : undefined
  if (pref === undefined) {
    const w = t().command
    return `${w.lang((await getSettings($)).lang === 'auto')}\n${w.langHelp}`
  }
  await setLang($, pref)
  return t().command.lang(pref === 'auto')
}

// 打不开面板的地方，至少说一句概要
async function detailCommand($: EngineInterface): Promise<string> {
  const opened = await openDetail($)
  const w = t().detail
  return opened.isPlaced ? w.opened : `${w.notPlaced(opened.reason)}\n${summaryText() ?? w.empty}`
}

async function bandCommand($: EngineInterface): Promise<string> {
  const s = await changeSettings($, x => flip(x, 'isBandHidden'))
  return s.isBandHidden ? t().command.bandHidden : t().command.bandShown
}

async function settingsCommand($: EngineInterface): Promise<string> {
  const opened = await openPanel($)
  return opened.isPlaced ? t().panel.opened : `${t().panel.notPlaced(opened.reason)}\n${usage()}`
}

async function warmCommand($: EngineInterface, words: readonly string[]): Promise<string> {
  if (words.length === 0) {
    return isAutoTestRunning() ? t().command.warmBusy : keepWarm($)
  }
  const sub = subOf(WARM_SUBS, words[0]!)
  if (sub === 'auto') {
    return autoWarmCommand($, words.slice(1))
  }
  switch (words.length === 1 ? sub : undefined) {
    case 'test':
      return startAutoTest($)
    case 'result':
      return autoTestResult($)
    case 'cancel':
      return cancelAutoTest($)
    default:
      return usage()
  }
}

async function answer($: EngineInterface, args: string): Promise<string> {
  const words = args.trim().split(/\s+/).filter(w => w !== '')
  if (words.length === 0) {
    // 横栏隐藏着时先让它回来：隐藏的时候说过敲这个能重新显示
    return (await getSettings($)).isBandHidden ? bandCommand($) : detailCommand($)
  }
  const sub = subOf(SUBS, words[0]!)
  const rest = words.slice(1)
  if (sub === 'clearStats') {
    const w = t().command
    if (rest.length !== 1 || !['确认', 'confirm'].includes(rest[0]!.toLowerCase())) {
      return w.confirmClear
    }
    // 只删除本插件派生的跨会话统计，不接收用户指定的键，也不删除任何会话记录。
    await changeSettings($, s => ({ ...s, historyScope: 'live' }))
    try {
      for (const key of ['history', 'rates', 'weekRates', 'weekStep']) {
        await $.store.delete(key)
      }
    } catch {
      return w.clearFailed
    }
    return w.cleared
  }
  if (sub === 'alert') {
    return alertCommand($, rest)
  }
  if (sub === 'lang') {
    return langCommand($, rest)
  }
  if (sub === 'warm') {
    return warmCommand($, rest)
  }
  // 下面几个都不带参数
  if (sub === undefined || rest.length > 0) {
    return usage()
  }
  if (sub === 'usage') {
    return detailCommand($)
  }
  if (sub === 'settings') {
    return settingsCommand($)
  }
  if (sub === 'band') {
    return bandCommand($)
  }
  if (sub === 'detail') {
    const s = await changeSettings($, x => flip(x, 'isBandDetailed'))
    return s.isBandDetailed ? t().command.detailOn : t().command.detailOff
  }
  if (sub === 'foot') {
    const s = await changeSettings($, nextFoot)
    return t().command.foot(s.isFootOff ? 'off' : s.isFootShort ? 'short' : 'full')
  }
  if (sub === 'badge') {
    const s = await changeSettings($, x => flip(x, 'isBadgeOn'))
    return t().command.badge(s.isBadgeOn)
  }
  const s = await changeSettings($, x => flip(x, 'isSpinOff'))
  return t().command.spin(!s.isSpinOff)
}

export const command = (on: On): void => {
  on('command.run', { command: COMMAND }, async ($, e) => {
    try {
      return { text: await answer($, e.args) }
    } catch (err) {
      return { text: t().command.error(err instanceof Error ? err.message : String(err)) }
    }
  })
}
