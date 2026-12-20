import { defineConfig, globalIgnores } from 'eslint/config';
import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import tseslint from 'typescript-eslint';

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

export default defineConfig([
  globalIgnores(['dist', 'server/dist']),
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
    files: ['electron/**/*.js', 'scripts/**/*.{js,cjs}'],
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
    files: ['*.js', 'scripts/**/*.mjs', '.github/ui-preview/**/*.mjs', 'cloudflare-worker/deploy.mjs'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: globals.node,
    },
  },
  {
    files: ['.github/ui-preview/shoot.mjs', '.github/ui-preview/seed.mjs'],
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
     * Boundary rule for View components: no direct imports of business services, neither
     * static nor dynamic. Tests are exempt so vi.mock('../services/...') in *.test.tsx
     * stays legal.
     *
     * `no-restricted-imports` covers static `import ... from` / `export ... from`.
     * `no-restricted-syntax` covers dynamic `import('...')` (ImportExpression), which
     * no-restricted-imports does not inspect.
     */
    // Covers the shared View tier (src/components/**) and feature-local view
    // components (src/features/*/components/**), which are View tier per ADR 0001
    // and must not import business services either.
    files: [
      'src/components/**/*.{ts,tsx}',
      'src/features/*/components/**/*.{ts,tsx}',
    ],
    ignores: [
      'src/components/**/*.test.{ts,tsx}',
      'src/features/*/components/**/*.test.{ts,tsx}',
    ],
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
      ],
    },
  },
  {
    /**
     * Route-mode rule: GitHub API clients must be built via createGitHubApiService()
     * (services/githubApiFactory) so the route-mode preference (auto/backend/browser)
     * attaches the backend proxy consistently. Direct `new GitHubApiService(...)`
     * bypasses the factory and always calls api.github.com from the browser, which
     * breaks login/sync in the fullstack deployment and ignores the route-mode
     * setting. The factory itself and tests are exempt.
     */
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/services/githubApiFactory.ts', 'src/**/*.test.{ts,tsx}'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "NewExpression[callee.name='GitHubApiService']",
          message:
            'Build GitHub API clients with createGitHubApiService(token) from services/githubApiFactory so the route-mode setting (auto/backend/browser) applies. Direct construction skips backend proxying.',
        },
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
      ],
    },
  },
]);
