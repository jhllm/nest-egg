// 界面语言：选哪张词条表。设置是"自动"时，先看 Claude Code 的语言设置，再看系统语言，都看不出来就用英文。
// 加一种语言：照 zh.ts 写一张表，在 TABLES、WORDS 和 langOf 里各加一处

import type { EngineInterface } from 'claude-code'

import type { Lang, LangPref } from '../types'
import { en } from './en'
import { zh } from './zh'
import type { Words } from './zh'

const TABLES: Readonly<Record<Lang, Words>> = { zh, en }

/** 命令里怎么写都认得 */
const WORDS: Readonly<Record<LangPref, readonly string[]>> = {
  zh: ['中文', '简体中文', 'zh', 'chinese'],
  en: ['english', 'en', '英文', '英语'],
  auto: ['自动', 'auto'],
}

let current: Lang = 'zh'

/** 现在这种语言的词条 */
export const t = (): Words => TABLES[current]

/** 所有语言的词条；认命令里的名字用，现在是哪种语言都认 */
export const allWords = (): Words[] => Object.values(TABLES)

export const limitName = (kind: string): string => t().limits[kind] ?? kind

export const isLangPref = (v: unknown): v is LangPref => v === 'zh' || v === 'en' || v === 'auto'

export const langPrefOf = (word: string): LangPref | undefined =>
  (Object.keys(WORDS) as LangPref[]).find(k => WORDS[k].includes(word.toLowerCase()))

/** 语言名或代码（chinese、zh-Hans-US、en_US.UTF-8）对应哪张表；没有那张表的语言用英文，空的不算 */
export const langOf = (name: string): Lang | undefined => {
  const s = name.trim().toLowerCase()
  if (s === '' || s === 'c' || s === 'posix' || s.startsWith('c.')) {
    return undefined
  }
  return /^zh\b|^zh_|chinese|mandarin|中文|汉语|漢語|简体|繁體|繁体/.test(s) ? 'zh' : 'en'
}

// defaults read -g AppleLanguages 的输出里第一种语言：( "zh-Hans-US", "en-US" )
export const firstAppleLanguage = (out: string): string => /[A-Za-z][\w-]*/.exec(out)?.[0] ?? ''

// reg query 的输出里的语言：    LocaleName    REG_SZ    zh-CN
export const windowsLocale = (out: string): string => /REG_SZ\s+(\S+)/.exec(out)?.[1] ?? ''

// 问 Mac、Windows 用的是什么语言；别的系统、问不出来是空的
async function systemLanguage($: EngineInterface): Promise<string> {
  const { platform } = await $.session.info()
  if (platform === 'macos') {
    const { exitCode, stdout } = await $.process.run(['defaults', 'read', '-g', 'AppleLanguages'], { timeoutMs: 1000 })
    return exitCode === 0 ? firstAppleLanguage(stdout) : ''
  }
  if (platform === 'windows') {
    const { exitCode, stdout } = await $.process.run(
      ['reg', 'query', 'HKCU\\Control Panel\\International', '/v', 'LocaleName'],
      { timeoutMs: 1000 },
    )
    return exitCode === 0 ? windowsLocale(stdout) : ''
  }
  return ''
}

async function detect($: EngineInterface): Promise<Lang> {
  try {
    const set = await $.settings.read({ key: 'language' })
    const lang = typeof set === 'string' ? langOf(set) : undefined
    if (lang !== undefined) {
      return lang
    }
  } catch {
    // 读不了就看系统语言
  }
  try {
    const lang = langOf(await systemLanguage($))
    if (lang !== undefined) {
      return lang
    }
  } catch {
    // 问不出来就看环境变量，Linux 上写在那里
  }
  try {
    const lang = langOf((await $.env.get('LANG')) ?? '')
    if (lang !== undefined) {
      return lang
    }
  } catch {
    // 什么都看不到
  }
  return 'en'
}

// 自动认出来的语言：一次会话只认一回
let detected: Promise<Lang> | null = null

/** 换成设置里选的语言；isFresh 时重新认一遍系统语言 */
export async function applyLang($: EngineInterface, pref: LangPref, isFresh = false): Promise<void> {
  if (pref !== 'auto') {
    current = pref
    return
  }
  if (detected === null || isFresh) {
    detected = detect($)
  }
  current = await detected
}
