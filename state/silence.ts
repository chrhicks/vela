import type { Refusal } from './commands.ts'

export type RigSilent = Extract<Refusal, { readonly code: 'rig-silent' }>

export const silentSeconds = (heardAt: number | undefined, now: number): number | undefined => (heardAt === undefined ? undefined : Math.max(0, (now - heardAt) / 1000))

export const rigSilent = (heardAt: number | undefined, now: number, silentAfterSeconds: number): boolean => {
  const seconds = silentSeconds(heardAt, now)

  return seconds === undefined || seconds > silentAfterSeconds
}

export function rigSilence(heardAt: number | undefined, now: number, silentAfterSeconds: number): RigSilent | undefined {
  const seconds = silentSeconds(heardAt, now)

  if (seconds === undefined) return { code: 'rig-silent' }

  return seconds > silentAfterSeconds ? { code: 'rig-silent', seconds: Math.round(seconds) } : undefined
}
