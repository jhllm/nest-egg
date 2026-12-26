// 纯函数：费用怎么估、一轮叫什么、幕后请求怎么读
import { expect, test } from 'claude-code/testing'

import { callKindOf, feedCallChunk, newCallFile } from '../hooks/calls'
import { billOf, costsOf, searchesOf, sumBills, totalCost } from '../hooks/price'
import type { Costs } from '../hooks/price'
import { titleOf } from '../hooks/title'
import { reqOf } from '../hooks/transcript'
import { call, usage } from './helpers'

const M = 1_000_000
const PLAIN = { write1h: 0, isFast: false, searches: 0 }
const tokens = (input: number, output = 0, cacheRead = 0, cacheWrite = 0) => ({ input, output, cacheRead, cacheWrite })

// 多少钱（美元），去掉浮点数的尾巴；没有价格是 null
const dollarsOf = (c: Costs | null) => (c === null ? null : Number(totalCost(c).toFixed(9)))
const costOf = (model: string, t: ReturnType<typeof tokens>, terms: Partial<typeof PLAIN> = {}) =>
  dollarsOf(costsOf(model, t, { ...PLAIN, ...terms }))

test('费用：四项各按各的单价；写缓存按有效期分两种价', () => {
  expect(costOf('claude-opus-5-6', tokens(M))).toBe(4)
  expect(costOf('claude-opus-5-6', tokens(0, M))).toBe(20)
  expect(costOf('claude-opus-5-6', tokens(0, 0, M))).toBe(0.2)
  // 5 分钟的是输入价的 1.25 倍，1 小时的是 2 倍
  expect(costOf('claude-opus-5-6', tokens(0, 0, 0, M))).toBe(5)
  expect(costOf('claude-opus-5-6', tokens(0, 0, 0, M), { write1h: M })).toBe(8)
  expect(costOf('claude-opus-5-6', tokens(0, 0, 0, M), { write1h: 400_000 })).toBe(6.2)
  // 记录前后对不上时，1 小时的不会比写入的总数还多
  expect(costOf('claude-opus-5-6', tokens(0), { write1h: M })).toBe(0)
  // 带日期的模型名一样认
  expect(costOf('claude-haiku-4-5-20251001', tokens(M))).toBe(1)
})

test('费用：Haiku 5.5 超过 10 万 token 整次按贵的算；快速模式两倍；搜网页按次', () => {
  expect(costOf('claude-haiku-5-5', tokens(50_000, 0, 50_000))).toBe(0.0055)
  expect(costOf('claude-haiku-5-5', tokens(50_000, 0, 50_001))).toBe(0.02750005)

  expect(costOf('claude-opus-5-6', tokens(M, M), { isFast: true })).toBe(48)
  // 没有快速模式的模型写着快速：不猜
  expect(costOf('claude-sonnet-5-6', tokens(M), { isFast: true })).toBeNull()
  expect(costOf('some-new-model', tokens(M))).toBeNull()

  const searched = costsOf('claude-opus-5-6', tokens(0), { ...PLAIN, searches: 3 })!
  expect(dollarsOf(searched)).toBe(0.03)
  expect(searchesOf(searched)).toBe(3)
})

test('费用：记录里的用量怎么读；合计里没有价格的单独数', () => {
  const known = reqOf('claude-opus-5-6', {
    ...usage(M, 0, 0, M),
    cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: M },
    server_tool_use: { web_search_requests: 1 },
    speed: 'standard',
  })
  expect(dollarsOf(known.costs)).toBe(12.01)
  expect(dollarsOf(reqOf('claude-opus-5-6', { ...usage(M, 0, 0, 0), speed: 'fast' }).costs)).toBe(8)

  const unknown = reqOf('some-new-model', usage(1, 2, 3, 4))
  const bill = sumBills([billOf([known, unknown]), billOf([unknown])])
  expect(bill.requests).toBe(3)
  expect(bill.unpriced).toBe(2)
  expect(bill.tokens).toEqual({ input: M + 2, output: 4, cacheRead: 6, cacheWrite: M + 8 })
  expect(dollarsOf(bill.costs)).toBe(12.01)
})

test('一轮的名字：你发的第一行字、命令、后台任务、定时任务、图片', () => {
  const part = (text: string) => ({ type: 'text', text })
  expect(titleOf('\n  修掉这个问题  \n第二行')).toEqual({ kind: 'text', text: '修掉这个问题' })
  expect(titleOf([part('<system-reminder>\n提示\n</system-reminder>'), part('真正的话')])).toEqual({
    kind: 'text',
    text: '真正的话',
  })
  expect(titleOf('<system-reminder>a</system-reminder>\n<system-reminder>b</system-reminder>\n你好').text).toBe('你好')
  expect(titleOf('<pasted_content id="1">\n贴进来的\n</pasted_content>').text).toBe('贴进来的')
  // 按字截，不会把表情切成两半
  expect([...titleOf('😀'.repeat(300)).text]).toHaveLength(200)

  expect(titleOf('<command-message>nest-egg</command-message>\n<command-name>/nest-egg</command-name>\n<command-args>保温 自动</command-args>')).toEqual(
    { kind: 'command', text: '/nest-egg 保温 自动' },
  )
  expect(titleOf('<command-name>/compact</command-name>').text).toBe('/compact')
  expect(titleOf('<bash-input>ls -la</bash-input>')).toEqual({ kind: 'command', text: '! ls -la' })
  expect(
    titleOf('<task-notification>\n<task-id>x</task-id>\n<summary>Agent "查价目" finished</summary>\n</task-notification>'),
  ).toEqual({ kind: 'task', text: 'Agent "查价目" finished' })
  expect(titleOf('<scheduled-task name="每天早报" file="/x">\n…')).toEqual({ kind: 'schedule', text: '每天早报' })

  expect(titleOf([{ type: 'image' }])).toEqual({ kind: 'image', text: '' })
  expect(titleOf([{ type: 'image' }, part('看这张图')]).text).toBe('看这张图')
  for (const nothing of ['', '  \n ', [], null, undefined, 3, [null]]) {
    expect(titleOf(nothing)).toEqual({ kind: 'none', text: '' })
  }
})

test('幕后请求：模型写在发出去的那行，顺着找；没写的按对话的模型；没用量的不算', () => {
  const f = newCallFile('/c')
  feedCallChunk(
    f,
    call('c1', 'compact', usage(20, 4000, 9000, 0), { sec: 5, model: 'claude-opus-5-6' }) +
      call('c2', 'WebSearch', usage(900, 300, 0, 0), { model: 'claude-haiku-5-5' }) +
      call('c3', 'complete', usage(12, 3, 60_000, 0), { plugin: 'nest-egg' }) +
      // 出错的：四项都是 0
      call('c4', 'complete', usage(0, 0, 0, 0), { plugin: 'nest-egg' }) +
      '不是 JSON\nnull\n{"type":"attachment"}\n',
    'claude-opus-5-5',
  )

  expect([...f.calls.values()].map(c => [c.source, c.model, c.tokens.output])).toEqual([
    ['compact', 'claude-opus-5-6', 4000],
    ['WebSearch', 'claude-haiku-5-5', 300],
    ['complete', 'claude-opus-5-5', 3],
  ])
  expect(f.calls.get('c1')?.at).toBe(Date.UTC(2026, 0, 1, 0, 0, 5))
})

test('幕后请求：是哪一种', () => {
  const kind = (source: string, plugin = '') => callKindOf({ ...reqOf('m', {}), at: null, source, plugin })
  expect(kind('compact')).toEqual({ kind: 'compact', name: '' })
  expect(kind('WebSearch')).toEqual({ kind: 'search', name: '' })
  expect(kind('WebFetch')).toEqual({ kind: 'fetch', name: '' })
  // 自己发的就是保温；以前的名字也算
  expect(kind('complete', 'nest-egg')).toEqual({ kind: 'keep', name: '' })
  expect(kind('complete', 'token-meter')).toEqual({ kind: 'keep', name: '' })
  expect(kind('complete', 'other')).toEqual({ kind: 'plugin', name: 'other' })
  expect(kind('something-new')).toEqual({ kind: 'other', name: 'something-new' })
})
