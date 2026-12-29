import { afterEach, describe, expect, it } from 'bun:test'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { formUploadStorageLevel, type FormUploadStorage } from '@core/data/attachments'
import { FormUploadStorageNotice } from '@admin/pages/data/components/DataInspector/FormUploadStorageNotice'
import { RowAttachments } from '@admin/pages/data/components/DataInspector/RowAttachments'

const MIB = 1024 * 1024
const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
  cleanup()
})

function storage(usedMib: number, limitMib = 1000): FormUploadStorage {
  return { usedBytes: usedMib * MIB, limitBytes: limitMib * MIB, uploadsEnabled: limitMib > 0 }
}

describe('form upload storage notice', () => {
  it('says nothing while less than 80 percent is used', () => {
    expect(formUploadStorageLevel(storage(799))).toBe('ok')
    const { container } = render(<FormUploadStorageNotice storage={storage(799)} />)
    expect(container.innerHTML).toBe('')
  })

  it('warns from 80 percent, with the figures and what to do', () => {
    expect(formUploadStorageLevel(storage(800))).toBe('near')
    render(<FormUploadStorageNotice storage={storage(850)} />)
    const notice = screen.getByRole('status')
    expect(notice.getAttribute('data-tone')).toBe('warning')
    expect(notice.textContent).toContain('Form upload storage is 85% full')
    expect(notice.textContent).toContain('850.0 MB of 1000.0 MB used')
    expect(notice.textContent).toContain('Uploads that no longer fit are refused')
    expect(notice.textContent).toContain('Delete submissions')
    expect(notice.textContent).toContain('INSTATIC_FORM_UPLOAD_STORAGE_MB')
  })

  it('never rounds a nearly full store up to full', () => {
    render(<FormUploadStorageNotice storage={{ usedBytes: 1000 * MIB - 1, limitBytes: 1000 * MIB, uploadsEnabled: true }} />)
    expect(screen.getByRole('status').textContent).toContain('99% full')
  })

  it('says uploads are being refused once the store is full', () => {
    for (const used of [1000, 1010]) {
      expect(formUploadStorageLevel(storage(used))).toBe('full')
      render(<FormUploadStorageNotice storage={storage(used)} />)
      const notice = screen.getByRole('alert')
      expect(notice.getAttribute('data-tone')).toBe('danger')
      expect(notice.textContent).toContain('Form upload storage is full')
      expect(notice.textContent).toContain('file uploads are being refused')
      expect(notice.textContent).toContain('Delete submissions')
      expect(notice.textContent).toContain('INSTATIC_FORM_UPLOAD_STORAGE_MB')
      cleanup()
    }
  })

  it('says nothing when uploads are switched off on purpose', () => {
    const off = { usedBytes: 5 * MIB, limitBytes: 0, uploadsEnabled: false }
    expect(formUploadStorageLevel(off)).toBe('ok')
    const { container } = render(<FormUploadStorageNotice storage={off} />)
    expect(container.innerHTML).toBe('')
  })
})

describe('the attachment list of a submission', () => {
  const file = { id: 'a', name: 'document', filename: 'invoice.pdf', mimeType: 'application/pdf', sizeBytes: 2048 }

  function respondWith(body: unknown): void {
    globalThis.fetch = (async () => new Response(JSON.stringify(body), {
      headers: { 'content-type': 'application/json' },
    })) as unknown as typeof fetch
  }

  it('shows the notice above the files when the server reports a nearly full store', async () => {
    respondWith({ attachments: [file], storage: storage(900) })
    render(<RowAttachments rowId="row-1" />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Download invoice.pdf' })).toBeTruthy())
    expect(screen.getByRole('status').textContent).toContain('Form upload storage is 90% full')
  })

  it('shows only the files while there is room', async () => {
    respondWith({ attachments: [file], storage: storage(10) })
    render(<RowAttachments rowId="row-1" />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Download invoice.pdf' })).toBeTruthy())
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})
