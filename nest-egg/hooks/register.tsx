// 接线：会话开始、每次请求、每轮开始和结束时做什么；各个显示位置、两个面板和命令各在自己的文件里
//
//   format.ts      数字和文字怎么写
//   price.ts       官方价格，一次请求估算多少钱
//   reader.ts      一段段读只往后写的文件
//   title.ts       一轮叫什么：从开头那条消息里取一行字
//   transcript.ts  解析主对话的记录文件（每次请求、每一轮）
//   agents.ts      解析子代理的记录文件
//   calls.ts       解析幕后请求的记录文件
//   ledger.ts      请求账本：读这个会话的记录文件，给横栏、回复和详情面板查
//   sessions.ts    读这台电脑上所有会话从某个时间起的请求
//   history.ts     所有会话每天用了多少：读最近 30 天的会话记录，详情面板的用量图用
//   live.ts        实时数据：每次请求结束时的用量、请求进行中的状态
//   settings.ts    设置（显示、每个地方显示哪几项、提醒线、保温次数、语言），所有会话共用
//   lang.ts        界面语言：选哪张词条表
//   zh.ts、en.ts   中文、英文的词条
//   gauge.ts       引擎报来的上下文、限额、缓存
//   share.ts       一轮占了 5 小时限额、本周限额的百分之几：按限额读数和花的钱换算
//   alerts.ts      五种提醒：上下文、限额、缓存快过期、一次写入很多缓存、撤回消息后横栏不见了
//   last.ts        主对话最近一次请求的时间、模型、强度，保温要照着它发
//   warm.ts        手动保温：原样再发一次主对话的请求，续上提示缓存
//   warmtest.ts    保温自动测：自己掐时间，过期前保温、过期后探测，看续没续上
//   autowarm.ts    自动保温：你不在时缓存快过期就自己续，续够次数就停
//   pane.ts        两个面板怎么打开、怎么换标题
//   panel.tsx      设置面板
//   detail.tsx     详情面板：额度、所有会话的用量，这个会话的费用、每一轮、每次请求、子代理、幕后请求
//   bar.tsx        进度条：额度用了多少，横栏和详情面板用
//   chart.tsx      柱状图：每天用了多少，详情面板用
//   band.tsx       输入框上方的横栏
//   badge.tsx      消息框旁边的小标记
//   foot.tsx       每条消息下面的统计
//   spinner.ts     转圈那一行
//   menu.ts        命令菜单里的那一条，换语言时重新登记
//   command.ts     /nest-egg 命令

import type { EngineInterface, Register, Timer } from 'claude-code'

import type { Live } from '../types'
import { alertOnRequest, alertOnTakeBack } from './alerts'
import { checkWake, interruptWarm, requestEnded, requestStarted, resetWarm, scheduleWarm } from './autowarm'
import { badge } from './badge'
import { band } from './band'
import { recordsReady, resetRecords } from './changes'
import { command } from './command'
import { detail, followHistory } from './detail'
import { foot } from './foot'
import { followLimits, noteSummary, startGauge, stopGauge, takeReading, tick } from './gauge'
import { redraw, rescan } from './ledger'
import { endRequest, endTurn, finishMeter, fromUsage, LIVE_EVERY, nextLive, recordRequest, setLive, startTurn } from './live'
import { followSettings, registerCommand } from './menu'
import { panel } from './panel'
import { loadLang, loadSettings } from './settings'
import { learnRates } from './share'
import { spinner } from './spinner'

// 子代理的请求可能很多、同时进行：由它们引起的重读最多每 AGENT_RESCAN 毫秒一次
const AGENT_RESCAN = 2000
let isAgentRescanQueued = false

// 别的会话改了设置、读到了新的限额、算出了 1% 限额值多少，这边怎么知道：切回来、发消息时看一次；两个会话并排开着没有"切回来"
// 这一下，所以每 FOLLOW_EVERY 毫秒也看一次。引擎不会来通知，每秒都看又太费
const FOLLOW_EVERY = 30_000
const follow = ($: EngineInterface): void => {
  // 同步偏好后再考虑跨项目读取，避免同时关掉权限、触发旧扫描。
  void followSettings($)
    .then(() => followLimits($))
    .then(() => checkWake($))
    .then(() => learnRates($))
    .catch(() => undefined)
}

let sync: Timer | null = null
let boot: Timer | null = null

function startBackground($: EngineInterface): void {
  recordsReady()
  boot?.cancel()
  sync?.cancel()
  boot = $.clock.after(0, () => {
    void startGauge($)
      .then(() => rescan($))
      .then(() => learnRates($).catch(() => undefined))
      .then(() => followHistory($))
      .catch(() => undefined)
    scheduleWarm($)
  })
  sync = $.clock.every(FOLLOW_EVERY, () => follow($))
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await loadLang($)
    await registerCommand($)
    const started = await next(e)
    await loadSettings($)
    startBackground($)
    return started
  })

  // 清空、恢复、分叉时引擎重建会话状态，但不再触发 session.start。
  on('classic.SessionStart', { source: ['clear', 'resume', 'fork'] }, async ($, e, next) => {
    stopGauge()
    resetRecords()
    endTurn()
    isAgentRescanQueued = false
    await resetWarm($)
    await followSettings($)
    const result = await next(e)
    startBackground($)
    return result
  })

  // 切到别的会话再切回来时，app 会重新接上
  on('session.attach', async ($, e, next) => {
    follow($)
    const attached = await next(e)
    // 没人看的时候倒计时不走，这里马上对准
    void tick($)
    // 离开的时候别的会话可能又用了
    void followHistory($)
    return attached
  })

  // 每次 API 请求：请求进行中把状态写给转圈那一行，结束时记下用量，稍后读新增的记录
  on('turn.step', async function* ($, e, next) {
    const stream = next(e)
    const isMain = e.agentId === undefined

    let state: Live = { turnId: e.turnId, phase: 'waiting', tool: '', chars: 0 }
    let wroteAt = -Infinity
    let isKept = false
    if (isMain) {
      isKept = await requestStarted($, e.effort).catch(() => false)
      await setLive($, state)
      wroteAt = performance.now()
    }

    for await (const chunk of stream) {
      if (isMain) {
        const after = nextLive(state, chunk)
        const isNewPhase = after.phase !== state.phase || after.tool !== state.tool
        const now = performance.now()
        state = after
        if (isNewPhase || (after.chars !== 0 && now - wroteAt >= LIVE_EVERY)) {
          await setLive($, state)
          wroteAt = now
        }
      }
      yield chunk
    }
    const r = await stream.result
    if (isMain) {
      endRequest()
      await setLive($, null)
    }
    const req = r.usage === null ? null : fromUsage(r.usage)
    if (req !== null) {
      await recordRequest($, e.turnId, e.agentId, req)
      if (isMain) {
        await requestEnded($, req).catch(() => undefined)
      }
    }

    // 稍等记录写进文件，再读新增的部分（回复进行中也更新每条消息的统计），然后看写入的缓存多不多
    if (isMain) {
      $.clock.after(300, () => {
        void rescan($)
          .then(() => (req === null ? undefined : alertOnRequest($, e.turnId, req, isKept)))
          .catch(() => undefined)
      })
    } else if (!isAgentRescanQueued) {
      isAgentRescanQueued = true
      $.clock.after(AGENT_RESCAN, () => {
        isAgentRescanQueued = false
        void rescan($)
      })
    }
    return r
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      interruptWarm()
      startTurn(e.turnId)
      follow($)
    }
    return next(e)
  })

  // 主对话一轮结束："进行中"随下一次重画去掉；稍等记录写进文件，再读新增的部分
  on('turn.complete', async ($, e, next) => {
    // 要是撤回，app 马上就会删掉那条消息，所以不等 next
    if (e.agentId === undefined && e.isAborted) {
      void alertOnTakeBack($).catch(() => undefined)
    }
    const r = await next(e)
    if (e.agentId === undefined) {
      endTurn()
      await finishMeter($, e.turnId, e.durationMs, e.usage ?? r.usage).catch(() => undefined)
      scheduleWarm($)
      void tick($)
      // 记录文件可能已经没有新内容，这里直接让回复重画一次
      await redraw($)
      $.clock.after(300, () => {
        void rescan($)
        void followHistory($)
      })
    }
    return r
  })

  // 引擎推来新读数：每一轮结束时，还有限额涨了一格时
  on('session.measure', async ($, e, next) => {
    await takeReading($, e)
    scheduleWarm($)
    // 稍等这次请求的记录写进文件，再看 1% 限额值多少
    $.clock.after(300, () => {
      void learnRates($).catch(() => undefined)
    })
    return next(e)
  })

  // 主对话的摘要：Claude Code 会提前写好（你不在的时候，或者快到压缩线了），真的压缩时用掉。
  // 只记下手上有没有，不改它做的事
  on('session.compact', async ($, e, next) => {
    if (e.agentId !== undefined) {
      return next(e)
    }
    const isEarly = e.trigger === 'precompute'
    if (isEarly) {
      await noteSummary($, true).catch(() => undefined)
    }
    let isDone = false
    try {
      const r = await next(e)
      isDone = r.skip === undefined
      return r
    } finally {
      // 提前写的没写成，或者真的压缩了
      if (isDone !== isEarly) {
        await noteSummary($, false).catch(() => undefined)
      }
      scheduleWarm($)
      // 稍等压缩那一行写进记录文件，横栏上马上换成"几点压缩过"
      if (isDone && !isEarly) {
        $.clock.after(300, () => {
          void rescan($)
        })
      }
    }
  })

  command(on)
  panel(on)
  detail(on)
  band(on)
  badge(on)
  foot(on)
  spinner(on)
}
