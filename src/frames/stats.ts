import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { Effect, Schema } from 'effect'
import { SkyPosition } from '../../state/entries.ts'
import type { Analysis, AnalyzeFailure } from './bfits.ts'
import type { HeaderValue } from './fits.ts'
import { readFrameHeader, type HeaderUnreadable } from './header.ts'
import { reasonOf } from './reason.ts'

const run = promisify(execFile)

export interface StarSettings {
  readonly program: string
  readonly catalog?: string
  readonly solveRadiusDegrees: number
  readonly analyseSnr: number
  readonly listLimit: number
}

const Pair = Schema.Tuple([Schema.Number, Schema.Number])

export const PlateSolution = Schema.Struct({ centre: SkyPosition, referencePixel: Pair, matrix: Schema.Tuple([Pair, Pair]) })

export type PlateSolution = typeof PlateSolution.Type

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

export function readSolution(ini: string): PlateSolution | null {
  const values = new Map(ini.split(/\r?\n/).flatMap(line => {
    const at = line.indexOf('=')

    return at < 0 ? [] : [[line.slice(0, at).trim(), line.slice(at + 1).trim()] as const]
  }))
  const numbers = ['CRVAL1', 'CRVAL2', 'CRPIX1', 'CRPIX2', 'CD1_1', 'CD1_2', 'CD2_1', 'CD2_2'].map(key => Number(values.get(key)))
  const [raDegrees = NaN, decDegrees = NaN, x = NaN, y = NaN, a = NaN, b = NaN, c = NaN, d = NaN] = numbers

  if (values.get('PLTSOLVD') !== 'T' || !numbers.every(Number.isFinite)) return null

  return { centre: { raDegrees, decDegrees }, referencePixel: [x, y], matrix: [[a, b], [c, d]] }
}

export function fieldHeightDegrees(header: ReadonlyMap<string, HeaderValue>, rows: number): number | undefined {
  const number = (key: string) => Number(header.get(key))
  const focalLength = number('FOCALLEN')
  if (!(focalLength > 0)) return undefined
  const millimetres = (rows * (header.has('YPIXSZ') ? number('YPIXSZ') : number('XPIXSZ'))) / 1000
  const degrees = (2 * Math.atan(millimetres / 2 / focalLength) * 180) / Math.PI

  return Number.isFinite(degrees) && degrees > 0 ? degrees : undefined
}

export type Solve = (program: string, catalog: string, path: string, near: SkyPosition, radiusDegrees: number, fieldDegrees: number | undefined) => Promise<string>

export async function solveFrame(program: string, catalog: string, path: string, near: SkyPosition, radiusDegrees: number, fieldDegrees: number | undefined): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'vela-solve-'))
  const base = join(directory, 'solved')

  try {
    await run(program, ['-f', path, '-o', base, '-ra', String(near.raDegrees / 15), '-spd', String(near.decDegrees + 90), '-r', String(radiusDegrees), '-fov', fieldDegrees === undefined ? '0' : fieldDegrees.toFixed(3), '-d', catalog])

    return await readFile(`${base}.ini`, 'utf8')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

export class SolveFailed extends Schema.TaggedError<SolveFailed>()('SolveFailed', { path: Schema.String, reason: Schema.String }) {
  override get message() {
    return `ASTAP could not solve ${this.path}: ${this.reason}`
  }
}

export interface FrameStatsOptions {
  readonly stars: Pick<StarSettings, 'program' | 'catalog' | 'solveRadiusDegrees'> | undefined
  readonly analyze: (path: string) => Effect.Effect<Analysis, AnalyzeFailure>
  readonly solve: Solve
  readonly unsolved: (error: SolveFailed) => void
}

export function makeFrameStats({ stars, analyze, solve, unsolved }: FrameStatsOptions) {
  const solutionOf = Effect.fnUntraced(function* (path: string) {
    if (stars?.catalog === undefined) return null

    const { program, catalog, solveRadiusDegrees } = stars
    const header = yield* readFrameHeader(path)
    const near = pointingOf(header)

    if (!isLight(header) || near === undefined) return null

    return yield* Effect.tryPromise({
      try: () => solve(program, catalog, path, near, solveRadiusDegrees, fieldHeightDegrees(header, Number(header.get('NAXIS2')))),
      catch: cause => new SolveFailed({ path, reason: reasonOf(cause) }),
    }).pipe(
      Effect.map(readSolution),
      Effect.catchTag('SolveFailed', error => Effect.as(Effect.sync(() => unsolved(error)), null)),
    )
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
