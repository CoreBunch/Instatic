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
  await page.screenshot({ path: '.tmp/evidence/email-builder.png' })
  await builder.getByRole('button', { name: 'Done' }).click()
  await expect(builder).toBeHidden()

  await page.getByRole('button', { name: 'Preview and test' }).click()
  const preview = page.getByRole('dialog', { name: 'Preview and test' })
  await expect(preview.getByText(`A letter from ${OWNER.siteName}`)).toBeVisible()
  await expect(preview.locator('iframe').first().contentFrame().getByText('Changed on the canvas')).toBeVisible()
  await page.keyboard.press('Escape')

  // ── Who gets it, and what is still missing ───────────────────────────────
  await page.getByTestId('campaign-step-audience').click()
  await page.getByRole('button', { name: 'Narrow it down' }).click()
  await expect(page.getByRole('button', { name: 'Add condition' })).toBeVisible()
  await page.getByTestId('campaign-step-review').click()
  await expect(page.getByText('Your postal address is missing.', { exact: false }).first()).toBeVisible()
  await expect(page.getByTestId('broadcast-send')).toBeDisabled()

  // It was saved along the way.
  await page.getByRole('button', { name: 'Back to broadcasts' }).click()
  await expect(composer).toBeHidden()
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
