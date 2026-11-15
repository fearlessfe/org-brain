export const EXECUTOR_PROTOCOL = 'orca-cloud-secret-executor-v1'
export const MAX_EXECUTION_BODY_BYTES = 1024 * 1024
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
const visible = /^[^\p{Cc}\p{Cf}\u2028\u2029]*$/u

function object(value, keys) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  )
}
function text(value, maximum) {
  return typeof value === 'string' && value.length <= maximum && visible.test(value)
}
export function parseExecution(value) {
  if (
    !object(value, [
      'protocol',
      'operationId',
      'subject',
      'credentialName',
      'command',
      'valueBase64'
    ]) ||
    value.protocol !== EXECUTOR_PROTOCOL ||
    !uuid.test(value.operationId) ||
    !uuid.test(value.subject) ||
    !text(value.credentialName, 120) ||
    !/^[a-z0-9][a-z0-9._-]*$/i.test(value.credentialName) ||
    !object(value.command, ['program', 'argv', 'cwd', 'delivery'])
  ) {
    throw new Error('Invalid execution request')
  }
  const command = value.command
  if (
    !text(command.program, 4096) ||
    !command.program.startsWith('/') ||
    !Array.isArray(command.argv) ||
    command.argv.length > 64 ||
    !command.argv.every((item) => text(item, 4096)) ||
    command.cwd !== '/work'
  ) {
    throw new Error('Invalid sandbox command')
  }
  const delivery = command.delivery
  if (
    !(object(delivery, ['kind']) && delivery.kind === 'stdin') &&
    !(
      object(delivery, ['kind', 'name']) &&
      delivery.kind === 'env' &&
      typeof delivery.name === 'string' &&
      /^[A-Z][A-Z0-9_]{0,79}$/.test(delivery.name)
    )
  ) {
    throw new Error('Invalid credential delivery')
  }
  if (typeof value.valueBase64 !== 'string' || value.valueBase64.length > 87_384) {
    throw new Error('Invalid credential bytes')
  }
  const bytes = Buffer.from(value.valueBase64, 'base64')
  if (!bytes.length || bytes.length > 65_536 || bytes.toString('base64') !== value.valueBase64) {
    bytes.fill(0)
    throw new Error('Invalid credential bytes')
  }
  if (delivery.kind === 'env') {
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      if (text.includes('\0')) throw new Error('Invalid environment value')
    } catch {
      bytes.fill(0)
      throw new Error('Invalid environment value')
    }
  }
  return { ...value, bytes }
}
