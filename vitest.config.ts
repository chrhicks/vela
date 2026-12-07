import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'state/**/*.test.ts', 'web/src/**/*.test.ts'],
  },
})
