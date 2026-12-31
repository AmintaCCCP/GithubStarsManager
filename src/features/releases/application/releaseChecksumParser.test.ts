import { describe, expect, it } from 'vitest';
import type { ReleaseAsset } from '../../../types';
import {
  extractInlineSha256FromBody,
  findChecksumManifestCandidates,
  isChecksumManifestAsset,
  lookupSha256InChecksumText,
  normalizeSha256,
  parseChecksumFileText,
  resolveSyncExpectedSha256,
} from './releaseChecksumParser';

const HASH_A = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';
const HASH_B = 'f0e1d2c3b4a5968778695a4b3c2d1e0ff0e1d2c3b4a5968778695a4b3c2d1e0f';

function makeAsset(id: number, name: string): ReleaseAsset {
  return {
    id,
    name,
    size: 128,
    download_count: 0,
    browser_download_url: `https://github.com/o/r/releases/download/v1/${name}`,
    content_type: 'application/octet-stream',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  };
}

describe('releaseChecksumParser', () => {
  describe('normalizeSha256', () => {
    it('normalizes sha256: prefixed and uppercase digests', () => {
      expect(normalizeSha256(`sha256:${HASH_A.toUpperCase()}`)).toBe(HASH_A);
      expect(normalizeSha256(`  SHA-256: ${HASH_B}  `)).toBe(HASH_B);
      expect(normalizeSha256(HASH_A)).toBe(HASH_A);
    });

    it('rejects non-64-hex values', () => {
      expect(normalizeSha256('sha256:short')).toBeNull();
      expect(normalizeSha256('g'.repeat(64))).toBeNull();
      expect(normalizeSha256('')).toBeNull();
      expect(normalizeSha256(null)).toBeNull();
    });
  });

  describe('parseChecksumFileText & lookupSha256InChecksumText', () => {
    it('parses GNU sha256sum format including *binary and ./path prefixes', () => {
      const text = [`${HASH_A}  app-macos-arm64.dmg`, `${HASH_B} *./dist/app-win-x64.exe`].join(
        '\n',
      );

      const entries = parseChecksumFileText(text);
      expect(entries.size).toBe(2);
      expect(lookupSha256InChecksumText(text, 'app-macos-arm64.dmg')).toBe(HASH_A);
      expect(lookupSha256InChecksumText(text, 'app-win-x64.exe')).toBe(HASH_B);
    });

    it('parses BSD SHA256 (file) = hash format', () => {
      const text = `SHA256 (release-linux-x64.tar.gz) = ${HASH_A.toUpperCase()}`;
      expect(lookupSha256InChecksumText(text, 'release-linux-x64.tar.gz')).toBe(HASH_A);
    });

    it('supports bare single-hash .sha256 files when allowSingleBareHash is true', () => {
      expect(lookupSha256InChecksumText(`${HASH_A}\n`, 'app.dmg', true)).toBe(HASH_A);
      expect(lookupSha256InChecksumText(`${HASH_A}\n`, 'app.dmg', false)).toBeNull();
    });

    it('falls back to whitespace-to-dot normalization for legacy space-separated checksum manifests', () => {
      const text = [
        `${HASH_A}  GitHub Stars Manager Setup 0.9.7.exe`,
        `${HASH_B}  GitHub Stars Manager-0.9.7-arm64.dmg`,
      ].join('\n');

      expect(lookupSha256InChecksumText(text, 'GitHub.Stars.Manager.Setup.0.9.7.exe')).toBe(HASH_A);
      expect(lookupSha256InChecksumText(text, 'GitHub.Stars.Manager-0.9.7-arm64.dmg')).toBe(HASH_B);
      // parseChecksumFileText keeps exact normalized keys untouched
      expect(parseChecksumFileText(text).has('github stars manager setup 0.9.7.exe')).toBe(true);
    });

    it('prefers exact match over whitespace-to-dot fallback and avoids ambiguous collisions', () => {
      const bothText = [
        `${HASH_A}  GitHub Stars Manager Setup 0.9.7.exe`,
        `${HASH_B}  GitHub.Stars.Manager.Setup.0.9.7.exe`,
      ].join('\n');

      expect(lookupSha256InChecksumText(bothText, 'GitHub.Stars.Manager.Setup.0.9.7.exe')).toBe(
        HASH_B,
      );
      expect(lookupSha256InChecksumText(bothText, 'GitHub Stars Manager Setup 0.9.7.exe')).toBe(
        HASH_A,
      );

      const ambiguousText = [`${HASH_A}  My App.dmg`, `${HASH_B}  My  App.dmg`].join('\n');
      expect(lookupSha256InChecksumText(ambiguousText, 'My.App.dmg')).toBeNull();
    });
  });

  describe('extractInlineSha256FromBody', () => {
    it('extracts hash from Markdown table row mentioning the asset', () => {
      const body = [
        '## Checksums',
        '| File | SHA-256 |',
        '| --- | --- |',
        `| \`app-macos-arm64.dmg\` | \`${HASH_A}\` |`,
        `| \`app-win-x64.exe\` | \`${HASH_B}\` |`,
      ].join('\n');

      expect(extractInlineSha256FromBody(body, 'app-macos-arm64.dmg')).toBe(HASH_A);
      expect(extractInlineSha256FromBody(body, 'app-win-x64.exe')).toBe(HASH_B);
    });

    it('extracts hash from fenced code blocks in release body', () => {
      const body = ['### Verification', '```txt', `${HASH_A}  tool-v1.0.0.tar.gz`, '```'].join(
        '\n',
      );

      expect(extractInlineSha256FromBody(body, 'tool-v1.0.0.tar.gz')).toBe(HASH_A);
    });

    it('returns null when asset is not mentioned with a valid sha256', () => {
      const body = `SHA256 for other.zip is ${HASH_A}`;
      expect(extractInlineSha256FromBody(body, 'app.dmg')).toBeNull();
    });
  });

  describe('manifest discovery & synchronous resolution', () => {
    it('identifies checksum manifest assets and prioritizes exact asset.sha256 before SHA256SUMS', () => {
      expect(isChecksumManifestAsset('SHA256SUMS')).toBe(true);
      expect(isChecksumManifestAsset('checksums.txt')).toBe(true);
      expect(isChecksumManifestAsset('app.dmg.sha256')).toBe(true);
      expect(isChecksumManifestAsset('app.dmg')).toBe(false);

      const assets = [
        makeAsset(1, 'app.dmg'),
        makeAsset(2, 'checksums.txt'),
        makeAsset(3, 'SHA256SUMS'),
        makeAsset(4, 'app.dmg.sha256'),
      ];

      const candidates = findChecksumManifestCandidates(assets, 'app.dmg');
      expect(candidates.map((c) => c.asset.name)).toEqual([
        'app.dmg.sha256',
        'checksums.txt',
        'SHA256SUMS',
      ]);
      expect(candidates[0].isDedicatedFile).toBe(true);
      expect(candidates[1].isDedicatedFile).toBe(false);
    });

    it('does not treat another asset dedicated .sha256 file as a shared manifest', () => {
      const assets = [
        makeAsset(1, 'app.dmg'),
        makeAsset(2, 'other.zip'),
        makeAsset(3, 'other.zip.sha256'),
      ];

      expect(findChecksumManifestCandidates(assets, 'app.dmg')).toEqual([]);
      expect(
        findChecksumManifestCandidates(assets, 'other.zip').map(
          (candidate) => candidate.asset.name,
        ),
      ).toEqual(['other.zip.sha256']);
      expect(
        findChecksumManifestCandidates(
          [makeAsset(1, 'app.dmg'), makeAsset(3, 'other.zip.sha256')],
          'app.dmg',
        ),
      ).toEqual([]);
    });

    it('prefers GitHub asset digest over inline release body hash', () => {
      const resolved = resolveSyncExpectedSha256(
        { name: 'app.dmg', digest: `sha256:${HASH_A}` },
        `${HASH_B}  app.dmg`,
      );
      expect(resolved).toEqual({ sha256: HASH_A, source: 'github-digest' });

      const fromBody = resolveSyncExpectedSha256(
        { name: 'app.dmg', digest: null },
        `${HASH_B}  app.dmg`,
      );
      expect(fromBody).toEqual({ sha256: HASH_B, source: 'release-body' });
    });
  });
});
