const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  VALID_TIERS,
  isValidLocaleBundleRequest,
  getCandidateLocaleBundlePaths,
  readLocaleBundle,
} = require('./localeBundles');
const { SUPPORTED_LANGUAGES } = require('./trayMenuI18n');

describe('electron/localeBundles validation & path traversal protection', () => {
  it('accepts every supported language with core and deferred tiers', () => {
    for (const language of SUPPORTED_LANGUAGES) {
      for (const tier of VALID_TIERS) {
        assert.equal(isValidLocaleBundleRequest(language, tier), true);
      }
    }
  });

  it('rejects invalid languages, invalid tiers, non-strings, and path traversal inputs', () => {
    const invalidCases = [
      ['../en', 'core'],
      ['en/../../etc/passwd', 'core'],
      ['..\\en', 'core'],
      ['en\0', 'core'],
      ['en', '../package'],
      ['en', 'core.json'],
      ['en', 'all'],
      ['xx', 'core'],
      ['', 'core'],
      ['en', ''],
      [null, 'core'],
      ['en', undefined],
      [123, 'core'],
      [{}, 'deferred'],
    ];

    for (const [language, tier] of invalidCases) {
      assert.equal(isValidLocaleBundleRequest(language, tier), false);
      const result = readLocaleBundle({
        language,
        tier,
        baseDir: __dirname,
        resourcesPath: '/tmp/resources',
        fs: {
          existsSync: () => {
            throw new Error('fs.existsSync must not be called for invalid requests');
          },
          readFileSync: () => {
            throw new Error('fs.readFileSync must not be called for invalid requests');
          },
        },
        pathModule: path,
      });
      assert.equal(result.success, false);
      assert.match(result.error, /Invalid locale bundle request/);
    }
  });
});

describe('electron/localeBundles readLocaleBundle', () => {
  it('reads and parses valid (language, tier) JSON from dist/locales/', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-locales-test-'));
    try {
      const electronDir = path.join(tmpRoot, 'electron');
      const localeDir = path.join(tmpRoot, 'dist', 'locales', 'ja');
      fs.mkdirSync(electronDir, { recursive: true });
      fs.mkdirSync(localeDir, { recursive: true });
      const payload = { common: { ok: 'OK' }, app: { title: 'GitHub Stars Manager' } };
      fs.writeFileSync(path.join(localeDir, 'core.json'), JSON.stringify(payload), 'utf-8');

      const result = readLocaleBundle({
        language: 'ja',
        tier: 'core',
        baseDir: electronDir,
        resourcesPath: path.join(tmpRoot, 'resources'),
        fs,
        pathModule: path,
      });

      assert.equal(result.success, true);
      assert.deepEqual(result.bundle, payload);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('falls back to resourcesPath app.asar/dist/locales/ when local dist/ is absent', () => {
    const baseDir = '/app/electron';
    const resourcesPath = '/opt/app/resources';
    const expectedAsarPath = path.join(
      resourcesPath,
      'app.asar',
      'dist',
      'locales',
      'zh-TW',
      'deferred.json',
    );
    const candidates = getCandidateLocaleBundlePaths({
      language: 'zh-TW',
      tier: 'deferred',
      baseDir,
      resourcesPath,
      pathModule: path,
    });
    assert.ok(candidates.includes(expectedAsarPath));

    const payload = { settings: { title: '設定' } };
    const result = readLocaleBundle({
      language: 'zh-TW',
      tier: 'deferred',
      baseDir,
      resourcesPath,
      fs: {
        existsSync: (p) => p === expectedAsarPath,
        readFileSync: (p) => {
          assert.equal(p, expectedAsarPath);
          return JSON.stringify(payload);
        },
      },
      pathModule: path,
    });

    assert.equal(result.success, true);
    assert.deepEqual(result.bundle, payload);
  });

  it('returns failure without throwing when bundle file is missing or corrupt JSON', () => {
    const missing = readLocaleBundle({
      language: 'en',
      tier: 'core',
      baseDir: '/nonexistent/electron',
      resourcesPath: '/nonexistent/resources',
      fs: { existsSync: () => false },
      pathModule: path,
    });
    assert.equal(missing.success, false);
    assert.match(missing.error, /not found/i);

    const corrupt = readLocaleBundle({
      language: 'en',
      tier: 'core',
      baseDir: '/app/electron',
      resourcesPath: '/app/resources',
      fs: {
        existsSync: () => true,
        readFileSync: () => '{invalid json',
      },
      pathModule: path,
    });
    assert.equal(corrupt.success, false);
    assert.equal(corrupt.error, 'Failed to read locale bundle: en/core.json');

    const fsFailure = readLocaleBundle({
      language: 'ja',
      tier: 'deferred',
      baseDir: '/secret/install/dir/electron',
      resourcesPath: '/secret/install/dir/resources',
      fs: {
        existsSync: () => true,
        readFileSync: () => {
          throw new Error(
            "EACCES: permission denied, open '/secret/install/dir/dist/locales/ja/deferred.json'",
          );
        },
      },
      pathModule: path,
    });
    assert.equal(fsFailure.success, false);
    assert.equal(fsFailure.error, 'Failed to read locale bundle: ja/deferred.json');
    assert.equal(fsFailure.error.includes('/secret/install/dir'), false);
  });
});
