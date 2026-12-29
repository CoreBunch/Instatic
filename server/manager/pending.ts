/**
 * Pending restore: how a snapshot restore or a transfer takes effect.
 *
 * The running server holds the database open and caches state in memory, so
 * data is never swapped under a live process. A restore is instead STAGED:
 * the new database (and, for a transfer, new upload files) sit in the manager
 * directory next to a `pending.json` marker, the process exits with
 * `MANAGER_RESTART_EXIT_CODE`, and the next boot calls
 * {@link applyPendingRestore} BEFORE the database is opened.
 *
 * Rules the apply step holds to:
 *
 *  - The marker says WHAT to do, never WHERE. Every path is derived from the
 *    configured directories at apply time, so a marker cannot point the
 *    process (which may run as root) at arbitrary files.
 *  - Nothing in the uploads tree is touched until the database swap has been
 *    recorded as done. A marker whose staged database is missing is discarded
 *    untouched, never "resumed" into deleting uploads.
 *  - Every step is idempotent and progress is recorded in the marker, so a
 *    crash at any point resumes on the next boot. That includes the database
 *    swap itself: the new file moves staged -> `<db>.incoming` -> live, and
 *    the marker records when that swap has begun.
 *  - On Postgres the database step is one transaction instead of a file
 *    swap: the staged SQLite file is imported by `postgresBridge`, and the
 *    undo copy is the previous database written out as a SQLite file. The
 *    transaction also records which restore it was, so a later boot knows
 *    whether it committed without relying on the marker.
 *  - A failed apply is followed by a running server, so the live data may have
 *    changed by the next boot. Until the new database is in place, every
 *    attempt checks a first copy's destination again.
 *  - A failure never aborts boot. It is recorded for `/info`, the marker
 *    stays, and the server starts: an unreachable server in a restart loop
 *    cannot be repaired by its manager, a reachable one can.
 */
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { Type, safeParseValue, type Static } from '@core/utils/typeboxHelpers'
import { checkpointDatabase, sqlitePathOf } from './database'
import { exportPostgresToSqlite, importSqliteIntoPostgres, lastImportId } from './postgresBridge'
import { managerLayoutProblem } from './config'
import { createDbClient } from '../db'
import { CopyReceipt, emptyTarget, recordCopy } from './firstCopy'
import { isSafeRelativePath, moveFile, passesThroughSymlink, pruneEmptyDirs, resolveRelative, walkFiles } from './fsUtil'
import {
  pendingMarkerPath,
  postgresPreRestorePath,
  preRestorePath,
  restoreErrorPath,
  restoreStagingPath,
  stagedDatabasePath,
  stagedFilesDir,
  transferDir,
} from './paths'

const PendingRestoreSchema = Type.Object({
  kind: Type.Union([Type.Literal('snapshot'), Type.Literal('transfer')]),
  createdAt: Type.String(),
  /**
   * Set once the new database sits beside the live one and the swap is about
   * to begin. From here on, a missing intermediate file means the swap
   * already finished, not that there was nothing to swap.
   */
  databaseSwapStarted: Type.Optional(Type.Boolean()),
  /** Set once the staged database has become the live one. */
  databaseApplied: Type.Boolean(),
  /** When that was, in ms. An upload written later is newer than the staged one. */
  databaseAppliedAt: Type.Optional(Type.Number()),
  firstCopy: Type.Optional(CopyReceipt),
  /**
   * Transfers only: every relative upload path that must exist afterwards.
   * Anything else the previous site left under the uploads root is removed.
   */
  keep: Type.Optional(Type.Array(Type.String())),
  /**
   * Transfers only: the files to remove, listed just before the new database
   * goes in. A file that appears later was added to the new site by a server
   * that ran after a failed attempt, and is not ours to remove.
   */
  strays: Type.Optional(Type.Array(Type.String())),
})

export type PendingRestore = Static<typeof PendingRestoreSchema>

export function hasPendingRestore(managerDir: string): boolean {
  return existsSync(pendingMarkerPath(managerDir))
}

export async function writePendingRestore(managerDir: string, pending: PendingRestore): Promise<void> {
  await mkdir(managerDir, { recursive: true })
  const marker = pendingMarkerPath(managerDir)
  // Write-then-rename so a crash never leaves a truncated marker behind.
  await writeFile(`${marker}.tmp`, `${JSON.stringify(pending)}\n`)
  await rename(`${marker}.tmp`, marker)
}

async function readPendingRestore(managerDir: string): Promise<PendingRestore | null> {
  try {
    const parsed = safeParseValue(PendingRestoreSchema, JSON.parse(await readFile(pendingMarkerPath(managerDir), 'utf-8')))
    return parsed.ok ? parsed.value : null
  } catch {
    return null
  }
}

/** Drop a staged restore and everything staged for it. Live data is untouched. */
export async function discardPendingRestore(managerDir: string): Promise<void> {
  await rm(pendingMarkerPath(managerDir), { force: true })
  await rm(restoreStagingPath(managerDir), { force: true })
  await rm(transferDir(managerDir), { recursive: true, force: true })
  await rm(restoreErrorPath(managerDir), { force: true })
}

/** The recorded reason the last apply did not finish, or null. */
export async function readRestoreError(managerDir: string): Promise<string | null> {
  try {
    const text = (await readFile(restoreErrorPath(managerDir), 'utf-8')).trim()
    return text.length > 0 ? text : null
  } catch {
    return null
  }
}

export interface ApplyPendingOptions {
  managerDir: string
  databaseUrl: string
  uploadsDir: string
}

export type ApplyOutcome =
  | { status: 'none' }
  | { status: 'applied'; kind: PendingRestore['kind'] }
  | { status: 'discarded'; reason: string }
  | { status: 'failed'; reason: string }

/**
 * Apply a staged restore if one exists. Never throws: a failure is recorded
 * (see {@link readRestoreError}), the marker stays for the next boot to
 * retry, and the caller continues booting.
 */
export async function applyPendingRestore(options: ApplyPendingOptions): Promise<ApplyOutcome> {
  if (!hasPendingRestore(options.managerDir)) return { status: 'none' }
  try {
    const outcome = await apply(options)
    if (outcome.status !== 'failed') await rm(restoreErrorPath(options.managerDir), { force: true })
    return outcome
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err)
    await writeFile(restoreErrorPath(options.managerDir), `${reason}\n`).catch(() => undefined)
    return { status: 'failed', reason }
  }
}

/** Names one staged restore, for the record its Postgres import leaves. */
function restoreId(pending: PendingRestore): string {
  return createHash('sha256').update(JSON.stringify([pending.kind, pending.createdAt, pending.firstCopy?.id])).digest('hex')
}

/**
 * Stop a first copy whose destination was filled since it was staged. The
 * host can restart long after staging, and a failed attempt leaves a running
 * server behind.
 */
async function assertFirstCopyTargetEmpty(databaseUrl: string, uploadsDir: string): Promise<void> {
  const { db } = createDbClient(databaseUrl)
  try {
    if (!(await emptyTarget(db, uploadsDir))) throw new Error('First-copy destination is no longer empty.')
  } finally {
    await db.close()
  }
}

/** Record in the marker which uploads belong to the site being replaced. */
async function listStrays(pending: PendingRestore, { managerDir, uploadsDir }: ApplyPendingOptions): Promise<void> {
  if (pending.kind !== 'transfer' || !pending.keep) return
  const keep = new Set(pending.keep)
  pending.strays = (await walkFiles(uploadsDir, managerDir)).map((file) => file.path).filter((path) => !keep.has(path))
  await writePendingRestore(managerDir, pending)
}

async function recordDatabaseApplied(managerDir: string, pending: PendingRestore): Promise<void> {
  pending.databaseApplied = true
  pending.databaseAppliedAt = Date.now()
  await writePendingRestore(managerDir, pending)
}

/** Whether a file was written after `time`. Without a time or a file, no. */
async function writtenAfter(path: string, time: number | undefined): Promise<boolean> {
  const info = await lstat(path).catch(() => null)
  return time !== undefined && info !== null && info.isFile() && info.mtimeMs > time
}

async function apply(options: ApplyPendingOptions): Promise<ApplyOutcome> {
  const { managerDir, uploadsDir } = options
  const pending = await readPendingRestore(managerDir)
  if (!pending) {
    await discardPendingRestore(managerDir)
    return { status: 'discarded', reason: 'the pending-restore marker was unreadable' }
  }

  const dbPath = sqlitePathOf(options.databaseUrl)
  const layoutProblem = managerLayoutProblem(managerDir, uploadsDir, dbPath)
  if (layoutProblem) {
    await discardPendingRestore(managerDir)
    return { status: 'discarded', reason: layoutProblem }
  }

  // 1. Database.
  if (!pending.databaseApplied && !dbPath) {
    // Postgres: the staged SQLite file is imported in one transaction, so
    // there is no half-swapped state to resume. A run that ended between the
    // commit and the marker update left the import's id in the database: that
    // import is finished, not repeated over whatever was written since.
    const importId = restoreId(pending)
    if ((await lastImportId(options.databaseUrl)) !== importId) {
      const staged = pending.kind === 'snapshot' ? restoreStagingPath(managerDir) : stagedDatabasePath(managerDir)
      if (!existsSync(staged)) {
        await discardPendingRestore(managerDir)
        return { status: 'discarded', reason: 'the staged database was missing' }
      }
      if (pending.firstCopy) await assertFirstCopyTargetEmpty(options.databaseUrl, uploadsDir)
      // The undo copy, taken again on every attempt: after a failed one the
      // server ran on this database. Best effort: a database too broken to
      // read is exactly the one a restore is meant to replace. It is written
      // beside its final name, so a copy that fails halfway never stands in
      // for a whole one, and an older undo copy is not kept as if it belonged
      // to this restore.
      const undo = postgresPreRestorePath(managerDir)
      const incoming = `${undo}.incoming`
      await rm(undo, { force: true })
      try {
        if (await exportPostgresToSqlite(options.databaseUrl, incoming)) await rename(incoming, undo)
      } catch (err) {
        console.warn('[manager] no undo copy was kept:', err instanceof Error ? err.message : err)
      }
      await listStrays(pending, options)
      await importSqliteIntoPostgres(options.databaseUrl, staged, importId)
    }
    await recordDatabaseApplied(managerDir, pending)
  }
  if (!pending.databaseApplied && dbPath) {
    const staged = pending.kind === 'snapshot' ? restoreStagingPath(managerDir) : stagedDatabasePath(managerDir)
    // The new database travels staged -> `<db>.incoming` -> live. A run that
    // was killed after the first hop left it at `.incoming`, possibly with the
    // live database already set aside, so that file is the restore to finish.
    // Discarding here instead would boot a server whose database is gone.
    const incoming = `${dbPath}.incoming`
    // A new database still waiting to go in means the live one is not ours
    // yet, even when an earlier attempt began the swap. No live file at all
    // is that attempt cut short between its two renames.
    const waiting = existsSync(staged) || existsSync(incoming)
    if (pending.firstCopy && waiting && (existsSync(dbPath) || !pending.databaseSwapStarted)) {
      await assertFirstCopyTargetEmpty(options.databaseUrl, uploadsDir)
    }
    let swapFinished = false
    if (existsSync(staged)) {
      // Bring the new file into the database's own directory first (a copy
      // when the manager directory is another filesystem). Only then are the
      // live file set aside and the new one renamed in: two same-directory
      // renames.
      await rm(incoming, { force: true })
      await moveFile(staged, incoming)
    } else if (!existsSync(incoming)) {
      if (!pending.databaseSwapStarted) {
        // Nothing was swapped and there is nothing to swap in. Touching the
        // uploads now would pair new files with the old database.
        await discardPendingRestore(managerDir)
        return { status: 'discarded', reason: 'the staged database was missing' }
      }
      // The swap began and its intermediate file is gone: the final rename
      // happened and only recording it was cut short.
      swapFinished = true
    }
    if (!swapFinished) {
      await listStrays(pending, options)
      pending.databaseSwapStarted = true
      await writePendingRestore(managerDir, pending)
      if (existsSync(dbPath)) {
        // Fold the write-ahead log into the file so the undo copy is complete.
        checkpointDatabase(dbPath)
        await rename(dbPath, preRestorePath(dbPath))
      }
      for (const suffix of ['-wal', '-shm', '-journal']) {
        await rm(`${dbPath}${suffix}`, { force: true })
      }
      await mkdir(dirname(dbPath), { recursive: true })
      await rename(incoming, dbPath)
    }
    await recordDatabaseApplied(managerDir, pending)
  }

  // 2. Uploads (transfers only). Strays go first, so a staged file never
  // collides with a leftover directory of the same name (or the reverse).
  if (pending.kind === 'transfer' && pending.keep) {
    const keep = new Set(pending.keep.filter(isSafeRelativePath))
    // Only a marker from a release that did not record the list lacks one.
    if (!pending.strays) await listStrays(pending, options)
    for (const path of pending.strays ?? []) {
      if (!isSafeRelativePath(path) || keep.has(path) || (await passesThroughSymlink(uploadsDir, path))) continue
      await rm(resolveRelative(uploadsDir, path), { force: true })
    }
    await pruneEmptyDirs(uploadsDir, managerDir)
    const stagedDir = stagedFilesDir(managerDir)
    for (const file of await walkFiles(stagedDir)) {
      if (!keep.has(file.path)) continue
      // The manifest was checked for symlinks when the transfer opened, but
      // the tree may have changed since. A path that now passes through one
      // is left unwritten: following it would write outside the uploads root.
      if (await passesThroughSymlink(uploadsDir, file.path)) {
        console.warn(`[manager] skipped ${file.path}: the path passes through a symlink`)
        continue
      }
      const target = resolveRelative(uploadsDir, file.path)
      // Replaced by a server that ran after a failed attempt: a page baked
      // since, or a file uploaded again. What it holds now is the newer one.
      if (await writtenAfter(target, pending.databaseAppliedAt)) continue
      // A directory where a file must go held only strays; it is gone unless
      // the manifest was inconsistent, which open-time validation rejects.
      await rm(target, { recursive: true, force: true })
      await moveFile(resolveRelative(stagedDir, file.path), target)
    }
  }

  // 3. Done: drop the marker last.
  if (pending.firstCopy) await recordCopy(managerDir, pending.firstCopy)
  await rm(transferDir(managerDir), { recursive: true, force: true })
  await rm(restoreStagingPath(managerDir), { force: true })
  await rm(pendingMarkerPath(managerDir), { force: true })
  return { status: 'applied', kind: pending.kind }
}
