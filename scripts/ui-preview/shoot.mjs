#!/usr/bin/env node
/**
 * Take UI preview screenshots of a running build.
 *
 * Each scene boots the app from a fresh browser context seeded with demo data
 * (see fixtures/demo-state.json), so screenshots show a populated UI with zero
 * network dependencies and zero credentials.
 *
 * Usage:
 *   node shoot.mjs --url http://127.0.0.1:4173 --out <dir> [--only <spec>[,<spec>...]]
 *
 * Specs are the scene names listed in SCENES below, plus dynamic plugin specs
 * `plugin:<slug>` (every page contributed by examples/plugins/<slug>, resolved
 * from the built bundle at run time), interaction variant specs from detect's
 * SCENE_VARIANTS (e.g. `settings-general-token-guide`: the base scene's page
 * driven into an open-dialog / switched-tab state before the shot), and `all`
 * for every static scene.
 *
 * Settings scenes navigate to one specific Settings tab through
 * `gsm:pending-settings-tab` (sessionStorage), so a change to a single panel
 * only needs that panel's scene. Electron-only tabs (network, plugins, mcp)
 * render behind a minimal window.electronAPI stub built from the plugin
 * manifests in the served bundle.
 */
import { chromium } from 'playwright';
import { readFile, mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { seedPersistedState, PERSIST_VERSION } from './seed.mjs';
import { SETTINGS_TABS, SCENE_VARIANTS } from './detect.mjs';
import { createLocaleResolver, collectLocaleNamespaces } from './locales.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));

/** One context per scene: persisted state (IndexedDB) is context-scoped.
 *  Every app view gets a scene. `currentView` is the persisted store field the
 *  app switches on; `settingsTab` additionally navigates to one Settings tab.
 *  `settleMs` extends the post-load settle wait for views that fetch their
 *  data after mount (discovery auto-refreshes its channels). `state` overrides
 *  are merged over the base fixture. */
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
  // Login page: rendered instead of the app shell when logged out. Not part
  // of ALL_SCENES — global chrome never reaches it.
  { name: 'login', loginScreen: true, themeMode: 'light' },
];

const SETTINGS_SCENES = SETTINGS_TABS.map((tab) => ({
  name: tab.scene,
  currentView: 'settings',
  settingsTab: tab.tab,
  settingsSection: tab.section,
  ...(tab.subTab ? { settingsSubTab: tab.subTab } : {}),
  themeMode: 'light',
  ...(tab.electronOnly ? { electronStub: true } : {}),
}));

const SCENES = [...VIEW_SCENES, ...SETTINGS_SCENES];

/** Behavior for each interaction variant from detect.mjs's SCENE_VARIANTS,
 *  applied in the base scene's browser context right after its screenshot:
 *  one or more click steps, a readiness wait, then the shot.
 *  - `clickLocaleKey` ("ns:dotted.key") resolves the click target's accessible
 *    name from the built bundle's zh locale (the preview renders zh), so
 *    renamed UI strings keep working without tool-side changes; the first
 *    match is clicked (per-card/per-row triggers). `role` overrides the ARIA
 *    role (tab triggers are role=tab, not button).
 *  - `clickSelector` clicks the first element matching a CSS selector.
 *  - `clickRepoCard` clicks the repository card at the fixture index (the
 *    card's accessible name is its full_name).
 * A variant that cannot reach its state is skipped with a warning — the base
 * screenshot still publishes. */
const VARIANT_ACTIONS = {
  // General settings' token-guide dialog: GitHubTokenPermissions renders
  // inside a Dialog, opened by the card's guide button.
  'settings-general-token-guide': {
    steps: [{ clickLocaleKey: 'app:generalPanel.token-permission-guide' }],
    readySelector: '[role="dialog"]',
    fullPage: false,
  },
  // Login page token permissions: switch to the fine-grained tab, whose
  // warning box is invisible in the default (classic-tab) screenshot. The
  // selectors key on the component's aria ids (`${useId}-panel-fine-grained`),
  // not on tab order or locale text.
  'login-token-finegrained': {
    steps: [{ clickSelector: '[role="tab"][aria-controls$="-panel-fine-grained"]' }],
    readySelector: '[role="tabpanel"][id$="-panel-fine-grained"]',
    fullPage: true,
  },

  // Settings dialogs: opened by deterministic buttons in their panels. The
  // sources dialog is chained on top of the open marketplace dialog; the
  // vector-search tabs sit inside a collapsible deploy guide.
  'settings-plugins-marketplace': {
    steps: [{ clickLocaleKey: 'app:pluginSettingsPanel.browse-plugins' }],
    readySelector: '[role="dialog"]',
    fullPage: false,
  },
  'settings-plugins-sources': {
    steps: [
      { clickLocaleKey: 'app:pluginSettingsPanel.browse-plugins' },
      { clickLocaleKey: 'app:pluginSettingsPanel.marketplace-manage-sources' },
    ],
    // The marketplace dialog stays mounted underneath; readiness must be the
    // sources dialog's own title text, not any open dialog.
    readyLocaleKey: 'app:pluginSettingsPanel.sources-title',
    fullPage: false,
  },
  'settings-plugins-icon-picker': {
    steps: [{ clickLocaleKey: 'app:pluginSettingsPanel.customize-icon' }],
    readySelector: '[role="dialog"]',
    fullPage: false,
  },
  'settings-star-sync-push-modal': {
    steps: [{ clickLocaleKey: 'app:starSyncPanel.push-selected-categories' }],
    readySelector: '[role="dialog"]',
    fullPage: false,
  },
  'settings-ai-config-form': {
    steps: [{ clickLocaleKey: 'app:aIConfigPanel.add-ai-config' }],
    readySelector: '[role="dialog"]',
    fullPage: false,
  },
  'settings-webdav-config-form': {
    steps: [{ clickLocaleKey: 'app:webDAVPanel.add-webdav' }],
    readySelector: '[role="dialog"]',
    fullPage: false,
  },
  'settings-vector-search-deploy-guide': {
    steps: [
      // The toggle's accessible name is its aria-label (切换部署指南), not the
      // visible 部署指南 text.
      { clickLocaleKey: 'app:vectorSearchSettings.toggle-deploy-guide' },
      { clickLocaleKey: 'app:vectorSearchSettings.deploy-tab-manual', role: 'tab' },
    ],
    readySelector: '[role="tabpanel"][aria-labelledby$="-trigger-manual"]',
    fullPage: false,
  },

  // Repositories-view dialogs and sheets (per-card icon buttons / toolbar).
  'repositories-edit-modal': {
    steps: [{ clickLocaleKey: 'repositories:repositoryCard.edit-repository-info' }],
    readySelector: '[role="dialog"]',
    fullPage: false,
  },
  'repositories-release-sheet': {
    // A card without releases renders an empty sheet, and cards render in
    // list order (sorted by stars), not fixture order — click the release
    // button inside the first fixture card that actually has releases.
    steps: [
      {
        clickLocaleKey: 'repositories:repositoryCard.view-releases',
        withinRepoCard: { withReleases: true },
      },
    ],
    readySelector: '[role="dialog"]',
    fullPage: false,
  },
  'repositories-release-sheet-notes': {
    steps: [
      {
        clickLocaleKey: 'repositories:repositoryCard.view-releases',
        withinRepoCard: { withReleases: true },
      },
      { clickReleaseAccordion: 0 },
      { clickLocaleKey: 'releases:repositoryReleaseSheet.notes', role: 'tab' },
    ],
    readySelector: '[role="tabpanel"][aria-labelledby$="-trigger-notes"]',
    fullPage: false,
  },
  'repositories-release-sheet-health': {
    steps: [
      {
        clickLocaleKey: 'repositories:repositoryCard.more-repository-actions',
        withinRepoCard: { withReleases: true },
      },
      { clickLocaleKey: 'repositories:repositoryCard.view-releases', role: 'menuitem' },
      { clickSelector: '[data-testid="repository-sheet-tab-overview"]' },
    ],
    readySelector: '[data-testid="repository-health-panel"]',
    settleMs: 1000,
    fullPage: false,
  },
  'repositories-watch-inbox': {
    steps: [{ clickSelector: '[data-testid="header-watch-inbox-trigger"]' }],
    readySelector: '[data-testid="watch-inbox-sheet"]',
    settleMs: 900,
    fullPage: false,
  },
  'repositories-ahead-fork-explorer': {
    steps: [
      {
        clickLocaleKey: 'repositories:repositoryCard.more-repository-actions',
        withinRepoCard: 0,
      },
      { clickLocaleKey: 'repositories:repositoryCard.explore-active-forks', role: 'menuitem' },
    ],
    readySelector: '[data-testid="ahead-fork-explorer-modal"]',
    settleMs: 1200,
    fullPage: false,
  },
  'repositories-filters': {
    steps: [{ clickSelector: 'button[aria-controls="advanced-filters-panel"]' }],
    readySelector: '#advanced-filters-panel',
    settleMs: 600,
    fullPage: false,
  },
  'repositories-graph': {
    steps: [{ clickSelector: '[data-testid="repository-view-mode-graph"]' }],
    readySelector: 'canvas',
    settleMs: 1500,
    fullPage: false,
  },
  'repositories-star-analytics': {
    steps: [{ clickSelector: '[data-testid="star-analytics-trigger"]' }],
    readySelector: '[role="dialog"]',
    settleMs: 800,
    fullPage: false,
  },
  'repositories-chat-sheet': {
    steps: [{ clickLocaleKey: 'repositories:repositoryCard.ask-this-repository' }],
    readySelector: '[role="dialog"]',
    fullPage: false,
  },
  'repositories-chat-history-sheet': {
    steps: [{ clickLocaleKey: 'app:searchBar.chat-history' }],
    readySelector: '[role="dialog"]',
    fullPage: false,
  },
  'repositories-readme-modal': {
    steps: [{ clickRepoCard: 0 }],
    readySelector: '[role="dialog"]',
    fullPage: false,
  },
  'repositories-category-edit-modal': {
    steps: [{ clickLocaleKey: 'app:categorySidebar.add-category' }],
    readySelector: '[role="dialog"]',
    fullPage: false,
  },
  'repositories-batch-star-import': {
    steps: [{ clickLocaleKey: 'repositories:batchStar.title' }],
    readySelector: '[role="dialog"]',
    fullPage: false,
  },
  'repositories-add-account-modal': {
    steps: [
      { clickLocaleKey: 'app:accountSwitcher.account-menu' },
      { clickLocaleKey: 'app:accountSwitcher.add-account', role: 'menuitem' },
    ],
    readySelector: '[role="dialog"]',
    fullPage: false,
  },

  // Other views: gist cards open their detail modal by card click.
  'gists-gist-detail': {
    steps: [{ clickSelector: 'main.app-main article.app-list-row' }],
    readySelector: '[role="dialog"]',
    fullPage: false,
  },
  'gists-new-gist': {
    steps: [{ clickLocaleKey: 'gists:gistView.new' }],
    readySelector: '[role="dialog"]',
    fullPage: false,
  },
  'releases-filter-modal': {
    steps: [{ clickLocaleKey: 'app:assetFilterManager.new-filter' }],
    readySelector: '[role="dialog"]',
    fullPage: false,
  },
  'releases-source-settings': {
    steps: [{ clickLocaleKey: 'releases:releaseTimeline.release-source-settings' }],
    readySelector: '[role="dialog"]',
    fullPage: false,
  },
  'releases-periodic-digest': {
    steps: [{ clickLocaleKey: 'releases:periodicDigest.toolbar-button' }],
    readySelector: '[role="dialog"]',
    settleMs: 600,
    fullPage: false,
  },
  'releases-monitor-drawer': {
    steps: [{ clickLocaleKey: 'releases:releaseMonitor.drawer-button' }],
    readySelector: '[role="dialog"]',
    settleMs: 600,
    fullPage: false,
  },
  'forks-branch-manage': {
    steps: [{ clickLocaleKey: 'releases:forkCard.manage-branches' }],
    readySelector: '[role="dialog"]',
    settleMs: 600,
    fullPage: false,
  },
  'discovery-external-feeds-modal': {
    steps: [
      { clickLocaleKey: 'discovery:discoverySidebar.manage-channels' },
      { clickLocaleKey: 'discovery:externalFeeds.manage', role: 'menuitem' },
    ],
    readySelector: '[role="dialog"]',
    fullPage: false,
  },
};

/** Scene names from before plugin scenes became dynamic; kept so a stale
 *  workflow output still resolves. */
const LEGACY_PLUGIN_SCENES = {
  'plugin-repo-custom-fields': 'repo-custom-fields',
  'plugin-repo-info-card': 'repo-info-card',
  'plugin-repo-insights': 'repo-insights',
};

/** Tuned readiness selectors for known plugin pages; other pages fall back to
 *  a generic body-content wait. Keys are `<slug>/<pageId>`. */
const PLUGIN_READY_SELECTORS = {
  'repo-custom-fields/fields': '#head:not([hidden])',
  'repo-info-card/info-card': '.style-grid > [role="radio"]',
  'repo-insights/insights': '#head:not([hidden])',
};

/**
 * Fetch a JSON document from the preview server.
 * @param {string} url - Absolute URL to fetch.
 * @returns {Promise<object | Array | null>} Parsed JSON, or null when the
 *   document is missing or invalid.
 */
async function fetchJson(url) {
  try {
    const response = await fetch(url);
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

/**
 * Escape a string for literal use inside a RegExp.
 * @param {string} value - Raw text.
 * @returns {string} Regex-safe text.
 */
const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Resolve the fixture repository a card-anchored step targets. A number picks
 * the repository at that fixture index; `{ withReleases: true }` picks the
 * first fixture repository that has release entries (a release sheet opened
 * for a repository without releases renders an empty state).
 * @param {object} baseState - Base demo fixture.
 * @param {number | { withReleases: boolean }} selector - Card selector.
 * @returns {object} The fixture repository record.
 */
function resolveFixtureRepo(baseState, selector) {
  let repo;
  if (typeof selector === 'number') {
    repo = baseState.repositories?.[selector];
    if (!repo?.full_name) throw new Error(`fixture repository #${selector} missing`);
    return repo;
  }
  const withReleases = new Set(
    (baseState.releases ?? []).map((r) => r.repository?.full_name).filter(Boolean),
  );
  repo = (baseState.repositories ?? []).find((r) => withReleases.has(r.full_name));
  if (!repo?.full_name) throw new Error('fixture has no repository with releases');
  return repo;
}

/**
 * Perform one variant click step.
 * @param {import('playwright').Page} page - The base scene's settled page.
 * @param {object} step - A click step from VARIANT_ACTIONS.
 * @param {object} baseState - Base demo fixture (for fixture-indexed steps).
 * @param {ReturnType<typeof createLocaleResolver>} localeResolver - Preview server locale resolver.
 */
async function runVariantStep(page, step, baseState, localeResolver) {
  if (step.clickLocaleKey) {
    const text = await localeResolver.resolveLocaleText(step.clickLocaleKey);
    if (!text)
      throw new Error(`locale text for ${step.clickLocaleKey} not found in the built bundle`);
    let scope = page;
    if (step.withinRepoCard !== undefined) {
      // Cards render in list order (sorted by stars etc.), not fixture order —
      // anchor on the <article> card carrying the target fixture repository's
      // GitHub link so per-card action buttons stay scoped to that card.
      const repo = resolveFixtureRepo(baseState, step.withinRepoCard);
      scope = page
        .locator('article')
        .filter({ has: page.locator(`a[href="${repo.html_url}"]`) })
        .first();
    }
    // Per-card/per-row triggers repeat: the first match is the demo's first
    // card/plugin, which the fixture guarantees to exist.
    await scope
      .getByRole(step.role ?? 'button', { name: text })
      .first()
      .click({ timeout: 10_000 });
  } else if (step.clickSelector) {
    await page.locator(step.clickSelector).first().click({ timeout: 10_000 });
  } else if (typeof step.clickReleaseAccordion === 'number') {
    // The release sheet lists releases as accordion items; the per-release
    // assets/notes/summary tabs render only inside the expanded item.
    const repo = resolveFixtureRepo(baseState, { withReleases: true });
    const releases = (baseState.releases ?? []).filter(
      (r) => r.repository?.full_name === repo.full_name,
    );
    const tag = releases[step.clickReleaseAccordion]?.tag_name;
    if (!tag)
      throw new Error(
        `fixture release #${step.clickReleaseAccordion} missing for ${repo.full_name}`,
      );
    await page
      .getByRole('button', { name: new RegExp(`^${escapeRegExp(tag)}`) })
      .first()
      .click({ timeout: 10_000 });
  } else if (step.clickRepoCard !== undefined) {
    const repo = resolveFixtureRepo(baseState, step.clickRepoCard);
    // The card's accessible name is "<full_name> - <description>"; anchor on
    // the full name instead of trusting the description suffix.
    const card = page
      .getByRole('button', { name: new RegExp(`^${escapeRegExp(repo.full_name)}`) })
      .first();
    await card.click({ timeout: 10_000 });
  } else {
    throw new Error('step has no supported click target');
  }
}

/**
 * Run one interaction variant in the base scene's settled page and take its
 * screenshot. The click/readiness steps describe states the default render
 * never shows (an open dialog, a switched tab); a variant that cannot reach
 * its state is skipped with a warning instead of failing the run — the base
 * screenshot already stands.
 * @param {import('playwright').Page} page - The base scene's settled page.
 * @param {string} variantSpec - The variant's full scene spec.
 * @param {object} baseState - Base demo fixture (for fixture-indexed steps).
 * @param {ReturnType<typeof createLocaleResolver>} localeResolver - Preview server locale resolver.
 * @param {string} outDir - Directory where the screenshot PNG will be saved.
 * @returns {Promise<{ scene: string, path: string } | null>} Shot record, or null when skipped.
 */
async function shootVariant(page, variantSpec, baseState, localeResolver, outDir) {
  const action = VARIANT_ACTIONS[variantSpec];
  const shotPath = path.join(outDir, `${variantSpec}.png`);
  if (!action) {
    console.warn(`  ⚠ ${variantSpec} skipped: no VARIANT_ACTIONS entry`);
    return null;
  }
  try {
    for (const step of action.steps ?? []) {
      await runVariantStep(page, step, baseState, localeResolver);
    }
    let readySelector = action.readySelector ?? null;
    if (action.readyLocaleKey) {
      const title = await localeResolver.resolveLocaleText(action.readyLocaleKey);
      if (!title)
        throw new Error(`locale text for ${action.readyLocaleKey} not found in the built bundle`);
      // Escape backslashes AND quotes: escaping only quotes lets a title
      // backslash escape the escape character and break the selector string.
      readySelector = `[role="dialog"]:has-text("${title.replace(/[\\"]/g, '\\$&')}")`;
    }
    if (readySelector) {
      await page.waitForSelector(readySelector, { state: 'visible', timeout: 15_000 });
    }
    await page.waitForTimeout(action.settleMs ?? 500);
    await page.screenshot({ path: shotPath, fullPage: action.fullPage ?? true });
    console.log(`  ✓ ${variantSpec} -> ${shotPath}`);
    return { scene: variantSpec, path: shotPath };
  } catch (error) {
    console.warn(`  ⚠ ${variantSpec} skipped: ${error.message.split('\n')[0]}`);
    return null;
  }
}

/**
 * Read the list of bundled plugin directory names from the build output. The
 * build job writes dist/plugins/index.json; without it the Plugins settings
 * scene still renders, just with an empty registry list.
 * @param {string} url - Base preview server URL.
 * @returns {Promise<string[]>} Plugin slugs.
 */
async function listBundledPlugins(url) {
  const index = await fetchJson(new URL('/plugins/index.json', url).href);
  return Array.isArray(index) ? index.filter((slug) => typeof slug === 'string') : [];
}

/** Scene names must survive publish.mjs's allow-list (`^[a-z0-9][a-z0-9-]*\.png$`)
 *  and must not escape the output directory, so slugs and page ids from PR
 *  manifests are validated and re-encoded into a publish-compatible form. */
const SAFE_MANIFEST_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * Re-encode a slug or page id into a filename-safe, publish-compatible
 * segment (lowercase, only [a-z0-9-], non-empty).
 * @param {string} value - Raw manifest segment.
 * @param {string} fallback - Name to use when nothing survives the encoding.
 * @returns {string} Sanitized segment.
 */
const nameSegment = (value, fallback) => {
  const clean = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return clean || fallback;
};

/**
 * Expand `plugin:<slug>` specs into concrete page scenes by reading each
 * plugin's manifest from the built bundle. Manifest-supplied slugs and page
 * ids are validated (no traversal, sane charset) and encoded so the produced
 * file names are always accepted by publish.mjs; distinct ids that encode to
 * the same segment get a numeric suffix instead of colliding.
 * @param {string} url - Base preview server URL.
 * @param {string[]} slugs - Plugin directory names requested for capture.
 * @returns {Promise<Array<object>>} Scene definitions for every contributed page.
 */
async function resolvePluginScenes(url, slugs) {
  const scenes = [];
  const usedNames = new Set();
  for (const slug of slugs) {
    if (!SAFE_MANIFEST_SEGMENT.test(slug) || slug.includes('..')) {
      console.warn(`  ⚠ plugin:${slug} skipped: unsafe plugin directory name`);
      continue;
    }
    const manifest = await fetchJson(
      new URL(`/plugins/${encodeURIComponent(slug)}/manifest.json`, url).href,
    );
    if (!manifest || typeof manifest !== 'object') {
      console.warn(
        `  ⚠ plugin:${slug} skipped: manifest not available at /plugins/${slug}/manifest.json`,
      );
      continue;
    }
    const pages = Array.isArray(manifest.contributes?.pages) ? manifest.contributes.pages : [];
    if (pages.length === 0) {
      console.warn(`  ⚠ plugin:${slug} skipped: manifest contributes no pages`);
      continue;
    }
    for (const page of pages) {
      if (!page?.id || !page?.entry) continue;
      const pageId = String(page.id);
      if (!SAFE_MANIFEST_SEGMENT.test(pageId) || pageId.includes('..')) {
        console.warn(`  ⚠ plugin:${slug} page ${JSON.stringify(pageId)} skipped: unsafe page id`);
        continue;
      }
      const entry = String(page.entry).replace(/^\//, '');
      let name = `plugin-${nameSegment(slug, 'plugin')}-${nameSegment(pageId, 'page')}`;
      for (let n = 2; usedNames.has(name); n += 1) name = `${name}-${n}`;
      usedNames.add(name);
      scenes.push({
        name,
        pluginUrl: `/plugins/${encodeURIComponent(slug)}/${entry.split('/').map(encodeURIComponent).join('/')}`,
        pluginId: manifest.id ?? `com.githubstarsmanager.${slug}`,
        pluginSlug: slug,
        pageId,
        readySelector: PLUGIN_READY_SELECTORS[`${slug}/${pageId}`] ?? null,
      });
    }
  }
  return scenes;
}

/**
 * In-app-phase GitHub API mock, built from the demo fixture. The seeded demo
 * token is inert (nothing in the app authenticates on its own), but views like
 * discovery still call api.github.com on mount; answering from the fixture
 * keeps those scenes populated and the whole run hermetic.
 */
function buildGitHubApiMock(baseState) {
  const reposByFullName = new Map(baseState.repositories.map((repo) => [repo.full_name, repo]));
  const releasesByRepoId = new Map();
  for (const release of baseState.releases ?? []) {
    const list = releasesByRepoId.get(release.repository.id) ?? [];
    list.push(release);
    releasesByRepoId.set(release.repository.id, list);
  }
  const json = (route, body, status = 200, extraHeaders = {}) =>
    route.fulfill({
      status,
      contentType: 'application/json',
      headers: {
        'access-control-allow-origin': '*',
        ...extraHeaders,
      },
      body: JSON.stringify(body),
    });

  const baseWeek = Math.floor(Date.UTC(2026, 0, 5) / 1000);
  const commitActivity = Array.from({ length: 52 }, (_, i) => {
    const days = Array.from({ length: 7 }, (_, d) => ((i * 11 + d * 5) % 8) + 1);
    return { days, total: days.reduce((sum, n) => sum + n, 0), week: baseWeek + i * 604800 };
  });

  const notificationsMock = [
    {
      id: 'notif-9001',
      unread: true,
      reason: 'subscribed',
      updated_at: '2026-10-31T08:45:00Z',
      last_read_at: null,
      url: 'https://api.github.com/notifications/threads/notif-9001',
      subject: {
        title: 'Release v0.14.2: Parallel GGUF loader & JSON ps output',
        url: 'https://api.github.com/repos/ollama/ollama/releases/501001',
        latest_comment_url: null,
        type: 'Release',
      },
      repository: baseState.repositories[0],
    },
    {
      id: 'notif-9002',
      unread: true,
      reason: 'mention',
      updated_at: '2026-10-31T07:20:00Z',
      last_read_at: null,
      url: 'https://api.github.com/notifications/threads/notif-9002',
      subject: {
        title: 'feat(environment-api): stabilize module runner HMR bridge',
        url: 'https://api.github.com/repos/vitejs/vite/pulls/19420',
        latest_comment_url: null,
        type: 'PullRequest',
      },
      repository: baseState.repositories[1],
    },
    {
      id: 'notif-9003',
      unread: true,
      reason: 'review_requested',
      updated_at: '2026-10-30T19:10:00Z',
      last_read_at: null,
      url: 'https://api.github.com/notifications/threads/notif-9003',
      subject: {
        title: 'Trace viewer keyboard navigation & ARIA live regions',
        url: 'https://api.github.com/repos/microsoft/playwright/issues/34812',
        latest_comment_url: null,
        type: 'Issue',
      },
      repository: baseState.repositories[2],
    },
    {
      id: 'notif-9004',
      unread: false,
      reason: 'subscribed',
      updated_at: '2026-10-29T14:05:00Z',
      last_read_at: '2026-10-29T16:00:00Z',
      url: 'https://api.github.com/notifications/threads/notif-9004',
      subject: {
        title: 'RFC: Tailwind CSS v4.2 workspace source resolution',
        url: 'https://api.github.com/repos/tailwindlabs/tailwindcss/discussions/15210',
        latest_comment_url: null,
        type: 'Discussion',
      },
      repository: baseState.repositories[4],
    },
  ];

  const followedUsersMock = [
    {
      id: 800001,
      login: 'antfu',
      avatar_url:
        "data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20width='64'%20height='64'%3E%3Crect%20width='64'%20height='64'%20rx='32'%20fill='%2310b981'/%3E%3C/svg%3E",
      html_url: 'https://github.com/antfu',
    },
    {
      id: 800002,
      login: 'yyx990803',
      avatar_url:
        "data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20width='64'%20height='64'%3E%3Crect%20width='64'%20height='64'%20rx='32'%20fill='%233b82f6'/%3E%3C/svg%3E",
      html_url: 'https://github.com/yyx990803',
    },
    {
      id: 800003,
      login: 'sindresorhus',
      avatar_url:
        "data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20width='64'%20height='64'%3E%3Crect%20width='64'%20height='64'%20rx='32'%20fill='%23f59e0b'/%3E%3C/svg%3E",
      html_url: 'https://github.com/sindresorhus',
    },
  ];

  const buildActiveForksMock = (owner, repoName) => [
    {
      id: 905001,
      name: repoName,
      full_name: `rocm-community/${repoName}`,
      description: `${repoName} fork with ROCm 6.3 flash-attention & multi-GPU scheduling patches`,
      html_url: `https://github.com/rocm-community/${repoName}`,
      stargazers_count: 642,
      forks_count: 58,
      open_issues_count: 14,
      language: 'Go',
      default_branch: 'main',
      created_at: '2025-04-12T10:00:00Z',
      updated_at: '2026-10-31T08:15:00Z',
      pushed_at: '2026-10-31T08:15:00Z',
      archived: false,
      disabled: false,
      owner: {
        login: 'rocm-community',
        avatar_url:
          "data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20width='64'%20height='64'%3E%3Crect%20width='64'%20height='64'%20rx='32'%20fill='%23ef4444'/%3E%3C/svg%3E",
      },
    },
    {
      id: 905002,
      name: repoName,
      full_name: `edge-inference/${repoName}`,
      description: `Quantized KV-cache & Apple Silicon MLX backend experimental fork of ${owner}/${repoName}`,
      html_url: `https://github.com/edge-inference/${repoName}`,
      stargazers_count: 389,
      forks_count: 31,
      open_issues_count: 9,
      language: 'Go',
      default_branch: 'main',
      created_at: '2025-08-20T14:30:00Z',
      updated_at: '2026-10-30T19:40:00Z',
      pushed_at: '2026-10-30T19:40:00Z',
      archived: false,
      disabled: false,
      owner: {
        login: 'edge-inference',
        avatar_url:
          "data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20width='64'%20height='64'%3E%3Crect%20width='64'%20height='64'%20rx='32'%20fill='%238b5cf6'/%3E%3C/svg%3E",
      },
    },
    {
      id: 905003,
      name: repoName,
      full_name: `enterprise-mirror/${repoName}`,
      description: `Air-gapped registry proxy, mTLS auth & audit logging enhancements`,
      html_url: `https://github.com/enterprise-mirror/${repoName}`,
      stargazers_count: 174,
      forks_count: 19,
      open_issues_count: 4,
      language: 'Go',
      default_branch: 'main',
      created_at: '2026-01-11T09:00:00Z',
      updated_at: '2026-10-28T11:20:00Z',
      pushed_at: '2026-10-28T11:20:00Z',
      archived: false,
      disabled: false,
      owner: {
        login: 'enterprise-mirror',
        avatar_url:
          "data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20width='64'%20height='64'%3E%3Crect%20width='64'%20height='64'%20rx='32'%20fill='%230ea5e9'/%3E%3C/svg%3E",
      },
    },
  ];

  // The trending channel does not use the GitHub API: it fetches this RSS feed
  // and reads title/link plus the "⭐ n | 🍴 n" markers in the description,
  // then enriches each entry through /repos/{owner}/{repo} (handled below).
  const trendingRss = () => {
    const items = baseState.repositories
      .filter((repo) => !repo.fork)
      .map((repo) =>
        [
          '<item>',
          `<title>${repo.full_name}</title>`,
          `<link>${repo.html_url}</link>`,
          `<description><![CDATA[ ⭐ ${repo.stargazers_count.toLocaleString('en-US')} | 🍴 ${repo.forks_count.toLocaleString('en-US')} ]]></description>`,
          '</item>',
        ].join('\n'),
      )
      .join('\n');
    return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>GitHub Trending demo</title>${items}</channel></rss>`;
  };

  return function handleGitHubApi(route) {
    const requestUrl = route.request().url();
    if (requestUrl.startsWith('https://mshibanami.github.io/GitHubTrendingRSS/')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/rss+xml',
        body: trendingRss(),
      });
    }
    const { pathname } = new URL(requestUrl);
    if (pathname === '/notifications') {
      return json(route, notificationsMock, 200, {
        'x-poll-interval': '60',
        'x-oauth-scopes': 'repo, notifications',
        'last-modified': 'Sat, 31 Oct 2026 09:00:00 GMT',
      });
    }
    if (pathname.startsWith('/notifications/threads/')) {
      return route.fulfill({ status: 205, body: '' });
    }
    if (pathname === '/user/following') {
      return json(route, followedUsersMock);
    }
    const userStarredMatch = pathname.match(/^\/users\/([^/]+)\/starred$/);
    if (userStarredMatch) {
      const accept = route.request().headers()['accept'] ?? '';
      const starredRepos = baseState.repositories.slice(0, 6);
      if (accept.includes('star+json')) {
        return json(
          route,
          starredRepos.map((repo, idx) => ({
            starred_at: new Date(Date.UTC(2026, 9, 30 - idx * 2, 10, 0, 0)).toISOString(),
            repo,
          })),
        );
      }
      return json(route, starredRepos);
    }
    if (pathname === '/search/repositories') {
      return json(route, {
        total_count: baseState.repositories.length,
        incomplete_results: false,
        items: baseState.repositories,
      });
    }
    const commitActivityMatch = pathname.match(
      /^\/repos\/([^/]+)\/([^/]+)\/stats\/commit_activity$/,
    );
    if (commitActivityMatch) {
      return json(route, commitActivity);
    }
    const advisoriesMatch = pathname.match(/^\/repos\/([^/]+)\/([^/]+)\/security-advisories$/);
    if (advisoriesMatch) {
      const fullName = `${advisoriesMatch[1]}/${advisoriesMatch[2]}`;
      if (fullName === 'ollama/ollama') {
        return json(route, [
          {
            ghsa_id: 'GHSA-demo-9541-x8k2',
            cve_id: 'CVE-2026-41205',
            summary: 'Path traversal check hardened when importing archive manifests',
            severity: 'medium',
            html_url: 'https://github.com/ollama/ollama/security/advisories/GHSA-demo-9541-x8k2',
            published_at: '2026-10-12T10:00:00Z',
          },
        ]);
      }
      return json(route, []);
    }
    const forksMatch = pathname.match(/^\/repos\/([^/]+)\/([^/]+)\/forks$/);
    if (forksMatch) {
      return json(route, buildActiveForksMock(forksMatch[1], forksMatch[2]));
    }
    const compareMatch = pathname.match(/^\/repos\/([^/]+)\/([^/]+)\/compare\/(.+)$/);
    if (compareMatch) {
      const spec = decodeURIComponent(compareMatch[3]);
      const isRocm = spec.includes('rocm-community');
      const isEdge = spec.includes('edge-inference');
      const aheadBy = isRocm ? 18 : isEdge ? 11 : 6;
      const behindBy = isRocm ? 2 : isEdge ? 4 : 1;
      return json(route, {
        status: behindBy > 0 ? 'diverged' : 'ahead',
        ahead_by: aheadBy,
        behind_by: behindBy,
        total_commits: aheadBy,
        html_url: `https://github.com/${compareMatch[1]}/${compareMatch[2]}/compare/${compareMatch[3]}`,
        merge_base_commit: {
          sha: '7f4e9a2c1d8b5f3a',
          commit: {
            author: {
              name: 'Upstream Maintainer',
              date: '2026-09-18T12:00:00Z',
            },
          },
        },
        commits: [
          {
            sha: 'a1b2c3d4e5f60001',
            html_url: `https://github.com/${compareMatch[1]}/${compareMatch[2]}/commit/a1b2c3d4e5f60001`,
            commit: {
              message: isRocm
                ? 'feat(rocm): enable flash-attention v2 kernel on RDNA3 GPUs'
                : isEdge
                  ? 'feat(mlx): add 4-bit quantized KV-cache paging'
                  : 'feat(auth): support mTLS client certificates for air-gapped registries',
              author: {
                name: isRocm ? 'ROCm Maintainer' : isEdge ? 'Edge Perf' : 'Platform Sec',
                date: '2026-10-31T07:45:00Z',
              },
            },
          },
          {
            sha: 'b2c3d4e5f6000202',
            html_url: `https://github.com/${compareMatch[1]}/${compareMatch[2]}/commit/b2c3d4e5f6000202`,
            commit: {
              message: isRocm
                ? 'perf(sched): balance VRAM allocation across heterogeneous GPUs'
                : isEdge
                  ? 'perf(loader): zero-copy mmap warmup for GGUF shards'
                  : 'fix(audit): emit structured JSONL logs for model pull requests',
              author: {
                name: isRocm ? 'ROCm Maintainer' : isEdge ? 'Edge Perf' : 'Platform Sec',
                date: '2026-10-29T16:10:00Z',
              },
            },
          },
        ],
        files: [
          { filename: 'llm/server.go', status: 'modified', additions: 148, deletions: 32 },
          { filename: 'ml/backend/ggml/ggml.go', status: 'modified', additions: 96, deletions: 14 },
          { filename: 'docs/gpu.md', status: 'modified', additions: 42, deletions: 6 },
        ],
      });
    }
    const pullsMatch = pathname.match(/^\/repos\/([^/]+)\/([^/]+)\/pulls$/);
    if (pullsMatch) {
      return json(route, []);
    }
    const branchesMatch = pathname.match(/^\/repos\/([^/]+)\/([^/]+)\/branches$/);
    if (branchesMatch) {
      return json(route, [
        { name: 'main', protected: true },
        { name: 'feat/custom-preset', protected: false },
        { name: 'release/v7', protected: false },
      ]);
    }
    const releasesMatch = pathname.match(/^\/repos\/([^/]+)\/([^/]+)\/releases$/);
    if (releasesMatch) {
      const repo = reposByFullName.get(`${releasesMatch[1]}/${releasesMatch[2]}`);
      return json(route, repo ? (releasesByRepoId.get(repo.id) ?? []) : []);
    }
    const repoMatch = pathname.match(/^\/repos\/([^/]+)\/([^/]+)$/);
    if (repoMatch) {
      const repo = reposByFullName.get(`${repoMatch[1]}/${repoMatch[2]}`);
      return repo ? json(route, repo) : json(route, { message: 'Not Found' }, 404);
    }
    if (pathname === '/user') return json(route, baseState.user);
    if (pathname === '/user/orgs') return json(route, []);
    if (pathname === '/gists' || pathname === '/gists/starred')
      return json(route, baseState.gists ?? []);
    return json(route, { message: 'Not Found' }, 404);
  };
}

/**
 * Parse and validate CLI arguments for the screenshot runner.
 * @param {string[]} argv - Command line argument array (without node or script path).
 * @returns {{ url: string, out: string, only: string[] | null } | null}
 */
function parseArgs(argv) {
  const args = {
    url: 'http://127.0.0.1:4173',
    out: path.join(SCRIPT_DIR, '.shots'),
    only: null,
    viewportOnly: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--url') args.url = argv[++i];
    else if (flag === '--out') args.out = argv[++i];
    else if (flag === '--viewport-only') args.viewportOnly = true;
    else if (flag === '--only') {
      args.only = (argv[++i] ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (args.only.length === 0) {
        console.error('--only requires at least one scene');
        process.exitCode = 2;
        return null;
      }
    } else {
      console.error(`Unknown argument: ${flag}`);
      process.exitCode = 2;
      return null;
    }
  }
  if (!args.url || !args.out) {
    console.error('Usage: node shoot.mjs --url <base-url> --out <dir> [--only <scene>...]');
    process.exitCode = 2;
    return null;
  }
  return args;
}

/**
 * Split a --only list into static scene names, plugin specs and interaction
 * variant specs. Legacy plugin scene names are translated to their
 * `plugin:<slug>` spec.
 * @param {string[]} only - Raw spec list.
 * @returns {{ staticNames: string[], pluginSlugs: string[], variantSpecs: string[], wantsAll: boolean }}
 */
function splitOnlySpecs(only) {
  const known = new Set(SCENES.map((s) => s.name));
  const variantSpecs = new Set(SCENE_VARIANTS.map((v) => v.spec));
  const staticNames = [];
  const pluginSlugs = [];
  const variants = [];
  for (const spec of only) {
    if (spec === 'all') continue;
    if (spec.startsWith('plugin:')) {
      pluginSlugs.push(spec.slice('plugin:'.length));
      continue;
    }
    if (LEGACY_PLUGIN_SCENES[spec]) {
      pluginSlugs.push(LEGACY_PLUGIN_SCENES[spec]);
      continue;
    }
    if (variantSpecs.has(spec)) {
      variants.push(spec);
      continue;
    }
    if (!known.has(spec)) {
      console.error(
        `Unknown scene: ${spec}. Known: ${[...known].join(', ')}; plugin specs: plugin:<slug>; variant specs: ${[...variantSpecs].join(', ')}; "all" for every static scene`,
      );
      process.exitCode = 2;
      return null;
    }
    staticNames.push(spec);
  }
  return { staticNames, pluginSlugs, variantSpecs: variants, wantsAll: only.includes('all') };
}

/**
 * Phase 1 of scene setup: load the app's document with every other request
 * aborted. The routes stay armed until the caller finishes seeding, so a
 * late-discovered app script can never boot and write default state shards
 * before the demo snapshot exists.
 */
async function gotoForSeeding(page, url) {
  await page.route('**/*', (route) => {
    if (route.request().resourceType() === 'document') return route.continue();
    return route.abort();
  });
  await page.goto(url, { waitUntil: 'commit' });
  await page.waitForFunction(() => document.readyState !== 'uninitialized');
}

/**
 * Browser-side stub of the Electron bridge, injected before app scripts run.
 * Provides realistic data for the Plugins tab and answers every other IPC
 * call with an empty success so electron-only panels render their UI instead
 * of staying hidden. `desktop` stays undefined: the tray/auto-launch bridge
 * must keep reporting "unsupported" in the web preview.
 *
 * The plugin client talks to `window.electronAPI.plugins` (see
 * src/plugins/pluginClient.ts), so the plugin surface is nested accordingly.
 * @param {Array<object>} plugins - InstalledPlugin-shaped records for the registry.
 */
function installElectronStub(plugins) {
  const emptyMarketplace = { sources: [], entries: [] };
  const mutationError = { code: 'unsupported', message: 'preview stub' };
  // gh-accounts safeStorage simulation (desktop default posture): the v19
  // persistence strips persisted PATs and moves them to the desktop secure
  // store; a faithful in-memory store keeps seeded sessions authenticated so
  // scenes render the real shell instead of falling back to the login page.
  const ghTokenStore = { tokens: {} };
  const base = {
    ghAccounts: {
      save: async (tokens) => {
        ghTokenStore.tokens = { ...ghTokenStore.tokens, ...(tokens ?? {}) };
        return { success: true };
      },
      get: async () => ({ status: 'loaded', tokens: { ...ghTokenStore.tokens } }),
      clear: async () => {
        ghTokenStore.tokens = {};
        return { success: true };
      },
    },
    plugins: {
      list: async () => ({ plugins, invalidPlugins: [] }),
      installFromDirectory: async () => ({ success: false, error: mutationError }),
      enable: async () => ({ success: false, error: mutationError }),
      disable: async () => ({ success: false, error: mutationError }),
      uninstall: async () => ({ success: false, error: mutationError }),
      getPage: async () => ({ success: false, error: mutationError }),
      getSearchEndpoint: async () => ({ endpoint: null }),
      configureWebSearch: async () => ({ success: false, error: mutationError }),
      marketplace: {
        getState: async () => emptyMarketplace,
        addSource: async () => ({ success: false, error: mutationError }),
        updateSource: async () => ({ success: false, error: mutationError }),
        removeSource: async () => ({ success: false, error: mutationError }),
        refresh: async () => ({ success: false, error: mutationError }),
      },
    },
  };
  // Any other IPC surface (MCP bridge, desktop prefs, update checks, …) gets a
  // callable that resolves empty and can be nested arbitrarily, so panels
  // render their UI instead of crashing on a missing method.
  const anyCall = new Proxy(function stubCall() {}, {
    get(target, prop) {
      if (prop === 'then') return undefined;
      if (prop === 'desktop') return undefined;
      return anyCall;
    },
    apply() {
      return Promise.resolve({});
    },
  });
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: new Proxy(base, {
      get(target, prop) {
        if (prop === 'then' || prop === 'desktop') return undefined;
        if (prop in target) return target[prop];
        return anyCall;
      },
    }),
  });
}

/**
 * In-page stand-in for the plugin host bridge — the other half of what
 * PluginPageViewer does in the real app. Plugin pages postMessage
 * `plugin-page:request` and stall until a `plugin-page:response` arrives, so
 * without a host, storage reads and metric fetches hang forever and the
 * screenshot would capture endless spinners.
 *
 * Runs inside the page (page.evaluate). Answers storage/clipboard from an
 * in-memory map, GitHub endpoints from the demo fixture, and everything else
 * with a clean failure so panels settle into their empty/error states instead
 * of spinning. Value shapes mirror the host: network.request resolves
 * `{status, body, acct}` (4xx → success:false, 202 → body:null), and
 * repositories.search resolves a plain repository array.
 * @param {object} params - Fixture data and seeded storage entries.
 */
function installPluginHostResponder({ repositories, releasesByRepositoryId, storageSeed }) {
  const storage = new Map(Object.entries(storageSeed ?? {}));
  const reposByFullName = new Map(repositories.map((repo) => [repo.full_name, repo]));
  const acct = 'preview';
  const userAvatar = `data:image/svg+xml;utf8,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" rx="32" fill="#4c5fd5"/><text x="32" y="40" font-size="28" text-anchor="middle" fill="#fff" font-family="sans-serif">${(repositories[0]?.full_name ?? 'g/s')[0].toUpperCase()}</text></svg>`,
  )}`;

  // Deterministic stand-ins for GitHub's stats endpoints (which answer 202
  // "computing" until warmed up): pages would retry 202s forever, so hand out
  // plausible fixed data instead.
  const baseWeek = Math.floor(Date.UTC(2026, 0, 5) / 1000);
  const commitActivity = Array.from({ length: 52 }, (_, i) => {
    const days = Array.from({ length: 7 }, (_, d) => (i * 13 + d * 7) % 9);
    return { days, total: days.reduce((sum, n) => sum + n, 0), week: baseWeek + i * 604800 };
  });
  // Tuple format the page charts: [week epoch, additions, deletions].
  const codeFrequency = Array.from({ length: 52 }, (_, i) => [
    baseWeek + i * 604800,
    ((i * 11) % 17) * 6,
    -(((i * 7) % 11) * 3),
  ]);
  const ownerLogin = (repositories[0]?.full_name ?? 'o/r').split('/')[0];
  const contributors = [
    {
      login: ownerLogin,
      id: 1,
      contributions: 412,
      avatar_url: userAvatar,
      html_url: `https://github.com/${ownerLogin}`,
      type: 'User',
    },
    {
      login: 'demo-contributor',
      id: 2,
      contributions: 87,
      avatar_url: userAvatar,
      html_url: 'https://github.com/demo-contributor',
      type: 'User',
    },
  ];
  const languages = { TypeScript: 64200, JavaScript: 21400, CSS: 8100, Shell: 1250 };
  const communityProfile = {
    files: { readme: {}, license: {}, contributing: {}, code_of_conduct: {} },
    health_percentage: 92,
  };

  const respondNetwork = (args) => {
    const path = String(args?.path ?? '/');
    const httpError = (status) => ({
      success: false,
      error: {
        code: 'PLUGIN_NETWORK_HTTP_ERROR',
        message: `GitHub API returned ${status} for ${path}`,
      },
    });
    const repoMatch = path.match(/^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/);
    if (repoMatch) {
      const fullName = `${repoMatch[1]}/${repoMatch[2]}`;
      const rest = repoMatch[3] ?? '';
      if (!rest) {
        // The real host normalizes 4xx/5xx to a success:false bridge error;
        // plugins branch on `success`, so a 404 must not look like data.
        const repo = reposByFullName.get(fullName);
        return repo ? { success: true, value: { status: 200, body: repo, acct } } : httpError(404);
      }
      if (rest === '/releases') {
        const repo = reposByFullName.get(fullName);
        return {
          success: true,
          value: { status: 200, body: repo ? (releasesByRepositoryId[repo.id] ?? []) : [], acct },
        };
      }
      if (rest === '/pulls' || rest.startsWith('/pulls?')) {
        return { success: true, value: { status: 200, body: [], acct } };
      }
      if (rest === '/stats/commit_activity')
        return { success: true, value: { status: 200, body: commitActivity, acct } };
      if (rest === '/stats/code_frequency')
        return { success: true, value: { status: 200, body: codeFrequency, acct } };
      if (rest === '/contributors')
        return { success: true, value: { status: 200, body: contributors, acct } };
      if (rest === '/languages')
        return { success: true, value: { status: 200, body: languages, acct } };
      if (rest === '/community/profile')
        return { success: true, value: { status: 200, body: communityProfile, acct } };
      if (rest === '/security-advisories')
        return { success: true, value: { status: 200, body: [], acct } };
      // Anything else: GitHub answers 202 while computing; the pages render
      // that as a computing state instead of hanging or erroring.
      return { success: true, value: { status: 202, body: null, acct } };
    }
    const userMatch = path.match(/^\/users\/([^/]+)$/);
    if (userMatch) {
      return {
        success: true,
        value: {
          status: 200,
          body: {
            login: userMatch[1],
            html_url: `https://github.com/${userMatch[1]}`,
            avatar_url: userAvatar,
          },
          acct,
        },
      };
    }
    return { success: true, value: { status: 202, body: null, acct } };
  };

  // Readiness signal: track when the LAST NEW request signature appeared.
  // A page still fetching fresh metrics/keys during initial load keeps
  // producing new signatures; a page that repeats identical background
  // requests forever (polling) stops producing them, so it still settles.
  const seenSignatures = new Set();
  window.__pluginHostLastNewRequestAt = Date.now();

  window.addEventListener('message', (event) => {
    const data = event.data;
    if (!data || typeof data !== 'object' || data.type !== 'plugin-page:request') return;
    if (event.source !== window.parent) return;
    const a = data.args ?? {};
    const sig = `${data.method}:${a.key ?? a.path ?? a.query ?? ''}`;
    if (!seenSignatures.has(sig)) {
      seenSignatures.add(sig);
      window.__pluginHostLastNewRequestAt = Date.now();
    }
    const reply = (payload) => {
      window.parent.postMessage(
        {
          type: 'plugin-page:response',
          pluginId: data.pluginId,
          pageId: data.pageId,
          requestId: data.requestId,
          token: data.token,
          ...payload,
        },
        '*',
      );
    };
    const { method, args } = data;
    try {
      if (method === 'storage.get')
        return reply({ success: true, value: storage.get(String(args?.key)) ?? null });
      if (method === 'storage.set') {
        storage.set(String(args?.key), args?.value);
        return reply({ success: true, value: { ok: true } });
      }
      if (method === 'storage.delete') {
        storage.delete(String(args?.key));
        return reply({ success: true, value: { ok: true } });
      }
      if (method === 'clipboard.write' || method === 'clipboard.writeImage') {
        return reply({ success: true, value: { ok: true } });
      }
      if (method === 'network.request') return reply(respondNetwork(args));
      if (method === 'repositories.search') {
        const query = String(args?.query ?? '').toLowerCase();
        const limit = Number(args?.limit ?? 20);
        const found = repositories
          .filter((repo) => !query || repo.full_name.toLowerCase().includes(query))
          .slice(0, Number.isFinite(limit) ? limit : 20);
        return reply({ success: true, value: found });
      }
      if (method === 'ai.generate' || method === 'web.search') {
        return reply({
          success: false,
          error: { code: 'AI_UNAVAILABLE', message: 'preview stub has no AI provider' },
        });
      }
      return reply({
        success: false,
        error: { code: 'UNSUPPORTED_METHOD', message: `preview stub does not implement ${method}` },
      });
    } catch (error) {
      return reply({
        success: false,
        error: { code: 'STUB_ERROR', message: String(error?.message ?? error) },
      });
    }
  });
}

/**
 * Wait until the requested consolidated settings section panel (and optional
 * nested sub-tab) is active in the DOM. Fails loudly rather than silently
 * shooting the General tab when sessionStorage navigation does not take effect.
 * @param {import('playwright').Page} page - Active Playwright page.
 * @param {object} scene - Settings scene configuration.
 */
async function waitForSettingsTab(page, scene) {
  const expectedPanelId = `settings-tabpanel-${scene.settingsSection ?? scene.settingsTab}`;
  const expectedSubTab = scene.settingsSubTab ?? null;
  const matched = await page
    .waitForFunction(
      ({ wantPanelId, wantSubTab }) => {
        const panel = document.querySelector('[data-settings-sections]');
        if ((panel?.getAttribute('id') ?? '') !== wantPanelId) return false;
        if (wantSubTab) {
          const subTab = document.querySelector(
            `#settings-subtab-${wantSubTab}[aria-selected="true"]`,
          );
          if (!subTab) return false;
        }
        return true;
      },
      { wantPanelId: expectedPanelId, wantSubTab: expectedSubTab },
      { timeout: 15_000, polling: 100 },
    )
    .then(() => true)
    .catch(() => false);
  if (!matched) {
    const diag = await page.evaluate(
      (wantSubTab) => ({
        panelId: document.querySelector('[data-settings-sections]')?.getAttribute('id') ?? 'none',
        subTabSelected: wantSubTab
          ? (document
              .querySelector(`#settings-subtab-${wantSubTab}`)
              ?.getAttribute('aria-selected') ?? 'missing')
          : null,
      }),
      expectedSubTab,
    );
    const subTabMsg = expectedSubTab
      ? ` and sub-tab "#settings-subtab-${expectedSubTab}[aria-selected=\\"true\\"]" (saw aria-selected="${diag.subTabSelected}")`
      : '';
    throw new Error(
      `${scene.name}: expected active settings tab "${expectedPanelId}" (saw "${diag.panelId}")${subTabMsg}`,
    );
  }
}

/**
 * Take a screenshot for a single scene inside a hermetic browser context.
 * @param {import('playwright').Browser} browser - Active Playwright browser instance.
 * @param {object} baseState - Base demo state fixture.
 * @param {object} scene - Scene configuration describing views and store overrides.
 * @param {string} url - Base preview server URL.
 * @param {string} outDir - Directory where the screenshot PNG will be saved.
 * @param {ReturnType<typeof createLocaleResolver>} localeResolver - Preview server locale resolver.
 * @returns {Promise<Array<{ scene: string, path: string }>>} Screenshot records: the base scene (when `scene.captureBase !== false`), then any interaction variants (skipped ones omitted).
 */
async function shootScene(browser, baseState, scene, url, outDir, localeResolver) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    colorScheme: scene.themeMode ?? 'light',
  });
  const page = await context.newPage();
  const shotPath = path.join(outDir, `${scene.name}.png`);
  try {
    if (scene.pluginUrl) {
      const origin = new URL(url).origin;
      const targetUrl = new URL(scene.pluginUrl, url).href;
      await page.route('**/*', (route) => {
        const reqUrl = route.request().url();
        if (reqUrl.startsWith(origin)) return route.continue();
        return route.abort();
      });
      const response = await page.goto(targetUrl, { waitUntil: 'load', timeout: 30_000 });
      if (!response || !response.ok()) {
        console.warn(
          `  ⚠ ${scene.name} skipped: plugin asset not available at ${scene.pluginUrl} (${response?.status() ?? 'no response'})`,
        );
        // Array contract: an empty record list skips the scene while main's
        // per-record loop keeps processing the remaining scenes.
        return [];
      }
      const demoRepo = baseState.repositories?.[0] ?? {
        id: 1,
        name: 'GithubStarsManager',
        full_name: 'AmintaCCCP/GithubStarsManager',
        description: 'GitHub Stars Manager demo repository',
        stargazers_count: 1234,
        forks_count: 56,
        language: 'TypeScript',
      };
      // Emulate the host bridge before init so the page's first storage read
      // and metric fetch settle: seed the custom-fields document for the demo
      // repository and hand the demo fixture to the network responder.
      const releasesByRepositoryId = {};
      for (const release of baseState.releases ?? []) {
        (releasesByRepositoryId[release.repository?.id] ??= []).push(release);
      }
      await page.evaluate(installPluginHostResponder, {
        repositories: baseState.repositories ?? [],
        releasesByRepositoryId,
        storageSeed: {
          [`fields:${demoRepo.id}`]: {
            schema: 1,
            fields: [
              { id: 'f-upstream', type: 'text', name: '上游跟踪', value: '每周一同步上游 release' },
              {
                id: 'f-eval',
                type: 'note',
                name: '评估备注',
                value: '演示数据：推理速度优秀， license 已确认。',
                format: 'markdown',
              },
              {
                id: 'f-doc',
                type: 'link',
                name: '文档',
                value: 'https://github.com/ollama/ollama#readme',
              },
            ],
          },
        },
      });
      await page.evaluate(
        ({ pluginId, pageId, repo }) => {
          window.postMessage(
            {
              type: 'plugin-page:init',
              pluginId,
              pageId,
              token: 'preview-token',
              context: {
                repository: repo,
                language: 'zh',
                theme: 'light',
              },
            },
            '*',
          );
        },
        { pluginId: scene.pluginId, pageId: scene.pageId, repo: demoRepo },
      );
      if (scene.readySelector) {
        await page.waitForSelector(scene.readySelector, { timeout: 15_000 });
      } else {
        await page.waitForFunction(
          () => !!document.body && document.body.innerText.trim().length > 0,
          null,
          { timeout: 15_000 },
        );
      }
      // Explicit readiness beyond the shell: a static title would pass the
      // checks above while bridge data is still loading. Wait until no NEW
      // request signature has appeared for a moment — fresh fetches keep the
      // signature set growing (initial load ongoing), while a page that
      // repeats identical background requests settles. A page that keeps
      // producing new signatures fails the scene instead of publishing an
      // unfinished screenshot.
      await page.waitForFunction(
        () => {
          const last = window.__pluginHostLastNewRequestAt || 0;
          return last > 0 && Date.now() - last >= 1500;
        },
        null,
        { timeout: 45_000, polling: 250 },
      );
      await page
        .waitForFunction(() => document.fonts.status === 'loaded', null, { timeout: 10_000 })
        .catch(() => {});
      await page.waitForTimeout(scene.settleMs ?? 600);
      await page.screenshot({ path: shotPath, fullPage: true });
      console.log(`  ✓ ${scene.name} -> ${shotPath}`);
      // Plugin pages are standalone documents; no interaction variants exist
      // for them.
      return [
        {
          scene: scene.name,
          path: shotPath,
          ...(scene.pluginSlug ? { pluginSlug: scene.pluginSlug, pageId: scene.pageId } : {}),
        },
      ];
    }

    await page.addInitScript(installElectronStub, scene.plugins ?? []);
    await gotoForSeeding(page, url);
    const seedState = {
      ...baseState,
      ...scene,
      currentView: scene.currentView,
      themeMode: scene.themeMode,
    };
    if (scene.loginScreen) {
      // Log out: the app then renders the LoginScreen instead of the shell.
      seedState.isAuthenticated = false;
      seedState.githubToken = '';
      seedState.user = null;
    }
    const accountScope =
      typeof baseState.user?.id === 'number' ? String(baseState.user.id) : 'default';
    const auxDemoData = scene.loginScreen
      ? null
      : {
          localSnippets: [
            {
              id: 'local-snippet-docker-compose',
              description: '本地离线片段：生产环境 Docker Compose 健康检查模板',
              public: false,
              html_url: '',
              created_at: '2026-10-12T08:20:00Z',
              updated_at: '2026-10-31T08:10:00Z',
              localUpdatedAt: '2026-10-31T08:10:00Z',
              storageScope: 'local',
              comments: 0,
              files: {
                'docker-compose.healthcheck.yml': {
                  filename: 'docker-compose.healthcheck.yml',
                  type: 'text/yaml',
                  language: 'YAML',
                  size: 486,
                  content:
                    'services:\n  api:\n    image: ghcr.io/demo/service:latest\n    healthcheck:\n      test: ["CMD", "curl", "-f", "http://127.0.0.1:8080/health"]\n      interval: 15s\n      timeout: 3s\n      retries: 3\n',
                },
              },
            },
            {
              id: 'local-snippet-git-bisect',
              description: '本地离线片段：Git Bisect 自动化定位回归脚本',
              public: false,
              html_url: '',
              created_at: '2026-10-05T14:15:00Z',
              updated_at: '2026-10-29T17:40:00Z',
              localUpdatedAt: '2026-10-29T17:40:00Z',
              storageScope: 'local',
              comments: 0,
              files: {
                'bisect-run.sh': {
                  filename: 'bisect-run.sh',
                  type: 'text/x-shellscript',
                  language: 'Shell',
                  size: 312,
                  content:
                    '#!/usr/bin/env bash\nset -euo pipefail\ngit bisect start HEAD v0.9.0\ngit bisect run npm run test:run -- --bail\n',
                },
              },
            },
          ],
          gistFolderSnapshot: {
            folders: [
              {
                id: 'folder-eng',
                name: '工程效率',
                parentId: null,
                sortOrder: 0,
                createdAt: '2026-09-01T08:00:00Z',
                updatedAt: '2026-10-20T08:00:00Z',
              },
              {
                id: 'folder-frontend',
                name: '前端与样式',
                parentId: 'folder-eng',
                sortOrder: 0,
                createdAt: '2026-09-02T08:00:00Z',
                updatedAt: '2026-10-21T08:00:00Z',
              },
              {
                id: 'folder-testing',
                name: '测试与自动化',
                parentId: 'folder-eng',
                sortOrder: 1,
                createdAt: '2026-09-05T08:00:00Z',
                updatedAt: '2026-10-22T08:00:00Z',
              },
              {
                id: 'folder-ops',
                name: '运维与部署',
                parentId: null,
                sortOrder: 1,
                createdAt: '2026-09-10T08:00:00Z',
                updatedAt: '2026-10-25T08:00:00Z',
              },
            ],
            snippetFolderMap: {
              gist102: 'folder-frontend',
              gist103: 'folder-testing',
              gist104: 'folder-frontend',
              'local-snippet-docker-compose': 'folder-ops',
              'local-snippet-git-bisect': 'folder-testing',
            },
          },
          releaseMonitorKey: `gsm:release-monitor:v1:${accountScope}`,
          releaseMonitorSnapshot: {
            config: {
              enabled: true,
              intervalMinutes: 30,
              desktopNotificationEnabled: true,
              aggregateSummary: true,
              quietHours: {
                enabled: true,
                start: '23:00',
                end: '08:00',
                webhookPolicy: 'digest_after',
              },
              webhooks: [
                {
                  id: 'wh-local-lan',
                  name: '局域网通知网关',
                  type: 'generic',
                  url: 'http://192.168.1.50:8787/hooks/releases',
                  enabled: true,
                },
                {
                  id: 'wh-discord-ops',
                  name: 'Discord Ops 频道',
                  type: 'discord',
                  url: 'https://discord.com/api/webhooks/000000000000000000/demo-placeholder-token',
                  enabled: true,
                },
              ],
            },
            repoRules: {},
            repoHealth: {},
            failedDeliveries: [
              {
                id: 'fail-demo-1',
                webhookId: 'wh-local-lan',
                webhookName: '局域网通知网关',
                webhookType: 'generic',
                repoFullName: 'ollama/ollama',
                tagName: 'v0.14.2',
                error: 'HTTP 502 Bad Gateway',
                errorCategory: 'server_error',
                statusCode: 502,
                failedAt: '2026-10-31T08:12:00.000Z',
                payload: {
                  event: 'release.published',
                  repository: 'ollama/ollama',
                  tag: 'v0.14.2',
                },
              },
            ],
          },
          periodicDigestConfigKey: `gsm:release-periodic-digest-config:v1:${accountScope}`,
          periodicDigestConfig: baseState.periodicDigest ?? {
            enabled: true,
            cadence: 'weekly',
            time: '09:00',
            weekday: 1,
            includeUnreadOnly: false,
            deliverToWebhooks: true,
            deliverDesktopNotification: true,
            lastGeneratedAt: '2026-10-31T08:00:00.000Z',
          },
          periodicDigestLatestKey: `gsm:release-periodic-digest-latest:v1:${accountScope}`,
          periodicDigestLatest: {
            id: 'digest-demo-weekly-1',
            cadence: 'weekly',
            generatedAt: '2026-10-31T08:00:00.000Z',
            periodStart: '2026-10-24T08:00:00.000Z',
            periodEnd: '2026-10-31T08:00:00.000Z',
            source: 'ai',
            markdown:
              '## 本周 Release 周期简报（2026-10-24 ~ 2026-10-31）\n\n### 安全修复（高优先级）\n- **ollama/ollama `v0.14.2`**：修复归档清单导入时的路径穿越风险（`CVE-2026-41205` / `GHSA-demo-9541-x8k2`），建议尽快升级本地推理节点。\n\n### 破坏性变更\n- **vitejs/vite `v7.4.0`**：**BREAKING CHANGE** 停止支持 Node.js 18，最低运行环境提升至 Node.js 20.19+；新脚手架默认启用 Rolldown-vite。\n\n### 常规特性更新\n- **microsoft/playwright `v1.58.0`**：优化 Trace Viewer 性能并新增 `expect.toHaveAccessibleDescription` 断言。',
            stats: {
              totalReleases: 3,
              repoCount: 3,
              securityFixCount: 1,
              breakingChangeCount: 1,
            },
            entries: [
              {
                releaseId: 501001,
                repoFullName: 'ollama/ollama',
                tagName: 'v0.14.2',
                releaseName: 'v0.14.2',
                publishedAt: '2026-10-28T09:15:00Z',
                htmlUrl: 'https://github.com/ollama/ollama/releases/tag/v0.14.2',
                hasSecurityFix: true,
                hasBreakingChange: false,
                cveIds: ['CVE-2026-41205'],
                ghsaIds: ['GHSA-demo-9541-x8k2'],
                securityIdentifiers: ['CVE-2026-41205', 'GHSA-demo-9541-x8k2'],
                securityHighlights: [
                  'Harden archive manifest extraction to prevent path traversal (CVE-2026-41205 / GHSA-demo-9541-x8k2)',
                ],
                breakingHighlights: [],
                bodyExcerpt: 'Security Fixes: CVE-2026-41205 / GHSA-demo-9541-x8k2',
              },
              {
                releaseId: 501003,
                repoFullName: 'vitejs/vite',
                tagName: 'v7.4.0',
                releaseName: 'v7.4.0',
                publishedAt: '2026-10-26T08:00:00Z',
                htmlUrl: 'https://github.com/vitejs/vite/releases/tag/v7.4.0',
                hasSecurityFix: false,
                hasBreakingChange: true,
                cveIds: [],
                ghsaIds: [],
                securityIdentifiers: [],
                securityHighlights: [],
                breakingHighlights: [
                  'Drop Node.js 18 support; minimum runtime is now Node.js 20.19+',
                ],
                bodyExcerpt: 'BREAKING CHANGE: Drop Node.js 18 support',
              },
              {
                releaseId: 501004,
                repoFullName: 'microsoft/playwright',
                tagName: 'v1.58.0',
                releaseName: 'v1.58.0',
                publishedAt: '2026-10-30T16:20:00Z',
                htmlUrl: 'https://github.com/microsoft/playwright/releases/tag/v1.58.0',
                hasSecurityFix: false,
                hasBreakingChange: false,
                cveIds: [],
                ghsaIds: [],
                securityIdentifiers: [],
                securityHighlights: [],
                breakingHighlights: [],
                bodyExcerpt: 'Trace viewer performance improvements',
              },
            ],
            webhookDeliveredAt: '2026-10-31T08:00:12.000Z',
          },
        };
    const seeded = await page.evaluate(seedPersistedState, {
      state: seedState,
      version: PERSIST_VERSION,
      aux: auxDemoData,
    });
    if (!seeded.indexedDB) {
      console.warn(`  (${scene.name}) IndexedDB unavailable; seeded via localStorage fallback`);
    }
    // Navigate to the scene's Settings tab before the app boots: the panel
    // reads this one-shot key on mount. No-op for non-settings scenes.
    if (scene.settingsTab) {
      await page.evaluate(
        (tab) => sessionStorage.setItem('gsm:pending-settings-tab', tab),
        scene.settingsTab,
      );
    }
    // Seed is durable now; release the phase-1 blocking routes.
    await page.unroute('**/*');
    // App phase: serve same-origin (preview server) requests, answer GitHub
    // API calls from the demo fixture, and abort everything else so no real
    // network call can influence the screenshots.
    const origin = new URL(url).origin;
    const handleGitHubApi = buildGitHubApiMock(baseState);
    await page.route('**/*', (route) => {
      const requestUrl = route.request().url();
      if (requestUrl.startsWith(origin)) return route.continue();
      if (
        requestUrl.startsWith('https://api.github.com/') ||
        requestUrl.startsWith('https://mshibanami.github.io/')
      ) {
        return handleGitHubApi(route);
      }
      return route.abort();
    });
    await page.reload({ waitUntil: 'load', timeout: 60_000 });

    if (scene.loginScreen) {
      // The login page replaces the whole shell — wait for its own content
      // instead of .ui-shell / main.app-main. The token input only exists
      // once the real form has hydrated; a Suspense "Loading..." frame would
      // satisfy a text-based check.
      await page.waitForSelector('#root input', { timeout: 60_000 });
      await page
        .waitForFunction(() => document.fonts.status === 'loaded', null, { timeout: 15_000 })
        .catch(() => {});
      await page.waitForTimeout(scene.settleMs ?? 800);
      const baseResults = [];
      if (scene.captureBase !== false) {
        await page.screenshot({ path: shotPath, fullPage: true });
        console.log(`  ✓ ${scene.name} -> ${shotPath}`);
        baseResults.push({ scene: scene.name, path: shotPath });
      }
      return await finishScene(page, scene, baseResults, baseState, localeResolver, outDir);
    }

    // The app shell renders only after hydration; wait for it, then for real
    // view content: no Suspense fallback ([role="status"] "Loading..." frame)
    // may remain. A timeout fails the run instead of shipping a loading shot.
    await page.waitForSelector('.ui-shell', { timeout: 60_000 });
    await page.waitForSelector('main.app-main', { timeout: 30_000 });
    await page.waitForFunction(
      () => {
        const main = document.querySelector('main.app-main');
        return (
          !!main &&
          (main.innerText ?? '').trim().length > 0 &&
          !main.querySelector('[role="status"]')
        );
      },
      null,
      { timeout: 45_000, polling: 250 },
    );
    // The requested settings tab must actually be active (sessionStorage
    // navigation worked); the panel applies it right after mount, so poll
    // briefly — and fail loudly rather than shoot the General tab.
    if (scene.settingsTab) {
      await waitForSettingsTab(page, scene);
    }
    await page.waitForFunction(() => document.fonts.status === 'loaded', null, { timeout: 15_000 });
    await page.waitForTimeout(scene.settleMs ?? 800);

    const baseResults = [];
    if (scene.captureBase !== false) {
      await page.screenshot({ path: shotPath, fullPage: !scene.viewportOnly });
      console.log(`  ✓ ${scene.name} -> ${shotPath}`);
      baseResults.push({ scene: scene.name, path: shotPath });
    }
    return await finishScene(page, scene, baseResults, baseState, localeResolver, outDir);
  } finally {
    await context.close();
  }
}

/**
 * Bring the base scene's page back to its settled state between variants.
 * Variants run sequentially in one browser context, and an open dialog traps
 * focus and blocks every later variant's clicks — reload the document (routes
 * and the seeded IndexedDB persist) and repeat the base scene's readiness
 * waits so each variant starts from the default render.
 * @param {import('playwright').Page} page - The base scene's page.
 * @param {object} scene - The base scene configuration.
 */
async function resetPageForVariant(page, scene) {
  if (scene.settingsTab) {
    await page.evaluate(
      (tab) => sessionStorage.setItem('gsm:pending-settings-tab', tab),
      scene.settingsTab,
    );
  }
  await page.reload({ waitUntil: 'load', timeout: 60_000 });
  if (scene.loginScreen) {
    await page.waitForSelector('#root input', { timeout: 60_000 });
    await page
      .waitForFunction(() => document.fonts.status === 'loaded', null, { timeout: 15_000 })
      .catch(() => {});
  } else {
    await page.waitForSelector('.ui-shell', { timeout: 60_000 });
    await page.waitForSelector('main.app-main', { timeout: 30_000 });
    await page.waitForFunction(
      () => {
        const main = document.querySelector('main.app-main');
        return (
          !!main &&
          (main.innerText ?? '').trim().length > 0 &&
          !main.querySelector('[role="status"]')
        );
      },
      null,
      { timeout: 45_000, polling: 250 },
    );
    if (scene.settingsTab) {
      await waitForSettingsTab(page, scene);
    }
    await page.waitForFunction(() => document.fonts.status === 'loaded', null, { timeout: 15_000 });
  }
  await page.waitForTimeout(scene.settleMs ?? 800);
}

/**
 * Append a scene's interaction variant shots (if any) to its base record.
 * Subsequent variants run from a freshly reloaded default render (see
 * resetPageForVariant) so an earlier variant's open dialog cannot block the
 * next one's clicks.
 * @param {import('playwright').Page} page - The base scene's settled page.
 * @param {object} scene - Scene configuration, possibly carrying `variants`.
 * @param {Array<{ scene: string, path: string }>} results - Base shot records.
 * @param {object} baseState - Base demo fixture (for fixture-indexed steps).
 * @param {ReturnType<typeof createLocaleResolver>} localeResolver - Preview server locale resolver.
 * @param {string} outDir - Directory where variant PNGs will be saved.
 * @returns {Promise<Array<{ scene: string, path: string }>>} All shot records.
 */
async function finishScene(page, scene, results, baseState, localeResolver, outDir) {
  const variants = scene.variants ?? [];
  for (let i = 0; i < variants.length; i += 1) {
    const variant = variants[i];
    if (i > 0) {
      try {
        await resetPageForVariant(page, scene);
      } catch (error) {
        // A failed reset (reload/ready timeout) must not abort the run: skip
        // this variant, keep earlier screenshots, and let the next variant
        // attempt its own reset.
        console.warn(
          `  ⚠ ${variant.spec} skipped: variant reset failed: ${error.message.split('\n')[0]}`,
        );
        continue;
      }
    }
    const variantResult = await shootVariant(page, variant.spec, baseState, localeResolver, outDir);
    if (variantResult) results.push(variantResult);
  }
  return results;
}

/**
 * Main entry point for the screenshot recording runner.
 */
async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args) return;

  let staticScenes = SCENES.map((s) => ({
    ...s,
    captureBase: true,
    viewportOnly: args.viewportOnly,
  }));
  let pluginSlugs = [];
  if (args.only && args.only.length > 0) {
    const split = splitOnlySpecs(args.only);
    if (!split) return;
    pluginSlugs = split.pluginSlugs;
    // With `all` every static scene runs; otherwise only the requested ones —
    // a spec list of just plugin:<slug> specs must not fall back to shooting
    // everything. A requested variant boots its base scene's context, but only
    // emits the base scene screenshot if the base scene itself was requested.
    if (!split.wantsAll) {
      const explicitBase = new Set(split.staticNames);
      const selected = new Set(split.staticNames);
      for (const spec of split.variantSpecs) {
        const variant = SCENE_VARIANTS.find((v) => v.spec === spec);
        if (variant) selected.add(variant.baseScene);
      }
      staticScenes = SCENES.filter((s) => selected.has(s.name)).map((s) => ({
        ...s,
        captureBase: explicitBase.has(s.name),
        viewportOnly: args.viewportOnly,
      }));
    }
    // Variants only run when explicitly requested: `all` and global-chrome
    // expansion shoot the default renders; detect attaches variants per
    // changed file, not per page.
    const wantedVariants = split.wantsAll
      ? []
      : SCENE_VARIANTS.filter((v) => split.variantSpecs.includes(v.spec));
    for (const scene of staticScenes) {
      const sceneVariants = wantedVariants.filter((v) => v.baseScene === scene.name);
      if (sceneVariants.length > 0) scene.variants = sceneVariants;
    }
  }

  const baseState = JSON.parse(
    await readFile(path.join(SCRIPT_DIR, 'fixtures', 'demo-state.json'), 'utf8'),
  );

  // Resolve plugin specs against the built bundle before any browser work.
  const pluginScenes =
    pluginSlugs.length > 0 ? await resolvePluginScenes(args.url, pluginSlugs) : [];
  // Electron-only settings tabs need a populated registry: build the stub's
  // plugin list from every manifest the bundle ships.
  if (staticScenes.some((s) => s.electronStub)) {
    const bundled = await listBundledPlugins(args.url);
    const manifests = await Promise.all(
      bundled.map(async (slug) => ({
        slug,
        manifest: await fetchJson(
          new URL(`/plugins/${encodeURIComponent(slug)}/manifest.json`, args.url).href,
        ),
      })),
    );
    const stubPlugins = manifests
      .filter((entry) => entry.manifest && typeof entry.manifest === 'object')
      .map((entry) => ({
        directoryName: entry.slug,
        manifest: entry.manifest,
        enabled: true,
        status: 'active',
        grantedPermissions: Array.isArray(entry.manifest.permissions)
          ? entry.manifest.permissions
          : [],
      }));
    for (const scene of staticScenes) {
      if (scene.electronStub) scene.plugins = stubPlugins;
    }
    if (stubPlugins.length === 0) {
      console.warn(
        '  ⚠ no plugin manifests served under /plugins; electron-only settings scenes will show an empty registry',
      );
    }
  }

  const localeResolver = createLocaleResolver(args.url);
  const variantLocaleKeys = [];
  for (const scene of staticScenes) {
    for (const variant of scene.variants ?? []) {
      const action = VARIANT_ACTIONS[variant.spec];
      if (!action) continue;
      for (const step of action.steps ?? []) {
        if (step.clickLocaleKey) variantLocaleKeys.push(step.clickLocaleKey);
      }
      if (action.readyLocaleKey) variantLocaleKeys.push(action.readyLocaleKey);
    }
  }
  if (variantLocaleKeys.length > 0) {
    // Fail fast before launching Chromium if the served bundle is missing
    // zh locale bundles, preventing silent skips of all locale-driven variants.
    await localeResolver.assertLocaleBundlesReachable(collectLocaleNamespaces(variantLocaleKeys));
  }

  // Start from an empty output directory: the output path lives under
  // $RUNNER_TEMP where PR code (npm postinstall) has already run, so a stale
  // or planted file must never survive into the uploaded artifact.
  await rm(args.out, { recursive: true, force: true });
  await mkdir(args.out, { recursive: true });

  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?.trim() || undefined;
  const browser = await chromium.launch(executablePath ? { executablePath } : undefined);
  const results = [];
  try {
    for (const scene of [...staticScenes, ...pluginScenes]) {
      for (const result of await shootScene(
        browser,
        baseState,
        scene,
        args.url,
        args.out,
        localeResolver,
      )) {
        if (result) results.push(result);
      }
    }
  } finally {
    await browser.close();
  }
  await writeFile(path.join(args.out, 'scenes.json'), `${JSON.stringify(results, null, 2)}\n`);
  console.log(`Done: ${results.length} screenshot(s) in ${args.out}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
