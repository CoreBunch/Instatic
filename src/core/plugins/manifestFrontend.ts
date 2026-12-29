/**
 * The host's rules for the manifest's `frontend` block: the tags a plugin has
 * the host inject into published pages (`assets`) and the third-party origins
 * those pages may load scripts and frames from (`origins`).
 *
 * The block's shape is the SDK's (`src/core/plugin-sdk/manifest/schema.ts`).
 * This module holds what a schema cannot express, the coherence rules, and
 * the origin-matching helpers shared by the parser, the publisher's injection
 * pipeline and the lint CLI.
 */

import type { PluginFrontendDeclarations } from '@core/plugin-sdk'

// Names that are not one site's to give away. The schema's host grammar cannot tell
// `*.example.com` from `*.co.uk`, and vendoring the Public Suffix List for a
// consent-screen field is out of proportion, so two cheap rules cover the
// cases that matter:
//
//   1. Private-network and unroutable top-level names are not public hosts.
//      (`.example` and `.test` stay allowed: documentation and tests use them.)
//   2. A wildcard must sit under a name one party controls. A listed
//      country-code suffix (`co.uk`, `com.au`) or a well-known shared-hosting
//      domain (`github.io`, `vercel.app`) hands `script-src` to anyone who can
//      register a subdomain there. Name the exact host instead.
//
// The list is a floor, not a guarantee: the install review still shows every
// wildcard with a warning, because that is where a person decides.
const NON_PUBLIC_TOP_LEVEL_LABELS = new Set([
  'localhost', 'local', 'localdomain', 'internal', 'intranet', 'lan', 'home',
  'corp', 'invalid', 'onion',
])

// Country-code public suffixes, spelled out. A heuristic ("a common label
// under any two-letter code") also catches ordinary registered names such as
// `ac.me` and `co.de`, so only suffixes known to be registries' are listed.
const COUNTRY_PUBLIC_SUFFIXES = new Set([
  'ac.uk', 'co.uk', 'gov.uk', 'ltd.uk', 'me.uk', 'net.uk', 'org.uk', 'plc.uk', 'sch.uk',
  'com.au', 'edu.au', 'gov.au', 'net.au', 'org.au',
  'ac.nz', 'co.nz', 'govt.nz', 'net.nz', 'org.nz',
  'ac.jp', 'co.jp', 'go.jp', 'ne.jp', 'or.jp',
  'com.br', 'gov.br', 'net.br', 'org.br',
  'com.cn', 'gov.cn', 'net.cn', 'org.cn',
  'ac.in', 'co.in', 'gov.in', 'net.in', 'org.in',
  'co.za', 'gov.za', 'org.za',
  'co.kr', 'or.kr', 'co.il', 'co.id', 'co.th',
  'com.ar', 'com.hk', 'com.mx', 'com.my', 'com.ph', 'com.pl', 'com.sg',
  'com.tr', 'com.tw', 'com.ua', 'com.vn',
])

// Domains where each subdomain belongs to a different customer. A wildcard
// directly under one is refused; a wildcard under a customer's own name there
// (`*.acme.vercel.app`) is one party's and stays allowed.
const SHARED_HOSTING_SUFFIXES: readonly string[] = [
  'appspot.com', 'azureedge.net', 'azurewebsites.net',
  'blob.core.windows.net', 'cloudfront.net', 'firebaseapp.com', 'fly.dev',
  'github.io', 'githubusercontent.com', 'gitlab.io', 'glitch.me',
  'herokuapp.com', 'netlify.app', 'onrender.com', 'pages.dev', 'r2.dev',
  'surge.sh', 'vercel.app', 'web.app', 'workers.dev',
]

// AWS nests its shared endpoints (`s3.eu-west-1.amazonaws.com`), so a wildcard
// anywhere under it is refused.
const SHARED_HOSTING_TREES: readonly string[] = ['amazonaws.com']

/** Why a syntactically valid `frontend.origins` entry is refused, or `null` when it is fine. */
function frontendOriginRejection(origin: string): string | null {
  const wildcard = origin.startsWith('*.')
  const name = wildcard ? origin.slice(2) : origin
  const labels = name.split('.')
  const topLevel = labels[labels.length - 1]!
  if (NON_PUBLIC_TOP_LEVEL_LABELS.has(topLevel)) {
    return `"${origin}" is not a public host`
  }
  if (COUNTRY_PUBLIC_SUFFIXES.has(name)) {
    return `"${origin}" is a public suffix, not a host`
  }
  const coversSharedHosting =
    SHARED_HOSTING_SUFFIXES.includes(name) ||
    SHARED_HOSTING_TREES.some((tree) => name === tree || name.endsWith(`.${tree}`))
  if (wildcard && coversSharedHosting) {
    return `"${origin}" covers a shared hosting domain where anyone can register a subdomain; name the exact host`
  }
  return null
}

/**
 * Cross-field rules the schema cannot express. Throws an
 * `Invalid plugin manifest: …` error on the first violation.
 */
export function assertFrontendCoherent(frontend: PluginFrontendDeclarations, permissions: readonly string[]): void {
  const declaredScriptOrigins = frontend.origins?.scripts ?? []
  const declaredFrameOrigins = frontend.origins?.frames ?? []
  if (declaredScriptOrigins.length + declaredFrameOrigins.length > 0) {
    // Origins widen the published page's policy, so they ride the same
    // consent as the tags themselves.
    if (!permissions.includes('frontend.assets')) {
      throw new Error(
        `Invalid plugin manifest: \`frontend.origins\` is declared but the ` +
        `\`frontend.assets\` permission is not requested.`,
      )
    }
    for (const [field, hosts] of [['scripts', declaredScriptOrigins], ['frames', declaredFrameOrigins]] as const) {
      if (new Set(hosts).size !== hosts.length) {
        throw new Error(`Invalid plugin manifest: duplicate entry in \`frontend.origins.${field}\`.`)
      }
      for (const host of hosts) {
        const rejection = frontendOriginRejection(host)
        if (rejection) {
          throw new Error(`Invalid plugin manifest: \`frontend.origins.${field}\` entry ${rejection}.`)
        }
      }
    }
  }
  if (frontend.assets.length > 0) {
    if (!permissions.includes('frontend.assets')) {
      throw new Error(
        `Invalid plugin manifest: \`frontend.assets\` is non-empty but the ` +
        `\`frontend.assets\` permission is not requested.`,
      )
    }
    for (const asset of frontend.assets) {
      if (asset.kind === 'script' && isExternalFrontendScriptSrc(asset.src)) {
        const host = externalFrontendScriptHost(asset.src)
        if (!host || !frontendOriginAllowsHost(declaredScriptOrigins, host)) {
          throw new Error(
            `Invalid plugin manifest: \`frontend.assets\` script "${asset.src}" loads from a host ` +
            `that is not declared in \`frontend.origins.scripts\`.`,
          )
        }
      }
      // `attrs` is allowed to be missing (TypeBox enforces the shape we
      // accept), but `script-inline` / `style-inline` must declare *some*
      // content — schema covers that too.
      if (asset.kind === 'link' && !asset.attrs.rel && !asset.attrs.href) {
        throw new Error(
          `Invalid plugin manifest: \`frontend.assets\` <link> declaration ` +
          `must include at least \`rel\` or \`href\`.`,
        )
      }
      if (asset.kind === 'meta' && !asset.attrs.name && !asset.attrs.property
          && !asset.attrs.charset && !asset.attrs['http-equiv']) {
        throw new Error(
          `Invalid plugin manifest: \`frontend.assets\` <meta> declaration ` +
          `must include \`name\`, \`property\`, \`charset\`, or \`http-equiv\`.`,
        )
      }
    }
  }
}

// ---------------------------------------------------------------------------
// frontend.origins helpers — shared by the parser, the publisher and the lint CLI
// ---------------------------------------------------------------------------

/** Whether a `frontend.assets[]` script `src` is an absolute address rather than a package path. */
export function isExternalFrontendScriptSrc(src: string): boolean {
  return src.startsWith('https://')
}

/** The lowercase hostname of an absolute script address, or `null` when it cannot be read. */
export function externalFrontendScriptHost(src: string): string | null {
  const match = /^https:\/\/([a-z0-9.-]+)(?:[/?]|$)/.exec(src)
  return match ? match[1]! : null
}

/**
 * Whether `host` is covered by a `frontend.origins` list. An entry matches its
 * own name exactly; a leading `*.` matches any subdomain depth, as the same
 * source expression does in a browser's policy, but never the bare domain.
 */
export function frontendOriginAllowsHost(origins: readonly string[], host: string): boolean {
  return origins.some((origin) =>
    origin.startsWith('*.') ? host.endsWith(origin.slice(1)) && host.length > origin.length - 1 : origin === host,
  )
}
