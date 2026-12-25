import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Effect } from 'effect'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { decodeConfig } from '../config.ts'
import { toSky } from '../stack/tan.ts'
import { decodePng } from '../testing/png.ts'
import { writeStarCatalogue } from '../testing/star-catalogue.ts'
import { starField, starsOf } from '../testing/stars.ts'
import { makeAnalyze, makeDrawPreview } from './bfits.ts'
import { makePreviews } from './library.ts'
import { makePreviewRgb } from './preview.ts'
import { BfitsSettings } from './settings.ts'
import { makeSolve, type PlateSolution, type SolveFailure } from './solve.ts'
import { makeFrameStats } from './stats.ts'

const settings = decodeConfig(BfitsSettings, {})
const installed = spawnSync(settings.program, ['--version']).status === 0
const night = '2026-11-15'
const field = { width: 640, height: 480, shift: { x: 0, y: 0 }, seed: 1 }

let folder = ''

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'vela-bfits-test-'))
  await mkdir(join(folder, 'tmp'))
  await mkdir(join(folder, night))
  vi.stubEnv('TMPDIR', join(folder, 'tmp'))
})

afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(folder, { recursive: true, force: true })
})

async function keep(file: string, bytes: Buffer) {
  const path = join(folder, night, file)

  await writeFile(path, bytes)
  await writeFile(`${path}.json`, JSON.stringify({ bytes: bytes.length, keptAt: '2026-11-16T03:00:00.000Z' }))

  return path
}

describe.skipIf(!installed)('kept frames with the installed bfits', () => {
  const measure = makeFrameStats({ analyze: makeAnalyze(settings), solve: undefined, unsolved: () => undefined })

  it('counts and sizes the stars of a light frame, and measures its sky and noise', async () => {
    const stats = await Effect.runPromise(measure(await keep('light_001.fits', starField({ ...field, imageType: 'Light Frame' }))))

    expect(stats).toMatchObject({ centre: null, solution: null, arcsecPerPixel: null, sky: 500 })
    expect(stats.stars).toBeGreaterThan(70)
    expect(stats.stars).toBeLessThanOrEqual(80)
    expect(stats.shapedStars).toBe(stats.stars)
    expect(stats.hfdPixels).toBeCloseTo(3.9, 0)
    expect(stats.elongation).toBeCloseTo(1, 1)
    expect(stats.noise).toBeGreaterThan(7)
    expect(stats.noise).toBeLessThan(10)
  })

  it('gives no star measurements for a dark, and still its sky and noise', async () => {
    const stats = await Effect.runPromise(measure(await keep('dark_001.fits', starField({ ...field, imageType: 'Dark Frame' }))))

    expect(stats).toEqual({ centre: null, solution: null, stars: null, hfdPixels: null, arcsecPerPixel: null, elongation: null, shapedStars: 0, sky: 500, noise: stats.noise })
    expect(stats.noise).toBeGreaterThan(7)
  })

  it('says why a file that is not a picture was not measured', async () => {
    const error = await Effect.runPromise(Effect.flip(measure(await keep('broken_001.fits', Buffer.from('not a picture')))))

    expect(error).toMatchObject({ _tag: 'BfitsFailed', command: 'analyze' })
    expect(error.message).toContain('not a FITS file')
  })

  it.each([1, 2, 3])('saves at bin %i the preview Vela draws itself, beside the frame, and leaves no temporary folder', async bin => {
    const preview = { bin, blackSigmas: 2.8, targetMedian: 0.25 }
    const bytes = starField({ ...field, imageType: 'Light Frame' })
    const path = await keep('light_001.fits', bytes)
    const png = await makePreviews(folder, makeDrawPreview(settings, preview)).get(night, 'light_001.fits')
    const { width, height, rgb } = makePreviewRgb(bytes, preview)
    const drawn = decodePng(png ?? Buffer.alloc(0))

    expect([drawn.width, drawn.height]).toEqual([width, height])
    expect(Buffer.compare(drawn.rgb, rgb)).toBe(0)
    expect(await readFile(`${path}.png`)).toEqual(png)
    expect(await readFile(path)).toEqual(bytes)
    expect((await readdir(join(folder, night))).sort()).toEqual(['light_001.fits', 'light_001.fits.json', 'light_001.fits.png'])
    expect(await readdir(join(folder, 'tmp'))).toEqual([])
  })
})

describe.skipIf(!installed)('solving with the installed bfits and a made-up star catalogue', () => {
  const arcsecPerPixel = 30
  const turn = (25 * Math.PI) / 180
  const scale = arcsecPerPixel / 3600
  const truth: PlateSolution = {
    centre: { raDegrees: 150, decDegrees: -20 },
    referencePixel: [(field.width + 1) / 2, (field.height + 1) / 2],
    matrix: [
      [-scale * Math.cos(turn), scale * Math.sin(turn)],
      [scale * Math.sin(turn), scale * Math.cos(turn)],
    ],
  }
  const optics = { XPIXSZ: 30, YPIXSZ: 30, FOCALLEN: 206.265 }
  const pointing = { RA: 150.4, DEC: -20.3 }
  const separation = (a: PlateSolution['centre'], b: PlateSolution['centre']) => Math.hypot((a.raDegrees - b.raDegrees) * Math.cos((b.decDegrees * Math.PI) / 180), a.decDegrees - b.decDegrees) * 3600

  async function solving(catalogStars: 'field' | 'missing') {
    const catalog = join(folder, 'catalogue')
    const failures: SolveFailure[] = []

    if (catalogStars === 'field') {
      await writeStarCatalogue(catalog, starsOf(field).map(({ x, y, peak }) => ({ ...toSky(truth, { x: x + 1, y: y + 1 }), magnitude: 12 - 2.5 * Math.log10(peak / 4000) })))
    }

    return { failures, measure: makeFrameStats({ analyze: makeAnalyze(settings), solve: makeSolve(settings, { catalog, solveRadiusDegrees: 2 }), unsolved: failure => void failures.push(failure) }) }
  }

  it('finds where a light frame points, as the linear solution the rest of Vela reads, and writes nothing', async () => {
    const { failures, measure } = await solving('field')
    const path = await keep('light_001.fits', starField({ ...field, imageType: 'Light Frame', extra: { ...pointing, ...optics } }))
    const { centre, solution } = await Effect.runPromise(measure(path))

    expect(failures).toEqual([])
    expect(solution).not.toBeNull()

    const solved = solution ?? truth

    expect(solution?.centre).toEqual(centre)
    for (const pixel of [{ x: 1, y: 1 }, { x: field.width, y: 1 }, { x: 320.5, y: 240.5 }, { x: 1, y: field.height }, { x: field.width, y: field.height }]) {
      expect(separation(toSky(solved, pixel), toSky(truth, pixel))).toBeLessThan(arcsecPerPixel / 2)
    }
    expect((await readdir(join(folder, night))).sort()).toEqual(['light_001.fits', 'light_001.fits.json'])
    expect(await readdir(join(folder, 'tmp'))).toEqual([])
  })

  it('keeps the measurements of a frame that points outside the search radius, and of one it has no catalogue for', async () => {
    const elsewhere = await keep('light_002.fits', starField({ ...field, imageType: 'Light Frame', extra: { RA: 40, DEC: 50, ...optics } }))
    const found = await solving('field')
    const stats = await Effect.runPromise(found.measure(elsewhere))

    expect(stats).toMatchObject({ centre: null, solution: null, sky: 500 })
    expect(found.failures).toMatchObject([{ _tag: 'PositionNotFound', path: elsewhere, reason: 'noMatch' }])

    await rm(join(folder, 'catalogue'), { recursive: true })

    const missing = await solving('missing')

    expect(await Effect.runPromise(missing.measure(elsewhere))).toEqual(stats)
    expect(missing.failures).toMatchObject([{ _tag: 'SolveFailed', path: elsewhere, reason: 'bfits: the --catalog folder does not exist' }])
  })
})
