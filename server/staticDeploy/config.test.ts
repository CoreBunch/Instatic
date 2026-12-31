import { expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { readServerConfig } from '../config'
import { separateDeploymentStorage } from './config'

test('deployment state follows the instance storage and a supervised socket suppresses TCP preview', () => {
  const config = readServerConfig({ DATABASE_URL: 'sqlite:./private/site.db' })
  expect(config.staticDeploy).toEqual({ dir: resolve('private/static-deploy'), previewHost: '127.0.0.1', previewPort: 8787 })
  expect(readServerConfig({
    UPLOADS_DIR: './volume/uploads', DATABASE_URL: 'postgres://localhost/db', INSTATIC_SOCKET: '/run/site.sock',
    STATIC_PREVIEW_PORT: '9999',
  }).staticDeploy).toEqual({ dir: resolve('volume/static-deploy'), previewHost: '127.0.0.1', previewPort: 0 })
})

test('deployment storage never overlaps served directories or the database, even through parent links', async () => {
  const root = await mkdtemp(join(tmpdir(), 'instatic-layout-'))
  const uploads = join(root, 'uploads')
  const dir = join(root, 'static-deploy')
  const database = 'sqlite:' + join(root, 'site.db')
  try {
    expect(await separateDeploymentStorage(dir, database, [uploads])).toBeTrue()
    expect(await separateDeploymentStorage(dir, database, [dir])).toBeFalse()
    expect(await separateDeploymentStorage(dir, database, [join(dir, 'site')])).toBeFalse()
    expect(await separateDeploymentStorage(dir, 'sqlite:' + join(dir, 'site/data.db'), [uploads])).toBeFalse()
    if (process.platform === 'win32') return
    await mkdir(uploads)
    await symlink(uploads, join(root, 'alias'))
    expect(await separateDeploymentStorage(join(root, 'alias/nested/state'), database, [uploads])).toBeFalse()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
