// 设置面板里排横栏先后的那个列表：按住一行上下拖，别的行跟着让开，松手把新的先后发给 panel.tsx 去存。
// 它在界面那边自己跑（引擎叫它 Client），鼠标一动就能重画；拿不到 $，要显示的字都由 panel.tsx 给

import type { ClientModule } from 'claude-code'

type Props = {
  rows: { key: string; name: string }[]
  /** 一行多高，以界面的行高为 1 */
  rowHeight: number
}

type State = {
  /** 按下之前的先后；松了手就是拖完的先后，存好、传回来之前先照它画，免得跳回去一下 */
  base: string[]
  /** 记下 base 的时候，传进来的是什么先后 */
  from: string
  /** 按着哪一行，拖到了第几行；没按着就没有 */
  held?: { key: string; to: number }
}

/** 鼠标指着的、按着的那一行的底色 */
const LIT = { backgroundColor: 'selectionBg' } as const

const moved = (keys: readonly string[], key: string, to: number): string[] => {
  const rest = keys.filter(k => k !== key)
  return [...rest.slice(0, to), key, ...rest.slice(to)]
}

const OrderList: ClientModule<Props, State> = ({ rows, rowHeight }, surface) => {
  const { Box, Text } = surface.elements
  const keys = rows.map(r => r.key)
  const from = String(keys)

  // 传进来的先后变了（刚才拖的存好了，或者别处改了）：以新的为准，正拖着的接着拖
  if (surface.state !== undefined && surface.state.from !== from) {
    surface.setState({ ...surface.state, base: keys, from })
  }

  // 几个鼠标事件会挤在两次重画中间，所以每次都现看，不用上次画的时候留下的
  const now = () => {
    const base = surface.state?.base ?? keys
    const held = surface.state?.held
    return held !== undefined && keys.includes(held.key)
      ? { base, held, order: moved(base, held.key, held.to) }
      : { base, held: undefined, order: base }
  }

  surface.onPointer(e => {
    const to = Math.max(0, Math.min(keys.length - 1, Math.floor((e.fine?.y ?? e.y) / rowHeight)))
    const { base, held, order } = now()
    if (e.type === 'down' && e.button === 'left') {
      surface.setState({ base: order, from, held: { key: order[to]!, to } })
    } else if (held !== undefined && e.type === 'up') {
      const next = moved(base, held.key, to)
      surface.setState({ base: next, from })
      if (String(next) !== String(base)) {
        surface.post(next)
      }
    } else if (held !== undefined && e.type === 'move' && e.button !== 'left') {
      // 没收到松手就已经不按着了：当作没拖
      surface.setState({ base, from })
    } else if (held !== undefined && e.type === 'move' && to !== held.to) {
      surface.setState({ base, from, held: { ...held, to } })
    }
  })

  const { held, order } = now()
  return (
    <Box flexDirection="column">
      {order.map(key => (
        <Box
          key={key}
          height={rowHeight}
          flexDirection="row"
          alignItems="center"
          columnGap={1}
          paddingX={1}
          {...(held === undefined ? { hover: LIT } : held.key === key ? LIT : {})}
        >
          <Text dimColor>⠿</Text>
          <Text>{rows.find(r => r.key === key)?.name ?? key}</Text>
        </Box>
      ))}
    </Box>
  )
}

export default OrderList
