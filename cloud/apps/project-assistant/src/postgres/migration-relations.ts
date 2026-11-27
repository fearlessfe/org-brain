import type { Migration } from './migrations.js'

export type MigrationRelations = {
  tables: string[]
  views: string[]
  sequences: string[]
}

function stripSqlComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ')
}

export function extractMigrationRelations(
  entries: readonly Pick<Migration, 'sql'>[]
): MigrationRelations {
  const tables = new Set<string>()
  const views = new Set<string>()
  const sequences = new Set<string>()
  const pattern =
    /\b(CREATE|DROP|ALTER)\s+(?:OR\s+REPLACE\s+)?(TABLE|VIEW|SEQUENCE)\s+(?:IF\s+(?:NOT\s+)?EXISTS\s+)?project_assistant\.([a-z_][a-z0-9_]*)\b(?:\s+RENAME\s+TO\s+([a-z_][a-z0-9_]*))?/gi

  for (const entry of entries) {
    const cleaned = stripSqlComments(entry.sql)
    for (const match of cleaned.matchAll(pattern)) {
      const action = match[1]?.toUpperCase()
      const kind = match[2]?.toUpperCase()
      const name = match[3]?.toLowerCase()
      if (!action || !kind || !name) continue
      const target = kind === 'TABLE' ? tables : kind === 'VIEW' ? views : sequences
      if (action === 'CREATE') target.add(name)
      else if (action === 'DROP') target.delete(name)
      else if (match[4]) {
        target.delete(name)
        target.add(match[4].toLowerCase())
      }
    }
  }

  return {
    tables: [...tables],
    views: [...views],
    sequences: [...sequences]
  }
}
