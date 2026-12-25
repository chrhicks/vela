import { Effect, Schema } from 'effect'
import { SkyPosition } from '../../state/entries.ts'
import { runBfits, type RunBfits } from './bfits.ts'
import type { BfitsSettings } from './settings.ts'
import type { StarSettings } from './stats.ts'

const noPositionExitCode = 3

const Pair = Schema.Tuple([Schema.Number, Schema.Number])

export const PlateSolution = Schema.Struct({ centre: SkyPosition, referencePixel: Pair, matrix: Schema.Tuple([Pair, Pair]) })

export type PlateSolution = typeof PlateSolution.Type

const Solved = Schema.Struct({
  solved: Schema.Literal(true),
  projection: Schema.Literal('TAN'),
  crpix1: Schema.Finite,
  crpix2: Schema.Finite,
  crval1: Schema.Finite,
  crval2: Schema.Finite,
  cd1_1: Schema.Finite,
  cd1_2: Schema.Finite,
  cd2_1: Schema.Finite,
  cd2_2: Schema.Finite,
})

const Unsolved = Schema.Struct({ solved: Schema.Literal(false), reason: Schema.String })

const decodeReport = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Union([Solved, Unsolved])))

export class SolveFailed extends Schema.TaggedError<SolveFailed>()('SolveFailed', { path: Schema.String, reason: Schema.String }) {
  override get message() {
    return `bfits could not solve ${this.path}: ${this.reason}`
  }
}

export class PositionNotFound extends Schema.TaggedError<PositionNotFound>()('PositionNotFound', { path: Schema.String, reason: Schema.String }) {
  override get message() {
    return `bfits found no position for ${this.path}: ${this.reason}`
  }
}

export type SolveFailure = SolveFailed | PositionNotFound

export interface FrameToSolve {
  readonly path: string
  readonly near: SkyPosition
  readonly fieldDegrees: number | undefined
}

export type Solve = (frame: FrameToSolve) => Effect.Effect<PlateSolution, SolveFailure>

export function makeSolve(
  bfits: Pick<BfitsSettings, 'program' | 'threads'>,
  stars: Pick<StarSettings, 'catalog' | 'solveRadiusDegrees'> | undefined,
  run: RunBfits = runBfits,
): Solve | undefined {
  if (stars?.catalog === undefined) return undefined

  const { catalog, solveRadiusDegrees } = stars

  return Effect.fnUntraced(function* ({ path, near, fieldDegrees }) {
    const options = [
      '--catalog',
      catalog,
      '--ra',
      String(near.raDegrees),
      '--dec',
      String(near.decDegrees),
      '--radius',
      String(solveRadiusDegrees),
      ...(fieldDegrees === undefined ? [] : ['--fov', fieldDegrees.toFixed(3)]),
      '--projection',
      'tan',
      '--threads',
      String(bfits.threads),
    ]
    const report = yield* run({ program: bfits.program, command: 'solve', path, options, answerExitCodes: [noPositionExitCode] }).pipe(
      Effect.flatMap(decodeReport),
      Effect.catchTags({
        BfitsFailed: ({ reason }) => Effect.fail(new SolveFailed({ path, reason })),
        SchemaError: ({ message }) => Effect.fail(new SolveFailed({ path, reason: `its report could not be read: ${message}` })),
      }),
    )

    if (!report.solved) return yield* new PositionNotFound({ path, reason: report.reason })

    return {
      centre: { raDegrees: report.crval1, decDegrees: report.crval2 },
      referencePixel: [report.crpix1, report.crpix2],
      matrix: [
        [report.cd1_1, report.cd1_2],
        [report.cd2_1, report.cd2_2],
      ],
    }
  })
}
