import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Effect } from 'effect'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { BfitsRun, RunBfits } from './bfits.ts'
import { makeSolve, type Solve } from './solve.ts'

const bfits = { program: 'bfits', threads: 8 }
const stars = { catalog: '/catalog', solveRadiusDegrees: 2 }
const frame = { path: '/frames/light.fits', near: { raDegrees: 83.6, decDegrees: -5.4 }, fieldDegrees: 2.2491 }
const cards = { crpix1: 3124.5, crpix2: 2088.5, crval1: 83.81, crval2: -5.39, cd1_1: 1.786e-4, cd1_2: 5.052e-4, cd2_1: -5.051e-4, cd2_2: 1.784e-4 }
const solved = { schemaVersion: 1, solved: true, reason: null, centre: { ra: 83.81, dec: -5.39 }, projection: 'TAN', ...cards, sip: null }
const unsolved = { schemaVersion: 1, solved: false, reason: 'tooFewStars', centre: null, projection: null, ...Object.fromEntries(Object.keys(cards).map(key => [key, null])), sip: null }
const solution = {
  centre: { raDegrees: 83.81, decDegrees: -5.39 },
  referencePixel: [3124.5, 2088.5],
  matrix: [
    [1.786e-4, 5.052e-4],
    [-5.051e-4, 1.784e-4],
  ],
}

let folder = ''

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'vela-solve-test-'))
})

afterEach(() => rm(folder, { recursive: true, force: true }))

function solver(settings: Parameters<typeof makeSolve>[0], run?: RunBfits): Solve {
  const solve = makeSolve(settings, stars, run)

  if (solve === undefined) throw new Error('a catalogue is named, so there is a solve')

  return solve
}

async function exiting(code: number, output: string, complaint = '') {
  const program = join(folder, 'fake-bfits')

  await writeFile(join(folder, 'output'), output)
  await writeFile(program, `#!/bin/sh\ncat '${join(folder, 'output')}'\necho '${complaint}' >&2\nexit ${code}\n`, { mode: 0o755 })

  return solver({ program, threads: 8 })
}

describe('solving a frame with bfits', () => {
  it('asks for a linear solution near the pointing, and gives the field height only when it is known', async () => {
    const asked: BfitsRun[] = []
    const solve = solver(bfits, run => Effect.sync(() => (asked.push(run), JSON.stringify(solved))))
    const before = ['--catalog', '/catalog', '--ra', '83.6', '--dec', '-5.4', '--radius', '2']
    const after = ['--projection', 'tan', '--threads', '8']

    expect(await Effect.runPromise(solve(frame))).toEqual(solution)
    await Effect.runPromise(solve({ ...frame, fieldDegrees: undefined }))

    expect(asked.map(({ options }) => options)).toEqual([[...before, '--fov', '2.249', ...after], [...before, ...after]])
    expect(asked[0]).toMatchObject({ program: 'bfits', command: 'solve', path: frame.path })
  })

  it('cannot solve without a star catalogue', () => {
    expect(makeSolve(bfits, undefined)).toBeUndefined()
    expect(makeSolve(bfits, { solveRadiusDegrees: 2 })).toBeUndefined()
  })

  it('reads the solution the program prints', async () => {
    expect(await Effect.runPromise((await exiting(0, JSON.stringify(solved)))(frame))).toEqual(solution)
  })

  it('tells a frame with no position found, exit code 3, from a solve that failed', async () => {
    const error = await Effect.runPromise(Effect.flip((await exiting(3, JSON.stringify(unsolved), 'bfits: not solved'))(frame)))

    expect(error).toMatchObject({ _tag: 'PositionNotFound', path: frame.path, reason: 'tooFewStars' })
    expect(error.message).toBe('bfits found no position for /frames/light.fits: tooFewStars')
  })

  it.each([
    [1, 'bfits: the disk is full'],
    [2, 'bfits: the --catalog folder does not exist'],
  ])('fails with what bfits said when it exits with %i', async (code, complaint) => {
    const error = await Effect.runPromise(Effect.flip((await exiting(code, JSON.stringify(solved), complaint))(frame)))

    expect(error).toMatchObject({ _tag: 'SolveFailed', path: frame.path, reason: complaint })
    expect(error.message).toBe(`bfits could not solve /frames/light.fits: ${complaint}`)
  })

  it.each([
    ['nothing', 0, ''],
    ['nothing after a search', 3, ''],
    ['no JSON', 0, 'solved'],
    ['a missing card', 0, JSON.stringify({ ...solved, cd2_2: undefined })],
    ['a null card', 0, JSON.stringify({ ...solved, crval1: null })],
    ['distortion terms', 0, JSON.stringify({ ...solved, projection: 'TAN-SIP' })],
  ])('refuses a report with %s', async (_, code, output) => {
    const error = await Effect.runPromise(Effect.flip((await exiting(code, output))(frame)))

    expect(error).toMatchObject({ _tag: 'SolveFailed', path: frame.path })
    expect(error.message).toContain('its report could not be read')
  })
})
