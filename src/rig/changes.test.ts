import { describe, expect, it } from 'vitest'
import { makeChanges } from './changes.ts'

describe('waiting for the picture to change', () => {
  it('answers at once when the check already holds', async () => {
    expect(await makeChanges().until(() => true, undefined, new AbortController().signal)).toBe(true)
  })

  it('checks again at each change and answers when the check holds', async () => {
    const changes = makeChanges()
    let ready = false
    const waited = changes.until(() => ready, undefined, new AbortController().signal)

    changes.announce()
    ready = true
    changes.announce()

    expect(await waited).toBe(true)
  })

  it('answers false when stopped, or when the time runs out', async () => {
    const changes = makeChanges()
    const stop = new AbortController()
    const stopped = changes.until(() => false, undefined, stop.signal)

    stop.abort()

    expect(await stopped).toBe(false)
    expect(await changes.until(() => false, 5, new AbortController().signal)).toBe(false)
  })

  it('answers false once stopped, even when the check already holds', async () => {
    const stop = new AbortController()

    stop.abort()

    expect(await makeChanges().until(() => true, undefined, stop.signal)).toBe(false)
  })
})
