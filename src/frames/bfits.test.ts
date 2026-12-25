import { existsSync } from 'node:fs'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Effect } from 'effect'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { decodeConfig } from '../config.ts'
import { BfitsFailed, makeAnalyze, makeDrawPreview, runBfits, type BfitsRun, type RunBfits } from './bfits.ts'
import { BfitsSettings } from './settings.ts'

const settings = decodeConfig(BfitsSettings, {})
const preview = { bin: 2, blackSigmas: 2.8, targetMedian: 0.25 }
const path = '/frames/light.fits'
const light = { stars: 3074, hfdPixels: 2.61, arcsecPerPixel: 1.939, elongation: 1.07, shapedStars: 300, sky: 867, noise: 40.5 }
const dark = { stars: null, hfdPixels: null, arcsecPerPixel: null, elongation: null, shapedStars: 0, sky: 500, noise: 4.4 }

let temporary = ''

beforeEach(async () => {
  temporary = await mkdtemp(join(tmpdir(), 'vela-bfits-test-'))
  vi.stubEnv('TMPDIR', temporary)
})

afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(temporary, { recursive: true, force: true })
})

const printing = (text: string) => makeAnalyze(settings, () => Effect.succeed(text))

describe('measuring a frame with bfits', () => {
  it('asks with every setting and reads the measurements of a light and of a dark', async () => {
    const asked: BfitsRun[] = []
    const analyze = makeAnalyze(settings, run => Effect.sync(() => (asked.push(run), `${JSON.stringify(light)}\n`)))

    expect(await Effect.runPromise(analyze(path))).toEqual(light)
    expect(await Effect.runPromise(printing(JSON.stringify(dark))(path))).toEqual(dark)
    expect(asked).toEqual([{ program: 'bfits', command: 'analyze', path, options: ['--snr', '20', '--shape-snr', '25', '--max-shaped', '300', '--saturation', '60000', '--threads', '8'] }])
  })

  it.each([
    ['no JSON', 'not json'],
    ['nothing', ''],
    ['a missing measurement', JSON.stringify({ ...light, noise: undefined })],
    ['text for a number', JSON.stringify({ ...light, stars: '3074' })],
    ['half a star', JSON.stringify({ ...light, stars: 1.5 })],
    ['no sky', JSON.stringify({ ...light, sky: null })],
  ])('refuses an answer with %s', async (_, text) => {
    expect(await Effect.runPromise(Effect.flip(printing(text)(path)))).toMatchObject({ _tag: 'AnalysisUnreadable', path })
  })
})

describe('running bfits', () => {
  it('says that the program is not there', async () => {
    const missing = join(temporary, 'no-such-bfits')

    expect(await Effect.runPromise(Effect.flip(runBfits({ program: missing, command: 'analyze', path, options: [] })))).toEqual(new BfitsFailed({ program: missing, command: 'analyze', path, reason: `spawn ${missing} ENOENT` }))
  })

  it('gives what the program printed as the reason when it exits with an error', async () => {
    const program = join(temporary, 'refusing-bfits')

    await writeFile(program, '#!/bin/sh\necho "$1 $2 refused" >&2\nexit 1\n', { mode: 0o755 })

    expect(await Effect.runPromise(Effect.flip(runBfits({ program, command: 'preview', path, options: [] })))).toMatchObject({ _tag: 'BfitsFailed', reason: `preview ${path} refused` })
  })
})

describe('drawing a preview with bfits', () => {
  it('draws into a folder of its own, away from the frame, and removes it', async () => {
    const asked: BfitsRun[] = []
    const drawing: RunBfits = run =>
      Effect.promise(async () => {
        asked.push(run)
        await writeFile(run.options[1] ?? '', 'a picture')

        return ''
      })

    expect(await Effect.runPromise(makeDrawPreview(settings, preview, drawing)(path))).toEqual(Buffer.from('a picture'))

    const out = asked[0]?.options[1] ?? ''

    expect(asked).toEqual([{ program: 'bfits', command: 'preview', path, options: ['--out', out, '--bin', '2', '--black-sigmas', '2.8', '--target', '0.25', '--threads', '8'] }])
    expect(dirname(dirname(out))).toBe(temporary)
    expect(existsSync(dirname(out))).toBe(false)
  })

  it('removes the folder when bfits fails and when it draws nothing', async () => {
    const failure = new BfitsFailed({ program: 'bfits', command: 'preview', path, reason: 'too small for a preview' })

    expect(await Effect.runPromise(Effect.flip(makeDrawPreview(settings, preview, () => Effect.fail(failure))(path)))).toBe(failure)
    expect(await Effect.runPromise(Effect.flip(makeDrawPreview(settings, preview, () => Effect.succeed(''))(path)))).toMatchObject({ _tag: 'PreviewUnread', path })
    expect(await readdir(temporary)).toEqual([])
  })
})
