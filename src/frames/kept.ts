import { join } from 'node:path'
import { Effect } from 'effect'
import type { AnalyzeFailure } from './bfits.ts'
import type { KeptFrame } from './entry.ts'
import type { HeaderUnreadable } from './header.ts'
import { saveStats, type FrameStats } from './stats.ts'

export type FrameToMeasure = Pick<KeptFrame, 'night' | 'file' | 'sequence'>

export interface MeasureAndStackOptions {
  readonly keepDir: string
  readonly measure: (path: string) => Effect.Effect<FrameStats, AnalyzeFailure | HeaderUnreadable>
  readonly measured: (frame: FrameToMeasure, stats: FrameStats) => void
  readonly stack: (frame: FrameToMeasure) => Effect.Effect<void>
  readonly report: (line: string) => void
}

export function makeMeasureAndStack({ keepDir, measure, measured, stack, report }: MeasureAndStackOptions) {
  const unmeasured = (error: { readonly message: string }) => Effect.sync(() => report(error.message))

  const measureAndSave = Effect.fnUntraced(function* (frame: FrameToMeasure) {
    const path = join(keepDir, frame.night, frame.file)
    const stats = yield* measure(path)

    yield* saveStats(path, stats)
    measured(frame, stats)
  })

  return (frame: FrameToMeasure): Effect.Effect<void> =>
    measureAndSave(frame).pipe(
      Effect.catchTags({ BfitsFailed: unmeasured, AnalysisUnreadable: unmeasured, HeaderUnreadable: unmeasured, StatsUnsaved: unmeasured }),
      Effect.andThen(stack(frame)),
    )
}
