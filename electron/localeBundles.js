/**
 * Read-only static JSON locale bundle loader for Electron main process.
 *
 * Packaged Electron builds load `dist/index.html` over `file://` with
 * `webSecurity: true`, which blocks renderer `fetch('./locales/...')` calls.
 * This module validates `(language, tier)` strictly against allowlists and
 * reads `dist/locales/{language}/{tier}.json` from inside `app.asar` (or local
 * `dist/`), matching `dist/index.html` resolution in `electron/main.js`.
 *
 * Pure helpers with injectable `fs`/`pathModule` so they can be unit-tested
 * without Electron.
 */

const { SUPPORTED_LANGUAGES } = require('./trayMenuI18n');

const VALID_TIERS = Object.freeze(['core', 'deferred']);

/**
 * Validate requested `(language, tier)` strictly against allowlists to prevent
 * path traversal or arbitrary filesystem reads.
 * @param {unknown} language
 * @param {unknown} tier
 * @returns {boolean}
 */
function isValidLocaleBundleRequest(language, tier) {
  return (
    typeof language === 'string' &&
    typeof tier === 'string' &&
    SUPPORTED_LANGUAGES.includes(language) &&
    VALID_TIERS.includes(tier)
  );
}

/**
 * Candidate read-only paths for `dist/locales/{language}/{tier}.json`,
 * mirroring the `dist/index.html` lookup order in `electron/main.js`.
 * @param {{ language: string, tier: string, baseDir: string, resourcesPath?: string, pathModule: any }} options
 * @returns {string[]}
 */
function getCandidateLocaleBundlePaths({ language, tier, baseDir, resourcesPath, pathModule }) {
  const fileName = `${tier}.json`;
  const candidates = [
    pathModule.join(baseDir, '../dist/locales', language, fileName),
  ];
  if (typeof resourcesPath === 'string' && resourcesPath.length > 0) {
    candidates.push(
      pathModule.join(resourcesPath, 'app.asar', 'dist', 'locales', language, fileName),
      pathModule.join(resourcesPath, 'app', 'dist', 'locales', language, fileName),
      pathModule.join(resourcesPath, 'dist', 'locales', language, fileName),
    );
  }
  candidates.push(
    pathModule.join(baseDir, '../build/locales', language, fileName),
  );
  return candidates;
}

/**
 * Read and parse a merged static locale JSON bundle from packaged app assets.
 * Never throws; returns `{ success: true, bundle }` or `{ success: false, error }`.
 * @param {{ language: unknown, tier: unknown, baseDir: string, resourcesPath?: string, fs: any, pathModule: any }} options
 */
function readLocaleBundle({ language, tier, baseDir, resourcesPath, fs, pathModule }) {
  if (!isValidLocaleBundleRequest(language, tier)) {
    return {
      success: false,
      error: 'Invalid locale bundle request',
    };
  }

  const candidates = getCandidateLocaleBundlePaths({
    language,
    tier,
    baseDir,
    resourcesPath,
    pathModule,
  });

  let foundPath = null;
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        foundPath = candidate;
        break;
      }
    } catch {
      continue;
    }
  }

  if (!foundPath) {
    return {
      success: false,
      error: `Locale bundle not found: ${language}/${tier}.json`,
    };
  }

  try {
    const raw = fs.readFileSync(foundPath, 'utf-8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        success: false,
        error: `Invalid locale bundle JSON: ${language}/${tier}.json`,
      };
    }
    return {
      success: true,
      bundle: parsed,
    };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

module.exports = {
  VALID_TIERS,
  isValidLocaleBundleRequest,
  getCandidateLocaleBundlePaths,
  readLocaleBundle,
};
