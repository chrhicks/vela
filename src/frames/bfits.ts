import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Effect, Schema } from 'effect'
import type { PreviewSettings } from './preview.ts'
import { reasonOf } from './reason.ts'
import type { BfitsSettings } from './settings.ts'

const Command = Schema.Literals(['analyze', 'preview', 'solve'])

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

export const Analysis = Schema.Struct({
  stars: Schema.NullOr(Count),
  hfdPixels: Schema.NullOr(Schema.Finite),
  arcsecPerPixel: Schema.NullOr(Schema.Finite),
  elongation: Schema.NullOr(Schema.Finite),
  shapedStars: Count,
  sky: Schema.Finite,
  noise: Schema.Finite,
})

export type Analysis = typeof Analysis.Type

export class BfitsFailed extends Schema.TaggedError<BfitsFailed>()('BfitsFailed', { program: Schema.String, command: Command, path: Schema.String, reason: Schema.String }) {
  override get message() {
    return `${this.program} ${this.command} failed for ${this.path}: ${this.reason}`
  }
}

export class AnalysisUnreadable extends Schema.TaggedError<AnalysisUnreadable>()('AnalysisUnreadable', { path: Schema.String, issue: Schema.String }) {
  override get message() {
    return `what bfits measured in ${this.path} could not be read: ${this.issue}`
  }
}

export class PreviewUnread extends Schema.TaggedError<PreviewUnread>()('PreviewUnread', { path: Schema.String, reason: Schema.String }) {
  override get message() {
    return `the preview bfits drew of ${this.path} could not be read: ${this.reason}`
  }
}

export type AnalyzeFailure = BfitsFailed | AnalysisUnreadable

export type PreviewFailure = BfitsFailed | PreviewUnread

export interface BfitsRun {
  readonly program: string
  readonly command: typeof Command.Type
  readonly path: string
  readonly options: ReadonlyArray<string>
  readonly answerExitCodes?: ReadonlyArray<number>
}

export type RunBfits = (run: BfitsRun) => Effect.Effect<string, BfitsFailed>

export const runBfits: RunBfits = ({ program, command, path, options, answerExitCodes = [] }) =>
  Effect.callback((resume, signal) => {
    execFile(program, [command, path, ...options], { signal }, (error, stdout, stderr) =>
      resume(error === null || answerExitCodes.some(code => code === error.code) ? Effect.succeed(stdout) : Effect.fail(new BfitsFailed({ program, command, path, reason: stderr.trim() || error.message }))),
    )
  })

const decodeAnalysis = Schema.decodeUnknownEffect(Schema.fromJsonString(Analysis))

export function makeAnalyze(settings: BfitsSettings, run: RunBfits = runBfits) {
  const options = [
    '--snr',
    String(settings.snr),
    '--shape-snr',
    String(settings.shapeSnr),
    '--max-shaped',
    String(settings.maxShaped),
    '--saturation',
    String(settings.saturation),
    '--threads',
    String(settings.threads),
  ]

  return (path: string): Effect.Effect<Analysis, AnalyzeFailure> =>
    run({ program: settings.program, command: 'analyze', path, options }).pipe(
      Effect.flatMap(decodeAnalysis),
      Effect.catchTag('SchemaError', error => Effect.fail(new AnalysisUnreadable({ path, issue: error.message }))),
    )
}

export function makeDrawPreview(settings: Pick<BfitsSettings, 'program' | 'threads'>, preview: PreviewSettings, run: RunBfits = runBfits) {
  const options = ['--bin', String(preview.bin), '--black-sigmas', String(preview.blackSigmas), '--target', String(preview.targetMedian), '--threads', String(settings.threads)]

  return (path: string): Effect.Effect<Buffer, PreviewFailure> => {
    const unread = (cause: unknown) => new PreviewUnread({ path, reason: reasonOf(cause) })

    return Effect.acquireUseRelease(
      Effect.tryPromise({ try: () => mkdtemp(join(tmpdir(), 'vela-preview-')), catch: unread }),
      directory => {
        const out = join(directory, 'preview.png')

        return run({ program: settings.program, command: 'preview', path, options: ['--out', out, ...options] }).pipe(Effect.andThen(Effect.tryPromise({ try: () => readFile(out), catch: unread })))
      },
      directory => Effect.promise(() => rm(directory, { recursive: true, force: true })),
    )
  }
}
