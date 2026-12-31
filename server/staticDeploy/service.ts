import { existsSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import {
  StaticDeployStatusSchema, type StaticDeployConfig, type StaticDeploySettings, type StaticDeployStatus,
} from '@core/staticDeploy'
import { parseJsonWithFallback } from '@core/utils/jsonValidate'
import { ExportError } from './paths'
import { startPreview } from './preview'
import { DeployRequestError, loadSettings, maskSettings, resolveDraft, saveSettings, writePrivateJson } from './settings'
import { TransferError } from './transferRemote'
import { watchPublishedSite } from './watch'

interface DeployOptions {
  dir: string
  uploadsDir: string
  sourceOrigin: string
  publicOrigin: string
  request: (req: Request) => Promise<Response>
  previewHost: string
  previewPort: number
}

interface RunOptions {
  revision: string
  upload: boolean
  force: boolean
  confirmUpload: boolean
}

const idle: StaticDeployStatus = {
  state: 'idle', time: 0, message: 'No export yet.', files: 0, warnings: [], optional: {},
}

function failureMessage(error: unknown) {
  return error instanceof ExportError || error instanceof TransferError || error instanceof DeployRequestError
    ? error.message
    : 'Static deployment failed. Check the deployment directory permissions and server configuration.'
}

export class StaticDeployService {
  private readonly options: DeployOptions
  private readonly site: string
  private readonly previous: string
  private config!: StaticDeployConfig
  private result = idle
  private saving = false
  private testing = false
  private stopped = false
  private running?: Promise<boolean>
  private preview?: ReturnType<typeof startPreview>
  private stopWatching?: () => void

  constructor(options: DeployOptions) {
    this.options = options
    this.site = join(options.dir, 'site')
    this.previous = join(options.dir, 'previous')
  }

  async start() {
    const { dir, publicOrigin } = this.options
    for (const path of [dir, this.site, this.previous]) {
      if (existsSync(path) && !(await lstat(path)).isDirectory()) throw new Error('Invalid static deployment directory')
    }
    const saved = await loadSettings(dir, publicOrigin)
    if (!existsSync(this.site) && existsSync(this.previous)) await rename(this.previous, this.site)
    const file = join(dir, 'status.json')
    if (existsSync(file)) this.result = parseJsonWithFallback(await readFile(file, 'utf8'), StaticDeployStatusSchema, idle)
    this.configure(saved.settings, saved.revision)
    if (existsSync(this.site)) this.listen()
  }

  async stop() {
    this.stopped = true
    this.stopWatching?.()
    this.preview?.stop(true)
    await this.running
  }

  private listen() {
    if (this.preview || this.stopped || !this.options.previewPort) return
    try {
      this.preview = startPreview(this.site, this.options.previewHost, this.options.previewPort)
    } catch {
      console.warn('[static-deploy] Could not start local preview. Check STATIC_PREVIEW_PORT.')
    }
  }

  private configure(settings: StaticDeploySettings, revision: string) {
    this.config = { settings: maskSettings(settings), revision, previewUrl: null }
    this.stopWatching?.()
    if (!settings.automatic || this.stopped) return
    const upload = settings.remote_enabled
    this.stopWatching = watchPublishedSite(
      this.options.uploadsDir, this.config.settings,
      () => !!this.running || this.saving,
      signature => this.begin({ revision, upload, force: false, confirmUpload: upload }, signature),
      error => { this.result = { ...idle, state: 'error', time: Date.now(), message: failureMessage(error) } },
    )
  }

  get configuration(): StaticDeployConfig {
    const previewUrl = this.preview ? 'http://127.0.0.1:' + this.preview.port + '/' : null
    return { ...this.config, previewUrl }
  }

  get status() {
    return this.result
  }

  private async current(revision: string) {
    const saved = await loadSettings(this.options.dir, this.options.publicOrigin)
    if (revision !== this.config.revision || saved.revision !== revision || this.stopped) {
      throw new DeployRequestError('Settings have changed. Reload before continuing.', 409)
    }
    return saved.settings
  }

  async save(draft: StaticDeploySettings, revision: string, confirmUpload: boolean) {
    if (this.saving || this.result.state === 'uploading') {
      throw new DeployRequestError('Wait for the current save or transfer to finish.', 409)
    }
    this.saving = true
    try {
      const next = resolveDraft(draft, await this.current(revision), false)
      if (next.automatic && next.remote_enabled && !confirmUpload) {
        throw new DeployRequestError('Confirm automatic upload before saving.')
      }
      this.configure(next, await saveSettings(this.options.dir, next))
      return this.configuration
    } finally {
      this.saving = false
    }
  }

  async test(draft: StaticDeploySettings, revision: string) {
    if (this.testing) throw new DeployRequestError('A connection test is in progress.', 409)
    this.testing = true
    try {
      const { testConnection } = await import('./transfer')
      await testConnection(resolveDraft(draft, await this.current(revision), true))
    } finally {
      this.testing = false
    }
  }

  queue(options: RunOptions) {
    this.begin(options)
    return this.result
  }

  private begin(options: RunOptions, signature?: string) {
    if (this.running || this.saving || this.stopped) throw new DeployRequestError('Deployment busy.', 409)
    if (options.revision !== this.config.revision) throw new DeployRequestError('Reload the changed settings.', 409)
    if (options.upload && (!this.config.settings.remote_enabled || !options.confirmUpload)) {
      throw new DeployRequestError('Enable and confirm remote upload first.')
    }
    if (!options.upload && options.force) throw new DeployRequestError('Force applies only to uploads.')
    this.result = { ...idle, time: Date.now(), state: 'queued', message: 'Export queued.' }
    this.running = this.deploy(options, signature).finally(() => { this.running = undefined })
    return this.running
  }

  private async deploy({ revision, upload, force }: RunOptions, signature?: string) {
    const { dir, uploadsDir, sourceOrigin, request } = this.options
    let result: StaticDeployStatus
    try {
      const { exportSite, publishedSnapshot } = await import('./export')
      this.result = { ...this.result, state: 'exporting', message: 'Exporting published site…' }
      await mkdir(dir, { recursive: true, mode: 0o700 })
      const stage = await mkdtemp(join(dir, 'export-'))
      try {
        const { files, warnings, optional } = await exportSite(uploadsDir, stage, sourceOrigin, this.config.settings, request)
        if (signature && signature !== await publishedSnapshot(uploadsDir)) {
          throw new ExportError('Publish changed before deployment. Waiting for a stable version.')
        }
        if (this.config.revision !== revision || this.saving || this.stopped) {
          throw new DeployRequestError('Settings changed during export.')
        }
        await this.replaceSite(stage)
        this.listen()
        if (!this.preview && this.options.previewPort) warnings.push('Local preview unavailable. Check STATIC_PREVIEW_PORT.')
        this.result = { ...this.result, files: Object.keys(files).length, warnings, optional }
        if (upload) {
          const { sync } = await import('./transfer')
          // Re-read secrets only when needed. A save during export invalidates
          // this job, even if it changed only the password or deletion policy.
          const fresh = await this.current(revision)
          if (this.saving || !fresh.remote_enabled || (signature && !fresh.automatic)) {
            throw new DeployRequestError('Settings changed before upload.')
          }
          this.result = { ...this.result, state: 'uploading', message: 'Uploading site…' }
          const transfer = await sync(fresh, dir, this.site, files, force)
          this.result = { ...this.result, transfer }
        }
      } finally {
        await rm(stage, { recursive: true, force: true })
      }
      result = { ...this.result, state: 'success', time: Date.now(), message: upload ? 'Deployment complete.' : 'Export complete.' }
    } catch (error) {
      result = { ...this.result, state: 'error', time: Date.now(), message: failureMessage(error) }
    }
    try {
      await writePrivateJson(dir, 'status.json', result)
    } catch {
      console.warn('[static-deploy] Could not write export status.')
    }
    this.result = result
    return result.state === 'success'
  }

  private async replaceSite(stage: string) {
    if (!existsSync(this.site) && existsSync(this.previous)) await rename(this.previous, this.site)
    if (existsSync(this.site)) {
      if (!(await lstat(this.site)).isDirectory()) throw new ExportError('Invalid export directory.')
      await rm(this.previous, { recursive: true, force: true })
      await rename(this.site, this.previous)
    }
    try {
      await rename(stage, this.site)
    } catch (error) {
      if (existsSync(this.previous)) await rename(this.previous, this.site)
      throw error
    }
  }
}
