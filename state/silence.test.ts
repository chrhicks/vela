import { describe, expect, it } from 'vitest'
import { rigSilence, rigSilent, silentSeconds } from './silence.ts'

describe('rig silence', () => {
  it('has no silent time before anything is heard', () => {
    expect(silentSeconds(undefined, 5_000)).toBeUndefined()
  })

  it('counts a message stamped a little ahead of this clock as just heard, never negative', () => {
    expect(silentSeconds(10_700, 10_000)).toBe(0)
  })

  it('is silent when nothing was ever heard, or for longer than the limit', () => {
    expect(rigSilent(undefined, 0, 10)).toBe(true)
    expect(rigSilent(0, 10_000, 10)).toBe(false)
    expect(rigSilent(0, 10_001, 10)).toBe(true)
  })

  it('refuses with no time when nothing was ever heard, and with the rounded gap otherwise', () => {
    expect(rigSilence(undefined, 0, 10)).toEqual({ code: 'rig-silent' })
    expect(rigSilence(0, 259_198_400, 10)).toEqual({ code: 'rig-silent', seconds: 259_198 })
    expect(rigSilence(0, 9_000, 10)).toBeUndefined()
  })
})
