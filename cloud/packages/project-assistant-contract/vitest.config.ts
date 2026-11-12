import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: { name: 'project-assistant-contract', include: ['src/**/*.test.ts'] }
})
