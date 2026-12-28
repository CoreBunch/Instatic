import { expect, test } from '@playwright/test'
import { OWNER } from './helpers'

/**
 * ADMIN-019: broadcasts, automations and the email builder.
 *
 * Writes a broadcast from a ready-made design, changes it on the canvas, sees
 * the change in the email that would be sent, narrows its members, and reads on
 * the review what still stands in the way. Sending, consent and timing are
 * covered on both databases in `src/__tests__/server/mailCampaigns.test.ts`.
 */
test('owner designs a broadcast and sets up an automation (ADMIN-019)', async ({ page }) => {
  test.slow()
  // A class of the site, written the way a page's class is: the browser has to work out what it comes to.
  await page.route('**/admin/api/cms/mail/site-styles', (route) => route.fulfill({
    json: {
      classes: [{
        id: 'brand', name: 'brand-title', kind: 'class', selector: '.brand-title', order: 0,
        styles: { color: 'var(--brand)', fontSize: 'clamp(1rem, 5vw, 4rem)', background: 'none', borderWidth: '2px', fontStyle: 'inherit' },
        contextStyles: { phone: { textAlign: 'center' }, wide: { paddingTop: '40px' } }, createdAt: 0, updatedAt: 0,
      }],
      contexts: [{ id: 'phone', media: '(max-width: 480px)' }, { id: 'wide', media: '(min-width: 600px)' }],
      css: ':root{--brand:rgb(18 52 86)}.brand-title{color:var(--brand);font-size:clamp(1rem,5vw,4rem);background:none;border-width:2px;font-style:inherit}@media (max-width:480px){.brand-title{text-align:center}}@media (min-width:600px){.brand-title{padding-top:40px}}',
    },
  }))
  await page.goto('/admin/email')
  await page.getByTestId('new-broadcast').first().click()
  const composer = page.getByTestId('broadcast-composer')
  await expect(composer).toBeVisible()
  await page.getByLabel('Name, for your own list').fill('E2E letter')
  await page.getByLabel('Subject').fill('A letter from {site.name}')

  // ── The builder: a starting point, an edit on the canvas, back again ──────
  await page.getByRole('button', { name: 'Design', exact: true }).click()
  await page.getByText('Newsletter', { exact: true }).click()
  const builder = page.getByTestId('email-builder')
  await expect(builder).toBeVisible()
  const canvas = page.locator('[data-testid="canvas-frame-desktop"] iframe').contentFrame()
  await canvas.getByRole('heading', { name: 'A headline worth opening' }).click()
  await builder.getByRole('textbox', { name: 'Text', exact: true }).fill('Changed on the canvas')
  await expect(canvas.getByRole('heading', { name: 'Changed on the canvas' })).toBeVisible()
  const heading = canvas.getByRole('heading', { name: 'Changed on the canvas' })
  await builder.getByTestId('class-picker-input').fill('brand-title')
  await builder.getByTestId('class-picker-submit').click()
  await expect(heading).toHaveCSS('color', 'rgb(18, 52, 86)')
  await expect(heading).toHaveCSS('font-size', '34px')
  const phone = page.locator('[data-testid="canvas-frame-mobile"] iframe').contentFrame()
  await expect(phone.getByRole('heading', { name: 'Changed on the canvas' })).toHaveCSS('text-align', 'center')
  // What it does on a wide screen only, it does not do on a phone.
  await expect(heading).toHaveCSS('padding-top', '40px')
  await expect(phone.getByRole('heading', { name: 'Changed on the canvas' })).toHaveCSS('padding-top', '0px')
  await page.screenshot({ path: '.tmp/evidence/email-builder.png' })
  await builder.getByRole('button', { name: 'Done' }).click()
  await expect(builder).toBeHidden()

  await page.getByRole('button', { name: 'Preview and test' }).click()
  const preview = page.getByRole('dialog', { name: 'Preview and test' })
  await expect(preview.getByText(`A letter from ${OWNER.siteName}`)).toBeVisible()
  await expect(preview.locator('iframe').first().contentFrame().getByText('Changed on the canvas')).toHaveCSS('color', 'rgb(18, 52, 86)')
  await page.keyboard.press('Escape')

  // ── Who gets it, and what is still missing ───────────────────────────────
  await page.getByTestId('campaign-step-audience').click()
  await page.getByRole('button', { name: 'Narrow it down' }).click()
  await expect(page.getByRole('button', { name: 'Add condition' })).toBeVisible()
  await page.getByTestId('campaign-step-review').click()
  await expect(page.getByText('Your postal address is missing.', { exact: false }).first()).toBeVisible()
  // An email about the site goes to every member, and needs no postal address.
  await page.getByTestId('campaign-step-audience').click()
  await page.getByRole('button', { name: 'All members' }).click()
  await page.getByTestId('campaign-step-review').click()
  await expect(page.getByText('Your postal address is missing.', { exact: false })).toHaveCount(0)
  await expect(page.getByTestId('broadcast-send')).toBeDisabled()

  // It was saved along the way.
  await page.getByRole('button', { name: 'Back to broadcasts' }).click()
  await expect(composer).toBeHidden()
  const saved = await page.evaluate(async () => {
    const { broadcasts } = await (await fetch('/admin/api/cms/mail/broadcasts')).json()
    const { broadcast } = await (await fetch(`/admin/api/cms/mail/broadcasts/${broadcasts[0].id}`)).json()
    return broadcast.content.design.styleRules['site:brand']
  })
  expect(saved.styles).toMatchObject({ color: '#123456', fontSize: '34px', backgroundColor: 'transparent', borderTopWidth: '2px' })
  expect(saved.styles).not.toHaveProperty('fontStyle')
  await page.reload()
  await page.getByRole('button', { name: /E2E letter/ }).first().click()
  await expect(composer).toBeVisible()
  await expect(page.getByLabel('Subject')).toHaveValue('A letter from {site.name}')
  await expect(page.getByTestId('open-email-builder')).toBeVisible()
  await page.getByRole('button', { name: 'Back to broadcasts' }).click()

  // The site editor is itself again: the builder left nothing of the email in it.
  // Through the menu, not a page load: a load would start the editor's store afresh.
  await page.getByRole('link', { name: 'Site', exact: true }).click()
  await expect(page.locator('[data-testid^="canvas-frame-"]').first()).toBeVisible()
  await expect(page.getByText('Changed on the canvas')).toHaveCount(0)

  // ── An automation from a recipe ──────────────────────────────────────────
  await page.goto('/admin/email?section=automations')
  await page.getByTestId('recipe-win-back').click()
  await expect(page.getByTestId('automation-editor')).toBeVisible()
  await page.getByRole('button', { name: /Send an email/ }).first().click()
  await expect(page.getByLabel('Subject')).toBeVisible()
  await page.screenshot({ path: '.tmp/evidence/email-automation.png' })
})
