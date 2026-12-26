// 一轮叫什么：从开头那条消息里取一行字，详情面板里认这一轮用。纯函数，不碰 $。
// 只在画面板时用，不存下来，也不发出去

/** 一轮的名字；kind 说明它是怎么开始的 */
export type Title = {
  /**
   * - `text` 你发的消息
   * - `command` 斜杠命令或 ! 命令
   * - `task` 后台任务做完了，Claude 自己接着干
   * - `schedule` 定时任务
   * - `image` 只有图片
   * - `none` 不知道：开头不在记录文件里
   */
  kind: 'text' | 'command' | 'task' | 'schedule' | 'image' | 'none'
  text: string
}

export const NO_TITLE: Title = { kind: 'none', text: '' }

/** 名字最多留这么多字；画的时候放不下的再截 */
const MAX = 200

// 第一行有字的，前后空白去掉
const firstLine = (s: string): string => {
  const line = s.split('\n').find(x => x.trim() !== '') ?? ''
  return [...line.trim().slice(0, MAX * 2)].slice(0, MAX).join('')
}

// 标签里面的字；没有这个标签时是空的
const inside = (s: string, tag: string): string => {
  const from = s.indexOf(`<${tag}>`)
  const to = from < 0 ? -1 : s.indexOf(`</${tag}>`, from)
  return to < 0 ? '' : s.slice(from + tag.length + 2, to)
}

const REMINDER_END = '</system-reminder>'

// 引擎有时把提示塞在你的消息前面：去掉
const withoutReminders = (s: string): string => {
  let rest = s.trimStart()
  while (rest.startsWith('<system-reminder>')) {
    const end = rest.indexOf(REMINDER_END)
    rest = end < 0 ? '' : rest.slice(end + REMINDER_END.length).trimStart()
  }
  return rest
}

const titleOfText = (raw: string): Title | null => {
  const s = withoutReminders(raw)
  if (s.startsWith('<task-notification>')) {
    return { kind: 'task', text: firstLine(inside(s, 'summary')) }
  }
  if (s.startsWith('<command-name>') || s.startsWith('<command-message>')) {
    return { kind: 'command', text: firstLine(`${inside(s, 'command-name')} ${inside(s, 'command-args')}`) }
  }
  if (s.startsWith('<bash-input>')) {
    return { kind: 'command', text: firstLine(`! ${inside(s, 'bash-input').trim()}`) }
  }
  if (s.startsWith('<scheduled-task ')) {
    return { kind: 'schedule', text: firstLine(/^<scheduled-task [^>]*?name="([^"]*)"/.exec(s)?.[1] ?? '') }
  }
  // 粘贴进来的内容外面包着标签
  const text = firstLine(s.replace(/<\/?pasted_content[^>]*>/g, ''))
  return text === '' ? null : { kind: 'text', text }
}

/** 开头那条消息的内容（一段字，或者几块：文字、图片）→ 名字 */
export const titleOf = (content: unknown): Title => {
  if (typeof content === 'string') {
    return titleOfText(content) ?? NO_TITLE
  }
  const blocks = Array.isArray(content) ? (content as { type?: unknown; text?: unknown }[]) : []
  for (const b of blocks) {
    const title = b?.type === 'text' && typeof b.text === 'string' ? titleOfText(b.text) : null
    if (title !== null) {
      return title
    }
  }
  return blocks.some(b => b?.type === 'image') ? { kind: 'image', text: '' } : NO_TITLE
}
