import { Effect, Match, Result, Stream } from 'effect'
import { useSyncExternalStore } from 'react'
import type { NightName } from '../../../state/entries.ts'
import type { ControlsLimits, LaunchLimits, LinkLimits, PickerLimits, StartToken } from '../../../state/feed.ts'
import type { FirstFramesLimits } from '../../../state/first-frames-check.ts'
import { advance, emptyRig, type RigState } from '../../../state/rig.ts'
import { feedEvents, type FeedEvent } from './feed.ts'

export interface Beat {
  readonly at: number
  readonly receivedAt: number
}

export interface Link {
  readonly startToken: StartToken | undefined
  readonly status: 'connecting' | 'open' | 'lost'
  readonly beat: Beat | undefined
  readonly limits: LinkLimits | undefined
  readonly night: NightName | undefined
  readonly launch: LaunchLimits | undefined
  readonly picker: PickerLimits | undefined
  readonly controls: ControlsLimits | undefined
  readonly firstFrames: FirstFramesLimits | undefined
  readonly openedAt: number
}

interface Store {
  readonly rig: RigState
  readonly link: Link
}

let store: Store = { rig: emptyRig, link: { startToken: undefined, status: 'connecting', beat: undefined, limits: undefined, night: undefined, launch: undefined, picker: undefined, controls: undefined, firstFrames: undefined, openedAt: Date.now() } }

const changeListeners = new Set<() => void>()

const updateStore = (change: (current: Store) => Store) =>
  Effect.sync(() => {
    store = change(store)
    for (const listener of changeListeners) listener()
  })

const reloadPage = Effect.sync(() => window.location.reload())

const logProblem = (line: string) => Effect.sync(() => console.error(`vela: ${line}`))

const applyFeedEvent = (event: FeedEvent): Effect.Effect<void> =>
  Match.valueTags(event, {
    State: ({ bootstrap, receivedAt }) =>
      Effect.suspend(() =>
        store.link.startToken !== undefined && store.link.startToken !== bootstrap.token
          ? reloadPage
          : updateStore(current => ({ rig: bootstrap.state, link: { ...current.link, startToken: bootstrap.token, status: 'open', limits: bootstrap.limits, night: bootstrap.night, launch: bootstrap.launch, picker: bootstrap.picker, controls: bootstrap.controls, firstFrames: bootstrap.firstFrames, beat: { at: bootstrap.at, receivedAt } } })),
      ),
    Entry: ({ entry }) =>
      Effect.suspend(() => Effect.fromResult(advance(store.rig, entry))).pipe(
        Effect.flatMap(rig => updateStore(current => ({ ...current, rig }))),
        Effect.catchTags({
          MalformedEntry: error => logProblem(`${error.kind} #${error.seq} is malformed: ${error.issue}`),
          MalformedReading: error => logProblem(`device reading #${error.seq} is malformed: ${error.issue}`),
        }),
      ),
    Heartbeat: ({ at, night, receivedAt }) => updateStore(current => ({ ...current, link: { ...current.link, night, beat: { at, receivedAt } } })),
    Lost: () => updateStore(current => ({ ...current, link: { ...current.link, status: 'lost' } })),
  })

export const followFeed = (address: string): Effect.Effect<void> =>
  feedEvents(address).pipe(
    Stream.runForEach(read =>
      Result.match(read, {
        onSuccess: applyFeedEvent,
        onFailure: error => Match.valueTags(error, { FeedUnreadable: ({ event, issue }) => logProblem(`a ${event} message could not be read: ${issue}`) }),
      }),
    ),
  )

const subscribe = (listener: () => void) => {
  changeListeners.add(listener)

  return () => void changeListeners.delete(listener)
}

export const useRig = <Slice>(select: (rig: RigState) => Slice): Slice => useSyncExternalStore(subscribe, () => select(store.rig))

export const useLink = (): Link => useSyncExternalStore(subscribe, () => store.link)
