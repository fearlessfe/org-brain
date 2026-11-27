import { cp, mkdir } from 'node:fs/promises'

const target = new URL('../dist/postgres/sql/', import.meta.url)
await mkdir(target, { recursive: true })
await cp(new URL('../src/postgres/sql/', import.meta.url), target, { recursive: true })
await cp(
  new URL('../src/postgres/grant-runtime.sql', import.meta.url),
  new URL('../dist/postgres/grant-runtime.sql', import.meta.url)
)
