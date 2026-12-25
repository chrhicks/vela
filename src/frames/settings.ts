import { Schema } from 'effect'
import { described } from '../config.ts'

export const BfitsSettings = Schema.Struct({
  program: described('The bfits program on this machine, which measures and plate solves each kept frame, draws its preview and keeps the live stacks: a name found on the PATH of the service, or a full path', Schema.NonEmptyString, 'bfits'),
  snr: described('The signal to noise a star needs to be counted and sized', Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)), 20),
  shapeSnr: described("The signal to noise a star needs for its shape to count towards the frame's elongation", Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)), 25),
  maxShaped: described('How many of the strongest stars are measured for the elongation; 0 measures none', Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)), 300),
  saturation: described('The camera level, from 1 to 65535, from which a star counts as saturated and is left out', Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 })), 60000),
  threads: described('The most pieces of one frame bfits works on at a time when it measures, solves or draws a frame', Schema.Int.check(Schema.isGreaterThan(0)), 8),
})

export type BfitsSettings = typeof BfitsSettings.Type
