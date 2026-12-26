// 进度条：用了百分之几。横栏和详情面板画额度时用，样子照 app 自带的 /usage：
// 圆头，平时是蓝的，越过 70% 变黄、90% 变红。
// 引擎的 Progress 是给"正在做的事"用的，"用了多少"按文档用两个 Box 叠出来

import type { Elements, RenderSurface } from 'claude-code'

export type Tone = 'dim' | 'warning' | 'error'

/** 用了百分之几，该用什么颜色：平时灰字，越过 70% 变黄、90% 变红。按写出来的整数算，写着 70% 就是黄的 */
export const toneOf = (percent: number): Tone => {
  const p = Math.round(percent)
  return p >= 90 ? 'error' : p >= 70 ? 'warning' : 'dim'
}

// 圆头是边框带来的：边框本身透明，也不要它自带的内边距。别处的边框会真画一圈，只有桌面端这样做
const ROUND = { borderStyle: 'round', borderColor: '#00000000', padding: 0 } as const

/** 一条进度条；percent 是 null（没有读数）时是空的 */
export const bar = (
  { Box }: Pick<Elements['desktop'], 'Box'>,
  surface: RenderSurface,
  key: string,
  percent: number | null,
  width: number | string,
) => {
  const used = Math.min(100, Math.max(0, Math.round(percent ?? 0)))
  const tone = toneOf(used)
  const shape = surface === 'desktop' ? ROUND : {}
  const track =
    surface === 'terminal'
      ? { height: 1, backgroundColor: 'userMessageBackground' }
      : { height: 0.3, backgroundColor: 'promptBorder' }
  return (
    <Box key={key} width={width} flexShrink={0} overflow="hidden" {...track} {...shape}>
      {used === 0 ? null : (
        <Box
          width={`${used}%`}
          height="100%"
          backgroundColor={tone === 'dim' ? 'rate_limit_fill' : tone}
          {...shape}
        />
      )}
    </Box>
  )
}
