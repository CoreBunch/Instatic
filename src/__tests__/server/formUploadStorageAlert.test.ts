/**
 * Owners are emailed when form upload storage is nearly full and when a
 * visitor's file is refused for lack of room: once per crossing, and only
 * when the site can send email.
 */
import { afterEach, expect, test } from 'bun:test'
import { resetPublicFormChallenges } from '../../../server/forms/challenge'
import {
  publicFormPerFormRateLimit,
  publicFormPerIpRateLimit,
  publicFormUploadPerIpRateLimit,
} from '../../../server/forms/rateLimit'
import {
  UPLOAD_STORAGE_FULL_MAIL_KEY,
  UPLOAD_STORAGE_NEAR_MAIL_KEY,
} from '../../../server/forms/storageAlert'
import { flushBackgroundMail } from '../../../server/mail/background'
import { createMailConnector } from '../../../server/mail/connectors'
import { saveMailDefaults } from '../../../server/mail/defaults'
import { drainMailQueue } from '../../../server/mail/delivery'
import { getMailTemplateDefinition } from '@core/mail'
import { formWithUpload, UPLOAD_FIXTURE_PDF as pdf } from '../helpers/formWithUpload'

const STORAGE_ENV = 'INSTATIC_FORM_UPLOAD_STORAGE_MB'
const realNodeEnv = process.env.NODE_ENV

function resetLimits(): void {
  publicFormPerIpRateLimit.reset('unknown')
  publicFormPerFormRateLimit.reset('unknown|files')
  publicFormUploadPerIpRateLimit.reset('unknown')
}

afterEach(async () => {
  await flushBackgroundMail()
  delete process.env[STORAGE_ENV]
  process.env.NODE_ENV = realNodeEnv
  resetLimits()
  resetPublicFormChallenges()
})

/** Room for `copies` copies of the fixture file. */
function allowCopies(copies: number): void {
  process.env[STORAGE_ENV] = String((pdf.length * copies) / (1024 * 1024))
}

type Form = Awaited<ReturnType<typeof formWithUpload>>

async function setUpEmail(form: Form): Promise<string> {
  const { rows } = await form.h.db<{ id: string; email: string }>`select id, email from users limit 1`
  const owner = rows[0]
  const connector = await createMailConnector(
    form.h.db,
    { kind: 'smtp', label: 'Relay', config: { host: 'smtp.example.com', port: 587, username: 'mailer' }, secret: 'secret' },
    owner.id,
  )
  await saveMailDefaults(
    form.h.db,
    { defaultConnectorId: connector.id, fromAddress: 'hello@example.com', fromName: 'Example', replyTo: '' },
    owner.id,
  )
  return owner.email
}

/** Deliver what is queued and return it. */
async function delivered(form: Form): Promise<Array<{ to: string; subject: string; text: string }>> {
  await flushBackgroundMail()
  const sent: Array<{ to: string; subject: string; text: string }> = []
  const later = Date.now() + 5_000
  await drainMailQueue(form.h.db, {
    now: () => later,
    random: () => 0.5,
    paceMs: 0,
    carrier: async (_connector, _sender, mail) => {
      sent.push({ to: mail.to, subject: mail.subject, text: mail.text })
      return null
    },
  })
  return sent
}

test('both emails are templates an owner can edit', () => {
  expect(getMailTemplateDefinition(UPLOAD_STORAGE_NEAR_MAIL_KEY)?.group).toBe('Forms')
  expect(getMailTemplateDefinition(UPLOAD_STORAGE_FULL_MAIL_KEY)?.group).toBe('Forms')
})

test('owners get one email when storage passes 80 percent and one when a file is refused', async () => {
  const form = await formWithUpload()
  try {
    const owner = await setUpEmail(form)
    // Room for ten copies: the first seven leave space, the eighth passes 80 percent.
    allowCopies(10)
    for (let i = 0; i < 7; i += 1) {
      resetLimits()
      expect((await form.upload()).status).toBe(200)
    }
    expect(await delivered(form)).toEqual([])

    resetLimits()
    expect((await form.upload()).status).toBe(200)
    const near = await delivered(form)
    expect(near).toHaveLength(1)
    expect(near[0].to).toBe(owner)
    expect(near[0].subject).toContain('80% full')
    expect(near[0].text).toContain(`${pdf.length * 8} B of the ${pdf.length * 10} B`)

    // Still above 80 percent: nothing more is said while files keep fitting.
    resetLimits()
    expect((await form.upload()).status).toBe(200)
    resetLimits()
    expect((await form.upload()).status).toBe(200)
    expect(await delivered(form)).toEqual([])

    // The first refused file is reported, later ones are not.
    resetLimits()
    expect((await form.upload()).status).toBe(507)
    const full = await delivered(form)
    expect(full).toHaveLength(1)
    expect(full[0].to).toBe(owner)
    expect(full[0].subject).toContain('being refused')
    resetLimits()
    expect((await form.upload()).status).toBe(507)
    expect(await delivered(form)).toEqual([])

    // A submission without files changes nothing.
    expect((await form.plain()).status).toBe(200)
    expect(await delivered(form)).toEqual([])
  } finally {
    await form.h.cleanup()
  }
})

test('a file refused while smaller ones would still fit is reported as refused', async () => {
  const form = await formWithUpload()
  try {
    await setUpEmail(form)
    allowCopies(1.5)
    expect((await form.upload()).status).toBe(200)
    // 66 percent used: no warning yet.
    expect(await delivered(form)).toEqual([])
    resetLimits()
    expect((await form.upload()).status).toBe(507)
    const sent = await delivered(form)
    expect(sent.map((mail) => mail.subject)).toEqual([expect.stringContaining('being refused')])
  } finally {
    await form.h.cleanup()
  }
})

test('the warning is sent again after space was freed and storage fills up once more', async () => {
  const form = await formWithUpload()
  try {
    await setUpEmail(form)
    allowCopies(1.2)
    expect((await form.upload()).status).toBe(200)
    expect(await delivered(form)).toHaveLength(1)

    // The limit is raised: the next stored upload sees room and forgets the warning.
    allowCopies(10)
    resetLimits()
    expect((await form.upload()).status).toBe(200)
    expect(await delivered(form)).toEqual([])

    allowCopies(3.5)
    resetLimits()
    expect((await form.upload()).status).toBe(200)
    const again = await delivered(form)
    expect(again.map((mail) => mail.subject)).toEqual([expect.stringContaining('% full')])
  } finally {
    await form.h.cleanup()
  }
})

test('nothing is sent or remembered until email is set up, then the due email goes out', async () => {
  const form = await formWithUpload()
  try {
    process.env.NODE_ENV = 'production'
    allowCopies(2.2)
    expect((await form.upload()).status).toBe(200)
    resetLimits()
    expect((await form.upload()).status).toBe(200)
    await flushBackgroundMail()
    const marker = await form.h.db<{ level: string }>`select level from form_upload_storage_alert`
    expect(marker.rows).toEqual([])

    await setUpEmail(form)
    resetLimits()
    expect((await form.upload()).status).toBe(507)
    expect((await delivered(form)).map((mail) => mail.subject)).toEqual([expect.stringContaining('being refused')])
  } finally {
    await form.h.cleanup()
  }
})

test('uploads switched off send nothing', async () => {
  const form = await formWithUpload()
  try {
    await setUpEmail(form)
    process.env[STORAGE_ENV] = '0'
    expect((await form.upload()).status).toBe(507)
    expect(await delivered(form)).toEqual([])
  } finally {
    await form.h.cleanup()
  }
})
