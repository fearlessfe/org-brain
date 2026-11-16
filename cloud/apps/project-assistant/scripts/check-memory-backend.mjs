import { readdir, readFile, access } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { relative, join } from 'node:path'

const root = fileURLToPath(new URL('../', import.meta.url))
const retired = [
  'src/project-memory',
  'src/ports/memory.ts',
  'src/http/memory-panel-gateway.ts',
  'src/official-memory/legacy-mapping.ts',
  'src/official-memory/egress-gate.ts',
  'src/official-memory/raw-conversations.ts',
  'src/official-memory/synchronization.ts',
  '../../infra/project-assistant/official-memory/orca-proxy.mjs',
  '../../infra/project-assistant/official-memory/Dockerfile.core',
  '../../infra/project-assistant/official-memory/Dockerfile.hub',
  '../../infra/project-assistant/official-memory/Dockerfile.proxy',
  'scripts/real-memory.mjs',
  'scripts/ark-embedding-bridge.mjs',
  '../../infra/project-assistant/memory-core',
  '../../infra/project-assistant/memory-panel',
  '../../infra/project-assistant/connect-memory.py'
]
const failures = []
for (const name of retired) {
  try {
    await access(join(root, name))
    failures.push(`Retired memory implementation exists: ${name}`)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}
async function inspect(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) await inspect(path)
    else if (entry.name.endsWith('.ts') && !/\.(test|test-support)\.ts$/.test(entry.name)) {
      const source = await readFile(path, 'utf8')
      if (
        /project-memory\/|ports\/memory\.js|memory-panel|assertLegacyMemory|officialRouting|reconcileLegacyMappings|project_assistant\.(memory_bindings|memory_history_bindings|workspace_memory_sync|context_sync_outbox)/.test(
          source
        )
      ) {
        failures.push(`Retired memory dependency: ${relative(root, path)}`)
      }
      if (
        entry.name === 'backend-generation.ts' &&
        /createMastraModelPort|options\.(recall|historyRecall)/.test(source)
      ) {
        failures.push('Generation bypasses TencentDB-Agent-Memory')
      }
    }
  }
}
await inspect(join(root, 'src'))
const compose = await readFile(join(root, '../../infra/project-assistant/official-memory/compose.fragment.yaml'), 'utf8')
if (/^\s+(build|entrypoint|command):/m.test(compose)) failures.push('Official memory images must run their stock entrypoints without builds')
if (failures.length) {
  process.stderr.write(failures.join('\n') + '\n')
  process.exitCode = 1
} else {
  process.stdout.write('TencentDB-Agent-Memory is the sole memory backend\n')
}
