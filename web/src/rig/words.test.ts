import { describe, expect, it } from 'vitest'
import { refusalWords } from './words.ts'

describe('the rig-silent refusal', () => {
  it('says nothing was heard yet when the rig was never heard', () => {
    expect(refusalWords({ code: 'rig-silent' })).toEqual({ happened: 'Rig silent', toDo: 'nothing heard from the rig yet' })
  })

  it('gives a short gap in seconds and a long one in hours and minutes', () => {
    expect(refusalWords({ code: 'rig-silent', seconds: 42 }).toDo).toBe('nothing heard for 42 s')
    expect(refusalWords({ code: 'rig-silent', seconds: 259_198 }).toDo).toBe('nothing heard for 72 h 00')
  })
})
