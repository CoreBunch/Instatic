import { parseCollabDocId } from '@core/collab'
import { createDbClient, type DbClient } from '../db'
import { deleteAllCollabDocuments, deleteCollabDocuments } from '../repositories/collabDocuments'

type ResetTarget = 'all' | readonly string[]

export function parseResetArgs(args: readonly string[]): ResetTarget {
  if (args.length === 1 && args[0] === '--all') return 'all'
  if (!args.length) throw new Error('Usage: bun run collab:reset <docId>... | --all')
  for (const id of args) {
    if (!parseCollabDocId(id)) throw new Error(`Invalid collaboration document ID: ${id}`)
  }
  return [...new Set(args)]
}

export async function resetCollabDocuments(db: DbClient, target: ResetTarget): Promise<void> {
  if (target === 'all') await deleteAllCollabDocuments(db)
  else await deleteCollabDocuments(db, target)
}

async function main(): Promise<void> {
  const target = parseResetArgs(process.argv.slice(2))
  const url = process.env['DATABASE_URL']
  if (!url?.trim()) throw new Error('DATABASE_URL is required for collab:reset')
  const { db } = createDbClient(url)
  try {
    await resetCollabDocuments(db, target)
  } finally {
    await db.close()
  }
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  })
}
