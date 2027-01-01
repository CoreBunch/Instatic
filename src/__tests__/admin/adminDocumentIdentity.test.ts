/**
 * Admin browser-tab identity: the tab names the site once the install has
 * one, and keeps the shipped "Instatic" title and icon when it does not.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import {
  adminDocumentTitle,
  applyAdminDocumentIdentity,
} from '@admin/preauth/useAdminDocumentIdentity'

describe('adminDocumentTitle', () => {
  it('names the site', () => {
    expect(adminDocumentTitle('Oceanic Dental')).toBe('Oceanic Dental · Admin')
  })
  it('returns null without a name, so the shipped title stays', () => {
    expect(adminDocumentTitle(null)).toBeNull()
    expect(adminDocumentTitle('   ')).toBeNull()
  })
})

describe('applyAdminDocumentIdentity', () => {
  beforeEach(() => {
    document.head.innerHTML = '<link rel="icon" type="image/svg+xml" href="/favicon.svg" />'
    document.title = 'Instatic'
  })
  afterEach(() => {
    document.head.innerHTML = ''
  })

  it('sets the tab title and icon from the site identity', () => {
    applyAdminDocumentIdentity(document, { name: 'Oceanic Dental', faviconUrl: '/uploads/favicon.png' })
    const link = document.querySelector('link[rel~="icon"]')
    expect(document.title).toBe('Oceanic Dental · Admin')
    expect(link?.getAttribute('href')).toBe('/uploads/favicon.png')
    expect(link?.getAttribute('type')).toBeNull()
  })

  it('keeps the shipped title and icon for a fresh install', () => {
    applyAdminDocumentIdentity(document, { name: null, faviconUrl: null })
    expect(document.title).toBe('Instatic')
    expect(document.querySelector('link[rel~="icon"]')?.getAttribute('href')).toBe('/favicon.svg')
  })
})
