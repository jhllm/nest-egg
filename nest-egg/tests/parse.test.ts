// 纯函数：解析主对话和子代理的记录文件、数字怎么写
import { expect, test } from 'claude-code/testing'

import { agentIdOf, agentsByTurn, feedAgentChunk, newAgentFile, sumAgents } from '../hooks/agents'
import { compact, contextText, durationText, modelName, toolName } from '../hooks/format'
import { totalCost } from '../hooks/price'
import {
  allTurns,
  currentTurn,
  feedChunk,
  feedLines,
  lookup,
  mainTotal,
  newScan,
  turnCount,
  utf8Bytes,
  writeCauseOf,
} from '../hooks/transcript'
import { AGENT_1, compaction, lines, prompt, reply, text, tool, TURN_1, usage, zeroed } from './helpers'

// 记录文件里时间的起点：2026-01-01 零点（见 helpers 的 at）
const T0 = Date.UTC(2026, 0, 1)

test('解析：一轮的统计挂在最后一段文字回复上', () => {
  const s = newScan('/t')
  const all =
    TURN_1 +
    lines(
      // 混进主记录文件的子代理记录、引擎自己编的回复不算
      reply('s1', 'rs', text('sub'), usage(999, 999, 999, 999), { isSidechain: true }),
      reply('x1', 'rx', text('err'), usage(0, 0, 0, 0), { model: '<synthetic>' }),
      prompt('p2', 'again'),
      reply('b1', 'r3', text('中文回复'), usage(1, 2, 3, 4)),
    )

  expect(feedChunk(s, all)).toBe(utf8Bytes(all))
  expect(turnCount(s)).toBe(2)
  const first = lookup(s, 'm-r2-t0')
  expect(first?.index).toBe(0)
  expect(first?.requests.length).toBe(2)
  expect(first?.tokens).toEqual({ input: 15, output: 70, cacheRead: 2100, cacheWrite: 100 })
  expect(first?.durationMs).toBe(65_000)
  expect(first?.contextTokens).toBe(1225)
  expect(first?.isModelChanged).toBe(true)
  // 只有最后一段文字挂统计
  expect(lookup(s, 'm-r1-t0')).toBeUndefined()
  // 最后一轮还开着，也查得到；没有开头的时间就不算用时；模型没换
  const second = lookup(s, 'm-r3-t0')
  expect(second?.index).toBe(1)
  expect(second?.tokens).toEqual({ input: 1, output: 2, cacheRead: 3, cacheWrite: 4 })
  expect(second?.durationMs).toBeNull()
  expect(second?.isModelChanged).toBe(false)
})

test('解析：账本的合计、最后一轮、最近一次请求、每轮开头时间', () => {
  const s = newScan('/t')
  feedChunk(
    s,
    TURN_1 +
      lines(
        // 只调了工具、没有文字回复的一轮：挂不了统计，但请求照样算进合计
        prompt('p2', 'quiet', 100),
        reply('b1', 'r3', tool, usage(1, 1, 1, 1), { sec: 101 }),
        prompt('p3', 'more', 200),
        reply('c1', 'r4', text('ok'), usage(1, 2, 3, 4), { sec: 201 }),
      ),
  )

  expect(turnCount(s)).toBe(2)
  expect(s.starts).toEqual([T0, T0 + 100_000, T0 + 200_000])
  expect(mainTotal(s)).toEqual({ requests: 4, tokens: { input: 17, output: 73, cacheRead: 2104, cacheWrite: 105 } })
  expect(currentTurn(s)).toEqual({ requests: 1, tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 } })
  expect(s.last?.tokens).toEqual({ input: 1, output: 2, cacheRead: 3, cacheWrite: 4 })

  // 新的一轮刚开始、还没有请求：最后一轮没有合计
  feedChunk(s, lines(prompt('p4', 'next', 300)))
  expect(currentTurn(s)).toBeNull()
  expect(mainTotal(s).requests).toBe(4)
})

test('解析：/reload-plugins 这类命令和压缩摘要不算一轮；后面跟着请求的命令从敲的时间算起', () => {
  const s = newScan('/t')
  const caveat = (uuid: string, sec: number) =>
    prompt(uuid, '<local-command-caveat>The command below was run directly</local-command-caveat>', sec, {
      isMeta: true,
    })
  const command = (uuid: string, name: string, sec: number) =>
    prompt(uuid, `<command-name>/${name}</command-name>\n            <command-message>${name}</command-message>`, sec)
  feedChunk(
    s,
    TURN_1 +
      lines(
        caveat('c1', 100),
        command('c2', 'reload-plugins', 100),
        JSON.stringify({ type: 'system', subtype: 'local_command', content: '<local-command-stdout>Reloaded</local-command-stdout>' }),
        caveat('c3', 120),
        command('c4', 'nest-egg', 120),
        prompt('c5', '<bash-input>ls</bash-input>', 130),
        prompt('c6', '<bash-stdout>a.txt</bash-stdout><bash-stderr></bash-stderr>', 131),
        // 压缩后引擎塞进来的摘要
        prompt('c7', 'This session is being continued from a previous conversation', 90, {
          isCompactSummary: true,
          isVisibleInTranscriptOnly: true,
        }),
      ),
  )

  // 还是第一轮：横栏的"本轮"照旧
  expect(turnCount(s)).toBe(1)
  expect(s.starts).toEqual([T0])
  expect(currentTurn(s)?.requests).toBe(2)

  // 技能、/compact 这类命令后面有请求：算新一轮，从敲命令的时间算起
  feedChunk(
    s,
    lines(
      command('k1', 'plugin-authoring', 200),
      prompt('k2', '技能的说明……', 200, { isMeta: true }),
      reply('d1', 'r5', text('好'), usage(1, 1, 1, 1), { sec: 230 }),
    ),
  )
  expect(turnCount(s)).toBe(2)
  expect(s.starts).toEqual([T0, T0 + 200_000])
  expect(lookup(s, 'm-r5-t0')?.durationMs).toBe(30_000)
})

test('解析：从上一个会话抄过来的旧请求挂在旧消息下面，不进合计', () => {
  const s = newScan('/t')
  feedChunk(
    s,
    lines(
      prompt('p0', '压缩摘要', 0, { isCompactSummary: true }),
      prompt('p1', '以前说的', 10),
      reply('a1', 'r1', tool, zeroed(1, 2, 3000, 4), { sec: 11 }),
      reply('a2', 'r2', text('以前答的'), zeroed(5, 6, 7000, 8), { sec: 20 }),
      prompt('p2', '说到一半', 30),
      reply('b1', 'r3', tool, zeroed(1, 1, 1, 1), { sec: 31 }),
    ),
  )

  // 旧消息下面照样有统计，数是原来的
  expect(lookup(s, 'm-r2-t0')?.tokens).toEqual({ input: 6, output: 8, cacheRead: 10_000, cacheWrite: 12 })
  // 这个会话自己还没有请求
  expect(mainTotal(s).requests).toBe(0)
  expect(currentTurn(s)).toBeNull()
  expect(s.last).toBeNull()

  // 说到一半的那轮接着来：只算自己发的；第一次请求和压缩比，不和抄来的比
  feedChunk(s, lines(reply('b2', 'r4', text('接着答'), usage(10, 20, 0, 9000), { sec: 40 })))
  expect(mainTotal(s)).toEqual({ requests: 1, tokens: { input: 10, output: 20, cacheRead: 0, cacheWrite: 9000 } })
  expect(currentTurn(s)?.requests).toBe(1)
  expect(lookup(s, 'm-r4-t0')?.requests.map(r => r.isCopied)).toEqual([true, false])
  expect(writeCauseOf(s, { input: 10, output: 20, cacheRead: 0, cacheWrite: 9000 })).toEqual({ kind: 'compacted' })

  // 没有 iterations 的也不进合计
  feedChunk(s, lines(prompt('p3', '再来', 50), reply('c1', 'r5', text('x'), usage(0, 0, 0, 0), { sec: 51 })))
  expect(mainTotal(s).requests).toBe(1)
})

test('解析：每一轮的名字、开头、请求；只发图片也是一轮，没有文字回复的轮也列', () => {
  const s = newScan('/t')
  const image = JSON.stringify({
    type: 'user',
    uuid: 'p2',
    timestamp: '2026-01-01T00:01:40.000Z',
    message: { role: 'user', content: [{ type: 'image', source: {} }] },
  })
  feedChunk(
    s,
    TURN_1 +
      lines(
        image,
        reply('b1', 'r3', tool, usage(1, 1, 1, 1), { sec: 101 }),
        prompt('p3', '<command-name>/compact</command-name>', 200),
        reply('c1', 'r4', text('ok'), usage(1, 2, 3, 4), { sec: 201 }),
      ),
  )

  const turns = allTurns(s)
  expect(turns.map(t => [t.id, t.index, t.title.kind, t.title.text, t.requests.length])).toEqual([
    ['r1', 0, 'text', 'hi', 2],
    ['r3', 1, 'image', '', 1],
    ['r4', 2, 'command', '/compact', 1],
  ])
  // 每次请求是什么时候发的：第一次是你发消息时，后面的是上一个工具结果写下时（这里没写时间，按回复的算）
  expect(turns[0]!.requests.map(r => r.at)).toEqual([T0, T0 + 65_000])
})

test('解析：界面上的 id 是 API 消息 id 加第几段文字', () => {
  const s = newScan('/t')
  // 同一条 API 消息分三行存：文字、调工具、又一段文字；挂在第二段文字（-t1）上
  feedChunk(
    s,
    lines(
      prompt('p1', 'hi'),
      reply('a1', 'r1', text('先看看'), usage(1, 1, 1, 1)),
      reply('a2', 'r1', tool, usage(1, 1, 1, 1)),
      reply('a3', 'r1', text('看完了'), usage(1, 2, 3, 4)),
    ),
  )

  expect(lookup(s, 'm-r1-t1')?.tokens).toEqual({ input: 1, output: 2, cacheRead: 3, cacheWrite: 4 })
  expect(lookup(s, 'm-r1-t0')).toBeUndefined()
  // 记录文件里每行自己的 id 不是界面上的 id
  expect(lookup(s, 'a3')).toBeUndefined()
})

test('解析：没写完的最后一行留到下次，读掉的字节数按 UTF-8 算', () => {
  const s = newScan('/t')
  const whole = lines(prompt('p1', '你好'))
  const partial = reply('a1', 'r1', text('半'), usage(1, 1, 1, 1)).slice(0, 40)

  expect(feedChunk(s, whole + partial)).toBe(utf8Bytes(whole))
  expect(utf8Bytes('你好')).toBe(6)
  expect(feedChunk(s, partial)).toBe(0)
  expect(turnCount(s)).toBe(0)
})

test('解析：只挑含有某几个字的行；别的行跳过，照样算读掉了', () => {
  const got: string[] = []
  const keep = (line: string) => {
    got.push(line)
  }
  const whole = '甲 a\n\n乙 b 乙\n丙\n乙 c\n'
  expect(feedLines(`${whole}乙 没写完`, keep, '乙')).toBe(utf8Bytes(whole))
  expect(got.splice(0)).toEqual(['乙 b 乙', '乙 c'])

  // 不说挑哪些，就是每一行，空行除外
  expect(feedLines(`${whole}乙 没写完`, keep)).toBe(utf8Bytes(whole))
  expect(got.splice(0)).toEqual(['甲 a', '乙 b 乙', '丙', '乙 c'])
  // 一行都没写完
  expect(feedLines('乙', keep, '乙')).toBe(0)
  expect(got).toEqual([])
})

test('子代理：文件名认 id，请求按 id 去重，按开始时间分到主对话的轮', () => {
  expect(agentIdOf('agent-fixture01.jsonl')).toBe('fixture01')
  expect(agentIdOf('agent-a1.meta.json')).toBeNull()
  expect(agentIdOf('calls.jsonl.record')).toBeNull()

  const a = newAgentFile('/s/subagents/agent-a1.jsonl', 'a1')
  expect(feedAgentChunk(a, AGENT_1)).toBe(utf8Bytes(AGENT_1))
  expect(a.startedAt).toBe(T0 + 30_000)
  expect(a.byRequest.size).toBe(2)

  // 第二个子代理第 150 秒开始，属于第二轮；还没有请求的不算
  const b = newAgentFile('/s/subagents/agent-b.jsonl', 'b')
  feedAgentChunk(b, lines(prompt('t0', 'go', 150), reply('t1', 'rb', text('x'), usage(1, 1, 1, 1), { sec: 151 })))
  const empty = newAgentFile('/s/subagents/agent-c.jsonl', 'c')
  feedAgentChunk(empty, lines(prompt('u0', 'go', 160)))

  const sum = sumAgents([a, b, empty])
  expect(sum).toMatchObject({
    agents: 2,
    requests: 3,
    tokens: { input: 201, output: 21, cacheRead: 1, cacheWrite: 1 },
    unpriced: 0,
  })
  // 输入 4 美元、输出 20、读 0.2、写 5，每百万 token
  expect(totalCost(sum.costs).toFixed(9)).toBe(((201 * 4 + 21 * 20 + 0.2 + 5) / 1e6).toFixed(9))
  const byTurn = agentsByTurn([a, b, empty], [T0, T0 + 100_000])
  expect(byTurn.get(0)?.requests).toBe(2)
  expect(byTurn.get(1)?.requests).toBe(1)
  expect(byTurn.size).toBe(2)
})

test('解析：一次请求为什么要写缓存；有效期按上一次请求写的是 5 分钟还是 1 小时', () => {
  const s = newScan('/t')
  const five = { ...usage(10, 10, 0, 1000), cache_creation: { ephemeral_5m_input_tokens: 1000 } }
  const hour = { ...usage(10, 10, 0, 2000), cache_creation: { ephemeral_1h_input_tokens: 2000 } }
  const cause = (read: number, write: number) =>
    writeCauseOf(s, { input: 10, output: 10, cacheRead: read, cacheWrite: write })

  feedChunk(s, lines(prompt('p1', 'a', 0), reply('a1', 'r1', tool, five, { sec: 5 }), reply('a2', 'r1', tool, five, { sec: 9 })))
  expect(cause(0, 1000)).toEqual({ kind: 'first' })

  // 隔了 6 分钟：5 分钟的缓存过期了
  feedChunk(s, lines(prompt('p2', 'b', 360), reply('a3', 'r2', text('x'), hour, { sec: 400 })))
  expect(cause(0, 2000)).toEqual({ kind: 'expired', idleMs: 360_000, isNewModel: false })

  // 隔了 10 分钟：1 小时的缓存还在，那就是前面的内容变了
  feedChunk(s, lines(prompt('p3', 'c', 960), reply('a4', 'r3', text('y'), usage(10, 10, 0, 3000), { sec: 970 })))
  expect(cause(0, 3000)).toEqual({ kind: 'changed' })

  // 子代理的请求不算；还没写进来的找不到
  feedChunk(s, lines(reply('s1', 'rs', tool, usage(10, 10, 0, 4000), { sec: 980, isSidechain: true })))
  expect(cause(0, 4000)).toBe(undefined)
})

test('解析：最近一次压缩：几点、是不是自动的、压缩以后头一次请求在第几轮', () => {
  const s = newScan('/t')
  feedChunk(s, TURN_1)
  expect(s.compacted).toBeNull()

  // 一轮进行到一半压缩了；摘要是 80 秒以前写好的，时间按压缩那一行算
  feedChunk(s, lines(prompt('p2', 'more', 100), reply('b1', 'r3', tool, usage(1, 2, 3, 4), { sec: 110 })))
  feedChunk(s, lines(...compaction(200, 'auto', 120)))
  expect(s.compacted).toEqual({ at: T0 + 200_000, isAuto: true, turn: null })
  feedChunk(s, lines(reply('b2', 'r4', tool, usage(1, 2, 3, 4), { sec: 210 })))
  expect(s.compacted).toEqual({ at: T0 + 200_000, isAuto: true, turn: 1 })
  // 之后的请求不改它
  feedChunk(s, lines(prompt('p3', 'more', 300), reply('b3', 'r5', text('ok'), usage(1, 2, 3, 4), { sec: 310 })))
  expect(s.compacted?.turn).toBe(1)

  // 又压缩一次，这次是你敲的 /compact；子代理的、没写时间的、不是压缩的都不算
  feedChunk(s, lines(...compaction(400, 'manual')))
  expect(s.compacted).toEqual({ at: T0 + 400_000, isAuto: false, turn: null })
  const [row = ''] = compaction(500)
  const o = JSON.parse(row) as object
  for (const other of [
    { isSidechain: true },
    { timestamp: undefined },
    { subtype: 'microcompact_boundary' },
    // 别的系统行，里面碰巧有粗筛认的字
    { subtype: 'informational', about: { type: 'user' } },
  ]) {
    feedChunk(s, lines(JSON.stringify({ ...o, ...other })))
  }
  expect(s.compacted?.at).toBe(T0 + 400_000)
  // 压缩不算一轮
  expect(allTurns(s)).toHaveLength(3)
})

test('解析：换新文件接着聊，压缩那一行也抄过来：时间照旧，后面抄来的请求也算"压缩以后"', () => {
  const s = newScan('/t')
  feedChunk(
    s,
    lines(
      ...compaction(100),
      reply('a1', 'r1', text('old'), zeroed(1, 2, 3, 4), { sec: 110 }),
      prompt('p2', '问', 200),
      reply('b1', 'r2', text('new'), usage(1, 2, 3, 4), { sec: 210 }),
    ),
  )
  expect(s.compacted).toEqual({ at: T0 + 100_000, isAuto: true, turn: 0 })
  expect(s.open?.index).toBe(1)
})

test('解析：最近一次回复什么时候写完：按最后一行算，抄过来的不算', () => {
  const s = newScan('/t')
  feedChunk(s, lines(reply('a0', 'r0', text('old'), zeroed(1, 2, 3, 4), { sec: 5 })))
  expect(s.endedAt).toBeNull()
  feedChunk(s, TURN_1)
  expect(s.endedAt).toBe(T0 + 65_000)
  // 你发了消息、还没回复，不算
  feedChunk(s, lines(prompt('p2', 'more', 100)))
  expect(s.endedAt).toBe(T0 + 65_000)
})

test('数字和文字的写法', () => {
  expect([999, 1234, 12_345, 123_456, 999_600, 1_234_567].map(compact)).toEqual([
    '999',
    '1.2k',
    '12.3k',
    '123k',
    '1M',
    '1.2M',
  ])
  expect([45_000, 192_000, 3_600_000, 3_900_000].map(durationText)).toEqual([
    '45 秒',
    '3 分 12 秒',
    '1 小时',
    '1 小时 5 分',
  ])
  expect(modelName('claude-opus-5-5')).toBe('Opus 5.5')
  expect(modelName('claude-haiku-4-5-20251001')).toBe('Haiku 4.5')
  expect(modelName('claude-fable-5')).toBe('Fable 5')
  expect(modelName('gpt-x')).toBe('gpt-x')
  expect(toolName('mcp__ccd_turn__update_plan')).toBe('update_plan')
  expect(toolName('Bash')).toBe('Bash')
  expect(contextText(50_000, 200_000)).toBe('上下文 25%')
  expect(contextText(50_000, 0)).toBe('上下文 50k')
})
