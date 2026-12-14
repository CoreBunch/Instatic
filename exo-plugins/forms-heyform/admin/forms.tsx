// Launch CMS admin page: Forms (HeyForm at apply.exoent.co).
// Three parts: the forms you have (with numbers), a new form from a template, and a tracked-link builder.
import { useEffect, useMemo, useState } from 'react'
import { usePluginRoutes } from '@instatic/host-hooks'
import { Alert, Button, Card, Code, Heading, Input, Select, Stack, Text } from '@instatic/host-ui'
import { buttonSnippet, trackedLink, type LinkInput } from './link'

interface FormRow {
  id: string
  name: string
  totalSubmissions: number
  active: boolean
  visits30d: number | null
  submissions30d: number | null
  completeRate30d: number | null
  averageSeconds: number | null
  editUrl: string
  resultsUrl: string
}
interface Status {
  configured: boolean
  heyformUrl: string
  siteUrl: string
  templates: { id: string; label: string; description: string }[]
}

const num = (v: number | null | undefined, suffix = '') => (v == null ? '–' : `${Math.round(v)}${suffix}`)

function copy(text: string, done: (msg: string) => void) {
  navigator.clipboard.writeText(text).then(
    () => done('Copied'),
    () => done('Select the text and copy it'),
  )
}

const cell = { padding: '10px 12px', borderBottom: '1px solid var(--color-border, rgba(0,0,0,0.08))', textAlign: 'left' as const }

export default function FormsPage() {
  const routes = usePluginRoutes()
  const [status, setStatus] = useState<Status | null>(null)
  const [forms, setForms] = useState<FormRow[] | null>(null)
  const [error, setError] = useState('')
  const [pages, setPages] = useState<string[]>(['home'])
  const [note, setNote] = useState('')

  // new form
  const [template, setTemplate] = useState('lead-magnet')
  const [name, setName] = useState('')
  const [deliverUrl, setDeliverUrl] = useState('')
  const [videoUrl, setVideoUrl] = useState('')
  const [creating, setCreating] = useState(false)
  const [created, setCreated] = useState<{ name: string; url: string; editUrl: string; leadRouter: boolean } | null>(null)

  // link builder
  const [link, setLink] = useState<Omit<LinkInput, 'origin'>>({ formId: '', placement: 'site', page: 'home', where: 'hero' })
  const [label, setLabel] = useState('Request an introduction')

  async function load() {
    setError('')
    const s = await (await routes.fetch('/status')).json()
    setStatus(s)
    routes.fetch('/pages').then((r) => r.json()).then((p) => p.pages && setPages(p.pages)).catch(() => {})
    if (!s.configured) {
      setForms([])
      return
    }
    const f = await (await routes.fetch('/forms')).json()
    if (!f.ok) {
      setError(f.error || 'Could not load forms.')
      setForms([])
      return
    }
    setForms(f.forms)
    setLink((l) => (l.formId ? l : { ...l, formId: f.forms[0]?.id || '' }))
  }

  useEffect(() => {
    load().catch((e) => setError(String(e?.message || e)))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function create() {
    setCreating(true)
    setCreated(null)
    setError('')
    try {
      const r = await (
        await routes.fetch('/forms', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ template, name, deliverUrl, videoUrl }),
        })
      ).json()
      if (!r.ok) throw new Error(r.error || 'Could not create the form.')
      setCreated({ ...r.form, leadRouter: r.leadRouter })
      setLink((l) => ({ ...l, formId: r.form.id }))
      await load()
    } catch (e: any) {
      setError(String(e?.message || e))
    } finally {
      setCreating(false)
    }
  }

  const origin = status?.heyformUrl || 'https://apply.exoent.co'
  const url = useMemo(() => (link.formId ? trackedLink({ origin, ...link }) : ''), [origin, link])
  const set = (patch: Partial<LinkInput>) => setLink((l) => ({ ...l, ...patch }))
  const chosen = status?.templates.find((t) => t.id === template)

  return (
    <Stack gap={20}>
      <Text variant="muted">
        Your HeyForm forms at {origin.replace(/^https?:\/\//, '')}. Every submission goes through the lead router: PostHog,
        the Flow OS pipeline, an instant alert and the confirmation email, once each is switched on.
      </Text>

      {error && <Alert tone="danger" title="Something went wrong">{error}</Alert>}
      {status && !status.configured && (
        <Alert tone="warning" title="Connect HeyForm">
          Add the HeyForm login in Plugins → Exo Forms (HeyForm) → Settings to see your forms and create new ones. The link
          builder below works without it: paste a form id.
        </Alert>
      )}

      <Card padding={16} bordered>
        <Stack gap={12}>
          <Stack direction="row" justify="between" align="center">
            <Heading level={3}>Your forms</Heading>
            <Button variant="ghost" size="sm" onClick={() => load().catch((e) => setError(String(e)))}>
              Refresh
            </Button>
          </Stack>
          {forms === null ? (
            <Text variant="muted">Loading…</Text>
          ) : forms.length === 0 ? (
            <Text variant="muted">No forms to show yet.</Text>
          ) : (
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
              <thead>
                <tr>
                  <th style={cell}>Form</th>
                  <th style={cell}>Visits (30d)</th>
                  <th style={cell}>Submissions (30d)</th>
                  <th style={cell}>Completion</th>
                  <th style={cell}>Avg time</th>
                  <th style={cell}>All time</th>
                  <th style={cell} />
                </tr>
              </thead>
              <tbody>
                {forms.map((f) => (
                  <tr key={f.id}>
                    <td style={cell}>
                      <Text variant="strong">{f.name}</Text>
                      <div>
                        <Text variant="mono" size="sm">{f.id}</Text>
                      </div>
                    </td>
                    <td style={cell}>{num(f.visits30d)}</td>
                    <td style={cell}>{num(f.submissions30d)}</td>
                    <td style={cell}>{num(f.completeRate30d, '%')}</td>
                    <td style={cell}>{f.averageSeconds == null ? '–' : `${Math.round(f.averageSeconds / 60)}m ${Math.round(f.averageSeconds % 60)}s`}</td>
                    <td style={cell}>{f.totalSubmissions}</td>
                    <td style={cell}>
                      <Stack direction="row" gap={6} wrap>
                        <Button variant="secondary" size="sm" onClick={() => set({ formId: f.id })}>
                          Get link
                        </Button>
                        <Button variant="ghost" size="sm" onClick={() => window.open(f.editUrl, '_blank', 'noopener')}>
                          Edit
                        </Button>
                        <Button variant="ghost" size="sm" onClick={() => window.open(f.resultsUrl, '_blank', 'noopener')}>
                          Results
                        </Button>
                      </Stack>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Stack>
      </Card>

      <Stack direction="row" gap={20} align="start" wrap>
        <div style={{ flex: '1 1 380px', minWidth: 320 }}>
          <Card padding={16} bordered>
            <Stack gap={12}>
              <Heading level={3}>New form</Heading>
              <Select
                label="Template"
                value={template}
                options={(status?.templates || []).map((t) => ({ label: t.label, value: t.id }))}
                onChange={setTemplate}
              />
              {chosen && <Text variant="muted" size="sm">{chosen.description}</Text>}
              <Input label="Name (also the welcome title)" value={name} placeholder={chosen?.label} onChange={setName} />
              {template === 'lead-magnet' && (
                <Input
                  label="Send them to (the guide or download)"
                  type="url"
                  value={deliverUrl}
                  placeholder="https://exoent.co/guides/…"
                  onChange={setDeliverUrl}
                />
              )}
              <Input
                label="Welcome video (optional)"
                type="url"
                value={videoUrl}
                placeholder="YouTube, Vimeo, Loom or .mp4 link"
                description="Plays muted beside the welcome text with a Tap for sound button."
                onChange={setVideoUrl}
              />
              <Button variant="primary" disabled={creating || !status?.configured} onClick={create}>
                {creating ? 'Creating…' : 'Create and publish'}
              </Button>
              {created && (
                <Alert tone="success" title={`${created.name} is live`}>
                  <Stack gap={6}>
                    <Code>{created.url}</Code>
                    <Text size="sm">
                      {created.leadRouter
                        ? 'Connected to the lead router, like the application.'
                        : 'Not connected to the lead router: add the webhook in HeyForm → Integrations.'}{' '}
                      <a href={created.editUrl} target="_blank" rel="noopener">Open it in HeyForm</a> to adjust questions,
                      add Logic or more endings.
                    </Text>
                  </Stack>
                </Alert>
              )}
            </Stack>
          </Card>
        </div>

        <div style={{ flex: '1 1 460px', minWidth: 340 }}>
          <Card padding={16} bordered>
            <Stack gap={12}>
              <Heading level={3}>Tracked link</Heading>
              <Text variant="muted" size="sm">
                For a page, a post, an email or an ad. The tags travel with the applicant into PostHog, Exo Insights and the
                CRM note, so you can see which link brought which lead.
              </Text>
              {forms && forms.length > 0 ? (
                <Select
                  label="Form"
                  value={link.formId}
                  options={forms.map((f) => ({ label: f.name, value: f.id }))}
                  onChange={(formId) => set({ formId })}
                />
              ) : (
                <Input label="Form id" value={link.formId} placeholder="lnWUSwY0" onChange={(formId) => set({ formId: formId.trim() })} />
              )}
              <Select
                label="Where will the link live?"
                value={link.placement}
                options={[
                  { label: 'A page or post on the website', value: 'site' },
                  { label: 'An email', value: 'email' },
                  { label: 'A paid ad', value: 'ad' },
                  { label: 'Social', value: 'social' },
                  { label: 'A partner or referral', value: 'partner' },
                  { label: 'Somewhere else', value: 'other' },
                ]}
                onChange={(placement) => set({ placement })}
              />
              {link.placement === 'site' ? (
                <Stack direction="row" gap={8} wrap>
                  <div style={{ flex: 1, minWidth: 150 }}>
                    <Select
                      label="Page"
                      value={link.page || 'home'}
                      options={[...new Set([...pages, link.page || 'home'])].map((p) => ({ label: p, value: p }))}
                      onChange={(page) => set({ page })}
                    />
                  </div>
                  <div style={{ flex: 1, minWidth: 150 }}>
                    <Input label="Spot on the page" value={link.where} placeholder="hero, footer, post-cta" onChange={(where) => set({ where })} />
                  </div>
                </Stack>
              ) : (
                <Stack direction="row" gap={8} wrap>
                  <div style={{ flex: 1, minWidth: 150 }}>
                    <Input label="Source" value={link.source} placeholder="meta, google, newsletter" onChange={(source) => set({ source })} />
                  </div>
                  <div style={{ flex: 1, minWidth: 150 }}>
                    <Input label="Campaign" value={link.campaign} placeholder="q1-guide" onChange={(campaign) => set({ campaign })} />
                  </div>
                </Stack>
              )}
              <Stack direction="row" gap={8} wrap>
                <div style={{ flex: 1, minWidth: 150 }}>
                  <Input label="Content / variant (optional)" value={link.content} placeholder="video-a" onChange={(content) => set({ content })} />
                </div>
                {link.placement === 'email' && (
                  <div style={{ flex: 1, minWidth: 150 }}>
                    <Input
                      label="Prefill email with merge tag"
                      value={link.prefillEmail}
                      placeholder="{{email}}"
                      onChange={(prefillEmail) => set({ prefillEmail })}
                    />
                  </div>
                )}
              </Stack>
              {url && (
                <Stack gap={8}>
                  <Code>{url}</Code>
                  <Stack direction="row" gap={8} wrap>
                    <Button variant="primary" size="sm" onClick={() => copy(url, setNote)}>
                      Copy link
                    </Button>
                    <Button variant="secondary" size="sm" onClick={() => window.open(url, '_blank', 'noopener')}>
                      Try it
                    </Button>
                  </Stack>
                  <Input label="Button text" value={label} onChange={setLabel} />
                  <Code>{buttonSnippet(url, label)}</Code>
                  <Button variant="secondary" size="sm" onClick={() => copy(buttonSnippet(url, label), setNote)}>
                    Copy button HTML (for an HTML block or an email)
                  </Button>
                  {note && <Text variant="muted" size="sm">{note}</Text>}
                </Stack>
              )}
            </Stack>
          </Card>
        </div>
      </Stack>
    </Stack>
  )
}
