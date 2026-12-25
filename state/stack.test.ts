import { describe, expect, it } from 'vitest'
import { NightName, StartToken } from './entries.ts'
import { stackCropAddress, stackPictureAddress, stackShapeAddress } from './stack.ts'

const stack = { night: NightName.make('2026-11-15'), sequence: 'M-33_light', frames: 3 }

const addressesFrom = (start: StartToken) => [stackShapeAddress(stack, start), stackPictureAddress(stack, start), stackCropAddress(stack, start, { x: 4, y: 5, width: 10, height: 6 })]

describe('the addresses of a stack', () => {
  it("carry the service's start, so a browser keeps nothing from before a restart", () => {
    const before = addressesFrom(StartToken.make('1794500000000'))
    const after = addressesFrom(StartToken.make('1794600000000'))

    expect(before).toEqual([
      '/stack-shape?night=2026-11-15&sequence=M-33_light&start=1794500000000',
      '/stack-picture?night=2026-11-15&sequence=M-33_light&frames=3&start=1794500000000',
      '/stack-crop?night=2026-11-15&sequence=M-33_light&frames=3&start=1794500000000&x=4&y=5&width=10&height=6',
    ])
    expect(after).toEqual(before.map(address => address.replace('1794500000000', '1794600000000')))
  })
})
