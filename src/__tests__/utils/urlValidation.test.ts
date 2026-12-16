import { describe, it, expect } from 'bun:test'
import { isSafeUrl } from '@core/html-sanitize'
import { isValidUrl, isValidImageUrl } from '@core/utils/urlValidation'

// ---------------------------------------------------------------------------
// isValidUrl
// ---------------------------------------------------------------------------

describe('isValidUrl', () => {
  describe('empty / falsy values', () => {
    it('returns true for empty string (optional field)', () => {
      expect(isValidUrl('')).toBe(true)
    })
  })

  describe('allowed protocols', () => {
    it('accepts https:', () => {
      expect(isValidUrl('https://example.com')).toBe(true)
    })

    it('accepts https: with path and query', () => {
      expect(isValidUrl('https://example.com/path?q=1#hash')).toBe(true)
    })

    it('accepts http:', () => {
      expect(isValidUrl('http://example.com')).toBe(true)
    })

    it('accepts mailto:', () => {
      expect(isValidUrl('mailto:user@example.com')).toBe(true)
    })

    it('accepts tel:', () => {
      expect(isValidUrl('tel:+4912345678')).toBe(true)
      expect(isValidUrl('tel:123-456-7890')).toBe(true)
    })

    it('accepts sms:', () => {
      expect(isValidUrl('sms:+4912345678')).toBe(true)
      expect(isValidUrl('sms:+15551234567?body=hello')).toBe(true)
    })
  })

  it('accepts exactly the absolute schemes the publisher keeps (#689)', () => {
    const samples = [
      'https://example.com',
      'http://example.com',
      'mailto:user@example.com',
      'tel:+4912345678',
      'sms:+4912345678',
      'javascript:alert(1)',
      'vbscript:msgbox(1)',
      'data:text/html,hi',
      'ftp://example.com',
      'blob:https://example.com/x',
      'file:///etc/passwd',
      'skype:someone',
    ]
    for (const url of samples) {
      expect([url, isValidUrl(url)]).toEqual([url, isSafeUrl(url)])
    }
  })

  describe('rejected protocols', () => {
    it('rejects javascript:', () => {
      expect(isValidUrl('javascript:alert(1)')).toBe(false)
    })

    it('rejects data:text/html', () => {
      expect(isValidUrl('data:text/html,<script>alert(1)</script>')).toBe(false)
    })

    it('rejects data:image/ (not appropriate for general URLs)', () => {
      expect(isValidUrl('data:image/png;base64,abc')).toBe(false)
    })

    it('rejects ftp:', () => {
      expect(isValidUrl('ftp://files.example.com')).toBe(false)
    })

    it('rejects blob:', () => {
      expect(isValidUrl('blob:https://example.com/abc-123')).toBe(false)
    })

    it('rejects file:', () => {
      expect(isValidUrl('file:///etc/passwd')).toBe(false)
    })

    it('rejects custom scheme', () => {
      expect(isValidUrl('myapp://action')).toBe(false)
    })
  })

  describe('malformed input', () => {
    it('rejects plain text without protocol', () => {
      expect(isValidUrl('not a url')).toBe(false)
    })
  })

  describe('relative links and data tokens (#237)', () => {
    it('accepts every relative form the publisher keeps', () => {
      for (const url of ['/relative/path', '/about', '#top', '?page=2', './a', '../a', 'a.html', '//example.com']) {
        expect([url, isValidUrl(url)]).toEqual([url, true])
        expect([url, isSafeUrl(url)]).toEqual([url, true])
      }
    })

    it('accepts data tokens alone, in a path, and in an absolute URL', () => {
      expect(isValidUrl('{currentEntry.website}')).toBe(true)
      expect(isValidUrl('/kunden/{currentEntry.slug}')).toBe(true)
      expect(isValidUrl('https://example.com/{currentEntry.slug}')).toBe(true)
    })

    it('still rejects prose and unsafe schemes hidden behind a token', () => {
      expect(isValidUrl('see the about page')).toBe(false)
      expect(isValidUrl('javascript:{currentEntry.slug}')).toBe(false)
    })
  })
})

// ---------------------------------------------------------------------------
// isValidImageUrl
// ---------------------------------------------------------------------------

describe('isValidImageUrl', () => {
  describe('empty / falsy values', () => {
    it('returns true for empty string (render() returns empty html for empty src)', () => {
      expect(isValidImageUrl('')).toBe(true)
    })
  })

  describe('allowed protocols', () => {
    it('accepts https:', () => {
      expect(isValidImageUrl('https://example.com/image.png')).toBe(true)
    })

    it('accepts http:', () => {
      expect(isValidImageUrl('http://example.com/image.jpg')).toBe(true)
    })

    it('accepts data:image/png;base64', () => {
      expect(isValidImageUrl('data:image/png;base64,iVBORw0KGgo=')).toBe(true)
    })

    it('accepts data:image/jpeg', () => {
      expect(isValidImageUrl('data:image/jpeg;base64,/9j/4AAQ=')).toBe(true)
    })

    it('accepts data:image/svg+xml', () => {
      expect(isValidImageUrl('data:image/svg+xml;base64,PHN2Zy8+')).toBe(true)
    })

    it('accepts data:image/gif', () => {
      expect(isValidImageUrl('data:image/gif;base64,R0lGODlh')).toBe(true)
    })

    it('accepts data:image/webp', () => {
      expect(isValidImageUrl('data:image/webp;base64,UklGRg==')).toBe(true)
    })
  })

  describe('rejected protocols', () => {
    it('rejects javascript:', () => {
      expect(isValidImageUrl('javascript:alert(1)')).toBe(false)
    })

    it('rejects data:text/html', () => {
      expect(isValidImageUrl('data:text/html,<h1>hi</h1>')).toBe(false)
    })

    it('rejects data:application/javascript', () => {
      expect(isValidImageUrl('data:application/javascript,alert(1)')).toBe(false)
    })

    it('rejects data:application/octet-stream', () => {
      expect(isValidImageUrl('data:application/octet-stream;base64,abc')).toBe(false)
    })

    it('rejects mailto: (not valid for image src)', () => {
      expect(isValidImageUrl('mailto:user@example.com')).toBe(false)
    })

    it('rejects ftp:', () => {
      expect(isValidImageUrl('ftp://files.example.com/image.png')).toBe(false)
    })

    it('rejects blob:', () => {
      expect(isValidImageUrl('blob:https://example.com/abc-123')).toBe(false)
    })

    it('rejects file:', () => {
      expect(isValidImageUrl('file:///home/user/image.png')).toBe(false)
    })
  })

  describe('malformed input', () => {
    it('rejects plain text', () => {
      expect(isValidImageUrl('not a url')).toBe(false)
    })

    it('rejects relative path', () => {
      expect(isValidImageUrl('/images/photo.png')).toBe(false)
    })

    it('rejects protocol-relative URL', () => {
      expect(isValidImageUrl('//example.com/image.png')).toBe(false)
    })
  })

  describe('allowlist boundaries — isValidUrl vs isValidImageUrl differ', () => {
    it('mailto: is valid for isValidUrl but not isValidImageUrl', () => {
      const url = 'mailto:user@example.com'
      expect(isValidUrl(url)).toBe(true)
      expect(isValidImageUrl(url)).toBe(false)
    })

    it('tel: and sms: are valid for isValidUrl but not isValidImageUrl', () => {
      const tel = 'tel:+4912345678'
      expect(isValidUrl(tel)).toBe(true)
      expect(isValidImageUrl(tel)).toBe(false)

      const sms = 'sms:+4912345678'
      expect(isValidUrl(sms)).toBe(true)
      expect(isValidImageUrl(sms)).toBe(false)
    })

    it('data:image/* is valid for isValidImageUrl but not isValidUrl', () => {
      const url = 'data:image/png;base64,abc='
      expect(isValidUrl(url)).toBe(false)
      expect(isValidImageUrl(url)).toBe(true)
    })
  })
})
