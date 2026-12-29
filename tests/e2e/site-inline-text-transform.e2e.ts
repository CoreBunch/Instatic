import { expect, test } from '@playwright/test'
import { canvasFrame, createPage, insertNotchModule, openSiteEditor, setPropValue } from './helpers'

test('inline canvas edit stores the text as typed under text-transform (EDIT-003)', async ({ page }) => {
  const slug = `inline-case-${Date.now()}`
  const original = 'Opening hours'
  const typed = 'Hello world'
  await openSiteEditor(page)
  await createPage(page, 'Inline case', slug)
  await insertNotchModule(page, 'text')
  await setPropValue(page, 'text', original)

  const frame = canvasFrame(page)
  const block = frame.getByText(original, { exact: true })
  await expect(block).toBeVisible()
  // Style the canvas document only, so the shared E2E site keeps no stylesheet
  // that would upper-case text in later specs.
  await frame.locator('body').evaluate((body) => {
    const style = body.ownerDocument.createElement('style')
    style.textContent = '[data-node-id] { text-transform: uppercase; }'
    body.ownerDocument.head.append(style)
  })
  await expect(block).toHaveCSS('text-transform', 'uppercase')

  await block.dblclick()
  const surface = frame.locator('[contenteditable="plaintext-only"]')
  await expect(surface).toBeFocused()
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.type(typed)
  await page.keyboard.press('ControlOrMeta+Enter')
  await expect(surface).toHaveCount(0)

  await expect(page.locator('#ctrl-text')).toHaveValue(typed)

  // A second edit of the same element keeps saving, and Enter still stores a
  // line break.
  await frame.getByText(typed, { exact: true }).dblclick()
  await expect(surface).toBeFocused()
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.type('First line')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Second line')
  await page.keyboard.press('ControlOrMeta+Enter')
  await expect(surface).toHaveCount(0)
  await expect(page.locator('#ctrl-text')).toHaveValue('First line\nSecond line')
  await page.screenshot({ path: '.tmp/evidence/inline-text-transform.png' })
})
