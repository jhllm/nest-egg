// 在设置确实变化时才重新安排任务。同步自别的窗口的关闭也要生效。
import type { EngineInterface } from 'claude-code'
import type { Prefs } from '../types'
import { interruptWarm, scheduleWarm } from './autowarm'
import { resetAutoTest } from './warmtest'
import { followHistory } from './detail'
import { resetHistory } from './history'
import { rescan, resetLedger } from './ledger'
import { invalidateFiles } from './reader'
import { learnRates, resetRates } from './share'

let started = false
export function recordsReady(): void {
  started = true
}

export function resetRecords(): void {
  invalidateFiles()
  resetLedger()
  resetHistory()
  resetRates()
}

export function settingsChanged($: EngineInterface, next: Prefs, prev: Prefs): void {
  if (next.historyScope !== prev.historyScope) {
    resetRecords()
    if (started && next.historyScope !== 'live') {
      void rescan($).then(() => learnRates($)).then(() => followHistory($)).catch(() => undefined)
    }
  }
  if (next.keepEpoch !== prev.keepEpoch || (next.keepTimes === 0 && prev.keepTimes > 0)) {
    interruptWarm()
    resetAutoTest()
  }
  if (next.keepTimes !== prev.keepTimes || next.keepEpoch !== prev.keepEpoch ||
      JSON.stringify(next.keepTimesBySession) !== JSON.stringify(prev.keepTimesBySession)) {
    scheduleWarm($)
  }
}
