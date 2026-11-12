import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { runProcessSync } from '@orca/process-host'

const root = resolve(import.meta.dirname, '../..')
// Resolve pnpm's symlink so TypeScript uses the contract's Zod 3 instead of desktop Zod 4.
const config = realpathSync(
  resolve(root, 'node_modules/@orca-cloud/project-assistant-contract/tsconfig.build.json')
)
const result = runProcessSync({
  program: process.execPath,
  args: [resolve(root, 'node_modules/typescript/bin/tsc'), '-p', config],
  cwd: root,
  stdio: 'inherit',
  timeoutMs: null
})
process.exitCode = result.code ?? 1
