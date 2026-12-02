import { realpathSync } from 'node:fs'
import ts from 'typescript-api'

const config = realpathSync(
  'node_modules/@orca-cloud/project-assistant-contract/tsconfig.build.json'
)
const report = (error) => console.error(ts.flattenDiagnosticMessageText(error.messageText, '\n'))
const parsed = ts.getParsedCommandLineOfConfigFile(
  config,
  {},
  { ...ts.sys, onUnRecoverableConfigFileDiagnostic: report }
)
if (!parsed) {
  process.exit(1)
}
const program = ts.createProgram(parsed.fileNames, parsed.options)
const errors = [...parsed.errors, ...ts.getPreEmitDiagnostics(program)]
if (errors.length) {
  errors.forEach(report)
  process.exit(1)
}
const result = program.emit()
result.diagnostics.forEach(report)
process.exitCode = result.emitSkipped || result.diagnostics.length ? 1 : 0
