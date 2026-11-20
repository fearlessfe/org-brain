import { spawnProcess } from '@orca/process-host'
import { createInterface } from 'node:readline'
import { resolve } from 'node:path'
import { z } from 'zod'
import { once } from 'node:events'
import { test as base } from './orca-app'

export const assistantUiTest = (scenario: 'ask-user' | 'plan-work' | 'team-work') =>
  base.extend({
    // oxlint-disable-next-line no-empty-pattern -- The fixture owns an isolated backend process.
    orcaAppExtraEnv: async ({}, provide) => {
      const child = spawnProcess({
        program: process.execPath,
        args: [
          '--import',
          'tsx',
          resolve('cloud/apps/project-assistant/test-support/user-request-ui-server.ts'),
          scenario
        ],
        cwd: process.cwd(),
        env: process.env,
        stdio: 'pipe'
      })
      const lines = createInterface({ input: child.stdout })
      let errors = ''
      child.stderr.on('data', (chunk) => {
        errors = (errors + String(chunk)).slice(-16_000)
      })
      try {
        const [line] = await Promise.race([
          once(lines, 'line', { signal: AbortSignal.timeout(20_000) }),
          once(child, 'exit').then(() => {
            throw new Error(`Question backend exited: ${errors}`)
          })
        ])
        await provide(z.record(z.string(), z.string()).parse(JSON.parse(line)))
      } finally {
        lines.close()
        child.stdin.end()
        if (child.exitCode === null) {
          await once(child, 'exit')
        }
      }
    }
  })
