# Broadcasts, automations and the email builder

Email a site sends to its members: one email to many (**broadcasts**), emails that go to each member when something is true of them (**automations**), and the canvas they, and every template, can be designed on. The mail engine underneath (connectors, queue, activity) is in [email.md](email.md).

---

## TL;DR

- **One content shape.** `MailContent` (`src/core/mail/content.ts`): `format` (`text` or `design`), `subject`, `preheader`, a Markdown `body` and a `design`. Templates, broadcasts and automation emails all store it, and `renderMailContent` is the only renderer, on the server and in every preview.
- **Consent is separate from the account.** `marketing` email goes only to members whose `mail_preferences` row says `subscribed`. No row means never asked, which is not a yes. `service` email, a broadcast to all members included, goes to every active member with a confirmed address. See "Who gets it".
- **One planner.** Every email to a member is a `mail_deliveries` row first. A unique index per broadcast and member, and per automation step and member, is what makes sending safe to repeat.
- **Rendered when it leaves.** Consent, suppression, tags and the campaign's state are checked again at that moment.
- **Capability:** `mail.manage`. Scheduling, resuming and switching on also need step-up. An automation that gives or takes away member tags also needs `members.manage` to save, copy or switch on, because a tag can open restricted pages; pausing it does not. So does subscribing members. The connector and the site's own sender are the owner's alone ([email.md](email.md)); the sender of broadcasts and automations is not, because no sign-in or reset link goes out with it.

---

## Where the code lives

```text
src/core/mail/
├── content.ts                 — MailContent, renderMailContent, the small print a broadcast must carry
├── campaigns.ts               — wire shapes of broadcasts, automations, audiences; audienceProblem
├── filling.ts                 — where a variable's value may go in a text, an address or an attribute
└── design/                    — schema, styles (what an email can show), layout (where flex and grid put things),
                                 compile (tree → table HTML and text), on writer (values, phone styles), rows (columns as
                                 tables) and box (shared shapes); build (starters, blocks),
                                 siteClasses (the site's classes in an email)
server/mail/pictures.ts        — size and description of a design's pictures, from the media library
server/mail/designs.ts         — designs saved to start other emails from
server/mail/siteStyles.ts      — the site's classes for the builder, with the CSS they depend on
server/mail/campaigns/
├── scheduler.ts               — the campaign clock
├── broadcasts.ts              — mail_broadcasts and its states
├── automations.ts             — mail_automations, mail_automation_runs
├── deliveries.ts              — mail_deliveries, reports
├── planner.ts, smartTiming.ts — when each email leaves
├── compose.ts                 — one delivery → one finished email
├── history.ts                 — the last thirty days, day by day, for the charts above the lists
├── tokens.ts, publicHandler.ts — signed links, /_instatic/email/*
├── providerEvents.ts          — what each provider's bounce and complaint webhook says
└── reports.ts                 — acting on it, or holding it until its email is on record
server/members/
├── audience.ts                — the only place an audience becomes SQL
├── mailPreferences.ts         — consent and suppressed addresses
├── emailConsent.ts            — a member's own yes or no, on a form or through an email's link
└── activityHours.ts           — what smart timing learns from
server/handlers/cms/mailCampaigns.ts — the admin API (its header lists the routes); mailBroadcasts.ts and mailAutomations.ts hold those two
src/admin/pages/email/
├── DetailHeader.tsx, marks.ts — the header, icon and colour of an open template, broadcast or automation
├── editor/                    — writing an email as text or design, preview, test
├── builder/                   — the full-screen canvas
└── campaigns/                 — broadcasts, automations, audience, timing, report
```

Tables (migration `054_email_broadcasts`): `mail_broadcasts`, `mail_automations`, `mail_automation_runs`, `mail_deliveries`, `mail_links`, `mail_link_clicks`, `mail_preferences`, `mail_suppressions`, `mail_designs`, `member_activity_hours`. Migration `055_email_sending_scale` adds `mail_provider_reports` and the two tables below. Migration `056_broadcast_purpose` adds `mail_broadcasts.purpose`, and `057_template_sender` a template's own sender.

**Totals are kept, not counted.** Triggers on `mail_deliveries` keep `mail_delivery_totals` (per campaign and step) and `mail_delivery_hours` (per hour sent and clicked), so lists, reports and charts cost the same however much was ever sent. A transaction that settles several deliveries takes them in `inTotalsOrder`, or two of them can block each other on Postgres. Never write to these two tables; only deleting a campaign removes its row (`forgetCampaignStats`). A new number in `CampaignStats` needs a column, a change to all three triggers and a backfill in a new migration.

The lists of broadcasts and automations open with four numbers (`campaigns/campaignStats.tsx`). `GET mail/campaigns/history` feeds their charts: thirty days in the site's time zone (`CAMPAIGN_HISTORY_DAYS`). Clicks are those on emails sent in the same days, so the click rate is a true share. "New" counts members who said yes in that time and still receive email.

---

## Who gets it

Every broadcast and automation has a `purpose` (`CampaignPurposeSchema`), and `exclusionSql` in `audience.ts` is the one place that turns it into who is left out.

| | `marketing` (Subscribers) | `service` (All members) |
|---|---|---|
| For | news and offers | the site or service itself, or the member's own account |
| Never asked | left out | included |
| Unsubscribed | left out | included |
| Suppressed, unconfirmed or suspended | left out | left out |
| Postal address, unsubscribe link and page, `List-Unsubscribe` | required | not needed (`blockersFor`); an email that has the link anyway needs the page |

A broadcast of either purpose goes to the provider's `broadcast` stream: Postmark asks for that for anything sent to a list.

**An administrator can put members on the list.** Two routes behind `members.manage` (the bulk one also needs step-up), recorded with source `admin` and audited:

- `POST mail/campaigns/subscribe` takes an audience and subscribes those in it who were never asked (`subscribeUnasked`), exactly the ones the count calls `not_asked`. It is offered beside that count in the composer (`SubscribeMembersButton`).
- `POST members/:id/start-emails` subscribes one member, on their panel under Users, also one who unsubscribed before.

Neither sends a confirmation email. Subscribed is subscribed, whoever did it: running automations treat these members like anyone who signed up, also those with the trigger "agrees to receive email".

---

## Who it is from

Three senders, each filling in what the next one leaves empty (`resolveMailSender`): the site's own (`mail_settings`), the one for broadcasts and automations (`CampaignSettings.sender`), and the email's own (`fromAddress`, `fromName`, `replyTo` in `MailContent`). A template has only the first and the last. The editor shows the result under "From" (`SenderEditor.tsx`).

An unfinished address can be kept in a draft; `renderMailContent` reports it as an error, so it is never sent with. When a provider refuses an address that is not the site's own, only that broadcast or automation is paused, with the reason (`pauseForRefusedSender`); a template's email is tried again later. The connector is not paused, so the site's other email goes on.

---

## How a long list leaves

1. `prepareBroadcast` writes a `mail_deliveries` row for everyone, a page of the audience at a time.
2. `feedQueue` puts up to 300 of them in the mail queue (`QUEUE_AHEAD`). It runs on the clock, and whenever the worker says there is room (`setCampaignRefill`). A short queue is one that can be paused.
3. The worker sends them at the connector's speed, after the site's own email and plugins' ([email.md](email.md), "The queue").

What the emails of a run share (settings, wording, site name) is read once for two seconds (`campaignContext`), and each wording is parsed once (`parseMailBody`). Whether the campaign is still running and whether a member may be written to are never kept: both are read for each email as it leaves.

---

## Broadcasts

```text
draft → scheduled → sending → sent
      ← back to draft   ↕ paused → cancelled (shown as Stopped)
```

- Only a draft can be edited. Saves carry a `revision`; a stale one is answered 409. The composer saves by itself (`useBroadcastDraft.ts`) and stops saving after a 409.
- "Send now" is scheduled ten seconds ahead (`SEND_NOW_DELAY_MS`), which is the undo.
- The audience is worked out when it starts, not when it is scheduled.
- It pauses by itself, with the reason in `last_error`, when its content no longer renders or when too many addresses bounce or complain. Bounces are counted from the last resume.
- An email whose day (`MAIL_DELIVERY_WINDOW_MS`) runs out keeps its place when the connection was at fault: the connector is paused or not set, the email was never tried, or the site sent nothing at all in that time (this guess is made once per email, `returned_at`). While nothing can be sent the campaign is paused with the last error (`returnUndeliverable`). Otherwise it is that member's failure.
- "Duplicate" makes a draft of any broadcast, for the same purpose. "Write to those who did not click" on a report makes one whose audience is those members.
- A broadcast that another audience refers to cannot be deleted (`broadcastUsedBy`).

## A copy of a site

A copy has the same members, connector and campaigns as its original, so both would write to everyone. `holdCampaigns` (`server/mail/campaigns/copies.ts`) keeps the copy quiet: automations and unfinished broadcasts are paused, a scheduled broadcast is a draft again, and `last_error` says why. The owner switches on there what the original no longer sends. It runs in every snapshot the Manager API takes, in every database pushed to it, and in the offline copies Instatic Server prepares. The original is not touched. A database file copied by hand is not held.

---

## Automations

A trigger, an optional audience, and a straight list of steps: email, wait, tag, check. A member goes through once (unique run per automation and member). An exit tag takes them out, also from an email that has not left yet.

- A member stays at an email step until that email is settled (`settleDelivery` moves them on), so waits count from when it went out and a check that lets them out cannot take it back. A pause or an outage therefore moves the whole series, and never sends two emails at once.
- Steps, trigger or members this version cannot read pause the automation (`unreadable`), and it can be neither saved nor switched on; the same goes for a broadcast. Nothing falls back to "everyone".
- `mail.manage` without `members.read` can still learn things about members: a report lists addresses, and an audience condition on a profile field answers with a count. Give it to people who may know your members.
- An edit affects steps not yet reached. Removing the step a member stands at moves them to the next one, with its wait in full.
- `includeExisting: false` counts from `activated_at`, which starts again when the trigger changes.

## Timing

| Mode | Leaves |
|---|---|
| `now`, `at` | everyone at once |
| `smart` | each member at the hour of the day they are usually on the site, inside the chosen window |

Smart timing is a histogram of `member_activity_hours`, not a prediction. A member with too little history gets the site's busiest hour; a site with too little gets the start of the window. The report says which one was used (`tier`). The preview on the Timing step is worked out from a sample of 1,000 members. Automation emails also wait out the quiet hours in the campaign settings, and so does an email that is tried again or was held by a paused connector (`campaignRetryAt`), unless its owner chose the time.

---

## Consent, unsubscribing and suppression

- A sign-up form can ask with a field named `email_updates`; its value is stored as the wording agreed to. The answer travels in the verification token and counts only once the address is proven in the same browser. A signed-in member changes it with the `email/subscribe` and `email/unsubscribe` forms; the profile form ignores the field.
- Every marketing email carries `List-Unsubscribe` and `List-Unsubscribe-Post` (RFC 8058) and a visible link. `POST /_instatic/email/unsubscribe/<token>` unsubscribes. `GET` never does, because mail scanners follow links; it leads to the owner's page.
- A member can subscribe again at any time: signed in, or on the page an email's link opens.
- **No built-in page.** That page is the `emailPreferences` slot in the member settings, built by the owner with the matching member form. With none chosen, or the page unpublished, the visible link has nowhere to go, so scheduling is blocked until there is one.
- Marketing email without a postal address (campaign settings), an unsubscribe link or a preferences page is not sent. A text email gets the missing small print by itself; a design must have it visible on every screen.
- A permanent bounce or a complaint suppresses the **address** (stored as a hash), so it survives a change of address, a deleted account and a new sign-up.

## Links and provider reports

- `/_instatic/email/click/<token>` counts a click and redirects. Links are signed: an address that is not in the email is refused. Personal links are never counted, and opens are not measured.
- Resend, Postmark, Mailgun, Brevo and Amazon SES can report bounces and complaints to a webhook address holding a secret (`providerEvents.ts`). The secret in the address is what is checked; provider signatures are not. A report can come before its email is on record as sent, so one that fits no email is held in `mail_provider_reports` for a day and looked at again on every turn of the campaign clock (`reports.ts`). Reports about the site's other email never fit and are dropped after the day. SMTP reports nothing back, and the report says so instead of showing zero.

---

## The builder

`EmailBuilder` puts the design into the site editor's own store with `loadSite(site, 'email')` (`mailSite.ts`) and mounts the same canvas, layers, selectors and properties panel. `editorSurface === 'email'` is what the shared parts look at.

- No collaboration socket and no page saving: `onChange` hands the design back to the form that opened it.
- `editorWorkspace.ts` lends the store: the email starts on the desktop width with nothing picked, and closing gives the site editor back its panels, zoom, width and condition. The selection is cleared both ways.
- **The modules are the site's own:** Container, Text, Link, Button, Image and List (`MAIL_MODULE_IDS`), with the same settings and classes. There are no email modules. A heading is a Text with a heading tag, a divider is a border, columns are a flex or grid container. The rest of the site's modules (forms, video, loops, components) are hidden, and the store refuses them: no inbox runs them.
- Elements can be copied between pages and emails. An email takes what holds only modules it can show (`selectCanPaste`), and a class of the site becomes its counterpart in the email (`siteClassCounterpart`).
- An element without styles looks as it does on a page. The look of a new email is its classes, `email-body`, `email-section` and so on (`MAIL_CLASSES` in `build.ts`), which the author can change like any other.
- `mailTakesStyle` says which properties have an email form; the properties panel offers only those. Any other that comes with a class is left out, and the hints say so. The hints also name an element with a visibility rule: an email shows it to everyone.
- Variables show their sample or real value on the canvas (`CanvasMailValuesContext`), and as written while the text is edited.
- A picture is described by its alt text in the media library. The Attributes tab of a picture can give it other words for this email, or an empty `alt` for decoration.
- "Preview and test" shows the compiled email with its sender, subject and preview text, and sends a test. For a broadcast or automation that is what is on the canvas; for a template it is the saved version. The HTML of every preview leaves out the subject and the preview text (`editor/previewRender.ts`), so writing those does not load the frame again.
- "Save as starting point" keeps a copy of a design in `mail_designs` (at most `MAX_SAVED_DESIGNS`), offered under "Your designs" when an email of the same purpose is started.
- **The site's classes** are in the class picker beside the email's own. `GET mail/site-styles` sends every class that stands on its own (`.card`, not `.card:hover` or `.card .title`), framework utilities included, from the draft on the main branch. `builder/siteClasses.ts` has the browser work out what each comes to at 680 and 375 pixels, in a hidden frame, so `var()`, `clamp()`, `rem`, `color-mix()` and breakpoints become plain values. Properties with no email form are left out, and a class with none left is not offered.
- An email keeps only the site classes it uses, as they were when it was designed (ids `site:<id>`). A later change to the site does not reach into it, and editing such a class in the builder changes that email alone. A class of the email's own wins over a site class with the same name; the ready-made ones start with `email-` to stay out of the way.
- `compile.ts` works out each element's styles at both widths (`computeMailStyles`), lays flex and grid out as rows of cells (`layout.ts`), and writes nested tables with inline styles, Outlook conditionals, and a media query only for what differs on a phone. Margins collapse as they do in a browser.

**Letting an email have another module of the site:** its id in `MAIL_MODULE_IDS`, its output in `compile.ts`, and a case in `src/__tests__/mail/mailDesign.test.ts`.

---

## Forbidden patterns

| Pattern | Use instead |
|---|---|
| SQL on `members` or `mail_preferences` outside `server/members/` | `audience.ts`, `mailPreferences.ts` |
| Sending to a member without a `mail_deliveries` row | plan a delivery |
| Unsubscribing, or anything else, on `GET` | the one-click `POST` or the owner's form |
| A second renderer for a preview | `renderMailContent` |
| `var()`, `rem`, flex or grid in compiled email | what `styles.ts` allows |

---

## Related

- [email.md](email.md) — connectors, queue, activity, templates
- [members.md](members.md) — members, tags, member forms and pages
- [../reference/page-tree.md](../reference/page-tree.md) — the tree a design is
- Source: `src/core/mail/campaigns.ts`, `server/mail/campaigns/scheduler.ts`, `src/admin/pages/email/builder/EmailBuilder.tsx`
- Tests: `src/__tests__/server/mailCampaigns.test.ts`, `src/__tests__/mail/`
