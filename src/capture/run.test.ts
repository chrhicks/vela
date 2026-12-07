import { describe, expect, it } from 'vitest'
import { StreamPosition } from '../../state/entry.ts'
import { fakeCamera, request, spoolDir } from '../testing/camera.ts'

function kinds(events: ReadonlyArray<{ kind: string }>) {
  return events.map(event => event.kind)
}

async function until(check: () => boolean) {
  while (!check()) await new Promise(resolve => setTimeout(resolve, 2))
}

async function runToEnd(camera: ReturnType<typeof fakeCamera>, body: unknown = request) {
  const started = camera.capture.start(body)

  if (!started.ok) throw new Error(started.reason)

  await started.done

  return camera.capture.view().last
}

describe('a capture run on a scripted camera', () => {
  it('counts a frame when its file appears, names every frame itself, and on the first frame commands only what differs', async () => {
    const camera = fakeCamera()
    const ending = await runToEnd(camera)

    expect(ending).toMatchObject({ reason: 'done', counted: 3, failed: 0 })
    expect(camera.script.sent.slice(0, 8)).toEqual([
      { property: 'FITS_HEADER', values: { KEYWORD_NAME: 'INDI_CLEAR', KEYWORD_VALUE: '', KEYWORD_COMMENT: '' } },
      { property: 'CCD_TEMPERATURE', values: { CCD_TEMPERATURE_VALUE: -10 } },
      { property: 'CCD_COOLER', values: { COOLER_ON: true, COOLER_OFF: false } },
      { property: 'CCD_FRAME_TYPE', values: { FRAME_DARK: true } },
      { property: 'CCD_CONTROLS', values: { Gain: 200 } },
      { property: 'UPLOAD_SETTINGS', values: { UPLOAD_DIR: spoolDir, UPLOAD_PREFIX: 'M-31_dark_001' } },
      { property: 'CCD_EXPOSURE', values: { CCD_EXPOSURE_VALUE: 0.01 } },
      { property: 'UPLOAD_SETTINGS', values: { UPLOAD_PREFIX: 'M-31_dark_002' } },
    ])
    expect(camera.script.sent).toHaveLength(11)
    expect(kinds(camera.events)).toEqual(['started', 'exposed', 'exposed', 'exposed', 'ended'])
    expect(camera.runFile.read()).toBeUndefined()
  })

  it('runs on devices the rig reports without its connection message, as when they power on under a rig program already running', async () => {
    const camera = fakeCamera({ announced: false })

    expect(camera.picture.rig()).toBeUndefined()
    expect(await runToEnd(camera)).toMatchObject({ reason: 'done', counted: 3 })
  })

  it('refuses while the stream holds nothing from the rig', () => {
    const camera = fakeCamera({ announced: false, omit: ['CCD_EXPOSURE', 'CCD_FILE_PATH', 'UPLOAD_MODE', 'UPLOAD_SETTINGS', 'FITS_HEADER', 'CCD_FRAME_TYPE', 'CCD_CONTROLS', 'CCD_TEMPERATURE', 'CCD_COOLER'] })

    expect(camera.capture.start(request)).toEqual({ ok: false, reason: 'the stream holds nothing from the rig' })
  })

  it('a set that waits for the setpoint exposes nothing until the camera says the temperature is reached', async () => {
    const camera = fakeCamera()
    const started = camera.capture.start({ ...request, waitForSetpoint: true })

    if (!started.ok) throw new Error(started.reason)

    await until(() => camera.script.sent.some(sent => sent.property === 'UPLOAD_SETTINGS'))
    camera.set('CCD_TEMPERATURE', { CCD_TEMPERATURE_VALUE: 20 }, 'Busy')
    await new Promise(resolve => setTimeout(resolve, 30))

    expect(camera.script.sent.some(sent => sent.property === 'CCD_EXPOSURE')).toBe(false)

    camera.set('CCD_TEMPERATURE', { CCD_TEMPERATURE_VALUE: -9.8 }, 'Ok')
    await started.done

    expect(camera.capture.view().last).toMatchObject({ reason: 'done', counted: 3 })
  })

  it('names the object in every light frame and clears custom header keys at the start of a run', async () => {
    const camera = fakeCamera()

    await runToEnd(camera, { ...request, frameType: 'light', object: 'M 31' })

    const headers = camera.script.sent.filter(sent => sent.property === 'FITS_HEADER').map(sent => sent.values['KEYWORD_NAME'])

    expect(headers).toEqual(['INDI_CLEAR', 'OBJECT', 'OBJECT', 'OBJECT'])
    expect(camera.script.sent.find(sent => sent.values['KEYWORD_NAME'] === 'OBJECT')?.values['KEYWORD_VALUE']).toBe('M 31')
  })

  it('writes TELESCOP from the settings before every frame when one is set', async () => {
    const camera = fakeCamera({ settings: { telescope: 'Example 400' } })

    await runToEnd(camera)

    const telescopes = camera.script.sent.filter(sent => sent.property === 'FITS_HEADER' && sent.values['KEYWORD_NAME'] === 'TELESCOP')

    expect(telescopes).toHaveLength(3)
    expect(telescopes[0]?.values['KEYWORD_VALUE']).toBe('Example 400')
  })

  it('writes FILTER before every frame once the filter question is answered, and none before', async () => {
    const unanswered = fakeCamera()

    await runToEnd(unanswered)

    expect(unanswered.script.sent.filter(sent => sent.values['KEYWORD_NAME'] === 'FILTER')).toEqual([])

    const answered = fakeCamera()

    answered.feed({ seq: StreamPosition.make(0), kind: 'vela.filter', at: 1, body: { filter: 'in' } })
    await runToEnd(answered)

    const filters = answered.script.sent.filter(sent => sent.property === 'FITS_HEADER' && sent.values['KEYWORD_NAME'] === 'FILTER')

    expect(filters.map(sent => sent.values['KEYWORD_VALUE'])).toEqual(['Example band', 'Example band', 'Example band'])
  })

  it("names a run taken with the filter in apart from the same target without it, and writes the run's own filter", async () => {
    const withFilter = fakeCamera()
    const without = fakeCamera()

    withFilter.feed({ seq: StreamPosition.make(0), kind: 'vela.filter', at: 1, body: { filter: 'out' } })
    await runToEnd(withFilter, { ...(request as object), frameType: 'light', filter: 'in' })
    await runToEnd(without, { ...(request as object), frameType: 'light', filter: 'out' })

    expect(withFilter.events.find(event => event.kind === 'started')).toMatchObject({ body: { sequence: 'M-31_light_dual' } })
    expect(without.events.find(event => event.kind === 'started')).toMatchObject({ body: { sequence: 'M-31_light' } })
    expect(withFilter.script.sent.filter(sent => sent.values['KEYWORD_NAME'] === 'FILTER').map(sent => sent.values['KEYWORD_VALUE'])).toContain('Example band')
    expect(withFilter.script.sent.filter(sent => sent.values['KEYWORD_NAME'] === 'FILTER').map(sent => sent.values['KEYWORD_VALUE'])).not.toContain('None')
  })

  it('labels each saved file with the run, the sequence and the frame number', async () => {
    const camera = fakeCamera()

    await runToEnd(camera)

    expect(camera.capture.labelOf('M-31_dark_001.fits')).toEqual({ run: 'run-1', sequence: 'M-31_dark', frame: 1, measure: undefined })
    expect(camera.capture.labelOf('M-31_dark_003.fits')).toEqual({ run: 'run-1', sequence: 'M-31_dark', frame: 3, measure: undefined })
  })

  it('saves the frames of a run that wants them measured to the measure folder, and labels them with what to measure', async () => {
    const camera = fakeCamera()
    const started = camera.capture.start(request, undefined, ['solve'])

    if (!started.ok) throw new Error(started.reason)

    await started.done

    expect([...camera.files]).toEqual([`${spoolDir}/measure/M-31_dark_001.fits`, `${spoolDir}/measure/M-31_dark_002.fits`, `${spoolDir}/measure/M-31_dark_003.fits`])
    expect(camera.capture.labelOf('M-31_dark_002.fits')).toEqual({ run: 'run-1', sequence: 'M-31_dark', frame: 2, measure: ['solve'] })
  })

  it('aborts a frame that goes Alert, records it, and goes on until the wanted number are counted', async () => {
    const camera = fakeCamera({ exposures: ['file', 'alert', 'file', 'file'] })
    const ending = await runToEnd(camera)

    expect(ending).toMatchObject({ reason: 'done', counted: 3, failed: 1 })
    expect(camera.script.sent.filter(sent => sent.property === 'CCD_ABORT_EXPOSURE')).toHaveLength(1)
    expect(camera.events.filter(event => event.kind === 'failed')).toMatchObject([{ body: { attempt: 2, why: 'alert' } }])
    expect(camera.capture.labelOf('M-31_dark_002.fits')).toMatchObject({ frame: 2 })
    expect(camera.capture.labelOf('M-31_dark_003.fits')).toMatchObject({ frame: 3 })
  })

  it('waits out a retry, where the time left jumps back up, and counts the frame', async () => {
    const camera = fakeCamera({ exposures: ['retry'] })
    const ending = await runToEnd(camera, { ...request, count: 1 })

    expect(ending).toMatchObject({ reason: 'done', counted: 1, failed: 0 })
    expect(camera.script.sent.some(sent => sent.property === 'CCD_ABORT_EXPOSURE')).toBe(false)
  })

  it('keeps waiting for a camera that went quiet during an exposure, says so, and never aborts the frame itself', async () => {
    const camera = fakeCamera({ exposures: ['nothing'] })
    const started = camera.capture.start({ ...request, count: 1 })

    if (!started.ok) throw new Error(started.reason)

    await until(() => camera.capture.view().run?.alert !== undefined)

    expect(camera.capture.view().run?.alert).toMatchObject({ text: 'Waiting for word from the camera during the exposure' })
    expect(camera.script.sent.some(sent => sent.property === 'CCD_ABORT_EXPOSURE')).toBe(false)

    await camera.capture.stop()
    await started.done

    expect(camera.capture.view().last).toMatchObject({ reason: 'stopped', counted: 0, failed: 0 })
  })

  it('keeps going after failures in a row and says so until a frame is saved', async () => {
    const holder = { camera: undefined as ReturnType<typeof fakeCamera> | undefined }
    const alerts: unknown[] = []
    const camera = fakeCamera({
      exposures: ['file', 'alert', 'alert', 'alert', 'file'],
      onEvent: event => {
        if (event.kind === 'failed' || event.kind === 'exposed') alerts.push(holder.camera?.capture.view().run?.alert)
      },
    })

    holder.camera = camera

    expect(await runToEnd(camera, { ...request, count: 2 })).toMatchObject({ reason: 'done', counted: 2, failed: 3 })
    expect(alerts).toEqual([undefined, undefined, undefined, { text: '3 exposures in a row failed', seconds: undefined }, undefined])
  })

  it('does not stop for failures that are not in a row', async () => {
    const camera = fakeCamera({ exposures: ['alert', 'alert', 'file', 'alert', 'alert', 'file'] })

    expect(await runToEnd(camera, { ...request, count: 2 })).toMatchObject({ reason: 'done', counted: 2, failed: 4 })
  })

  it('stops from the page: writes the abort, ends the run and keeps the frames already saved', async () => {
    const camera = fakeCamera({ exposures: ['file', 'nothing'] })
    const started = camera.capture.start({ ...request, count: 5, exposureSeconds: 5 })

    if (!started.ok) throw new Error(started.reason)

    while (camera.capture.view().run?.counted !== 1) await new Promise(resolve => setTimeout(resolve, 2))
    while (camera.capture.view().run?.secondsLeft === undefined) await new Promise(resolve => setTimeout(resolve, 2))

    expect(await camera.capture.stop()).toBe(true)
    await started.done

    expect(camera.capture.view().last).toMatchObject({ reason: 'stopped', counted: 1, detail: 'Stop pressed, abort sent' })
    expect(camera.script.sent.at(-1)).toEqual({ property: 'CCD_ABORT_EXPOSURE', values: { ABORT: true } })
    expect(camera.capture.view().run).toBeUndefined()
  })

  it('counts a frame in progress when Stop is pressed only if its file appears', async () => {
    const camera = fakeCamera({ exposures: ['nothing'] })
    const started = camera.capture.start({ ...request, count: 2, exposureSeconds: 5 })

    if (!started.ok) throw new Error(started.reason)

    while (camera.capture.view().run?.secondsLeft === undefined) await new Promise(resolve => setTimeout(resolve, 2))
    await camera.capture.stop()
    await started.done

    expect(camera.capture.view().last).toMatchObject({ reason: 'stopped', counted: 0 })
  })

  it('runs the between step before each exposure with the number of frames counted so far', async () => {
    const camera = fakeCamera()
    const seen: number[] = []
    const started = camera.capture.start(request, async frame => {
      seen.push(frame)
      seen.push(camera.script.sent.filter(sent => sent.property === 'CCD_EXPOSURE').length)

      return undefined
    })

    if (!started.ok) throw new Error(started.reason)
    await started.done

    expect(seen).toEqual([0, 0, 1, 1, 2, 2])
    expect(camera.capture.view().last).toMatchObject({ reason: 'done', counted: 3 })
  })

  it('ends the run with the reason the between step gives, before exposing', async () => {
    const camera = fakeCamera()
    const started = camera.capture.start(request, async frame => (frame === 1 ? 'the focuser did not arrive' : undefined))

    if (!started.ok) throw new Error(started.reason)
    await started.done

    expect(camera.capture.view().last).toMatchObject({ reason: 'refused', detail: 'the focuser did not arrive', counted: 1 })
    expect(camera.script.sent.filter(sent => sent.property === 'CCD_EXPOSURE')).toHaveLength(1)
  })

  it('answers Stop with false when nothing is running', async () => {
    expect(await fakeCamera().capture.stop()).toBe(false)
  })

  it('pauses: aborts the frame being exposed without counting it, waits, and retakes it after resume', async () => {
    const camera = fakeCamera({ exposures: ['nothing', 'file', 'file'] })
    const started = camera.capture.start({ ...request, count: 2, exposureSeconds: 5 })

    if (!started.ok) throw new Error(started.reason)

    while (camera.capture.view().run?.secondsLeft === undefined) await new Promise(resolve => setTimeout(resolve, 2))

    expect(camera.capture.pause()).toBe(true)
    await new Promise(resolve => setTimeout(resolve, 20))

    expect(camera.script.sent.at(-1)).toEqual({ property: 'CCD_ABORT_EXPOSURE', values: { ABORT: true } })
    expect(camera.capture.view().run).toMatchObject({ counted: 0, failed: 0 })

    camera.capture.resume()
    await started.done

    expect(camera.capture.view().last).toMatchObject({ reason: 'done', counted: 2, failed: 0 })
  })

  it('lends the camera to one run while paused, then carries the paused run on with its own settings, file and count', async () => {
    const camera = fakeCamera({ exposures: ['file', 'nothing', 'file', 'file'] })
    const target = camera.capture.start({ ...request, count: 2, exposureSeconds: 5 })

    if (!target.ok) throw new Error(target.reason)

    while (camera.capture.view().run?.counted !== 1 || camera.capture.view().run?.secondsLeft === undefined) await new Promise(resolve => setTimeout(resolve, 2))

    expect(camera.capture.start({ ...request, object: 'autofocus', count: 1 })).toMatchObject({ ok: false })
    expect(camera.capture.pause()).toBe(true)
    expect(await camera.capture.whenParked()).toBe(true)

    const lent = camera.capture.start({ ...request, object: 'autofocus', count: 1 })

    if (!lent.ok) throw new Error(lent.reason)

    expect(camera.capture.start({ ...request, object: 'autofocus', count: 1 })).toMatchObject({ ok: false })
    expect(camera.runFile.read()).toMatchObject({ run: target.run, counted: 1 })
    expect(await lent.done).toMatchObject({ run: lent.run, reason: 'done', counted: 1 })
    expect(camera.capture.view().run).toMatchObject({ id: target.run, counted: 1 })
    expect(camera.runFile.read()).toMatchObject({ run: target.run })

    camera.capture.resume()

    expect(await target.done).toMatchObject({ run: target.run, reason: 'done', counted: 2, failed: 0 })
    expect(camera.script.sent.filter(sent => sent.property === 'UPLOAD_SETTINGS').map(sent => sent.values['UPLOAD_PREFIX'])).toEqual(['M-31_dark_001', 'M-31_dark_002', 'autofocus_dark_001', 'M-31_dark_002'])
    expect(camera.runFile.read()).toBeUndefined()
  })

  it('stops the paused run too when Stop is pressed while it lends the camera', async () => {
    const camera = fakeCamera({ exposures: ['nothing', 'nothing'] })
    const target = camera.capture.start({ ...request, count: 2, exposureSeconds: 5 })

    if (!target.ok) throw new Error(target.reason)

    while (camera.capture.view().run?.secondsLeft === undefined) await new Promise(resolve => setTimeout(resolve, 2))

    camera.capture.pause()
    await camera.capture.whenParked()

    const lent = camera.capture.start({ ...request, object: 'autofocus', count: 1, exposureSeconds: 5 })

    if (!lent.ok) throw new Error(lent.reason)

    while (camera.capture.view().run?.secondsLeft === undefined) await new Promise(resolve => setTimeout(resolve, 2))
    await camera.capture.stop()
    await camera.capture.whenIdle()

    expect(await target.done).toMatchObject({ reason: 'stopped' })
    expect(await lent.done).toMatchObject({ reason: 'stopped' })
    expect(camera.capture.view().run).toBeUndefined()
    expect(camera.runFile.read()).toBeUndefined()
  })

  it('says when no run is left, at once when idle and only after a stopped run has ended', async () => {
    const camera = fakeCamera({ exposures: ['file', 'nothing'] })

    await camera.capture.whenIdle()

    const started = camera.capture.start({ ...request, count: 5, exposureSeconds: 5 })

    if (!started.ok) throw new Error(started.reason)

    while (camera.capture.view().run?.secondsLeft === undefined) await new Promise(resolve => setTimeout(resolve, 2))

    let idle = false
    const waiting = camera.capture.whenIdle().then(() => (idle = true))

    expect(idle).toBe(false)
    await camera.capture.stop()
    await waiting

    expect(idle).toBe(true)
    expect(camera.capture.view().run).toBeUndefined()
  })

  it('marks a run found in the run file as interrupted, once, and clears the file', () => {
    const camera = fakeCamera()

    camera.plantRunFile({ run: 'run-old', startedAt: 1, object: 'M 31', frameType: 'light', count: 10, counted: 4 })

    expect(camera.capture.recoverInterrupted()).toMatchObject({ run: 'run-old', reason: 'interrupted', counted: 4 })
    expect(camera.capture.view().last).toMatchObject({ reason: 'interrupted', run: 'run-old' })
    expect(camera.events).toMatchObject([{ kind: 'ended', run: 'run-old', body: { reason: 'interrupted', counted: 4 } }])
    expect(camera.runFile.read()).toBeUndefined()
    expect(camera.capture.recoverInterrupted()).toBeUndefined()
  })

  it('writes the run file while running and does not resume anything on start', async () => {
    const camera = fakeCamera({ exposures: ['file', 'nothing'] })
    const started = camera.capture.start({ ...request, count: 5, exposureSeconds: 5 })

    if (!started.ok) throw new Error(started.reason)

    while (camera.capture.view().run?.counted !== 1) await new Promise(resolve => setTimeout(resolve, 2))

    expect(camera.runFile.read()).toMatchObject({ run: 'run-1', counted: 1, count: 5 })

    while (camera.capture.view().run?.secondsLeft === undefined) await new Promise(resolve => setTimeout(resolve, 2))
    await camera.capture.stop()
    await started.done
  })
})

describe('what a run does with commands that do not work', () => {
  it('goes on with the frames when a setting is refused, and says so', async () => {
    const holder = { camera: undefined as ReturnType<typeof fakeCamera> | undefined }
    const alerts: unknown[] = []
    const camera = fakeCamera({ onEvent: event => void (event.kind === 'exposed' && alerts.push(holder.camera?.capture.view().run?.alert)) })

    holder.camera = camera
    camera.script.refuse.set('CCD_FRAME_TYPE', 'CCD_FRAME_TYPE is kept by the rig file')

    expect(await runToEnd(camera)).toMatchObject({ reason: 'done', counted: 3 })
    expect(alerts[0]).toEqual({ text: 'The rig program refused CCD_FRAME_TYPE: CCD_FRAME_TYPE is kept by the rig file', seconds: undefined })
  })

  it('waits for Stop when the exposure itself is refused, and says so', async () => {
    const camera = fakeCamera()

    camera.script.refuse.set('CCD_EXPOSURE', 'the camera is not connected')

    const started = camera.capture.start(request)

    if (!started.ok) throw new Error(started.reason)

    await until(() => camera.capture.view().run?.alert !== undefined)

    expect(camera.capture.view().run?.alert?.text).toBe('Waiting for you: the rig program refused CCD_EXPOSURE (the camera is not connected)')
    expect(camera.script.sent.filter(sent => sent.property === 'CCD_EXPOSURE')).toHaveLength(1)

    await camera.capture.stop()
    await started.done

    expect(camera.capture.view().last).toMatchObject({ reason: 'stopped', counted: 0 })
  })

  it('keeps waiting when a command gets no answer, lists it as late, and never sends it again', async () => {
    const camera = fakeCamera()

    camera.script.silent.add('CCD_CONTROLS')

    const started = camera.capture.start(request)

    if (!started.ok) throw new Error(started.reason)

    await until(() => camera.capture.view().late.length > 0)

    expect(camera.capture.view().late).toMatchObject([{ device: 'primary', property: 'CCD_CONTROLS' }])
    expect(camera.capture.view().run).toBeDefined()

    await camera.capture.stop()
    await started.done

    expect(camera.capture.view().last).toMatchObject({ reason: 'stopped', counted: 0 })
    expect(camera.script.sent.filter(sent => sent.property === 'CCD_CONTROLS')).toHaveLength(1)
  })

  it('keeps waiting when a command was written but the stream never shows it, says so, and never sends it again', async () => {
    const camera = fakeCamera()

    camera.script.ignore.add('CCD_FRAME_TYPE')

    const started = camera.capture.start(request)

    if (!started.ok) throw new Error(started.reason)

    await until(() => camera.capture.view().run?.alert !== undefined)

    expect(camera.capture.view().run?.alert?.text).toBe('Waiting for the stream to show CCD_FRAME_TYPE')

    await camera.capture.stop()
    await started.done

    expect(camera.capture.view().last).toMatchObject({ reason: 'stopped', counted: 0 })
    expect(camera.script.sent.filter(sent => sent.property === 'CCD_FRAME_TYPE')).toHaveLength(1)
  })

  it('keeps waiting when the exposure command gets no answer, and Stop ends it', async () => {
    const camera = fakeCamera()

    camera.script.silent.add('CCD_EXPOSURE')

    const started = camera.capture.start(request)

    if (!started.ok) throw new Error(started.reason)

    await until(() => camera.capture.view().late.some(command => command.property === 'CCD_EXPOSURE'))
    await camera.capture.stop()
    await started.done

    expect(camera.capture.view().last).toMatchObject({ reason: 'stopped', counted: 0 })
    expect(camera.script.sent.filter(sent => sent.property === 'CCD_EXPOSURE')).toHaveLength(1)
    expect(camera.script.sent.at(-1)?.property).toBe('CCD_ABORT_EXPOSURE')
  })
})

describe('the cooler across frames', () => {
  it('writes the setpoint again only after the cooler is found off', async () => {
    const camera = fakeCamera({ exposures: ['file', 'file', 'file'] })
    const started = camera.capture.start({ ...request, count: 3 })

    if (!started.ok) throw new Error(started.reason)

    while (camera.capture.view().run?.counted !== 1) await new Promise(resolve => setTimeout(resolve, 1))

    camera.set('CCD_COOLER', { COOLER_ON: false, COOLER_OFF: true })
    await started.done

    const coolerWrites = camera.script.sent.filter(sent => sent.property === 'CCD_COOLER' || sent.property === 'CCD_TEMPERATURE')

    expect(coolerWrites.map(sent => sent.property)).toEqual(['CCD_TEMPERATURE', 'CCD_COOLER', 'CCD_TEMPERATURE', 'CCD_COOLER'])
  })

  it('leaves the cooler alone when asked to keep it', async () => {
    const camera = fakeCamera({ omit: ['CCD_COOLER', 'CCD_TEMPERATURE'] })

    await runToEnd(camera, { ...request, cooler: 'keep', setpoint: -10 })

    expect(camera.script.sent.some(sent => sent.property === 'CCD_COOLER' || sent.property === 'CCD_TEMPERATURE')).toBe(false)
  })

  it('turns the cooler off when it is on and the run wants it off, and does not write a setpoint', async () => {
    const camera = fakeCamera()

    camera.set('CCD_COOLER', { COOLER_ON: true, COOLER_OFF: false })
    await runToEnd(camera, { ...request, cooler: 'off', count: 1 })

    expect(camera.script.sent.filter(sent => sent.property === 'CCD_COOLER')).toEqual([{ property: 'CCD_COOLER', values: { COOLER_ON: false, COOLER_OFF: true } }])
    expect(camera.script.sent.some(sent => sent.property === 'CCD_TEMPERATURE')).toBe(false)
  })
})

describe('starting a run', () => {
  it('refuses a run while one is going', async () => {
    const camera = fakeCamera({ exposures: ['nothing'] })
    const started = camera.capture.start({ ...request, exposureSeconds: 5 })

    if (!started.ok) throw new Error(started.reason)

    expect(camera.capture.start(request)).toEqual({ ok: false, reason: 'a capture is already running' })
    await camera.capture.stop()
    await started.done
  })

  it('refuses when the camera is not saving frames on the rig computer', () => {
    const camera = fakeCamera()

    camera.set('UPLOAD_MODE', { UPLOAD_CLIENT: true, UPLOAD_LOCAL: false, UPLOAD_BOTH: false })

    expect(camera.capture.start(request)).toMatchObject({ ok: false, reason: expect.stringContaining('not saving frames on the rig computer') })
  })

  it('starts while the camera is still exposing, and waits for it before the first frame', async () => {
    const camera = fakeCamera()

    camera.set('CCD_EXPOSURE', { CCD_EXPOSURE_VALUE: 30 }, 'Busy')

    const started = camera.capture.start({ ...request, count: 1 })

    if (!started.ok) throw new Error(started.reason)

    await new Promise(resolve => setTimeout(resolve, 20))

    expect(camera.script.sent.some(sent => sent.property === 'CCD_EXPOSURE')).toBe(false)

    camera.set('CCD_EXPOSURE', { CCD_EXPOSURE_VALUE: 0 }, 'Ok')
    await started.done

    expect(camera.capture.view().last).toMatchObject({ reason: 'done', counted: 1 })
  })

  it('refuses when the camera lacks a property the run needs to set', () => {
    expect(fakeCamera({ omit: ['CCD_COOLER'] }).capture.start(request)).toEqual({ ok: false, reason: 'the camera has no CCD_COOLER on the stream' })
  })

  it('refuses a request that is not a capture request', () => {
    expect(fakeCamera().capture.start({ ...request, count: 0 })).toMatchObject({ ok: false })
  })
})
