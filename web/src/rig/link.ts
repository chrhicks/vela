import { rigProgramUp } from '../../../state/bring-up.ts'
import { serviceNow } from './service-clock.ts'
import type { Link } from './store.ts'

export type LinkProblem = { readonly _tag: 'NoConnection'; readonly since: number } | { readonly _tag: 'RigSilent'; readonly since: number | undefined }

export function linkProblem(link: Link, heardAt: number | undefined, localNow: number): LinkProblem | undefined {
  const lastHeardLocally = link.beat?.receivedAt ?? link.openedAt
  const quietSeconds = (localNow - lastHeardLocally) / 1000

  if (link.status === 'lost' || (link.limits !== undefined && quietSeconds > link.limits.lostAfterSeconds)) return { _tag: 'NoConnection', since: lastHeardLocally }
  if (link.beat === undefined || link.limits === undefined) return undefined

  return rigProgramUp({ heardAt }, serviceNow(link, localNow), link.limits.rigSilentAfterSeconds) ? undefined : { _tag: 'RigSilent', since: heardAt }
}
