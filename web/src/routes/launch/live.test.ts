import { describe, expect, it } from 'vitest'
import { focusProgress, frameSpan, rigPcWord } from './live.ts'
import { RunId } from '../../../../state/entries.ts'
import type { Operation } from '../../../../state/operations.ts'

const running: Operation = { status: 'running', run: RunId.make('focus-1'), startedAt: 0 }

describe('the launch steps', () => {
  it('says autofocus has not started when none has run, and starting only once one runs', () => {
    expect(focusProgress(undefined, 0, 9)).toBe('Not started')
    expect(focusProgress(running, 0, 9)).toBe('Starting')
    expect(focusProgress(running, 3, 9)).toBe('Sample 3 of 9')
  })

  it('says the rig PC is not heard, not off, when nothing was pressed', () => {
    expect(rigPcWord(false, undefined, 0)).toBe('Not heard')
    expect(rigPcWord(false, 0, 75_000)).toBe('Booting 1:15')
    expect(rigPcWord(true, 0, 75_000)).toBe('Up')
  })

  it('labels the alignment chart with the frames it has, and nothing before the first', () => {
    expect(frameSpan([])).toBeUndefined()
    expect(frameSpan([3, 4, 7])).toEqual(['Frame 3', 'Frame 7'])
  })
})
