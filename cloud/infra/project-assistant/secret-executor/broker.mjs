import { createExecutionBroker } from './execution-broker.mjs'

const configuration = {
  key: process.env.ORCA_SECRET_EXECUTOR_KEY ?? '',
  image: process.env.ORCA_SECRET_SANDBOX_IMAGE ?? '',
  network: process.env.ORCA_SECRET_SANDBOX_NETWORK ?? 'none',
  networkPolicy: process.env.ORCA_SECRET_NETWORK_POLICY ?? 'none',
  ledger: process.env.ORCA_SECRET_EXECUTOR_LEDGER ?? '/data/operations/ledger',
  port: Number(process.env.ORCA_SECRET_EXECUTOR_PORT ?? 4325),
  timeoutMs: Number(process.env.ORCA_SECRET_COMMAND_TIMEOUT_MS ?? 30_000)
}
if (
  process.platform !== 'linux' ||
  configuration.key.length < 32 ||
  !/^(?:sha256:[a-f0-9]{64}|[a-zA-Z0-9./:_-]+@sha256:[a-f0-9]{64})$/.test(configuration.image) ||
  !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(configuration.network) ||
  (configuration.network !== 'none' && configuration.networkPolicy !== 'public-only') ||
  !Number.isInteger(configuration.port) ||
  configuration.port < 1 ||
  configuration.port > 65535 ||
  !Number.isInteger(configuration.timeoutMs) ||
  configuration.timeoutMs < 1000 ||
  configuration.timeoutMs > 30_000
) {
  throw new Error('Invalid isolated executor configuration')
}
const broker = await createExecutionBroker(configuration)
broker.server.listen(configuration.port, '127.0.0.1')
let stopping = false
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    if (stopping) return
    stopping = true
    const deadline = setTimeout(() => process.exit(1), 15_000)
    deadline.unref()
    void broker.close().then(() => clearTimeout(deadline))
  })
}
