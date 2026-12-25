import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Effect } from 'effect'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { syntheticFits } from '../testing/fits.ts'
import { BfitsFailed } from './bfits.ts'
import { PositionNotFound, SolveFailed, type FrameToSolve, type PlateSolution, type Solve } from './solve.ts'
import { arcsecPerPixel, fieldHeightDegrees, makeFrameStats, readStarList, saveStats, statsName } from './stats.ts'

let directory = ''

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'vela-stats-'))
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

const light = { stars: 2, hfdPixels: 2.8, arcsecPerPixel: 1.94, elongation: 1.04, shapedStars: 1, sky: 500, noise: 8.9 }
const dark = { stars: null, hfdPixels: null, arcsecPerPixel: null, elongation: null, shapedStars: 0, sky: 500, noise: 0 }
const centre = { raDegrees: 23.45928974921922, decDegrees: 30.648188779510235 }
const solution: PlateSolution = {
  centre,
  referencePixel: [3124.5, 2088.5],
  matrix: [
    [1.786e-4, 5.052e-4],
    [-5.051e-4, 1.784e-4],
  ],
}
const pointing = { RA: 23.45079, DEC: 30.64996 }

function solving(answer: ReturnType<Solve> = Effect.succeed(solution)) {
  const asked: FrameToSolve[] = []
  const solve: Solve = frame => Effect.suspend(() => (asked.push(frame), answer))

  return { asked, solve }
}

async function kept(name: string, extra: Readonly<Record<string, string | number>>) {
  const path = join(directory, name)

  await writeFile(path, syntheticFits({ width: 40, height: 40, pixel: () => 500, extra }))

  return path
}

const ignored = () => undefined

describe('frame statistics', () => {
  it("reads ASTAP's star list", () => {
    expect(readStarList('x,y,hfd,snr,flux,ra[0..360],dec[0..360]\n4146.1434,21.7917,2.4314,94,27483\n2300.4505,24.3992,2.7267,174,64364\n')).toEqual([
      { x: 4146.1434, y: 21.7917, hfd: 2.4314, snr: 94, flux: 27483 },
      { x: 2300.4505, y: 24.3992, hfd: 2.7267, snr: 174, flux: 64364 },
    ])
    expect(readStarList('')).toEqual([])
  })

  it('gives the plate scale from SCALE, or from the pixel size and focal length', () => {
    expect(arcsecPerPixel(new Map([['SCALE', 1.94]]))).toBe(1.94)
    expect(arcsecPerPixel(new Map([['XPIXSZ', 3.76], ['FOCALLEN', 400]]))).toBe(1.939)
    expect(arcsecPerPixel(new Map())).toBeNull()
  })

  it("adds a light frame's plate solution, found near the pointing in its header, to what bfits measured", async () => {
    const path = await kept('light.fits', { IMAGETYP: 'Light Frame', ...pointing, YPIXSZ: 3.76, FOCALLEN: 400 })
    const { asked, solve } = solving()

    expect(await Effect.runPromise(makeFrameStats({ analyze: () => Effect.succeed(light), solve, unsolved: ignored })(path))).toEqual({
      ...light,
      centre,
      solution,
    })
    expect(asked).toEqual([{ path, near: { raDegrees: 23.45079, decDegrees: 30.64996 }, fieldDegrees: expect.closeTo(0.022, 3) }])
  })

  it('does not solve a dark, a frame with no pointing, or any frame without a way to solve', async () => {
    const { asked, solve } = solving()
    const unpointed = await kept('unpointed.fits', { IMAGETYP: 'Light Frame' })
    const covered = await kept('dark.fits', { IMAGETYP: 'Dark Frame', ...pointing })
    const pointed = await kept('pointed.fits', { IMAGETYP: 'Light Frame', ...pointing })

    expect(await Effect.runPromise(makeFrameStats({ analyze: () => Effect.succeed(light), solve, unsolved: ignored })(unpointed))).toEqual({ ...light, centre: null, solution: null })
    expect(await Effect.runPromise(makeFrameStats({ analyze: () => Effect.succeed(dark), solve, unsolved: ignored })(covered))).toEqual({ ...dark, centre: null, solution: null })

    expect(await Effect.runPromise(makeFrameStats({ analyze: () => Effect.succeed(light), solve: undefined, unsolved: ignored })(pointed))).toEqual({ ...light, centre: null, solution: null })
    expect(asked).toEqual([])
  })

  it('reads only the header of a frame it solves', async () => {
    const path = join(directory, 'header-only.fits')
    const whole = syntheticFits({ width: 40, height: 40, pixel: () => 500, extra: { IMAGETYP: 'Light Frame', ...pointing } })
    const { asked, solve } = solving()

    await writeFile(path, whole.subarray(0, 2880))

    expect((await Effect.runPromise(makeFrameStats({ analyze: () => Effect.succeed(light), solve, unsolved: ignored })(path))).centre).not.toBeNull()
    expect(asked).toHaveLength(1)
  })

  it.each([
    ['a solve that fails', new SolveFailed({ path: 'a.fits', reason: 'no catalogue' })],
    ['a frame with no position found', new PositionNotFound({ path: 'a.fits', reason: 'tooFewStars' })],
  ])('reports %s, and keeps what bfits measured', async (_, failure) => {
    const path = await kept('failing.fits', { IMAGETYP: 'Light Frame', ...pointing })
    const { solve } = solving(Effect.fail(failure))
    const unsolved: unknown[] = []

    expect(await Effect.runPromise(makeFrameStats({ analyze: () => Effect.succeed(light), solve, unsolved: failed => void unsolved.push(failed) })(path))).toEqual({ ...light, centre: null, solution: null })
    expect(unsolved).toEqual([failure])
  })

  it('fails with the reason when bfits cannot measure the frame or its header has no end, and does not solve it', async () => {
    const path = await kept('unmeasured.fits', { IMAGETYP: 'Light Frame', ...pointing })
    const endless = join(directory, 'endless.fits')
    const { asked, solve } = solving()
    const failure = new BfitsFailed({ program: 'bfits', command: 'analyze', path, reason: 'not a FITS file' })

    await writeFile(endless, Buffer.from('SIMPLE  =                    T'.padEnd(2880, ' ')))

    expect(await Effect.runPromise(Effect.flip(makeFrameStats({ analyze: () => Effect.fail(failure), solve, unsolved: ignored })(path)))).toBe(failure)
    expect(await Effect.runPromise(Effect.flip(makeFrameStats({ analyze: () => Effect.succeed(light), solve, unsolved: ignored })(endless)))).toMatchObject({ _tag: 'HeaderUnreadable', path: endless, reason: 'FITS header has no END card' })
    expect(asked).toEqual([])
  })

  it('saves the statistics next to the frame', async () => {
    const path = join(directory, 'a_001.fits')
    const stats = { centre: null, solution: null, stars: 1, hfdPixels: 2, arcsecPerPixel: null, elongation: 1.04, shapedStars: 1, sky: 3, noise: 4 }

    await Effect.runPromise(saveStats(path, stats))

    expect(JSON.parse(await readFile(statsName(path), 'utf8'))).toEqual(stats)
  })

  it('gives the height of the field from the pixel size, the rows and the focal length', () => {
    expect(fieldHeightDegrees(new Map([['YPIXSZ', 3.76], ['FOCALLEN', 400]]), 4176)?.toFixed(3)).toBe('2.249')
    expect(fieldHeightDegrees(new Map([['XPIXSZ', 3.76], ['FOCALLEN', 400]]), 4176)?.toFixed(3)).toBe('2.249')
    expect(fieldHeightDegrees(new Map([['XPIXSZ', 3.76]]), 4176)).toBeUndefined()
    expect(fieldHeightDegrees(new Map([['XPIXSZ', 3.76], ['FOCALLEN', 0]]), 4176)).toBeUndefined()
  })
})
