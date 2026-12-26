// 中文词条。这张表定下有哪些词条；别的语言（en.ts）照它的样子写，少一条类型检查就报错

const kinds = { context: '上下文', limit: '限额', cache: '缓存', rewrite: '重写', takeBack: '撤回' }

export const zh = {
  /** 命令菜单里的说明 */
  description: '打开详情面板，看花了多少、每一轮和每次请求；加"设置"调各项功能，加"帮助"看全部命令',

  usage: [
    '/nest-egg：打开详情面板，看花了多少、每一轮和每次请求（和点横栏右边的"详情"一样）；横栏隐藏着的时候，先让横栏重新显示',
    '/nest-egg 详情：打开详情面板，横栏隐藏着也直接打开',
    '/nest-egg 设置：打开设置面板，每个地方显示哪几项、提醒、自动保温、语言都在里面调（和点横栏右边的"设置"一样）；下面是用命令调',
    '/nest-egg 横栏：显示或隐藏输入框上方的横栏',
    '/nest-egg 详细：横栏下面加上本次请求、本轮、会话三行 token，再敲一次去掉',
    '/nest-egg 落款：每条消息下面的统计，完整 → 精简 → 关 轮换',
    '/nest-egg 转圈：开关转圈那一行的统计',
    '/nest-egg 标记：开关消息框旁边的小标记（默认不显示）；写哪个数在设置面板里选',
    '/nest-egg 提醒：看五种提醒（上下文、限额、缓存、重写、撤回）现在是怎么设的',
    '/nest-egg 提醒 上下文 80：改一种的提醒线；提醒 缓存 关 / 开：关掉、打开一种；提醒 关 / 开：全部',
    '/nest-egg 语言 中文 / English / 自动：换界面语言；自动是跟着 Claude Code 的语言设置和系统语言',
    '/nest-egg 清理统计 显示移除本机历史图和占比缓存的说明',
    '/nest-egg 保温 自动：查看状态（默认开，每段空闲最多续 5 次，消耗额度）；自动 3：最多连着续 3 次；自动 关 / 开',
    '/nest-egg 保温：（试验）手动续一次提示缓存，回报读到多少、花了多少、过期时间变没变',
    '/nest-egg 保温 自动测：（试验）插件自己在过期前保温、过期后探测，看保温到底续没续上；保温 结果 看结果，保温 取消 中止',
    '除了手动保温和自动测，都对所有会话生效。',
  ],

  // ---- 数字和单位 ----

  limits: { five_hour: '5 小时', seven_day: '本周', spend_limit: '额度' } as Readonly<Record<string, string>>,
  /** 四项 token 和命中率，一项一段 */
  longTokens: {
    input: (x: string) => `输入 ${x}`,
    output: (x: string) => `输出 ${x}`,
    read: (x: string) => `缓存读取 ${x}`,
    write: (x: string) => `缓存写入 ${x}`,
    hit: (x: string) => `命中 ${x}`,
  },
  shortTokens: (x: { input: string; output: string; read: string; write: string; hit: string }) =>
    `入 ${x.input} 出 ${x.output} 读 ${x.read} 写 ${x.write} 命中 ${x.hit}`,
  seconds: (s: number) => `${s} 秒`,
  minutes: (m: number, s: number) => (s === 0 ? `${m} 分` : `${m} 分 ${s} 秒`),
  hours: (h: number, m: number) => (m === 0 ? `${h} 小时` : `${h} 小时 ${m} 分`),
  context: (x: string) => `上下文 ${x}`,
  /** 上个月日、时刻，限额重置时间用 */
  date: (month: number, day: number) => `${month}月${day}日`,
  dateTime: (month: number, day: number, time: string) => `${month}月${day}日 ${time}`,
  listSep: '、',

  // ---- 横栏 ----

  band: {
    ago: (n: number, unit: 'minute' | 'hour' | 'day') =>
      `（${n} ${unit === 'minute' ? '分钟' : unit === 'hour' ? '小时' : '天'}前）`,
    /** 跟在限额的百分比后面：什么时候重置，离得越近写得越细 */
    resets: {
      time: (time: string) => ` ${time} 重置`,
      tomorrow: ' 明天重置',
      weekday: (day: number) => ` 周${'日一二三四五六'[day]}重置`,
      date: (date: string) => ` ${date}重置`,
    },
    /** 快要自动压缩了 */
    compactIn: (tokens: string) => `离自动压缩 ${tokens}`,
    compactNow: '马上自动压缩',
    compactNext: '发消息会先压缩',
    compactIdle: '闲满 1 小时会压缩',
    /** 上次压缩：今天的写几点，别的日子写哪天 */
    compacted: (when: string, isAuto: boolean) => `${when} ${isAuto ? '自动' : ''}压缩过`,
    cache: '缓存 —',
    cacheCold: '缓存 冷',
    cacheWarm: (left: string) => (left === '' ? '缓存 热' : `缓存 热 ${left}`),
    /** 跟在缓存倒计时后面：自动保温续了几次 */
    renewed: (times: number, max: number) => `（续 ${times}/${max}）`,
    noTurn: '本轮 —',
    turnRequests: (n: number) => `本轮 ${n} 次`,
    /** 前面没写"本轮几次"时用，说清是这一轮的 */
    turnOutput: (tokens: string) => `本轮输出 ${tokens}`,
    rowRequest: '本次请求',
    rowTurn: (requests: number) => `本轮 ${requests} 次`,
    rowSession: (requests: number, agents: number) => `会话 ${requests} 次${agents > 0 ? ` 含子代理 ${agents}` : ''}`,
    settings: '设置',
    more: '详情',
    hide: '隐藏',
    hidden: '用量横栏已隐藏（所有会话），输入 /nest-egg 重新显示',
  },

  badge: '上下文',

  // ---- 每条消息下面的统计 ----

  foot: {
    live: '进行中',
    requests: (n: number) => `${n} 次请求`,
    total: (tokens: string) => `共 ${tokens} token`,
    time: (d: string) => `用时 ${d}`,
    /** 占限额百分之几，跟在下面三条后面 */
    about: (percent: string) => `约 ${percent}%`,
    tiny: '不到 0.1%',
    share: (five: string) => `占 5 小时限额${five}`,
    weekShare: (week: string) => `占本周限额${week}`,
    shares: (five: string, week: string) => `占 5 小时限额${five}、本周${week}`,
    agents: (n: number) => `子代理 ${n} 个`,
    agentsRequests: (n: number, requests: number) => `子代理 ${n} 个共 ${requests} 次请求`,
    agentsRow: (n: number, requests: number, tokens: string) => `子代理 ${n} 个 · ${requests} 次请求 · ${tokens}`,
    more: '明细',
    less: '收起',
  },

  // ---- 转圈那一行 ----

  spin: {
    waiting: '等模型开始',
    thinking: '在想',
    text: '在写回复',
    tool: (name: string) => `在准备调用 ${name}`,
    chars: (n: string) => `已收 ${n} 字`,
  },

  // ---- 提醒 ----

  alerts: {
    kinds,
    context: (percent: number) => `上下文已用 ${percent}%：可以输入 /compact 压缩，或者开一个新会话`,
    limit: (name: string, percent: number, reset: string) =>
      `${name}限额已用 ${percent}%${reset === '' ? '' : `，${reset} 重置`}`,
    cache: (seconds: number, tokens: string) =>
      `缓存还有 ${seconds} 秒过期；过期后下一条消息${tokens === '' ? '要重新写入缓存' : `要重新写入约 ${tokens} token 缓存`}，比现在发贵`,
    cacheToSummary: (seconds: number) =>
      `缓存还有 ${seconds} 秒过期；过期后再发消息，前面的对话一般会换成 Claude Code 写的摘要。想接着用完整的对话，就现在发`,
    rewrite: (tokens: string, why: string) => `这次请求写入了 ${tokens} token 缓存，比平时贵：${why}`,
    why: {
      grown: '新加进来的内容多，比如读了大文件',
      expired: (idle: string) => `离上一次请求 ${idle}，缓存过期了`,
      model: '换了模型，缓存不能接着用',
      cacheExpired: '引擎报告提示缓存已过期',
      server: '引擎判断可能是服务端缓存未命中',
      changed: '前面的内容变了，比如重载过插件、换了工具或设置',
    },
    takeBack: '横栏不见了？撤回消息时，app 会把它藏起来。先把消息发出去，再按 ⌘R，横栏就回来',
    off: '关',
    on: '开',
    cacheLine: (seconds: number) => `过期前 ${seconds} 秒`,
    rewriteLine: (tokens: string) => `写入超过 ${tokens} token`,
    status: (list: string) =>
      `提醒：${list}。改提醒线：/nest-egg 提醒 上下文 80；关掉一种：/nest-egg 提醒 缓存 关，打开把"关"换成"开"；全部：/nest-egg 提醒 关。所有会话生效`,
    allOff: '五种提醒都关了（所有会话）',
    allOn: '五种提醒都打开了，提醒线回到默认（所有会话）',
    unknown: '没看懂。',
    range: (name: string, min: number, max: number) => `${name}的提醒线要在 ${min} 到 ${max} 之间`,
    set: (name: string, line: string) => `${name}提醒：${line}（所有会话）`,
  },

  // ---- 设置面板 ----

  panel: {
    title: '家底设置',
    opened: '设置面板已打开，改了马上生效',
    notPlaced: (reason: string) => `这里打不开设置面板（${reason}），用命令改：`,
    noRoom: '现在打不开设置面板；也可以用命令改，输入 /nest-egg 帮助 看怎么写',
    off: '关',
    on: '开',
    /** 默认的那一档 */
    usual: (text: string) => `${text}（默认）`,
    display: '显示',
    band: {
      name: '横栏',
      note: '输入框上方那一行；快要自动压缩了才提示；选"详细"再加三行 token',
      hiddenNote: '横栏上的"设置"也跟着隐藏了：要再打开这个面板，输入 /nest-egg 设置',
      hidden: '隐藏',
      line: '一行',
      detail: '详细',
    },
    foot: {
      name: '回复统计',
      note: '每条回复下面的一行灰字；占限额是估算，要用一阵才算得出来；模型换了才写，子代理用了才写',
      shortNote: '每条回复下面的一行灰字；占限额是估算，要用一阵才算得出来；子代理用了才写',
      short: '精简',
      full: '完整',
    },
    spin: { name: '转圈统计', note: '回复的时候，转圈的那一行' },
    badge: { name: '小标记', note: '消息框旁边的一个百分比' },
    /** 横栏各项的先后 */
    order: {
      open: '调整顺序',
      close: '收起',
      drag: '按住一行上下拖，松手就生效',
      press: '按 ↑ ↓ 挪动一行，马上生效',
      usual: '恢复默认顺序',
    },
    /** 每个地方能单独开关的几项 */
    parts: {
      band: {
        context: '上下文',
        five_hour: '5 小时限额',
        five_hour_reset: '5 小时重置时间',
        seven_day: '本周限额',
        seven_day_reset: '本周重置时间',
        cache: '缓存倒计时',
        requests: '本轮次数',
        output: '本轮输出',
        compact: '自动压缩提示',
        compacted: '上次压缩时间',
      },
      rows: { request: '本次 token', turn: '本轮 token', session: '会话 token' },
      foot: {
        requests: '请求次数',
        time: '用时',
        share: '占 5 小时限额',
        week_share: '占本周限额',
        total: 'token 总数',
        input: '输入',
        output: '输出',
        read: '缓存读取',
        write: '缓存写入',
        hit: '命中率',
        context: '上下文',
        model: '模型',
        agents: '子代理',
      },
      spin: { requests: '请求次数', output: '输出', context: '上下文', phase: '在做什么', chars: '已收字数' },
    },
    lang: { name: '界面语言', note: '选"自动"就跟着 Claude Code 的语言设置和系统语言', auto: '自动' },
    alertsTitle: '提醒',
    alerts: {
      context: '上下文用到这么多时，建议压缩或开新会话',
      limit: '5 小时或本周的限额用到这么多时',
      cache: '没在回复、离缓存过期还剩这么久时',
      rewrite: '一次请求写入的缓存超过这么多时，写明原因',
      takeBack: '撤回刚发的消息以后，app 会把横栏藏起来；告诉你怎么让它回来',
    },
    stopAll: '停止所有会话的自动保温和自动测',
    saveFailed: '无法保存设置。本会话已暂停自动保温，其他会话可能仍按原设置运行。请重试。',
    scopeName: '本机记录',
    scopes: { live: '仅实时', session: '当前会话', all: '全部项目' },
    scopeNote: '默认不读记录文件。当前会话启用回复统计和首行标题。全部项目还会读取其他项目，估算占比和近 30 天用量。',
    keepTitle: '自动保温',
    keep: {
      all: { name: '所有会话', note: '默认开启，每段空闲最多续 5 次。续期会重发会话上下文并消耗额度。选关会清除各会话单独开启的次数并停止自动测。' },
      here: { name: '这个会话', note: '只改这一个会话，别的不变' },
      same: '跟所有会话一样',
      times: (n: number, span: string) => `${n} 次，能撑 ${span}`,
    },
    scope: '除了"这个会话"那一项，都对所有会话生效；别的开着的会话，切回去就跟上，并排开着的最多等半分钟',
  },

  // ---- 详情面板 ----

  detail: {
    title: '家底详情',
    opened: '详情面板已打开',
    notPlaced: (reason: string) => `这里打不开详情面板（${reason}）`,
    noRoom: '现在打不开详情面板',
    empty: '这个会话还没有请求。发一条消息，Claude 回复以后再看这里',
    lastMiss: (why: string) => `最近一次缓存未命中的可能原因是${why}`,
    liveTurn: '本轮用量',
    engineCost: (cost: string) => `引擎估算本会话约 ${cost}，含部分后台请求`,
    liveOnly: '仅显示实时用量。在设置中选择“当前会话”可查看逐轮明细，选择“全部项目”还可查看用量图。',
    unread: '这个会话的记录文件读不到，或者格式变了读不懂，看不了详情',
    /** 账号共用的限额；几点重置、几点的读数都写时刻，面板不用一直重画 */
    quota: {
      title: '额度',
      note: (at: string) => `所有会话共用；这是 ${at} 的读数`,
      resets: (at: string) => `${at} 重置`,
      wasReset: (at: string) => `${at} 已重置`,
    },
    /** 这台电脑上所有会话加起来，每天一根柱子 */
    history: {
      title: '所有会话',
      note: '这台电脑上的会话都算。费用是估算，用订阅的话不另外收钱',
      range: (days: number) => `${days} 天`,
      reading: '正在读最近 30 天的会话记录，要几秒',
      today: '今天',
      none: (days: number) => `最近 ${days} 天没有请求`,
      list: '每天多少',
    },
    session: '这个会话',
    about: (cost: string) => `约 ${cost}`,
    estimate: '费用是估算，按官方 API 价格算；用订阅的话，套餐里的用量不另外收钱',
    unpriced: (n: number) => `有 ${n} 次请求用的模型没有价格，没算进去`,
    noPrice: '没有价格',
    times: (n: number) => `${n} 次`,
    searches: (n: number) => `${n} 次`,
    main: '主对话',
    /** 四项 token、命中率，每个数字配一句说明 */
    kinds: {
      title: '花在哪',
      input: { name: '输入', note: '发过去的内容里，没走缓存的部分' },
      output: { name: '输出', note: 'Claude 写出来的，想的过程也算；单价最高' },
      cacheRead: { name: '缓存读取', note: '从缓存读到的旧内容，单价最低；每次请求都要把前面的对话读一遍，所以数字大' },
      cacheWrite: { name: '缓存写入', note: '新存进缓存的内容，下次就能便宜地读；单价比输入高' },
      search: { name: '搜索费', note: '网页搜索按次收，和 token 分开算' },
      hit: { name: '命中率', note: '发过去的内容里，从缓存读到的占多少；越高越省' },
    },
    /** 一轮的名字：不是你发的字时怎么写 */
    titles: {
      task: (text: string) => (text === '' ? '后台任务做完了' : `后台任务：${text}`),
      schedule: (text: string) => `定时任务：${text}`,
      image: '（图片）',
      none: '（开头不在记录里）',
    },
    turns: {
      title: '最近几轮',
      note: '从你发一条消息到 Claude 回完是一轮；点一下看每次请求',
      /** 这一轮里有几次请求命中率低 */
      lows: (n: number) => `${n} 次命中低`,
      agents: (n: number, requests: number, cost: string) => `另有子代理 ${n} 个，${requests} 次请求，${cost}`,
      skipped: (n: number) => `前面还有 ${n} 次请求，没列`,
      low: (why: string) => `命中低：${why}`,
      why: { first: '会话的第一次请求，总要从头写一遍缓存', compacted: '刚压缩过对话，总要从头写一遍缓存' },
      more: (n: number) => `更早的 ${n} 轮`,
    },
    agents: {
      title: '子代理',
      note: 'Claude 派出去单独干活的；费用也算在开它的那一轮里',
      unnamed: '（没有名字）',
      more: (n: number) => `更早的 ${n} 个`,
    },
    calls: {
      title: '幕后请求',
      note: '对话里看不到、一样算用量的请求',
      kinds: {
        compact: '写压缩摘要',
        search: '网页搜索',
        fetch: '读网页',
        keep: '保温',
        plugin: (name: string) => `插件 ${name}`,
      },
    },
    prices: (date: string) => `价格是 ${date} 的官方 API 价目`,
    continued: '这个会话是接着上一个聊的，上一个会话花的没算在这里',
    missing: '有少量幕后请求 Claude Code 不留记录，这里数不到，实际会稍多一点',
  },

  // ---- 命令的回答 ----

  command: {
    bandHidden: '用量横栏已隐藏（所有会话）',
    bandShown: '用量横栏已显示（所有会话）',
    detailOn: '横栏详细模式：开，下面加上三行 token（所有会话）',
    detailOff: '横栏详细模式：关（所有会话）',
    foot: (mode: 'off' | 'short' | 'full') =>
      `每条消息的统计：${mode === 'off' ? '关' : mode === 'short' ? '精简' : '完整'}（所有会话）`,
    badge: (isOn: boolean) => `小标记：${isOn ? '开' : '关'}（所有会话）`,
    spin: (isOn: boolean) => `转圈那一行的统计：${isOn ? '开' : '关'}（所有会话）`,
    lang: (isAuto: boolean) => `界面语言：中文${isAuto ? '，自动选的' : ''}（所有会话）`,
    langHelp: '换语言：/nest-egg 语言 中文 / English / 自动',
    confirmClear: '将范围改为仅实时，并清除本机历史图与占比估算缓存。执行 /nest-egg 清理统计 确认 继续。',
    clearFailed: '已切换到仅实时，部分统计缓存未能清除，请重试。',
    cleared: '已切换到仅实时，并清除历史图和占比缓存。原始会话记录仍保留。',
    warmBusy: '保温自动测正在进行，手动保温会打乱它；要手动保温，先敲 /nest-egg 保温 取消',
    error: (message: string) => `出错了（${message}），设置没改成；再试一次`,
  },

  // ---- 保温 ----

  warm: {
    /** 发给模型的那句话 */
    prompt: '（这是一次保温请求，只为续上提示缓存，不用做任何事，只回一个字：好）',
    noReading: '引擎还没有这个会话的缓存读数',
    reading: (isWarm: boolean, expires: string, now: string) =>
      `引擎显示：${isWarm ? '热' : '不热'}，过期时间 ${expires === '' ? '无' : expires}，现在 ${now}`,
    limitUsed: (name: string) => `· 限额（${name}）已用完，恢复后再试`,
    apiError: (status: string, error: string) => `接口报错 ${status === '' ? '无响应' : status}（${error}）`,
    busy: '已有请求正在进行，请稍后重试',
    stopped: '已停止保温，或会话、设置、缓存已变化',
    unpriced: '· 未知模型价格，仅报告 token 用量',
    turnRunning: '回复进行中不用保温：每次请求都会续上缓存',
    cold: '缓存已经冷了（或者这个会话还没有请求）：现在保温等于把对话重写一遍，没有发',
    newModel: '换过模型了：缓存是旧模型的，现在保温等于在新模型上把对话重写一遍，没有发。发一条消息以后再试',
    title: '保温试验：',
    notWarm: (expires: string) => `· 引擎标着缓存"不热"，但过期时间 ${expires} 还没到，照发了`,
    refused: (error: string) => `· 没发出去：引擎拒绝发送（${error}）`,
    failed: (why: string) => `· 没发成：${why}`,
    tokens: (x: { read: string; write: string; input: string; output: string }) =>
      `· 读到缓存 ${x.read} token，新写入 ${x.write}，没走缓存的输入 ${x.input}，输出 ${x.output}`,
    reply: (text: string) => `（回复"${text}"）`,
    reason: (text: string) => `（${text}）`,
    log: (read: string, write: string, cost: string) =>
      `nest-egg：手动保温了一次（读到缓存 ${read}，新写入 ${write}，约 ${cost}）`,
    hit: (cost: string, redo: string, ttl: string) =>
      `· 按模型标准 API 价格约 ${cost}；同样内容过期后重写约 ${redo}（${ttl} 缓存）`,
    miss: (cost: string) =>
      `· 大部分没读到缓存：这次等于重写了一遍，按模型标准 API 价格约 ${cost}。缓存可能已经过期，或者前缀对不上`,
    moved: (was: string, to: string) => `· 引擎显示的过期时间：${was} → ${to}（跟着续上了）`,
    kept: (was: string, mine: string) => `· 引擎显示的过期时间没变（${was}）；横栏改按这次保温算，到 ${mine}`,
    still: (was: string) => `· 引擎显示的过期时间：${was}`,
    confirm: (was: string) =>
      `· 要确认真续上了：等过了 ${was} 再发一条消息，看那一轮的命中率（接近 100% 就是续上了）`,
  },

  // ---- 自动保温 ----

  auto: {
    log: (text: string) => `nest-egg：${text}`,
    back: (idle: string, times: number, cost: string, tokens: string, saved: string) =>
      `空闲了 ${idle}，自动保温续了 ${times} 次（约 ${cost}）；缓存还热着，这次最多少重写 ${tokens} token（约 ${saved}）`,
    lost: (idle: string, times: number, cost: string) =>
      `空闲了 ${idle}，自动保温续了 ${times} 次（约 ${cost}），但这次还是没读到缓存，没省下来`,
    missed: (cost: string) =>
      `自动保温没读到缓存，等于把对话重写了一遍（约 ${cost}）；这个会话先不再自动续，要再试敲 /nest-egg 保温 自动 开`,
    on: (times: number, span: string) =>
      `自动保温：开。你不在时，缓存快过期就自己续，最多连着续 ${times} 次（能撑 ${span}）；你一发消息就从头数`,
    off: '自动保温：关（所有会话）。打开：/nest-egg 保温 自动 开',
    exceptions: (n: number) => `全局自动保温已关闭，仍有 ${n} 个会话单独开启。全部关闭可输入 /nest-egg 保温 自动 关`,
    own: (times: number, span: string) => `这个会话单独设了：最多连着续 ${times} 次（能撑 ${span}）`,
    kept: (times: number, max: number, cost: string) => `这段空闲已经续了 ${times}/${max} 次，约 ${cost}`,
    next: (at: string) => `这个会话下一次：${at} 左右`,
    estimate: (tokens: string, read: string, write: string) =>
      `预计复用 ${tokens} token。按标准价，读缓存约 ${read}，全部重写约 ${write}`,
    nextUnlessSummary: (at: string) => `这个会话下一次：${at} 左右；Claude Code 在那之前写了摘要就不续`,
    notNow: (why: string) => `这个会话现在不续：${why}`,
    why: {
      off: '单独关掉了',
      broken: '上次续的时候没读到缓存，先停了；敲 /nest-egg 保温 自动 开 再试',
      testing: '保温自动测正在进行',
      busy: '正在回复，这一轮结束后开始算',
      cold: '缓存已经冷了、刚压缩过对话，或者会话刚打开；你发下一条消息后开始算',
      model: '换过模型，缓存是旧模型的；你发下一条消息后开始算',
      refused: '引擎不让发；你发下一条消息后再试',
      short: '现在的缓存只有 5 分钟有效期，续起来不划算',
      summary: 'Claude Code 已经写了摘要，你离开久了回来会直接换上，续了也用不上',
      full: '这段空闲已经续满了，你发消息后从头数',
      limit: '有限额用完了',
    },
    lastError: (error: string) => `上一次没发成：${error}`,
    timedOut: (sec: number) => `${sec} 秒没有回应`,
    total: (month: number, day: number, times: number, spent: string, saves: number, saved: string) =>
      `所有会话从 ${month}月${day}日 起：续了 ${times} 次，约 ${spent}；${saves === 0 ? '还没有省下来的' : `${saves} 次回来时缓存还热着，最多省了约 ${saved}`}（按模型标准 API 价格估算）`,
    help: '改次数：/nest-egg 保温 自动 3；关掉：/nest-egg 保温 自动 关。对所有会话生效；只改这一个会话的，在设置面板里选',
    unknown: '没看懂。',
    range: (min: number, max: number) => `次数要在 ${min} 到 ${max} 之间`,
  },

  // ---- 保温自动测 ----

  test: {
    keep: '保温',
    probe: '探测',
    spanMinutes: (n: number) => `${n} 分钟`,
    spanSeconds: (n: number) => `${n} 秒`,
    running: '保温自动测进行中：',
    next: (at: string, step: string) => `· 下一步：${at} ${step}`,
    title: '保温自动测：',
    total: (cost: string) => `· 这次一共约 ${cost}（按模型标准 API 价格估算）`,
    log: (text: string) => `nest-egg：保温自动测${text}`,
    toast: (text: string) => `保温自动测：${text}（/nest-egg 保温 结果 看详情）`,
    error: (message: string) => `· 出错了（${message}），测试中止`,
    refused: (what: string, error: string) => `· ${what}没发出去：引擎拒绝发送（${error}）`,
    failed: (what: string, why: string) => `· ${what}没发成：${why}`,
    shot: (read: string, write: string, cost: string) => `读到缓存 ${read}，新写入 ${write}，约 ${cost}`,
    coldAtKeep: (reading: string) => `· 到保温的时候缓存已经过期了，没发（${reading}）`,
    postponed: (now: string, expires: string) => `· ${now} 引擎显示的过期时间变成 ${expires}（中间有新请求），顺延`,
    keepLine: (now: string, shot: string) => `· ${now} 保温：${shot}`,
    keepLog: (shot: string) => `保温了一次（${shot}）`,
    keepMiss: '· 保温就没读到缓存（缓存可能已经过期，或者前缀对不上），探测没有意义，测试结束',
    engineMoved: (to: string) => `· 引擎显示的过期时间跟着续到了 ${to}`,
    probeBusy: '· 探测时回复正在进行：这一轮已经续上了缓存，分不出是不是保温的功劳，测试作废',
    newRequest: (from: string, to: string) =>
      `· 保温之后有新请求（引擎显示的过期时间 ${from} → ${to}），分不出是谁续上的，测试作废`,
    probeLine: (now: string, expires: string, past: string, shot: string) =>
      `· ${now} 探测（原过期时间 ${expires} 已过 ${past}）：${shot}`,
    probeLog: (shot: string) => `探测了一次（${shot}）`,
    renewed: (tokens: string, cost: string) => [
      '· 结论：续上了。过了原过期时间还读得到缓存，只能是保温续上的',
      `· 不保温的话，这时第一条消息要把约 ${tokens} token 重写一遍（约 ${cost}）`,
    ],
    notRenewed: [
      '· 结论：没续上。保温那次读到了缓存，过了原过期时间探测却要重写：这种保温续不上有效期',
      '· 探测这次已经把对话重新写进缓存，接下来一小时内发消息能读到它',
    ],
    restart: '· 要重新开始，先敲 /nest-egg 保温 取消',
    busy: '回复进行中：等这一轮结束再开始',
    cold: '缓存已经冷了（或者这个会话还没有请求），没法测；先发一条消息，回复结束后再开始',
    tooLate: (left: string) => `离缓存过期只剩 ${left}，来不及安排；先发一条消息，回复结束后再开始`,
    startLine: (now: string, expires: string, ttl: string) => `· ${now} 开始：引擎显示缓存 ${expires} 过期（${ttl} 缓存）`,
    started: (x: { keepAt: string; lead: string; probeAt: string; delay: string }) => [
      '保温自动测已开始，不用你盯：',
      `· ${x.keepAt} 自动保温一次（过期前 ${x.lead}）`,
      `· ${x.probeAt} 再发一次同样的小请求探测（原过期时间过后 ${x.delay}）：读得到缓存就是续上了`,
    ],
    startedCost: (tokens: string, cost: string) =>
      `· 要是没续上，探测会把约 ${tokens} token 重写一遍（约 ${cost}），跟回来发第一条消息花的一样`,
    startedNotes: [
      '· 这期间别在这个会话发消息、敲命令（敲命令后应用可能也会发请求）；保温前有新请求会自动顺延，保温后有就作废',
      '· 别重新加载插件、别关应用、电脑别睡：定时器会没，或者延后',
      '· 发小请求和出结论时，对话里会多一行灰色的 nest-egg 提示（不发给模型）',
      '· 结果到时弹提示，也会存下来：测完敲 /nest-egg 保温 结果 看；要中止敲 /nest-egg 保温 取消',
    ],
    notRunning: '没有进行中的保温自动测',
    cancelled: '保温自动测已取消：',
    none: '还没有保温自动测的结果；敲 /nest-egg 保温 自动测 开始',
    elsewhere:
      '别的会话在做保温自动测（或者做到一半停了），到那个会话里敲 /nest-egg 保温 结果 看；下面是它最近存下的进度：',
    interrupted: '上一次保温自动测没做完就停了（插件重新加载过，或者应用关过），下面是停之前的进度：',
  },
}

export type Words = typeof zh
