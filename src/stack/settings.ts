import { Schema } from 'effect'
import { described } from '../config.ts'

export const LiveStackSettings = Schema.Struct({
  program: described('The bfits program on this machine, which keeps the live stack of each target: a name found on the PATH of the service, or a full path', Schema.NonEmptyString, 'bfits'),
  accumulateBin: described('The side, in camera pixels, of the square averaged into one pixel of the live stack. At 1 the stack has the full size of a frame', Schema.Literals([1, 2, 4]), 1),
  threads: described('The most processor threads one live stack may use at a time', Schema.Int.check(Schema.isGreaterThan(0)), 8),
  maxRmsPixels: described('The worst alignment error, in camera pixels, a frame may have against the first frame of the stack before it is left out', Schema.Number.check(Schema.isGreaterThan(0)), 0.5),
  requestTimeoutSeconds: described('Seconds bfits may take to start, to answer one request or to quit before it is stopped', Schema.Number.check(Schema.isGreaterThan(0)), 30),
})

export type LiveStackSettings = typeof LiveStackSettings.Type

export const drawsWhole = (previewBin: number, accumulateBin: LiveStackSettings['accumulateBin']) => previewBin * 2 <= accumulateBin || (previewBin * 2) % accumulateBin === 0
