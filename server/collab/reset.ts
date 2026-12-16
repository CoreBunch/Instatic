/**
 * Offline reset of stored collaboration documents: `bun run collab:reset`.
 *
 * Removes rows from `collab_documents` only, so the next editor session
 * reseeds those documents from the draft rows. It runs solely when an operator
 * invokes it with explicit document IDs or `--all`; nothing in the server
 * imports the entry point. The app must be stopped: a running relay keeps its
 * own copies and writes them back. Procedure:
 * docs/reference/database-dialects.md.
 */
import { existsSync } from 'node:fs'
import { parseCollabDocId } from '@core/collab'
import { createDbClient, isSqliteUrl, parseSqlitePath, type DbClient } from '../db'
import {
  deleteAllCollabDocuments,
  deleteCollabDocuments,
  listCollabDocumentIds,
} from '../repositories/collabDocuments'

type ResetTarget = 'all' | readonly string[]

export interface ResetOutcome {
  /** Stored documents that were removed. */
  removed: string[]
  /** Requested IDs that had no stored document. */
  notStored: string[]
}

export function parseResetArgs(args: readonly string[]): ResetTarget {
  if (args.length === 1 && args[0] === '--all') return 'all'
  if (!args.length) throw new Error('Usage: bun run collab:reset <docId>... | --all')
  for (const id of args) {
    if (!parseCollabDocId(id)) throw new Error(`Invalid collaboration document ID: ${id}`)
  }
  return [...new Set(args)]
}

export async function resetCollabDocuments(db: DbClient, target: ResetTarget): Promise<ResetOutcome> {
  return db.transaction(async (tx) => {
    const stored = new Set(await listCollabDocumentIds(tx))
    if (target === 'all') {
      await deleteAllCollabDocuments(tx)
      return { removed: [...stored], notStored: [] }
    }
    const removed = target.filter((id) => stored.has(id))
    await deleteCollabDocuments(tx, removed)
    return { removed, notStored: target.filter((id) => !stored.has(id)) }
  })
}

async function main(): Promise<void> {
  const target = parseResetArgs(process.argv.slice(2))
  const url = process.env['DATABASE_URL']
  if (!url?.trim()) throw new Error('DATABASE_URL is required for collab:reset')
  // Opening a SQLite URL creates the file, so a mistyped path would leave an
  // empty database behind instead of failing.
  if (isSqliteUrl(url) && !existsSync(parseSqlitePath(url))) {
    throw new Error(`No SQLite database at ${parseSqlitePath(url)}`)
  }
  const { db } = createDbClient(url)
  try {
    const { removed, notStored } = await resetCollabDocuments(db, target)
    console.error(`[collab:reset] removed ${removed.length} stored document(s)`)
    for (const id of notStored) console.error(`[collab:reset] no stored document for ${id}`)
  } finally {
    await db.close()
  }
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(`[collab:reset] ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  })
}
