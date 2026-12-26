// 界面语言：自动认（Claude Code 的语言设置 → 系统语言 → 英文），/nest-egg 语言 换；英文界面每处都是英文
import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { en } from '../hooks/en'
import { firstAppleLanguage, langOf, windowsLocale } from '../hooks/lang'
import { zh } from '../hooks/zh'
import {
  comeBack,
  dayAt,
  hourAt,
  MAIN,
  mountBand,
  NOW,
  panes,
  ready,
  runCommand,
  store,
  toastsOf,
  TURN_1,
  viewers,
} from './helpers'
import type { Engine, Machine } from './helpers'

const HOUR = 3_600_000
const EN = { settings: { lang: 'en' } }
const CHINESE = /[\u3400-\u9fff\u3000-\u303f\uff00-\uffef]/

// Mac 上 defaults、Windows 上 reg 的回答
const defaults = (...langs: string[]) => `(\n${langs.map(l => `    "${l}"`).join(',\n')}\n)\n`
const reg = (lang: string) =>
  `\r\nHKEY_CURRENT_USER\\Control Panel\\International\r\n    LocaleName    REG_SZ    ${lang}\r\n\r\n`

type Speaks = Machine & {
  /** Claude Code 的 language 设置 */
  setting?: string
  /** 问系统语言的那条命令答了什么；不说就是跑不了 */
  answer?: string
}

// 打开一个会话，语言让它自己认；返回跑过哪些命令
const open = async ($: Engine, on: On, { setting, answer, ...machine }: Speaks, before?: () => void) => {
  const ran: string[] = []
  // 引擎要的是整份设置，按名字取一项是它自己做的
  on('settings.read', () => ({ value: (setting === undefined ? {} : { language: setting }) as never }))
  on('process.run', (_, e) => {
    ran.push(e.argv.join(' '))
    if (answer === undefined) {
      throw new Error('ENOENT')
    }
    return {
      value: { exitCode: 0, stdout: answer, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
    }
  })
  await ready($, on, { [MAIN]: TURN_1 }, before, undefined, machine)
  return ran
}

const bandTexts = async ($: Engine) => {
  const ui = await mountBand($)
  const texts = (await ui.findAll({ type: 'Text' })).map(x => x.text)
  const button = await ui.find({ type: 'Button', key: 'detail' })
  await ui.unmount()
  // 进度条两边各有一个空格，只算一个
  return { line: texts.join('').replace(/ {2}/g, ' '), button: button?.props.label }
}

const footLine = async ($: Engine) => {
  const ui = await $.ui.mount({
    plugin: 'nest-egg',
    component: 'AssistantMessage',
    surface: 'desktop',
    requestId: 'm-r2-t0',
    props: { text: 'done', isFirstOfReply: true },
  })
  const line = await ui.find({ key: 'line' })
  await ui.unmount()
  return line?.text
}

const measure = ($: Engine) =>
  $.session.measure({
    context: { tokens: 50_000, window: 200_000, percent: 25 },
    rateLimits: [
      { kind: 'five_hour', percentUsed: 42, resetsAt: new Date(NOW + HOUR).toISOString() },
      { kind: 'seven_day', percentUsed: 95, resetsAt: new Date(NOW + 72 * HOUR).toISOString() },
    ],
    promptCache: { isWarm: true, expiresAt: NOW + 192_000, ttl: '5m' as const },
    changed: ['context'],
  })

// 一张表里有哪些词条、各是什么（文字、函数、几行文字）
const shapeOf = (v: unknown, path = ''): string[] =>
  Array.isArray(v)
    ? [`${path}: ${v.length} 行`]
    : typeof v === 'object' && v !== null
      ? Object.entries(v).flatMap(([k, x]) => shapeOf(x, `${path}.${k}`))
      : [`${path}: ${typeof v}`]

test('英文表和中文表的词条一条不差', () => {
  expect(shapeOf(en).sort()).toEqual(shapeOf(zh).sort())
})

test('语言名和代码认成哪张表', () => {
  for (const s of ['zh-Hans-US', 'zh_CN.UTF-8', 'zh', 'Chinese', '简体中文', 'Traditional Chinese']) {
    expect(langOf(s)).toBe('zh')
  }
  for (const s of ['en-US', 'english', 'fr_FR.UTF-8', 'Japanese']) {
    expect(langOf(s)).toBe('en')
  }
  for (const s of ['', 'C', 'C.UTF-8', 'POSIX']) {
    expect(langOf(s)).toBeUndefined()
  }
  expect(firstAppleLanguage('(\n    "zh-Hans-US",\n    "en-US"\n)\n')).toBe('zh-Hans-US')
  expect(firstAppleLanguage('(\n    en\n)\n')).toBe('en')
  expect(firstAppleLanguage('(\n)\n')).toBe('')
  expect(windowsLocale(reg('zh-CN'))).toBe('zh-CN')
  expect(windowsLocale('')).toBe('')
})

test('自动：Claude Code 没设语言就看系统语言', async ($, on) => {
  const ran = await open($, on, { platform: 'macos', answer: defaults('en-US', 'zh-Hans-US') })

  expect((await bandTexts($)).line).toBe('Context — · Cache — · Turn 2 requests · Output 70')
  expect(ran).toEqual(['defaults read -g AppleLanguages'])
})

test('自动：Claude Code 设了语言就按它的，不看系统', async ($, on) => {
  const ran = await open($, on, { setting: 'chinese', platform: 'macos', answer: defaults('en-US') })

  expect((await bandTexts($)).line).toBe('上下文 — · 缓存 — · 本轮 2 次 · 输出 70')
  expect(ran).toEqual([])
})

test('自动：系统语言第一个是中文就用中文', async ($, on) => {
  await open($, on, { platform: 'macos', answer: defaults('zh-Hans-US', 'en-US') })

  expect((await bandTexts($)).line).toContain('上下文')
})

test('自动：Windows 上从注册表看系统语言', async ($, on) => {
  const ran = await open($, on, { platform: 'windows', answer: reg('zh-CN') })

  expect((await bandTexts($)).line).toContain('上下文')
  expect(ran).toEqual(['reg query HKCU\\Control Panel\\International /v LocaleName'])
})

test('自动：Linux 上看环境变量，不跑命令', async ($, on) => {
  const ran = await open($, on, { platform: 'linux', LANG: 'zh_CN.UTF-8' })

  expect((await bandTexts($)).line).toContain('上下文')
  expect(ran).toEqual([])
})

test('自动：设置和系统语言都看不出来就用英文', async ($, on) => {
  await open($, on, { platform: 'windows' })

  expect((await bandTexts($)).line).toContain('Context')
})

test('选了语言就不再自动认', async ($, on) => {
  const answer = defaults('zh-Hans-US')
  const ran = await open($, on, { setting: 'chinese', platform: 'macos', answer }, () => store(on, EN))

  expect((await bandTexts($)).line).toContain('Context')
  expect(ran).toEqual([])
})

test('英文界面：横栏、回复下面的统计、提醒', async ($, on) => {
  const toasts = toastsOf(on)
  // 第一轮花了 0.00238 美元。1% 的 5 小时限额算 0.001 美元，本周的算 0.01
  const rates = [{ resetsAt: NOW + HOUR, percent: 100, cost: 0.1 }]
  const weekRates = [{ resetsAt: NOW + 72 * HOUR, percent: 1, cost: 0.01 }]
  await ready($, on, { [MAIN]: TURN_1 }, () => store(on, { settings: { ...EN.settings, historyScope: 'all' }, rates, weekRates }))
  await measure($)

  const { line, button } = await bandTexts($)
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][dayAt(72 * HOUR)]
  expect(line).toBe(
    `Context 25% · 5h 42% resets ${hourAt(HOUR)} · Week 95% resets ${day} · Cache warm 3:12 · Turn 2 requests · Output 70`,
  )
  expect(button).toBe('More')
  expect(await footLine($)).toBe(
    '2 requests · Took 1m 5s · Used about 2.4% of the 5-hour limit, about 0.2% of the weekly · Input 15 · Output 70 · Cache read 2.1k · Cache write 100 · Hit 95% · Context 1% · Opus 5.5',
  )
  expect(toasts).toHaveLength(1)
  expect(toasts[0]).toMatch(/^Week limit is 95% used, resets Jan \d+, \d+:\d\d$/)
})

test('/nest-egg 语言：马上换、存下来，命令菜单的说明跟着换；中英文说法都认', async ($, on) => {
  const saved = store(on)
  const { descriptions } = await ready($, on, { [MAIN]: TURN_1 })

  expect((await runCommand($, '语言')).text).toBe(
    '界面语言：中文，自动选的（所有会话）\n换语言：/nest-egg 语言 中文 / English / 自动',
  )
  expect((await runCommand($, '语言 English')).text).toBe('Language: English (all sessions)')
  expect((saved.get('settings') as { lang: string }).lang).toBe('en')
  expect((await bandTexts($)).line).toContain('Context')
  expect(descriptions.at(-1)).toBe(en.description)

  expect((await runCommand($, 'lang 中文')).text).toBe('界面语言：中文（所有会话）')
  expect((await bandTexts($)).line).toContain('上下文')
  expect(descriptions.at(-1)).toBe(zh.description)
  expect((await runCommand($, 'lang auto')).text).toBe('界面语言：中文，自动选的（所有会话）')
  // 不认识的语言：说明怎么换，设置不动
  expect((await runCommand($, '语言 法语')).text).toContain('换语言：')
  expect((saved.get('settings') as { lang: string }).lang).toBe('auto')
})

// 别的会话改设置时，改的是共用的那一份；没有人来通知这个会话
test('别的会话换了语言：切回来就跟上，横栏、开着的面板的标题、命令菜单的说明一起换', async ($, on) => {
  const saved = store(on)
  const { log } = panes(on)
  viewers(on)
  const { clock, descriptions } = await ready($, on, { [MAIN]: TURN_1 })
  await runCommand($, '详情')
  saved.set('settings', EN.settings)
  expect((await bandTexts($)).line).toContain('上下文')

  await comeBack($)
  await clock.advance(0)
  expect((await bandTexts($)).line).toContain('Context')
  expect(log).toEqual(['出现 nest-egg-detail 家底详情', `只换标题 nest-egg-detail ${en.detail.title}`])
  expect(descriptions).toEqual([zh.description, en.description])

  // 什么都没变的时候再切回来，不重新登记
  await comeBack($)
  await clock.advance(0)
  expect(descriptions).toHaveLength(2)
})

test('别的会话换了语言，两个会话并排开着没有切换：半分钟以内也跟上', async ($, on) => {
  const saved = store(on)
  const { clock, descriptions } = await ready($, on, { [MAIN]: TURN_1 })
  await clock.advance(1000)
  saved.set('settings', EN.settings)

  await clock.advance(30_000)
  expect((await bandTexts($)).line).toContain('Context')
  expect(descriptions.at(-1)).toBe(en.description)
})

test('别的会话换了语言：这边发消息时跟上，命令菜单的说明也换', async ($, on) => {
  const saved = store(on)
  const { clock, descriptions } = await ready($, on, { [MAIN]: TURN_1 }, () => {
    on('turn.start', (_, e) => ({ turnId: e.turnId }))
  })
  saved.set('settings', EN.settings)

  await $.turn.start({ turnId: 't2', prompt: 'hi' } as never)
  await clock.advance(0)
  expect((await bandTexts($)).line).toContain('Context')
  expect(descriptions.at(-1)).toBe(en.description)
})

test('英文界面：每个子命令的回答里没有漏掉的中文，英文说法都认', async ($, on) => {
  await ready($, on, { [MAIN]: TURN_1 }, () => {
    store(on, EN)
    // 打不开面板时答得最多：原因、概要、用法
    panes(on, { isPlaced: false, reason: 'no-surface' })
  })

  const answers: string[] = []
  for (const args of [
    '',
    'detail',
    'usage',
    'bar',
    'bar',
    'footer',
    'spinner',
    'badge',
    'alert',
    'alert context 80',
    'alert cache off',
    'alert cache on',
    'alert rewrite 50k',
    'alert context 999',
    'alert nothing',
    'alert off',
    'alert on',
    'warm',
    'warm test',
    'warm result',
    'warm cancel',
    'warm auto',
    'warm auto 3',
    'warm auto 99',
    'warm auto what',
    'warm auto off',
    'warm auto on',
    'settings',
    'help',
  ]) {
    answers.push((await runCommand($, args)).text ?? '')
  }
  // 换语言的那行写着"中文"两个字，是给看不懂英文的人的
  const leaks = answers.map(a => a.replaceAll('中文', '')).filter(a => a === '' || CHINESE.test(a))
  expect(leaks).toEqual([])
  expect(answers.slice(3, 5)).toEqual([en.command.bandHidden, en.command.bandShown])
  expect(answers[9]).toBe('Context alert: 80% (all sessions)')
  expect(answers[10]).toBe('Cache alert: off (all sessions)')
  expect(answers[13]).toBe('The context alert level has to be between 1 and 100')
  // 英文界面里中文说法照样认
  expect((await runCommand($, '提醒 上下文 85')).text).toBe('Context alert: 85% (all sessions)')
})

test('英文的重写提醒：写明原因，每种都是英文', () => {
  const { rewrite, why } = en.alerts
  expect(rewrite('80k', why.expired('1h 12m'))).toBe(
    'This request wrote 80k tokens of cache and cost more than usual: the last request was 1h 12m ago, so the cache had expired',
  )
  expect([why.grown, why.model, why.changed].filter(w => CHINESE.test(rewrite('80k', w)))).toEqual([])
})
