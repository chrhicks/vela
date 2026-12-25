export const reasonOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))
