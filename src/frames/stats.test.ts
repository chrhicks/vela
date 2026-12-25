import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Effect } from 'effect'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { syntheticFits } from '../testing/fits.ts'
import { BfitsFailed } from './bfits.ts'
import { arcsecPerPixel, fieldHeightDegrees, makeFrameStats, readSolution, readStarList, saveStats, statsName, type Solve } from './stats.ts'

let directory = ''

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'vela-stats-'))
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

const stars = { program: 'astap_cli', catalog: '/catalog', solveRadiusDegrees: 2 }
const light = { stars: 2, hfdPixels: 2.8, arcsecPerPixel: 1.94, elongation: 1.04, shapedStars: 1, sky: 500, noise: 8.9 }
const dark = { stars: null, hfdPixels: null, arcsecPerPixel: null, elongation: null, shapedStars: 0, sky: 500, noise: 0 }
const solvedIni = 'PLTSOLVD=T\nCRVAL1= 2.3459289749219220E+001\nCRVAL2= 3.0648188779510235E+001\nCRPIX1= 3124.5\nCRPIX2= 2088.5\nCD1_1= 1.786e-4\nCD1_2= 5.052e-4\nCD2_1= -5.051e-4\nCD2_2= 1.784e-4\n'
const pointing = { RA: 23.45079, DEC: 30.64996 }

function solving(answer: () => Promise<string> = () => Promise.resolve(solvedIni)) {
  const asked: string[] = []
  const solve: Solve = (program, catalog, path, near, radiusDegrees, fieldDegrees) => {
    asked.push(`${program} ${catalog} ${path} ${near.raDegrees} ${near.decDegrees} ${radiusDegrees} ${fieldDegrees?.toFixed(3)}`)

    return answer()
  }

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
    const centre = { raDegrees: 23.45928974921922, decDegrees: 30.648188779510235 }

    expect(await Effect.runPromise(makeFrameStats({ stars, analyze: () => Effect.succeed(light), solve, unsolved: ignored })(path))).toEqual({
      ...light,
      centre,
      solution: { centre, referencePixel: [3124.5, 2088.5], matrix: [[1.786e-4, 5.052e-4], [-5.051e-4, 1.784e-4]] },
    })
    expect(asked).toEqual([`astap_cli /catalog ${path} 23.45079 30.64996 2 0.022`])
  })

  it('does not solve a dark, a frame with no pointing, or any frame without a star database', async () => {
    const { asked, solve } = solving()
    const unpointed = await kept('unpointed.fits', { IMAGETYP: 'Light Frame' })
    const covered = await kept('dark.fits', { IMAGETYP: 'Dark Frame', ...pointing })
    const pointed = await kept('pointed.fits', { IMAGETYP: 'Light Frame', ...pointing })
    const { catalog: _, ...withoutCatalog } = stars

    expect(await Effect.runPromise(makeFrameStats({ stars, analyze: () => Effect.succeed(light), solve, unsolved: ignored })(unpointed))).toEqual({ ...light, centre: null, solution: null })
    expect(await Effect.runPromise(makeFrameStats({ stars, analyze: () => Effect.succeed(dark), solve, unsolved: ignored })(covered))).toEqual({ ...dark, centre: null, solution: null })

    for (const without of [undefined, withoutCatalog]) {
      expect(await Effect.runPromise(makeFrameStats({ stars: without, analyze: () => Effect.succeed(light), solve, unsolved: ignored })(pointed))).toEqual({ ...light, centre: null, solution: null })
    }

    expect(asked).toEqual([])
  })

  it('reads only the header of a frame it solves', async () => {
    const path = join(directory, 'header-only.fits')
    const whole = syntheticFits({ width: 40, height: 40, pixel: () => 500, extra: { IMAGETYP: 'Light Frame', ...pointing } })
    const { asked, solve } = solving()

    await writeFile(path, whole.subarray(0, 2880))

    expect((await Effect.runPromise(makeFrameStats({ stars, analyze: () => Effect.succeed(light), solve, unsolved: ignored })(path))).centre).not.toBeNull()
    expect(asked).toHaveLength(1)
  })

  it('reports an ASTAP run that fails, and keeps what bfits measured', async () => {
    const path = await kept('failing.fits', { IMAGETYP: 'Light Frame', ...pointing })
    const { solve } = solving(() => Promise.reject(new Error('no catalog')))
    const unsolved: string[] = []

    expect(await Effect.runPromise(makeFrameStats({ stars, analyze: () => Effect.succeed(light), solve, unsolved: error => void unsolved.push(error.message) })(path))).toEqual({ ...light, centre: null, solution: null })
    expect(unsolved).toEqual([`ASTAP could not solve ${path}: no catalog`])
  })

  it('fails with the reason when bfits cannot measure the frame or its header has no end, and does not solve it', async () => {
    const path = await kept('unmeasured.fits', { IMAGETYP: 'Light Frame', ...pointing })
    const endless = join(directory, 'endless.fits')
    const { asked, solve } = solving()
    const failure = new BfitsFailed({ program: 'bfits', command: 'analyze', path, reason: 'not a FITS file' })

    await writeFile(endless, Buffer.from('SIMPLE  =                    T'.padEnd(2880, ' ')))

    expect(await Effect.runPromise(Effect.flip(makeFrameStats({ stars, analyze: () => Effect.fail(failure), solve, unsolved: ignored })(path)))).toBe(failure)
    expect(await Effect.runPromise(Effect.flip(makeFrameStats({ stars, analyze: () => Effect.succeed(light), solve, unsolved: ignored })(endless)))).toMatchObject({ _tag: 'HeaderUnreadable', path: endless, reason: 'FITS header has no END card' })
    expect(asked).toEqual([])
  })

  it("reads ASTAP's solution, and nothing from a frame it could not solve or that lacks the pixel scale", () => {
    expect(readSolution('PLTSOLVD=T\r\nCRPIX1= 3.1245000000000000E+003\r\nCRPIX2= 2.0885000000000000E+003\r\nCRVAL1= 2.3459289749219220E+001\r\nCRVAL2= 3.0648188779510235E+001\r\nCROTA2=-7.0551224671978517E+001\r\nCD1_1= 1.7864279971656184E-004\r\nCD1_2= 5.0522612662452055E-004\r\nCD2_1=-5.0512286386245552E-004\r\nCD2_2= 1.7836531801028712E-004\r\n')).toEqual({ centre: { raDegrees: 23.45928974921922, decDegrees: 30.648188779510235 }, referencePixel: [3124.5, 2088.5], matrix: [[1.7864279971656184e-4, 5.0522612662452055e-4], [-5.0512286386245552e-4, 1.7836531801028712e-4]] })
    expect(readSolution('PLTSOLVD=T\nCRVAL1= 23.4\nCRVAL2= 30.6\n')).toBeNull()
    expect(readSolution('PLTSOLVD=F\nERROR=No star database found.\n')).toBeNull()
    expect(readSolution('')).toBeNull()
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
