import { afterEach, describe, expect, it } from 'bun:test'
import { cleanup, render } from '@testing-library/react'
import type { ModuleComponentProps } from '@core/module-engine'
import { editorPluginModuleComponentFactory } from '@site/canvas/pluginModuleComponentFactory'

afterEach(cleanup)

function preview(html: string, css?: string) {
  const Component = editorPluginModuleComponentFactory({
    id: 'acme.cards.card', name: 'Card', category: 'Acme', version: '1.0.0', defaults: {}, schema: {},
    render: () => ({ html, css }),
  })
  return render(<Component {...({ props: {} } as ModuleComponentProps)} />).container
}

describe('plugin module canvas preview', () => {
  it('drops everything in the HTML that could run in the admin origin', () => {
    const root = preview(
      '<p class="card" style="color: red" onclick="x()">Hi</p><script>x()</script><img src="/a.png" onerror="x()">'
      + '<a href="javascript:x()">go</a><svg onload="x()"><path d="M0 0"></path></svg>'
      + '<iframe src="https://example.com/embed" srcdoc="<script>x()</script>" sandbox="allow-same-origin allow-scripts"></iframe>',
    )
    expect(root.innerHTML).not.toMatch(/onclick|onerror|onload|<script|javascript:|srcdoc|allow-same-origin/)
    expect(root.querySelector('p.card')?.getAttribute('style')).toContain('red')
    expect(root.querySelector('img')?.getAttribute('src')).toBe('/a.png')
    expect(root.querySelector('svg path')).not.toBeNull()
    expect(root.querySelector('iframe')?.getAttribute('src')).toBe('https://example.com/embed')
    expect(root.querySelector('iframe')?.getAttribute('sandbox')).toBe('allow-scripts')
  })

  it('keeps data: images, which placeholders use', () => {
    expect(preview('<img src="data:image/gif;base64,R0lGOD">').querySelector('img')?.getAttribute('src'))
      .toBe('data:image/gif;base64,R0lGOD')
  })

  it('puts module CSS in the canvas frame, not in the admin document', () => {
    const frame = document.implementation.createHTMLDocument('canvas')
    const Component = editorPluginModuleComponentFactory({
      id: 'acme.cards.styled', name: 'Card', category: 'Acme', version: '1.0.0', defaults: {}, schema: {},
      render: () => ({ html: '<p>Hi</p>', css: '.acme-card-styled { color: red }' }),
    })
    const { unmount } = render(<Component {...({ props: {} } as ModuleComponentProps)} />, { container: frame.body })
    try {
      expect(document.head.innerHTML).not.toContain('acme-card-styled')
      expect(frame.documentElement.innerHTML).toContain('acme-card-styled')
    } finally {
      unmount()
    }
  })
})
