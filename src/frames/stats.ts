import { rename, writeFile } from 'node:fs/promises'
import { Effect, Schema } from 'effect'
import type { SkyPosition } from '../../state/entries.ts'
import type { Analysis, AnalyzeFailure } from './bfits.ts'
import type { HeaderValue } from './fits.ts'
import { readFrameHeader, type HeaderUnreadable } from './header.ts'
import { reasonOf } from './reason.ts'
import type { PlateSolution, Solve, SolveFailure } from './solve.ts'

export interface StarSettings {
  readonly program?: string
  readonly catalog?: string
  readonly solveRadiusDegrees: number
  readonly analyseSnr: number
  readonly listLimit: number
}

export interface FrameStats extends Analysis {
  readonly centre: SkyPosition | null
  readonly solution: PlateSolution | null
}

export const statsName = (file: string) => `${file}.stats.json`

export interface ListedStar {
  readonly x: number
  readonly y: number
  readonly hfd: number
  readonly snr: number
  readonly flux: number
}

export function readStarList(csv: string): ReadonlyArray<ListedStar> {
  return csv
    .trim()
    .split('\n')
    .slice(1)
    .map(line => line.split(',').map(Number))
    .filter(values => values.length >= 5 && values.slice(0, 5).every(Number.isFinite))
    .map(([x, y, hfd, snr, flux]) => ({ x: x!, y: y!, hfd: hfd!, snr: snr!, flux: flux! }))
}

export function arcsecPerPixel(header: ReadonlyMap<string, HeaderValue>): number | null {
  const number = (key: string) => Number(header.get(key))
  const binning = header.has('XBINNING') ? number('XBINNING') : 1
  const scale = header.has('SCALE') ? number('SCALE') : ((number('XPIXSZ') * binning) / number('FOCALLEN')) * 206.265

  return Number.isFinite(scale) && scale > 0 ? Math.round(scale * 1000) / 1000 : null
}

export const isLight = (header: ReadonlyMap<string, HeaderValue>) => /light/i.test(String(header.get('IMAGETYP') ?? 'Light'))

export const pointingOf = (header: ReadonlyMap<string, HeaderValue>): SkyPosition | undefined => {
  const ra = header.get('RA')
  const dec = header.get('DEC')

  return typeof ra === 'number' && typeof dec === 'number' ? { raDegrees: ra, decDegrees: dec } : undefined
}

export function fieldHeightDegrees(header: ReadonlyMap<string, HeaderValue>, rows: number): number | undefined {
  const number = (key: string) => Number(header.get(key))
  const focalLength = number('FOCALLEN')
  if (!(focalLength > 0)) return undefined
  const millimetres = (rows * (header.has('YPIXSZ') ? number('YPIXSZ') : number('XPIXSZ'))) / 1000
  const degrees = (2 * Math.atan(millimetres / 2 / focalLength) * 180) / Math.PI

  return Number.isFinite(degrees) && degrees > 0 ? degrees : undefined
}

export interface FrameStatsOptions {
  readonly analyze: (path: string) => Effect.Effect<Analysis, AnalyzeFailure>
  readonly solve: Solve | undefined
  readonly unsolved: (failure: SolveFailure) => void
}

export function makeFrameStats({ analyze, solve, unsolved }: FrameStatsOptions) {
  const withoutSolution = (failure: SolveFailure) => Effect.as(Effect.sync(() => unsolved(failure)), null)

  const solutionOf = Effect.fnUntraced(function* (path: string) {
    if (solve === undefined) return null

    const header = yield* readFrameHeader(path)
    const near = pointingOf(header)

    if (!isLight(header) || near === undefined) return null

    return yield* solve({ path, near, fieldDegrees: fieldHeightDegrees(header, Number(header.get('NAXIS2'))) }).pipe(Effect.catchTags({ SolveFailed: withoutSolution, PositionNotFound: withoutSolution }))
  })

  return Effect.fnUntraced(function* (path: string): Effect.fn.Return<FrameStats, AnalyzeFailure | HeaderUnreadable> {
    const analysis = yield* analyze(path)
    const solution = yield* solutionOf(path)

    return { centre: solution?.centre ?? null, solution, ...analysis }
  })
}

export class StatsUnsaved extends Schema.TaggedError<StatsUnsaved>()('StatsUnsaved', { path: Schema.String, reason: Schema.String }) {
  override get message() {
    return `the statistics of ${this.path} could not be saved: ${this.reason}`
  }
}

export const saveStats = (path: string, stats: FrameStats) =>
  Effect.tryPromise({
    try: async () => {
      const target = statsName(path)

      await writeFile(`${target}.part`, JSON.stringify(stats))
      await rename(`${target}.part`, target)
    },
    catch: cause => new StatsUnsaved({ path, reason: reasonOf(cause) }),
  })
