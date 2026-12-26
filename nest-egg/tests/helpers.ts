// 各测试共用：拼记录文件里的行，代替引擎的文件系统、全局存储和面板，画横栏，跑命令
import { mock } from 'claude-code/testing'
import type { On, TurnStepInput } from 'claude-code'
import type { Mounted, TestBody } from 'claude-code/testing'

export type Engine = Parameters<TestBody>[0]

// ---- 记录文件里的行 ----

export const usage = (input: number, output: number, read: number, write: number) => ({
  input_tokens: input,
  output_tokens: output,
  cache_read_input_tokens: read,
  cache_creation_input_tokens: write,
})

/** 换新文件接着聊时，从上一个会话抄过来的：外面四项清了零，原来的数在 iterations 里 */
export const zeroed = (input: number, output: number, read: number, write: number) => ({
  ...usage(0, 0, 0, 0),
  iterations: [{ type: 'message', ...usage(input, output, read, write) }],
})

// 记录文件里的时间：2026-01-01 零点起第几秒
export const at = (sec: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, sec)).toISOString()

export const prompt = (uuid: string, text: string, sec?: number, extra: object = {}) =>
  JSON.stringify({
    type: 'user',
    uuid,
    ...(sec === undefined ? {} : { timestamp: at(sec) }),
    ...extra,
    message: { role: 'user', content: text },
  })

export const toolResult = (uuid: string, sec?: number) =>
  JSON.stringify({
    type: 'user',
    uuid,
    timestamp: sec === undefined ? undefined : at(sec),
    toolUseResult: {},
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x', content: 'ok' }] },
  })

type ReplyOptions = { sec?: number; model?: string; isSidechain?: boolean }

export const reply = (
  uuid: string,
  requestId: string,
  block: object,
  u: ReturnType<typeof usage>,
  { sec, model = 'claude-opus-5-5', isSidechain }: ReplyOptions = {},
) =>
  JSON.stringify({
    type: 'assistant',
    uuid,
    requestId,
    ...(sec === undefined ? {} : { timestamp: at(sec) }),
    ...(isSidechain === undefined ? {} : { isSidechain }),
    message: { id: `m-${requestId}`, model, content: [block], usage: u },
  })

/** 压缩过对话：先记一行压缩，几行以后是摘要；摘要那行的时间是写它的时候，可能早得多 */
export const compaction = (sec: number, trigger: 'auto' | 'manual' = 'auto', wroteAt = sec) => [
  JSON.stringify({
    type: 'system',
    subtype: 'compact_boundary',
    uuid: `cb${sec}`,
    timestamp: at(sec),
    isSidechain: false,
    compactMetadata: { trigger, preTokens: 368_000, postTokens: 20_000 },
  }),
  prompt(`cs${sec}`, 'summary', wroteAt, { isCompactSummary: true, isVisibleInTranscriptOnly: true }),
]

export const text = (t: string) => ({ type: 'text', text: t })
export const tool = { type: 'tool_use', id: 'x', name: 'Read', input: {} }
export const thinking = { type: 'thinking', thinking: '' }

export const lines = (...rows: string[]) => rows.map(r => `${r}\n`).join('')

/** 几点（毫秒）是记录文件里的第几秒 */
export const secOf = (ms: number) => (ms - Date.UTC(2026, 0, 1)) / 1000

/** 只有输出的一次请求，按钱说：Opus 5.5 输出一百万 token 20 美元，1 美元就是 5 万 */
export const dollars = (n: number) => usage(0, n * 50_000, 0, 0)

/** 一次请求：什么时候（毫秒），花了多少美元 */
export const ask = (id: string, ms: number, cost: number, model?: string) =>
  reply(`${id}-1`, id, text('好'), dollars(cost), { sec: secOf(ms), model })

// 一轮：你发消息 → 一次请求（想 + 调工具，分两行存）→ 工具结果 → 第二次请求（文字回复）
export const TURN_1 = lines(
  prompt('p1', 'hi', 0),
  reply('a1', 'r1', thinking, usage(10, 1, 1000, 0), { sec: 10 }),
  reply('a2', 'r1', tool, usage(10, 50, 1000, 0), { sec: 20 }),
  toolResult('t1'),
  reply('a3', 'r2', text('done'), usage(5, 20, 1100, 100), { sec: 65 }),
)
// 2 次请求，r1 取最后一行的数字：输入 15 输出 70 读 2100 写 100；
// 用时 0 秒到 65 秒；上下文按最后一次请求算 5+1100+100+20，窗口 20 万；第一轮写模型
export const TURN_1_LINE =
  '2 次请求 · 用时 1 分 5 秒 · 输入 15 · 输出 70 · 缓存读取 2.1k · 缓存写入 100 · ' +
  '命中 95% · 上下文 1% · Opus 5.5'

// 一个子代理：第 30 秒开始（属于第一轮），2 次请求
export const AGENT_1 = lines(
  prompt('s0', 'look', 30, { isSidechain: true, agentId: 'a1' }),
  reply('s1', 'ra1', tool, usage(100, 10, 0, 0), { sec: 31, isSidechain: true }),
  reply('s2', 'ra2', text('found'), usage(100, 10, 0, 0), { sec: 40, isSidechain: true }),
)

type CallOptions = { sec?: number; model?: string; plugin?: string }

/** 一次幕后请求：发出去一行、内容一行、收到一行，靠 parentUuid 连着；收到的那行不写模型 */
export const call = (
  id: string,
  source: string,
  u: ReturnType<typeof usage>,
  { sec = 0, model, plugin }: CallOptions = {},
) => {
  const about = { type: 'model_call', source, plugin }
  return lines(
    JSON.stringify({ type: 'attachment', uuid: `${id}-1`, timestamp: at(sec), attachment: { ...about, sent: { model } } }),
    JSON.stringify({ type: 'user', uuid: `${id}-2`, parentUuid: `${id}-1`, message: { role: 'user', content: '…' } }),
    JSON.stringify({
      type: 'attachment',
      uuid: `${id}-3`,
      parentUuid: `${id}-2`,
      timestamp: at(sec),
      attachment: { ...about, came: { requestId: id, usage: u } },
    }),
  )
}

// ---- 代替引擎 ----

export const MAIN = '/s.jsonl'
export const AGENTS = '/s/subagents'
export const CALLS = `${AGENTS}/model-calls/calls.jsonl.record`

/** 引擎有 toBase64，类型库里还没有 */
type Bytes = Uint8Array & { toBase64: () => string }

const enc = new TextEncoder()
const dec = new TextDecoder()

/** 这台电脑是什么系统、环境变量 LANG 写的什么语言。不说就只有 LANG，写着中文：界面是中文 */
export type Machine = { platform?: 'macos' | 'windows' | 'linux'; LANG?: string }

const CHINESE_LANG = 'zh_CN.UTF-8'

/** 环境变量 LANG 写着什么语言。不用 start、ready、files 的测试要自己说，不然界面是英文 */
export const speaks = (on: On, LANG: string | undefined = CHINESE_LANG) => {
  on('env.get', (_, e) => ({ value: e.name === 'LANG' ? LANG : undefined }))
}

// Windows 的路径用反斜杠隔开，写成斜杠也认。在 Mac 上跑测试时，引擎把 C:\ 当成相对路径，前面接了当前文件夹：去掉
const slashed = (path: string) => path.replaceAll('\\', '/').replace(/^.*\/(?=C:\/)/, '')

/** 代替引擎的文件系统：路径 → 内容。按 UTF-8 字节读，和真的一样；main 是这个会话的记录文件 */
export const files = (
  on: On,
  initial: Record<string, string> = {},
  main = MAIN,
  { platform, LANG }: Machine = { LANG: CHINESE_LANG },
) => {
  const map = new Map(Object.entries(initial).map(([path, t]) => [slashed(path), t]))
  const times = new Map<string, number>()
  const reads: string[] = []
  const broken = new Set<string>()
  let gate: Promise<void> | null = null
  const check = (path: string) => {
    if (broken.has(path)) {
      throw new Error(`EACCES: ${path}`)
    }
  }
  const bytes = (path: string) => {
    const t = map.get(slashed(path))
    if (t === undefined) {
      throw new Error(`ENOENT: ${path}`)
    }
    return enc.encode(t)
  }
  on('session.info', () => ({ value: { transcriptPath: main, platform } as never }))
  on('env.get', (_, e) => ({ value: e.name === 'LANG' ? LANG : undefined }))
  on('fs.stat', (_, e) => ({
    value: { kind: 'file', size: bytes(e.path).length, mtimeMs: 0, isLink: false } as never,
  }))
  on('fs.read', async (_, e) => {
    if (gate !== null) {
      await gate
    }
    check(e.path)
    const b = bytes(e.path)
    const offset = e.offset ?? 0
    reads.push(`${e.path} ${offset}`)
    const part = b.slice(offset, offset + (e.length ?? b.length))
    return { value: e.as === 'bytes' ? { base64: (part as Bytes).toBase64() } : dec.decode(part) }
  })
  on('fs.list', (_, e) => {
    check(e.path)
    const prefix = `${slashed(e.path)}/`
    // 只列这一层：再往下的文件归在它的文件夹里
    const inside = [...map.keys()].filter(k => k.startsWith(prefix)).map(k => k.slice(prefix.length).split('/')[0]!)
    if (inside.length === 0) {
      throw new Error(`ENOENT: ${e.path}`)
    }
    return {
      value: [...new Set(inside)].map(name => {
        const isFile = map.has(prefix + name)
        const size = isFile ? bytes(prefix + name).length : 0
        const mtimeMs = times.get(prefix + name) ?? 0
        return { name, kind: isFile ? 'file' : 'dir', size, mtimeMs, isLink: false }
      }) as never,
    }
  })
  return {
    set: (path: string, t: string) => map.set(path, t),
    append: (path: string, t: string) => map.set(path, (map.get(path) ?? '') + t),
    remove: (path: string) => map.delete(path),
    /** 说这个文件是几点改动的；没说过的是很久以前 */
    touch: (path: string, ms: number) => times.set(slashed(path), ms),
    /** 读过哪些文件，各从第几个字节起 */
    reads,
    /** 读不了的文件和文件夹 */
    broken,
    /** 从现在起读文件都要等着，调用返回的函数才放行：看读到一半时的样子 */
    hold: () => {
      let release = () => {}
      gate = new Promise(resolve => {
        release = () => {
          gate = null
          resolve()
        }
      })
      return () => release()
    },
  }
}

const stores = new WeakMap<On, Map<string, unknown>>()

/** 代替引擎的全局存储（所有会话共用的那份） */
export const store = (on: On, initial: Record<string, unknown> = {}) => {
  const map = new Map(Object.entries(initial))
  stores.set(on, map)
  // 与引擎一样，get 的版本在返回值外层，条件写的 isSet 在 value 里。
  const versions = new Map<string, number>()
  const version = (key: string) => versions.get(key) ?? (map.has(key) ? 1 : 0)
  on('store.get', (_, e) => ({ value: map.get(e.key), ...(e.isVersioned ? { version: version(e.key) } : {}) }))
  on('store.set', (_, e) => {
    const before = version(e.key)
    if (e.ifVersion !== undefined && e.ifVersion !== before) {
      return { value: { isSet: false, version: before } }
    }
    map.set(e.key, e.value)
    versions.set(e.key, before + 1)
    return { value: e.ifVersion === undefined ? undefined : { isSet: true, version: before + 1 } }
  })
  return map
}

type Placed = { isPlaced: true } | { isPlaced: false; reason: string }

/**
 * 代替引擎管面板，记下每次开和关；opened 是一开始就开着的。
 * 和真引擎一样：已经开着的再开一次只换标题，app 那边看不到动静
 */
export const panes = (on: On, answer: Placed = { isPlaced: true }, opened: readonly string[] = []) => {
  const log: string[] = []
  const open = new Map(opened.map(id => [id, '']))
  on('ui.panes', () => ({
    value: [...open].map(([id, title]) => ({ id, title, isShown: true, isFocused: false, isPlaced: true })),
  }))
  on('ui.open', (_, e) => {
    log.push(`${open.has(e.id) ? '只换标题' : '出现'} ${e.id} ${e.title}`)
    if (answer.isPlaced) {
      open.set(e.id, e.title ?? '')
    }
    return { value: answer }
  })
  on('ui.close', (_, e) => {
    log.push(`关 ${e.id}`)
    open.delete(e.id)
    return { value: undefined }
  })
  return {
    log,
    /** 你点标签上的叉：这种关法引擎知道 */
    cross: () => open.clear(),
  }
}

/** 记下弹出来的提示 */
export const toastsOf = (on: On) => {
  const toasts: string[] = []
  on('ui.toast', (_, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  return toasts
}

/** 开着的面板要先关再开，中间停一下：一边等一边让钟走 */
export const settle = async <T>(clock: ReturnType<typeof mock.clock>, work: Promise<T>): Promise<T> => {
  let isDone = false
  const end = () => {
    isDone = true
  }
  work.then(end, end)
  while (!isDone) {
    await clock.advance(10)
  }
  return work
}

/** 引擎答的上下文：模型的窗口 20 万，没说自动压缩的大小 */
const WINDOW = { window: 200_000, breakdown: { apiUsage: null } }

/**
 * 代替引擎答会话开始要用的几样；context 可以换成别的，中途改了，下一次问就是新的。
 * rateLimits 平时没有：新开的会话要等第一次回复。重新加载插件时才有，是上一次回复的
 * 返回命令菜单里的说明，每登记一次加一条
 */
export const stubStart = (on: On, context: object = WINDOW, rateLimits: readonly object[] = []) => {
  const descriptions: string[] = []
  on('command.register', (_, e) => {
    descriptions.push(e.description ?? '')
    return { value: { command: e.name } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.usage', () => ({ value: { startedAt: 0, context, rateLimits } as never }))
  return descriptions
}

export const begin = async ($: Engine) => {
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
}

/** 开一个没有记录文件的桌面端会话。代替引擎的钩子都要在第一次调用 $ 之前注册 */
export const start = async ($: Engine, on: On, context?: object) => {
  speaks(on)
  const descriptions = stubStart(on, context)
  await begin($)
  return descriptions
}

/** 测试里的钟从这里开始走：记录文件里的时间之后一小时 */
export const NOW = Date.UTC(2026, 0, 1, 1)

/** NOW 之后这么久是几点（10:00）、星期几（0 是星期日），按这台电脑的时区 */
export const hourAt = (ms: number) => {
  const d = new Date(NOW + ms)
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`
}
export const dayAt = (ms: number) => new Date(NOW + ms).getDay()

/** 打开一个已有记录文件的会话，读完记录文件 */
export const ready = async (
  $: Engine,
  on: On,
  initial: Record<string, string>,
  before?: () => void,
  context?: object,
  machine?: Machine,
) => {
  const clock = mock.clock(on, { now: NOW })
  // 引擎推读数时，下面要有人接
  on('session.measure', (_, e) => ({ changed: e.changed }))
  const fs = files(on, initial, MAIN, machine)
  before?.()
  // ready 显式模拟已经授权本会话文件的用户。新安装路径另用 begin 测试。
  const saved = stores.get(on) ?? store(on)
  saved.set('settings', { historyScope: 'session', ...(saved.get('settings') as object) })
  const descriptions = stubStart(on, context)
  await begin($)
  await clock.advance(0)
  return { clock, fs, descriptions }
}

/** 代替引擎接 app：谁在看这个会话。一开始没人看，attach 以后有 */
export const viewers = (on: On) => {
  const list: string[] = []
  on('session.surfaces', () => ({ value: [...list] as never }))
  on('session.attach', (_, e) => {
    list.push(e.surface)
    return { clientId: e.clientId }
  })
}

/** app 切回这个会话 */
export const comeBack = ($: Engine) => $.session.attach({ surface: 'desktop', clientId: 'app' })

const bandProps = (bodyColumns: number, isWorking: boolean) => ({
  hasSurvey: false,
  isCollapsed: false,
  isWorking,
  maxRows: 10,
  bodyColumns,
  scroll: { offset: 0, bodyRows: 9 },
  view: {},
})

/** 输入框上方的横栏，不说在哪种界面 */
export const bandAt = (bodyColumns = 160, isWorking = false) =>
  ({ plugin: 'nest-egg', component: 'AbovePrompt', props: bandProps(bodyColumns, isWorking) }) as const

/** 画出桌面端的横栏 */
export const mountBand = ($: Engine, bodyColumns?: number, isWorking?: boolean) =>
  $.ui.mount({ ...bandAt(bodyColumns, isWorking), surface: 'desktop' })

/** 横栏那一行现在写的字；进度条两边各有一个空格，算一个 */
export const bandLine = async ($: Engine): Promise<string> => {
  const band = await mountBand($)
  const texts = (await band.findAll({ type: 'Text' })).map(x => x.text)
  await band.unmount()
  return texts.join('').replaceAll('  ', ' ')
}

/** 画出来的东西：字，或者一块（没有属性的不带 props）；hover 是鼠标指着时换成的样子 */
export type Drawn =
  | string
  | { type: string; props?: Record<string, unknown>; hover?: Record<string, unknown>; children?: readonly Drawn[] }

/** 画出来的进度条，从前往后：多长、什么颜色；一点没用的写"空" */
export const barsIn = (n: Drawn): string[] => {
  if (typeof n === 'string') {
    return []
  }
  if (n.props?.backgroundColor !== 'promptBorder') {
    return (n.children ?? []).flatMap(barsIn)
  }
  const used = n.children?.[0]
  return [used === undefined || typeof used === 'string' ? '空' : `${used.props?.width} ${used.props?.backgroundColor}`]
}

export type Panel = Mounted<'desktop', 'Pane'>

/** 详情面板，不说在哪种界面 */
export const paneOf = (placement: 'dock' | 'widget') =>
  ({
    plugin: 'nest-egg',
    component: 'Pane',
    requestId: 'nest-egg-detail',
    props: {
      title: '家底详情',
      isFocused: false,
      bodyColumns: 48,
      placement,
      scroll: { offset: 0, bodyRows: 30 },
      view: {},
    },
  }) as const

/** 画出桌面端的详情面板 */
export const mountDetail = ($: Engine, placement: 'dock' | 'widget' = 'dock') =>
  $.ui.mount({ ...paneOf(placement), surface: 'desktop' })

/** 设置面板，不说在哪种界面 */
export const settingsAt = (placement: 'dock' | 'widget' = 'dock') =>
  ({
    plugin: 'nest-egg',
    component: 'Pane',
    requestId: 'nest-egg-settings',
    props: { ...paneOf(placement).props, title: '家底设置', bodyColumns: 40 },
  }) as const

/** 画出桌面端的设置面板 */
export const mountSettings = ($: Engine, placement?: 'dock' | 'widget') =>
  $.ui.mount({ ...settingsAt(placement), surface: 'desktop' })

/** 画出来的样子，一行一段字：左右排的用 | 隔开，按钮写成 [名字] */
const wordsIn = (n: Drawn): string => (typeof n === 'string' ? n : (n.children ?? []).map(wordsIn).join(''))
export const layout = (n: Drawn): string[] => {
  if (typeof n === 'string' || n.type === 'Text') {
    return [wordsIn(n)]
  }
  const inner = (n.children ?? []).flatMap(layout)
  // 一轮是个卡片按钮，里面画着东西；引擎另外把里面的字连起来当它的名字
  if (n.type === 'Button' && inner.length === 0) {
    return [`[${n.props?.label}]`]
  }
  return n.props?.flexDirection === 'row' ? [inner.join(' | ')] : inner
}
/** 面板上写着的，一行一段 */
export const linesOf = async (ui: { drawn: Panel['drawn'] }) => layout((await ui.drawn()) as Drawn)

/** 依次按几个按钮 */
export const press = async (ui: Panel, ...keys: string[]) => {
  for (const key of keys) {
    await ui.press({ key })
  }
}

export const CHINESE = /[\u3400-\u9fff\u3000-\u303f\uff00-\uffef]/

/** 像在 Code 标签里输入 /nest-egg 加参数回车 */
export const runCommand = ($: Engine, args = '') =>
  $.command.run({
    command: 'nest-egg',
    args,
    origin: { kind: 'composer' },
    presentation: { isFullscreen: false, columns: 120 },
  })

// ---- 每次请求（turn.step）----

/** turn.step 结果里的用量 */
export const stepUsage = (input: number, output: number, read: number, write: number) => ({
  ...usage(input, output, read, write),
  model: 'claude-opus-5-5',
})
export type StepUsage = ReturnType<typeof stepUsage>

/** 代替引擎答 turn.step：每次请求答出 queue 里的下一份用量 */
export const engine = (on: On) => {
  const queue: StepUsage[] = []
  on('turn.step', async function* (_, e) {
    return {
      turnId: e.turnId,
      index: e.index,
      answer: '',
      toolUses: [],
      stopReason: 'end_turn' as const,
      usage: queue.shift() ?? null,
    }
  })
  return queue
}

/** 让一次 API 请求走完整条链 */
export const step = async (
  $: Engine,
  turnId: string,
  index: number,
  agentId?: string,
  effort?: TurnStepInput['effort'],
) => {
  const stream = $.turn.step({
    turnId,
    index,
    model: 'claude-opus-5-5',
    messageCount: 1,
    ...(agentId === undefined ? {} : { agentId }),
    ...(effort === undefined ? {} : { effort }),
  })
  for await (const _ of stream) {
    // 把流读完
  }
}

export const complete = ($: Engine, turnId: string) =>
  $.turn.complete({ turnId, answer: '', durationMs: 10, isAborted: false, reason: 'answer' })

/** 要让钟走一两个小时、每一秒都走到的测试用：电脑忙的时候会超过平时的 5 秒 */
export const SLOW = { timeoutMs: 20_000 }
