import { deviceBringUp, guiderHeard, rigProgramUp, type Change as PendingChange } from '../../../../state/bring-up.ts'
import { checkOf } from '../../../../state/autofocus.ts'
import type { FilterAnswer } from '../../../../state/commands.ts'
import type { Value } from '../../../../state/entry.ts'
import type { DeviceName } from '../../../../state/devices.ts'
import type { Operation } from '../../../../state/operations.ts'
import type { RigState } from '../../../../state/rig.ts'
import type { Change, Device } from './devices.ts'

const devices: ReadonlyArray<readonly [name: string, id: DeviceName]> = [
  ['Mount', 'mount'],
  ['Focuser', 'focuser'],
  ['Power box', 'box'],
  ['Camera', 'primary'],
  ['Guide cam', 'guide'],
]

const shown = (value: Value | undefined) => (value === undefined ? '—' : typeof value === 'boolean' ? (value ? 'on' : 'off') : String(value))

const worded = ({ element, from, to }: PendingChange): Change => ({ property: element.replaceAll('_', ' '), from: shown(from), to: shown(to) })

export function liveBringUp(rig: RigState, rigUp: boolean): ReadonlyArray<Device> {
  return [
    { name: 'Rig PC', state: rigUp ? 'up' : 'waiting', changes: [] },
    ...devices.map(([name, id]) => {
      const { status, changes } = deviceBringUp(rig, id)

      return { name, state: status, changes: changes.map(worded) }
    }),
    { name: 'PHD2', state: guiderHeard(rig) ? 'set' : 'waiting', changes: [] },
  ]
}

export interface Ready {
  readonly checklist: { readonly done: number; readonly of: number }
  readonly devices: { readonly set: number; readonly of: number }
  readonly alignArcmin: number | undefined
  readonly alignGood: boolean
  readonly filter: FilterAnswer | undefined
  readonly focusPixels: number | undefined
  readonly focusFound: boolean
  readonly focusedAt: number | undefined
  readonly allGood: boolean
}

export function liveReady(rig: RigState, rigUp: boolean, checklist: { readonly done: number; readonly of: number }, goodArcmin: number | undefined): Ready {
  const states = liveBringUp(rig, rigUp).map(device => device.state)
  const devices = { set: states.filter(state => state === 'set' || state === 'up').length, of: states.length }
  const alignArcmin = rig.alignment.errors.at(-1)?.totalArcmin
  const alignGood = alignArcmin !== undefined && goodArcmin !== undefined && alignArcmin < goodArcmin
  const focus = rig.operations.focus
  const focusFound = focus?.status === 'ended' && focus.ending === 'done' && focus.run === rig.autofocus.run && rig.autofocus.best !== undefined
  const focusPixels = checkOf(rig.autofocus)?.hfd ?? undefined
  const filter = rig.operations.filter

  return {
    checklist,
    devices,
    alignArcmin,
    alignGood,
    filter,
    focusPixels,
    focusFound,
    focusedAt: focus?.status === 'ended' ? focus.endedAt : undefined,
    allGood: checklist.done === checklist.of && devices.set === devices.of && alignGood && filter !== undefined && focusFound,
  }
}

export function focusProgress(focus: Operation | undefined, samples: number, total: number): string {
  if (focus === undefined) return 'Not started'
  if (samples > 0) return `Sample ${samples} of ${total}`

  return focus.status === 'running' ? 'Starting' : 'No samples'
}

export function rigPcWord(rigUp: boolean, pcPressedAt: number | undefined, now: number): string {
  if (rigUp) return 'Up'
  if (pcPressedAt === undefined) return 'Not heard'

  const seconds = Math.max(0, Math.floor((now - pcPressedAt) / 1000))

  return `Booting ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

export const frameSpan = (frames: ReadonlyArray<number>): readonly [string, string] | undefined => {
  const first = frames[0]
  const last = frames.at(-1)

  return first === undefined || last === undefined ? undefined : [`Frame ${first}`, `Frame ${last}`]
}
