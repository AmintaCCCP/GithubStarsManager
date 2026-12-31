# UI preview

`.github/workflows/ui-preview-build.yml` and `.github/workflows/ui-preview.yml`
show reviewers what a pull request does to the UI. When a pull request touches
UI-relevant paths (or is manually triggered via `ui-preview.yml`'s
`workflow_dispatch`), the two-workflow pipeline:

1. **detect** decides whether the commit has UI adjustments and maps them to
   the exact affected pages.
   - Non-UI paths (tests, docs, backend services, store persistence, types,
     non-UI utilities, and tooling configs such as `tsconfig.json`) are ignored.
     If no UI adjustments exist, `ui` is set to `false` and subsequent jobs are skipped.
   - On `synchronize` (new push), `detect` inspects the commit/push diff so
     commits that don't adjust the UI don't trigger unnecessary runs.
   - Changed files are mapped to the affected scenes with page granularity:
     - each Settings panel component maps to its own Settings tab scene
       (`settings-general`, `settings-appearance`, `settings-plugins`, … — one
       scene per tab, 15 in total);
     - example plugin UI/manifest changes map to that plugin only
       (`plugin:<slug>`, expanded by shoot.mjs into one screenshot per
       contributed page); plugin host code (`src/plugins/`,
       `src/features/plugins/`) maps to the Plugins settings tab plus the
       repository list where plugin actions render;
     - changed locale files are content-diffed between base and head: only the
       top-level keys that actually changed are mapped, so a string addition
       for one panel no longer shoots every view. Keys that cannot be placed
       fall back conservatively to their namespace's scope;
     - i18n module wiring (`src/i18n/*.ts`) is content-diffed too: the two
       versions' web projections — the in-order sequence of lines that are
       not desktop-bridge syntax — must be identical for the diff to count as
       web-inert. Bridge syntax means `desktopBridge`/`electronProxy`
       imports, bridge call statements with side-effect-free arguments, the
       `isSupported()` guard (transparent only when it wraps nothing but
       bridge statements, with boundaries derived from a brace scan that
       skips comments, string/template literals and regex literals), and
       bare braces. The web bundle's `desktopBridge` no-ops
       every method outside Electron, so such a diff renders nothing (a
       desktop-only tray/language sync change shoots nothing instead of every
       page). Any other wiring change still triggers all scenes, because
       boot-time language resolution could re-render anything;
     - changes to top-bar / header chrome (`Header.tsx`,
       `WorkspacePageHeader.tsx`) map only to the single representative scene
       `repositories-light` rather than expanding to every view and settings tab;
     - changes to global elements (`App.tsx`, shared UI primitives under
       `src/components/ui/`, `src/lib/utils.ts`, theme tokens, or
       styling/bundling configs like `src/styles/theme.css`, `postcss.config.js`,
       and `vite.config.ts`) trigger all view + settings scenes. Plugin pages
       are standalone documents and are only shot when their own files changed;
     - store slices / state containers are "deferred": when components change
       in the same PR the components decide the scenes; a state-only diff
       falls back to all scenes. The same policy governs conditional overlays
       (update dialogs/banners, dialog shells, error boundaries, hover
       tooltips, scroll affordances, markdown renderers) — they render only on
       runtime state the demo never provides, so a default-page screenshot
       would show no difference. Settings feature hooks are deferred too: a
       hook follows the panel that invokes it.
     - the login page has its own scene (`login`, seeded logged out); it
       renders instead of the app shell, so global chrome changes do not
       reach it and it is only shot when login-specific files change. Because
       `GitHubTokenPermissions` reads the `login` namespace in both hosts,
       `login.json` changes also map to the settings token-guide dialog and
       both interaction variants.
2. **build** (in `ui-preview-build.yml`, on `pull_request` with read-only
   `contents: read` permissions) checks out the PR and builds it with
   `npx vite build`; the static bundle (`ui-preview-dist`) and PR metadata
   (`ui-preview-meta`, containing PR number, head SHA, and scenes) are uploaded
   as artifacts. **shoot** (in `ui-preview.yml`, on `workflow_run`) then runs on
   a clean runner with zero PR code: after validating `ui-preview-meta` against
   the GitHub API and the triggering `workflow_run` head commit, it serves the
   downloaded bundle and runs `shoot.mjs` with `--only <scenes>` — Playwright
   loads only the affected scenes in fresh browser contexts seeded with demo
   data from `fixtures/demo-state.json` and takes 2x screenshots. If `detect`
   returned `ui=false` on a non-UI PR, `ui-preview-meta` is not uploaded and
   `workflow_run` skips shooting cleanly.
3. **publish** pushes the screenshots to the `ui-previews` branch under
   `pr-<n>/<sha>/` and upserts a single PR comment (located by the
   `<!-- ui-preview:begin -->` marker) embedding them. New commits replace the
   screenshots and refresh the same comment; a failed run updates the comment
   with a failure notice instead.

Every new commit that touches the UI re-runs only for the affected pages,
keeping comments concise and CI fast.

## Scenes

`shoot.mjs` renders one browser context per scene from the same base fixture,
overriding persisted store fields (`currentView`, `themeMode`, …). Every app
view has a scene, every Settings tab has its own scene (navigated via the
`gsm:pending-settings-tab` sessionStorage key the panel reads on mount), and
every example plugin page can be shot through the `plugin:<slug>` spec, which
shoot.mjs resolves against the plugin manifest in the built bundle:

```js
const VIEW_SCENES = [
  { name: 'repositories-light', currentView: 'repositories', themeMode: 'light' },
  { name: 'repositories-dark', currentView: 'repositories', themeMode: 'dark' },
  { name: 'gists', currentView: 'gists', themeMode: 'light' },
  { name: 'releases', currentView: 'releases', themeMode: 'light' },
  { name: 'forks', currentView: 'forks', themeMode: 'light' },
  {
    name: 'discovery',
    currentView: 'subscription',
    themeMode: 'light',
    selectedDiscoveryChannel: 'trending',
    settleMs: 4000,
  },
];
// Settings scenes are generated from SETTINGS_TABS in detect.mjs: one scene
// per tab (settings-general, settings-appearance, …, settings-mcp). The
// Electron-only tabs (network, plugins, mcp) render behind a minimal
// window.electronAPI stub whose plugin registry is built from the manifests
// in the served bundle (dist/plugins/index.json, emitted by the build job).
```

### Interaction variants

Some changed UI is invisible in a default render: dialogs and sheets are
closed, tabs sit on their default selection. `SCENE_VARIANTS` in detect.mjs
names such states as extra scene specs (`<scene>-<name>`); `COMPONENT_VARIANTS`
maps the components that render only inside those states to their specs, and
`VARIANT_ACTIONS` in shoot.mjs holds the open recipe (one or more clicks, a
readiness wait). After the base scene's screenshot, shoot.mjs applies the
recipe in the same browser context and takes one more shot. Variants never
trigger through `global` expansion, and a variant that cannot reach its state
is skipped with a warning while the base screenshot still publishes.

Covered states (the click target is resolved from the built bundle's zh locale
where possible, so renamed strings keep working):

| Variant spec                          | State                                                    |
| ------------------------------------- | -------------------------------------------------------- |
| `settings-general-token-guide`        | Token-guide dialog (General tab)                         |
| `login-token-finegrained`             | Token permissions' fine-grained tab (login)              |
| `settings-plugins-marketplace`        | Plugin marketplace dialog                                |
| `settings-plugins-sources`            | Plugin sources dialog (chained on the open marketplace)  |
| `settings-plugins-icon-picker`        | Plugin icon picker (first installed plugin)              |
| `settings-star-sync-push-modal`       | Push-categories modal                                    |
| `settings-ai-config-form`             | AI provider add/edit form                                |
| `settings-webdav-config-form`         | WebDAV add/edit form                                     |
| `settings-vector-search-deploy-guide` | Deploy guide expanded + manual tab                       |
| `repositories-edit-modal`             | Edit-repository modal (first card)                       |
| `repositories-release-sheet`          | Release sheet (first card)                               |
| `repositories-release-sheet-notes`    | Release sheet's notes tab                                |
| `repositories-release-sheet-health`   | Release sheet's health overview tab                      |
| `repositories-watch-inbox`            | Header watch inbox sheet                                 |
| `repositories-ahead-fork-explorer`    | Active/ahead fork explorer modal (first card, >50 forks) |
| `repositories-filters`                | Advanced filters panel expanded                          |
| `repositories-graph`                  | Repository relationship graph view                       |
| `repositories-star-analytics`         | Star analytics & hygiene cleanup modal                   |
| `repositories-chat-sheet`             | Repository chat sheet (first card)                       |
| `repositories-chat-history-sheet`     | Global chat history sheet                                |
| `repositories-readme-modal`           | Readme modal (first card body click)                     |
| `repositories-category-edit-modal`    | Add-category modal (sidebar)                             |
| `repositories-batch-star-import`      | Batch star import dialog                                 |
| `repositories-add-account-modal`      | Add-account modal (account switcher menu)                |
| `gists-gist-detail`                   | Gist detail modal (first gist card)                      |
| `gists-new-gist`                      | New-gist editor                                          |
| `releases-filter-modal`               | Asset filter modal (new filter)                          |
| `releases-source-settings`            | Release source settings modal                            |
| `releases-periodic-digest`            | Periodic AI release digest drawer                        |
| `releases-monitor-drawer`             | Release monitor, webhooks & schedule drawer              |
| `forks-branch-manage`                 | Fork card branch management dialog                       |
| `discovery-external-feeds-modal`      | External discovery feeds modal (manage channels menu)    |

Deliberately NOT covered, and why: destructive confirmations (plugin
uninstall, data deletion, WebDAV/category deletes, unstar, plugin enable —
generic shells with interpolated or gated triggers; their confirm buttons are
never auto-clicked); state-gated overlays (update dialog, sync-mode choice,
login conflict, import preview — they open only on runtime state the demo
never provides, consistent with the deferred policy); selection-gated bulk
modals (need multi-select plus a double-click-to-confirm toolbar);
discovery channel-gated settings and feed-item modals (triggers render only
on non-default channels); the diagnostic-log detail modal (the fixture has no
log entries).

To change what the previews show, edit `fixtures/demo-state.json` — a plain
snapshot of the app's persisted state shape (repositories, gists, releases,
forks, starred gists, `gistSyncConfig`, `periodicDigest`, subscription
status…). `seed.mjs` also populates standalone offline IndexedDB databases
(`github-stars-local-snippets` and `github-stars-gist-folders`) as well as
release monitor and periodic digest `localStorage` snapshots when `shoot.mjs`
seeds a scene. All demo data is purely fictional and offline with zero real
credentials; avatars are inline SVG data URIs so screenshots are fully hermetic.

Views that fetch on mount are kept offline by an in-page mock: `shoot.mjs`
answers `api.github.com` calls from the fixture (repo details, search, gists,
orgs) and the trending channel's RSS feed with generated XML, and aborts every
other external request. The seeded `githubToken` is a placeholder string that
never leaves the browser.

## Security model

- The pipeline avoids `pull_request_target` and `allow-unsafe-pr-checkout: true`
  entirely by splitting across a `pull_request` / `workflow_run` trust boundary:
  - **`.github/workflows/ui-preview-build.yml` (`pull_request`)** runs `detect`
    (checking out `scripts/ui-preview` from the default branch) and `build`
    (`npm ci`, `vite build` on PR code) with read-only `contents: read`
    permissions and no secrets. Its only outputs are the static `ui-preview-dist`
    bundle and `ui-preview-meta` JSON artifact.
  - **`.github/workflows/ui-preview.yml` (`workflow_run` / `workflow_dispatch`)**
    runs on the default branch. Before shooting or publishing, `prepare` checks
    whether `ui-preview-meta` and `ui-preview-dist` were uploaded (skipping
    cleanly on non-UI PRs) and validates the PR number, head SHA, and scene list
    in `ui-preview-meta` against both `github.event.workflow_run.head_sha` and
    the GitHub Pull Requests API (`pulls/<pr>.head.sha`, `state === 'open'`) so
    a fork PR cannot spoof metadata to target another pull request.
  - **shoot** never executes PR code (tools from the default branch, bundle from
    an artifact, read-only `actions: read` permission), so PR scripts cannot
    touch the recorder, its browser, or the screenshots; **publish** holds
    `contents: write` and `pull-requests: write` and only runs default-branch
    scripts.
- The shots directory is recreated empty on every run and `publish.mjs`
  accepts only file names shoot.mjs produces, verifies the complete PNG
  structure (chunk chain, CRCs, sane IHDR, IEND) and enforces per-file and
  total size limits before anything is committed or embedded in a comment.
- Screenshots live on the `ui-previews` branch (per PR only the latest
  commit's directory survives) and are referenced from the comment via
  `raw.githubusercontent.com`. Note the branch's git history still grows by
  one commit per publish; squash it occasionally if that ever matters.

## Manual runs

To force or re-run a preview for an existing PR — including non-UI PRs filtered
out by `ui-preview-build.yml`'s `paths-ignore` — use `ui-preview.yml`'s
`workflow_dispatch` entry point (requires `ui-preview.yml` to exist on the
default branch):

```sh
gh workflow run ui-preview.yml -f pr=<number>
```

For a non-UI PR, add the `ui-preview` label before running `workflow_dispatch`:
`detect.mjs` otherwise returns `ui=false`, so `prepare.outputs.ready` is `false`
and the manual build/shoot jobs are skipped. Create the label once with:

```sh
gh label create ui-preview --description "Force the UI preview workflow" --color 0e8a16
```

`ui-preview-build.yml` deliberately does not listen to `pull_request.labeled`
events so routine metadata labels (such as Dependabot's `dependencies` or
`javascript` labels) never trigger empty preview runs. The `ui-preview` label is
only consulted by `detect.mjs` when a preview run is already executing (for
example during a manual `workflow_dispatch`), where it expands non-UI diffs to
all scenes.

## Run locally

```sh
# 1. Build and serve the app (from the repo root)
npx vite build
if [ -d examples/plugins ]; then
  mkdir -p dist/plugins && cp -r examples/plugins/. dist/plugins/
  node -e "const fs=require('node:fs');fs.writeFileSync('dist/plugins/index.json',JSON.stringify(fs.readdirSync('examples/plugins',{withFileTypes:true}).filter(d=>d.isDirectory()).map(d=>d.name).sort())+'\n')"
fi
npx vite preview --host 127.0.0.1 --port 4173 &

# 2. Install the pipeline deps (from this directory)
cd scripts/ui-preview && npm ci && npx playwright install chromium

# 3. Shoot (add --only settings-plugins,plugin:repo-info-card to limit scenes;
#    variant specs like settings-general-token-guide shoot their base scene
#    plus the driven state)
node shoot.mjs --url http://127.0.0.1:4173 --out /tmp/ui-shots
```

## Mapping experiments

`experiment.mjs` probes the mapping the way a reviewer would: it applies a
minimal synthetic change to EVERY UI-relevant file (and to every top-level
locale key, one at a time) in the working tree, runs the real detect pipeline
on each probe, and compares the resulting scene set with the consumers of the
changed file/key. Use it to validate new mapping rules before shipping them:

```sh
node experiment.mjs                 # full matrix (file probes + locale key probes)
node experiment.mjs --only Update   # only targets matching the filter
```

The probe changes are reverted automatically; run it on a clean tree.

Screenshots land in `/tmp/ui-shots/<scene>.png`.

## Maintenance notes

- `seed.mjs` intentionally keeps `PERSIST_VERSION = 16` as a legacy baseline
  snapshot, while the app's current persistence version in
  `src/store/persistence/options.ts` is `version: 18`. They do not need to
  match: on startup the app relies on the v16 → latest migration chain to
  upgrade the seeded legacy snapshot automatically. Only update or prune
  this baseline if the migration chain is ever rewritten.
- The seeding path writes the legacy single-key snapshot (IndexedDB key
  `github-stars-manager`, localStorage fallback), which the storage layer's
  hydrate path consumes when no shard meta exists — the same path an upgrade
  launch takes.
- CI installs `fonts-noto-cjk`; without it the Chinese UI renders as tofu
  boxes on ubuntu runners.

### Script fixes and the default-branch boundary

Both workflows check out `scripts/ui-preview` from the repository's default
branch (`actions/checkout` with `ref: github.event.repository.default_branch`,
`sparse-checkout: scripts/ui-preview`), never from the PR head. That is what
keeps the privileged `workflow_run` stage from executing PR code, but it also
means a script fix in a PR does not affect that PR's own preview: the
`pull_request` detect and the `workflow_run` shoot/publish runs keep using the
scripts already on the default branch until the PR merges. Validate a tooling
change before merge with the unit tests plus a local shoot (see "Run locally").

On `synchronize`, `detect.mjs` compares the push range
`github.event.before...head` — only the files changed by that push, not the
whole PR diff. A normal follow-up commit (for example touching only
`.github/**`) is therefore UI-neutral and skips the build and shoot stages. A
force-pushed or rebased head shares no ancestry with the previous head, so the
Compare API reports `diverged` and detect deliberately falls back to `*` (all
scenes) rather than guessing; avoid force-pushes when you want a diff-scoped
run.
