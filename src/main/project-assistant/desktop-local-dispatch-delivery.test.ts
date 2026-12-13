import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import {
  captureDesktopDispatchDeliveryBaseline,
  verifyDesktopDispatchDeliveryPolicy
} from './desktop-local-dispatch-delivery'

const execFileAsync = promisify(execFile)

it('refuses committed or pushed delivery from a desktop local dispatch', async () => {
  const repo = await mkdtemp(join(tmpdir(), 'orca-desktop-dispatch-delivery-'))
  try {
    await execFileAsync('git', ['init', '-b', 'main'], { cwd: repo })
    await execFileAsync('git', ['config', 'user.email', 'test@orca.local'], { cwd: repo })
    await execFileAsync('git', ['config', 'user.name', 'Orca Test'], { cwd: repo })
    await writeFile(join(repo, 'README.md'), 'initial\n', 'utf8')
    await execFileAsync('git', ['add', 'README.md'], { cwd: repo })
    await execFileAsync('git', ['commit', '-m', 'init'], { cwd: repo })
    const baseline = await captureDesktopDispatchDeliveryBaseline(repo)

    await writeFile(join(repo, 'README.md'), 'committed\n', 'utf8')
    await execFileAsync('git', ['add', 'README.md'], { cwd: repo })
    await execFileAsync('git', ['commit', '-m', 'disallowed'], { cwd: repo })
    await expect(verifyDesktopDispatchDeliveryPolicy(repo, baseline)).resolves.toMatch(
      /agent committed/i
    )

    await execFileAsync('git', ['reset', '--hard', baseline.baseHeadSha], { cwd: repo })
    await expect(verifyDesktopDispatchDeliveryPolicy(repo, baseline)).resolves.toBeNull()
    await execFileAsync('git', ['update-ref', 'refs/remotes/origin/disallowed', 'HEAD'], {
      cwd: repo
    })
    await expect(verifyDesktopDispatchDeliveryPolicy(repo, baseline)).resolves.toMatch(
      /remote refs changed/i
    )
  } finally {
    await rm(repo, { recursive: true, force: true })
  }
})
