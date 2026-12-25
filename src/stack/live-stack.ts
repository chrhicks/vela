import { Effect, Result, Semaphore } from 'effect'
import { CropOutside, isInside, type CropBox } from '../frames/crop.ts'
import { openLivestack, type Added, type BfitsFailure, type Drawn, type Livestack, type LivestackOptions } from './bfits.ts'

export interface StackShape {
  readonly width: number
  readonly height: number
}

export interface StackTally {
  readonly frames: number
  readonly leftOut: number
}

export interface LiveStackOptions extends LivestackOptions {
  readonly leftOut: (path: string, reason: string) => void
  readonly failed: (failure: BfitsFailure) => void
  readonly recounted: (tally: StackTally) => void
}

export interface LiveStack {
  readonly add: (path: string) => Effect.Effect<StackTally | undefined>
  readonly picture: Effect.Effect<Drawn | undefined, BfitsFailure>
  readonly shape: Effect.Effect<StackShape | undefined, BfitsFailure>
  readonly crop: (box: CropBox) => Effect.Effect<Result.Result<Drawn, CropOutside> | undefined, BfitsFailure>
  readonly close: Effect.Effect<void>
}

const nothing: StackTally = { frames: 0, leftOut: 0 }

export const makeLiveStack = (options: LiveStackOptions): Effect.Effect<LiveStack> =>
  Effect.gen(function* () {
    const oneAtATime = yield* Semaphore.make(1)
    const settled = new Set<string>()
    const untried = new Set<string>()
    const lost = new Set<string>()
    let session: Livestack | undefined
    let counted = nothing
    let drawn: Drawn | undefined
    let closed = false

    const endSession = Effect.suspend(() => {
      const ending = session

      session = undefined
      drawn = undefined

      return ending === undefined ? Effect.void : ending.close
    })

    const reopened = Effect.gen(function* () {
      yield* endSession

      const opened = yield* openLivestack(options)

      const replayed = yield* Effect.forEach(settled, path => opened.add(path)).pipe(Effect.tapError(() => opened.close))
      const last = replayed.at(-1)

      if (last !== undefined) counted = { frames: last.frames, leftOut: last.leftOut }

      session = opened

      return opened
    })

    const running = Effect.suspend(() => (session?.running() === true ? Effect.succeed(session) : reopened))

    const take = (path: string, { status, reason, frames, leftOut }: Added) => {
      untried.delete(path)

      if (status === 'skipped') return

      settled.add(path)
      counted = { frames, leftOut }

      if (status === 'accepted') drawn = undefined
      else options.leftOut(path, reason ?? status)
    }

    const lose = (path: string, failure: BfitsFailure) => {
      untried.delete(path)
      lost.add(path)
      options.leftOut(path, failure.message)
    }

    const tryUntried = Effect.gen(function* () {
      for (const path of untried) {
        const live = yield* running
        const added = yield* Effect.result(live.add(path))

        if (Result.isSuccess(added)) take(path, added.success)
        else lose(path, added.failure)
      }
    })

    const tally = (): StackTally => ({ frames: counted.frames, leftOut: counted.leftOut + lost.size })

    const changeSince = (before: StackTally) => {
      const now = tally()

      return now.frames === before.frames && now.leftOut === before.leftOut ? undefined : now
    }

    const alone = <Answer, Failure>(work: Effect.Effect<Answer, Failure>) => oneAtATime.withPermits(1)(Effect.uninterruptible(Effect.suspend(() => (closed ? Effect.succeed(undefined) : work))))

    const add = (path: string) =>
      alone(
        Effect.gen(function* () {
          if (settled.has(path) || untried.has(path) || lost.has(path)) return undefined

          const before = tally()

          untried.add(path)

          const tried = yield* Effect.result(tryUntried)

          if (Result.isFailure(tried)) options.failed(tried.failure)

          if (settled.size === 0 && lost.size === 0 && untried.size === 0) yield* endSession

          return changeSince(before)
        }),
      )

    const withFrames = <Answer>(ask: (live: Livestack) => Effect.Effect<Answer, BfitsFailure>) =>
      alone(
        Effect.suspend(() => {
          const before = tally()

          return Effect.gen(function* () {
            yield* tryUntried

            return counted.frames === 0 ? undefined : yield* ask(yield* running)
          }).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                const changed = changeSince(before)

                if (changed !== undefined) options.recounted(changed)
              }),
            ),
          )
        }),
      )

    const shapeOf = (live: Livestack) => Effect.map(live.status, ({ width, height }) => (width === null || height === null ? undefined : { width, height }))

    return {
      add,
      picture: withFrames(live =>
        Effect.gen(function* () {
          drawn ??= yield* live.picture(options.preview.bin)

          return drawn
        }),
      ),
      shape: withFrames(shapeOf),
      crop: box =>
        withFrames(live =>
          Effect.gen(function* () {
            const whole = yield* shapeOf(live)

            if (whole === undefined) return undefined

            return isInside(box, whole) ? Result.succeed(yield* live.crop(box)) : Result.fail(new CropOutside({ box, ...whole }))
          }),
        ),
      close: oneAtATime.withPermits(1)(
        Effect.suspend(() => {
          closed = true

          return endSession
        }),
      ).pipe(Effect.uninterruptible),
    }
  })
