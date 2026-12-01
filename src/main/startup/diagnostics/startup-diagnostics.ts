import { createWriteStream, writeSync, type WriteStream } from 'node:fs'

export const STARTUP_DIAGNOSTICS_ENV = 'ORCA_STARTUP_DIAGNOSTICS'

export type StartupDiagnosticSink = (fd: number, text: string) => unknown

export function writeStartupDiagnosticLine(
  message: string,
  write: StartupDiagnosticSink = writeSync
): void {
  try {
    write(2, message.endsWith('\n') ? message : `${message}\n`)
  } catch {
    console.error(message)
  }
}

export function isStartupDiagnosticsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[STARTUP_DIAGNOSTICS_ENV] === '1'
}

function formatStartupDiagnostic(event: string, details: Record<string, unknown>): string {
  const detailText = Object.entries(details)
    .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
    .join(' ')
  return `[startup] ${event}${detailText ? ` ${detailText}` : ''}`
}

export function logStartupDiagnostic(
  event: string,
  details: Record<string, unknown> = {},
  write?: StartupDiagnosticSink
): void {
  writeStartupDiagnosticLine(formatStartupDiagnostic(event, details), write)
}

let milestoneStream: WriteStream | undefined

// Use in-process elapsed milliseconds; stderr-arrival timestamps include pipe buffering jitter.
export function logStartupMilestone(
  event: string,
  details: Record<string, unknown> | (() => Record<string, unknown>) = {}
): void {
  if (isStartupDiagnosticsEnabled()) {
    const t = Math.round(performance.now())
    if (!milestoneStream) {
      // Serialize nonfatal diagnostics off the main loop even when stderr is a file.
      milestoneStream = createWriteStream('', { fd: 2, autoClose: false })
      milestoneStream.on('error', () => {})
    }
    const line = formatStartupDiagnostic(event, {
      t,
      ...(typeof details === 'function' ? details() : details)
    })
    milestoneStream.write(`${line}\n`)
  }
}
