import { join } from 'node:path'
import { Effect, Schema, type Result } from 'effect'
import { operationObjects } from '../../state/entries.ts'
import type { CropBox, CropOutside } from '../frames/crop.ts'
import { listNight } from '../frames/library.ts'
import type { PreviewSettings } from '../frames/preview.ts'
import { BfitsFailure, type Drawn } from './bfits.ts'
import { makeLiveStack, type LiveStack, type StackShape } from './live-stack.ts'
import type { LiveStackSettings } from './settings.ts'

export interface StackedFrame {
  readonly night: string
  readonly file: string
  readonly sequence?: string | undefined
}

export interface StackCount {
  readonly night: string
  readonly sequence: string
  readonly frames: number
  readonly leftOut: number
}

export interface StacksOptions {
  readonly keepDir: string
  readonly preview: PreviewSettings
  readonly program: string
  readonly settings: LiveStackSettings
  readonly report: (line: string) => void
  readonly recounted: (count: StackCount) => void
}

export class StackUnavailable extends Schema.TaggedError<StackUnavailable>()('StackUnavailable', { night: Schema.String, sequence: Schema.String, cause: BfitsFailure }) {}

export interface Stacks {
  readonly add: (frame: StackedFrame) => Effect.Effect<StackCount | undefined>
  readonly picture: (night: string, sequence: string) => Effect.Effect<Drawn | undefined, StackUnavailable>
  readonly shape: (night: string, sequence: string) => Effect.Effect<StackShape | undefined, StackUnavailable>
  readonly crop: (night: string, sequence: string, box: CropBox) => Effect.Effect<Result.Result<Drawn, CropOutside> | undefined, StackUnavailable>
  readonly rebuild: (tonight: string, each: (count: StackCount) => void) => Effect.Effect<void>
  readonly close: () => Effect.Effect<void>
}

const stacked = (sequence: string | undefined): sequence is string => sequence !== undefined && !sequence.startsWith(operationObjects.test) && !sequence.startsWith(operationObjects.sweep)

export function makeStacks({ keepDir, preview, program, settings, report, recounted }: StacksOptions): Stacks {
  const stacks = new Map<string, LiveStack>()
  const ending = new Set<LiveStack>()
  let night: string | undefined
  let closed = false

  const closeAll = Effect.suspend(() => {
    for (const stack of stacks.values()) ending.add(stack)

    stacks.clear()

    return Effect.forEach(ending, stack => Effect.tap(stack.close, () => Effect.sync(() => ending.delete(stack))), { concurrency: 'unbounded', discard: true })
  })

  const stackOf = (stackNight: string, sequence: string) =>
    Effect.gen(function* () {
      const kept = stacks.get(sequence)

      if (kept !== undefined) return kept

      const made = yield* makeLiveStack({
        program,
        settings,
        preview,
        leftOut: (path, reason) => report(`left ${path} out of the stack of ${sequence}: ${reason}`),
        failed: failure => report(`the stack of ${sequence} has to wait: ${failure.message}`),
        recounted: tally => recounted({ night: stackNight, sequence, ...tally }),
      })

      stacks.set(sequence, made)

      return made
    })

  const add = ({ night: frameNight, file, sequence }: StackedFrame) =>
    Effect.gen(function* () {
      if (!stacked(sequence)) return undefined

      if (frameNight !== night) {
        night = frameNight
        yield* closeAll
      }

      if (closed) return undefined

      const stack = yield* stackOf(frameNight, sequence)
      const tally = yield* stack.add(join(keepDir, frameNight, file))

      return tally === undefined ? undefined : { night: frameNight, sequence, ...tally }
    })

  const asked = <Answer>(askedNight: string, sequence: string, ask: (stack: LiveStack) => Effect.Effect<Answer | undefined, BfitsFailure>) =>
    Effect.suspend(() => {
      const stack = askedNight === night ? stacks.get(sequence) : undefined

      return stack === undefined ? Effect.succeed(undefined) : ask(stack).pipe(Effect.mapError(cause => new StackUnavailable({ night: askedNight, sequence, cause })))
    })

  return {
    add,
    picture: (askedNight, sequence) => asked(askedNight, sequence, stack => stack.picture),
    shape: (askedNight, sequence) => asked(askedNight, sequence, stack => stack.shape),
    crop: (askedNight, sequence, box) => asked(askedNight, sequence, stack => stack.crop(box)),
    rebuild: (tonight, each) =>
      Effect.gen(function* () {
        const { frames } = yield* Effect.promise(() => listNight(keepDir, tonight))

        for (const { file, sequence } of [...frames].reverse()) {
          const count = yield* add({ night: tonight, file, sequence: sequence ?? undefined })

          if (count !== undefined) each(count)
        }
      }),
    close: () =>
      Effect.suspend(() => {
        closed = true

        return closeAll
      }),
  }
}
