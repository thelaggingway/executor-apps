# Executor Community Apps Directory

> Auto-curated index of the live [Executor Community Registry](https://executor.sh/apps) (`executor apps catalog`), filtering out unnamed/default-scaffold test publishes and grouping real apps by category.
>
> **Last synced:** 2026-12-06 · **Curated listings:** 68 *(filtered from 165 raw registry entries)*

Refresh this directory anytime with:
```bash
node scripts/sync-directory.mjs
```

Install any community listing pinned to its commit:
```bash
executor apps install --package "<package-name>" --commit "<commit-sha>" --name "<Display Name>"
```

---

## Maintained in This Repo (`apps/`)

| App | Path | Category | Summary |
| :--- | :--- | :--- | :--- |
| **Beam Cloud** | [`apps/beam-cloud`](./apps/beam-cloud) | Cloud & Compute | Persistent VMs, Desktop GUI automation, Snapshots/Fork, Workspace MCP & REST, Gateway/Pods, Tasks v2, Hosted Inference |
| **Gemini Notebook** | [`apps/gemini-notebook`](./apps/gemini-notebook) | AI & Knowledge | Google NotebookLM v1 REST client (`notebook.googleapis.com/v1`) |
| **Hugging Face** | [`apps/huggingface`](./apps/huggingface) | AI & ML | Official HF remote MCP + Hub REST tools |
| **InstaBox** | [`apps/instabox`](./apps/instabox) | Cloud & Compute | Hybrid MCP + 43 extended REST v1 tools + React dashboard |
| **Orble API** | [`apps/orble-api`](./apps/orble-api) | Cloud & Compute | Project-scoped Orble `/v1` + Daytona + E2B REST routers |
| **Tinker** | [`apps/tinker`](./apps/tinker) | AI & ML | Thinking Machines Tinker REST + OpenAI-compatible endpoints |

---

## Live Community Registry (`executor.sh/apps`)

### Cloud, DevOps & Infrastructure (17)

| App | Package | Updated | Description |
| :--- | :--- | :--- | :--- |
| **Grafana** | [`@ajhillman.executor.community/grafana`](https://executor.sh/apps/@ajhillman.executor.community/grafana) | 2026-12-04 | Grafana dashboards, folders, data sources, alerting, annotations, teams, users and service accounts on Grafana Cloud. |
| **Firebase** | [`@ewzxyh.executor.community/firebase`](https://executor.sh/apps/@ewzxyh.executor.community/firebase) | 2026-12-04 | Firebase: projects and apps, Hosting, Authentication users and config, Cloud Messaging, App Distribution, App Check, Realtime Database instances and Security Rules. |
| **Clerk** | [`@peakviber.executor.community/clerk`](https://executor.sh/apps/@peakviber.executor.community/clerk) | 2026-12-04 | Clerk's official MCP server tools — manage users, organizations, domains, instance config and more — with each person linking their own Clerk account under Your accounts. |
| **Fallow Cloud** | [`@fallow.executor.community/fallow-cloud`](https://executor.sh/apps/@fallow.executor.community/fallow-cloud) | 2026-12-03 | Production runtime coverage, error groups, CPU profiles, branch usage, and deployment verification through the hosted Fallow Cloud MCP server. Requires a Fallow Cloud API key. |
| **Instabox** | [`@masalageek.executor.community/instabox`](https://executor.sh/apps/@masalageek.executor.community/instabox) | 2026-12-03 | Manage InstaBox (instabox.sh) Firecracker cloud sandboxes from Executor: curated lifecycle tools, full OpenAPI v1 router with approval gates, and a live React dashboard. |
| **Boat** | [`@masalageek.executor.community/boat`](https://executor.sh/apps/@masalageek.executor.community/boat) | 2026-12-03 | Manage Boat (boat.dev) cloud sandboxes from Executor: curated lifecycle tools, full OpenAPI v1 router with approval gates, and a live React dashboard. |
| **Koidog** | [`@preetham.executor.community/koidog`](https://executor.sh/apps/@preetham.executor.community/koidog) | 2026-11-29 | Koidog in Executor: every route of the Koidog API v1 as tools (crews, agents, runs, PRs, approvals, nodes, cloud, webhooks, automations), a live timeline follower, a signed webhook inbox and a simple page. Writes ask for approval. |
| **Github** | [`@group-ml.executor.community/github`](https://executor.sh/apps/@group-ml.executor.community/github) | 2026-11-24 | Repositories, code search, issues and pull requests through GitHub's MCP server, plus the rest of the GitHub REST API. |
| **Jira** | [`@palmcode-solutions.executor.community/jira`](https://executor.sh/apps/@palmcode-solutions.executor.community/jira) | 2026-11-23 | Jira Cloud issues, projects, search with JQL, users, workflows, fields, filters, dashboards and the rest of the Jira Cloud platform REST API. |
| **Cloudflare** | [`@palmcode-solutions.executor.community/cloudflare`](https://executor.sh/apps/@palmcode-solutions.executor.community/cloudflare) | 2026-11-23 | Zones, DNS, Workers, R2, Zero Trust and the rest of Cloudflare, through Cloudflare's MCP server and REST API. |
| **Github** | [`@jojuliato.executor.community/github`](https://executor.sh/apps/@jojuliato.executor.community/github) | 2026-11-23 | Repositories, code search, issues and pull requests through GitHub's MCP server, plus the rest of the GitHub REST API. |
| **Hyperbrowser** | [`@kajcelis14.executor.community/hyperbrowser`](https://executor.sh/apps/@kajcelis14.executor.community/hyperbrowser) | 2026-11-20 | Cloud browsers for AI agents: sessions, scrape, crawl, extract, browser agents, web search, sandboxes and profiles on Hyperbrowser. |
| **Authorize Net Mcp** | [`@basicbit.executor.community/authorize-net-mcp`](https://executor.sh/apps/@basicbit.executor.community/authorize-net-mcp) | 2026-11-20 | Authorize.net MCP for transaction reporting, recurring billing, customer profiles, and webhooks. Bring your own merchant keys. In Executor, production writes require human approval and sandbox writes use harness permissions. |
| **Boat** | [`@preetham.executor.community/boat`](https://executor.sh/apps/@preetham.executor.community/boat) | 2026-11-17 | Boat.dev in Executor: cloud VMs for agents. Start, stop, resume, fork and delete sandboxes, run and stream commands, a live terminal, files, desktop streaming, public URLs, integrated agents, snapshots, environments and keys, plus every Boat API endpoint as agent tools. A touch-first page in Boat's own look. |
| **Rainbrand** | [`@rainbrandai.executor.community/rainbrand`](https://executor.sh/apps/@rainbrandai.executor.community/rainbrand) | 2026-11-04 | Rainbrand is the brand layer for agents. It turns a brand’s identity, guidance, and assets into shared context that agents and products can use. That context evolves with the brand, alongside the tools where it is created and managed.  Starting with websites, social media, and files, Rainbrand develops and maintains versioned brand context. Through MCP or the API, connected agents and products can retrieve and update that context, then apply it to images, websites, slides, video, copy, and other brand work.  We’re an ai infra company making brand as operable as software. |
| **Linode** | [`@anferomol.executor.community/linode`](https://executor.sh/apps/@anferomol.executor.community/linode) | 2026-10-20 | Linode (Akamai Cloud) API v4 with OAuth sign-in: Linodes, LKE, volumes, firewalls, VPCs, domains, databases and more. Changes ask for approval first. |
| **Cloudflare Api** | [`@novmbrs.executor.community/cloudflare-api`](https://executor.sh/apps/@novmbrs.executor.community/cloudflare-api) | 2026-10-05 | Cloudflare REST API with scoped personal API tokens |

### AI, ML & Data (19)

| App | Package | Updated | Description |
| :--- | :--- | :--- | :--- |
| **Belaygate** | [`@juanbeniteza.executor.community/belaygate`](https://executor.sh/apps/@juanbeniteza.executor.community/belaygate) | 2026-12-05 | Connect belaygate gateways: AI agents operate Proxmox VE under a written policy, with human approval for risky calls. |
| **Kaggle** | [`@duanzhijian01.executor.community/kaggle`](https://executor.sh/apps/@duanzhijian01.executor.community/kaggle) | 2026-12-05 | Kaggle competitions, datasets, notebooks, models, benchmarks, hackathons and forums. |
| **Tinybrowser** | [`@erick.executor.community/tinybrowser`](https://executor.sh/apps/@erick.executor.community/tinybrowser) | 2026-12-05 | Headless browser for AI agents powered by tinybrowser WebAssembly |
| **Spotify** | [`@ajhillman.executor.community/spotify`](https://executor.sh/apps/@ajhillman.executor.community/spotify) | 2026-12-04 | Search the catalog, read and edit playlists and the saved library, and control playback through the Spotify Web API. |
| **Figma** | [`@ajhillman.executor.community/figma`](https://executor.sh/apps/@ajhillman.executor.community/figma) | 2026-12-04 | Files, nodes, images, comments, components, styles, projects, dev resources, webhooks and variables from the Figma REST API. |
| **Zoom** | [`@ajhillman.executor.community/zoom`](https://executor.sh/apps/@ajhillman.executor.community/zoom) | 2026-12-04 | Zoom Meetings, Users, Phone, Team Chat, Rooms, Events, Contact Center, Calendar, Mail and the rest of the Zoom REST API. |
| **YouTube** | [`@ajhillman.executor.community/youtube`](https://executor.sh/apps/@ajhillman.executor.community/youtube) | 2026-12-04 | Videos, channels, playlists, comments, captions, subscriptions and live broadcasts on YouTube. |
| **Fallow** | [`@fallow.executor.community/fallow`](https://executor.sh/apps/@fallow.executor.community/fallow) | 2026-12-03 | Fallow agent skills and public documentation MCP for TypeScript, JavaScript, and Rust codebases: dead code, complexity, duplication, health, code review, and mutation workflows. No account required. |
| **Dataforseo** | [`@boyolame.executor.community/dataforseo`](https://executor.sh/apps/@boyolame.executor.community/dataforseo) | 2026-11-25 | SEO data with DataForSEO: SERP, keywords, backlinks, on-page, domain analytics, labs, merchant, business data and AI optimization. |
| **Open Higgsfield Api** | [`@dominiquemaik3.executor.community/open-higgsfield-api`](https://executor.sh/apps/@dominiquemaik3.executor.community/open-higgsfield-api) | 2026-11-25 | Generate images, videos, characters and audio using the Higgsfield Generative Media REST API |
| **Nibomo** | [`@nibomo.executor.community/nibomo`](https://executor.sh/apps/@nibomo.executor.community/nibomo) | 2026-11-21 | Connect Nibomo flashcards through MCP at https://mcp.nibomo.com/mcp. Requires your own Nibomo account and OAuth authorization. Website: https://nibomo.com |
| **Exa** | [`@preetham.executor.community/exa`](https://executor.sh/apps/@preetham.executor.community/exa) | 2026-11-15 | Exa in Executor: web search, deep research with cited structured output, page reading, answers, the Exa Agent with Connect data, Search Monitors with an in-app inbox, Websets and batches, plus a phone-first page. Spending writes ask for approval. |
| **Capy** | [`@preetham.executor.community/capy`](https://executor.sh/apps/@preetham.executor.community/capy) | 2026-11-12 | Capy.ai in Executor: a phone-first page for your Capy threads, issues, automations, Captains and usage, plus every Capy API endpoint as agent tools. Agent changes ask for approval first. |
| **Akahu** | [`@wadexnz.executor.community/akahu`](https://executor.sh/apps/@wadexnz.executor.community/akahu) | 2026-11-12 | NZ bank accounts and transactions for agents through an Akahu Personal App. |
| **Ui Ux Pro Max** | [`@gizmo.executor.community/ui-ux-pro-max`](https://executor.sh/apps/@gizmo.executor.community/ui-ux-pro-max) | 2026-11-08 | Headless UI/UX Pro Max skill and agent tools hosted on Executor |
| **Plugin Stack** | [`@theopenapps.executor.community/plugin-stack`](https://executor.sh/apps/@theopenapps.executor.community/plugin-stack) | 2026-11-06 | Agent skills for AI plugin builders: find openings, submit to stores, track launches, optimize listings, audit discoverability, design widgets and watch competitors, on live data from OpenApps. https://theopenapps.com?ref=plugin-stack |
| **Plannotator Inbox Executor** | [`@omora.executor.community/plannotator-inbox-executor`](https://executor.sh/apps/@omora.executor.community/plannotator-inbox-executor) | 2026-10-12 | A shared Plannotator Inbox hosted in Executor for agents running on separate machines. |
| **P3 Stack** | [`@omora.executor.community/p3-stack`](https://executor.sh/apps/@omora.executor.community/p3-stack) | 2026-10-12 | p3-stack (pstack for T3 Code) packaged as an Executor app: skills, playbooks, principles, and per-role model configuration. |
| **X Dms** | [`@executor.executor.community/x-dms`](https://executor.sh/apps/@executor.executor.community/x-dms) | 2026-10-02 | Encrypted cache of your X DMs (XChat and legacy), exposed to agents as tools. |

### Developer Tools & Code (18)

| App | Package | Updated | Description |
| :--- | :--- | :--- | :--- |
| **Gmail** | [`@henry-collins-s-organization.executor.community/gmail`](https://executor.sh/apps/@henry-collins-s-organization.executor.community/gmail) | 2026-12-02 | Read, search, send and organize Gmail messages, threads, drafts, labels, filters and settings through the Gmail API. |
| **Google Calendar** | [`@ryanjhunter.executor.community/google-calendar`](https://executor.sh/apps/@ryanjhunter.executor.community/google-calendar) | 2026-12-02 | Calendars, events, attendees, free/busy availability, sharing and settings in Google Calendar through the Calendar API. |
| **Flighty** | [`@executor.executor.community/flighty`](https://executor.sh/apps/@executor.executor.community/flighty) | 2026-11-29 | Search flights and add them to your Flighty account, through the private API of Flighty's iPhone app (unofficial). |
| **Apple App Store** | [`@onetapcomputer.executor.community/apple-app-store`](https://executor.sh/apps/@onetapcomputer.executor.community/apple-app-store) | 2026-11-25 | Apple App Store Connect: apps, builds, TestFlight, versions, reviews, in-app purchases, subscriptions, users and analytics reports. |
| **Youtube** | [`@rodrigocamposdigital.executor.community/youtube`](https://executor.sh/apps/@rodrigocamposdigital.executor.community/youtube) | 2026-11-24 | Videos, channels, playlists, comments, captions, subscriptions and live broadcasts on YouTube. |
| **Google Calendar** | [`@eduardohormain.executor.community/google-calendar`](https://executor.sh/apps/@eduardohormain.executor.community/google-calendar) | 2026-11-24 | Calendars, events, attendees, free/busy availability, sharing and settings in Google Calendar through the Calendar API. |
| **Google Drive** | [`@palmcode-solutions.executor.community/google-drive`](https://executor.sh/apps/@palmcode-solutions.executor.community/google-drive) | 2026-11-23 | Files, folders, shared drives, permissions, comments, revisions and changes in Google Drive. |
| **Gmail** | [`@palmcode-solutions.executor.community/gmail`](https://executor.sh/apps/@palmcode-solutions.executor.community/gmail) | 2026-11-23 | Read, search, send and organize Gmail messages, threads, drafts, labels, filters and settings through the Gmail API. |
| **Highlevel** | [`@asafe-felix.executor.community/highlevel`](https://executor.sh/apps/@asafe-felix.executor.community/highlevel) | 2026-11-23 | HighLevel (GoHighLevel) CRM: contacts, conversations, calendars, opportunities, invoices, payments, workflows, social planner and the rest of the HighLevel API. |
| **Gmail** | [`@jojuliato.executor.community/gmail`](https://executor.sh/apps/@jojuliato.executor.community/gmail) | 2026-11-23 | Read, search, send and organize Gmail messages, threads, drafts, labels, filters and settings through the Gmail API. |
| **Twitter** | [`@traq.executor.community/twitter`](https://executor.sh/apps/@traq.executor.community/twitter) | 2026-11-18 | Posts, users, timelines, lists, bookmarks, direct messages, Spaces and the rest of the X (Twitter) API v2. |
| **Supabase** | [`@matheus-monteiro.executor.community/supabase`](https://executor.sh/apps/@matheus-monteiro.executor.community/supabase) | 2026-11-17 | Supabase Management API: projects, organizations, databases, branches, auth config, edge functions, secrets, storage and more. |
| **Trello** | [`@sage.executor.community/trello`](https://executor.sh/apps/@sage.executor.community/trello) | 2026-11-16 | Boards, lists, cards, checklists, labels, members, workspaces and webhooks from the Trello REST API. |
| **Twitter** | [`@matheus-monteiro.executor.community/twitter`](https://executor.sh/apps/@matheus-monteiro.executor.community/twitter) | 2026-11-11 | Posts, users, timelines, lists, bookmarks, direct messages, Spaces and the rest of the X (Twitter) API v2. |
| **Canva** | [`@kbromkidu27.executor.community/canva`](https://executor.sh/apps/@kbromkidu27.executor.community/canva) | 2026-11-11 | Designs, assets, folders, exports, comments, brand templates and autofill through the Canva Connect REST API. |
| **Github Full Access** | [`@automancer.executor.community/github-full-access`](https://executor.sh/apps/@automancer.executor.community/github-full-access) | 2026-10-27 | Full GitHub REST API (official OpenAPI description). Reads and ordinary deletes run; irrecoverable whole-container deletes and batch deletes ask; account/organisation wipes denied; delete loop guard (Waseem, 6 Oct 2026). |
| **Gitcafe Pulls** | [`@executor.executor.community/gitcafe-pulls`](https://executor.sh/apps/@executor.executor.community/gitcafe-pulls) | 2026-10-06 | GitHub-style pull request pages for git.cafe repositories. |
| **Trading 212** | [`@krantideep95.executor.community/trading-212`](https://executor.sh/apps/@krantideep95.executor.community/trading-212) | 2026-09-29 | Read-only Trading 212 (live Invest/ISA): balances, positions, pies, orders, dividends and history. Multiple accounts. Bring your own API key. |

### Design, Media & Audio (3)

| App | Package | Updated | Description |
| :--- | :--- | :--- | :--- |
| **Google Docs** | [`@sync-labs.executor.community/google-docs`](https://executor.sh/apps/@sync-labs.executor.community/google-docs) | 2026-12-05 | Read, create and edit Google Docs: document content, text, formatting, tables, images and batch updates. |
| **Youtube** | [`@kajcelis14.executor.community/youtube`](https://executor.sh/apps/@kajcelis14.executor.community/youtube) | 2026-11-20 | Videos, channels, playlists, comments, captions, subscriptions and live broadcasts on YouTube. |
| **Youtube** | [`@ambar-tecnologia.executor.community/youtube`](https://executor.sh/apps/@ambar-tecnologia.executor.community/youtube) | 2026-11-19 | Videos, channels, playlists, comments, captions, subscriptions and live broadcasts on YouTube. |

### Productivity, CRM & Communications (3)

| App | Package | Updated | Description |
| :--- | :--- | :--- | :--- |
| **Curation Space** | [`@curationspace.executor.community/curation-space`](https://executor.sh/apps/@curationspace.executor.community/curation-space) | 2026-11-27 | Curate lists of links and manage link deliveries on Curation Space. |
| **Hey** | [`@hatz.executor.community/hey`](https://executor.sh/apps/@hatz.executor.community/hey) | 2026-11-16 | Mail, contacts, calendars, todos, habits, time tracking and journal in HEY. |
| **Brevo** | [`@matheus-monteiro.executor.community/brevo`](https://executor.sh/apps/@matheus-monteiro.executor.community/brevo) | 2026-11-15 | Brevo email, SMS and WhatsApp marketing: contacts, lists, campaigns, transactional messaging, senders, webhooks, CRM and ecommerce. |

### Web, Browser & SEO (2)

| App | Package | Updated | Description |
| :--- | :--- | :--- | :--- |
| **Hardcover** | [`@juanbeniteza.executor.community/hardcover`](https://executor.sh/apps/@juanbeniteza.executor.community/hardcover) | 2026-12-04 | Hardcover.app reading tools (reads, catalog search and approval-gated writes) and a read-only dashboard |
| **Seats Aero** | [`@personal-bdb1d6.executor.community/seats-aero`](https://executor.sh/apps/@personal-bdb1d6.executor.community/seats-aero) | 2026-11-05 | Search award flights with Seats.aero. Connect your own Pro account with OAuth for full search access, live searches, and award alerts. Public searches work without an account. |

### Other & Community Projects (6)

| App | Package | Updated | Description |
| :--- | :--- | :--- | :--- |
| **Gta Vi Fan Hub** | [`@armaschristian726.executor.community/gta-vi-fan-hub`](https://executor.sh/apps/@armaschristian726.executor.community/gta-vi-fan-hub) | 2026-11-30 | An unofficial GTA VI fan hub with character profiles, an interactive Leonida schematic map, gameplay information, a physics and mechanics guide, and a playable original 3D city prototype. Not affiliated with Rockstar Games. |
| **N8n** | [`@pedrohenriferreira123.executor.community/n8n`](https://executor.sh/apps/@pedrohenriferreira123.executor.community/n8n) | 2026-11-20 | Manage an n8n instance: workflows, executions, credentials, tags, variables, users, projects and source control. |
| **Grok Bot Bridge** | [`@onyxio-universe.executor.community/grok-bot-bridge`](https://executor.sh/apps/@onyxio-universe.executor.community/grok-bot-bridge) | 2026-11-11 | Send prompts to Grok Bot teammates through one router bot and read their results. |
| **Gee** | [`@gizmo.executor.community/gee`](https://executor.sh/apps/@gizmo.executor.community/gee) | 2026-11-07 | Authenticated GEE tools, Sites continuity, compact live status and durable execution observation. |
| **Truelayer** | [`@krantideep95.executor.community/truelayer`](https://executor.sh/apps/@krantideep95.executor.community/truelayer) | 2026-09-29 | Read-only UK open banking via TrueLayer: bank accounts and credit cards (e.g. HSBC, Amex), balances and transactions. Bring your own TrueLayer app. |
| **Monzo** | [`@krantideep95.executor.community/monzo`](https://executor.sh/apps/@krantideep95.executor.community/monzo) | 2026-09-29 | Read-only Monzo: accounts, balances, pots and 90 days of transactions. Bring your own Monzo OAuth client; see README for setup. |

