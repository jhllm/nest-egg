// 停靠在对话旁边的两个面板（设置、详情）怎么打开、怎么换标题；里面画什么在各自的文件里

import type { EngineInterface, UiOpenResult } from 'claude-code'

import { t } from './lang'

export type PaneId = 'nest-egg-settings' | 'nest-egg-detail'

const TITLES: Readonly<Record<PaneId, () => string>> = {
  'nest-egg-settings': () => t().panel.title,
  'nest-egg-detail': () => t().detail.title,
}

/**
 * 面板里一句说明最多几行，用不到这么多。不能省：没写的话，桌面 app 把 24 个字以内、
 * 中间没有空格的整句当成短标签，不给换行，面板窄的时候后半句就被切掉了
 */
export const NOTE_LINES = 8

/** 先关再开时中间停多久（毫秒）：让 app 先看到没有了，再看到出现 */
const REOPEN_GAP = 50

/** 面板开着没有。收起右侧栏、切到别的标签时也算开着 */
export async function isPaneOpen($: EngineInterface, id: PaneId): Promise<boolean> {
  return (await $.ui.panes()).some(p => p.id === id)
}

/**
 * 打开面板，让它出现在眼前。收起右侧栏、切到别的标签时 app 不告诉引擎，面板在引擎那边一直算开着；
 * 这时再开一次只会换标题，app 什么都不做，看着就像按钮坏了。所以算开着的先关掉，再重新打开
 */
export async function openPane($: EngineInterface, id: PaneId): Promise<UiOpenResult> {
  if (await isPaneOpen($, id)) {
    await $.ui.close({ id })
    await new Promise<void>(done => {
      $.clock.after(REOPEN_GAP, done)
    })
  }
  return $.ui.open({ id, title: TITLES[id](), focus: true, closeOnEscape: true })
}

/** 换了语言以后，开着的面板标题也换；已经开着的再开一次只会换标题 */
export async function retitlePanes($: EngineInterface): Promise<void> {
  const open = (await $.ui.panes()).map(p => p.id)
  for (const id of Object.keys(TITLES) as PaneId[]) {
    if (open.includes(id)) {
      await $.ui.open({ id, title: TITLES[id](), closeOnEscape: true })
    }
  }
}
