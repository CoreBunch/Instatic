/**
 * The onboarding step rules, exercised through the pure `deriveOnboardingFacts`
 * so no network or store is involved. The Home page rule is the one that
 * matters: setup seeds an empty, unpublished Home page, and the step must read
 * open until something is published, then done. Counting
 * pages (the old rule) could never complete for a one-page site.
 */
import { describe, expect, it } from 'bun:test'
import type { SiteDocument } from '@core/page-tree'
import { deriveOnboardingFacts, type OnboardingLookups } from './useOnboardingState'

function site(overrides: Partial<SiteDocument> = {}): SiteDocument {
  return { name: 'Untitled Site', settings: {}, pages: [], ...overrides } as unknown as SiteDocument
}

function lookups(overrides: Partial<OnboardingLookups> = {}): OnboardingLookups {
  return {
    site: site(),
    pagesStats: { total: 1, published: 0, drafts: 1, scheduled: 0, deltaPublishedThisWeek: 0 },
    mailMode: 'off',
    userCount: 1,
    pluginCount: 0,
    ...overrides,
  }
}

describe('deriveOnboardingFacts: Home page step', () => {
  it('is open on a fresh install, where the seeded Home page is unpublished', () => {
    expect(deriveOnboardingFacts(lookups()).homePage).toBe(false)
  })

  it('completes once a page is published, even when it is the only page', () => {
    const facts = deriveOnboardingFacts(
      lookups({ pagesStats: { total: 1, published: 1, drafts: 0, scheduled: 0, deltaPublishedThisWeek: 1 } }),
    )
    expect(facts.homePage).toBe(true)
  })

  it('stays open while pages are only drafts, however many there are', () => {
    const facts = deriveOnboardingFacts(
      lookups({ pagesStats: { total: 4, published: 0, drafts: 4, scheduled: 0, deltaPublishedThisWeek: 0 } }),
    )
    expect(facts.homePage).toBe(false)
  })

  it('soft-fails to open when the pages stats read failed', () => {
    expect(deriveOnboardingFacts(lookups({ pagesStats: undefined })).homePage).toBe(false)
  })
})

describe('deriveOnboardingFacts: the other steps', () => {
  it('reports a clean install with every step open', () => {
    expect(deriveOnboardingFacts(lookups())).toEqual({
      loading: false,
      framework: false,
      homePage: false,
      email: false,
      team: false,
      plugin: false,
    })
  })

  it('completes framework on a chosen mode, email once mail is sent, team and plugin on counts', () => {
    const facts = deriveOnboardingFacts(
      lookups({
        site: site({ settings: { framework: { mode: 'full' } } } as Partial<SiteDocument>),
        mailMode: 'send',
        userCount: 3,
        pluginCount: 2,
      }),
    )
    expect(facts.framework).toBe(true)
    expect(facts.email).toBe(true)
    expect(facts.team).toBe(true)
    expect(facts.plugin).toBe(true)
  })

  it('keeps email open while mail is only captured to the activity log', () => {
    expect(deriveOnboardingFacts(lookups({ mailMode: 'capture' })).email).toBe(false)
  })

  it('treats failed mail, user and plugin reads as open', () => {
    const facts = deriveOnboardingFacts(
      lookups({ mailMode: undefined, userCount: undefined, pluginCount: undefined }),
    )
    expect(facts.email).toBe(false)
    expect(facts.team).toBe(false)
    expect(facts.plugin).toBe(false)
  })
})
