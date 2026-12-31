<div align="center">

<img src="assets/readme/brand/logo.png" alt="GithubStarsManager Logo" width="72" />

# GithubStarsManager

**Turn thousands of GitHub stars into an AI-organized, searchable knowledge base.**

AI Summaries & Categories · Vector Semantic Search · Commit-Pinned Repo Q&A · Smart Release Tracking · MCP Agent Server · Desktop Plugins

<p>
  <b>English</b> &nbsp;|&nbsp; <a href="README_zh.md">简体中文</a>
</p>

<img src="assets/readme/hero.svg" alt="GithubStarsManager — Turn thousands of GitHub stars into an AI-organized, searchable knowledge base." width="100%" />

<p>
  <a href="https://github.com/AmintaCCCP/GithubStarsManager/releases"><b>⬇️ Download Desktop</b></a>
  &nbsp;·&nbsp;
  <a href="#docker-self-host"><b>🐳 Docker Self-Host</b></a>
  &nbsp;·&nbsp;
  <a href="#quick-start"><b>⚡ Quick Start</b></a>
  &nbsp;·&nbsp;
  <a href="#integrations"><b>🧠 Vector Search &amp; MCP</b></a>
  &nbsp;·&nbsp;
  <a href="https://github.com/AmintaCCCP/GithubStarsManager/wiki/Plugin-Usage-EN"><b>🔌 Plugin Docs</b></a>
</p>

<p>
  <img src="https://img.shields.io/badge/Data_Storage-100%25_Local-2ea44f?style=flat&logo=sqlite&logoColor=white" alt="100% Local Data" />
  <img src="https://img.shields.io/badge/AI-Multi--Model-0969da?style=flat&logo=openai&logoColor=white" alt="Multi-Model AI" />
  <img src="https://img.shields.io/badge/Platform-macOS_%7C_Windows_%7C_Linux_%7C_Docker-6e40c9?style=flat&logo=electron&logoColor=white" alt="All Platforms" />
  <img src="https://img.shields.io/badge/UI_Languages-11-1f883d?style=flat" alt="11 UI Languages" />
  <a href="https://zread.ai/AmintaCCCP/GithubStarsManager"><img src="https://img.shields.io/badge/Ask_Zread-_.svg?style=flat&color=00b0aa&labelColor=000000&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyB3aWR0aD0iMTYiIGhlaWdodD0iMTYiIHZpZXdCb3g9IjAgMCAxNiAxNiIgZmlsbD0ibm9uZSIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj4KPHBhdGggZD0iTTQuOTYxNTYgMS42MDAxSDIuMjQxNTZDMS44ODgxIDEuNjAwMSAxLjYwMTU2IDEuODg2NjQgMS42MDE1NiAyLjI0MDFWNC45NjAxQzEuNjAxNTYgNS4zMTM1NiAxLjg4ODEgNS42MDAxIDIuMjQxNTYgNS42MDAxSDQuOTYxNTZDNS4zMTUwMiA1LjYwMDEgNS42MDE1NiA1LjMxMzU2IDUuNjAxNTYgNC45NjAxVjIuMjQwMUM1LjYwMTU2IDEuODg2NjQgNS4zMTUwMiAxLjYwMDEgNC45NjE1NiAxLjYwMDFaIiBmaWxsPSIjZmZmIi8%2BCjxwYXRoIGQ9Ik00Ljk2MTU2IDEwLjM5OTlIMi4yNDE1NkMxLjg4ODEgMTAuMzk5OSAxLjYwMTU2IDEwLjY4NjQgMS42MDE1NiAxMS4wMzk5VjEzLjc1OTlDMS42MDE1NiAxNC4xMTM0IDEuODg4MSAxNC4zOTk5IDIuMjQxNTYgMTQuMzk5OUg0Ljk2MTU2QzUuMzE1MDIgMTQuMzk5OSA1LjYwMTU2IDE0LjExMzQgNS42MDE1NiAxMy43NTk5VjExLjAzOTlDNS42MDE1NiAxMC42ODY0IDUuMzE1MDIgMTAuMzk5OSA0Ljk2MTU2IDEwLjM5OTlaIiBmaWxsPSIjZmZmIi8%2BCjxwYXRoIGQ9Ik0xMy43NTg0IDEuNjAwMUgxMS4wMzg0QzEwLjY4NSAxLjYwMDEgMTAuMzk4NCAxLjg4NjY0IDEwLjM5ODQgMi4yNDAxVjQuOTYwMUMxMC4zOTg0IDUuMzEzNTYgMTAuNjg1IDUuNjAwMSAxMS4wMzg0IDUuNjAwMUgxMy43NTg0QzE0LjExMTkgNS42MDAxIDE0LjM5ODQgNS4zMTM1NiAxNC4zOTg0IDQuOTYwMVYyLjI0MDFDMTQuMzk4NCAxLjg4NjY0IDE0LjExMTkgMS42MDAxIDEzLjc1ODQgMS42MDAxWiIgZmlsbD0iI2ZmZiIvPgo8cGF0aCBkPSJNNCAxMkwxMiA0TDQgMTJaIiBmaWxsPSIjZmZmIi8%2BCjxwYXRoIGQ9Ik00IDEyTDEyIDQiIHN0cm9rZT0iI2ZmZiIgc3Ryb2tlLXdpZHRoPSIxLjUiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIvPgo8L3N2Zz4K&logoColor=ffffff" alt="Ask Zread" /></a>
  <a href="https://linux.do"><img src="https://img.shields.io/badge/LINUX-DO-FFB003.svg?logo=data:image/svg%2bxml;base64,DQo8c3ZnIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyIgd2lkdGg9IjEwMCIgaGVpZ2h0PSIxMDAiPjxwYXRoIGQ9Ik00Ni44Mi0uMDU1aDYuMjVxMjMuOTY5IDIuMDYyIDM4IDIxLjQyNmM1LjI1OCA3LjY3NiA4LjIxNSAxNi4xNTYgOC44NzUgMjUuNDV2Ni4yNXEtMi4wNjQgMjMuOTY4LTIxLjQzIDM4LTExLjUxMiA3Ljg4NS0yNS40NDUgOC44NzRoLTYuMjVxLTIzLjk3LTIuMDY0LTM4LjAwNC0yMS40M1EuOTcxIDY3LjA1Ni0uMDU0IDUzLjE4di02LjQ3M0MxLjM2MiAzMC43ODEgOC41MDMgMTguMTQ4IDIxLjM3IDguODE3IDI5LjA0NyAzLjU2MiAzNy41MjcuNjA0IDQ2LjgyMS0uMDU2IiBzdHlsZT0ic3Ryb2tlOm5vbmU7ZmlsbC1ydWxlOmV2ZW5vZGQ7ZmlsbDojZWNlY2VjO2ZpbGwtb3BhY2l0eToxIi8+PHBhdGggZD0iTTQ3LjI2NiAyLjk1N3EyMi41My0uNjUgMzcuNzc3IDE1LjczOGE0OS43IDQ5LjcgMCAwIDEgNi44NjcgMTAuMTU3cS00MS45NjQuMjIyLTgzLjkzIDAgOS43NS0xOC42MTYgMzAuMDI0LTI0LjM4N2E2MSA2MSAwIDAgMSA5LjI2Mi0xLjUwOCIgc3R5bGU9InN0cm9rZTpub25lO2ZpbGwtcnVsZTpldmVub2RkO2ZpbGw6IzE5MTkxOTtmaWxsLW9wYWNpdHk6MSIvPjxwYXRoIGQ9Ik03Ljk4IDcwLjkyNmMyNy45NzctLjAzNSA1NS45NTQgMCA4My45My4xMTNRODMuNDI2IDg3LjQ3MyA2Ni4xMyA5NC4wODZxLTE4LjgxIDYuNTQ0LTM2LjgzMi0xLjg5OC0xNC4yMDMtNy4wOS0yMS4zMTctMjEuMjYyIiBzdHlsZT0ic3Ryb2tlOm5vbmU7ZmlsbC1ydWxlOmV2ZW5vZGQ7ZmlsbDojZjlhZjAwO2ZpbGwtb3BhY2l0eToxIi8+PC9zdmc+" alt="LINUX DO" /></a>
</p>

<p>
  <a href="https://www.producthunt.com/products/githubstarsmanager?embed=true&utm_source=badge-featured&utm_medium=badge&utm_source=badge-githubstarsmanager" target="_blank" rel="noopener noreferrer"><img src="https://api.producthunt.com/widgets/embed-image/v1/featured.svg?post_id=1001489&theme=light&t=1754373322417" alt="GithubStarsManager - AI organizes GitHub stars for easy find | Product Hunt" width="220" height="48" /></a>
  &nbsp;
  <a href="https://trendshift.io/repositories/28489?utm_source=trendshift-badge&amp;utm_medium=badge&amp;utm_campaign=badge-trendshift-28489" target="_blank" rel="noopener noreferrer"><img src="https://trendshift.io/api/badge/trendshift/repositories/28489/daily?language=TypeScript" alt="AmintaCCCP/GithubStarsManager | Trendshift" width="220" height="48" /></a>
</p>

</div>

---

## Demo Video

See GithubStarsManager in action — syncing stars, running AI organization, searching semantically, tracking releases, and asking repository questions:

https://github.com/user-attachments/assets/ad3493a0-948a-4de5-8de1-4e9afc46ec4d

---

## Core Workflows

Stop starring projects and losing them. Everything from AI organization and semantic discovery to commit-pinned answers and OS-matched downloads lives in one fast desktop or self-hosted workspace.

<p align="center">
  <img src="assets/readme/screenshots/repo.png" width="100%" alt="GithubStarsManager Stars workspace showing Sync and AI Analysis dual primary buttons, Watch Inbox trigger, Local Workspace matched repo count, Grid/List/Graph view switcher, cloned branch badges, 5-state adoption status pills, version evolution badges, Star Analytics and Governance drawer trigger, Q&amp;A History entry, Ctrl/Cmd+K Command Palette trigger, sidebar Smart Views with live counts, custom aliases, card note badges, and 10 customizable card quick actions" />
  <br />
  <sub><i>Main Stars workspace — Sync &amp; AI Analysis dual primary toolbar buttons, Watch Inbox trigger, Local Workspace matched repo count &amp; cloned branch badges, 5-state adoption status pills &amp; version evolution badges, Grid/List/Graph view switcher, Star Analytics &amp; Governance trigger, Q&amp;A History &amp; <code>Ctrl/Cmd+K</code> Command Palette entries, sidebar Smart Views with live counts, personal aliases &amp; note badges, and 10 draggable card quick actions (including Copy Link, Find Similar &amp; Explore Active Forks). Screenshots show the Simplified Chinese UI; the app ships natively in <a href="#interface-languages">11 languages</a> (including Arabic RTL).</i></sub>
</p>

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/search.png" width="100%" alt="AI Semantic Search showing the AI search mode badge, deterministic overview banner, match-reason toggle, and per-card match reasons across starred repositories" />
      <br />
      <strong>Search by intent, with transparent match reasons</strong> — Natural-language semantic search displays an AI mode badge, deterministic overview banner, and toggleable per-card match reasons even when your query shares zero keywords with repo names.
    </td>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/filter.png" width="100%" alt="Multi-dimensional filter panel for 5-state adoption status, repo health facts, AI status, languages, platforms, licenses, tags, star range, and recent activity" />
      <br />
      <strong>Slice thousands of stars in seconds</strong> — Combine filters across 5-state adoption status (<code>Inbox</code> / <code>Evaluating</code> / <code>In Use</code> / <code>Reference</code> / <code>Deprecated</code>), repo health facts, AI status, platform (macOS/Linux/Docker/CLI), license, star range, recent pushes, and category locks — and save any filter/sort combo as a reusable Smart View.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/copilot.png" width="100%" alt="Commit-pinned Repository Q&amp;A with single-repo and global scope switcher, personal-notes privacy pill, retrieval trace, clickable file:line citations, and 30-day session history" />
      <br />
      <strong>Commit-pinned &amp; Global Repository Q&amp;A</strong> — Switch between single-repo commit-pinned Q&amp;A and Global RAG Q&amp;A, toggle the personal-notes privacy pill, inspect transparent file traces, and jump via clickable <code>file:line</code> citations.
    </td>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/readme.png" width="100%" alt="Built-in README reader with auto-generated TOC, multi-language README switcher, and interleaved bilingual translation" />
      <br />
      <strong>In-app bilingual README reader</strong> — Read GitHub-flavored Markdown (Alerts, KaTeX, Mermaid) with auto-TOC, locale README switching, and paragraph-by-paragraph bilingual translation.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/release.png" width="100%" alt="Unified Release timeline with CVE/GHSA security and Breaking Change risk badges, Periodic Digest drawer trigger, desktop built-in streaming download and SHA-256 verification controls, Current System asset filter, Release Monitor drawer trigger, per-repo rule filter buttons, and persistent AI changelog summary controls" />
      <br />
      <strong>Release tracking, risk signals, Periodic Digest &amp; Desktop Downloader</strong> — Auto-detects your OS and CPU architecture to highlight recommended installers, surfaces <code>CVE</code>/<code>GHSA</code> security advisories &amp; <code>BREAKING CHANGE</code> risk badges with one-click filtering, generates Daily/Weekly <strong>Periodic AI Digests</strong> (with local rule fallback), supports full-row click-to-download via the built-in desktop streaming downloader with 4-state end-to-end SHA-256 verification (<code>Verified</code> / <code>Unverified</code> / <code>Mismatch</code> / <code>Fetch Failed</code>) and 50-entry persisted download history, or aria2 RPC, cross-version compare, per-repo prerelease/regex rules, and background ETag monitoring.
    </td>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/discovery.png" width="100%" alt="Discovery Center showing 5 default channels (Trending, Hot Release, Topic, Repo Search, and Following Radar with 30/60/90d window and resonance/recent sort), desktop platform filter dropdown, unified Manage sources entry, and sticky local filter bar" />
      <br />
      <strong>Discovery Center &amp; Global Code Search</strong> — 10 built-in channels (5 enabled by default: Trending, Hot Release, Topic, Repo Search, and Following Radar with 30/60/90d window &amp; resonance/recent sort; 5 more via unified Manage sources), explicit desktop platform filter, custom RSS/Atom/JSON feeds, unified stop-refresh, and sticky local filtering.
    </td>
  </tr>
</table>

---

## Key Capabilities

<table>
  <tr>
    <td width="50%" valign="top">

**AI Organization, Bilingual Reading & Batch Import**

- Auto-sync all stars (with **mid-flight cancel & live progress feedback**), then batch-generate summaries, tags, platforms, and categories with **inline toolbar batch progress & stop controls**, pause/resume, **locked categories** AI never overwrites, and a **locally persisted AI Batch Classification review workflow** (filter by All / Category Changed / Low Confidence / Locked / Failed, manually override categories, **retry individual or all failed items**, and **one-click undo** the last applied batch).
- **Local Deterministic Auto-Rules & 2D Star Relation Graph:** define zero-AI **Local Auto-Categorization Rules** across **9 matching fields** (including `adoption_status`, languages, topics, description/name regex, licenses, and star counts) and **5 actions** (including `setAdoptionStatus`) with **dry-run preview**, optional auto-run after Sync/AI, and **one-click undo**; switch to the **2D Canvas Star Relation Graph** (`Grid / List / Graph`) with full **keyboard navigation** (`↑↓←→` / `WASD` pan, `+/-` zoom, `0` reset, `Tab` cycle, `Enter` inspect, `Esc` deselect) and resizable split panes to explore clusters by category, tag, topic, or language and surface orphan repos.
- **Adoption Lifecycle, Repo Health, Personal Notes, Star Governance & Ahead Fork Explorer:** track every star with a **5-state Adoption Status** (`Inbox` / `Evaluating` / `In Use` / `Reference` / `Deprecated`), **version evolution badges** (`starred_version` → latest), and an inline **Repository Health Panel** (52-week commit sparkline, security advisories, `classifyLicense` badges, and **cached-snapshot retry bar** on transient errors); attach split-pane Markdown notes with live preview and custom aliases to any repo (persisted across sync and backend SQLite, indexed in local & AI search, with card note badges) and assign categories rapidly via the desktop keyboard-searchable **CategoryCombobox**; open the 2-tab **Star Analytics & Governance** drawer for star-profile and adoption-distribution charts (with automatic filter reset and undo toast when drilling down), unreachable/archived Markdown export, an abortable batched safe unstar cleanup wizard (with **irreversible-action warning & archived skip counts**), and one-click handoff to the **Ahead Fork Explorer** to discover active community forks ahead of archived or stale upstreams (with **>50 fork Top Stars / Newest sampling**, rate-limit resume, single-item retry, cancel batch summary, merge-base date/SHA, and ahead/behind commit counts); batch-select **2–5 repos** to compare health facts side by side with a streaming **AI verdict** (native zh/en prompts following UI language, regenerate confirmation bar when follow-ups exist, failed-turn retry with input restore, and one-click Markdown report copy).
- **Star from Links, 5-Action Desktop URL Scheme, Bookmarklets & Bilingual Wiki:** paste prose, Markdown, URLs, or JSON to extract, preview (with README), and batch-star up to 50 repos (keeps 10-item per-account history); invoke `github-stars-manager://` on Electron desktop with **5 actions** (`add-repo`, `batch-star`, `save-snippet`, `watch-release`, `open-repo`), drag-and-drop **4 browser Bookmarklets** from General settings, or opt into **window-focus clipboard link detection**; jump to **Deepwiki (EN)** or **Zread (ZH)** based on repo language.
- **Bilingual README & Auto-Translated Descriptions:** near-fullscreen reader with TOC, GFM Alerts, KaTeX, Mermaid, multi-language README switching, and Original / Translated / Bilingual modes.

</td>
    <td width="50%" valign="top">

**Semantic Vector Search, 5-Tier Ranking & "Find Similar"**

- Powered by [Cloudflare Vectorize](https://developers.cloudflare.com/vectorize/) with a **one-click CLI deploy wizard** (`npm run deploy:vector`) — no dashboard clicking required.
- Incremental indexing with an **app-level singleton background vector indexing indicator**, auto-detected vector dimensions, and **no-reindex reranking** (SiliconFlow `BAAI/bge-reranker-v2-m3` or LLM reranking).
- **Transparent AI Search & 5-Tier Local Search:** AI search displays a **mode badge, deterministic overview banner, and toggleable per-card match reasons**, falling back to the **3-stage no-vector pipeline** (query expansion + local lexical recall + LLM selection) with unconfigured guidance; non-AI keyword search uses **5-tier name-priority ranking** so exact/prefix repo names and aliases always surface first.
- **Find Similar Repositories:** click **Find similar** on any repo card for a ranked semantic neighborhood with **instant skeleton loading, mid-flight cancel, and error retry**.

</td>
  </tr>
  <tr>
    <td width="50%" valign="top">

**Global RAG & Commit-Pinned Repository Q&A**

- **Two Scopes in One Workspace:** ask cross-repository **Global RAG Q&A** questions over your starred library (with vector/lexical retrieval and repo citations) or drill into a single repository with **commit-pinned Q&A** (README/docs fast-path, intent rewriting, explicit evidence gates, **50 MB local snapshot cache**, and streaming answers).
- **Privacy Toggle, Draft-Validated Budgets & Global History:** a **3-way synced privacy toggle** (_Exclude personal notes from remote AI_) stays in sync across **AI Config**, **Vector Search** (with existing-vector rebuild notice), and the **ChatHeader** pill; configure Q&A numeric budgets with draft-state validation and commit feedback, choose task depth (_Default / Quick / Deep / Unlimited_), benefit from adapted summary sources in Global RAG Q&A, inspect clickable `file:line` citations, and jump into Global Q&A or search past chats from the **Global Q&A History drawer**.

</td>
    <td width="50%" valign="top">

**Smart Release Tracking & Background Monitor**

- Aggregate releases from starred, watched (with GitHub Watch API scope guidance), or custom repositories (supporting **multi-line batch import**) in one inbox with **Latest Version Only** mode, **mark-read-by-filter with undo**, unified **"Subscribed Releases"** 3-source filtering on the Repos page, **cross-version compare mode** in the Release sheet (auto-extracting Breaking Changes & generating AI upgrade briefs), and **persistent Release AI summary caching** (with cleanup & one-click regenerate).
- Built-in **Current System** filter matches your OS and CPU architecture automatically; layer keyword blacklists, per-filter include/exclude repo rules, and **per-repo prerelease & regex filters**; track refreshes with a **unified cancelable 3-stage progress banner** (`preflight` → `hydrating` → `finalizing`) plus a **`Ctrl/Cmd+K` Refresh Releases** command with live running badge; click any asset row to download via the **desktop built-in streaming downloader** (`.part` atomic rename, top-right downloads popover, **50-entry persisted download history** with `DOWNLOAD_INTERRUPTED` recovery across restarts, custom directory, and **4-state end-to-end SHA-256 verification** parsing `SHA256SUMS` manifests and inline Release Notes hashes with `Verified` / `Unverified` / `Mismatch` / `Fetch Failed` status badges & one-click hash copy) or queue to **aria2 RPC**.
- **Risk Signals, Periodic AI Digest, Background Monitor & Local-First Webhooks:** automatically highlight **`CVE-*` / `GHSA-*` security advisories** and **`BREAKING CHANGE`** signals with one-click timeline filtering; open the **Periodic Digest** drawer for Daily/Weekly rollups (with quick jump, regenerate, Webhook push, schedule settings, and offline local rule fallback); run conditional **ETag (`If-None-Match`) polling** with native desktop notifications, **Watch Inbox**, **quiet hours** (skip or digest-after), and **6 local-first Webhook templates** (**WeCom, DingTalk, Telegram with Chat ID validation, ntfy, Bark, and Generic JSON**) explicitly supporting `localhost`, LAN, and plain HTTP endpoints (zero SSRF restrictions), with `15s` timeout, **classified error diagnostics**, and **one-click resend**.

</td>
  </tr>
  <tr>
    <td width="50%" valign="top">

**10-Channel Discovery & Global Code Search**

- **10 built-in channels** with **5 enabled by default** (Trending with daily ranking history, streaks & star growth; Hot Release; Topic; Repo Search with AI Semantic Search mode; and **Following Radar** aggregating recent stars from accounts you follow with **30/60/90d time window** and **resonance/recent sorting**). Enable the other 5 (**Most Popular**, **X Tweets**, **Telegram Channels**, **Ruanyifeng Weekly**, and **Code Search** with **persistent facets & zero-result recovery**) on demand via the unified **Manage sources** modal.
- Add up to **10 custom RSS/Atom/JSON feeds** (with **Auto-detect** format recognition), stop any in-flight refresh via the **unified stop-refresh control**, filter instantaneously with a **sticky local filter bar**, keep newly starred items visible briefly with a **hide-starred grace period**, and categorize immediately via the **post-star organize popover**.

</td>
    <td width="50%" valign="top">

**Command Palette, Smart Views, 16 Themes & Multi-Account**

- **Global Command Palette, Local Workspace & Saved Smart Views:** press `Ctrl/Cmd+K` (or the desktop system-wide **`CommandOrControl+Shift+K`** global quick-search hotkey, recordable in General settings with conflict auto-rollback & tray menu trigger) to open the Raycast-style **Command Palette** with **5 grouped sections**, fuzzy/subsequence search (including **nested snippet folder paths** and `local`/`offline` keywords), **inline one-click copy link / copy code & desktop IDE / Terminal launch actions** on matched cloned repos, **"Incremental Index Repository Vectors"** and **"Refresh Releases"** commands with live running badges, and a **30s TTL account-isolated cross-view pending command queue**; on desktop, scan local Git directories via **Local Workspace** (`builtin.local-workspace`) to display `Cloned · <branch>` badges and launch VS Code, Cursor, JetBrains, or your terminal in one click; save any search/category/filter/sort combo as a **Smart View** (10 icons, live sidebar counts, dirty indicator with update & save-as, **deleted-category fallback banner with one-click update**, and Command Palette jump).
- **Power-User Shortcuts, Knowledge-Base Export & Accessibility:** `/` quick-focuses the current view's local search (outside text inputs), `Ctrl/Cmd+Shift+F` toggles filters, `Esc` clears/blurs; unified Workspace Shell with progressive onboarding, keep-alive views, **3-state theme cycle across 16 themes** (with independent Light/Dark custom color overrides), keyboard-searchable **CategoryCombobox**, **10 draggable card quick actions** (incl. `Copy Link`, `Find Similar` & `Explore Active Forks`), **Obsidian multi-file direct directory write** (preserving handwritten content after `<!-- GSM:AUTO-END -->` and blocking overwrite of unmanaged files) & ZIP export, **CSV / Markdown quick export**, **view-boundary bulk-selection auto-clear**, two-tier undo toasts, unsaved-change guards, and **keyboard accessibility** (skip link, landmark navigation, image lightbox keyboard controls & ARIA semantics). See [Power-User Workflows](docs/power-user-workflows.md).
- **Multi-Account Switching** via storage-boundary isolation: separate local IndexedDB/state, per-profile backend SQLite & MCP endpoints (`X-GSM-Profile` / `?profile=<id>`), atomic pre-save `API_SECRET` verification, and cross-profile WebDAV/Vectorize conflict protection.
- **Rich Fork Sync, Multi-Branch Monitor, Offline Snippets & Gist Vault:** Fork management with **8 sync status classifications** (including `upstream_missing`), **standalone Manage Branches & Unpin card buttons**, **multi-branch pinned monitoring** (track extra non-default branches per fork), **inline upstream PR tracking**, **inline card diff preview** & workflow-change risk badges, **read-only scheduled checks** (`30m`/`1h`/`3h`/`6h` intervals & quiet hours — inspects upstream without mutating remote branches, with rate-limit protection), **per-workflow isolated execution locks & tiered error diagnostics**, **PR-based fork sync** (deduplicates open PRs with custom title/body), **Fork Hygiene Cleanup wizard** (filters upstream-archived & stale forks for batch archive or multi-step protected permanent deletion), sync status persistence & non-default branch notices, and opt-in safe batch sync; **Gist & Offline Snippet vault** with **independent local offline snippets** (stored in IndexedDB with **one-click publish to GitHub Gist**), **6-level nested folder tree** (safe re-parenting on delete, single & bulk folder move), **`{{var}}` / `{{var:default}}` template variable extraction & live fill**, **Markdown / Mermaid / strict CSP-sandboxed SVG source-and-preview toggle**, **one-click copy body** on cards, **revision history split/unified Diff viewer**, local tags with sidebar pinned filtering, and a **bulk action toolbar** (batch tag, batch move folder, Markdown/JSON export with on-demand missing-body fetch, live progress & cancel, unstar, delete); plus **bidirectional GitHub Lists sync** and **zero-server GitHub Secret Gist cloud sync**.

</td>
  </tr>
</table>

<details>
<summary>Quick Reference — Recent Workspace Capabilities</summary>

| Capability                                                        | Where to Find It                                        | Highlights                                                                                                                                                                                                                                                                                             |
| ----------------------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **GitHub Secret Gist Cloud Sync**                                 | Sync &amp; Backup → Backup &amp; Export                 | Zero-server 1+3 multi-module sync (`00-Manifest` + Settings / Annotations / AI Analysis), >64 KB gzip &amp; >700 KB sharding, optional memory-only passphrase PBKDF2 (210k) AES-GCM encryption, `requiresInitialPull` lock, conflict detection &amp; `keepWebdavConfig`                                |
| **Offline Code Snippets &amp; 6-Level Folders**                   | Gist / Snippets view · `Ctrl/Cmd+K`                     | Local offline snippets (`github-stars-local-snippets`) with one-click publish to GitHub Gist, 6-level nested folder tree (`github-stars-gist-folders`) with safe re-parenting, single/bulk folder move, and Command Palette folder/`local`/`offline` search                                            |
| **Release Risk Signals, Periodic Digest &amp; Webhook Resend**    | Release timeline · Periodic Digest · Release Monitor    | `CVE-*`/`GHSA-*` &amp; `BREAKING CHANGE` badges &amp; filter, Daily/Weekly AI Periodic Digest drawer (with local rule fallback &amp; Webhook push), local-first Webhook validation (localhost/LAN/HTTP), Telegram Chat ID, 15s timeout, classified error diagnostics &amp; one-click resend            |
| **5-Action URL Scheme, Bookmarklet Wizard &amp; Window Memory**   | General → Desktop Options · `github-stars-manager://`   | 5 URL Scheme actions (`add-repo`, `batch-star`, `save-snippet`, `watch-release`, `open-repo`), 4-button browser Bookmarklet wizard, opt-in window-focus clipboard link detection (`ClipboardLinkBanner` + `QuickSnippetSaveDialog`), and multi-monitor `window-state.json` persistence                 |
| **Watch Inbox &amp; Following Radar**                             | Toolbar Watch Inbox · Discovery → Following Radar       | Unified GitHub notification inbox (unread filter, reason badges, one-click mark-read, thread jump) and 5th default Discovery channel (**Following Radar**, 30/60/90d window &amp; resonance/recent sort)                                                                                               |
| **Adoption Lifecycle &amp; Repo Health Panel**                    | Repo cards · Filter bar · Release &amp; Health sheet    | 5-state Adoption Status (`Inbox`/`Evaluating`/`In Use`/`Reference`/`Deprecated`), version evolution badges (`starred_version` → latest), 52-week commit sparkline, security advisories &amp; `classifyLicense` badges                                                                                  |
| **Ahead Fork Explorer &amp; Star Hygiene Handoff**                | Card quick action (`exploreForks`) · Hygiene Cleanup    | Discover active community forks ahead of archived/stale upstreams with merge-base date/SHA &amp; ahead/behind commit counts, launched directly from any card or Star Hygiene Cleanup                                                                                                                   |
| **Fork Multi-Branch Monitor &amp; Inline PR Tracking**            | Forks timeline · Monitor settings modal                 | Pin multiple non-default branches per fork, detect `upstream_missing` (8 sync states), inspect inline upstream PRs &amp; diffs, schedule read-only checks (`30m`/`1h`/`3h`/`6h`, 3-mode: Electron / Backend / Browser) with quiet hours &amp; per-workflow locks                                       |
| **2D Star Graph Keyboard Nav &amp; 9-Field / 5-Action Rules**     | Repos view switcher · Categories · Local Workspace      | 2D Canvas star graph with keyboard pan/zoom/cycle &amp; resizable split pane (`SplitPaneResizer`), deterministic local auto-rules (**9 fields** incl. `adoption_status` &amp; **5 actions** incl. `setAdoptionStatus`) with dry-run &amp; undo, and desktop Git scan + IDE/Terminal launch             |
| **Global RAG Q&amp;A**                                            | Q&amp;A scope switcher / Global History drawer          | Cross-repository retrieval across starred repos alongside commit-pinned single-repo Q&amp;A                                                                                                                                                                                                            |
| **Personal-Notes Privacy Toggle**                                 | AI Config · Vector Search · ChatHeader pill             | 3-way synced _"Exclude personal notes from remote AI"_ control with vector-rebuild notice                                                                                                                                                                                                              |
| **Star Analytics &amp; Governance**                               | Repos toolbar (**Star Analytics &amp; Governance**)     | 2-tab drawer: 12-month trend/distribution &amp; 5-state adoption charts + unreachable/archived Markdown export, Ahead Fork Explorer handoff &amp; abortable safe unstar wizard                                                                                                                         |
| **Multi-Repo Compare Polish**                                     | Bulk select 2–5 repos → **Compare**                     | Regenerate confirmation bar when follow-ups exist, failed-turn retry + input restore, native zh/en prompts                                                                                                                                                                                             |
| **Command Palette &amp; CategoryCombobox**                        | `Ctrl/Cmd+K` · Category assignment inputs               | Incremental vector indexing command with running badge, 30s TTL account-isolated pending command queue, keyboard-searchable desktop combobox                                                                                                                                                           |
| **Desktop Release Streaming Downloader &amp; SHA-256**            | Release timeline · Release sheet · Network settings     | 4-state SHA-256 verification (`Verified`/`Unverified`/`Mismatch`/`Fetch Failed`), 50-entry persisted download history (`DOWNLOAD_INTERRUPTED` recovery), cross-version compare with AI upgrade brief, unified refresh progress banner &amp; `Ctrl/Cmd+K` refresh command                               |
| **Gist Templates, Sandboxed Preview &amp; Bulk Export**           | Gist cards · Gist detail modal · Bulk toolbar           | `{{var}}` / `{{var:default}}` live template fill, Markdown / Mermaid / strict CSP-sandboxed SVG preview, one-click card copy, and bulk export with on-demand body fetch, progress &amp; cancel                                                                                                         |
| **Global Quick Search, Obsidian Direct Write &amp; Backend Auth** | `CommandOrControl+Shift+K` · General · Backup · Backend | System-wide desktop hotkey with recording, conflict rollback &amp; tray trigger; Command Palette inline copy link/code &amp; IDE/Terminal launch; Obsidian direct directory write (`<!-- GSM:AUTO-END -->` preservation) &amp; ZIP; pre-save `API_SECRET` atomic check                                 |
| **WebDAV v2.0 Atomic Restore &amp; 6-Format Migration**           | Sync &amp; Backup → Backup &amp; Export                 | Dual-pane v2.0 snapshot preview with entity counts, credential redaction notice &amp; `Keep current WebDAV connection`; lossless 6-format third-party import wizard (Browser Bookmarks HTML, Astral, OhMyStar/Starcat, Starfolio/GitHub Stars JSON, Awesome Markdown, CSV) + CSV/Markdown quick export |

</details>

<details>
<summary>More Views — Watch Inbox, Repo Health, Ahead Fork Explorer, Star Graph, Local Workspace, Auto-Rules, Migration Wizard, Global Q&amp;A, Star Analytics, Command Palette, Repo Compare, AI Batch Review, Release Monitor, Forks, Gists &amp; Settings</summary>

<br />

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/watch-inbox.png" width="100%" alt="Watch Inbox drawer displaying unread GitHub notification threads with reason badges, unread filter, one-click mark-read, and jump-to-thread actions" />
      <br />
      <strong>Watch Inbox (GitHub Notifications)</strong> — Triage unread repository notifications right inside the workspace with reason badges, unread filtering, one-click mark-read, direct thread jump, and background desktop alerts.
    </td>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/repo-health-sheet.png" width="100%" alt="Repository Release and Health sheet showing 52-week commit activity sparkline, security advisory alerts, permissive MIT license badge, version evolution from starred version to latest, and release changelog" />
      <br />
      <strong>Repository Health Panel &amp; 52-Week Commit Sparkline</strong> — Inspect live 52-week commit velocity, security advisories (CVE alerts), classified license badges (<code>Permissive</code> / <code>Copyleft</code>), and version evolution alongside releases.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/repo-graph.png" width="100%" alt="2D Canvas Star Relation Graph displaying clustered starred repositories linked by category, tag, topic, and language with keyboard navigation controls, orphan-node filter, and resizable split inspector" />
      <br />
      <strong>2D Star Relation Graph (Keyboard Navigation &amp; Resizable Split)</strong> — Switch the Stars workspace to Graph mode to explore clusters by category, tag, topic, or language, pan/zoom/cycle nodes with keyboard shortcuts, isolate orphan nodes, and resize the split inspector.
    </td>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/local-workspace.png" width="100%" alt="Local Workspace and IDE Direct Launch modal listing configured scan roots, VS Code and iTerm2 launchers, and 5 matched local Git repositories" />
      <br />
      <strong>Local Workspace &amp; IDE Direct Launch (Desktop)</strong> — Scan local Git directories to match cloned repos to your stars, show <code>Cloned · branch</code> badges, and open VS Code, Cursor, JetBrains, or Terminal in one click.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/local-rules.png" width="100%" alt="Categories workspace showing Local Auto-Categorization Rules panel with dry-run preview, new rule button, Sync/AI auto-run switches, and 4 deterministic rules" />
      <br />
      <strong>Local Deterministic Auto-Categorization Rules</strong> — Auto-file stars by language, topic, regex, or license with zero AI cost, preview matches via Dry Run, trigger automatically after Sync/AI, with one-click undo.
    </td>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/migration-import.png" width="100%" alt="Third-Party Star Migration Wizard Step 2 showing lossless diff preview for an Awesome Markdown list with matched updates, new repos, new categories, and merge options" />
      <br />
      <strong>Third-Party Star Migration Wizard (6 Formats)</strong> — Import from Browser Bookmarks HTML, Astral, OhMyStar/Starcat, Starfolio/GitHub Stars JSON, Awesome Markdown, or CSV with lossless diff preview and 20-batch undo.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/global-chat.png" width="100%" alt="Global RAG Q&amp;A workspace showing cross-repository question answering across starred repos, scope switcher, personal-notes privacy pill, and session history sidebar" />
      <br />
      <strong>Global RAG Q&amp;A Across Starred Repos</strong> — Ask natural-language questions spanning your entire starred library with semantic/lexical retrieval, cross-repo citations, a synced personal-notes privacy pill, and session history.
    </td>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/star-analytics.png" width="100%" alt="Star Analytics and Governance 2-tab drawer showing 5-state adoption status distribution and Star Profile charts alongside the Unreachable and Archived Governance tab" />
      <br />
      <strong>Star Analytics &amp; Governance Drawer</strong> — Inspect 5-state adoption status distribution, 12-month starring trends, and language/category/license breakdowns; export unreachable or archived repos to Markdown, launch the Ahead Fork Explorer, or run an abortable batched safe unstar cleanup wizard.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/command-palette.png" width="100%" alt="Raycast-style Global Command Palette triggered by Ctrl/Cmd+K or CommandOrControl+Shift+K showing cloned branch badge on matched repo and bottom action bar with Open in IDE, Terminal, and Copy Link" />
      <br />
      <strong>Global Command Palette (<code>Ctrl/Cmd+K</code> / <code>CommandOrControl+Shift+K</code>)</strong> — Jump across starred repos, Gists, Smart Views, categories, views, and workspace actions with cloned-branch badges, one-click Open in IDE / Terminal / Copy Link, and live-badge commands.
    </td>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/repo-compare.png" width="100%" alt="Side-by-side comparison matrix for 3 starred repositories with health metrics, streaming AI selection verdict, and Markdown export" />
      <br />
      <strong>2–5 Repo Side-by-Side Comparison</strong> — Compare health facts, activity, licenses, and platforms across 2–5 selected repos, generate a streaming AI verdict with follow-up Q&amp;A, and copy a Markdown report.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/ai-batch-review.png" width="100%" alt="AI Batch Classification review sheet showing local draft persistence banner, failed-item counter, per-item Retry buttons, category diff dropdowns, and bottom Retry Failed Items action" />
      <br />
      <strong>AI Batch Classification Review, Persistence &amp; Failed-Item Retry</strong> — Drafts persist locally across reloads; filter by category changes, low confidence, locked, or failed items, retry individual or all failed repos, override manually, and undo in one click.
    </td>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/release-monitor.png" width="100%" alt="Release Monitor drawer displaying 30-minute ETag polling, Periodic Digest schedule, quiet hours, desktop notifications, local-first Webhook channels with Telegram Chat ID validation, classified error diagnostics, and one-click resend" />
      <br />
      <strong>Release Monitor, Local-First Webhooks &amp; One-Click Resend</strong> — Configure background ETag polling, Periodic Digest schedules, quiet hours (skip or digest-after), native desktop alerts, and 6 local-first Webhook templates (explicitly supporting <code>localhost</code>, LAN, and plain HTTP with zero SSRF restrictions), plus classified error diagnostics and one-click resend.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/release-periodic-digest.png" width="100%" alt="Release Periodic Digest drawer displaying Daily and Weekly release rollups, CVE/GHSA security and Breaking Change highlights, quick jump to releases, regenerate, Webhook push, and schedule controls" />
      <br />
      <strong>Release Periodic Digest (Daily / Weekly AI &amp; Local Fallback)</strong> — Review scheduled Daily or Weekly release rollups highlighting CVE/GHSA advisories and breaking changes, jump straight to releases, regenerate or push to Webhooks, and fall back to local rules offline.
    </td>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/bookmarklet-wizard.png" width="100%" alt="Desktop Options card in General Settings showing the 4-button browser Bookmarklet wizard (Quick Capture to Stars Manager, Watch Releases, Save Snippet, Locate Repo), opt-in clipboard link detection toggle, and global quick-search hotkey" />
      <br />
      <strong>Browser Bookmarklet Wizard &amp; Clipboard Detection (Desktop)</strong> — Drag 4 pre-built Bookmarklets (<code>auto</code> Quick Capture, <code>watch-release</code>, <code>save-snippet</code>, <code>open-repo</code>) straight to your browser bar (<code>auto</code> smart-routes by page type to <code>add-repo</code>, <code>watch-release</code>, <code>save-snippet</code>, or <code>batch-star</code>), and optionally enable window-focus clipboard link detection.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/fork.png" width="100%" alt="Fork management view with standalone Manage Branches and Unpin card buttons, multi-branch pinned monitoring, inline upstream PR tracking, read-only scheduled monitor status, inline diff preview trigger, workflow-change badges, tiered error diagnostics, Create Sync PR, and Hygiene Cleanup" />
      <br />
      <strong>Fork Management (Standalone Branch Controls, Inline PRs &amp; Sync PR)</strong> — Classify forks across 8 sync states (including <code>upstream_missing</code>), use standalone <strong>Manage Branches</strong> &amp; <strong>Unpin</strong> card buttons, track inline upstream PRs and diffs, schedule read-only checks (<code>30m</code>/<code>1h</code>/<code>3h</code>/<code>6h</code> + quiet hours), open Sync PRs without duplicates, and run Hygiene Cleanup.
    </td>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/fork-hygiene-cleanup.png" width="100%" alt="Fork Hygiene Cleanup wizard showing recommended Archive and protected Permanent Delete options with upstream-archived and stale fork candidates" />
      <br />
      <strong>Fork Hygiene Cleanup Wizard</strong> — Surface upstream-archived or long-unmodified forks and batch-archive them safely (or permanently delete with multi-step confirmation).
    </td>
  </tr>
  <tr>
    <td colspan="2" valign="top">
      <img src="assets/readme/screenshots/ahead-fork-explorer.png" width="100%" alt="Ahead Fork Explorer modal showing >50 fork Top Stars and Newest sampling controls, rate-limit resume, single-item retry, active community forks ahead of upstream with merge-base date and commit SHA, ahead/behind commit counts, and quick star/compare actions" />
      <br />
      <strong>Ahead Fork Explorer (&gt;50 Fork Sampling &amp; Rate-Limit Resume)</strong> — Surface actively maintained community forks ahead of archived or stale upstreams with <strong>Top Stars / Newest</strong> sampling for repos with &gt;50 forks, rate-limit resume, single-item retry, cancel batch summaries, merge-base date/SHA, and ahead/behind commit counts.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/gist.png" width="100%" alt="Gist and Offline Snippet vault showing local offline snippets with one-click publish to GitHub Gist, 6-level nested folder tree in the sidebar, card one-click copy body button, pinned local tags, and floating bulk action toolbar" />
      <br />
      <strong>Gist &amp; Offline Snippet Vault (6-Level Nested Folders)</strong> — Manage local offline snippets alongside personal and starred Gists, organize with a 6-level nested folder tree (safe re-parenting, single/bulk folder move), publish local snippets to GitHub Gist in one click, fill <code>{{var}}</code>/<code>{{var:default}}</code> templates, and preview Markdown/Mermaid/sandboxed SVG.
    </td>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/gist-revision-diff.png" width="100%" alt="Gist detail modal displaying Revision History commits and side-by-side Split/Unified Diff viewer" />
      <br />
      <strong>Gist Revision History &amp; Split/Unified Diff</strong> — Inspect commit-by-commit Gist history directly in the detail modal with instant Split or Unified diff views.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/settings.png" width="100%" alt="Settings Center with 2 groups (Settings and default-expanded Advanced), 9 sections, live search bar, 16 built-in themes with independent light and dark palettes, and card field toggles" />
      <br />
      <strong>Settings Center, 16 Themes &amp; Card Customization</strong> — Streamlined 2-group settings sidebar (<code>Settings</code> &amp; default-expanded <code>Advanced</code>) with live search, 16 built-in themes with independent light/dark palettes, and customizable repo card fields &amp; 10 draggable quick actions.
    </td>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/ai.png" width="100%" alt="AI &amp; Search settings showing AI Config sub-tab with multi-provider list, refactored Repository Q&amp;A numeric draft-state budget inputs and validation feedback, and README translation engine" />
      <br />
      <strong>Multi-Model AI Config &amp; Draft-Validated Q&amp;A Budgets</strong> — Switch between OpenAI, Anthropic, Ollama, DeepSeek, OpenRouter, or custom endpoints with 1–10 concurrency, reasoning effort, tool calling, draft-state validated Q&amp;A numeric budgets, and README translation engine settings.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/onboarding.png" width="100%" alt="First-run progressive single-canvas onboarding with sync scope radio cards and quick-start actions" />
      <br />
      <strong>Progressive First-Run Onboarding</strong> — Single-canvas first-run flow to choose your sync scope (Stars only vs. Stars &amp; GitHub Lists) and start syncing or importing immediately.
    </td>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/deeplink-batch-preview.png" width="100%" alt="Desktop URL Scheme batch-star preview dialog automatically extracting repositories from article prose" />
      <br />
      <strong>Desktop URL Scheme Batch Preview</strong> — Trigger <code>github-stars-manager://batch-star</code> from browsers or Raycast to extract, inspect, and batch-star repositories from any article or note.
    </td>
  </tr>
</table>

</details>

<details>
<summary>Full Settings Reference (2 Groups · 9 Sections · 11 Sub-Tabs + Live Search)</summary>

The Settings Center includes a **live search bar** at the top of the sidebar to jump directly to any setting across **2 groups (`Settings` and default-expanded `Advanced`), 9 top-level sections, and 11 sub-tabs**:

| Group                     | Top-Level Section        | Sub-Tabs                                                | What you can configure                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------- | ------------------------ | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Settings**              | **General**              | —                                                       | 11 UI languages (incl. Arabic RTL), GitHub token update, desktop global quick-search hotkey (`CommandOrControl+Shift+K`, recorder &amp; conflict auto-rollback), **4-button browser Bookmarklet wizard**, **opt-in window-focus clipboard link detection**, auto-launch &amp; minimize-to-tray, auto-update toggle                                                                                                                                                                                                                                                                                                                                                                                                             |
| **Settings**              | **Appearance**           | —                                                       | 3-state theme mode (Light / Dark / System), 16 themes with independent light/dark palettes &amp; independent Light/Dark custom theme color overrides, card fields &amp; 10 draggable quick actions (incl. `Copy Link`, `Find Similar` &amp; `Explore Active Forks`)                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| **Settings**              | **Sync &amp; Backup**    | `GitHub Sync` · `Backup & Export` · `Storage & Cleanup` | GitHub Lists bidirectional &amp; selective push sync scope; **GitHub Secret Gist zero-server 1+3 multi-module cloud sync** (gzip/sharding, optional PBKDF2 AES-GCM encryption, `requiresInitialPull` lock &amp; `keepWebdavConfig`); WebDAV **v2.0** atomic backup snapshots with dual-pane picker, entity counts, redaction notice &amp; `Keep current WebDAV connection`; **6-format third-party star migration wizard** with lossless diff preview &amp; 20-batch undo; **CSV / Markdown quick export**, Obsidian multi-file direct directory write (`<!-- GSM:AUTO-END -->` preservation) &amp; ZIP export; full JSON import/export (incl. `localSnippets`, `gistFolders`, `snippetFolderMap`) &amp; storage cleanup/reset |
| **Settings**              | **AI &amp; Search**      | `AI Config` · `Vector Search`                           | Multi-provider LLM configs (concurrency 1–10, reasoning effort, tool calling, prompts, draft-state validated Q&amp;A budgets, README translation), 3-way synced personal-notes privacy toggle (with vector-rebuild notice); Cloudflare Vectorize top-placed Index Management, live dimension probing, readiness checklist &amp; reranking                                                                                                                                                                                                                                                                                                                                                                                      |
| **Settings**              | **Workspace**            | `Categories` · `Menu`                                   | Custom categories, colors, AI-lock rules &amp; **Local Deterministic Auto-Categorization Rules** (9 fields incl. `adoption_status`, 5 actions incl. `setAdoptionStatus`, dry-run preview, auto-run after Sync/AI, one-click undo); top navigation visibility &amp; ordering                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| **Advanced** _(expanded)_ | **WebDAV &amp; Backend** | `WebDAV` · `Backend`                                    | WebDAV servers (incl. custom `User-Agent`); self-hosted backend URL, atomic pre-save `API_SECRET` verification, &amp; per-device routing (`auto`/`backend`/`browser`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| **Advanced** _(expanded)_ | **Network**              | —                                                       | HTTP/SOCKS5 proxy with handshake testing, aria2 JSON-RPC remote download (with structured error diagnostics), desktop custom Release download directory &amp; 50-entry download history                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **Advanced** _(expanded)_ | **Diagnostics**          | —                                                       | Unified frontend/backend log viewer, structured JSON tab, debug capture, scoped log clear, auto-redaction &amp; diagnostic bundle export                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| **Advanced** _(expanded)_ | **Extensions**           | `MCP Server` · `Plugin Management`                      | Local/remote MCP server &amp; persistent `gsm_mcp_...` token; Desktop Plugin Marketplace, SearXNG web search, **3-tier risk-coded permission badges** &amp; collapsible technical error diagnostics                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

</details>

> [!NOTE]
> **Repository Q&A scope:** Global RAG Q&A searches across your starred library metadata and vector index, while single-repo Q&A remains commit-pinned and read-only — it does not index every file in the codebase and may occasionally return incomplete evidence or decline to answer. For whole-codebase debugging, multi-file refactoring, or code edits, clone the repo locally and use a dedicated coding agent.

---

## Desktop Plugin Ecosystem

Extend the **Electron desktop client** with community and local plugins via the built-in **Plugin Marketplace** — browse and search by source, install or update in one click, add external GitHub registries, and inspect permission changes, revocations, or blocks before enabling.

Official showcase plugins in [`examples/plugins/`](examples/plugins/):

- **Repo Insights** (`repo-insights`) — Live per-repo health dashboard: health score, 52-week commit activity, code churn, contributors, bus factor, release cadence, language breakdown, security advisories, and 6-axis health radar.
- **Repo Info Card** (`repo-info-card`) — AI-generated shareable editorial repo cards in 3 visual styles, custom aspect ratios, and 10+ languages with live HTML/code preview and `@2x` PNG export.
- **Repo Custom Fields** (`repo-custom-fields`) — Compact popup to attach clickable URLs, install commands/code snippets, and Markdown notes directly to any repo.
- **Obsidian Exporter** (`obsidian-exporter`) — Worker plugin demonstrating `repositories:personal-read` opt-in metadata export, single-card and bulk copy actions, and single-file or by-category multi-file Obsidian Markdown vault bundle export.
- Also ships `markdown-exporter` and `smart-release-recommender`.
- **Web Search Augmentation:** configure a self-hosted or public **SearXNG** instance in Plugin Settings so page plugins can run live web lookups.

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/plugins.png" width="100%" alt="Desktop Plugin Manager showing 3-tier color-coded High/Medium/Low permission risk badges, collapsible technical error diagnostics, invalid plugin section, and community registry" />
      <br />
      <strong>Plugin Marketplace, 3-Tier Risk Badges &amp; Diagnostics</strong> — Browse community registries, toggle plugins, audit permissions sorted by risk tier (High / Medium / Low) with risk-grouped enable prompts, and expand collapsible technical diagnostics when a plugin fails.
    </td>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/repoInsights.png" width="100%" alt="Repo Insights plugin displaying health score ring, KPI cards, 52-week commit activity, and 6-axis health radar" />
      <br />
      <strong>Repo Insights</strong> — Run objective repository due diligence with health score, 52-week commit charts, release cadence, and 6-axis radar without leaving the app.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/infocard.png" width="100%" alt="Repo Info Card plugin generating an editorial repo card with style switcher, aspect ratios, live preview, and 2x PNG export" />
      <br />
      <strong>Repo Info Card</strong> — Generate designer-grade editorial repo cards in 3 styles, multiple ratios, and 10+ languages, then copy HTML or save <code>@2x</code> PNGs.
    </td>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/customFields.png" width="100%" alt="Repo Custom Fields compact popup attaching clickable website link and copyable install command to a repository" />
      <br />
      <strong>Repo Custom Fields</strong> — Turn starred repos into your personal handbook by attaching doc links, copyable install commands, and Markdown notes.
    </td>
  </tr>
</table>

**Trust model & docs:** Local plugins are **Electron desktop only** (browser and Docker frontend builds do not include the plugin host). Installed plugins stay disabled until you explicitly grant their Manifest permissions. Worker plugins run as isolated Node.js processes (**not a security sandbox**); page plugins render inside a restricted iframe. Enable via **Settings → Advanced → Extensions → Plugin Management**.

- [Plugin Usage Guide (Wiki)](https://github.com/AmintaCCCP/GithubStarsManager/wiki/Plugin-Usage-EN) — install, enable, permissions, and where plugin actions appear
- [Plugin Development Guide (Wiki)](https://github.com/AmintaCCCP/GithubStarsManager/wiki/Plugin-Development-EN) — Manifest format, Worker API, page bridge, and platform limits
- [Plugin V1 Development Reference](docs/plugins/v1-development.md) — in-repo V1.4–V1.6 technical spec & API reference
- Examples: [`examples/plugins/`](examples/plugins/)

---

## Quick Start

### Desktop Client (Recommended)

No Node.js or CORS setup required — download the slimmed (~100 MB asar-packed) native installer for **macOS, Windows (native `x64` & `arm64` NSIS installers), or Linux**:

- **[Download Latest Release](https://github.com/AmintaCCCP/GithubStarsManager/releases)**
- Includes **auto-launch**, **minimize-to-tray** (with 11-language tray menu, Quick Search entry & Restart App), **multi-monitor window geometry & maximized state persistence** (`window-state.json`, 300 ms debounce & workArea clamping), **system-wide global quick-search hotkey** (`CommandOrControl+Shift+K`, recordable in General settings with automatic conflict rollback), **4-button browser Bookmarklet wizard**, **opt-in window-focus clipboard link detection**, **auto-update toggle** with per-version "Don't remind me", **built-in Local Workspace** (`builtin.local-workspace` Git scan + IDE/Terminal launch), **crash recovery page** (reload, safe-mode launch without plugins, diagnostic log export), **active-download quit confirmation**, **theme-aware window background**, local **MCP server**, and **Plugin Marketplace**.
- **Custom URL Scheme (`github-stars-manager://` — 5 Actions):** Trigger desktop actions from browser Bookmarklets, Raycast, or shell scripts:
  - Single repository (`add-repo`, aliases `add` / `add-repository` / `repo` / `star`): `github-stars-manager://add-repo?repo=owner/repo&star=true` (`star=true` stars silently; `star=false` wakes the preview dialog; accepts `repo` / `url` / `repository`).
  - Article / bulk preview (`batch-star`, aliases `import-text` / `import-article` / `article` / `batch` / `import`): `github-stars-manager://batch-star?content=<text>&encoding=plain|base64|base64url` (accepts `content` / `text` / `body` / `markdown` / `article` and wakes the batch preview dialog).
  - Save snippet / import Gist (`save-snippet`, aliases `snippet` / `gist` / `save-gist`): `github-stars-manager://save-snippet?content=<code>&title=<title>&filename=<name>` or `?url=https://gist.github.com/...` (wakes `QuickSnippetSaveDialog`, up to `1 MiB`).
  - Watch release (`watch-release`, aliases `release` / `subscribe-release`): `github-stars-manager://watch-release?repo=owner/repo` (silently subscribes to the repo's releases without stealing focus).
  - Open repository (`open-repo`, aliases `open` / `view-repo`): `github-stars-manager://open-repo?repo=owner/repo` (wakes the window and opens the repo detail view).
- **macOS Gatekeeper:** The DMG ships with a built-in **Fix Damaged App** helper if macOS flags the unsigned app on first launch.

### Docker Self-Host

Pre-built images are published to GHCR — no local build required. Existing Docker users should keep using the unchanged two-service Compose deployment:

```bash
docker pull ghcr.io/amintacccp/github-stars-manager-server:latest
docker pull ghcr.io/amintacccp/github-stars-manager-frontend:latest
docker-compose up -d
```

Frontend runs on port `8080`, backend on port `3000`, with data persisted in a Docker volume. This split deployment remains the recommended choice when you want to version, operate, or scale frontend and backend independently.

An **optional single-container full-stack image** (`ghcr.io/amintacccp/github-stars-manager-fullstack`) is also available if you prefer one container, one tag, and one volume serving the web UI, `/api`, and MCP endpoints from one origin. Set `API_SECRET` in a root `.env` file first — the full-stack Compose file refuses to start an unauthenticated deployment:

```bash
API_SECRET=replace-with-a-long-random-secret
docker compose -f docker-compose.fullstack.yml up -d
```

The canonical image role names are `-frontend`, `-backend`, and `-fullstack`; the existing `-server` backend image remains a compatibility alias for current deployments. Formal `vX.Y.Z` Docker tags match the root `package.json` version (`0.9.7`), while `latest` and `sha-*` are development and traceability tags.

> [!NOTE]
> If the GHCR package is private, run `docker login ghcr.io` first using a [GitHub PAT](https://github.com/settings/tokens) with `read:packages` scope.

See [DOCKER.md](DOCKER.md) and the [single-container full-stack guide](DOCKER.md#optional-single-container-full-stack-deployment) for migration, backup, and rollback instructions.

**Web & Docker Lightweight Hash URL Routing:** Bookmark or share specific workspace views directly using `#/repos`, `#/gists`, `#/releases`, `#/forks`, `#/discovery`, and `#/settings` — with optional `category` and `tab` query parameters (e.g. `#/repos?category=ai-ml`, `#/settings?tab=vectorSearch`) and browser back/forward history support.

### Optional Backend Server

The web app works purely in the browser (`localStorage`), or you can connect the optional **Express + SQLite** backend for:

- **Cross-device sync** & **per-profile multi-account isolation**
- **CORS-free API proxying** for AI providers and WebDAV
- **Encrypted token storage** (API keys never exposed to the browser network tab)
- **Network proxy forwarding** (HTTP/SOCKS5) and **aria2 RPC download proxying**
- **Scheduled Release Monitor polling, Periodic Digest & local-first Webhooks** (`/api/release-monitor/*` — config read/write, status, manual run-now, Webhook test, and Daily/Weekly Periodic Digest delivery with CVE/GHSA & breaking-change extraction) that keep running even when no browser tab is open
- **Scheduled read-only Fork Monitor** (`/api/fork-monitor/*` — config read/write, status, and manual run-now) for background upstream diff checks without mutating remote branches
- **Backend-restore login** ("Already have backend data" on the login screen)

To pin versions or customize secrets with split Compose, create a `.env` file:

```bash
API_SECRET=your-secret
ENCRYPTION_KEY=your-key
BACKEND_IMAGE_TAG=0.9.7   # pin backend image version (default: latest)
FRONTEND_IMAGE_TAG=0.9.7  # pin frontend image version (default: latest)
```

<details>
<summary>Backend-only <code>docker run</code> &amp; manual Node.js setup</summary>

**Backend only (`docker run`):**

```bash
# Basic — auto-generated API secret stored in /app/data/.api-secret, port 3000
docker run -d --name github-stars-backend \
  -v github-stars-data:/app/data \
  -p 3000:3000 \
  ghcr.io/amintacccp/github-stars-manager-server:latest

# With explicit secret and encryption key
docker run -d --name github-stars-backend \
  -v github-stars-data:/app/data \
  -p 3000:3000 \
  -e API_SECRET="your-secret" \
  -e ENCRYPTION_KEY="your-key" \
  ghcr.io/amintacccp/github-stars-manager-server:latest
```

**Manual setup (requires Node.js 26 LTS, `>=26 <27`):**

```bash
cd server
npm install
npm run dev
```

</details>

> [!IMPORTANT]
> **Upgrading an existing deployment (Security Hardening):** The backend no longer runs with authentication disabled when `API_SECRET` is unset.
>
> 1. On first start, the backend generates a secure random secret and writes it to `data/.api-secret` inside the data volume — **the secret value is never printed to logs**. Retrieve it once via:
>    - Compose: `docker compose exec backend cat /app/data/.api-secret`
>    - Standalone container: `docker exec <backend-container> cat /app/data/.api-secret`
>    - Or read the file directly from the volume, or set `API_SECRET` explicitly in the server environment.
> 2. Enter this secret once as the **API Secret** in the web UI (login screen or **Settings → Advanced → WebDAV & Backend → Backend**). Existing encrypted data is unaffected.
> 3. Optionally pin `API_SECRET` in `.env` (an explicit env var always takes precedence). For zero-config local development only, set `ALLOW_INSECURE_NO_AUTH=1` (`npm run dev` sets this for you).
> 4. **Back up `data/.encryption-key`:** if you rely on the auto-generated key, it lives on the same volume as your encrypted database — losing the volume makes stored secrets (GitHub token, AI keys, WebDAV passwords) unrecoverable.

**Connecting frontend to backend:**

1. Open **Settings → Advanced → WebDAV & Backend → Backend** (or choose **Already have backend data** on the login screen).
2. Enter the backend URL and **API Secret** (from `data/.api-secret` or your explicit `API_SECRET`).
3. Click **Test Connection** and use **Sync to Backend** / **Sync from Backend** (per-device request routing can be set to `auto`, `backend`, or `browser`).

<details>
<summary>Backend Environment Variables</summary>

| Variable                        | Required | Description                                                                                                                                                                                                                                                                                    |
| ------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `API_SECRET`                    | No       | Bearer token for `/api` authentication. If unset, a random secret is generated on first start and persisted to `data/.api-secret`; all `/api` requests require it as a Bearer token.                                                                                                           |
| `ALLOW_INSECURE_NO_AUTH`        | No       | Set to `1` or `true` to restore legacy zero-config dev mode when `API_SECRET` is unset (`/api` accepts unauthenticated requests and logs a loud warning). **Never enable on a publicly reachable deployment.**                                                                                 |
| `ENCRYPTION_KEY`                | No       | AES-256 key for encrypting stored secrets. Auto-generated to `data/.encryption-key` if unset.                                                                                                                                                                                                  |
| `PORT`                          | No       | Server port (default: `3000`).                                                                                                                                                                                                                                                                 |
| `CSP_CONNECT_SRC`               | No       | Comma-separated extra origins appended to the `connect-src` CSP directive for custom AI provider or vector-search worker endpoints called directly from the browser (e.g. `https://ai.example.com,https://worker.example.org`).                                                                |
| `CSP_UPGRADE_INSECURE_REQUESTS` | No       | Defaults to on (`upgrade-insecure-requests`). Set to `false` when serving the full-stack image over plain HTTP (e.g. `http://<lan-ip>:3000`); otherwise browsers rewrite the SPA's own assets to `https://` and the page stays blank. Only disable for HTTP deployments not placed behind TLS. |

</details>

### Run from Source & Static Hosting

> **Prerequisite:** **Node.js 26 LTS** (`>=26 <27`, enforced in `package.json` and `server/package.json`).

```bash
git clone https://github.com/AmintaCCCP/GithubStarsManager.git
cd GithubStarsManager
npm install
npm run dev
```

> [!TIP]
> Under `npm run dev`, direct browser calls to some AI providers or WebDAV servers may hit CORS limits. Use the Desktop client, Docker deployment, or run the local backend (`cd server && npm run dev`) to proxy requests cleanly.

The production build (`npm run build` → `dist/`) is a static site that deploys directly to **Netlify**, **Vercel**, **GitHub Pages** (`gh-pages`), **Cloudflare Pages**, or any static HTTP server (nginx, Caddy).

---

## Integrations

### AI Service Configuration

Configure one or more providers in **Settings → Settings → AI & Search → AI Config** and test connections before saving:

- **OpenAI** (GPT-4o / GPT-4 / o-series) · **Anthropic** (Claude) · **Ollama** (local models, no API key) · **Any OpenAI-compatible API** (DeepSeek, OpenRouter, SiliconFlow, self-hosted endpoints)
- Tune batch analysis **concurrency (1–10)**, **reasoning effort**, **function calling**, custom system prompts, Q&A retrieval budgets, and your **README translation engine**.

### Vector Semantic Search

High-precision natural-language search and **Find similar repositories** powered by [Cloudflare Vectorize](https://developers.cloudflare.com/vectorize/). Your client generates embeddings via your chosen provider, while a minimal Cloudflare Worker proxies vector upsert/query/delete operations.

#### One-Click Interactive Deployment Wizard (Recommended)

Deploy the Vectorize Worker without touching the Cloudflare web dashboard — the interactive TUI in [`cloudflare-worker/`](cloudflare-worker/README.md) guides every step via Wrangler CLI:

```bash
# From the repository root
npm run deploy:vector

# Or inside cloudflare-worker/
cd cloudflare-worker
./deploy.sh                  # macOS / Linux (or: node deploy.mjs)
.\deploy.ps1                 # Windows PowerShell (or double-click deploy.bat)
npm run deploy:interactive   # Cross-platform NPM script
```

**Why use the wizard:**

- **Zero dashboard clicking** — automates index probing, `AUTH_TOKEN` secret injection, and Worker deployment end-to-end.
- **Preserves existing index & data** — keeps your existing Vectorize index and vectors intact across updates with no re-indexing required.
- **Saved local config for one-click redeploy** — stores parameters locally in `.deploy-config.json` so future updates redeploy in one step.
- **Automatic post-deploy verification** — tests connectivity right after deployment and prints a copy-ready Worker URL and auth token card.

See [cloudflare-worker/README.md](cloudflare-worker/README.md) for full wizard details and manual step-by-step instructions.

#### Search Capabilities & Embedding Providers

- **Guided setup & live probing:** Configure in **Settings → Settings → AI & Search → Vector Search** with **live dimension probing**, a **pre-flight readiness checklist**, and a **unified save bar**.
- **Flexible indexing:** Index repo descriptions or full READMEs, run **Incremental Index** updates, and **auto-detect** vector dimensions.
- **No-reindex reranking:** Enable SiliconFlow `BAAI/bge-reranker-v2-m3` or LLM reranking anytime without rebuilding your vector index.
- **Automatic fallback:** When Vector Search is disabled or unreachable, AI Search falls back to the 3-stage keyword + lexical + LLM pipeline.
- **Find similar repositories:** Click **Find similar** on any repo card to open a ranked semantic neighborhood excluding the anchor repo.

| Embedding Provider | Example Models                           | Dimensions           |
| ------------------ | ---------------------------------------- | -------------------- |
| OpenAI             | `text-embedding-3-small` / `large`       | 1536 / 3072          |
| Gemini             | `text-embedding-004`                     | 768                  |
| Cohere             | `embed-multilingual-v3.0`                | 1024                 |
| Ollama (local)     | `nomic-embed-text` / `bge-m3`            | 768 / 1024           |
| SiliconFlow        | `BAAI/bge-large-zh-v1.5` / `BAAI/bge-m3` | 1024                 |
| OpenAI-compatible  | Custom model                             | Custom / Auto-detect |

> [!WARNING]
> Changing the embedding model requires clicking **Rebuild Index** — different models produce incompatible vector dimensions.

<p align="center">
  <img src="assets/readme/screenshots/vectorize.png" width="88%" alt="Vector Search settings under AI &amp; Search with Index Management placed directly below the Enable Vector Search toggle and above Embedding Model and Worker configuration" />
</p>

### MCP Server

Give coding agents (**Claude Code**, **Cursor**, etc.) direct read-only access to your AI-enriched stars via the [Model Context Protocol](https://modelcontextprotocol.io/) — zero extra install required.

- **Streamable HTTP** (preferred): `POST /mcp` on the backend/Docker origin, or `http://127.0.0.1:3927/mcp` in Electron desktop mode.
- **Legacy SSE:** `/mcp/sse` + `/mcp/sse/messages` (backend) or `/sse` + `/messages` (desktop) for older clients.
- **Stable Bearer auth:** Uses a dedicated `gsm_mcp_...` token generated on first enable and persisted across restarts until reset (**separate** from `API_SECRET`).
- **Multi-account profile targeting:** Scope requests to a specific account profile via `X-GSM-Profile` header or `?profile=<id>`.
- **Desktop & pure-SPA notes:** Electron binds loopback (`127.0.0.1`) only (port configurable, default `3927`). Pure browser mode without a backend hides the MCP settings page.

Enable in **Settings → Advanced → Extensions → MCP Server** and copy the ready-made JSON config straight into your agent.

```mermaid
flowchart LR
  Agent["Coding Agent\n(Claude Code / Cursor)"]
  MCP["MCP Endpoint\nPOST /mcp · /mcp/sse · /sse\nBearer gsm_mcp_..."]
  LocalDB["Local Snapshot (WeakMap Index) /\nSQLite (json_each + Revision Cache)"]
  VecCheck{"Vector Search\nEnabled?"}
  Worker["Cloudflare Vectorize\nWorker + Embeddings\n(Gemini x-goog-api-key header)"]
  HideVec["Hide gsm_vector_search &\ngsm_find_similar_repos\n(Client uses gsm_search_repos etc.)"]
  Result["Ranked Repos &\nDeterministic Evidence"]

  Agent --> MCP
  MCP --> LocalDB
  MCP --> VecCheck
  VecCheck -- "Yes" --> Worker --> Result
  VecCheck -- "No / Offline" --> HideVec --> LocalDB
  LocalDB --> Result
```

> [!NOTE]
> When Vector Search is disabled or unconfigured, MCP servers (both Backend and Electron Desktop) hide the conditional vector tools (`gsm_find_similar_repos` and `gsm_vector_search`) so clients fall back to local retrieval tools such as `gsm_search_repos`, `gsm_get_repo_evidence`, and `gsm_stats`. The **3-stage vector-free AI search fallback** applies only to the in-app frontend search bar. Backend MCP pushes `tags`/`platforms` filtering down to SQLite `json_each` with a `sync_revisions`-keyed `WeakMap` `getStats` cache, Desktop MCP caches snapshot indexes in a `WeakMap`, and Gemini Embedding calls pass keys via the `x-goog-api-key` header with redacted error URLs.

<p align="center">
  <img src="assets/readme/screenshots/mcp.png" width="88%" alt="MCP Server settings running locally on 127.0.0.1:3927 with persistent Bearer token, Streamable HTTP and SSE endpoints, and copyable Agent JSON config" />
</p>

<details>
<summary>Exposed MCP Tools (10 Read-Only Tools &amp; Query Semantics)</summary>

| Tool                         | Description                                                                                                                  |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `gsm_status`                 | Server status: repo count, vector availability, version, `availableTools`, and `conditionalTools`                            |
| `gsm_search_repos`           | Keyword search with filters (`languages`, `tags`, `platforms`, `licenses`, `category`, stars) and pagination                 |
| `gsm_get_repo`               | Fetch one repo by numeric ID or `owner/repo` with AI-enriched fields                                                         |
| `gsm_get_repos`              | Batch-fetch up to 50 repos in input order; preserves duplicates and reports partial `not_found` entries                      |
| `gsm_get_repo_evidence`      | Deterministic local repo + cached release evidence with `evidenceFreshness`; missing values stay `null`                      |
| `gsm_list_categories`        | List custom categories                                                                                                       |
| `gsm_list_repos_by_category` | List repos in a category with pagination                                                                                     |
| `gsm_stats`                  | Aggregate stats across languages, AI analysis status, and tags                                                               |
| `gsm_find_similar_repos`     | Find similar starred repos using the existing vector index (excludes source repo; listed only when Vector Search is enabled) |
| `gsm_vector_search`          | Semantic vector search (listed only when Vector Search is configured and enabled)                                            |

**Semantics notes:**

- `gsm_vector_search` accepts optional `languages`, `tags`, `platforms`, `licenses`, `category`, `minStars`, `maxStars`, `isAnalyzed`, and `isSubscribed` filters. When filters are supplied, the Worker returns at most 50 semantic candidates and GithubStarsManager filters locally before truncating to `topK` (not an exact filtered `topK` over the entire corpus). Unfiltered behavior is unchanged.
- `gsm_status` returns `availableTools` (registered for the current config) and `conditionalTools` (the vector-gated tools regardless of current availability).
- `gsm_get_repo_evidence` reads only the local repository database and cached releases, never triggers unbounded GitHub fan-out, and does not infer missing fields or return adoption decisions. `evidenceFreshness` derives from stored repo `updated_at`, analysis timestamps, and cached release `published_at` (unsaved sync timestamps stay `null`).

</details>

### Network Proxy, Remote Download (aria2) & Diagnostic Logs

- **HTTP / SOCKS5 Proxy:** Full HTTP CONNECT and RFC 1929 SOCKS5 auth with protocol-level handshake testing and AES-256-GCM encrypted password storage (Desktop or Backend mode).
- **Desktop Built-In Streaming Downloader & Custom Download Dir:** On Electron desktop, click any Release asset row to stream directly to disk (`.part` atomic rename) with live progress, cancel/retry, and reveal-in-folder controls in the top-right downloads popover; customize or reset the Release download directory in **Settings → Advanced → Network** (auto-falls back to the system default folder if unwritable).
- **aria2 JSON-RPC Remote Download:** Start `aria2c --enable-rpc --rpc-listen-port=6800`, configure host/port/secret in **Settings → Advanced → Network**, and queue release assets straight to aria2 (works in both backend-proxied and direct browser→aria2 modes, with structured RPC error diagnostics). Note: stored aria2 RPC secrets are only reused when the target host and port remain unchanged — if you change the aria2 host or port, re-enter the RPC Secret.
- **Diagnostic Logs:** Inspect unified frontend/backend logs in **Settings → Advanced → Diagnostics**, switch to the **structured JSON** tab, toggle debug capture, clear logs by scope, and export auto-redacted diagnostic bundles for bug reports.

<p align="center">
  <img src="assets/readme/screenshots/network.png" width="88%" alt="Network settings showing HTTP and SOCKS5 proxy configuration, aria2 JSON-RPC remote download settings, and desktop Release download directory controls" />
</p>

### GitHub Lists Sync, Secret Gist Cloud Sync, Third-Party Migration & WebDAV Backup

- **GitHub Lists Bidirectional Sync** (**Settings → Settings → Sync & Backup → GitHub Sync**):
  - **Pull (GitHub → app):** Switch sync scope to **Starred repos & lists** (persistent) to fetch native [GitHub Lists](https://github.com/features/lists) via GraphQL, apply list names as tags, and map unlocked repos to matching categories with **auto-lock**.
  - **Selective Push (app → GitHub):** Push all or **selected** local categories back as private GitHub Lists with pre-validation against GitHub's 32-list and 32-character limits while preserving memberships in unmanaged lists.
- **GitHub Secret Gist Zero-Server Cloud Sync** (**Settings → Settings → Sync & Backup → Backup & Export**): Sync settings, subscriptions, personal repo annotations, and AI analysis across devices using your own private GitHub Secret Gist — no self-hosted server required. Uses a **1+3 multi-module layout** (`00-Manifest`, `01-Settings & Subscriptions`, `02-Repo Annotations`, `03-AI Analysis`) excluding re-fetchable caches, auto-gzips modules >64 KB and shards >700 KB, supports optional **memory-only passphrase AES-GCM encryption** (PBKDF2 210,000 iterations), enforces Secret/owner-only validation, protects new devices with a **`requiresInitialPull` lock** and conflict detection, and offers atomic restore preview with **`keepWebdavConfig`**.
- **WebDAV v2.0 Atomic Backup & Dual-Pane Snapshot Picker** (**Settings → Advanced → WebDAV & Backend → WebDAV** / **Settings → Settings → Sync & Backup → Backup & Export**): Back up and restore via Jianguoyun, Nextcloud, ownCloud, or any standard WebDAV server — with auto-backup, **UTC ISO backup filenames** (`github-stars-backup-YYYY-MM-DDTHH-mm-ssZ.json`), a dual-pane **Snapshot Picker Modal** showing `v2.0` schema badge, **entity counts** (repos / releases / AI configs / categories & tags), **credential redaction notice**, and a **`Keep current WebDAV connection`** switch so restoring an older snapshot never drops your active WebDAV credentials, plus custom `User-Agent` and cross-profile conflict protection.
- **Full JSON Backup (with Offline Snippets) & 6-Format Third-Party Migration:** Local JSON export/import preserves `localSnippets`, `gistFolders`, and `snippetFolderMap` across Replace/Merge/Reset modes; migrate existing star metadata losslessly from **Browser Bookmarks HTML, Astral JSON, OhMyStar / Starcat JSON, Starfolio / GitHub Stars JSON, Awesome Markdown, or CSV** with interactive diff preview and **20-batch undo**; export filtered stars to **CSV**, **Markdown**, or **Obsidian** in one click. See the full [Migration & Backup Guide](docs/migration-and-backup.md).

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/gist-cloud-sync.png" width="100%" alt="GitHub Secret Gist zero-server multi-module cloud sync card in Backup and Export settings showing 1+3 module status, optional passphrase encryption, and push/pull controls" />
      <br />
      <strong>GitHub Secret Gist Cloud Sync</strong> — Zero-server 1+3 multi-module sync with auto-gzip/sharding, optional PBKDF2 AES-GCM encryption, and <code>requiresInitialPull</code> safety lock.
    </td>
    <td width="50%" valign="top">
      <img src="assets/readme/screenshots/backup-snapshot.png" width="100%" alt="Dual-pane WebDAV v2.0 backup snapshot picker modal showing UTC ISO snapshots, v2.0 schema badge, entity counts, credential redaction notice, and Keep current WebDAV connection switch" />
      <br />
      <strong>WebDAV v2.0 Dual-Pane Snapshot Picker</strong> — Inspect entity counts and redaction status before atomic restore, with <code>Keep current WebDAV connection</code> enabled by default.
    </td>
  </tr>
</table>

---

## Interface Languages

The UI ships natively in **11 languages** (including full **RTL layout support** for Arabic):

`简体中文` · `English` · `日本語` · `Español` · `Português (Brasil)` · `Русский` · `繁體中文` · `Français` · `Deutsch` · `한국어` · `العربية`

- Auto-detects your browser/OS language on first launch; switch anytime in **Settings → Settings → General** or on the login screen (the 11-language desktop tray menu follows too).
- Built-in AI prompts (repo summaries & tags, Gist summaries, Release changelog digests, Repository Q&A) and built-in categories follow the selected UI language automatically.
- Missing keys gracefully fall back to English. Translation improvements via PR are always welcome in [`src/locales`](src/locales).

---

## Architecture & Tech Stack

```mermaid
flowchart TB
  subgraph Clients["Clients"]
    Desktop["Electron Desktop App\n(Tray · Deep Links · Plugin Host)"]
    Web["Web SPA\n(React 19 · Zustand · IndexedDB)"]
  end

  subgraph OptionalServer["Optional Self-Hosted Services"]
    Backend["Express 5 + SQLite Backend\n(/api · Proxy · Encrypted Secrets)"]
    Worker["Cloudflare Vectorize Worker\n(Semantic Index)"]
  end

  subgraph External["External Integrations"]
    GitHub["GitHub REST & GraphQL API"]
    AI["Multi-Model AI Providers\n(OpenAI / Anthropic / Ollama)"]
    WebDAV["WebDAV Storage\n(UTC ISO Snapshots)"]
    MCPClient["MCP Clients\n(Claude Code / Cursor)"]
  end

  Desktop --> GitHub
  Desktop --> AI
  Desktop --> WebDAV
  Desktop --> Worker
  Web --> GitHub
  Web --> Backend
  Backend --> GitHub
  Backend --> AI
  Backend --> WebDAV
  MCPClient --> Desktop
  MCPClient --> Backend
```

- **Frontend:** React 19 · TypeScript · Tailwind CSS 4 · Radix UI (shadcn/ui) · Zustand 5 · Lucide React · Vite 8
- **Desktop:** Electron 45
- **Optional Backend:** Express 5 · better-sqlite3 13 · SQLite
- **Optional Cloud Semantic Index:** Cloudflare Workers + Cloudflare Vectorize

### Developer Documentation

- [System Architecture](docs/architecture.md) — high-level modules, runtime boundaries, plugin permission tiers, and data flows
- [Backend API & Sync](docs/backend-api-and-sync.md) — Express `/api` endpoints, encryption, profile isolation, server Periodic Digest, and sync protocol
- [Desktop Architecture](docs/desktop-architecture.md) — Electron main/preload bridges, multi-monitor `window-state.json`, 5-action URL Scheme, clipboard link detection, 4-state download integrity & history, crash recovery, Fork Monitor 3-mode scheduling, Local Workspace, and plugin host
- [Migration & Backup Guide](docs/migration-and-backup.md) — GitHub Secret Gist zero-server multi-module cloud sync, WebDAV v2.0 atomic restore, full JSON backup (with offline snippets), 6-format third-party migration wizard, 20-batch undo, and Obsidian/CSV/Markdown exports
- [Power-User Workflows](docs/power-user-workflows.md) — Local Auto-Rules, 2D Star Relation Graph, Local Workspace IDE/Terminal launch, 5-action URL Scheme & Bookmarklets, Release risk/Periodic Digest, Offline Snippets & 6-level folders, Command Palette, and workflow fault-tolerance guardrails
- [CI & Testing Guide](docs/ci-and-testing.md) — local verification gates, Vitest/Node tests, and release hygiene
- [ADR 0001: Frontend Layering](docs/adr/0001-frontend-layering.md) — component, hook, feature, and service boundary rules
- [Discovery Feed Format](docs/discovery-feed-format.md) — schema for custom RSS/Atom/JSON discovery feeds
- [Plugin V1 Development Reference](docs/plugins/v1-development.md) — V1.4–V1.6 Manifest spec, 3-tier permission risk model, `MigrationProviderRegistry`, `builtin.local-workspace`, Worker API, and Page Bridge

---

## Community, Notes & License

**Who it's for:** Developers juggling hundreds or thousands of starred repos, teams tracking releases systematically, and anyone using AI coding agents who wants their curated GitHub library searchable via MCP.

**Good to know:**

1. Without the optional backend or desktop client, web deployments store data in browser `localStorage` — back up regularly via WebDAV or JSON export.
2. Full transparency from the author: I can't write code — this app is built entirely with AI, originally for my own workflow. If you request a feature or hit a bug, I'll happily try to get it done, though success depends on the AI pulling it off. 😹

**Contributing:** Fork the repo, create a branch (`git checkout -b feature/AmazingFeature`), commit your changes, push, and open a Pull Request. See [AGENTS.md](AGENTS.md) for Node.js 26 LTS setup and local CI quality gates — commits automatically run **Husky** + **`lint-staged`** (Prettier formatting and zero-warning ESLint) before reaching CI. Found a bug or idea? Open an [Issue](https://github.com/AmintaCCCP/GithubStarsManager/issues).

**License:** MIT — see [LICENSE](LICENSE). If GithubStarsManager saves you time, consider giving it a ⭐!

### StarMapper

<a href="https://starmapper.bruniaux.com/AmintaCCCP/GithubStarsManager?utm_source=map-embed&utm_medium=readme&utm_campaign=stargazer-map">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://starmapper.bruniaux.com/api/map-image/AmintaCCCP/GithubStarsManager?theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://starmapper.bruniaux.com/api/map-image/AmintaCCCP/GithubStarsManager?theme=light" />
    <img alt="StarMapper" src="https://starmapper.bruniaux.com/api/map-image/AmintaCCCP/GithubStarsManager" />
  </picture>
</a>

### Star History

<a href="https://github.com/AmintaCCCP/GithubStarsManager">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://starfolio.aminta.top/star-history/githubstarsmanager?theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://starfolio.aminta.top/star-history/githubstarsmanager?theme=light" />
    <img alt="Star history chart" src="https://starfolio.aminta.top/star-history/githubstarsmanager?theme=light" />
  </picture>
</a>
