import { describe, expect, it } from 'vitest'
import { decodeConfig } from './config.ts'
import { VelaSettings } from './settings.ts'

const minimal = {
  port: 8793,
  broker: { servers: 'nats://127.0.0.1:4222' },
  frames: { spoolDir: '/home/example/frames', measureDir: '/home/example/frames/measure', nightZone: 'America/Phoenix' },
  capture: { runFile: '/home/example/.local/state/vela/run.json' },
  feed: { webRoot: '/home/example/vela/web/dist' },
}

describe('settings', () => {
  it('fills the described defaults', () => {
    expect(decodeConfig(VelaSettings, minimal)).toMatchObject({
      silenceSeconds: 10,
      pageRefreshSeconds: 1,
      historyReadBatch: 2048,
      horizonFile: '/mnt/storage/vela/horizon.json',
      devices: { mount: 'mount', primary: 'primary' },
      capture: { commandAnswerSeconds: 10, settleSeconds: 10, exposureSilenceSeconds: 10, failuresInRow: 3 },
      frames: { host: 'errai', keepDir: '/mnt/storage/rig/frames', nightChangesAtHour: 12, copyAttempts: 3, preview: { bin: 2, blackSigmas: 2.8, targetMedian: 0.25 } },
    })
  })

  it('has no default for where the spool is or which clock names a night', () => {
    expect(() => decodeConfig(VelaSettings, { ...minimal, frames: { spoolDir: '/home/example/frames' } })).toThrow()
    expect(() => decodeConfig(VelaSettings, { ...minimal, frames: { nightZone: 'America/Phoenix' } })).toThrow()
  })

  it('fills the feed defaults and has none for where the built web app is', () => {
    expect(decodeConfig(VelaSettings, minimal).feed).toEqual({ host: '127.0.0.1', port: 8796, webRoot: '/home/example/vela/web/dist', lostAfterSeconds: 15, heartbeatSeconds: 5 })
    expect(() => decodeConfig(VelaSettings, { ...minimal, feed: {} })).toThrow()
  })

  it('measures and previews with bfits from the PATH when the config says nothing of it, and refuses what bfits would', () => {
    const withBfits = (bfits: object) => () => decodeConfig(VelaSettings, { ...minimal, bfits })
    const withPreview = (preview: object) => () => decodeConfig(VelaSettings, { ...minimal, frames: { ...minimal.frames, preview } })

    expect(decodeConfig(VelaSettings, minimal).bfits).toEqual({ program: 'bfits', snr: 20, shapeSnr: 25, maxShaped: 300, saturation: 60000, threads: 8 })
    expect(withBfits({ snr: 12.5 })().bfits).toMatchObject({ program: 'bfits', snr: 12.5, shapeSnr: 25 })
    for (const refused of [{ snr: -1 }, { shapeSnr: -1 }, { maxShaped: 1.5 }, { saturation: 0 }, { saturation: 65536 }, { threads: 0 }, { program: '' }]) expect(withBfits(refused)).toThrow()
    for (const refused of [{ bin: 0 }, { bin: 1.5 }, { bin: 9 }, { blackSigmas: -1 }, { targetMedian: 0 }, { targetMedian: 1 }]) expect(withPreview(refused)).toThrow()
  })

  it('solves with only a star catalogue named, still takes a program for the sweep, and refuses a radius bfits would', () => {
    const withStars = (stars: object) => () => decodeConfig(VelaSettings, { ...minimal, stars }).stars
    const solving = { catalog: '/catalog', solveRadiusDegrees: 2, analyseSnr: 10, listLimit: 10000 }

    expect(withStars({ catalog: '/catalog' })()).toEqual(solving)
    expect(withStars({ program: 'astap_cli', catalog: '/catalog' })()).toEqual({ program: 'astap_cli', ...solving })
    expect(decodeConfig(VelaSettings, minimal).stars).toBeUndefined()
    for (const solveRadiusDegrees of [0, -1, 181]) expect(withStars({ solveRadiusDegrees })).toThrow()
  })

  it('stacks at full size with bfits from the PATH when the config says nothing of the live stack, and takes only bins bfits has', () => {
    expect(decodeConfig(VelaSettings, minimal).liveStack).toEqual({ accumulateBin: 1, threads: 8, maxRmsPixels: 0.5, requestTimeoutSeconds: 30 })
    expect(decodeConfig(VelaSettings, { ...minimal, liveStack: { accumulateBin: 4 } }).liveStack).toMatchObject({ accumulateBin: 4, threads: 8 })
    expect(() => decodeConfig(VelaSettings, { ...minimal, liveStack: { accumulateBin: 3 } })).toThrow()
    expect(() => decodeConfig(VelaSettings, { ...minimal, liveStack: { threads: 0 } })).toThrow()
  })

  it('names the bfits program once, for the frames and the live stack', () => {
    expect(decodeConfig(VelaSettings, { ...minimal, bfits: { program: '/opt/bfits' }, liveStack: { accumulateBin: 2 } })).toMatchObject({ bfits: { program: '/opt/bfits' }, liveStack: { accumulateBin: 2 } })
    expect(() => decodeConfig(VelaSettings, { ...minimal, liveStack: { program: '/opt/bfits' } })).toThrow('program')
  })

  it('takes a preview bin bfits can draw the whole stack with, and refuses the rest', () => {
    const withBins = (bin: number, accumulateBin: number) => () => decodeConfig(VelaSettings, { ...minimal, frames: { ...minimal.frames, preview: { bin } }, liveStack: { accumulateBin } })

    for (const bin of [1, 2, 3, 8]) expect(withBins(bin, 1)().frames.preview.bin).toBe(bin)
    for (const bin of [1, 2, 4, 6, 8]) expect(withBins(bin, 4)().frames.preview.bin).toBe(bin)
    for (const bin of [0, 1.5, 9]) expect(withBins(bin, 1)).toThrow()
    for (const bin of [3, 5, 7]) expect(withBins(bin, 4)).toThrow('twice the preview bin must be a multiple of accumulateBin')
  })

  it('has no default for where the run file is', () => {
    expect(() => decodeConfig(VelaSettings, { ...minimal, capture: {} })).toThrow()
  })

  it('refuses a key it does not know', () => {
    expect(() => decodeConfig(VelaSettings, { ...minimal, passwrd: 'x' })).toThrow()
  })
})
