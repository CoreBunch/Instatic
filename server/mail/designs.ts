/**
 * Email designs the owner saved to start other emails from (`mail_designs`).
 * A copy each way: changing an email never changes the saved design, nor the
 * other way round.
 */
import { nanoid } from 'nanoid'
import { MailDesignError, parseMailDesign, type MailDesign, type MailDesignPurpose, type SavedMailDesignInput } from '@core/mail'
import { isoDate, nowIso } from '@core/utils/isoDate'
import type { DbClient } from '../db/client'

export const MAX_SAVED_DESIGNS = 100

interface SavedMailDesign {
  id: string
  name: string
  purpose: MailDesignPurpose
  design: MailDesign
  createdAt: string
}

interface DesignRow {
  id: string
  name: string
  purpose: string
  design_json: unknown
  created_at: string | Date
}

/** Every saved design that can still be read, newest first. */
export async function listMailDesigns(db: DbClient): Promise<SavedMailDesign[]> {
  const { rows } = await db<DesignRow>`select id, name, purpose, design_json, created_at from mail_designs order by created_at desc, id`
  return rows.flatMap((row) => {
    try {
      const design = parseMailDesign(row.design_json)
      return [{ id: row.id, name: row.name, purpose: row.purpose === 'account' ? 'account' as const : 'broadcast' as const, design, createdAt: isoDate(row.created_at) }]
    } catch (err) {
      if (!(err instanceof MailDesignError)) throw err
      console.error(`[mail] saved design ${row.id} cannot be read:`, err)
      return []
    }
  })
}

/** False when there is no room for another one. */
export async function saveMailDesign(db: DbClient, input: Omit<SavedMailDesignInput, 'design'> & { design: MailDesign }, actorUserId: string): Promise<boolean> {
  const { rows } = await db<{ total: number }>`select count(*) as total from mail_designs`
  if (Number(rows[0]?.total ?? 0) >= MAX_SAVED_DESIGNS) return false
  await db`
    insert into mail_designs (id, name, purpose, design_json, created_by_user_id, created_at)
    values (${nanoid()}, ${input.name.trim()}, ${input.purpose}, ${input.design}, ${actorUserId}, ${nowIso()})
  `
  return true
}

export async function deleteMailDesign(db: DbClient, id: string): Promise<boolean> {
  const { rowCount } = await db`delete from mail_designs where id = ${id}`
  return rowCount > 0
}
