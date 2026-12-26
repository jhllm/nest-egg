// 主对话最近一次请求：几点发出、会话当时用哪个模型、推理强度多少。
// 保温要和它一模一样才读得到缓存。引擎发的时候用的是会话现在的模型和强度，
// 你闲着时换过的话，照默认发就等于把整段对话重写一遍

import { atom, read, update } from 'claude-code'
import type { EngineInterface, TurnStepInput } from 'claude-code'

import type { LastRequest } from '../types'

const last = atom({ plugin: 'nest-egg', key: 'last' } as const, null as LastRequest | null, { shape: 'last-2' })

// 正在进行的这次请求；成了才算数
let started: LastRequest | null = null

export async function resetLast($: EngineInterface): Promise<void> {
  started = null
  await update($, last, () => null)
}

/** 主对话最近一次请求；会话刚打开、还没有请求时为 null */
export async function getLast($: EngineInterface): Promise<LastRequest | null> {
  return read($, last)
}

/** 会话现在用的模型；读不到时为空 */
export async function modelNow($: EngineInterface): Promise<string> {
  try {
    return await $.session.model()
  } catch {
    return ''
  }
}

/** 主对话的请求发出时 */
export async function lastStarted($: EngineInterface, effort: TurnStepInput['effort']): Promise<void> {
  started = {
    at: await $.clock.now(),
    sessionId: await $.session.id().catch(() => ''),
    model: await modelNow($),
    effort: typeof effort === 'string' ? effort : null,
  }
}

/** 主对话的请求成了 */
export async function lastEnded($: EngineInterface): Promise<void> {
  const x = started
  if (x !== null) {
    await update($, last, () => x)
  }
}
