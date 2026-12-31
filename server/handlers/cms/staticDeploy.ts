import { StaticDeploySettingsSchema } from '@core/staticDeploy'
import { Type } from '@core/utils/typeboxHelpers'
import { requireCapability, requireStepUp } from '../../auth/authz'
import type { DbClient } from '../../db/client'
import { badRequest, jsonResponse, readValidatedBody, RequestBodyTooLargeError } from '../../http'
import { createAuditEvent } from '../../repositories/audit'
import type { StaticDeployService } from '../../staticDeploy/service'
import { DeployRequestError } from '../../staticDeploy/settings'
import { TransferError } from '../../staticDeploy/transferRemote'
import { runRouteTable, type Route } from './routeTable'
import { CMS_API_PREFIX, requestAuditContext } from './shared'

const prefix = CMS_API_PREFIX + '/static-deploy'
const revision = Type.String({ maxLength: 64 })
const draft = { settings: StaticDeploySettingsSchema, revision }
const testSchema = Type.Object(draft, { additionalProperties: false })
const saveSchema = Type.Object({ ...draft, confirmUpload: Type.Boolean() }, { additionalProperties: false })
const runSchema = Type.Object({
  revision, upload: Type.Boolean(), force: Type.Boolean(), confirmUpload: Type.Boolean(),
}, { additionalProperties: false })
const limits = { maxBytes: 512 * 1024 }

const routes: Route<[StaticDeployService, string]>[] = [
  {
    method: 'GET', pattern: prefix + '/settings',
    handler: async (_req, _db, _params, service) => jsonResponse(service.configuration),
  },
  {
    method: 'GET', pattern: prefix + '/status',
    handler: async (_req, _db, _params, service) => jsonResponse(service.status),
  },
  {
    method: 'GET', pattern: prefix + '/preview',
    handler: async (_req, _db, _params, service) => {
      const url = service.configuration.previewUrl
      return url
        ? new Response(null, { status: 302, headers: { location: url, 'referrer-policy': 'no-referrer' } })
        : new Response('Local preview unavailable. Export the published site and check the preview port.', { status: 404 })
    },
  },
  {
    method: 'PUT', pattern: prefix + '/settings',
    handler: async (req, db, _params, service, actorUserId) => {
      const body = await readValidatedBody(req, saveSchema, limits)
      if (!body) return badRequest('Invalid settings. Check the port, polling interval and settle time.')
      const config = await service.save(body.settings, body.revision, body.confirmUpload)
      const { automatic, remote_enabled, delete_managed } = config.settings
      await createAuditEvent(db, {
        actorUserId, action: 'staticDeploy.settings', ...requestAuditContext(req),
        metadata: { automatic, remote_enabled, delete_managed },
      })
      return jsonResponse(config)
    },
  },
  {
    method: 'POST', pattern: prefix + '/test',
    handler: async (req, _db, _params, service) => {
      const body = await readValidatedBody(req, testSchema, limits)
      if (!body) return badRequest('Invalid connection settings.')
      await service.test(body.settings, body.revision)
      return jsonResponse({ ok: true })
    },
  },
  {
    method: 'POST', pattern: prefix + '/run',
    handler: async (req, db, _params, service, actorUserId) => {
      const body = await readValidatedBody(req, runSchema, limits)
      if (!body) return badRequest('Invalid export request.')
      const status = service.queue(body)
      await createAuditEvent(db, {
        actorUserId, action: 'staticDeploy.run', ...requestAuditContext(req),
        metadata: { upload: body.upload, force: body.force },
      })
      return jsonResponse(status, { status: 202 })
    },
  },
]

export async function handleStaticDeployRoutes(req: Request, db: DbClient, service?: StaticDeployService) {
  if (!new URL(req.url).pathname.startsWith(prefix + '/')) return null
  const user = await requireCapability(req, db, 'plugins.configure')
  if (user instanceof Response) return user
  if (req.method === 'PUT' || (req.method === 'POST' && new URL(req.url).pathname === prefix + '/run')) {
    const stepUp = await requireStepUp(req, db, user)
    if (stepUp) return stepUp
  }
  if (!service) return jsonResponse({ error: 'Static Deploy unavailable. Check the server configuration.' }, { status: 503 })
  try {
    const response = await runRouteTable(req, db, routes, service, user.id)
    response?.headers.set('cache-control', 'private, no-store')
    return response
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) throw error
    if (error instanceof DeployRequestError) return jsonResponse({ error: error.message }, { status: error.status })
    if (error instanceof TransferError) return badRequest(error.message)
    // Transport and storage exceptions may contain credentials.
    return jsonResponse({ error: 'Check deployment storage permissions and INSTATIC_SECRET_KEY.' }, { status: 500 })
  }
}
