import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Effect } from 'effect'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { decodeConfig } from '../config.ts'
import { decodePng } from '../testing/png.ts'
import { starField } from '../testing/stars.ts'
import { makeAnalyze, makeDrawPreview } from './bfits.ts'
import { makePreviews } from './library.ts'
import { makePreviewRgb } from './preview.ts'
import { BfitsSettings } from './settings.ts'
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
  const measure = makeFrameStats({ stars: undefined, analyze: makeAnalyze(settings), solve: () => Promise.resolve(''), unsolved: () => undefined })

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
