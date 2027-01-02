import { defineConfig, globalIgnores } from 'eslint/config';
import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import tseslint from 'typescript-eslint';
import eslintConfigPrettier from 'eslint-config-prettier/flat';

/**
 * Business services a View component may never import directly. These modules own remote
 * calls or Store mutation; they belong behind a hook in src/features/.../hooks/**.
 * See docs/adr/0001-frontend-layering.md for the layering contract.
 *
 * Infrastructure utilities (logger, isElectron/electronProxy, indexedDbStorage,
 * mcpElectronBridge, aiRequestLimiter, discoveryAnalysisStorage) are intentionally NOT
 * banned — they are tools, not orchestration.
 */
const BANNED_COMPONENT_SERVICES = [
  'githubApi',
  'aiService',
  'aiAnalysisHelper',
  'aiAnalysisOptimizer',
  'vectorSearchService',
  'autoSync',
  'webdavService',
  'backendAdapter',
  'rpcDownloadService',
  'githubApiFactory',
  'updateService',
  'translateService',
];

// Static-import ban patterns for no-restricted-imports.
const BANNED_COMPONENT_SERVICE_IMPORTS = BANNED_COMPONENT_SERVICES.map(
  (name) => `**/services/${name}`,
);

// Dynamic-import (ImportExpression) selectors for no-restricted-syntax. esquery's regex
// attribute does not accept unescaped parens, so we emit one selector per service rather
// than one alternation. Each matches a dynamic import() whose specifier ends in
// .../services/<name>. Keep in sync with scripts/check-boundaries.cjs.
const BANNED_COMPONENT_SERVICE_DYNAMIC_SELECTORS = BANNED_COMPONENT_SERVICES.map(
  (name) => `ImportExpression > Literal[value=/\\/services\\/${name}$/]`,
);

const BANNED_DATE_FNS_LOCALE_IMPORT_PATTERN = {
  group: ['date-fns/locale', 'date-fns/locale/*'],
  message:
    'Do not import date-fns/locale directly outside src/i18n/. Use getDateFnsLocale(language) from src/i18n/format.ts instead.',
};

const BANNED_DATE_FNS_LOCALE_DYNAMIC_SELECTOR = {
  selector: 'ImportExpression > Literal[value=/^date-fns\\/locale(\\/|$)/]',
  message:
    'Do not dynamically import() date-fns/locale outside src/i18n/. Use getDateFnsLocale(language) from src/i18n/format.ts instead.',
};

const BANNED_GITHUB_API_NEW_SELECTOR = {
  selector: "NewExpression[callee.name='GitHubApiService']",
  message:
    'Build GitHub API clients with createGitHubApiService(token) from services/githubApiFactory so the route-mode setting (auto/backend/browser) applies. Direct construction skips backend proxying.',
};

const BANNED_REACT_CONTEXT_PROVIDER_SELECTOR = {
  selector:
    "JSXOpeningElement > JSXMemberExpression[object.name=/Context$/][property.name='Provider']",
  message:
    'Use React 19 direct context syntax <MyContext value={...}> instead of deprecated <MyContext.Provider value={...}>.',
};

const BANNED_BINARY_ZH_MESSAGE =
  "Do not branch UI copy or formatting on binary language === 'zh' checks. Use useT/makeT translation keys or a documented adapter in src/i18n/ so all 11 locales stay in parity.";

const BANNED_BARE_LOCALE_METHOD_SELECTORS = [
  {
    selector: "CallExpression[callee.property.name='toLocaleString'][arguments.length=0]",
    message:
      'Do not call bare .toLocaleString() without a locale. Use formatDate/formatNumber/getIntlLocale from src/i18n/format.ts instead.',
  },
  {
    selector: "CallExpression[callee.property.name='toLocaleDateString'][arguments.length=0]",
    message:
      'Do not call bare .toLocaleDateString() without a locale. Use formatDate/getIntlLocale from src/i18n/format.ts instead.',
  },
  {
    selector: "CallExpression[callee.property.name='toLocaleTimeString'][arguments.length=0]",
    message:
      'Do not call bare .toLocaleTimeString() without a locale. Use formatDate/getIntlLocale from src/i18n/format.ts instead.',
  },
];

// Scoped to UI files only (legacy prompt templates in src/services/aiService.ts still branch on
// language === 'zh'); scripts/check-i18n.cjs enforces these rules on diff-added lines across src/.
const BANNED_UI_I18N_SYNTAX_SELECTORS = [
  {
    selector: "BinaryExpression[operator=/^[!=]==?$/][left.name=/language$/i][right.value='zh']",
    message: BANNED_BINARY_ZH_MESSAGE,
  },
  {
    selector:
      "BinaryExpression[operator=/^[!=]==?$/][left.property.name=/language$/i][right.value='zh']",
    message: BANNED_BINARY_ZH_MESSAGE,
  },
  {
    selector: "BinaryExpression[operator=/^[!=]==?$/][left.value='zh'][right.name=/language$/i]",
    message: BANNED_BINARY_ZH_MESSAGE,
  },
  {
    selector:
      "BinaryExpression[operator=/^[!=]==?$/][left.value='zh'][right.property.name=/language$/i]",
    message: BANNED_BINARY_ZH_MESSAGE,
  },
  ...BANNED_BARE_LOCALE_METHOD_SELECTORS,
];

const BANNED_RAW_ERROR_MESSAGE =
  'Do not pass raw error.message or String(error) directly to toast() or setError(). Use useUserFacingError() / useErrorFeedback() / toUserFacingError() from src/utils/userFacingError.ts and log full details via logger.error().';

const BANNED_RAW_ERROR_EXPOSURE_SELECTORS = [
  {
    selector:
      "CallExpression[callee.name=/^(toast|setError)$/] MemberExpression[object.name=/^(err|error)$/][property.name='message']",
    message: BANNED_RAW_ERROR_MESSAGE,
  },
  {
    selector:
      "CallExpression[callee.name=/^(toast|setError)$/] CallExpression[callee.name='String'][arguments.0.name=/^(err|error)$/]",
    message: BANNED_RAW_ERROR_MESSAGE,
  },
];

const BANNED_LOW_CONTRAST_TEXT_MESSAGE =
  'Do not apply alpha modifiers to readable semantic text colors (text-muted-foreground/*, text-tertiary/*, placeholder:text-tertiary/*, or low-opacity text-overlay-foreground/*). Use opaque semantic text tokens (text-tertiary, text-secondary, text-muted-foreground) or >= 80% text-overlay-foreground so WCAG 2.2 SC 1.4.3 (>= 4.5:1) holds across all 32 theme palettes.';

const BANNED_LOW_CONTRAST_TEXT_SELECTORS = [
  {
    selector:
      "JSXOpeningElement:not(:has(JSXAttribute[name.name='aria-hidden'])) > JSXAttribute[name.name='className'] Literal[value=/\\b(?:dark:|hover:|focus:)?text-(?:muted-foreground|tertiary)\\/\\d+/]:not([value=/cursor-not-allowed/])",
    message: BANNED_LOW_CONTRAST_TEXT_MESSAGE,
  },
  {
    selector:
      "JSXOpeningElement:not(:has(JSXAttribute[name.name='aria-hidden'])) > JSXAttribute[name.name='className'] TemplateElement[value.raw=/\\b(?:dark:|hover:|focus:)?text-(?:muted-foreground|tertiary)\\/\\d+/]:not([value.raw=/cursor-not-allowed/])",
    message: BANNED_LOW_CONTRAST_TEXT_MESSAGE,
  },
  {
    selector:
      "JSXAttribute[name.name='className'] Literal[value=/\\bplaceholder:text-tertiary\\/\\d+/]",
    message: BANNED_LOW_CONTRAST_TEXT_MESSAGE,
  },
  {
    selector:
      "JSXAttribute[name.name='className'] TemplateElement[value.raw=/\\bplaceholder:text-tertiary\\/\\d+/]",
    message: BANNED_LOW_CONTRAST_TEXT_MESSAGE,
  },
  {
    selector:
      "JSXOpeningElement:not(:has(JSXAttribute[name.name='aria-hidden'])) > JSXAttribute[name.name='className'] Literal[value=/\\btext-overlay-foreground\\/(?:[0-7]?\\d)\\b/]",
    message: BANNED_LOW_CONTRAST_TEXT_MESSAGE,
  },
  {
    selector:
      "JSXOpeningElement:not(:has(JSXAttribute[name.name='aria-hidden'])) > JSXAttribute[name.name='className'] TemplateElement[value.raw=/\\btext-overlay-foreground\\/(?:[0-7]?\\d)\\b/]",
    message: BANNED_LOW_CONTRAST_TEXT_MESSAGE,
  },
];

export default defineConfig([
  globalIgnores(['dist', 'server/dist', 'examples/plugins/repo-insights/ui/chart.umd.js']),
  {
    extends: [js.configs.recommended, tseslint.configs.recommended],
    files: ['src/**/*.{ts,tsx}', '*.ts'],
    ignores: ['server/**'],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'react-refresh/only-export-components': [
        'warn',
        { allowConstantExport: true, allowExportNames: ['useDialog', 'useOptionalDialog'] },
      ],
      'preserve-caught-error': 'off',
      'no-useless-assignment': 'off',
    },
  },
  {
    extends: [js.configs.recommended],
    files: ['electron/**/*.{js,cjs}', 'scripts/**/*.{js,cjs}'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs',
      globals: globals.node,
    },
  },
  {
    files: ['electron/preload.js'],
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.browser,
      },
    },
  },
  {
    extends: [js.configs.recommended],
    files: ['examples/plugins/*/worker.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs',
      globals: globals.node,
    },
  },
  {
    extends: [js.configs.recommended],
    files: ['examples/plugins/*/ui/**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'script',
      globals: globals.browser,
    },
  },
  {
    files: ['examples/plugins/repo-custom-fields/ui/model.js'],
    languageOptions: {
      globals: {
        ...globals.browser,
        module: 'readonly',
        Buffer: 'readonly',
      },
    },
  },
  {
    files: ['examples/plugins/repo-insights/ui/**/*.js'],
    languageOptions: {
      globals: {
        ...globals.browser,
        Chart: 'readonly',
      },
    },
  },
  {
    extends: [js.configs.recommended],
    files: ['*.js', 'electron/**/*.mjs', 'scripts/**/*.mjs', 'cloudflare-worker/deploy.mjs'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: globals.node,
    },
  },
  {
    files: ['scripts/ui-preview/shoot.mjs', 'scripts/ui-preview/seed.mjs'],
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.browser,
      },
    },
  },
  {
    extends: [js.configs.recommended],
    files: ['cloudflare-worker/worker.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: globals.serviceworker,
    },
  },
  {
    extends: [js.configs.recommended, tseslint.configs.recommended],
    files: ['cloudflare-worker/src/**/*.ts'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: {
        ...globals.serviceworker,
        Vectorize: 'readonly',
        VectorizeVector: 'readonly',
      },
    },
    rules: {
      // Re-enable no-undef (disabled by tseslint.configs.recommended) so Node-only
      // or DOM-only globals fail lint in Cloudflare Worker code.
      'no-undef': 'error',
    },
  },
  {
    extends: [js.configs.recommended, tseslint.configs.recommended],
    files: [
      'server/src/**/*.ts',
      'server/tests/**/*.ts',
      'server/scripts/**/*.ts',
      'server/vitest.config.ts',
    ],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: {
        ...globals.node,
        NodeJS: 'readonly',
        RequestInit: 'readonly',
      },
    },
    rules: {
      // Re-enable no-undef (disabled by tseslint.configs.recommended) so browser-only
      // globals such as window/document fail lint in Node.js backend code.
      'no-undef': 'error',
    },
  },
  {
    extends: [js.configs.recommended, tseslint.configs.recommended],
    files: ['tests/repository-chat-eval/**/*.ts'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: {
        ...globals.node,
        ...globals.browser,
      },
    },
    rules: {
      // Re-enable no-undef so undefined globals fail lint in evaluation tests.
      'no-undef': 'error',
    },
  },
  {
    /**
     * React 19 Context guardrail across production source files and frontend tests:
     * render <MyContext value={...}> directly instead of deprecated <MyContext.Provider>.
     * Non-context Radix primitives (e.g. ToastPrimitive.Provider, TooltipPrimitive.Provider)
     * remain allowed.
     */
    files: ['src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-syntax': ['error', BANNED_REACT_CONTEXT_PROVIDER_SELECTOR],
    },
  },
  {
    /**
     * Route-mode & i18n adapter rule for non-component source modules:
     * - GitHub API clients must be built via createGitHubApiService()
     * - date-fns/locale must only be imported inside src/i18n/
     * Tests and core src/i18n/ adapters are exempt from the date-fns/locale ban;
     * githubApiFactory.ts is exempt from the GitHubApiService constructor ban.
     */
    files: ['src/**/*.{ts,tsx}'],
    ignores: [
      'src/i18n/**',
      'src/**/*.test.{ts,tsx}',
      'src/components/**/*.{ts,tsx}',
      'src/features/*/components/**/*.{ts,tsx}',
      'src/features/*/hooks/**/*.{ts,tsx}',
      'src/features/*/application/**/*.{ts,tsx}',
      'src/hooks/**/*.{ts,tsx}',
      'src/App.tsx',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [BANNED_DATE_FNS_LOCALE_IMPORT_PATTERN],
        },
      ],
      'no-restricted-syntax': [
        'error',
        BANNED_GITHUB_API_NEW_SELECTOR,
        BANNED_DATE_FNS_LOCALE_DYNAMIC_SELECTOR,
        BANNED_REACT_CONTEXT_PROVIDER_SELECTOR,
      ],
    },
  },
  {
    /**
     * Allow githubApiFactory.ts to construct GitHubApiService while still banning
     * direct date-fns/locale imports.
     */
    files: ['src/services/githubApiFactory.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [BANNED_DATE_FNS_LOCALE_IMPORT_PATTERN],
        },
      ],
      'no-restricted-syntax': [
        'error',
        BANNED_DATE_FNS_LOCALE_DYNAMIC_SELECTOR,
        BANNED_REACT_CONTEXT_PROVIDER_SELECTOR,
      ],
    },
  },
  {
    /**
     * Boundary & i18n guardrail rule for View components and App shell:
     * - No direct imports of business services (static or dynamic).
     * - No direct date-fns/locale imports (use src/i18n/format.ts).
     * - No binary language === 'zh' checks (use useT or src/i18n/ adapters).
     * - No bare .toLocaleString() calls without a locale (use formatDate/formatNumber).
     * - No direct new GitHubApiService(...).
     * Tests are exempt so vi.mock('../services/...') in *.test.tsx stays legal.
     */
    files: ['src/components/**/*.{ts,tsx}', 'src/features/*/components/**/*.{ts,tsx}'],
    ignores: ['src/components/**/*.test.{ts,tsx}', 'src/features/*/components/**/*.test.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: BANNED_COMPONENT_SERVICE_IMPORTS,
              message:
                'View components must not import business services directly. Move the call into a hook in src/features/.../hooks/** and import the hook instead. See docs/adr/0001-frontend-layering.md.',
            },
            BANNED_DATE_FNS_LOCALE_IMPORT_PATTERN,
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        ...BANNED_COMPONENT_SERVICE_DYNAMIC_SELECTORS.map((selector) => ({
          selector,
          message:
            'View components must not dynamically import() business services. Move the call into a hook in src/features/.../hooks/**. See docs/adr/0001-frontend-layering.md.',
        })),
        BANNED_GITHUB_API_NEW_SELECTOR,
        BANNED_DATE_FNS_LOCALE_DYNAMIC_SELECTOR,
        ...BANNED_UI_I18N_SYNTAX_SELECTORS,
        ...BANNED_RAW_ERROR_EXPOSURE_SELECTORS,
        ...BANNED_LOW_CONTRAST_TEXT_SELECTORS,
        BANNED_REACT_CONTEXT_PROVIDER_SELECTOR,
      ],
    },
  },
  {
    /**
     * Legacy / parser-diagnostic components exempted from the raw error exposure guard
     * while preserving all layering, i18n, and React 19 rules.
     */
    files: [
      'src/components/MermaidBlock.tsx',
      'src/components/ReleasePluginRecommendations.tsx',
      'src/components/RepositoryList.tsx',
      'src/components/settings/DiagnosticLogsPanel.tsx',
    ],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...BANNED_COMPONENT_SERVICE_DYNAMIC_SELECTORS.map((selector) => ({
          selector,
          message:
            'View components must not dynamically import() business services. Move the call into a hook in src/features/.../hooks/**. See docs/adr/0001-frontend-layering.md.',
        })),
        BANNED_GITHUB_API_NEW_SELECTOR,
        BANNED_DATE_FNS_LOCALE_DYNAMIC_SELECTOR,
        ...BANNED_UI_I18N_SYNTAX_SELECTORS,
        ...BANNED_LOW_CONTRAST_TEXT_SELECTORS,
        BANNED_REACT_CONTEXT_PROVIDER_SELECTOR,
      ],
    },
  },
  {
    /**
     * Route-mode, i18n, and user-facing error guardrails for feature hooks:
     * - No direct date-fns/locale imports (use src/i18n/format.ts).
     * - No bare .toLocaleString() / .toLocaleDateString() / .toLocaleTimeString() calls.
     * - No direct new GitHubApiService(...).
     * - No raw error.message / String(error) passed directly to toast() or setError().
     */
    files: ['src/features/*/hooks/**/*.{ts,tsx}'],
    ignores: ['src/features/*/hooks/**/*.test.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [BANNED_DATE_FNS_LOCALE_IMPORT_PATTERN],
        },
      ],
      'no-restricted-syntax': [
        'error',
        BANNED_GITHUB_API_NEW_SELECTOR,
        BANNED_DATE_FNS_LOCALE_DYNAMIC_SELECTOR,
        ...BANNED_UI_I18N_SYNTAX_SELECTORS,
        ...BANNED_RAW_ERROR_EXPOSURE_SELECTORS,
        BANNED_REACT_CONTEXT_PROVIDER_SELECTOR,
      ],
    },
  },
  {
    /**
     * Route-mode & user-facing error guardrails for shared hooks in src/hooks/.
     */
    files: ['src/hooks/**/*.{ts,tsx}'],
    ignores: ['src/hooks/**/*.test.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [BANNED_DATE_FNS_LOCALE_IMPORT_PATTERN],
        },
      ],
      'no-restricted-syntax': [
        'error',
        BANNED_GITHUB_API_NEW_SELECTOR,
        BANNED_DATE_FNS_LOCALE_DYNAMIC_SELECTOR,
        ...BANNED_RAW_ERROR_EXPOSURE_SELECTORS,
        BANNED_REACT_CONTEXT_PROVIDER_SELECTOR,
      ],
    },
  },
  {
    /**
     * App shell i18n guardrails (same i18n & route-mode rules as View components).
     */
    files: ['src/App.tsx'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [BANNED_DATE_FNS_LOCALE_IMPORT_PATTERN],
        },
      ],
      'no-restricted-syntax': [
        'error',
        BANNED_GITHUB_API_NEW_SELECTOR,
        BANNED_DATE_FNS_LOCALE_DYNAMIC_SELECTOR,
        ...BANNED_UI_I18N_SYNTAX_SELECTORS,
        ...BANNED_LOW_CONTRAST_TEXT_SELECTORS,
        BANNED_REACT_CONTEXT_PROVIDER_SELECTOR,
      ],
    },
  },
  {
    /**
     * Purity rule for application commands: no React, no JSX, no DOM globals, no service or
     * Store coupling — neither static nor dynamic. These modules are pure
     * (state, input) => state functions.
     *
     * The pattern `** /store/**` (not just useAppStore) blocks store/selectors, store/helpers,
     * etc. (space added here only to keep the comment open; the real pattern has no space.)
     * No application module currently imports any store path.
     */
    files: ['src/features/*/application/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'react',
              message:
                'Application command modules must be pure (state, input) => state. No React. See docs/adr/0001-frontend-layering.md.',
            },
            {
              name: 'react-dom',
              message:
                'Application command modules must be pure (state, input) => state. No react-dom. See docs/adr/0001-frontend-layering.md.',
            },
          ],
          patterns: [
            {
              group: ['**/store/**', '**/services/**'],
              message:
                'Application command modules must not import the Store or any service. They are pure state transitions. See docs/adr/0001-frontend-layering.md.',
            },
            BANNED_DATE_FNS_LOCALE_IMPORT_PATTERN,
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ImportExpression > Literal[value=/^(react|react-dom)$/]',
          message:
            'Application command modules must not dynamically import() React. They are pure state transitions. See docs/adr/0001-frontend-layering.md.',
        },
        {
          selector: 'ImportExpression > Literal[value=/\\/store\\//]',
          message:
            'Application command modules must not dynamically import() the Store. They are pure state transitions. See docs/adr/0001-frontend-layering.md.',
        },
        {
          selector: 'ImportExpression > Literal[value=/\\/services\\//]',
          message:
            'Application command modules must not dynamically import() any service. They are pure state transitions. See docs/adr/0001-frontend-layering.md.',
        },
        BANNED_GITHUB_API_NEW_SELECTOR,
        BANNED_DATE_FNS_LOCALE_DYNAMIC_SELECTOR,
        BANNED_REACT_CONTEXT_PROVIDER_SELECTOR,
      ],
    },
  },
  eslintConfigPrettier,
]);
