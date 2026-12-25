import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Effect } from 'effect'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AnalysisUnreadable, BfitsFailed } from './bfits.ts'
import { HeaderUnreadable } from './header.ts'
import { makeMeasureAndStack, type MeasureAndStackOptions } from './kept.ts'
import { statsName, type FrameStats } from './stats.ts'

const frame = { night: '2026-11-15', file: 'light_001.fits', sequence: 'M-33_light' }
const stats: FrameStats = { centre: null, solution: null, stars: 2, hfdPixels: 2.8, arcsecPerPixel: 1.94, elongation: 1.04, shapedStars: 1, sky: 500, noise: 8.9 }

let keepDir = ''

beforeEach(async () => {
  keepDir = await mkdtemp(join(tmpdir(), 'vela-kept-'))
})

afterEach(async () => {
  await rm(keepDir, { recursive: true, force: true })
})

async function take(measure: MeasureAndStackOptions['measure']) {
  const happened: string[] = []
  const reports: string[] = []

  await Effect.runPromise(
    makeMeasureAndStack({
      keepDir,
      measure,
      measured: ({ file }, { stars }) => void happened.push(`measured ${file}: ${stars} stars`),
      stack: ({ file, sequence }) => Effect.sync(() => void happened.push(`stacked ${file} into ${sequence}`)),
      report: line => void reports.push(line),
    })(frame),
  )

  return { happened, reports }
}

describe('a kept frame', () => {
  it('is measured, its statistics saved, and then stacked', async () => {
    await mkdir(join(keepDir, frame.night))

    expect(await take(() => Effect.succeed(stats))).toEqual({ happened: ['measured light_001.fits: 2 stars', 'stacked light_001.fits into M-33_light'], reports: [] })
    expect(JSON.parse(await readFile(statsName(join(keepDir, frame.night, frame.file)), 'utf8'))).toEqual(stats)
  })

  it.each([
    new BfitsFailed({ program: 'bfits', command: 'analyze', path: frame.file, reason: 'exit code 1' }),
    new AnalysisUnreadable({ path: frame.file, issue: 'no sky' }),
    new HeaderUnreadable({ path: frame.file, reason: 'FITS header has no END card' }),
  ])('is still stacked when measuring it fails with $_tag, and the failure is reported', async failure => {
    expect(await take(() => Effect.fail(failure))).toEqual({ happened: ['stacked light_001.fits into M-33_light'], reports: [failure.message] })
  })

  it('is still stacked when its statistics cannot be saved, and the failure is reported', async () => {
    expect(await take(() => Effect.succeed(stats))).toEqual({
      happened: ['stacked light_001.fits into M-33_light'],
      reports: [expect.stringMatching(/^the statistics of .*light_001\.fits could not be saved: ENOENT/)],
    })
  })
})
