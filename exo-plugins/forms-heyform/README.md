# exo.forms.heyform — Forms in Launch CMS

Adds **Forms** to the CMS top bar (`/admin/plugins/exo.forms.heyform/forms`). It talks to our HeyForm fork at
apply.exoent.co (repo `jaysteel-bit/Exo-HeyForm`) through its GraphQL API.

- **Your forms:** every form with visits, submissions, completion and average time for the last 30 days, plus all-time
  submissions, and Edit / Results links into HeyForm.
- **New form:** Lead magnet, Quiz funnel, Short application (ads) or Blank. Created, themed in Exo colours, published, with
  hidden fields (`entry`, `utm_*`, `ph_did`) and the lead-router webhook copied from the Exo Application (`lnWUSwY0`), so
  its submissions reach PostHog, Flow OS, Telegram and the confirmation email like the application does. Optional welcome
  video (YouTube, Vimeo, Loom, Stream or mp4) plays in the side space (HeyForm `3.0.4-exo.3`).
- **Tracked link:** `entry=lp:<page>:<where>` for site links, `entry=<source>:<campaign>` elsewhere, plus `utm_*`, optional
  `email={{merge tag}}` prefill for email tools, and a copy-ready button snippet.

Settings (Plugins → Exo Forms → Settings): HeyForm address, HeyForm login email, HeyForm password (secret; only the server
routes read it), website. Without the login, only the link builder works.

## Build and install

```sh
cd exo-plugins/forms-heyform
bun ../../src/core/plugin-sdk/cli/index.ts lint
bun ../../src/core/plugin-sdk/cli/index.ts build   # on Windows zip dist/ yourself with forward-slash names
bun test admin/link.test.ts
PLUGIN_ID=exo.forms.heyform PLUGIN_GRANT=cms.routes,network.outbound,admin.navigation,editor.code \
  bun <workspace>/scripts/launch-cms/cms-api.ts exo-plugins/forms-heyform.plugin.zip <admin-creds> <r2-creds> install
```

Installed 2026-12-14 as 0.1.1. Needs the cms.exoflowos.com gate to pass `/runtime/*` (plugin React runtime) — fixed the
same day.
