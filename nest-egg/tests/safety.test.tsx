// 默认权限、关闭行为和故障路径。全部由测试引擎提供假钟、假会话与模型响应。
import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'
import { costOf, savedBy } from '../hooks/warm'
import {
  bandLine, begin, complete, engine, files, linesOf, mountDetail, mountSettings,
  NOW, panes, runCommand, step, stepUsage, toastsOf, TURN_1, usage,
} from './helpers'
import type { Engine } from './helpers'

const MIN = 60_000
const MINE = '/projects/current/mine.jsonl'
const OTHER = '/projects/other/other.jsonl'
const ENABLED = { keepTimes: 5, keepEpoch: 1 }
const MODEL = 'claude-opus-5-6'

const boot = async ($: Engine, on: On, prior?: object, error?: number, readError = false) => {
  const clock = mock.clock(on, { now: NOW })
  const fs = files(on, { [MINE]: TURN_1, [OTHER]: TURN_1 }, MINE)
  fs.touch(MINE, NOW)
  fs.touch(OTHER, NOW)
  const calls: (number | undefined)[] = []
  const deletes: string[] = []
  const toasts = toastsOf(on)
  const options = {
    readError, writeError: false, conflict: false, full: false,
    version: 1, saved: prior, model: MODEL, id: 'mine', messages: 0, writes: 0, expiresAt: NOW + 60 * MIN,
  }
  const reading = () => ({
    startedAt: NOW,
    context: { tokens: 150_000, window: 1_000_000 },
    cost: { usd: 2.75 },
    rateLimits: [{ kind: 'five_hour', percentUsed: options.full ? 100 : 5.5, resetsAt: new Date(NOW+MIN*120).toISOString() }],
    promptCache: { ttl: '1h' as const, isWarm: true, expiresAt: options.expiresAt, recacheTokens: 150_000, lastMissCauses: ['model_changed'] },
  })
  panes(on)
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('session.model', () => ({ value: options.model }))
  on('session.id', () => ({ value: options.id }))
  on('session.usage', () => ({ value: reading() as never }))
  on('session.surfaces', () => ({ value: ['desktop'] as never }))
  on('session.messages', () => {
    options.messages++
    return { value: [] as never }
  })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('classic.SessionStart', () => ({}))
  on('store.get', (_, e) => {
    if (e.key !== 'settings') {
      return { value: undefined, version: 0 }
    }
    if (options.readError) {
      throw new Error('store unavailable')
    }
    return { value: options.saved, version: options.saved === undefined ? 0 : options.version }
  })
  on('store.set', (_, e) => {
    if (e.key !== 'settings') {
      return { value: e.ifVersion === undefined ? undefined : { isSet: true, version: 1 } }
    }
    options.writes++
    if (options.writeError) {
      throw new Error('storage full')
    }
    if (options.conflict) {
      options.conflict = false
      options.saved = { keepTimes: 0, keepEpoch: 2, isBadgeOn: true }
      options.version++
    }
    if (e.ifVersion !== (options.saved === undefined ? 0 : options.version)) {
      return { value: { isSet: false, version: options.version } }
    }
    options.saved = e.value as object
    options.version++
    return { value: { isSet: true, version: options.version } }
  })
  on('store.delete', (_, e) => {
    deletes.push(e.key)
    return { value: undefined }
  })
  on('model.complete', (_, e) => {
    calls.push(e.maxTokens)
    return { value: (error !== undefined
      ? { isAnswered: false, reason: 'api-error', status: error, error: 'denied', usage: usage(0, 0, 0, 0) }
      : { isAnswered: true, model: options.model, text: 'OK', usage: usage(0, 0, 150_000, 0) }) as never }
  })
  const queue = engine(on)
  await begin($)
  await clock.advance(0)
  const talk = async () => {
    await $.turn.start({ turnId: 't', text: 'go' })
    queue.push(stepUsage(12, 50, 10, 0))
    await step($, 't', 0)
    await $.session.measure({ ...reading(), changed: ['promptCache'] } as never)
    await $.turn.complete({
      turnId: 't', durationMs: 4000, reason: 'answer', answer: 'done', isAborted: false,
      usage: stepUsage(12, 50, 10, 0),
    })
    await clock.advance(300)
  }
  return { clock, fs, calls, options, talk, deletes, toasts }
}

test('新安装只用实时统计，不读文件，整轮回报不重复累计，默认在过期前 5 分钟保温', async ($, on) => {
  const s = await boot($, on)
  await s.talk()
  expect(await bandLine($)).toContain('输出 50')
  await runCommand($, '详情')
  const detail = await mountDetail($)
  const report = (await linesOf(detail)).join(' ')
  expect(report).toContain('用时 4 秒')
  expect(report).toContain('输入 12')
  expect(report).not.toContain('输入 24')
  expect(report).toContain('$2.75')
  expect(report).toContain('换了模型')
  expect(report).toContain('仅显示实时用量')
  await detail.unmount()
  expect((await runCommand($, '保温 自动')).text).toContain('5 次')
  await s.clock.advance(54 * MIN)
  expect(s.calls).toEqual([])
  await s.clock.advance(2 * MIN)
  expect(s.options.writes).toBe(0)
  expect(s.fs.reads).toEqual([])
  expect(s.calls).toEqual([16])
})

test('保留旧版全局关闭选择，过期的开启例外不再生效', async ($, on) => {
  const s = await boot($, on, { keepTimes: 0, keepTimesBySession: { mine: 8 }, isBadgeOn: true })
  await s.talk()
  await runCommand($, '转圈')
  expect(s.options.saved).toMatchObject({ keepTimes: 0, keepTimesBySession: {}, isBadgeOn: true, isSpinOff: true })
  await s.clock.advance(61 * MIN)
  expect(s.calls).toEqual([])
})

test('旧版单独关闭的会话不跟随全局默认值', async ($, on) => {
  const s = await boot($, on, { keepTimes: 3, keepTimesBySession: { mine: 0 } })
  await s.talk()
  await runCommand($, '转圈')
  expect(s.options.saved).toMatchObject({ keepTimes: 3, keepTimesBySession: { mine: 0 } })
  await s.clock.advance(61 * MIN)
  expect(s.calls).toEqual([])
})

test('全局关闭后重启仍不保温', async ($, on) => {
  const s = await boot($, on, { keepTimes: 0, keepEpoch: 2 })
  await s.talk()
  await s.clock.advance(61 * MIN)
  expect(s.calls).toEqual([])
})

test('次数损坏时不会按默认次数或开启例外续期', async ($, on) => {
  const s = await boot($, on, { keepTimes: 'oops', keepEpoch: 1, keepTimesBySession: { mine: 2 } })
  await s.talk()
  await s.clock.advance(61 * MIN)
  expect(s.calls).toEqual([])
})

test('代次损坏时不保温', async ($, on) => {
  const s = await boot($, on, { keepTimes: 5, keepEpoch: -1 })
  await s.talk()
  await s.clock.advance(61 * MIN)
  expect(s.calls).toEqual([])
})

test('已关时可以重新开启，关闭后不再发', async ($, on) => {
  const s = await boot($, on, { keepTimes: 0, keepEpoch: 1 })
  await s.talk()
  await runCommand($, '保温 自动 开')
  await s.clock.advance(56 * MIN)
  expect(s.calls).toEqual([16])
  await runCommand($, '保温 自动 关')
  await s.clock.advance(60 * MIN)
  expect(s.calls).toEqual([16])
})

for (const status of [400, 401, 402, 403, 429]) {
  test('不移除上限，不重试 ' + status, async ($, on) => {
    const s = await boot($, on, ENABLED, status)
    await s.talk()
    await s.clock.advance(61 * MIN)
    expect(s.calls).toEqual([16])
  })
}

test('读配置失败不发请求', async ($, on) => {
  const s = await boot($, on, ENABLED)
  await s.talk()
  await s.clock.advance(54 * MIN)
  s.options.readError = true
  await s.clock.advance(7 * MIN)
  expect(s.calls).toEqual([])
})

test('启动时读不到设置，显示关闭并跳过自动请求', async ($, on) => {
  const s = await boot($, on, ENABLED, undefined, true)
  expect((await runCommand($, '保温 自动')).text).toContain('自动保温：关')
  await s.talk()
  await s.clock.advance(61 * MIN)
  expect(s.calls).toEqual([])
  expect(s.options.writes).toBe(0)
})

test('写配置失败给出提示，后台再同步不能让旧值复活', async ($, on) => {
  const s = await boot($, on, ENABLED)
  await s.talk()
  s.options.writeError = true
  const message = await runCommand($, '保温 自动 关')
  expect(message.text).toContain('无法保存设置')
  expect(s.toasts.join(' ')).toContain('已暂停')
  s.options.writeError = false
  await s.clock.advance(61 * MIN)
  expect(s.calls).toEqual([])
  expect(s.options.saved).toEqual(ENABLED)
})

test('跨窗口修改冲突后合并，保留另一窗口刚关闭的保温', async ($, on) => {
  const s = await boot($, on, ENABLED)
  s.options.conflict = true
  await runCommand($, '转圈')
  expect(s.options.writes).toBe(2)
  expect(s.options.saved).toMatchObject({ keepTimes: 0, keepEpoch: 2, isBadgeOn: true, isSpinOff: true })
})

test('全局关闭清除不同会话的正次数并取消独立自动测', async ($, on) => {
  const s = await boot($, on, { ...ENABLED, keepTimesBySession: { mine: 2, other: 8, disabled: 0 } })
  await s.talk()
  expect((await runCommand($, '保温 自动测')).text).toContain('已开始')
  await runCommand($, '保温 自动 关')
  expect(s.options.saved).toMatchObject({ keepTimes: 0, keepEpoch: 2, keepTimesBySession: { disabled: 0 } })
  await s.clock.advance(75 * MIN)
  expect(s.calls).toEqual([])
})

test('另一窗口先关再开，旧自动测不能继续探测', async ($, on) => {
  const s = await boot($, on)
  await runCommand($, '保温 自动测')
  await s.clock.advance(46 * MIN)
  expect(s.calls).toEqual([16])
  s.options.saved = { keepTimes: 2, keepEpoch: 1 }
  await s.clock.advance(25 * MIN)
  expect(s.calls).toEqual([16])
})

test('发送前读取即时额度，未推送的 100% 也生效', async ($, on) => {
  const s = await boot($, on, ENABLED)
  await s.talk()
  s.options.full = true
  await s.clock.advance(61 * MIN)
  await runCommand($, '保温')
  await runCommand($, '保温 自动测')
  await s.clock.advance(30 * MIN)
  expect(s.calls).toEqual([])
})

for (const source of ['clear', 'resume', 'fork'] as const) {
  test('恢复隐藏横栏的偏好并取消过期任务 ' + source, async ($, on) => {
    const s = await boot($, on, ENABLED)
    await s.talk()
    s.options.saved = { ...ENABLED, isBandHidden: true }
    await $.classic.SessionStart({ source })
    expect(await bandLine($)).toBe('')
    await s.clock.advance(61 * MIN)
    expect(s.calls).toEqual([])
  })
}

test('本机记录范围逐级授权，收回后不读新增记录', async ($, on) => {
  const s = await boot($, on)
  const panel = await mountSettings($)
  expect(s.fs.reads).toEqual([])
  await panel.press({ key: 'history-scope-session' })
  await s.clock.advance(50)
  expect(s.fs.reads).toEqual([MINE + ' 0'])
  await panel.press({ key: 'history-scope-all' })
  await runCommand($, '详情')
  await s.clock.advance(50)
  expect(s.fs.reads).toContain(OTHER + ' 0')
  await panel.press({ key: 'history-scope-live' })
  s.fs.reads.length = 0
  s.fs.append(MINE, TURN_1)
  s.fs.append(OTHER, TURN_1)
  await complete($, 'unused')
  await s.clock.advance(31_000)
  expect(s.fs.reads).toEqual([])
  await panel.unmount()
})

test('收回权限中断进行中的跨项目扫描', async ($, on) => {
  const s = await boot($, on, { historyScope: 'all', isFootOff: true })
  s.fs.reads.length = 0
  const release = s.fs.hold()
  await runCommand($, '详情')
  await s.clock.advance(1)
  const panel = await mountSettings($)
  await panel.press({ key: 'history-scope-live' })
  release()
  await s.clock.advance(500)
  expect(s.fs.reads).not.toContain(OTHER + ' 0')
  const detail = await mountDetail($)
  expect((await linesOf(detail)).join(' ')).toContain('仅显示实时用量')
  await detail.unmount()
  await panel.unmount()
})

test('关闭撤回提醒时不读取消息内容', async ($, on) => {
  const s = await boot($, on, { historyScope: 'session', isTakeBackOff: true })
  await $.turn.complete({ turnId: 'stop', answer: '', durationMs: 10, isAborted: true, reason: 'aborted' })
  await s.clock.advance(5000)
  expect(s.options.messages).toBe(0)
})

test('清理统计只删插件的跨项目汇总，需显式确认', async ($, on) => {
  const s = await boot($, on, { historyScope: 'all', isFootOff: true })
  await runCommand($, '清理统计')
  expect(s.deletes).toEqual([])
  await runCommand($, '清理统计 确认')
  expect(s.deletes).toEqual(['history', 'rates', 'weekRates', 'weekStep'])
  expect(s.options.saved).toMatchObject({ historyScope: 'live' })
})

test('身份改变后不借新会话发送旧保温', async ($, on) => {
  const s = await boot($, on, ENABLED)
  await s.talk()
  s.options.id = 'changed'
  await s.clock.advance(61 * MIN)
  expect(s.calls).toEqual([])
})

test('引擎报告缓存已提前过期不尝试续期', async ($, on) => {
  const s = await boot($, on, ENABLED)
  await s.talk()
  s.options.expiresAt = NOW + MIN
  await s.clock.advance(61 * MIN)
  expect(s.calls).toEqual([])
})

test('保温按实际模型估价，未知模型不冒用其他价格', () => {
  const u = usage(0, 0, 150_000, 0)
  expect(costOf(u, '1h', MODEL).cost?.toFixed(4)).toBe('0.0300')
  expect(costOf(u, '1h', 'claude-sonnet-5-6').cost?.toFixed(4)).toBe('0.0150')
  expect(costOf(u, '1h', 'claude-haiku-5-5').cost?.toFixed(4)).toBe('0.0075')
  expect(costOf(u, '1h', 'other-model').cost).toBeNull()
  expect(savedBy('other-model', 150_000, '1h')).toBeNull()
})
