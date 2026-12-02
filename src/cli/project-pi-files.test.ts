import { link, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { piFileTools } from './project-pi-files'

it('keeps host files outside the Pi read and write boundary, including linked files', async () => {
  const tmp = await realpath(await mkdtemp(join(tmpdir(), 'orca-pi-files-')))
  try {
    const cwd = join(tmp, 'workspace')
    const privateDir = join(tmp, 'worker')
    await mkdir(cwd)
    await mkdir(privateDir)
    const credential = join(privateDir, 'host.json')
    await writeFile(credential, 'private')
    await link(credential, join(cwd, 'linked-file'))
    await symlink(privateDir, join(cwd, 'linked-dir'), 'junction')
    const tools = piFileTools(cwd)
    const read = tools.find((tool) => tool.name === 'read_file')!
    const write = tools.find((tool) => tool.name === 'write_file')!
    for (const path of ['../worker/host.json', 'linked-file', 'linked-dir/host.json']) {
      await expect(read.call({ path })).rejects.toThrow()
      await expect(write.call({ path, text: 'changed' })).rejects.toThrow()
    }
    expect(await readFile(credential, 'utf8')).toBe('private')
    await write.call({ path: 'report.md', text: 'delivered' })
    expect(await read.call({ path: 'report.md' })).toBe('delivered')
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
})
