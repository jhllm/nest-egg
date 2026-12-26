// 会话内排队解决不了另一个窗口同时改设置。按版本提交，冲突时在最新值上重做。
// change 只能计算下一份值，不能在这里发请求。返回 undefined 表示这次无需写入。
import type { EngineInterface } from 'claude-code'

export async function mergeStored<T>(
  $: EngineInterface,
  key: string,
  change: (current: unknown) => T | undefined,
): Promise<T | undefined> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const held = await $.store.get(key, { isVersioned: true })
    if (!Number.isSafeInteger(held.version) || held.version < 0) {
      throw new Error('Invalid store version')
    }
    const next = change(held.value)
    if (next === undefined) {
      return undefined
    }
    if ((await $.store.set(key, next, { ifVersion: held.version })).isSet) {
      return next
    }
  }
  throw new Error('Concurrent edits')
}
