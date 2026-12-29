/** What an email needs to know of its pictures: their size, and the words for whoever does not see them. */
import { mailPicturePaths, type MailContent, type MailPictures } from '@core/mail'
import type { DbClient } from '../db/client'

interface PictureRow {
  public_path: string
  alt_text: string | null
  width: number | null
  height: number | null
}

export async function loadMailPictures(db: DbClient, { format, design }: Pick<MailContent, 'format' | 'design'>): Promise<MailPictures> {
  const paths = format === 'design' ? mailPicturePaths(design) : []
  if (paths.length === 0) return {}
  const places = paths.map((_path, at) => (db.dialect === 'postgres' ? `$${at + 1}` : '?')).join(', ')
  const { rows } = await db.unsafe<PictureRow>(
    `select public_path, alt_text, width, height from media_assets where public_path in (${places}) and deleted_at is null`,
    paths,
  )
  return Object.fromEntries(rows.map((row) => [row.public_path, { alt: row.alt_text ?? '', width: row.width, height: row.height }]))
}
