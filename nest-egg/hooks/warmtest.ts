// 保温自动测（/nest-egg 保温 自动测）：插件自己掐时间，不用人记。
// 过期前四分之一个有效期（1h 缓存是 15 分钟）自动保温一次；原过期时间过后六分之一个有效期（10 分钟）
// 再发一次同样的小请求做探测。这段时间没有别的请求碰过缓存，探测还读得到，就说明保温真的续上了。
// 保温之前有新请求就顺延，之后有就作废。结果弹提示，也存进全局存储给"保温 结果"看。
// 定时器在插件重新加载、应用关掉时就没了：进度也存一份，回头能说清是中断了

import type { EngineInterface, ModelCompleteResult } from 'claude-code'

import { clockText, compact, dollars } from './format'
import { extendCache } from './gauge'
import { t } from './lang'
import { isTurnRunning } from './live'
import { confirmedSettings, isWarmPaused } from './settings'
import { modelNow } from './last'
import { abortWarm, cacheText, costOf, errorText, estimate, failText, limitLines, plus, rewrite, send, TTL_MS } from './warm'

const KEY = 'warmTest'

/** 离过期不到这么久就不开始 */
const MIN_LEFT = 60_000

/** 回复进行中赶上保温：过这么久再看 */
const RETRY = 60_000

type Ttl = '5m' | '1h'

type Plan = {
  /** 引擎显示的过期时间（不算保温那次） */
  expiresAt: number
  ttl: Ttl
  /** 保温那次之后引擎显示的过期时间；还没保温时为 null */
  afterKeep: number | null
  /** 保温和探测一共花了多少（美元，估算） */
  spent: number | null
  id: string
  model: string
  epoch: number
  next: { at: number; step: 'keep' | 'probe' }
  timer: { cancel: () => void } | null
  lines: string[]
}

let plan: Plan | null = null

const leadOf = (ttl: Ttl): number => TTL_MS[ttl] / 4
const delayOf = (ttl: Ttl): number => TTL_MS[ttl] / 6

const spanText = (ms: number): string =>
  ms >= 120_000 ? t().test.spanMinutes(Math.round(ms / 60_000)) : t().test.spanSeconds(Math.round(ms / 1000))

const stepName = (p: Readonly<Plan>): string => t().test[p.next.step]

// 每次发小请求、出结论都在对话里记一行（灰色提示，不发给模型），回头翻得到
function note($: EngineInterface, text: string): void {
  try {
    $.ui.log(t().test.log(text))
  } catch {
    // 记不了就只存进度
  }
}

/** 自动测正在进行：手动保温会打乱它 */
export const isAutoTestRunning = (): boolean => plan !== null

// 哪个会话在测：全局存储所有会话共用，只存会话编号，不存记录文件路径
async function owner($: EngineInterface): Promise<string> {
  try {
    return await $.session.id()
  } catch {
    return ''
  }
}

// 进度和结果都存一份：插件重新加载后还能看到
async function save($: EngineInterface, text: string, isRunning: boolean): Promise<void> {
  try {
    await $.store.set(KEY, { at: await $.clock.now(), text, isRunning, owner: await owner($) })
  } catch {
    // 存不了就只弹提示
  }
}

const progressText = (p: Readonly<Plan>): string =>
  [t().test.running, ...p.lines, t().test.next(clockText(p.next.at), stepName(p))].join('\n')

function arm($: EngineInterface, p: Plan, at: number, now: number, step: 'keep' | 'probe'): void {
  if (plan !== p) {
    return
  }
  p.next = { at, step }
  p.timer = $.clock.after(Math.max(0, at - now), () => {
    void run($, p)
  })
}

async function finish($: EngineInterface, p: Plan, verdict: readonly string[]): Promise<void> {
  if (plan !== p) {
    return
  }
  plan = null
  const w = t().test
  const first = verdict[0]!.replace(/^· /, '')
  const total = p.spent !== null && p.spent > 0 ? [w.total(dollars(p.spent))] : []
  await save($, [w.title, ...p.lines, ...verdict, ...total].join('\n'), false)
  note($, first)
  try {
    $.ui.toast(w.toast(first), { timeoutMs: 30_000 })
  } catch {
    // 弹不出来就算了，结果已经存下
  }
}

async function run($: EngineInterface, p: Plan): Promise<void> {
  if (plan !== p) {
    return
  }
  try {
    await (p.next.step === 'keep' ? keep($, p) : probe($, p))
  } catch (err) {
    await finish($, p, [t().test.error(errorText(err))])
  }
}

type Shot = { r: ModelCompleteResult; cost: ReturnType<typeof costOf> }

// 发一次小请求；没发出去时回原因的几行
async function shoot($: EngineInterface, p: Plan, step: 'keep' | 'probe'): Promise<Shot | string[]> {
  const w = t().test
  if (plan !== p) {
    return [w.cancelled]
  }
  let sent: Awaited<ReturnType<typeof send>>
  try {
    sent = await send($, {
      kind: 'test', id: p.id, model: p.model, epoch: p.epoch,
      deadline: step === 'keep' ? p.expiresAt : p.next.at + MIN_LEFT,
    })
  } catch (err) {
    return [w.refused(w[step], errorText(err))]
  }
  if (plan !== p) {
    return [w.cancelled]
  }
  const cost = costOf(sent.r.usage, p.ttl, sent.model)
  if (!sent.r.isAnswered) {
    return [w.failed(w[step], failText(sent.r))]
  }
  p.spent = plus(p.spent, cost.cost)
  return { r: sent.r, cost }
}

const shotText = (s: Shot): string => {
  const u = s.r.usage
  return t().test.shot(compact(u.cache_read_input_tokens), compact(u.cache_creation_input_tokens), estimate(s.cost.cost))
}

// 第一步：过期前保温一次
async function keep($: EngineInterface, p: Plan): Promise<void> {
  const w = t().test
  const now = await $.clock.now()
  if (isTurnRunning()) {
    // 这一轮本身会续上缓存：过一会儿按新的过期时间再排
    arm($, p, now + RETRY, now, 'keep')
    return
  }
  const c = (await $.session.usage()).promptCache
  if (c?.expiresAt === undefined || c.expiresAt <= now) {
    await finish($, p, [w.coldAtKeep(cacheText(c, now))])
    return
  }
  if (c.expiresAt > p.expiresAt + 1000) {
    // 中间有新请求续上了缓存：整个计划顺延
    p.lines.push(w.postponed(clockText(now), clockText(c.expiresAt)))
    p.expiresAt = c.expiresAt
    p.ttl = c.ttl
    arm($, p, Math.max(now, c.expiresAt - leadOf(c.ttl)), now, 'keep')
    await save($, progressText(p), true)
    return
  }
  const shot = await shoot($, p, 'keep')
  if (Array.isArray(shot)) {
    await finish($, p, shot)
    return
  }
  p.lines.push(w.keepLine(clockText(now), shotText(shot)))
  note($, w.keepLog(shotText(shot)))
  if (!shot.cost.isHit) {
    await finish($, p, [w.keepMiss])
    return
  }
  const after = (await $.session.usage()).promptCache?.expiresAt
  if (plan !== p) {
    return
  }
  if (after !== undefined && after > p.expiresAt + 1000) {
    p.afterKeep = after
    p.lines.push(w.engineMoved(clockText(after)))
  } else {
    p.afterKeep = p.expiresAt
    await extendCache($, now + TTL_MS[p.ttl])
  }
  arm($, p, p.expiresAt + delayOf(p.ttl), now, 'probe')
  await save($, progressText(p), true)
}

// 第二步：原过期时间过后再发一次，看还读不读得到缓存
async function probe($: EngineInterface, p: Plan): Promise<void> {
  const w = t().test
  const now = await $.clock.now()
  if (isTurnRunning()) {
    await finish($, p, [w.probeBusy])
    return
  }
  const e = (await $.session.usage()).promptCache?.expiresAt
  const base = p.afterKeep ?? p.expiresAt
  if (e !== undefined && e > base + 1000) {
    await finish($, p, [w.newRequest(clockText(base), clockText(e))])
    return
  }
  const shot = await shoot($, p, 'probe')
  if (Array.isArray(shot)) {
    await finish($, p, shot)
    return
  }
  p.lines.push(w.probeLine(clockText(now), clockText(p.expiresAt), spanText(now - p.expiresAt), shotText(shot)))
  note($, w.probeLog(shotText(shot)))
  await finish($, p, verdictOf(shot))
}

const verdictOf = (shot: Shot): readonly string[] =>
  shot.cost.isHit
    ? t().test.renewed(compact(shot.r.usage.cache_read_input_tokens), estimate(shot.cost.redo))
    : t().test.notRenewed

/** /nest-egg 保温 自动测：排好保温和探测，回一段说明 */
export async function startAutoTest($: EngineInterface): Promise<string> {
  const w = t().test
  if (plan !== null) {
    return `${progressText(plan)}\n${w.restart}`
  }
  if (isTurnRunning()) {
    return w.busy
  }
  const { promptCache: c, rateLimits } = await $.session.usage()
  const now = await $.clock.now()
  const full = limitLines(rateLimits, now)
  if (full.length > 0) {
    return full.join('\n')
  }
  if (c?.expiresAt === undefined || c.expiresAt <= now) {
    return `${w.cold}\n· ${cacheText(c, now)}`
  }
  if (c.expiresAt - now < MIN_LEFT) {
    return w.tooLate(spanText(c.expiresAt - now))
  }
  const lead = leadOf(c.ttl)
  const delay = delayOf(c.ttl)
  const keepAt = Math.max(now, c.expiresAt - lead)
  const model = await modelNow($)
  const id = await owner($)
  const settings = await confirmedSettings($)
  if (isWarmPaused() || !id || !model || isTurnRunning() || plan !== null) {
    return t().warm.stopped
  }
  const p: Plan = {
    id, model, epoch: settings.keepEpoch,
    expiresAt: c.expiresAt,
    ttl: c.ttl,
    afterKeep: null,
    spent: 0,
    next: { at: keepAt, step: 'keep' },
    timer: null,
    lines: [w.startLine(clockText(now), clockText(c.expiresAt), c.ttl)],
  }
  plan = p
  arm($, p, keepAt, now, 'keep')
  await save($, progressText(p), true)
  const recache = c.recacheTokens
  return [
    ...w.started({
      keepAt: clockText(keepAt),
      lead: spanText(c.expiresAt - keepAt),
      probeAt: clockText(c.expiresAt + delay),
      delay: spanText(delay),
    }),
    ...(recache === undefined || recache === 0
      ? []
      : [w.startedCost(compact(recache), estimate(rewrite(model, recache, c.ttl)))]),
    ...w.startedNotes,
  ].join('\n')
}

/** 切换会话时不能把旧探测带入新会话。 */
export function resetAutoTest(): void {
  if (plan !== null) {
    plan.timer?.cancel()
    plan = null
    abortWarm()
  }
}

/** /nest-egg 保温 取消 */
export async function cancelAutoTest($: EngineInterface): Promise<string> {
  const p = plan
  if (p === null) {
    return t().test.notRunning
  }
  resetAutoTest()
  const text = [t().test.cancelled, ...p.lines].join('\n')
  await save($, text, false)
  return text
}

/** /nest-egg 保温 结果：进行中就看进度，否则看上一次的结果 */
export async function autoTestResult($: EngineInterface): Promise<string> {
  if (plan !== null) {
    return progressText(plan)
  }
  const w = t().test
  let saved: unknown
  try {
    saved = await $.store.get(KEY)
  } catch {
    saved = undefined
  }
  const o = typeof saved === 'object' && saved !== null ? (saved as Record<string, unknown>) : null
  if (o === null || typeof o.text !== 'string') {
    return w.none
  }
  if (o.isRunning !== true) {
    return o.text
  }
  if (typeof o.owner === 'string' && o.owner !== '' && o.owner !== (await owner($))) {
    return `${w.elsewhere}\n${o.text}`
  }
  return `${w.interrupted}\n${o.text}`
}
