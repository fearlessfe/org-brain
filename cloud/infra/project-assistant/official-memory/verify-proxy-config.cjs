const { readFileSync } = require('node:fs')
const { load } = require('js-yaml')

function injectionDisabled() {
  try {
    const config = load(readFileSync('/data/config.yaml', 'utf8'))
    const memory = config?.tdai?.memory
    return memory?.inject === false && memory.recallL1 === false && memory.injectL2L3 === false
  } catch {
    // YAML errors may include private configuration values.
    return false
  }
}

if (!injectionDisabled()) {
  throw new Error('Cannot verify that automatic memory injection is disabled')
}
