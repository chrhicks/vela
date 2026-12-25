import { describe, expect, it } from 'vitest'
import { linkProblem } from './link.ts'
import type { Link } from './store.ts'

const limits = { heartbeatSeconds: 5, lostAfterSeconds: 15, rigSilentAfterSeconds: 10 }

const open = (beatAt: number): Link => ({
  startToken: undefined,
  status: 'open',
  beat: { at: beatAt, receivedAt: beatAt },
  limits,
  night: undefined,
  launch: undefined,
  picker: undefined,
  controls: undefined,
  firstFrames: undefined,
  openedAt: 0,
})

describe('the link alert', () => {
  it('says the rig is silent with no run going, whenever the rig program is not up', () => {
    expect(linkProblem(open(100_000), 50_000, 100_000)).toEqual({ _tag: 'RigSilent', since: 50_000 })
  })

  it('says the rig was never heard when nothing came from it', () => {
    expect(linkProblem(open(100_000), undefined, 100_000)).toEqual({ _tag: 'RigSilent', since: undefined })
  })

  it('says nothing while the rig program is up', () => {
    expect(linkProblem(open(100_000), 95_000, 100_000)).toBeUndefined()
  })

  it('says nothing about the rig before the first heartbeat, and the lost link comes first', () => {
    expect(linkProblem({ ...open(0), beat: undefined }, undefined, 1_000)).toBeUndefined()
    expect(linkProblem({ ...open(100_000), status: 'lost' }, undefined, 100_000)).toEqual({ _tag: 'NoConnection', since: 100_000 })
  })
})
