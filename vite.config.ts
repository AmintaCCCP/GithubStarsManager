import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import legacy from '@vitejs/plugin-legacy';

const ROOT_DIR = path.dirname(fileURLToPath(import.meta.url));
const LOCALES_SOURCE_DIR = path.resolve(ROOT_DIR, 'src/locales');

const LOCALE_TIER_NAMESPACES = {
  core: ['common', 'app', 'login', 'repositories', 'errors'],
  deferred: [
    'gists',
    'releases',
    'discovery',
    'chat',
    'plugins',
    'settings',
    'search',
    'ai',
    'services',
  ],
} as const;

type LocaleTier = keyof typeof LOCALE_TIER_NAMESPACES;

function listSourceLanguages(localesDir: string): string[] {
  return fs
    .readdirSync(localesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

function buildMergedLocaleBundleJson(
  localesDir: string,
  language: string,
  tier: LocaleTier,
): string {
  const merged: Record<string, unknown> = {};
  for (const namespace of LOCALE_TIER_NAMESPACES[tier]) {
    const filePath = path.join(localesDir, language, `${namespace}.json`);
    merged[namespace] = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  }
  return JSON.stringify(merged);
}

function staticLocaleBundlesPlugin(): Plugin {
  return {
    name: 'static-locale-bundles',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          next();
          return;
        }
        const rawUrl = (req.url ?? '').split('?')[0];
        const match = rawUrl.match(/\/locales\/([a-zA-Z0-9-]+)\/(core|deferred)\.json$/);
        if (!match) {
          next();
          return;
        }
        const [, language, tier] = match as [string, string, LocaleTier];
        const availableLanguages = listSourceLanguages(LOCALES_SOURCE_DIR);
        if (!availableLanguages.includes(language)) {
          res.statusCode = 404;
          res.end('Locale not found');
          return;
        }
        try {
          const payload = buildMergedLocaleBundleJson(LOCALES_SOURCE_DIR, language, tier);
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Cache-Control', 'no-cache');
          if (req.method === 'HEAD') {
            res.end();
          } else {
            res.end(payload);
          }
        } catch (error) {
          res.statusCode = 500;
          res.end(error instanceof Error ? error.message : 'Failed to build locale bundle');
        }
      });
    },
    generateBundle(outputOptions, bundle) {
      // @vitejs/plugin-legacy runs a separate legacy bundle pass; emit the
      // static JSON assets once during the modern `es` pass.
      if (outputOptions.format !== 'es') return;
      const languages = listSourceLanguages(LOCALES_SOURCE_DIR);
      const tiers = Object.keys(LOCALE_TIER_NAMESPACES) as LocaleTier[];
      for (const language of languages) {
        for (const tier of tiers) {
          const fileName = `locales/${language}/${tier}.json`;
          if (bundle[fileName]) continue;
          this.emitFile({
            type: 'asset',
            fileName,
            source: buildMergedLocaleBundleJson(LOCALES_SOURCE_DIR, language, tier),
          });
        }
      }
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [
    staticLocaleBundlesPlugin(),
    react(),
    legacy({
      targets: [
        'defaults',
        'not IE 11',
        'Chrome >= 60',
        'Firefox >= 60',
        'Safari >= 12',
        'Edge >= 79',
      ],
      modernPolyfills: false,
    }),
  ],
  optimizeDeps: {
    include: ['lucide-react'],
  },
  build: {
    // Warn before the 3,000 KiB hard budget enforced by check:bundle-size.
    chunkSizeWarningLimit: 2900,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'react-vendor',
              test: /[\\/]node_modules[\\/](?:react-dom|react)[\\/]/,
            },
            {
              name: 'ui-vendor',
              test: /[\\/]node_modules[\\/]lucide-react[\\/]/,
            },
          ],
        },
      },
    },
  },
});
