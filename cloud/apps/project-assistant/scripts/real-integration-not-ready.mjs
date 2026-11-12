const tasks = { postgres: 'P02/P05/P06', model: 'P03', memory: 'P04/P07' }
const target = process.argv[2]
process.stderr.write(
  JSON.stringify({
    status: 'not-executed',
    target,
    reason: `Real integration harness is not implemented; owner: ${tasks[target] ?? 'unknown'}`
  }) + '\n'
)
process.exitCode = 1
