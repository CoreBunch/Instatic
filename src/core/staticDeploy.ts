import { Type, type Static } from './utils/typeboxHelpers'

// A masked read and an editable draft share a shape. Only the server can
// resolve "***" to the saved credential for the same destination.
const StaticDeploySettingsSchema = Type.Object({
  automatic: Type.Boolean(),
  pollSeconds: Type.Integer({ minimum: 2, maximum: 86400 }),
  settleSeconds: Type.Integer({ minimum: 5, maximum: 86400 }),
  publicOrigin: Type.String({ maxLength: 2048 }),
  provideRobots: Type.Boolean(),
  robotsRules: Type.String({ maxLength: 32768 }),
  provideSitemap: Type.Boolean(),
  provideFavicon: Type.Boolean(),
  remoteEnabled: Type.Boolean(),
  protocol: Type.Union([Type.Literal('ftps'), Type.Literal('sftp'), Type.Literal('ftp')]),
  host: Type.String({ maxLength: 253 }),
  port: Type.Integer({ minimum: 0, maximum: 65535 }),
  username: Type.String({ maxLength: 512 }),
  remoteRoot: Type.String({ maxLength: 2048 }),
  password: Type.String({ maxLength: 4096 }),
  sshKey: Type.String({ maxLength: 32768 }),
  knownHosts: Type.String({ maxLength: 32768 }),
  passive: Type.Boolean(),
  allowInsecureFtp: Type.Boolean(),
  deleteManaged: Type.Boolean(),
}, { additionalProperties: false })
export type StaticDeploySettings = Static<typeof StaticDeploySettingsSchema>

const revision = Type.String({ minLength: 1, maxLength: 64 })
const draft = { settings: StaticDeploySettingsSchema, revision }
export const StaticDeployDraftSchema = Type.Object(draft, { additionalProperties: false })
export const StaticDeploySaveSchema = Type.Object({
  ...draft, confirmUpload: Type.Boolean(),
}, { additionalProperties: false })
export const StaticDeployRunSchema = Type.Object({
  revision,
  upload: Type.Boolean(),
  force: Type.Boolean(),
  confirmUpload: Type.Boolean(),
}, { additionalProperties: false })
export type StaticDeployRun = Static<typeof StaticDeployRunSchema>

const SecretMask = Type.Union([Type.Literal(''), Type.Literal('***')])
export const StaticDeployConfigSchema = Type.Object({
  settings: Type.Object({
    ...StaticDeploySettingsSchema.properties, password: SecretMask, sshKey: SecretMask,
  }, { additionalProperties: false }),
  revision,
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
  }, { additionalProperties: false })),
}, { additionalProperties: false })
export type StaticDeployStatus = Static<typeof StaticDeployStatusSchema>
