import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Effect, Result } from 'effect'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { decodeConfig } from '../config.ts'
import { BfitsSettings } from '../frames/settings.ts'
import { starField } from '../testing/stars.ts'
import type { StackShape } from './live-stack.ts'
import { LiveStackSettings } from './settings.ts'
import { makeStacks } from './stacks.ts'

const { program } = decodeConfig(BfitsSettings, {})
const settings = decodeConfig(LiveStackSettings, {})
const preview = { bin: 2, blackSigmas: 2.8, targetMedian: 0.25 }
const installed = spawnSync(program, ['--version']).status === 0
const night = '2026-11-15'
const sequence = 'Test-field_light'
const whole = { width: 640, height: 480 }

const sizeOf = (png: Buffer) => ({ signature: png.subarray(1, 4).toString(), width: png.readUInt32BE(16), height: png.readUInt32BE(20) })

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

describe.skipIf(!installed)('the live stack with the installed bfits', () => {
  it.each<Pick<LiveStackSettings, 'accumulateBin'> & { readonly shape: StackShape }>([
    { accumulateBin: 1, shape: whole },
    { accumulateBin: 4, shape: { width: 160, height: 120 } },
  ])('stacks shifted frames at bin $accumulateBin, draws the whole and a box, and cleans up', async ({ accumulateBin, shape }) => {
    const files: ReadonlyArray<readonly [string, string | Buffer]> = [
      ['light_001.fits', starField({ ...whole, shift: { x: 0, y: 0 }, imageType: 'Light Frame', seed: 1 })],
      ['light_002.fits', starField({ ...whole, shift: { x: 3.4, y: -2.2 }, imageType: 'Light Frame', seed: 2 })],
      ['dark_001.fits', starField({ ...whole, shift: { x: 0, y: 0 }, imageType: 'Dark Frame', seed: 3 })],
      ['broken_001.fits', 'not a picture'],
    ]

    for (const [file, bytes] of files) await writeFile(join(folder, night, file), bytes)

    const stacks = makeStacks({ keepDir: folder, preview, program, settings: { ...settings, accumulateBin }, report: () => undefined, recounted: () => undefined })
    const counts = []

    for (const [file] of files) counts.push(await Effect.runPromise(stacks.add({ night, file, sequence })))

    expect(counts).toEqual([{ night, sequence, frames: 1, leftOut: 0 }, { night, sequence, frames: 2, leftOut: 0 }, undefined, { night, sequence, frames: 2, leftOut: 1 }])
    expect(await Effect.runPromise(stacks.shape(night, sequence))).toEqual(shape)

    const picture = await Effect.runPromise(stacks.picture(night, sequence))
    const corner = await Effect.runPromise(stacks.crop(night, sequence, { x: shape.width - 50, y: shape.height - 30, width: 50, height: 30 }))
    const outside = await Effect.runPromise(stacks.crop(night, sequence, { x: shape.width - 49, y: 0, width: 50, height: 30 }))

    expect(picture === undefined ? undefined : [sizeOf(picture.png), picture.frames]).toEqual([{ signature: 'PNG', width: 160, height: 120 }, 2])
    expect(corner !== undefined && Result.isSuccess(corner) ? [sizeOf(corner.success.png), corner.success.frames] : undefined).toEqual([{ signature: 'PNG', width: 50, height: 30 }, 2])
    expect(outside).toMatchObject({ _tag: 'Failure', failure: { _tag: 'CropOutside', ...shape } })

    await Effect.runPromise(stacks.close())
    expect(await readdir(join(folder, 'tmp'))).toEqual([])
    expect((await readdir(join(folder, night))).sort()).toEqual(files.map(([file]) => file).sort())
  })
})
