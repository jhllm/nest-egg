/** 一次 API 请求的四项 token 数 */
export type RequestTokens = {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

/** 若干次请求的合计 */
export type Tally = {
  requests: number
  tokens: RequestTokens
}

/** 一轮（你发一条消息）里所有请求的合计 */
export type TurnTally = Tally & { turnId: string }

/**
 * 实时收到的请求（每次请求结束时记）。转圈那一行读本轮合计；
 * 读不到会话记录文件时，横栏也改读这里
 */
export type Meter = {
  /** 主对话最近一次请求 */
  last: RequestTokens | null
  /** 主对话最近一轮的合计 */
  turn: TurnTally | null
  durationMs: number | null
  /** 主对话累计（mod 加载以来；读不到记录文件时跟着对话保存） */
  session: Tally
  /** 子代理累计 */
  agents: Tally
}

/** 有词条表的语言 */
export type Lang = 'zh' | 'en'

/** 选的语言；auto 跟着 Claude Code 的语言设置和系统语言 */
export type LangPref = Lang | 'auto'

/** 有提醒线的四种提醒；null 是关掉 */
export type AlertLines = {
  /** 上下文占用百分比 */
  context: number | null
  /** 限额已用百分比 */
  limit: number | null
  /** 缓存离过期还剩几秒 */
  cache: number | null
  /** 一次请求写入多少 token 缓存 */
  rewrite: number | null
}

/** 每个地方显示的内容，一项一项都能单独关掉 */
export type Parts = {
  /** 横栏那一行 */
  band:
    | 'context'
    | 'five_hour'
    | 'five_hour_reset'
    | 'seven_day'
    | 'seven_day_reset'
    | 'cache'
    | 'requests'
    | 'output'
    | 'compact'
    | 'compacted'
  /** 横栏详细模式加的三行 token */
  rows: 'request' | 'turn' | 'session'
  /** 每条回复下面的统计。total 只有精简写法有；用时、分开的四项 token、上下文、模型只有完整写法有 */
  foot:
    | 'requests'
    | 'time'
    | 'share'
    | 'week_share'
    | 'total'
    | 'input'
    | 'output'
    | 'read'
    | 'write'
    | 'hit'
    | 'context'
    | 'model'
    | 'agents'
  /** 转圈那一行 */
  spin: 'requests' | 'output' | 'context' | 'phase' | 'chars'
}
export type Place = keyof Parts

/** 小标记写哪个数 */
export type BadgePart = 'context' | 'five_hour' | 'seven_day'

/** 设置，所有会话共用（存在 $.store，会话开始时抄一份到这里，界面读这份） */
export type Prefs = {
  /** 输入框上方的横栏隐藏 */
  isBandHidden: boolean
  /** 横栏在那一行下面加上本次请求、本轮、会话三行 token（详细模式） */
  isBandDetailed: boolean
  /** 每条消息下面的统计关掉 */
  isFootOff: boolean
  /** 每条消息下面的统计用精简写法 */
  isFootShort: boolean
  /** 转圈那一行的统计关掉 */
  isSpinOff: boolean
  /** 消息框旁边显示小标记（默认不显示：桌面端那里已有自己的上下文圆圈） */
  isBadgeOn: boolean
  /** 小标记写哪个数 */
  badgePart: BadgePart
  /** 每个地方关掉了哪几项；没列的都显示，以后新加的项也就默认显示 */
  hides: { [P in Place]: Parts[P][] }
  /** 横栏各项的先后，关掉的也在里面；没调过是空的，按默认的来 */
  bandOrder: Parts['band'][]
  /** 有提醒线的四种提醒各在什么时候弹 */
  alerts: AlertLines
  /** 撤回消息后横栏不见了，不提醒怎么让它回来 */
  isTakeBackOff: boolean
  /** 每段空闲最多自动续期几次。默认 5 次，0 为关闭。没单独设过的会话都按它 */
  keepTimes: number
  /** 全局停止时递增，令其他窗口的旧定时任务失效。旧版没有此项 */
  keepEpoch: number
  /** 本机记录的读取范围。默认只用引擎事件 */
  historyScope: 'live' | 'session' | 'all'
  /** 单独设过次数的会话：会话编号 → 最多连着续几次，0 是关掉；最近改的在最后 */
  keepTimesBySession: Record<string, number>
  /** 界面语言 */
  lang: LangPref
}

/** 一个用量限额窗口的读数 */
export type Limit = {
  /** five_hour、seven_day，或网关的 spend_limit */
  kind: string
  /** 用了多少，0 到 100 */
  percent: number
  /** 什么时候重置（毫秒）；不知道时为 null */
  resetsAt: number | null
}

/** 引擎报来的上下文、限额、缓存，横栏和小标记读它 */
export type Gauge = {
  /** 引擎给出的会话费用单独显示，不加到文件账本上 */
  sessionUsd?: number | null
  lastMiss?: 'model' | 'cacheExpired' | 'server' | 'changed' | null
  /** 上下文：已用 token、按多大算（自动压缩的大小）、占百分之几；第一次回复之前为 null */
  context: { tokens: number; window: number; percent: number } | null
  /** 限额读数（这个会话报来的，或别的会话存下的最近一次） */
  limits: Limit[]
  /** 限额读数是什么时候的（毫秒）；没有读数时为 null */
  limitsAt: number | null
  /**
   * 提示缓存；第一次回复之前为 null。
   * recache 是缓存过期后下一次请求要重新写入多少 token；不知道时（比如刚压缩过）为 null。
   * keptUntil 是保温续到什么时候：引擎不算 mod 发的请求，它报的过期时间不会跟着动；
   * 没续过、之后又有了新请求时为 null
   */
  cache: {
    isWarm: boolean
    expiresAt: number | null
    ttl: '5m' | '1h'
    recache: number | null
    keptUntil: number | null
  } | null
}

/** 一段时间里，限额读数涨了多少、花了多少钱：每一轮占多少限额按它换算 */
export type Rate = {
  /** 这段时间在哪个限额窗口里：它什么时候重置（毫秒） */
  resetsAt: number
  /** 读数涨了百分之几 */
  percent: number
  /** 这台电脑上所有请求一共多少（美元，按官方价格估算） */
  cost: number
}

/** 算过的，旧的在前 */
export type Rates = {
  /** 5 小时的：一个窗口一份，从窗口开头算起 */
  five_hour: Rate[]
  /** 本周的：读数每跳一格一份，一周留最近几份 */
  seven_day: Rate[]
}

/** 本周限额的读数最近一次往上跳，下一格从这里算起；存在 $.store，所有会话共用 */
export type WeekStep = {
  /** 哪一周：什么时候重置（毫秒） */
  resetsAt: number
  /** 跳到百分之几 */
  percent: number
  /** 什么时候跳的（毫秒）；头一次看到、一下差了好几格，不知道是几点跳的，为 null */
  at: number | null
}

/** 主对话最近一次请求。保温要和它一模一样才读得到缓存 */
export type LastRequest = {
  /** 只有确认仍为同一会话时才可自动续期 */
  sessionId: string
  /** 几点发出的 */
  at: number
  /** 发出时会话用的模型；读不到时为空 */
  model: string
  /** 发出时的推理强度；模型不分强度、或者不是这五档时为 null */
  effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max' | null
}

/** 自动保温到哪一步了。你一发消息就从头数 */
export type Keep = {
  /** 这段空闲最近一次续是几点；还没续过时为 null */
  renewedAt: number | null
  /** 这段空闲续了几次 */
  times: number
  /** 这段空闲续下来花了多少（美元，按官方价格估算） */
  spent: number | null
  /** 不续的话缓存什么时候就过期了；还没续过时为 null */
  wouldExpire: number | null
  /** 最近一次没发成的原因；没有时为空 */
  error: string
  /** 续的时候没读到缓存，这个会话不再自动续 */
  isBroken: boolean
}

/** 本会话已经提醒过什么，免得同一件事反复弹 */
export type Alerted = {
  /** 上下文正在提醒线以上（降回去后再越过会再提醒） */
  context: boolean
  /** 正在提醒线以上的限额窗口（重置后再越过会再提醒） */
  limits: string[]
  /** 提醒过的那次缓存过期时间：同一段空闲只提醒一次 */
  cacheAt: number | null
  /** 提醒过"写入缓存多"的那一轮 */
  rewriteTurn: string | null
}

/**
 * 主对话这次请求正在收什么，转圈那一行读它：
 * 等模型开始、在想、在写回复、在准备调用工具（tool 是工具名）；
 * chars 是这次请求已经收到的字数（思考、回复、工具参数），不是 token 数
 */
export type Live = {
  turnId: string
  phase: 'waiting' | 'thinking' | 'text' | 'tool'
  tool: string
  chars: number
}

/** 详情面板现在点开了哪几轮、列到多少 */
export type DetailView = {
  /** 点开的几轮，记第一次请求的 id */
  open: string[]
  /** 列最近多少轮 */
  turns: number
  /** 列最近多少个子代理 */
  agents: number
  /** 所有会话的用量图画最近几天 */
  days: 7 | 30
  /** 每天的数一行行列出来 */
  isDayListOpen: boolean
}

declare module 'claude-code' {
  interface PluginState {
    'nest-egg': {
      meter: Shaped<Meter>
      settings: Shaped<Prefs>
      /** 设置面板里"调整顺序"展开着 */
      isOrdering: boolean
      /** 记录文件每读到新内容加 1，让横栏和回复重画 */
      scanVersion: number
      /** 所有会话的用量每读到新内容加 1，让详情面板重画 */
      historyVersion: number
      /** 展开了明细的回复（界面上的 id），最多记 50 个 */
      expanded: string[]
      /** 主对话这次请求正在收什么；请求之间是 null */
      live: Live | null
      gauge: Shaped<Gauge>
      /** 1% 限额值多少，算过的每一份；全局存储里那份抄过来的 */
      rates: Shaped<Rates>
      /** 现在几点（毫秒，按秒走），缓存倒计时和"多久前的读数"用；计时器写 */
      now: number
      alerted: Shaped<Alerted>
      keep: Shaped<Keep>
      /** Claude Code 提前写摘要时上下文有多大（token）；没有摘要时是 0 */
      summarySize: number
      /** 那份摘要是几点开始写的；不知道时是 0 */
      summaryAt: number
      last: Shaped<LastRequest | null>
      detail: Shaped<DetailView>
    }
  }
}
