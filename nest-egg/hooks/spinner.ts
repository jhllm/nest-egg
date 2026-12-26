// 转圈那一行（带橙色小点、"正在…"的那行）：Claude 在想、在写字时，
// 前面加上这一轮到目前为止的统计和这次请求的状态。
// 桌面端这一行画 word（state 盖过它时画 message），后面的省略号段（suffix）不画；
// 命令运行时桌面端写命令自己的说明，不用这里的文字。
// 每一项都能在设置面板里单独关掉

import type { On } from 'claude-code'

import { getLive, getMeter, spinnerText } from './live'
import { getSettings } from './settings'

export const spinner = (on: On): void => {
  on('ui.render', { component: 'Spinner' }, async ($, e, next) => {
    if (e.surface !== 'desktop') {
      return next(e)
    }
    let text: string | null
    try {
      // 读 meter 和 live：每次请求结束、请求中状态变了，这一行跟着重画
      const prefs = await getSettings($)
      text = prefs.isSpinOff ? null : spinnerText(await getMeter($), await getLive($), prefs.hides.spin)
    } catch {
      return next(e)
    }
    if (text === null) {
      return next(e)
    }
    const props = e.props
    return next({
      ...e,
      props: {
        ...props,
        word: `${text} · ${props.word}`,
        message: props.message === null ? null : `${text} · ${props.message}`,
      },
    })
  })
}
