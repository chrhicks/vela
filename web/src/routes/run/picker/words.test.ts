import { describe, expect, it } from 'vitest'
import { listPlacedAt, placedWords } from './words.ts'
import type { Sky } from '../../../../../state/sky.ts'

const dusk = Date.UTC(2026, 10, 8, 1, 8)
const sky: Sky = { dark: { from: dusk, until: dusk + 10 * 3_600_000 }, moon: { litFraction: 0.5, up: false, changesAt: null } }

describe('the time the picker places its list at', () => {
  it('is dusk for the best-placed list before dusk, and now after it or for a search', () => {
    expect(listPlacedAt('', sky, dusk - 60_000)).toBe(dusk)
    expect(listPlacedAt('', sky, dusk + 60_000)).toBeUndefined()
    expect(listPlacedAt('m 42', sky, dusk - 60_000)).toBeUndefined()
    expect(listPlacedAt('', null, dusk - 60_000)).toBeUndefined()
  })

  it('says now, or the time it was placed at', () => {
    expect(placedWords(undefined)).toBe('now')
    expect(placedWords(dusk)).toMatch(/^at \d\d:\d\d$/)
  })
})
