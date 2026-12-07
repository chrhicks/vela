import { PillLink } from '../../components/PillLink.tsx'
import { Readings } from '../../components/Readings.tsx'
import { useLocalNow } from '../../rig/clock.ts'
import { useLink } from '../../rig/store.ts'
import { useRigProgramUp } from '../../rig/use-rig-program-up.ts'
import { Checklist } from './Checklist.tsx'
import { checklist } from './checklist.ts'
import { LaunchStep } from './LaunchStep.tsx'
import { rigPcWord } from './live.ts'
import { useChecklist } from './use-checklist.ts'

const secondsBetweenRedraws = 1

export function SetUpStep() {
  const { done, pcPressedAt, toggle } = useChecklist(useLink().night)
  const rigUp = useRigProgramUp()
  const now = useLocalNow(secondsBetweenRedraws * 1000)
  const rigPc = rigPcWord(rigUp, pcPressedAt, now)

  return (
    <LaunchStep step={1} title="Set up" facts={[`${done.size} of ${checklist.length}`]} action={<PillLink to="/launch/bring-up">Next</PillLink>}>
      <Checklist items={checklist} done={done} onToggle={toggle} />

      <Readings rows={[{ label: 'Rig PC', value: rigPc }]} />
    </LaunchStep>
  )
}
