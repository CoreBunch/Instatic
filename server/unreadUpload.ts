/**
 * How much of an upload the server reads before replying when the handler
 * left it unread. See `discardRequestBody` for why it reads at all.
 */
import type { DbClient } from './db/client'
import { requireAuthenticatedUser } from './auth/authz'
import { discardRequestBody } from './http'

/**
 * Most of an unread upload the server reads for a caller it does not know.
 * Reading is the one thing an anonymous request can make the server do here,
 * so it is bounded well below `maxRequestBodySize`; past it the connection is
 * cut, as it was before replies waited for uploads.
 */
export const ANONYMOUS_UNREAD_UPLOAD_LIMIT = 64 * 1024 * 1024

/**
 * Let the rest of an unread upload arrive before the reply goes out. A
 * signed-in caller's upload is read to its end (a site archive refused for
 * step-up can be far larger than the anonymous limit); anyone else's up to
 * `ANONYMOUS_UNREAD_UPLOAD_LIMIT`.
 */
export async function settleUnreadUpload(req: Request, db: DbClient): Promise<void> {
  if (req.bodyUsed || !req.body || req.body.locked) return
  await discardRequestBody(req, await unreadUploadLimit(req, db))
}

async function unreadUploadLimit(req: Request, db: DbClient): Promise<number> {
  // A declared length within the anonymous limit needs no lookup. A missing
  // or larger one is only honoured for a caller with a live session.
  const declared = Number(req.headers.get('content-length') ?? Number.NaN)
  if (Number.isFinite(declared) && declared <= ANONYMOUS_UNREAD_UPLOAD_LIMIT) {
    return ANONYMOUS_UNREAD_UPLOAD_LIMIT
  }
  try {
    const user = await requireAuthenticatedUser(req, db)
    return user instanceof Response ? ANONYMOUS_UNREAD_UPLOAD_LIMIT : Number.POSITIVE_INFINITY
  } catch (err) {
    console.error('[server] could not resolve the caller of an unread upload:', err)
    return ANONYMOUS_UNREAD_UPLOAD_LIMIT
  }
}
