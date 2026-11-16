import { rm } from 'node:fs/promises'

// tsc leaves deleted source modules behind in an existing output directory.
await rm(new URL('../dist/', import.meta.url), { recursive: true, force: true })
