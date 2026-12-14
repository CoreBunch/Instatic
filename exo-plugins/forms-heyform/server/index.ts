import type { ServerPluginModule } from '@core/plugin-sdk'
import { EXO_THEME, TEMPLATES } from './templates'

type Api = Parameters<NonNullable<ServerPluginModule['activate']>>[0]

/** The form whose webhook (the lead router) new forms copy. */
const ROUTER_FORM_ID = 'lnWUSwY0'
const DEVICE_ID = 'exo-launch-cms-forms'
/** exoent.co pages when the site has no sitemap yet (v4 site, 2026-12-14). */
const SITE_PAGES = ['home', 'membership', 'experiences', 'steel', 'firm', 'value', 'careers', 'blog']

function setting(api: Api, id: string): string {
  const v = api.cms.settings.get(id)
  return typeof v === 'string' ? v.trim() : ''
}

function heyformOrigin(api: Api): string {
  return (setting(api, 'heyformUrl') || 'https://apply.exoent.co').replace(/\/+$/, '')
}

/** A HeyForm GraphQL session: logs in with the plugin's settings and keeps the cookie for this request. */
function session(api: Api) {
  const origin = heyformOrigin(api)
  let cookie = ''

  function keepCookies(res: Response) {
    const h = res.headers as Headers & { getSetCookie?: () => string[] }
    const raw = h.getSetCookie ? h.getSetCookie() : (h.get('set-cookie') || '').split(/,(?=\s*[A-Za-z0-9_-]+=)/)
    const pairs = raw.map((c) => c.split(';')[0].trim()).filter((c) => c.includes('='))
    if (!pairs.length) return
    const jar = new Map(cookie.split('; ').filter(Boolean).map((c) => [c.split('=')[0], c] as const))
    for (const p of pairs) jar.set(p.split('=')[0], p)
    cookie = [...jar.values()].join('; ')
  }

  async function gql<T = any>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
    const res = await fetch(`${origin}/graphql`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'apollo-require-preflight': 'true',
        'x-device-id': DEVICE_ID,
        ...(cookie ? { cookie } : {}),
      },
      body: JSON.stringify({ query, variables }),
    })
    keepCookies(res)
    const text = await res.text()
    let json: any
    try {
      json = JSON.parse(text)
    } catch {
      throw new Error(`HeyForm answered ${res.status}`)
    }
    if (json.errors?.length) throw new Error(`HeyForm: ${json.errors[0].message}`)
    return json.data as T
  }

  async function login() {
    const email = setting(api, 'email')
    const password = setting(api, 'password')
    if (!email || !password) throw new Error('not_configured')
    await gql('query($input: LoginInput!){ login(input:$input) }', { input: { email, password } })
  }

  return { origin, gql, login }
}

async function firstProject(s: ReturnType<typeof session>) {
  const { teams } = await s.gql<{ teams: { id: string; name: string; projects: { id: string; name: string }[] }[] }>(
    '{ teams { id name projects { id name } } }',
  )
  const team = teams.find((t) => t.name === 'Exo') || teams[0]
  const project = team?.projects.find((p) => p.name === 'Website funnel') || team?.projects[0]
  if (!team || !project) throw new Error('HeyForm has no workspace yet')
  return { team, project }
}

const errorBody = (e: unknown) => {
  const message = e instanceof Error ? e.message : String(e)
  return message === 'not_configured'
    ? { ok: false, configured: false, error: 'Add the HeyForm login in Plugins → Exo Forms → Settings.' }
    : { ok: false, configured: true, error: message.slice(0, 300) }
}

const mod: ServerPluginModule = {
  activate(api) {
    // Status + templates (no HeyForm login needed).
    api.cms.routes.get('/status', 'plugins.read', async () => ({
      ok: true,
      configured: Boolean(setting(api, 'email') && setting(api, 'password')),
      heyformUrl: heyformOrigin(api),
      siteUrl: (setting(api, 'siteUrl') || 'https://exoent.co').replace(/\/+$/, ''),
      templates: TEMPLATES.map(({ id, label, description }) => ({ id, label, description })),
    }))

    // The website's pages, for the link builder's "where will this link live" list.
    api.cms.routes.get('/pages', 'plugins.read', async () => {
      const site = (setting(api, 'siteUrl') || 'https://exoent.co').replace(/\/+$/, '')
      try {
        const res = await fetch(`${site}/sitemap.xml`)
        const xml = res.ok ? await res.text() : ''
        const pages = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)]
          .map((m) => m[1].replace(site, '').replace(/^\/+/, '').replace(/\.html$/, '') || 'home')
          .filter((p, i, all) => all.indexOf(p) === i)
        return { ok: true, pages: pages.length ? pages : SITE_PAGES }
      } catch {
        return { ok: true, pages: SITE_PAGES }
      }
    })

    // Every form with its last-30-day numbers.
    api.cms.routes.get('/forms', 'plugins.read', async () => {
      try {
        const s = session(api)
        await s.login()
        const { team, project } = await firstProject(s)
        const { forms } = await s.gql<{ forms: any[] }>(
          'query($input: FormsInput!){ forms(input:$input) { id name submissionCount updatedAt settings { active } } }',
          { input: { projectId: project.id, status: 1 } },
        )
        const rows = []
        for (const f of forms.slice(0, 40)) {
          let stats: any = null
          try {
            const { formAnalytic } = await s.gql<{ formAnalytic: any }>(
              'query($input: FormAnalyticInput!){ formAnalytic(input:$input) { totalVisits { value } submissionCount { value } completeRate { value } averageTime { value } } }',
              { input: { formId: f.id, range: '1m' } },
            )
            stats = formAnalytic
          } catch {
            stats = null
          }
          rows.push({
            id: f.id,
            name: f.name,
            totalSubmissions: f.submissionCount ?? 0,
            active: f.settings?.active !== false,
            updatedAt: f.updatedAt ?? null,
            visits30d: stats?.totalVisits?.value ?? null,
            submissions30d: stats?.submissionCount?.value ?? null,
            completeRate30d: stats?.completeRate?.value ?? null,
            averageSeconds: stats?.averageTime?.value ?? null,
            editUrl: `${s.origin}/workspace/${team.id}/project/${project.id}/form/${f.id}/create`,
            resultsUrl: `${s.origin}/workspace/${team.id}/project/${project.id}/form/${f.id}/submissions`,
          })
        }
        return { ok: true, configured: true, origin: s.origin, forms: rows }
      } catch (e) {
        return errorBody(e)
      }
    })

    // New form from a template: create, fill, theme, publish, connect the lead router webhook.
    api.cms.routes.post('/forms', 'plugins.configure', async ({ body }) => {
      try {
        const input = (body || {}) as Record<string, string>
        const template = TEMPLATES.find((t) => t.id === input.template)
        if (!template) return { ok: false, configured: true, error: 'Pick a template.' }
        const name = String(input.name || template.label).trim().slice(0, 120)
        const s = session(api)
        await s.login()
        const { team, project } = await firstProject(s)
        const { createForm: formId } = await s.gql<{ createForm: string }>(
          'mutation($input: CreateFormInput!){ createForm(input:$input) }',
          { input: { projectId: project.id, name, interactiveMode: 1, kind: 1 } },
        )
        const fields = template.build({
          name,
          deliverUrl: input.deliverUrl?.trim() || undefined,
          videoUrl: input.videoUrl?.trim() || undefined,
        })
        const version = async () =>
          (await s.gql<{ formDetail: { version: number } }>(
            'query($input: FormDetailInput!){ formDetail(input:$input) { version } }',
            { input: { formId } },
          )).formDetail.version
        await s.gql('mutation($input: UpdateFormSchemasInput!){ updateFormSchemas(input:$input) { version } }', {
          input: { formId, drafts: fields, version: await version() },
        })
        await s.gql('mutation($input: UpdateFormSchemasInput!){ publishForm(input:$input) }', {
          input: { formId, drafts: fields, version: await version() },
        })
        await s.gql('mutation($input: UpdateFormThemeInput!){ updateFormTheme(input:$input) }', {
          input: { formId, theme: EXO_THEME },
        })
        await s.gql('mutation($input: UpdateFormInput!){ updateForm(input:$input) }', {
          input: { formId, metaTitle: name, enableProgress: true, enableQuestionList: false },
        })
        // Hidden fields the site and link builder pass along (entry, UTM tags, PostHog visitor id).
        await s
          .gql('mutation($input: UpdateHiddenFieldsInput!){ updateFormHiddenFields(input:$input) }', {
            input: {
              formId,
              hiddenFields: ['entry', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'ph_did', 'interest'].map((n) => ({
                id: n,
                name: n,
              })),
            },
          })
          .catch(() => null)
        // Same lead router as the application: copy its webhook.
        let connected = false
        try {
          const { formIntegrations } = await s.gql<{ formIntegrations: { appId: string; config: any; status: number }[] }>(
            'query($input: FormDetailInput!){ formIntegrations(input:$input) { appId config status } }',
            { input: { formId: ROUTER_FORM_ID } },
          )
          const hook = formIntegrations.find((i) => i.appId === 'webhook' && i.config?.endpointUrl)
          if (hook) {
            await s.gql('mutation($input: UpdateIntegrationInput!){ updateIntegrationSettings(input:$input) }', {
              input: { formId, appId: 'webhook', config: { endpointUrl: hook.config.endpointUrl } },
            })
            connected = true
          }
        } catch {
          connected = false
        }
        return {
          ok: true,
          configured: true,
          form: { id: formId, name, url: `${s.origin}/form/${formId}`, editUrl: `${s.origin}/workspace/${team.id}/project/${project.id}/form/${formId}/create` },
          leadRouter: connected,
        }
      } catch (e) {
        return errorBody(e)
      }
    })
  },
}

export default mod
