import { Type, type Static } from './utils/typeboxHelpers'

// A masked read and an editable draft share a shape. Only the server can
// resolve "***" to the saved credential for the same destination.
export const StaticDeploySettingsSchema = Type.Object({
  automatic: Type.Boolean(),
  poll_seconds: Type.Integer({ minimum: 2, maximum: 86400 }),
  settle_seconds: Type.Integer({ minimum: 5, maximum: 86400 }),
  public_origin: Type.String({ maxLength: 2048 }),
  provide_robots: Type.Boolean(),
  robots_rules: Type.String({ maxLength: 32768 }),
  provide_sitemap: Type.Boolean(),
  provide_favicon: Type.Boolean(),
  remote_enabled: Type.Boolean(),
  protocol: Type.Union([Type.Literal('ftps'), Type.Literal('sftp'), Type.Literal('ftp')]),
  host: Type.String({ maxLength: 253 }),
  port: Type.Integer({ minimum: 0, maximum: 65535 }),
  username: Type.String({ maxLength: 512 }),
  remote_root: Type.String({ maxLength: 2048 }),
  password: Type.String({ maxLength: 4096 }),
  ssh_key: Type.String({ maxLength: 32768 }),
  known_hosts: Type.String({ maxLength: 32768 }),
  passive: Type.Boolean(),
  allow_insecure_ftp: Type.Boolean(),
  delete_managed: Type.Boolean(),
}, { additionalProperties: false })
export type StaticDeploySettings = Static<typeof StaticDeploySettingsSchema>

const SecretMask = Type.Union([Type.Literal(''), Type.Literal('***')])
export const StaticDeployConfigSchema = Type.Object({
  settings: Type.Object({
    ...StaticDeploySettingsSchema.properties, password: SecretMask, ssh_key: SecretMask,
  }, { additionalProperties: false }),
  revision: Type.String(),
  previewUrl: Type.Union([Type.String(), Type.Null()]),
})
export type StaticDeployConfig = Static<typeof StaticDeployConfigSchema>

export const StaticDeployStatusSchema = Type.Object({
  state: Type.Union([
    Type.Literal('idle'), Type.Literal('queued'), Type.Literal('exporting'),
    Type.Literal('uploading'), Type.Literal('success'), Type.Literal('error'),
  ]),
  time: Type.Number(),
  message: Type.String(),
  files: Type.Integer(),
  warnings: Type.Array(Type.String()),
  optional: Type.Record(Type.String(), Type.String()),
  transfer: Type.Optional(Type.Object({
    uploaded: Type.Integer(),
    deleted: Type.Integer(),
    unchanged: Type.Integer(),
    retained: Type.Integer(),
  })),
})
export type StaticDeployStatus = Static<typeof StaticDeployStatusSchema>
