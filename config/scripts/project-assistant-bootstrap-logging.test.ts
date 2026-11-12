import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { createStartupDiagnosticsBanner } from '../../electron.vite.config'

function captureDiagnostics(argv: string[]) {
  const lines: string[] = []
  runInNewContext(createStartupDiagnosticsBanner('index.js'), {
    URL,
    URLSearchParams,
    require: (name: string) => {
      if (name !== 'node:fs') {
        throw new Error('Unexpected bootstrap dependency')
      }
      return { writeSync: (_fd: number, line: string) => lines.push(line) }
    },
    process: {
      env: { ORCA_STARTUP_DIAGNOSTICS: '1' },
      pid: 1,
      ppid: 0,
      execPath: 'test-electron',
      argv,
      stderr: { write: (line: string) => lines.push(line) },
      once() {},
      on() {}
    }
  })
  return lines.join('')
}

describe('authentication callbacks in bootstrap diagnostics', () => {
  it.each([
    'orca://project-assistant/auth?code=private-code&state=private-state',
    'https://assistant.test/auth#access_token=private-code&refresh_token=private-state'
  ])('redacts callback credentials before application imports: %s', (callback) => {
    const output = captureDiagnostics(['orca', callback, '--background'])
    expect(output).not.toContain('private-code')
    expect(output).not.toContain('private-state')
    expect(output).toContain('<redacted>')
    expect(output).toContain('--background')
  })

  it('keeps ordinary startup arguments useful', () => {
    expect(captureDiagnostics(['orca', '--serve', 'https://example.test/?page=2'])).toContain(
      'https://example.test/?page=2'
    )
  })
})
