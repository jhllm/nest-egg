// 数字和文字怎么写。纯函数，不碰 $

import type { RequestTokens } from '../types'
import { t as words } from './lang'

export const ZERO: RequestTokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }

export const add = (a: Readonly<RequestTokens>, b: Readonly<RequestTokens>): RequestTokens => ({
  input: a.input + b.input,
  output: a.output + b.output,
  cacheRead: a.cacheRead + b.cacheRead,
  cacheWrite: a.cacheWrite + b.cacheWrite,
})

export const isEmpty = (t: Readonly<RequestTokens>): boolean =>
  t.input + t.output + t.cacheRead + t.cacheWrite === 0

// 紧凑数字：999、1.2k、12.3k、123k、1.2M
const UNITS: ReadonlyArray<readonly [number, string]> = [
  [1e3, 'k'],
  [1e6, 'M'],
  [1e9, 'B'],
]
export const compact = (n: number): string => {
  const v = Math.round(n)
  if (v < 1000) {
    return String(v)
  }
  for (let i = 0; i < UNITS.length; i++) {
    const [size, suffix] = UNITS[i]!
    const x = v / size
    const s = x >= 100 ? String(Math.round(x)) : x.toFixed(1).replace(/\.0$/, '')
    // 四舍五入到 1000 时进一位：999.6k 写成 1M
    if (Number(s) < 1000 || i === UNITS.length - 1) {
      return s + suffix
    }
  }
  return String(v)
}

// 缓存命中率 = 缓存读取 ÷（输入 + 缓存读取 + 缓存写入）
export const hitRate = (t: Readonly<RequestTokens>): string => {
  const total = t.input + t.cacheRead + t.cacheWrite
  return total === 0 ? '—' : `${Math.round((t.cacheRead / total) * 100)}%`
}

// 命中率低于 80%：多半是缓存过期、整段重写
const LOW_HIT = 0.8
export const isLowHit = (t: Readonly<RequestTokens>): boolean => {
  const total = t.input + t.cacheRead + t.cacheWrite
  return total > 0 && t.cacheRead / total < LOW_HIT
}

// 四项 token 和命中率，写成词条要的样子
const shown = (t: Readonly<RequestTokens>) => ({
  input: compact(t.input),
  output: compact(t.output),
  read: compact(t.cacheRead),
  write: compact(t.cacheWrite),
  hit: hitRate(t),
})

/** 四项 token 和命中率，每项一段字，按显示的先后 */
export const tokenTexts = (t: Readonly<RequestTokens>) => {
  const w = words().longTokens
  const x = shown(t)
  return {
    input: w.input(x.input),
    output: w.output(x.output),
    read: w.read(x.read),
    write: w.write(x.write),
    hit: w.hit(x.hit),
  }
}

export const longText = (t: Readonly<RequestTokens>): string => Object.values(tokenTexts(t)).join(' · ')

export const shortText = (t: Readonly<RequestTokens>): string => words().shortTokens(shown(t))

// 字符占几格：中日韩文字占 2 格，其余 1 格
const WIDE = /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/
export const cells = (s: string): number => {
  let n = 0
  for (const ch of s) {
    n += WIDE.test(ch) ? 2 : 1
  }
  return n
}

// 别的字符大约和数字"0"一样宽
const WIDTHS: ReadonlyArray<readonly [RegExp, number]> = [
  [WIDE, 1.67],
  [/[%W—]/, 1.7],
  [/[mwM]/, 1.5],
  [/[ ·.,:il]/, 0.5],
  [/[/()fjrtI]/, 0.7],
]

/**
 * 一段字在界面里大约多宽，以数字"0"的宽度为 1，app 说横栏有多宽就是这么数的。
 * 界面字体不是等宽的，按格数会多估三成；这里照 app 能选的四种字体（默认、系统、OpenDyslexic、Atkinson）
 * 量过：整行都不会估少，比默认字体最多多估 6%
 */
export const widthOf = (s: string): number => {
  let n = 0
  for (const ch of s) {
    n += WIDTHS.find(([chars]) => chars.test(ch))?.[1] ?? 1
  }
  return n
}

// 用时：45 秒、3 分 12 秒、1 小时 5 分（英文 45s、3m 12s、1h 5m）
export const durationText = (ms: number): string => {
  const sec = Math.round(ms / 1000)
  if (sec < 60) {
    return words().seconds(sec)
  }
  const min = Math.floor(sec / 60)
  if (min < 60) {
    return words().minutes(min, sec % 60)
  }
  return words().hours(Math.floor(min / 60), min % 60)
}

// 还剩多久：平时只写分钟（52 分），最后 5 分钟写到秒（3:12）。
// 横栏每变一次，上面的按钮就全部换新，正好那一刻的点击会落空，所以不必要的时候不每秒变
const TO_THE_SECOND = 5 * 60
export const leftText = (ms: number): string => {
  const sec = Math.max(0, Math.ceil(ms / 1000))
  const min = Math.floor(sec / 60)
  return sec < TO_THE_SECOND ? `${min}:${String(sec % 60).padStart(2, '0')}` : words().minutes(min, 0)
}

/** 费用（美元）；不到 1 美分时写到小数点后四位 */
export const dollars = (x: number): string => `$${x < 0.01 ? x.toFixed(4) : x.toFixed(2)}`

const two = (n: number): string => String(n).padStart(2, '0')

/** 几点几分几秒：14:30:05 */
export const clockText = (ms: number): string => {
  const d = new Date(ms)
  return `${d.getHours()}:${two(d.getMinutes())}:${two(d.getSeconds())}`
}

// 几点几分：14:30
const minuteText = (d: Readonly<Date>): string => `${d.getHours()}:${two(d.getMinutes())}`

/** 哪天几点：今天的写 14:30，别的日子写 12月23日 14:30 */
export const whenText = (ms: number, now: number): string => {
  const d = new Date(ms)
  return new Date(now).toDateString() === d.toDateString()
    ? minuteText(d)
    : words().dateTime(d.getMonth() + 1, d.getDate(), minuteText(d))
}

/** 过去的一个时间，横栏上用：今天的写 14:30，别的日子写哪天 */
export const pastText = (ms: number, now: number): string =>
  new Date(now).toDateString() === new Date(ms).toDateString() ? minuteText(new Date(ms)) : dateText(ms)

/** 哪天：12月23日 */
export const dateText = (ms: number): string => {
  const d = new Date(ms)
  return words().date(d.getMonth() + 1, d.getDate())
}

const HOUR = 3_600_000
const midnight = (ms: number): number => new Date(ms).setHours(0, 0, 0, 0)

/**
 * 限额什么时候重置，横栏上用。地方小，离得越近写得越细：今天的、12 小时以内的写几点
 * （夜里写"3:00 重置"，不会看成别的 3 点），再远写明天、周几，满一星期写哪天
 */
export const resetText = (ms: number, now: number): string => {
  const w = words().band.resets
  // 隔着几个零点；换夏令时的那天不是 24 小时，所以要取整
  const days = Math.round((midnight(ms) - midnight(now)) / (24 * HOUR))
  if (days === 0 || ms - now < 12 * HOUR) {
    return w.time(minuteText(new Date(ms)))
  }
  return days === 1 ? w.tomorrow : days < 7 ? w.weekday(new Date(ms).getDay()) : w.date(dateText(ms))
}

// 模型名：claude-opus-5-5 → Opus 5.5，claude-haiku-4-5-20251001 → Haiku 4.5
export const modelName = (id: string): string => {
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?=-|\[|$)/.exec(id)
  if (m === null) {
    return id
  }
  const family = m[1]!
  return `${family.charAt(0).toUpperCase()}${family.slice(1)} ${m[2]}${m[3] === undefined ? '' : `.${m[3]}`}`
}

// 上下文占了百分之几；还不知道按多大算（size 是 0）时写 token 数
export const contextText = (tokens: number, size: number): string =>
  words().context(size > 0 ? `${Math.round((tokens / size) * 100)}%` : compact(tokens))

// 一次请求之后的上下文大小：输入 + 缓存读取 + 缓存写入 + 输出
export const contextOf = (t: Readonly<RequestTokens>): number =>
  t.input + t.cacheRead + t.cacheWrite + t.output

// MCP 工具名 mcp__服务__工具 只留工具那一段
export const toolName = (name: string): string => {
  const parts = name.split('__')
  return name.startsWith('mcp__') && parts.length >= 3 ? parts.slice(2).join('__') : name
}
