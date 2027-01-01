/**
 * Recovering a static import after the store commit fails (#415).
 *
 * Uploads land before the atomic commit. On a retry of the same plan, files
 * already uploaded in the failed run must not be uploaded again.
 *
 * This file imports only symbols that exist before the fix. The retry passes
 * the uploaded URLs through commit options; unfixed `commitImportPlan` ignores
 * that map and uploads the same files again, so the assertions below fail.
 */

import { describe, expect, it } from 'bun:test'
import '@modules/base'
import { buildImportPlan, commitImportPlan } from '@core/siteImport'
import type { SiteImportAdapter, SiteImportTransaction } from '@core/siteImport'
import type { FontEntry } from '@core/fonts'
import { makeEmptySiteDocument } from './mockSite'
import { makeSampleFileMap, MINIMAL_PNG } from './fixtures'

function mediaUrl(path: string): string {
  return `/uploads/media/${encodeURIComponent(path)}`
}

function makeMockAdapter(opts?: { commitFail?: boolean }): SiteImportAdapter & {
  uploads: string[]
  uploadedUrls: Record<string, string>
} {
  const uploads: string[] = []
  const uploadedUrls: Record<string, string> = {}
  let idCounter = 0
  const nextId = () => `mock-id-${++idCounter}`

  return {
    uploads,
    uploadedUrls,
    async installGoogleFont(request) {
      return {
        id: `font-${request.family}`,
        source: 'google',
        family: request.family,
        variants: request.variants,
        subsets: request.subsets,
        files: [],
        createdAt: 1,
        updatedAt: 1,
      } satisfies FontEntry
    },
    async uploadAsset(file) {
      uploads.push(file.path)
      const url = mediaUrl(file.path)
      uploadedUrls[file.path] = url
      return { url, warnings: [] }
    },
    async commit(recipe) {
      if (opts?.commitFail) {
        throw new Error('[siteImportAdapter] Commit failed: editor store rejected the mutation')
      }
      const tx: SiteImportTransaction = {
        addPage: () => nextId(),
        overwritePage: () => {},
        putStyleRule: () => nextId(),
        overwriteStyleRule: () => {},
        addFonts: (fonts) => fonts.map((font) => ({ id: nextId(), family: font.family })),
        addInstalledFonts: (fonts) => fonts.map((font) => ({ id: font.id, family: font.family })),
        addFontTokens: (tokens) => tokens.map((token) => ({ id: nextId(), name: token.name, variable: token.variable })),
        overwriteFontTokens: (items) => items.map((item) => ({
          id: item.existingTokenId,
          name: item.token.name,
          variable: item.token.variable,
        })),
        addConditions: () => {},
        addColorTokens: (colors) => colors.map((color) => ({ slug: color.slug, value: color.value })),
        overwriteColorTokens: (items) => items.map((item) => ({ slug: item.existingTokenId, value: item.value })),
        addScripts: (scripts) => scripts.map((script) => ({ id: nextId(), path: script.path })),
        addStylesheets: (stylesheets) => stylesheets.map((sheet) => ({ id: nextId(), path: sheet.path })),
        reuseSiteFiles: () => ({ files: [], warnings: [] }),
        orderImportedFiles: () => {},
        importLlmsDocument: () => undefined,
      }
      recipe(tx)
    },
  }
}

describe('commitImportPlan — recover after a failed store commit', () => {
  it('does not upload the same media again when a retry reuses the failed run', async () => {
    const plan = buildImportPlan({ fileMap: makeSampleFileMap(), currentSite: makeEmptySiteDocument() })
    expect(plan.assets.length).toBeGreaterThan(0)

    const failing = makeMockAdapter({ commitFail: true })
    let commitError: unknown
    try {
      await commitImportPlan(plan, failing)
    } catch (err) {
      commitError = err
    }

    expect(commitError).toBeDefined()
    expect(failing.uploads.length).toBe(plan.assets.length)
    expect(failing.uploads.slice().sort()).toEqual(plan.assets.map((asset) => asset.sourcePath).sort())

    const retry = makeMockAdapter()
    const result = await commitImportPlan(plan, retry, {
      reuseUploaded: failing.uploadedUrls,
    } as Parameters<typeof commitImportPlan>[2])

    // Unfixed commitImportPlan ignores the uploaded map, so this retry uploads
    // every file again. The assertion is the bug proof.
    expect(retry.uploads).toEqual([])
    expect(result.assets.map((asset) => asset.mediaUrl).sort()).toEqual(
      plan.assets.map((asset) => failing.uploadedUrls[asset.sourcePath]).sort(),
    )
  })

  it('reuses a failed-run path that has spaces or non-English letters', async () => {
    const spaced = 'fotos/niño logo.png'
    const fileMap = {
      files: {
        'index.html': {
          bytes: new TextEncoder().encode(
            '<!doctype html><html><head><title>Home</title><link rel="stylesheet" href="style.css"></head><body><p>Hi</p></body></html>',
          ),
          mimeType: 'text/html',
        },
        'style.css': {
          bytes: new TextEncoder().encode(`.hero { background-image: url('${spaced}'); }`),
          mimeType: 'text/css',
        },
        [spaced]: { bytes: MINIMAL_PNG, mimeType: 'image/png' },
      },
    }
    const plan = buildImportPlan({ fileMap, currentSite: makeEmptySiteDocument() })
    expect(plan.assets.map((asset) => asset.sourcePath)).toContain(spaced)

    const failing = makeMockAdapter({ commitFail: true })
    try {
      await commitImportPlan(plan, failing)
    } catch {
      // The store commit is supposed to fail after the upload.
    }
    expect(failing.uploads).toEqual([spaced])

    const retry = makeMockAdapter()
    await commitImportPlan(plan, retry, {
      reuseUploaded: failing.uploadedUrls,
    } as Parameters<typeof commitImportPlan>[2])
    expect(retry.uploads).toEqual([])
  })
})
