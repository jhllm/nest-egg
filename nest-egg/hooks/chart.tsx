// 柱状图：一天一根柱子，越高花得越多。详情面板画最近几天的用量时用。
// 只标最高的那根有多高；鼠标指着哪一天，图上面那一行就换成那一天的数。
// 用不了鼠标的地方也看得到每天的数：面板里另有一张每天的表

import type { Elements, RenderSurface } from 'claude-code'

/** 一天 */
export type Column = {
  key: string
  value: number
  /** 哪一天，指着时写 */
  name: string
  /** 这一天的数，指着时写 */
  about: string
}

/** 图有多高（行） */
const ROWS = 4.5
/** 柱子最宽多少（格）；天数多的时候各自占满自己那一份 */
const WIDEST = 2.8
/** 再少也画这么高（百分比）：有过请求的那天，看得出来不是空的 */
const LEAST = 2

// 圆头是边框带来的，只有桌面端这样做（见 bar.tsx）
const ROUND = { borderStyle: 'single', borderColor: '#00000000', padding: 0 } as const

// 宽度占几份：引擎的百分比只收整数，30 天除不尽
const parts = (n: number) => ({ width: 0, flexGrow: n })

/**
 * top 写在最高的那根上面；ticks 是横轴上写的字，和柱子一样多就一根对一个，
 * 少的话两头对齐
 */
export const chart = (
  { Box, Text }: Pick<Elements['desktop'], 'Box' | 'Text'>,
  surface: RenderSurface,
  columns: readonly Column[],
  top: string,
  ticks: readonly string[],
) => {
  const max = Math.max(...columns.map(c => c.value))
  const peak = columns.findIndex(c => c.value === max)
  // 最高的那根在哪里，0 是最左边、1 是最右边。写在它正上方；靠边时往里收，免得伸到面板外面
  const at = (peak + 0.5) / columns.length
  const isWide = ticks.length === columns.length
  const small = (text: string) => (
    <Text size="footnote" dimColor tabular>
      {text}
    </Text>
  )
  const column = (value: number) =>
    value === 0 ? null : (
      // 里面那块比外面高，下半截切掉：所以只有上面两个角是圆的
      <Box
        width={isWide ? WIDEST : '100%'}
        height={`${Math.max(LEAST, Math.round((value / max) * 100))}%`}
        overflow="hidden"
      >
        <Box
          width="100%"
          height="200%"
          backgroundColor="rate_limit_fill"
          {...(surface === 'desktop' ? ROUND : {})}
        />
      </Box>
    )

  return (
    <Box key="chart" flexDirection="column">
      <Box height={1} flexDirection="row">
        <Box {...parts(peak)} />
        <Box {...parts(1)} justifyContent={at < 0.15 ? 'flex-start' : at > 0.85 ? 'flex-end' : 'center'}>
          <Box flexShrink={0}>{small(top)}</Box>
        </Box>
        <Box {...parts(columns.length - peak - 1)} />
        {columns.map(c => (
          <Box
            key={`about-${c.key}`}
            position="absolute"
            top={0}
            left={0}
            right={0}
            height={1}
            display="none"
            hover={{ scope: c.key, display: 'flex' }}
            flexDirection="row"
            justifyContent="space-between"
            backgroundColor="userMessageBackground"
          >
            <Text size="footnote">{c.name}</Text>
            <Text size="footnote" tabular>
              {c.about}
            </Text>
          </Box>
        ))}
      </Box>
      <Box height={ROWS} flexDirection="row">
        {columns.map(c => (
          <Box
            key={c.key}
            {...parts(1)}
            height="100%"
            flexDirection="column"
            justifyContent="flex-end"
            alignItems="center"
            paddingX={0.12}
            hover={{ scope: c.key, backgroundColor: 'userMessageBackground' }}
          >
            {column(c.value)}
          </Box>
        ))}
      </Box>
      <Box height={0.05} backgroundColor="promptBorder" />
      <Box flexDirection="row" justifyContent="space-between">
        {ticks.map((t, i) => (
          <Box key={`tick-${i}`} {...(isWide ? parts(1) : {})} justifyContent="center">
            {small(t)}
          </Box>
        ))}
      </Box>
    </Box>
  )
}
