const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.resolve(__dirname, '..');
const VITE_CONFIG_PATH = path.join(ROOT, 'vite.config.ts');
const DIST_INDEX_HTML_PATH = path.join(ROOT, 'dist', 'index.html');
const DIST_ASSETS_DIR = path.join(ROOT, 'dist', 'assets');
const DIST_LOCALES_DIR = path.join(ROOT, 'dist', 'locales');

test('vite.config.ts disables modernPolyfills while keeping @vitejs/plugin-legacy and staticLocaleBundlesPlugin', () => {
  const viteConfig = fs.readFileSync(VITE_CONFIG_PATH, 'utf8');

  assert.match(
    viteConfig,
    /import\s+legacy\s+from\s+['"]@vitejs\/plugin-legacy['"]/,
    'vite.config.ts must keep @vitejs/plugin-legacy imported for legacy nomodule output',
  );

  const legacyCallMatch = viteConfig.match(/legacy\(\{([\s\S]*?)\}\)/);
  assert.ok(legacyCallMatch, 'vite.config.ts must configure the legacy() plugin');

  const legacyOptions = legacyCallMatch[1];
  assert.doesNotMatch(
    legacyOptions,
    /\bmodernPolyfills\s*:\s*(?:true|\[)/,
    'vite.config.ts must not enable modernPolyfills in @vitejs/plugin-legacy',
  );
  assert.match(
    legacyOptions,
    /\bmodernPolyfills\s*:\s*false\b/,
    'vite.config.ts must explicitly set modernPolyfills: false',
  );
  assert.match(
    viteConfig,
    /if\s*\(\s*outputOptions\.format\s*!==\s*['"]es['"]\s*\)\s*return;/,
    'staticLocaleBundlesPlugin must preserve the outputOptions.format === "es" guard',
  );
});

test(
  'dist/index.html excludes modern polyfills-*.js while preserving legacy nomodule fallback',
  {
    skip: !fs.existsSync(DIST_INDEX_HTML_PATH)
      ? 'dist/index.html not found; run npm run build first'
      : false,
  },
  () => {
    const html = fs.readFileSync(DIST_INDEX_HTML_PATH, 'utf8');
    const assetFiles = fs.readdirSync(DIST_ASSETS_DIR);

    const modernModuleRefs = [
      ...html.matchAll(
        /<(?:script\b[^>]*\btype=["']module["'][^>]*\bsrc|link\b[^>]*\brel=["']modulepreload["'][^>]*\bhref)=["']([^"']+)["']/gi,
      ),
    ].map((match) => match[1]);

    assert.ok(
      modernModuleRefs.some((ref) => /(?:^|\/)index-(?!legacy-).*\.js$/.test(ref)),
      'dist/index.html must reference the modern index-*.js module entry',
    );

    const modernPolyfillRefs = modernModuleRefs.filter((ref) =>
      /(?:^|\/)polyfills-(?!legacy-).*\.js$/.test(ref),
    );
    assert.deepEqual(
      modernPolyfillRefs,
      [],
      `dist/index.html modern module entry must not reference polyfills-*.js (found: ${modernPolyfillRefs.join(', ')})`,
    );

    const modernPolyfillAssets = assetFiles.filter((file) =>
      /^polyfills-(?!legacy-).*\.js$/.test(file),
    );
    assert.deepEqual(
      modernPolyfillAssets,
      [],
      `dist/assets must not contain modern polyfills-*.js chunks (found: ${modernPolyfillAssets.join(', ')})`,
    );

    assert.match(
      html,
      /<script\b[^>]*\bnomodule\b[^>]*polyfills-legacy-[^"']+\.js/i,
      'dist/index.html must keep nomodule polyfills-legacy-*.js fallback script',
    );
    assert.match(
      html,
      /<script\b[^>]*\bnomodule\b[^>]*index-legacy-[^"']+\.js/i,
      'dist/index.html must keep nomodule index-legacy-*.js fallback script',
    );

    assert.ok(
      assetFiles.some((file) => /^polyfills-legacy-.*\.js$/.test(file)),
      'dist/assets must contain polyfills-legacy-*.js',
    );
    assert.ok(
      assetFiles.some((file) => /^index-legacy-.*\.js$/.test(file)),
      'dist/assets must contain index-legacy-*.js',
    );

    assert.ok(
      fs.existsSync(DIST_LOCALES_DIR) && fs.readdirSync(DIST_LOCALES_DIR).length > 0,
      'dist/locales must still be generated during the modern es build pass',
    );
  },
);
