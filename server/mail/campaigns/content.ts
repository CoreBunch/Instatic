import { Type } from '@sinclair/typebox'
import { EMPTY_MAIL_CONTENT, MailContentSchema, parseMailDesign, type MailContent } from '@core/mail'
import { getErrorMessage } from '@core/utils/errorMessage'
import { safeParseValue } from '@core/utils/typeboxHelpers'

/** Read stored content. A design that can no longer be read is dropped, and its email then says it needs one. */
export function readStoredContent(raw: unknown): MailContent {
  const parsed = safeParseValue(Type.Partial(MailContentSchema), raw)
  if (!parsed.ok) return EMPTY_MAIL_CONTENT
  const stored = { ...EMPTY_MAIL_CONTENT, ...parsed.value }
  if (stored.design === null) return { ...stored, design: null }
  try {
    return { ...stored, design: parseMailDesign(stored.design) }
  } catch (err) {
    console.error('[mail] a stored email design could not be read:', getErrorMessage(err, 'unknown error'))
    return { ...stored, design: null }
  }
}
