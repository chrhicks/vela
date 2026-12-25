import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Effect, Fiber, Result } from 'effect'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openLivestack } from './bfits.ts'
import type { LiveStackSettings } from './settings.ts'
import { makeStacks, type StackCount, type Stacks } from './stacks.ts'

const fake = fileURLToPath(new URL('../testing/fake-bfits.ts', import.meta.url))
const preview = { bin: 2, blackSigmas: 2.8, targetMedian: 0.25 }
const night = '2026-11-15'
const nextNight = '2026-11-16'
const sequence = 'M-33_light'
const box = { x: 2, y: 1, width: 10, height: 6 }

let folder = ''
let temporary = ''
let reports: string[] = []
let recounts: StackCount[] = []
let made: Stacks[] = []

const program = () => join(folder, 'bfits')

const settings = (): LiveStackSettings => ({ accumulateBin: 2, threads: 3, maxRmsPixels: 0.4, requestTimeoutSeconds: 2 })

const log = () => readFile(join(folder, 'log'), 'utf8').then(text => text.trimEnd().split('\n'), () => [])

const starts = async () => (await log()).flatMap(line => (line.startsWith('started ') ? [Number(line.split(' ')[1])] : []))

const heard = async () => (await log()).filter(line => !line.startsWith('started ') && line !== 'status' && line !== 'input closed')

const isRunning = (pid: number) => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}

async function install(script: string) {
  await writeFile(join(folder, 'bfits'), `#!/bin/sh\n${script}\n`)
  await chmod(join(folder, 'bfits'), 0o755)
}

const installFake = (endsAt = '') => install(`FAKE_BFITS_ENDS_AT='${endsAt}' exec '${process.execPath}' '${fake}' '${join(folder, 'log')}' "$@"`)

function stacks(requestTimeoutSeconds = 2) {
  const all = makeStacks({ keepDir: join(folder, 'kept'), preview, program: program(), settings: { ...settings(), requestTimeoutSeconds }, report: line => void reports.push(line), recounted: count => void recounts.push(count) })

  made.push(all)

  return {
    ...all,
    take: (file: string, from = night, into = sequence) => Effect.runPromise(all.add({ night: from, file, sequence: into })),
    whole: (of = night) => Effect.runPromise(all.picture(of, sequence)).then(picture => (picture === undefined ? undefined : [picture.png.toString(), picture.frames])),
  }
}

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'vela-stacks-test-'))
  temporary = join(folder, 'tmp')
  reports = []
  recounts = []
  made = []
  await mkdir(temporary)
  vi.stubEnv('TMPDIR', temporary)
  await installFake()
})

afterEach(async () => {
  await Promise.all(made.map(all => Effect.runPromise(all.close())))
  vi.unstubAllEnvs()
  await rm(folder, { recursive: true, force: true })
})

describe('the stacks of a night', () => {
  it('keeps one bfits for each target, started with the settings, and counts its frames', async () => {
    const kept = stacks()

    expect(await kept.take('light_001.fits')).toEqual({ night, sequence, frames: 1, leftOut: 0 })
    expect(await kept.take('light_002.fits')).toEqual({ night, sequence, frames: 2, leftOut: 0 })
    expect(await kept.take('other_001.fits', night, 'NGC-7635_light')).toEqual({ night, sequence: 'NGC-7635_light', frames: 1, leftOut: 0 })
    expect(await kept.whole()).toEqual(['picture of 2 at bin 2', 2])
    expect(await Effect.runPromise(kept.picture(night, 'IC-434_light'))).toBeUndefined()
    expect(await starts()).toHaveLength(2)
    expect((await log())[0]).toContain('livestack serve --accumulate-bin 2 --threads 3 --max-rms 0.4 --black-sigmas 2.8 --target 0.25')
  })

  it('counts a light bfits excludes as left out, and not a frame it skips or one already sent', async () => {
    const kept = stacks()

    expect(await kept.take('dark_001.fits')).toBeUndefined()
    expect(await kept.take('light_001.fits')).toMatchObject({ frames: 1, leftOut: 0 })
    expect(await kept.take('cloudy_001.fits')).toMatchObject({ frames: 1, leftOut: 1 })
    expect(await kept.take('cloudy_001.fits')).toBeUndefined()
    expect(await kept.take('light_001.fits')).toBeUndefined()
    expect(await kept.take('dark_002.fits')).toBeUndefined()
    expect(await kept.take('light_002.fits')).toMatchObject({ frames: 2, leftOut: 1 })
    expect(reports).toEqual([expect.stringContaining('cloudy_001.fits out of the stack of M-33_light: no-match')])
  })

  it('starts no bfits for test and sweep frames, and keeps none running for a sequence with no lights', async () => {
    const kept = stacks()

    expect(await kept.take('light_001.fits', night, 'test-frame_light')).toBeUndefined()
    expect(await kept.take('light_001.fits', night, 'horizon-sweep_light')).toBeUndefined()
    expect(await starts()).toEqual([])
    expect(await kept.take('dark_001.fits', night, 'M-33_dark')).toBeUndefined()
    expect((await starts()).map(isRunning)).toEqual([false])
  })

  it('draws the whole once until a frame is accepted, and leaves no file behind', async () => {
    const kept = stacks()

    await kept.take('light_001.fits')
    await Promise.all([kept.whole(), kept.whole(), kept.whole()])
    await kept.take('cloudy_001.fits')
    expect(await kept.whole()).toEqual(['picture of 1 at bin 2', 1])
    await kept.take('light_002.fits')
    expect(await kept.whole()).toEqual(['picture of 2 at bin 2', 2])
    expect((await heard()).filter(line => line === 'picture')).toHaveLength(2)

    const [session = ''] = await readdir(temporary)

    expect(await readdir(join(temporary, session))).toEqual([])
    await Effect.runPromise(kept.close())
    expect(await readdir(temporary)).toEqual([])
  })

  it('asks bfits one thing at a time, and gives each asker its own picture', async () => {
    const kept = stacks()

    await kept.take('light_001.fits')

    const boxes = Array.from({ length: 10 }, (_, x) => ({ x, y: 2, width: 5, height: 4 }))
    const [crops] = await Promise.all([Promise.all(boxes.map(each => Effect.runPromise(kept.crop(night, sequence, each)))), kept.whole(), kept.take('light_002.fits')])

    expect(crops.map(crop => (crop !== undefined && Result.isSuccess(crop) ? crop.success.png.toString() : undefined))).toEqual(boxes.map(({ x }) => `crop ${x} 2 5 4`))
    expect(await log()).not.toContain('overlap')
  })

  it('stays in step when askers give up while bfits is drawing', async () => {
    const kept = stacks()

    await kept.take('light_001.fits')

    const givenUp = Array.from({ length: 6 }, (_, x) => Effect.runFork(kept.crop(night, sequence, { ...box, x })))

    await vi.waitFor(async () => expect(await heard()).toContain('crop'))
    await Effect.runPromise(Fiber.interruptAll(givenUp))

    expect(await Effect.runPromise(kept.crop(night, sequence, { ...box, x: 20 }))).toMatchObject({ _tag: 'Success', success: { png: Buffer.from('crop 20 1 10 6'), frames: 1 } })
    expect(await log()).not.toContain('overlap')
    expect(await starts()).toHaveLength(1)
  })

  it("gives the stack's size, and refuses a box outside it without asking bfits", async () => {
    const kept = stacks()

    expect(await Effect.runPromise(kept.shape(night, sequence))).toBeUndefined()
    await kept.take('light_001.fits')
    expect(await Effect.runPromise(kept.shape(night, sequence))).toEqual({ width: 40, height: 24 })
    expect(await Effect.runPromise(kept.shape(nextNight, sequence))).toBeUndefined()

    for (const outside of [{ ...box, x: 31 }, { ...box, x: -1 }, { ...box, width: 0 }, { ...box, y: 1.5 }]) {
      expect(await Effect.runPromise(kept.crop(night, sequence, outside))).toMatchObject({ _tag: 'Failure', failure: { _tag: 'CropOutside', width: 40, height: 24 } })
    }

    expect(await heard()).not.toContain('crop')
  })

  it("ends last night's bfits when a new night begins", async () => {
    const kept = stacks()

    await kept.take('light_001.fits')
    await kept.take('other_001.fits', night, 'NGC-7635_light')

    const before = await starts()

    expect(await kept.take('light_001.fits', nextNight)).toEqual({ night: nextNight, sequence, frames: 1, leftOut: 0 })
    expect(before.map(isRunning)).toEqual([false, false])
    expect((await heard()).filter(line => line === 'quit')).toHaveLength(2)
    expect(await kept.whole(night)).toBeUndefined()
  })

  it('leaves no bfits running once closed, and starts none after', async () => {
    const kept = stacks()

    await kept.take('light_001.fits')
    await Effect.runPromise(kept.close())

    expect((await starts()).map(isRunning)).toEqual([false])
    expect(await kept.take('light_002.fits')).toBeUndefined()
    expect(await kept.whole()).toBeUndefined()
    expect(await starts()).toHaveLength(1)
  })

  it('makes every closer wait until bfits is gone', async () => {
    const kept = stacks()

    await kept.take('light_001.fits')

    const first = Effect.runPromise(kept.close())

    await Effect.runPromise(kept.close())
    expect((await starts()).map(isRunning)).toEqual([false])
    expect(await readdir(temporary)).toEqual([])
    await first
  })

  it('tells of the new count when frames that waited are stacked by someone looking', async () => {
    const kept = stacks()

    await rm(join(folder, 'bfits'))
    await kept.take('light_001.fits')
    await kept.take('cloudy_001.fits')
    await installFake()
    expect(await kept.whole()).toEqual(['picture of 1 at bin 2', 1])
    await kept.whole()
    expect(recounts).toEqual([{ night, sequence, frames: 1, leftOut: 1 }])
    expect(await kept.take('light_002.fits')).toEqual({ night, sequence, frames: 2, leftOut: 1 })
    expect(recounts).toHaveLength(1)
  })

  it('starts bfits again with the same frames in the same order after it was killed', async () => {
    const kept = stacks()

    await kept.take('light_001.fits')
    await kept.take('cloudy_001.fits')
    await kept.take('light_002.fits')

    const [pid = 0] = await starts()

    process.kill(pid, 'SIGKILL')
    await vi.waitFor(() => expect(isRunning(pid)).toBe(false))

    expect(await kept.whole()).toEqual(['picture of 2 at bin 2', 2])
    expect(await heard()).toEqual(['add light_001.fits', 'add cloudy_001.fits', 'add light_002.fits', 'add light_001.fits', 'add cloudy_001.fits', 'add light_002.fits', 'picture'])
    expect(await kept.take('light_003.fits')).toMatchObject({ frames: 3, leftOut: 1 })
    expect(await starts()).toHaveLength(2)
  })

  it('tells of no count from sending the frames again until all of them are in', async () => {
    const kept = stacks()

    await kept.take('light_001.fits')
    await kept.take('light_002.fits')

    const [pid = 0] = await starts()

    process.kill(pid, 'SIGKILL')
    await vi.waitFor(() => expect(isRunning(pid)).toBe(false))
    await installFake('light_002.fits')

    expect(await Effect.runPromise(Effect.flip(kept.picture(night, sequence)))).toMatchObject({ _tag: 'StackUnavailable', cause: { _tag: 'BfitsEnded', command: 'add' } })
    expect(await kept.take('light_003.fits')).toBeUndefined()
    expect(await heard()).toEqual(['add light_001.fits', 'add light_002.fits', 'add light_001.fits', 'add light_002.fits', 'add light_001.fits', 'add light_002.fits'])
    expect(recounts).toEqual([])

    await installFake()
    expect(await kept.whole()).toEqual(['picture of 3 at bin 2', 3])
    expect(recounts).toEqual([{ night, sequence, frames: 3, leftOut: 0 }])
  })

  it('leaves out a frame that ends bfits, that it answers wrongly or not at all, and goes on without it', async () => {
    const kept = stacks(1)

    await kept.take('light_001.fits')
    expect(await kept.take('deadly_001.fits')).toMatchObject({ frames: 1, leftOut: 1 })
    expect(await kept.take('garbled_001.fits')).toMatchObject({ frames: 1, leftOut: 2 })
    expect(await kept.take('silent_001.fits')).toMatchObject({ frames: 1, leftOut: 3 })
    expect(await kept.whole()).toEqual(['picture of 1 at bin 2', 1])
    expect(await kept.take('deadly_001.fits')).toBeUndefined()
    expect(await kept.take('light_002.fits')).toMatchObject({ frames: 2, leftOut: 3 })
    expect(reports.map(line => line.split('M-33_light: ')[1])).toEqual([
      'bfits ended during add: exit code 3',
      expect.stringMatching(/^the answer of bfits to add could not be read, and it was stopped: /),
      'bfits did not answer add in 1 s and was stopped',
    ])
    expect(await readdir(temporary)).toHaveLength(1)
  })

  it('keeps a frame waiting while bfits cannot start, and stacks it once it can', async () => {
    const kept = stacks()

    await rm(join(folder, 'bfits'))
    expect(await kept.take('light_001.fits')).toBeUndefined()
    expect(reports).toEqual([expect.stringMatching(/^the stack of M-33_light has to wait: .* could not be started: /)])
    expect(await Effect.runPromise(Effect.flip(kept.picture(night, sequence)))).toMatchObject({ _tag: 'StackUnavailable', night, sequence, cause: { _tag: 'BfitsNotStarted' } })

    await install('exit 2')
    expect(await kept.take('light_002.fits')).toBeUndefined()
    expect(reports[1]).toBe('the stack of M-33_light has to wait: bfits ended during status: exit code 2')
    expect(await readdir(temporary)).toEqual([])

    await installFake()
    expect(await kept.take('light_003.fits')).toEqual({ night, sequence, frames: 3, leftOut: 0 })
    expect(await heard()).toEqual(['add light_001.fits', 'add light_002.fits', 'add light_003.fits'])
  })

  it('rebuilds tonight in the order the frames were kept', async () => {
    const kept = stacks()
    const directory = join(folder, 'kept', night)
    const counts: unknown[] = []

    await mkdir(directory, { recursive: true })

    for (const [index, file] of ['light_b.fits', 'cloudy_c.fits', 'light_a.fits'].entries()) {
      await writeFile(join(directory, `${file}.json`), JSON.stringify({ sequence, keptAt: `2026-11-16T0${index}:00:00.000Z` }))
    }

    await Effect.runPromise(kept.rebuild(night, ({ frames, leftOut }) => void counts.push([frames, leftOut])))

    expect(await heard()).toEqual(['add light_b.fits', 'add cloudy_c.fits', 'add light_a.fits'])
    expect(counts).toEqual([[1, 0], [1, 1], [2, 1]])
    expect(await starts()).toHaveLength(1)
  })
})

describe('the bfits client', () => {
  it('fails with what went wrong, by tag', async () => {
    const failing = (path: string) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const livestack = yield* openLivestack({ program: program(), settings: { ...settings(), requestTimeoutSeconds: 1 }, preview })
          const failure = yield* Effect.flip(livestack.add(path))
          const after = yield* Effect.flip(livestack.status)

          yield* livestack.close

          return [failure._tag, after._tag, livestack.running()]
        }),
      )

    expect(await failing('deadly.fits')).toEqual(['BfitsEnded', 'BfitsEnded', false])
    expect(await failing('garbled.fits')).toEqual(['BfitsUnreadable', 'BfitsEnded', false])
    expect(await failing('silent.fits')).toEqual(['BfitsSilent', 'BfitsEnded', false])
    expect((await starts()).map(isRunning)).toEqual([false, false, false])
  })
})
