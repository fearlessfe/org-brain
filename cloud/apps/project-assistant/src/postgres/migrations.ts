import { readFileSync } from 'node:fs'

export type Migration = {
  version: number
  name: string
  checksum: string
  sql: string
}

export const migrations: readonly Migration[] = [
  {
    version: 1,
    name: 'project-domain',
    checksum: 'e941c66ccf12ca7bdef5e352befff4b17076138b8ed528c1fdf786da1ce0edbf',
    sql: readFileSync(new URL('./sql/001-project-domain.sql', import.meta.url), 'utf8')
  }
]
