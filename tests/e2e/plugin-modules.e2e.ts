import { strToU8, zipSync } from 'fflate'
import { expect, test } from '@playwright/test'
import {
  ANONYMOUS_STATE,
  OWNER,
  PUBLIC_BASE_URL,
  canvasFrame,
  createPage,
  insertModuleViaPicker,
  login,
  openSiteEditor,
  publishDraft,
  setPropValue,
} from './helpers'

/**
 * PLUGIN-011: a plugin's canvas modules in the built admin.
 *
 * The pack runs in the QuickJS sandbox in the browser, so it can draw a
 * module with HTML and CSS but sees no window, and its preview markup runs no
 * script. The published page is the server's own render of the same pack.
 */

// Installing a plugin and publishing ask for step-up, which rotates the session token.
test.use({ storageState: ANONYMOUS_STATE })

const moduleSource = (id: string) => `
  const seen = [typeof window, typeof document, typeof fetch, typeof localStorage].join(',')
  const css = '.e2e-price { color: rgb(1, 2, 3) }'
  export default [{
    id: '${id}', name: 'E2E Price', category: 'E2E', version: '1.0.0',
    defaults: { amount: '10' },
    schema: { amount: { type: 'text', label: 'Amount' } },
    preview: (props) => ({
      html: '<p class="e2e-price">Preview ' + props.amount + ' sees ' + seen
        + '<img src="x" onerror="parent.__e2ePackRan = true"></p>',
      css,
    }),
    render: (props) => ({ html: '<p class="e2e-price">Price ' + props.amount + '</p>', css }),
  }]
`

test('a plugin module is drawn from the sandbox and published (PLUGIN-011)', async ({ page }) => {
  test.setTimeout(120_000)
  const suffix = Date.now().toString(36)
  const pluginId = `e2e.modules-${suffix}`
  const moduleId = `${pluginId}.price`
  const pageName = `Modules ${suffix}`
  const slug = `modules-${suffix}`
  const permissions = ['modules.register']
  const errors: string[] = []
  page.on('console', (message) => {
    if (message.type() === 'error' && /plugin|quickjs|wasm|Content Security/i.test(message.text())) errors.push(message.text())
  })

  await login(page)
  const admin = page.request
  const headers = { origin: new URL(page.url()).origin }
  const stepUp = async () => {
    const res = await admin.post('/admin/api/cms/auth/step-up', { headers, data: { password: OWNER.password } })
    expect(res.ok(), await res.text()).toBe(true)
  }

  await stepUp()
  const manifest = {
    id: pluginId, name: 'E2E Modules', version: '1.0.0', apiVersion: 1, permissions,
    entrypoints: { modules: 'modules/index.js' }, resources: [], adminPages: [],
  }
  const installed = await admin.post('/admin/api/cms/plugins/package', {
    headers,
    multipart: {
      file: {
        name: `${pluginId}.zip`,
        mimeType: 'application/zip',
        buffer: Buffer.from(zipSync({
          'plugin.json': strToU8(JSON.stringify(manifest)),
          'modules/index.js': strToU8(moduleSource(moduleId)),
        })),
      },
      grantedPermissions: JSON.stringify(permissions),
    },
  })
  expect(installed.ok(), await installed.text()).toBe(true)

  try {
    await openSiteEditor(page)
    await createPage(page, pageName, slug)
    await page.getByRole('treeitem', { name: `Open page ${pageName}` }).click()
    await insertModuleViaPicker(page, moduleId)

    const drawn = canvasFrame(page).locator('.e2e-price')
    await expect(drawn).toHaveText('Preview 10 sees undefined,undefined,undefined,undefined')
    await expect(drawn).toHaveCSS('color', 'rgb(1, 2, 3)')
    await setPropValue(page, 'amount', '25')
    await expect(drawn).toContainText('Preview 25')
    await expect(drawn.locator('img')).not.toHaveAttribute('onerror')
    expect(await page.evaluate(() => '__e2ePackRan' in window)).toBe(false)
    expect(errors).toEqual([])
    await page.screenshot({ path: '.tmp/evidence/plugin-module-canvas.png' })

    await publishDraft(page)
    await expect(async () => {
      const html = await (await admin.get(`${PUBLIC_BASE_URL}/${slug}`)).text()
      expect(html).toContain('Price 25')
    }).toPass({ timeout: 20_000 })
  } finally {
    await stepUp()
    await admin.delete(`/admin/api/cms/plugins/${pluginId}`, { headers })
  }
})
