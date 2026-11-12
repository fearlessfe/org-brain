export type Migration = {
  version: number
  name: string
  checksum: string
  sql: string
}

// P02 owns ordered SQL and the applied-version ledger; P00 never opens a database.
export const migrations: readonly Migration[] = []
