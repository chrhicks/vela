import { spawn, type ChildProcessByStdio } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import type { Readable, Writable } from 'node:stream'
import { Effect, Schema, Semaphore } from 'effect'
import type { CropBox } from '../frames/crop.ts'
import type { PreviewSettings } from '../frames/preview.ts'
import type { LiveStackSettings } from './settings.ts'

const Command = Schema.Literals(['add', 'picture', 'crop', 'status'])

type Command = typeof Command.Type

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

const Added = Schema.Struct({
  ok: Schema.Literal(true),
  cmd: Schema.Literal('add'),
  status: Schema.Literals(['accepted', 'skipped', 'excluded']),
  reason: Schema.NullOr(Schema.String),
  frames: Count,
  leftOut: Count,
})

export type Added = typeof Added.Type

const Status = Schema.Struct({ ok: Schema.Literal(true), cmd: Schema.Literal('status'), frames: Count, width: Schema.NullOr(Count), height: Schema.NullOr(Count) })

export type Status = typeof Status.Type

const Refusal = Schema.Struct({
  ok: Schema.Literal(false),
  cmd: Command,
  error: Schema.Literals(['bad-json', 'unknown-command', 'unknown-field', 'bad-field', 'empty', 'out-of-bounds', 'refused-path', 'calibration', 'write-failed']),
  message: Schema.String,
})

const drawnTo = <Kind extends 'picture' | 'crop'>(cmd: Kind, out: string) => Schema.Struct({ ok: Schema.Literal(true), cmd: Schema.Literal(cmd), out: Schema.Literal(out), frames: Count })

export interface Drawn {
  readonly png: Buffer
  readonly frames: number
}

export class BfitsNotStarted extends Schema.TaggedError<BfitsNotStarted>()('BfitsNotStarted', { program: Schema.String, reason: Schema.String }) {
  override get message() {
    return `${this.program} could not be started: ${this.reason}`
  }
}

export class BfitsEnded extends Schema.TaggedError<BfitsEnded>()('BfitsEnded', { command: Command, ending: Schema.String }) {
  override get message() {
    return `bfits ended during ${this.command}: ${this.ending}`
  }
}

export class BfitsSilent extends Schema.TaggedError<BfitsSilent>()('BfitsSilent', { command: Command, seconds: Schema.Finite }) {
  override get message() {
    return `bfits did not answer ${this.command} in ${this.seconds} s and was stopped`
  }
}

export class BfitsUnreadable extends Schema.TaggedError<BfitsUnreadable>()('BfitsUnreadable', { command: Command, issue: Schema.String }) {
  override get message() {
    return `the answer of bfits to ${this.command} could not be read, and it was stopped: ${this.issue}`
  }
}

export class BfitsRefused extends Schema.TaggedError<BfitsRefused>()('BfitsRefused', { command: Command, error: Refusal.fields.error, reason: Schema.String }) {
  override get message() {
    return `bfits refused ${this.command}: ${this.error}, ${this.reason}`
  }
}

export class PictureUnread extends Schema.TaggedError<PictureUnread>()('PictureUnread', { command: Command, reason: Schema.String }) {
  override get message() {
    return `the picture bfits drew for ${this.command} could not be read: ${this.reason}`
  }
}

export const BfitsFailure = Schema.Union([BfitsNotStarted, BfitsEnded, BfitsSilent, BfitsUnreadable, BfitsRefused, PictureUnread])

export type BfitsFailure = typeof BfitsFailure.Type

export interface Livestack {
  readonly running: () => boolean
  readonly add: (path: string) => Effect.Effect<Added, BfitsFailure>
  readonly status: Effect.Effect<Status, BfitsFailure>
  readonly picture: (bin: number) => Effect.Effect<Drawn, BfitsFailure>
  readonly crop: (box: CropBox) => Effect.Effect<Drawn, BfitsFailure>
  readonly close: Effect.Effect<void>
}

export interface LivestackOptions {
  readonly settings: LiveStackSettings
  readonly preview: PreviewSettings
}

type Child = ChildProcessByStdio<Writable, Readable, null>

const reasonOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))

const start = ({ settings, preview }: LivestackOptions) =>
  Effect.callback<Child, BfitsNotStarted>(resume => {
    const child = spawn(
      settings.program,
      [
        'livestack',
        'serve',
        '--accumulate-bin',
        String(settings.accumulateBin),
        '--threads',
        String(settings.threads),
        '--max-rms',
        String(settings.maxRmsPixels),
        '--black-sigmas',
        String(preview.blackSigmas),
        '--target',
        String(preview.targetMedian),
      ],
      { stdio: ['pipe', 'pipe', 'inherit'] },
    )

    child.once('spawn', () => resume(Effect.succeed(child)))
    child.once('error', error => resume(Effect.fail(new BfitsNotStarted({ program: settings.program, reason: error.message }))))
  })

interface Waiting {
  readonly answered: (line: string) => void
  readonly ended: (ending: string) => void
}

function converse(child: Child, timeoutMs: number) {
  let waiting: Waiting | undefined
  let ending: string | undefined

  const ended = new Promise<void>(resolve => {
    child.once('close', (code, signal) => {
      ending = signal === null ? `exit code ${code}` : `signal ${signal}`
      waiting?.ended(ending)
      resolve()
    })
  })

  child.stdin.on('error', () => undefined)
  createInterface({ input: child.stdout }).on('line', line => waiting?.answered(line))

  const say = (command: Command, fields: Readonly<Record<string, string | number>>) =>
    Effect.callback<string, BfitsEnded | BfitsSilent>(resume => {
      if (ending !== undefined) return resume(Effect.fail(new BfitsEnded({ command, ending })))

      const settle = (outcome: Effect.Effect<string, BfitsEnded | BfitsSilent>) => {
        clearTimeout(timer)
        waiting = undefined
        resume(outcome)
      }
      const timer = setTimeout(() => {
        child.kill('SIGKILL')
        settle(Effect.fail(new BfitsSilent({ command, seconds: timeoutMs / 1000 })))
      }, timeoutMs)

      waiting = {
        answered: line => settle(Effect.succeed(line)),
        ended: how => settle(Effect.fail(new BfitsEnded({ command, ending: how }))),
      }
      child.stdin.write(`${JSON.stringify({ cmd: command, ...fields })}\n`)
    })

  const stop = Effect.promise(async () => {
    if (ending !== undefined) return

    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs)

    child.stdin.end(`${JSON.stringify({ cmd: 'quit' })}\n`)
    await ended
    clearTimeout(timer)
  })

  return { say, stop, running: () => ending === undefined && !child.killed, kill: Effect.sync(() => child.kill('SIGKILL')) }
}

export const openLivestack = (options: LivestackOptions): Effect.Effect<Livestack, BfitsFailure> =>
  Effect.gen(function* () {
    const oneAtATime = yield* Semaphore.make(1)
    const folder = yield* Effect.tryPromise({
      try: () => mkdtemp(join(tmpdir(), 'vela-stack-')),
      catch: cause => new BfitsNotStarted({ program: options.settings.program, reason: `no folder for its pictures: ${reasonOf(cause)}` }),
    })
    const removed = (path: string) => Effect.promise(() => rm(path, { recursive: true, force: true }).catch((cause: unknown) => console.error(`vela: could not remove ${path}: ${reasonOf(cause)}`)))
    const { say, stop, running, kill } = converse(yield* start(options).pipe(Effect.tapError(() => removed(folder))), options.settings.requestTimeoutSeconds * 1000)

    const ask = <Answer extends { readonly ok: true }>(command: Command, answer: Schema.ConstraintDecoder<Answer>, fields: Readonly<Record<string, string | number>> = {}) => {
      const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Union([answer, Refusal])))

      return say(command, fields).pipe(
        Effect.flatMap(line =>
          decode(line).pipe(
            Effect.catchTag('SchemaError', error => Effect.andThen(kill, Effect.fail(new BfitsUnreadable({ command, issue: error.message })))),
          ),
        ),
        Effect.flatMap(said => (said.ok ? Effect.succeed(said) : Effect.fail(new BfitsRefused({ command, error: said.error, reason: said.message })))),
        Effect.uninterruptible,
        oneAtATime.withPermits(1),
      )
    }

    const draw = (command: 'picture' | 'crop', fields: Readonly<Record<string, number>>) => {
      const out = join(folder, `${randomUUID()}.png`)

      return ask(command, drawnTo(command, out), { out, ...fields }).pipe(
        Effect.flatMap(({ frames }) => Effect.tryPromise({ try: () => readFile(out), catch: cause => new PictureUnread({ command, reason: reasonOf(cause) }) }).pipe(Effect.map(png => ({ png, frames })))),
        Effect.ensuring(removed(out)),
      )
    }

    const close = stop.pipe(Effect.andThen(removed(folder)), Effect.uninterruptible)
    const status = ask('status', Status)

    yield* status.pipe(Effect.tapError(() => close))

    const livestack: Livestack = {
      running,
      add: path => ask('add', Added, { path }),
      status,
      picture: bin => draw('picture', { bin }),
      crop: ({ x, y, width, height }) => draw('crop', { x, y, width, height }),
      close,
    }

    return livestack
  }).pipe(Effect.uninterruptible)
