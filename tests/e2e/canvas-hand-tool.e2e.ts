import { expect, test, type Locator, type Page } from '@playwright/test'
import { canvasFrame, createPage, insertNotchModule, openSiteEditor } from './helpers'

/**
 * A plain left-drag pans the design canvas: with the Select tool a press that
 * moves, with the Hand tool every press. Both exist for pen tablets that report
 * as a mouse, where holding Space or a stylus button is not an option. Real Chromium is required: the pan starts inside a breakpoint iframe and is
 * relayed to the parent canvas, which the unit DOM can't reproduce.
 */

async function canvasTranslate(page: Page): Promise<string> {
  return page.getByTestId('canvas-transform-layer').evaluate((el) => (el as HTMLElement).style.transform)
}

async function dragFromCenter(page: Page, target: Locator, dx: number, dy: number): Promise<void> {
  const box = await target.boundingBox()
  if (!box) throw new Error('drag target has no bounding box')
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx, y + dy, { steps: 8 })
  await page.mouse.up()
}

/** Click the frame's empty page area, near its bottom edge. */
async function tapBelowContent(frameBody: Locator): Promise<void> {
  const box = await frameBody.boundingBox()
  if (!box) throw new Error('frame body has no bounding box')
  await frameBody.click({ position: { x: box.width / 2, y: box.height - 40 } })
}

test.describe('canvas drag pan and Hand tool', () => {
  test('click selects, drag pans, and the Hand tool never selects (SITE-029)', async ({ page }) => {
    test.setTimeout(90_000)

    const suffix = Date.now().toString(36)
    const pageName = `Hand tool ${suffix}`
    await openSiteEditor(page)
    await createPage(page, pageName, `hand-tool-${suffix}`)
    await page.getByRole('treeitem', { name: `Open page ${pageName}` }).click()
    await insertNotchModule(page, 'container')

    const frame = canvasFrame(page)
    const placeholder = frame.locator('[data-canvas-module-placeholder]').first()
    await expect(placeholder).toBeVisible()
    const selected = frame.locator('[data-canvas-selected]')
    const frameBody = frame.locator('body')
    const root = page.getByTestId('canvas-root')
    const designTab = page.getByTestId('canvas-mode-toggle-design')

    // Select tool: a click selects, and a tap below the container moves the
    // selection off it.
    await placeholder.click()
    await expect(selected).toHaveCount(1)
    const containerId = await selected.getAttribute('data-node-id') ?? ''
    await tapBelowContent(frameBody)
    await expect(selected).not.toHaveAttribute('data-node-id', containerId)
    await placeholder.click()
    await expect(selected).toHaveAttribute('data-node-id', containerId)

    // Select tool: a drag pans by the distance dragged and leaves the
    // selection alone; a wobble below the threshold does not pan.
    const start = await canvasTranslate(page)
    await dragFromCenter(page, frameBody, 3, 2)
    expect(await canvasTranslate(page)).toBe(start)
    await placeholder.click()
    await dragFromCenter(page, frameBody, 60, 40)
    await expect.poll(() => canvasTranslate(page)).not.toBe(start)
    await expect(selected).toHaveAttribute('data-node-id', containerId)
    await expect(frame.locator('html')).not.toHaveAttribute('data-instatic-canvas-panning')

    // Hovering the Design tab offers both tools; the tab shows the picked one.
    await designTab.hover()
    await expect(page.getByTestId('canvas-tool-select')).toHaveAttribute('aria-checked', 'true')
    await page.getByTestId('canvas-tool-pan').click()
    await expect(designTab).toHaveAttribute('data-canvas-tool', 'pan')
    await expect(root).toHaveAttribute('data-canvas-tool', 'pan')
    await expect(frame.locator('html')).toHaveAttribute('data-instatic-canvas-tool', 'pan')

    // Hand tool: a drag pans, a tap selects nothing.
    const beforePan = await canvasTranslate(page)
    await dragFromCenter(page, frameBody, -60, -40)
    await expect.poll(() => canvasTranslate(page)).not.toBe(beforePan)
    await tapBelowContent(frameBody)
    await expect(selected).toHaveAttribute('data-node-id', containerId)

    // H toggles straight after picking with the mouse, and also from inside a
    // frame, where the keystroke starts in the iframe document.
    await page.keyboard.press('h')
    await expect(designTab).toHaveAttribute('data-canvas-tool', 'select')
    await expect(frame.locator('html')).not.toHaveAttribute('data-instatic-canvas-tool', 'pan')
    await placeholder.click()
    await page.keyboard.press('h')
    await expect(designTab).toHaveAttribute('data-canvas-tool', 'pan')

    // Escape puts the Hand tool down without clearing the selection.
    await page.keyboard.press('Escape')
    await expect(designTab).toHaveAttribute('data-canvas-tool', 'select')
    await expect(selected).toHaveAttribute('data-node-id', containerId)

    // V returns to the Select tool, and stays there if pressed again.
    await page.keyboard.press('h')
    await expect(designTab).toHaveAttribute('data-canvas-tool', 'pan')
    await page.keyboard.press('v')
    await expect(designTab).toHaveAttribute('data-canvas-tool', 'select')
    await page.keyboard.press('v')
    await expect(designTab).toHaveAttribute('data-canvas-tool', 'select')
  })
})
