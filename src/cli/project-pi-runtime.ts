import { realpath } from 'node:fs/promises'
import { containsDirectory } from './project-pi-files'
import { isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'

export type PiTool = {
  name: string
  description: string
  parameters: Record<string, unknown>
  call: (args: unknown) => Promise<string>
}
type PiRuntime = {
  probe: (selection: string) => Promise<void>
  execute: (input: {
    selection: string
    database: string
    cwd: string
    prompt: string
    runId: string
    bind: (id: number) => void
    tools: PiTool[]
  }) => Promise<void>
}

export async function loadProjectPi(cwd: string) {
  const home = process.env.ORCA_PROJECT_PI_HOME
  const selection = process.env.ORCA_PROJECT_PI_MODEL
  if (
    !home ||
    !isAbsolute(home) ||
    !selection ||
    !/^(openai|anthropic)\/[^/\s]+$/.test(selection)
  ) {
    throw new Error('Configure the Pi host installation and model.')
  }
  const [install, workspace] = await Promise.all([realpath(home), realpath(cwd)])
  const adapter = join(install, 'index.mjs')
  if (
    containsDirectory(workspace, install) ||
    containsDirectory(install, workspace) ||
    (await realpath(adapter)) !== adapter
  ) {
    throw new Error('Install Pi in a trusted directory outside the worker workspace.')
  }
  const runtime: PiRuntime = await import(pathToFileURL(adapter).href)
  return { runtime, selection }
}

export async function supportsProjectPi(cwd: string) {
  try {
    const { runtime, selection } = await loadProjectPi(cwd)
    await runtime.probe(selection)
    return true
  } catch {
    return false
  }
}
