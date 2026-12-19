import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { createTestDb, type TestDb } from '../helpers/createTestDb'
import { mediaStorageRegistry } from '@core/plugins/mediaStorageRegistry'
import { getMediaAsset } from '../../../server/repositories/media'
import {
  acceptReplacementMedia,
  acceptUploadedMedia,
} from '../../../server/handlers/cms/mediaUpload'

async function image(format: 'png' | 'jpeg', color: { r: number; g: number; b: number }): Promise<Uint8Array> {
  const base = sharp({ create: { width: 4, height: 4, channels: 3, background: color } })
  return new Uint8Array(await (format === 'png' ? base.png() : base.jpeg()).toBuffer())
}

const RED_PNG = await image('png', { r: 200, g: 20, b: 20 })
const BLUE_PNG = await image('png', { r: 20, g: 20, b: 200 })
const GREEN_JPEG = await image('jpeg', { r: 20, g: 200, b: 20 })

function input(bytes: Uint8Array, name: string, type: string) {
  return {
    file: new File([bytes], name, { type }),
    maxBytes: 10 * 1024 * 1024,
    allowedMimes: ['image/png', 'image/jpeg'] as const,
    role: 'original' as const,
    uploadedByUserId: null,
    oversizedMessage: 'too big',
    unsupportedMessage: 'unsupported',
  }
}

describe('replacing a media asset file', () => {
  let testDb: TestDb
  let uploadsDir: string

  beforeEach(async () => {
    testDb = await createTestDb()
    uploadsDir = await mkdtemp(join(tmpdir(), 'instatic-replace-'))
    mediaStorageRegistry.configureLocalDisk({ uploadsDir })
  })

  afterEach(async () => {
    mediaStorageRegistry.__reset()
    await testDb.cleanup()
    await rm(uploadsDir, { recursive: true, force: true })
  })

  async function uploadRed() {
    const asset = await acceptUploadedMedia(testDb.db, input(RED_PNG, 'hero.png', 'image/png'))
    if (asset instanceof Response) throw new Error(await asset.text())
    return asset
  }

  function fileAt(publicPath: string) {
    return readFile(join(uploadsDir, publicPath.replace(/^\/uploads\//, '')))
  }

  async function originals() {
    return (await readdir(uploadsDir)).filter((name) => !name.includes('-w')).sort()
  }

  it('keeps the public URL and serves the new bytes from it', async () => {
    const before = await uploadRed()

    const after = await acceptReplacementMedia(testDb.db, before.id, input(BLUE_PNG, 'hero-blue.png', 'image/png'), 'reject')
    if (after instanceof Response) throw new Error(await after.text())

    expect(after.publicPath).toBe(before.publicPath)
    expect(after.filename).toBe('hero-blue.png')
    expect(new Uint8Array(await fileAt(before.publicPath))).toEqual(BLUE_PNG)
    // The staged copy was moved, not left behind.
    expect(await originals()).toEqual([before.publicPath.replace(/^\/uploads\//, '')])
    // Variants are rebuilt under the same names, so published srcsets still resolve.
    expect(after.variants.map((v) => v.path)).toEqual(before.variants.map((v) => v.path))
  })

  it('refuses a different file type from the Media screen and leaves the original alone', async () => {
    const before = await uploadRed()

    const res = await acceptReplacementMedia(testDb.db, before.id, input(GREEN_JPEG, 'hero.jpg', 'image/jpeg'), 'reject')

    expect(res).toBeInstanceOf(Response)
    expect((res as Response).status).toBe(415)
    expect(new Uint8Array(await fileAt(before.publicPath))).toEqual(RED_PNG)
    expect((await getMediaAsset(testDb.db, before.id))?.publicPath).toBe(before.publicPath)
    expect(await originals()).toHaveLength(1)
  })

  it('gives plugin ingestion a new URL when the type changes', async () => {
    const before = await uploadRed()

    const after = await acceptReplacementMedia(testDb.db, before.id, input(GREEN_JPEG, 'hero.jpg', 'image/jpeg'), 'new-url')
    if (after instanceof Response) throw new Error(await after.text())

    expect(after.publicPath).not.toBe(before.publicPath)
    expect(after.publicPath.endsWith('.jpg')).toBe(true)
    expect(await originals()).toEqual([after.publicPath.replace(/^\/uploads\//, '')])
  })

  it('keeps the original file and row when moving the new file into place fails', async () => {
    const before = await uploadRed()
    const local = mediaStorageRegistry.resolveForRead('')
    if (!local) throw new Error('local disk adapter missing')
    local.move = async () => {
      throw new Error('disk gone')
    }

    const res = await acceptReplacementMedia(testDb.db, before.id, input(BLUE_PNG, 'hero-blue.png', 'image/png'), 'reject')

    expect(res).toBeInstanceOf(Response)
    expect((res as Response).status).toBe(500)
    expect(new Uint8Array(await fileAt(before.publicPath))).toEqual(RED_PNG)
    const row = await getMediaAsset(testDb.db, before.id)
    expect(row?.publicPath).toBe(before.publicPath)
    expect(row?.filename).toBe('hero.png')
    // The staged copy is cleaned up.
    expect(await originals()).toHaveLength(1)
  })
})
