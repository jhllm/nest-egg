// 命令菜单里的那一条：名字和说明。说明用现在的语言，所以换语言时要重新登记；
// 开着的面板，标题也跟着换

import type { EngineInterface } from 'claude-code'

import type { LangPref } from '../types'
import { t } from './lang'
import { retitlePanes } from './pane'
import { changeSettings, loadSettings } from './settings'
import type { Words } from './zh'

export const COMMAND = 'nest-egg'

// 命令菜单里的说明现在用的是哪张词条表；还没登记过是 null
let shown: Words | null = null

/** 登记命令，说明用现在的语言；再登记一次就换掉 */
export async function registerCommand($: EngineInterface): Promise<void> {
  const words = t()
  await $.command.register({ name: COMMAND, description: words.description, immediate: true })
  shown = words
}

// 语言换了的话，命令菜单里的说明、开着的面板的标题也换
async function relabel($: EngineInterface): Promise<void> {
  if (shown === null || shown === t()) {
    return
  }
  try {
    await registerCommand($)
    await retitlePanes($)
  } catch {
    // 命令菜单里的说明下次开会话再换，面板的标题下次打开再换
  }
}

/** 换界面语言，命令菜单里的说明、面板的标题跟着换 */
export async function setLang($: EngineInterface, pref: LangPref): Promise<void> {
  await changeSettings($, s => ({ ...s, lang: pref }))
  await relabel($)
}

/** 跟上别的会话改过的设置；语言也变了的话，说明和标题一起换 */
export async function followSettings($: EngineInterface): Promise<void> {
  await loadSettings($)
  await relabel($)
}
