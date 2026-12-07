import { Match } from 'effect'

import { clockTime, useLocalNow } from '../rig/clock.ts'
import { linkProblem } from '../rig/link.ts'
import { useLink, useRig } from '../rig/store.ts'
import { ActionLink } from './ActionLink.tsx'
import { Alert } from './Alert.tsx'

const secondsBetweenRedraws = 1

export function LinkAlert() {
  const link = useLink()
  const heardAt = useRig(rig => rig.heardAt)
  const now = useLocalNow(secondsBetweenRedraws * 1000)
  const problem = linkProblem(link, heardAt, now)

  if (problem === undefined) return null

  return Match.valueTags(problem, {
    NoConnection: ({ since }) => <Alert title={`No connection ${clockTime(since)}`} facts={['Cause: no word from Vela', 'Tried: reconnecting', 'Nothing on the rig stopped']} />,
    RigSilent: ({ since }) => (
      <Alert title={since === undefined ? 'Rig not heard' : `Rig silent ${clockTime(since)}`} facts={['Cause: no word from the rig program', 'Tried: waiting']}>
        <ActionLink to="/controls/system">Open system controls</ActionLink>
      </Alert>
    ),
  })
}
