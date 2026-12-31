<div align="center">

<h1 id="instatic">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/instatic-dark.png">
  <img src="docs/assets/readme/instatic-light.png" alt="Instatic 1.1" width="270">
</picture>
</h1>

**Build a site with an agent. Hand it to someone who’s never used one.**

Instatic is an [open-source](LICENSE) visual CMS you host yourself. [**Instatic 1.1 is stable and ready for production.**](https://github.com/CoreBunch/Instatic/releases/tag/v1.1.0)

[![Release](https://img.shields.io/github/v/release/corebunch/instatic?color=black&labelColor=black)](https://github.com/corebunch/instatic/releases)
[![GitHub stars](https://img.shields.io/github/stars/corebunch/instatic?style=flat&label=stars&labelColor=555&color=ffd43b)](https://github.com/corebunch/instatic/stargazers)
[![License: MIT](https://img.shields.io/badge/license-MIT-black?labelColor=black&color=blue)](LICENSE)
[![Runtime: Bun](https://img.shields.io/badge/runtime-Bun-black?labelColor=black&color=f9f1e1)](https://bun.sh)
[![TypeScript](https://img.shields.io/badge/TypeScript-everywhere-black?labelColor=black&color=3178c6)](https://www.typescriptlang.org/)

[Quick start](#quick-start) · [One-click deploy](#deploy-in-one-click) · [Features](#one-tool-the-whole-life-of-a-site) · [Agents](#working-with-agents) · [Plugin&nbsp;SDK](#plugin-sdk) · [Docs](docs/README.md) · [Roadmap](#roadmap)

[**♥ Sponsor our work**](https://github.com/sponsors/CoreBunch) · [**Instatic Pro**](https://instatic.com/pro) includes Desktop, templates, direct support and all future premium plugins.

[Website](https://instatic.com) &nbsp;·&nbsp; [YouTube](https://www.youtube.com/@instatic_cms) &nbsp;·&nbsp; [X](https://x.com/instatic_cms) &nbsp;·&nbsp; [Facebook](https://www.facebook.com/instaticcms)

<a href="https://youtu.be/puRfOjjHbOo">
  <img src="docs/assets/readme/zesty-flavors.webp" width="100%" alt="Watch the Instatic 1.0 launch film. Zesty’s Blood Orange and Key Lime sections on mobile and desktop, with the layer tree and style controls open.">
</a>

**[▶ Watch the launch film (4:31)](https://youtu.be/puRfOjjHbOo)** &nbsp; &nbsp; [#1&nbsp;Repo&nbsp;of&nbsp;the&nbsp;Day](https://trendshift.io/repositories/66792)&nbsp;·&nbsp;[★&nbsp;9,000+](https://github.com/CoreBunch/Instatic/stargazers)

</div>

## Why a CMS when an agent can build the whole site?

**The person who builds a website is rarely the last person to change it.**

We want to be able to say yes when a client asks, “Can I do this myself next time?” They shouldn’t need your development setup, your AI account or the chat where you built the site.

Your team and your agents work on the same pages, components and content in Instatic. Ask an agent to build a layout and you can pick up any part of it on the canvas. Turn it into a template and an editor can publish the next hundred stories without touching the design.

It works the other way around, too. Start by hand, get the details right and bring in an agent when there’s a job you’d like it to do. The whole CMS works without one.

One Bun server runs the editor, stores your content in SQLite or Postgres and serves the finished site. View the source of a published page and you’ll find plain HTML and CSS. You choose the host and keep the code, files and database.

## Quick start

For a local site, install [Bun](https://bun.sh) 1.4.1 or later in the 1.4 series. The development server needs that version to forward the editor’s WebSocket connection. SQLite is the default, so you can get started with just Bun and Git.

```sh
git clone https://github.com/CoreBunch/Instatic.git
cd Instatic
bun install
bun run dev
```

Open the address printed in the terminal, usually [localhost:5173](http://localhost:5173). The first visit walks you through creating your site and owner account. To try the production build locally, stop the dev server and run `bun run start`. Bun builds the admin and serves it at [localhost:3001/admin](http://localhost:3001/admin).

**Using Codex or Claude Code?** We recommend [connecting through the Instatic CLI](#working-with-agents). You can keep working in the session you already have.

**Already have a site?** [Bring in a static site](#imports-and-site-transfers), paste a section of HTML or move an existing Instatic project over in a single archive.

## Deploy in one click

Choose a Railway template below. It generates the secret keys, attaches persistent storage and sets up health checks. Once the service is live, open the admin and create your owner account.

| Provider | Database | Best for | Deploy |
|---|---|---|---|
| **Railway** | SQLite | A blog, portfolio or small business site | [Deploy →](https://railway.com/deploy/instatic-cms-sqlite?referralCode=Zm9bVJ&utm_medium=integration&utm_source=template&utm_campaign=generic) |
| **Railway** | Postgres | Multiple authors or managed database backups | [Deploy →](https://railway.com/deploy/instatic-cms-postgres?referralCode=Zm9bVJ&utm_medium=integration&utm_source=template&utm_campaign=generic) |
| **Render** | SQLite or Postgres | Teams already using Render | [Guide →](docs/deployment/render.md) |
| **Docker / VPS** | SQLite or Postgres | Your own server, HTTPS with Caddy and custom backups | [Guide →](docs/deployment/vps.md) |

<details>
<summary>Watch a Railway deployment from start to finish</summary>

<p align="center">
  <img src="docs/assets/readme/railway-deploy.gif" width="80%" alt="Choosing the Instatic Railway template, deploying the service and opening the setup screen.">
</p>

</details>

We’d start with SQLite for most sites. Postgres is a good fit when several authors work at once or you want a managed database. See the [Railway guide](docs/deployment/railway.md) for what each template provisions.

### On your own server

The [Instatic Server CLI](tools/server-cli/README.md) manages sites directly on Ubuntu 24.04 LTS and Debian 13 without Docker. For a native install, choose a release that includes signed CLI and server downloads.

The [Docker image](docs/deployment/docker-image.md) runs on x86-64 and ARM64. Download and unpack the bundle from the [latest release](https://github.com/CoreBunch/Instatic/releases/latest) or use a checkout. For SQLite, run this from the directory with the Compose files.

```sh
INSTATIC_IMAGE=ghcr.io/corebunch/instatic:latest \
  docker compose -f compose.prod.yml -f compose.sqlite.yml up -d
```

Follow the [VPS setup](docs/deployment/vps.md) to set `INSTATIC_SECRET_KEY` before storing credentials or enabling two-factor authentication. The [Caddy guide](docs/deployment/tls-caddy.md) covers HTTPS and custom domains.

### Updating is just a redeploy

First, [back up the database and uploads](docs/deployment/backup-restore.md) and keep a safe copy of your configuration and secret key. Pull the new image and redeploy with the same volumes. For a source install, update the checkout, install the dependencies and restart. Instatic applies database migrations on startup.

[All deployment guides](docs/deployment/README.md) · [How to upgrade](docs/deployment/upgrading.md) · [What changed](CHANGELOG.md)

## One tool, the whole life of a site

We built a site for Zesty, a fictional soda company, in Instatic 1.0. You’ll see it throughout this tour, from choosing a shade of green for a recipe to announcing the flavor the club voted for.

| What you’re doing | Where to start |
| --- | --- |
| Building a site | [Design](#design) · [Build](#build) · [Imports and site transfers](#imports-and-site-transfers) |
| Working together | [Working with agents via CLI](#working-with-agents) · [API connectors and MCP](#api-connectors-and-mcp) · [Collaboration and branches](#collaboration-and-branches) |
| Running the site | [Manage](#manage) · [Forms](#forms-and-submissions) · [Publishing and history](#publishing-and-version-history) · [Analyze](#analyze) |
| Serving your audience | [Members](#members) · [Email](#email) · [OAuth for apps](#oauth-for-apps) |
| Developing for Instatic | [Extend](#extend) · [Plugin SDK](#plugin-sdk) · [How publishing works](#fast-because-theres-almost-nothing-to-load) · [For developers](#for-developers) |

### Design

<img src="docs/assets/readme/zesty-recipe.webp" width="100%" alt="Zesty’s spritz recipe in the visual editor, with the Key Lime palette open in Core Framework and the header settings on the right.">

Put desktop, tablet and phone frames next to each other on the canvas. Drag a heading into place, watch it wrap on the phone and adjust the type at that breakpoint. Switch to live mode when you want to edit a single page at full size.

We built [Core Framework](https://coreframework.com) into Instatic. Open the panel on the left and you can work on a palette like Zesty’s while the page is in front of you.

- **Colors.** Pick a brand color and generate a scale of tints and shades. Change the base color later and every page using those tokens follows.
- **Typography.** Choose the steps and ratios of a fluid type scale. A heading can grow with the viewport between the sizes you set.
- **Spacing.** Use one scale for gaps, padding and margins across your components and pages.
- **Utility classes.** Generate the classes you use from those settings. Instatic keeps the generated rules locked and writes them to `framework.css`.

### Build

<img src="docs/assets/readme/zesty-club-goods.webp" width="100%" alt="A Club reward component selected on Zesty’s merchandise page, with editable headline, description and button label.">

Start with [modules](docs/features/modules.md). Nest containers, add text, images, links, lists, SVGs, video, buttons and forms. Once you have a section you like, you can reuse it across the site.

**[Visual Components](docs/features/visual-components.md)** let you design a piece once and decide what varies. On the right, the Zesty team can change the headline, description and button label for each club reward.

For a conference site, a speaker card might take a name, photo, bio, website and a flag for keynote speakers. Parameters support text, numbers, booleans, colors, images, URLs, rich text and lists of choices. Named slots leave room for whole blocks of content. Edit the card once to update every instance. Instatic checks for circular references as you nest components.

**[Templates](docs/features/templates.md)** give your pages a shared layout. Put a header and footer around a content outlet, choose a different layout for a particular post type and design your own 404 page.

**[Loops](docs/features/loops.md)** turn the speaker card into a directory. Point a loop at a table, pages, media or a source provided by a plugin. Filter and order the results, or alternate between several layouts. You can also loop through a repeater field and nest another loop inside it, so each speaker has their own list of sessions.

### Imports and site transfers

- **One section.** [Paste HTML](docs/features/html-import.md) to get editable layers. You can select a heading, change its styles and move it on the canvas.
- **A static site.** Drop a folder or ZIP into [Super Import](docs/features/site-import.md). Preview the pages, CSS rules, design tokens, fonts and media. Decide how to handle conflicting names before importing. You can undo the page and style changes together.
- **Pieces worth reusing.** Save a section, component or page as a [fragment](docs/features/fragments.md) with its styles and dependencies. Carry a design system between projects as a theme.
- **An entire Instatic site.** [Export a site bundle](docs/features/site-transfer.md) to move content, publication history, media and redirects to another installation. Accounts, plugins, credentials and server settings stay behind. Keep a full backup for disaster recovery.

We saved Zesty’s orchard page as a fragment. Drop it into a new project and the photo, fonts and editable layers come along with it.

<img src="docs/assets/readme/zesty-orchard.webp" width="100%" alt="The Our roots page in the editor, with Zesty’s other pages and shared Club reward component in the site explorer.">

### Working with agents

**We recommend the [Instatic CLI](docs/features/service-accounts.md).** It uses the same API as the admin, so an agent can do almost anything a teammate with the same permissions can do. It can build pages, set up member access, write confirmation emails, install plugins and schedule a launch. Once you pair it, you can close the browser.

1. Open **AI → CLI → Create CLI connection**. Choose what the agent can do and when its access expires. You can give it permission to build and leave publishing to your team.
2. Choose **Copy agent prompt** and paste it into your Codex or Claude Code session.
3. Match the code in your terminal with the one in your browser and choose **Authorize CLI**.

For the conference site above, we’d give the agent the [speaker directory](docs/features/service-accounts.md#discover-canvas-modules-and-build-a-collection-listing) to finish.

> Create a branch called speakers. Use the card I designed to list everyone in the Speakers table, sorted by last name. Make it one column on phones. Show me screenshots at desktop and mobile widths and leave it in draft.

Open the branch and move a photo or adjust the mobile layout yourself. When you ask the agent to add a search field tomorrow, it picks up where you left off.

The CLI can also [check a branch as a visitor](docs/features/service-accounts.md#check-a-branch-as-a-visitor). Ask it to search for a speaker, follow the link to their profile and check that the right sessions appear. Run `instatic api lookup` to see the CMS and plugin operations available to your connection.

### API connectors and MCP

**[API connectors](docs/features/agent.md#providers)** let you choose the models behind Instatic’s [built-in agent](docs/features/agent.md). Open **AI → API** to connect Anthropic (Claude), OpenAI, OpenRouter, a local Ollama server or an OpenAI-compatible endpoint. Under **AI → Defaults** you can pick different models for the Site editor and Content.

The Site agent turns HTML into native layers you can edit on the canvas. The Content agent reads your collection fields and edits entries alongside you. In 1.1 you have up to 36 Site tools and 15 Content tools, depending on your permissions.

**[MCP](docs/features/mcp-connectors.md)** lets an external client work alongside you in the editor. Open **AI → MCP** and connect the client to `/_instatic/mcp`. Page and content edits run in your open Site or Content workspace, so you can watch them happen. If you want the agent to keep editing after you close the tab, use the [CLI](#working-with-agents).

### Collaboration and branches

<img src="docs/assets/readme/zesty-team.webp" width="100%" alt="Noa and Sam working together on the Tasting Club voting page, with their cursors on the canvas and the branch controls above.">

With [real-time editing](docs/features/site-shell.md#real-time-co-editing-crdt), two people can work on the same page. One can adjust the layout while the other rewrites the copy. Changes appear as you work, and undo reverses your own edits.

For bigger changes, [create a branch](docs/features/branches.md). A branch includes the pages, shared components, layouts, tables and entries, so you can redesign the site while the team keeps publishing on main.

1. **Share a preview.** Send a client a link to the draft site. They can look around without an admin account.
2. **Review the changes.** Compare pages side by side, inspect changed fields and leave a comment on the particular edit you’re discussing.
3. **Bring in updates from main.** If two people changed the same field on different branches, the reviewer can choose which version to keep.
4. **Merge into the main draft.** You can still check the result, schedule it or wait for approval before publishing.

<img src="docs/assets/readme/zesty-review.webp" width="100%" alt="Side-by-side merge review of the same Lisbon page. Main shows the orange save-the-date announcement. The branch shows the purple event page with a confirmed time, venue and booking link.">

### Manage

The person writing a story, the person organizing a catalog and the person designing a page all work with the same [content model](docs/features/content-storage.md). Underneath, pages, posts, components, layouts and your own collections live in `data_tables` and `data_rows`.

**[Content](docs/features/content-workspace.md)** gives writers a place to work on posts and custom collections. Write an article, set the author, choose the featured image and edit the SEO title and description. Switch to live mode to see how a headline fits in the actual design. Drafts stay private until you publish.

<img src="docs/assets/readme/zesty-post.webp" width="100%" alt="Writing the winning flavor announcement in Content with the posts list, SEO fields and featured image in view.">

**[Data](docs/features/data-workspace.md)** is where you decide what belongs in each collection. Create a post type with drafts, scheduling and published versions, or a plain table for something like leads or testimonials. Search, filter and sort the grid, import rows and publish or export a selection in bulk. Add a person to the Speakers table and the directory you built above has everything it needs to show them.

<img src="docs/assets/readme/zesty-data.webp" width="100%" alt="Eight Zesty flavors in the Data workspace, with their ranges, tasting notes, artwork and field definitions.">

**[Media](docs/features/media.md)** works like a file manager. Use folders, smart folders and bulk actions to organize files. Check where a photo appears, then replace it without changing its URL. Plug in another storage provider when you outgrow local disk.

<img src="docs/assets/readme/zesty-media.webp" width="100%" alt="The Press kit folder in Media, with Zesty’s photography, illustrated fruit and campaign artwork.">

**[Admin users and roles](docs/features/auth-and-access.md)** let you invite someone by email or link and choose what they can do. Instatic 1.1 has [43 capabilities](docs/reference/capabilities.md). The owner can assign 42 of them to custom roles. Only the owner can manage those roles. A client can edit the copy on a page while the designer looks after its structure and styles.

Admins can reset their passwords by email and manage their sessions. Instatic uses session tokens and supports two-factor authentication with encrypted TOTP secrets. Repeated failed sign-ins trigger temporary lockouts. Sensitive actions such as deleting a user prompt you to verify your identity.

**[Spotlight](docs/features/spotlight.md)** is our favorite shortcut. Press **⌘K** or **Ctrl+K** anywhere in the admin and start typing the name of a page or action.

### Forms and submissions

Build a [form](docs/features/cms-native-forms.md) on the canvas with the fields you need. Instatic can read those fields and make a matching table, or you can connect the form to a table you already have.

For a job application, the name, email and cover letter land in a row you can review in Data. The attached résumé stays private with the submission. You can download it there, and owners get a warning when upload storage is nearly full.

### Members

A [site member](docs/features/members.md) has an account on your public website, separate from the people who can sign in to the admin. You design the sign-up, confirmation, sign-in, password reset and account pages in the same editor as the rest of the site.

<img src="docs/assets/readme/zesty-signup.webp" width="100%" alt="The Tasting Club sign-up page open in the editor, with the sign-in and members-only pages in the site explorer.">

Registration starts closed. Invite people individually or open it to everyone. Members can verify their address and sign in with a password or an emailed link.

You can restrict a page or table to signed-in members or require a particular tag. A school could keep its course catalog public and give each class access to its own lessons until the end of term. Set an expiry on the tag and the access ends with it. You can filter the member directory by status or tag, send invitations and suspend an account.

### Email

Zesty’s club voted for a new flavor. The announcement can be designed on the same canvas as the site and sent from the same place, with no separate newsletter service.

Start from a ready-made layout, your own words or a design you saved. The [email builder](docs/features/email-campaigns.md#the-builder) shows desktop and phone side by side. It has the same modules and classes as your pages, so headings and buttons keep your brand. Instatic turns their variables and fluid sizes into plain values and writes the table-based HTML that mail apps understand.

Send a [broadcast](docs/features/email-campaigns.md#broadcasts) to everyone who subscribed, or narrow it down by tag, profile, activity or what people did with an earlier email. When something concerns everyone, like a change to your terms, send it to all members. It can leave now, at a set time, or when each member usually visits. The report shows who got it and which links they followed.

[Automations](docs/features/email-campaigns.md#automations) take care of the emails you would otherwise forget: a welcome series, a note when someone gets a tag, a nudge after a quiet month. Each is a list of emails, waits, checks and tags. Unsubscribe links, bounces and quiet hours are handled for you.

#### Account emails

Open **Email** and [connect a provider](docs/features/email.md#connectors). Choose from Amazon SES, Resend, Postmark, Mailgun, Brevo or SMTP. Set the default connector, sender name, address and reply-to for the site.

<img src="docs/assets/readme/zesty-email.webp" width="100%" alt="Editing the Tasting Club confirmation email in Instatic, with the other member and admin templates on the left.">

Open a [template](docs/features/email.md#templates) to write the subject and body of a confirmation, invitation or password reset. Insert variables for the details that change with each message. Preview it with sample values and send yourself a test before people start signing up.

When someone says their sign-in link never arrived, look up their address in [Email activity](docs/features/email.md#activity). You can see which connector handled the message, whether it’s still queued, whether the provider accepted it or why the attempt failed.

### OAuth for apps

Suppose you add a mobile app to that school website. Students can sign in with the account they already use for their lessons.

Register the app under **Users → Site members → Apps**, add its redirect addresses and choose the permissions it can request. You design the approval page. Students can see what the app wants to read, approve a sign-in from another device and disconnect the app later.

The app uses the [OAuth 2.1 authorization code flow with PKCE](docs/features/members.md#sign-in-for-apps). With the student’s permission, `profile` gives it their name and email and `access` gives it their tags and expiration dates. The app never needs the student’s password.

### Publishing and version history

To serve a public site on static hosting, open [Static Deploy](docs/features/static-deploy.md) after publishing. Preview the export locally and send changed files to an SFTP, explicit FTPS or FTP host. You can also automate exports after a publish.

Publish now or schedule a page or entry for later. Make another edit and the published version stays up while you work. Fixing a typo preserves the original publication date, so last year’s story stays where it belongs. You can also set that date yourself.

To bring something back, open [version history](docs/features/branches.md#version-history) and restore a published version into the draft. Check it on the canvas before putting it live again.

<img src="docs/assets/readme/zesty-schedule.webp" width="100%" alt="The Mango launch page with the Publish menu open to schedule publication, preview the page or inspect version history.">

### Analyze

Arrange your [dashboard](docs/features/dashboard.md) on a 12-column grid. Drag, resize and add widgets to suit your day. An editor might put the publishing queue front and center. An owner might want storage, plugin status and AI usage. Everyone keeps their own layout, and plugins can add widgets to the same grid.

<img src="docs/assets/readme/zesty-dashboard.webp" width="100%" alt="A personal dashboard with Zesty’s page and post counts, recent media, publishing queue, storage and active plugins.">

- **Who changed this?** The [audit log](docs/features/audit-log.md) keeps an append-only record of sign-ins, content changes, role edits and plugin activity.
- **What came in?** Open the form’s table to search, filter and export submissions on your own server.
- **How did visitors use the site?** The launch film gives you a first look at the traffic charts and conversion funnel in [Analytics](https://instatic.com/pro), one of the next plugins coming to Instatic Pro. The dashboard, audit log and submission data above ship with the CMS.

### Extend

An Instatic plugin is a ZIP with a `plugin.json` manifest. It can be small enough to add a command to the Site dock or big enough to give a team a whole new workspace.

| If you want to… | A plugin can… |
| --- | --- |
| Connect a catalog | Expose a loop data source so designers can build a listing on the canvas. |
| Add a custom block | Register a canvas module, its controls and the frontend assets it needs when published. |
| Build an internal tool | Add an admin page, a dashboard widget or a full-screen app with its own storage. |
| Keep two systems in sync | Handle HTTP requests, run scheduled jobs and respond to install, activation and other lifecycle events. |
| Store files elsewhere | Provide a media storage adapter that works with the existing library. |

Each plugin’s server code runs in a **QuickJS-WASM sandbox** in its own worker. It has no direct access to the filesystem or environment variables. Outbound requests need a permission grant and an approved host. Code that runs in the admin window has a different trust model and needs the owner’s explicit `editor.code` approval.

### Plugin SDK

The [TypeScript SDK](docs/features/plugin-system.md) ships with each release as `@instatic-cms/plugin-sdk`. From a checkout of this repository, try building a small canvas module.

```sh
bun run instatic-plugin init acme.hero
bun run instatic-plugin lint hero
bun run instatic-plugin build hero
```

Open `hero/instatic-plugin.config.ts` to see what the plugin declares. The build writes `hero/hero.plugin.zip`. Upload it under **Plugins → Upload Plugin** and review the requested permissions. For a shorter feedback loop, `bun run instatic-plugin dev hero` watches for changes and syncs them to a running development site.

Keeping your plugin in its own repository? [Install the SDK from the release that matches your CMS](docs/features/plugin-system.md#adding-a-new-plugin) and start with the [template plugin](examples/plugins/template/README.md). For [v1.1.0](https://github.com/CoreBunch/Instatic/releases/tag/v1.1.0), download [`instatic-cms-plugin-sdk-1.1.0.tgz`](https://github.com/CoreBunch/Instatic/releases/download/v1.1.0/instatic-cms-plugin-sdk-1.1.0.tgz).

- **Stable** APIs can grow throughout 1.x. You can rely on existing calls continuing to work.
- **Experimental** APIs may change in a minor release. The SDK marks them so you can make that choice deliberately.
- **`minHostVersion`** tells Instatic the oldest release your plugin supports. An older installation will explain which version it needs before installing.

## Fast because there's almost nothing to load

Try opening the source of a page you’ve just published. Even if you and an agent spent all day moving things around in a React editor, the visitor gets semantic HTML and compact CSS. The editor stays in the admin. Interactive modules and plugins can ship the scripts they need.

The [publisher](docs/features/publisher.md) handles three kinds of work.

1. **Static pages** are written to disk at publish time. Instatic swaps the finished set into place in one operation. A visitor’s request can go straight to the file.
2. **Dynamic routes** use an in-memory cache keyed by the address, query and publish version. Publishing changes the version so subsequent requests use the new content.
3. **Per-visitor content** can sit inside a shared page. Instatic detects parts that depend on the request, such as a member’s name, and a small browser script loads them as needed.

That last part is why a page can welcome a member by name and still serve everybody the same prebuilt article.

## Who's behind this

We’re the team behind [Motion.page](https://motion.page) and [Core Framework](https://coreframework.com). We’ve spent years building tools for designers and developers, mostly in the WordPress world.

When you build a tool that sits inside someone else’s CMS, there’s a limit to how much of the experience you can change. We wanted a say in everything from the way you set a type scale to the HTML that reaches a visitor’s browser. So we built Instatic and brought Core Framework along from the start.

**Own your site. Love building it.** That’s still what we want for everyone who uses Instatic.

### Sponsorship and Pro membership

**[Sponsor Instatic on GitHub](https://github.com/sponsors/CoreBunch)** if you’d like to help pay for the time we spend fixing bugs, maintaining the project and building what comes next.

**[Instatic Pro](https://instatic.com/pro) membership includes every premium plugin we release.** The **Analytics** and **Consent** plugins are coming soon. **Commerce** will follow, so you can sell digital and physical products on your own site.

Here’s what you get with Pro today.

- **Instatic Desktop** runs sites on macOS and Windows. Choose a CMS version per site, save a database snapshot before a big change and send selected pages, styles and records to your live installation.
- **The library** includes 1,500 sections, 357 pages and 38 templates. Drop a section on the canvas and edit it like one you made yourself.
- **Direct support** gets you help from the people building Instatic.

The CMS in this repository is free to use on as many sites as you like. That includes collaboration, branches, agents, members, transactional email and the plugin SDK. You choose and pay for any hosting, email or AI services you use.

## Stable, and still moving

[Instatic 1.0](https://github.com/CoreBunch/Instatic/releases/tag/v1.0.0) was our first stable release. The promises we made then hold for 1.1 and the rest of the 1.x series.

- **Your data.** Upgrades within 1.x preserve your content and settings. Database changes are additive and run automatically on startup.
- **Your plugins.** Stable SDK features stay compatible through the major version. We test that promise against a recorded copy of the public API.
- **Your installation.** We ship fixes, including security updates, in the [latest release](https://github.com/CoreBunch/Instatic/releases/latest). You can check the version you’re running in Settings. See our [security policy](SECURITY.md) for supported versions and private reporting.

### Roadmap

We’re working toward more first-party modules, more plugin examples you can start from and better tools for agents to understand what’s already on your site. We also want to shorten the everyday trips between editing, reviewing and publishing.

If there’s a part of your workflow you keep repeating by hand, [tell us about it](https://github.com/CoreBunch/Instatic/issues/new/choose). Seeing what you’re building helps us decide what to work on next.

## For developers

Start with the [architecture overview](docs/architecture.md). The [editor](docs/editor.md) and [server](docs/server.md) guides follow a change from the canvas to storage and out to a published page.

| Area | How it works |
| --- | --- |
| Runtime | [Bun](https://bun.sh) for the server, tools and tests |
| Language | [TypeScript](https://www.typescriptlang.org/) throughout |
| Admin | React 19 with React Compiler, Vite, Zustand + Mutative, CodeMirror and dnd-kit |
| Collaboration | Yjs documents for shared editing, with changes relayed over a WebSocket and undo per editor |
| Server | `Bun.serve` and a small hand-written router |
| Database | SQLite or Postgres through one `DbClient`, selected by `DATABASE_URL` |
| Validation | TypeBox schemas at untyped boundaries, with TypeScript types derived from the schemas |
| Plugins | TypeScript SDK, QuickJS-WASM sandbox for server code and owner-granted permissions |
| Agents | CLI access to the CMS API, including plugin routes, an MCP server and model API connectors over HTTP and SSE |
| Output | Semantic HTML, compact CSS, prebuilt files, a render cache and per-visitor fragments |

Run these from the repository root after the [local setup](#quick-start).

```sh
bun run build
bun test
bun run lint
```

The tests in `src/__tests__/architecture/` enforce rules such as which modules can depend on each other. If you’re making a change, the [documentation index](docs/README.md) points to the feature guides, and [Contributing](CONTRIBUTING.md) explains how to get your work reviewed.

[Code of conduct](CODE_OF_CONDUCT.md) · [Report a bug](https://github.com/CoreBunch/Instatic/issues/new/choose) · [Report a vulnerability privately](SECURITY.md) · [Changelog](CHANGELOG.md)

## Thanks

<p>
  <a href="https://trendshift.io/repositories/66792?utm_source=repository-badge&utm_medium=badge&utm_campaign=badge-repository-66792" target="_blank" rel="noopener noreferrer">
    <img src="https://trendshift.io/api/badge/repositories/66792" alt="Instatic reached number one on GitHub Trending" width="250" height="55">
  </a>
</p>

Less than a week after we released 0.0.1, [2,000 of you had starred Instatic](https://github.com/sponsors/CoreBunch). We also saw our name at [#1 on GitHub Trending](https://trendshift.io/repositories/66792). We’ve since passed [9,000 stars](https://github.com/CoreBunch/Instatic/stargazers).

With **1.1**, you can build your site, welcome your first members and send them a newsletter from the same place. Thank you for telling us what you needed, reporting bugs and contributing fixes. When your site goes live, [show us what you made](https://x.com/instatic_cms).

A special thank you to Gerrit Halfmann for [Pixelarticons](https://pixelarticons.com/) and for letting us use them throughout the Instatic interface.

## License

Instatic is released under the [MIT License](LICENSE).

[Back to top](#instatic) · [Get started](#quick-start) · [Explore the features](#one-tool-the-whole-life-of-a-site)
