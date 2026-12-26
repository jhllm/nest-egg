// 读子代理的记录文件（主记录文件旁边 subagents/agent-<id>.jsonl，一个子代理一个文件；
// 它的任务名在旁边的 agent-<id>.meta.json 里）。纯函数，不碰 $。子代理算进它开始的那一轮

import { addBills, billOf, NO_BILL } from './price'
import type { Bill } from './price'
import type { Cursor } from './reader'
import { feedLines, parseRow, requestOf, timeOf } from './transcript'
import type { Req } from './transcript'

export type AgentFile = Cursor & {
  /** 子代理的 id（文件名里 agent- 后面那段） */
  id: string
  /** 派给它的任务叫什么；还没读到时为 null */
  name: string | null
  /** 第一行记录的时间，用来找它属于主对话的哪一轮 */
  startedAt: number | null
  /** 每次请求，按请求 id */
  byRequest: Map<string, Req>
}

/** 若干个子代理的合计 */
export type AgentSum = Bill & { agents: number }

export const NO_AGENTS: AgentSum = { ...NO_BILL, agents: 0 }

/** 文件名是不是子代理的记录文件；是的话返回子代理 id */
export const agentIdOf = (name: string): string | null => /^agent-(.+)\.jsonl$/.exec(name)?.[1] ?? null

/** 写着任务名的那个文件叫什么 */
export const metaNameOf = (id: string): string => `agent-${id}.meta.json`

/** 那个文件里的任务名；没有的话用子代理的种类，读不懂是空的 */
export const taskNameOf = (json: string): string => {
  try {
    const { description, agentType } = JSON.parse(json) as { description?: unknown; agentType?: unknown }
    return [description, agentType].find((x): x is string => typeof x === 'string' && x !== '') ?? ''
  } catch {
    return ''
  }
}

export const newAgentFile = (path: string, id: string): AgentFile => ({
  path,
  offset: 0,
  isSkipping: false,
  id,
  name: null,
  startedAt: null,
  byRequest: new Map(),
})

export const feedAgentLine = (a: AgentFile, line: string): void => {
  const row = parseRow(line)
  if (row === null) {
    return
  }
  a.startedAt ??= timeOf(row)
  const found = requestOf(row)
  if (found !== null && !found.isCopied) {
    a.byRequest.set(found.id, found.req)
  }
}

export const feedAgentChunk = (a: AgentFile, text: string): number =>
  feedLines(text, line => feedAgentLine(a, line))

export const sumAgents = (files: Iterable<AgentFile>): AgentSum => {
  let sum = NO_AGENTS
  for (const a of files) {
    if (a.byRequest.size > 0) {
      sum = { ...addBills(sum, billOf(a.byRequest.values())), agents: sum.agents + 1 }
    }
  }
  return sum
}

/**
 * 按主对话每一轮的开头时间（starts，按先后），看子代理是哪一轮开的：
 * 开头不晚于子代理第一行记录的最后一轮。不知道时是 -1
 */
export const turnOf = (a: Readonly<AgentFile>, starts: readonly (number | null)[]): number => {
  const at = a.startedAt
  return at === null ? -1 : starts.findLastIndex(s => s !== null && s <= at)
}

/** 每一轮开的子代理的合计；不知道是哪一轮开的不算 */
export const agentsByTurn = (
  files: Iterable<AgentFile>,
  starts: readonly (number | null)[],
): Map<number, AgentSum> => {
  const groups = new Map<number, AgentFile[]>()
  for (const a of files) {
    const turn = a.byRequest.size === 0 ? -1 : turnOf(a, starts)
    if (turn >= 0) {
      groups.set(turn, [...(groups.get(turn) ?? []), a])
    }
  }
  return new Map([...groups].map(([turn, list]) => [turn, sumAgents(list)]))
}
