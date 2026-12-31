import type {
  LocalDiscoveredSkill,
  RemoteDiscoveredSkill,
  SkillAiAnalysis,
  SkillAssetKind,
  SkillDiffLine,
  SkillFileEntry,
  SkillFilterCriteria,
  UnifiedSkillItem,
} from '../../../types/aiSkills';
import { deduplicateAndReconcileSkills } from './skillsDedup';

export const MAX_REMOTE_SKILL_FILES = 200;
export const MAX_DIFF_CHARS = 100_000;
export const MAX_DIFF_LINES = 2_000;

const SEMVER_DIR_RE = /^v?\d+\.\d+(?:\.\d+)?(?:-[0-9a-z.-]+)?$/i;
const JUNK_DIR_SEGMENTS = new Set([
  'fixtures',
  '__fixtures__',
  'testdata',
  'test-data',
  '__tests__',
  '__mocks__',
  'node_modules',
  'dist',
  'build',
  'vendor',
  '.git',
  'coverage',
]);
const ALLOWED_HIDDEN_PREFIXES = [
  '.claude/skills/',
  '.codex/skills/',
  '.agents/skills/',
  '.cursor/rules/',
  '.codeium/windsurf/skills/',
];
const PLACEHOLDER_NAMES = new Set([
  'your-skill-name',
  'skill-name',
  'my-skill',
  'example-skill',
  'sample-skill',
  'template',
  'untitled',
  'todo',
  'tbd',
]);
const PLACEHOLDER_DESCRIPTIONS = new Set([
  'todo',
  'tbd',
  'description',
  'your description here',
  'description here',
  'add description',
  '...',
  'n/a',
]);

export function isJunkSkillPath(filePath: string): boolean {
  const normalized = String(filePath || '')
    .replace(/^\/+/, '')
    .replace(/\\/g, '/');
  if (!normalized || normalized.includes('..')) return true;

  const lower = normalized.toLowerCase();
  const segments = lower.split('/').filter(Boolean);
  if (segments.length === 0) return true;

  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    if (JUNK_DIR_SEGMENTS.has(seg)) return true;
    // Version directory segment (e.g. 1.0.0, v1.2.3, 2.0.0-beta.1)
    if (SEMVER_DIR_RE.test(seg)) return true;
    // Non-whitelisted hidden directory or hidden file
    if (seg.startsWith('.')) {
      if (lower === '.cursorrules' && i === 0 && segments.length === 1) {
        continue;
      }
      if (i === 0 && ALLOWED_HIDDEN_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
        continue;
      }
      return true;
    }
  }

  return false;
}

export interface RepoTreeLikeEntry {
  path: string;
  type?: string;
  sha?: string;
  size?: number;
}

export function isRemoteSkillAssetPath(filePath: string): boolean {
  const normalized = String(filePath || '')
    .replace(/^\/+/, '')
    .replace(/\\/g, '/');
  if (!normalized || normalized.includes('..')) return false;
  if (isJunkSkillPath(normalized)) return false;
  const lower = normalized.toLowerCase();
  if (lower === 'skill.md' || lower.endsWith('/skill.md')) return true;
  if (
    lower === 'agents.md' ||
    lower === 'claude.md' ||
    lower === '.cursorrules' ||
    lower === 'mcp.json'
  ) {
    return true;
  }
  if (lower.startsWith('.claude/skills/') || lower.startsWith('.agents/skills/')) return true;
  if (lower.startsWith('.cursor/rules/') && (lower.endsWith('.mdc') || lower.endsWith('.md'))) {
    return true;
  }
  return false;
}

export function classifySkillAssetKind(filePath: string): SkillAssetKind {
  const lower = String(filePath || '').toLowerCase();
  if (lower.startsWith('.claude/skills/')) return 'claude_skill';
  if (lower === 'skill.md' || lower.endsWith('/skill.md')) return 'skill_md';
  if (lower === 'agents.md') return 'agents_md';
  if (lower === '.cursorrules' || lower.startsWith('.cursor/rules/')) return 'cursorrules';
  if (lower === 'claude.md') return 'claude_md';
  return 'mcp_json';
}

export function parseSkillFrontmatter(content: string): {
  name?: string;
  description?: string;
} {
  const text = String(content || '');
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return {};
  const result: { name?: string; description?: string } = {};
  const lines = match[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const kv = line.match(/^\s*([a-zA-Z0-9_-]+)\s*:\s*(.*?)\s*$/);
    if (!kv) continue;
    const key = kv[1].toLowerCase();
    let value = kv[2].trim();
    // Support YAML folded/literal block scalars (>, >-, |, |-)
    if (value === '>' || value === '>-' || value === '|' || value === '|-') {
      const blockLines: string[] = [];
      while (i + 1 < lines.length && /^\s+/.test(lines[i + 1])) {
        i += 1;
        blockLines.push(lines[i].trim());
      }
      value = blockLines.join(' ').trim();
    } else {
      value = value.replace(/^['"]|['"]$/g, '').trim();
    }
    if (key === 'name' && value) result.name = value;
    if (key === 'description' && value) result.description = value;
  }
  return result;
}

export function validateSkillFrontmatter(content: string): {
  valid: boolean;
  name?: string;
  description?: string;
  reason?: string;
} {
  const text = String(content || '').trim();
  if (!text) {
    return { valid: false, reason: 'empty_content' };
  }
  const fm = parseSkillFrontmatter(text);
  const name = fm.name?.trim();
  const description = fm.description?.trim();
  if (!name) {
    return { valid: false, reason: 'missing_name' };
  }
  if (
    PLACEHOLDER_NAMES.has(name.toLowerCase()) ||
    /^<[^>]+>$/.test(name) ||
    SEMVER_DIR_RE.test(name)
  ) {
    return { valid: false, reason: 'placeholder_name' };
  }
  if (!description || description.length < 4) {
    return { valid: false, name, reason: 'missing_description' };
  }
  if (PLACEHOLDER_DESCRIPTIONS.has(description.toLowerCase()) || /^<[^>]+>$/.test(description)) {
    return { valid: false, name, reason: 'placeholder_description' };
  }
  return { valid: true, name, description };
}

export function slugifySkillName(raw: string): string {
  return (
    String(raw || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'skill'
  );
}

function encodeUtf8Bytes(input: string): Uint8Array {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(input);
  }
  const bytes: number[] = [];
  for (let i = 0; i < input.length; i += 1) {
    let code = input.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < input.length) {
      const next = input.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = ((code - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
        i += 1;
      }
    }
    if (code >= 0xd800 && code <= 0xdfff) {
      code = 0xfffd;
    }
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return new Uint8Array(bytes);
}

function sha1Hex(bytes: Uint8Array): string {
  const len = bytes.length;
  const totalLen = Math.ceil((len + 9) / 64) * 64;
  const padded = new Uint8Array(totalLen);
  padded.set(bytes);
  padded[len] = 0x80;

  const bitLenHi = Math.floor((len * 8) / 0x100000000);
  const bitLenLo = (len * 8) >>> 0;
  const view = new DataView(padded.buffer);
  view.setUint32(totalLen - 8, bitLenHi, false);
  view.setUint32(totalLen - 4, bitLenLo, false);

  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;
  const w = new Int32Array(80);

  for (let offset = 0; offset < totalLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getInt32(offset + i * 4, false);
    }
    for (let i = 16; i < 80; i += 1) {
      const n = w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16];
      w[i] = (n << 1) | (n >>> 31);
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;

    for (let i = 0; i < 80; i += 1) {
      let f: number;
      let k: number;
      if (i < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a827999;
      } else if (i < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }
      const temp = (((a << 5) | (a >>> 27)) + f + e + k + w[i]) | 0;
      e = d;
      d = c;
      c = (b << 30) | (b >>> 2);
      b = a;
      a = temp;
    }

    h0 = (h0 + a) | 0;
    h1 = (h1 + b) | 0;
    h2 = (h2 + c) | 0;
    h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0;
  }

  return [h0, h1, h2, h3, h4].map((v) => (v >>> 0).toString(16).padStart(8, '0')).join('');
}

/**
 * Pure synchronous Git Blob SHA-1 computation:
 * sha1("blob " + utf8ByteLength + "\0" + rawContent)
 * Matches GitHub Git Trees API `entry.sha` with zero extra network calls.
 */
export function computeGitBlobSha1(content: string): string {
  const payloadBytes = encodeUtf8Bytes(String(content ?? ''));
  const headerBytes = encodeUtf8Bytes(`blob ${payloadBytes.length}\0`);
  const combined = new Uint8Array(headerBytes.length + payloadBytes.length);
  combined.set(headerBytes, 0);
  combined.set(payloadBytes, headerBytes.length);
  return sha1Hex(combined);
}

/**
 * Groups matched tree entries from a single repository into discrete RemoteDiscoveredSkill bundles.
 */
export function groupRemoteSkillAssets(params: {
  repoFullName: string;
  repoHtmlUrl: string;
  defaultBranch: string;
  commitSha: string;
  stargazersCount?: number;
  entries: RepoTreeLikeEntry[];
}): RemoteDiscoveredSkill[] {
  const blobs = params.entries.filter(
    (e) => (!e.type || e.type === 'blob') && isRemoteSkillAssetPath(e.path),
  );
  if (blobs.length === 0) return [];

  const groups = new Map<
    string,
    {
      slug: string;
      name: string;
      rootPath: string;
      entryPath: string;
      kind: SkillAssetKind;
      files: SkillFileEntry[];
    }
  >();

  const repoShortName = params.repoFullName.split('/').pop() || params.repoFullName;

  for (const entry of blobs) {
    const normalized = entry.path.replace(/^\/+/, '');
    const lower = normalized.toLowerCase();

    // Directory-based skill under .claude/skills/<slug>/... or .agents/skills/<slug>/...
    const dirSkillMatch = normalized.match(/^\.(claude|agents)\/skills\/([^/]+)\/(.+)$/i);
    if (dirSkillMatch) {
      const prefix = `.${dirSkillMatch[1]}/skills/${dirSkillMatch[2]}`;
      const slug = slugifySkillName(dirSkillMatch[2]);
      const relativePath = dirSkillMatch[3];
      const existing = groups.get(prefix);
      const fileItem: SkillFileEntry = {
        path: normalized,
        relativePath,
        sha: entry.sha,
        size: entry.size,
      };
      if (existing) {
        existing.files.push(fileItem);
        if (relativePath.toLowerCase() === 'skill.md') {
          existing.entryPath = normalized;
        }
      } else {
        groups.set(prefix, {
          slug,
          name: dirSkillMatch[2],
          rootPath: prefix,
          entryPath: normalized,
          kind: 'claude_skill',
          files: [fileItem],
        });
      }
      continue;
    }

    // Subdirectory SKILL.md (e.g., skills/my-skill/SKILL.md)
    if (lower.endsWith('/skill.md')) {
      const parentDir = normalized.slice(0, -'/skill.md'.length);
      const dirName = parentDir.split('/').pop() || repoShortName;
      const slug = slugifySkillName(dirName);
      groups.set(parentDir, {
        slug,
        name: dirName,
        rootPath: parentDir,
        entryPath: normalized,
        kind: 'skill_md',
        files: [
          {
            path: normalized,
            relativePath: 'SKILL.md',
            sha: entry.sha,
            size: entry.size,
          },
        ],
      });
      continue;
    }

    // Root-level single asset file (SKILL.md, AGENTS.md, CLAUDE.md, .cursorrules, mcp.json)
    const fileName = normalized.split('/').pop() || normalized;
    const baseName = fileName.replace(/\.[^.]+$/, '') || fileName;
    const slug = slugifySkillName(
      lower === 'skill.md' ? repoShortName : `${repoShortName}-${baseName}`,
    );
    groups.set(normalized, {
      slug,
      name: lower === 'skill.md' ? repoShortName : `${repoShortName} · ${fileName}`,
      rootPath: normalized,
      entryPath: normalized,
      kind: classifySkillAssetKind(normalized),
      files: [
        {
          path: normalized,
          relativePath: fileName,
          sha: entry.sha,
          size: entry.size,
        },
      ],
    });
  }

  return Array.from(groups.values())
    .filter((group) => {
      if (isJunkSkillPath(group.rootPath) || isJunkSkillPath(group.entryPath)) return false;
      // Directory-based .claude/skills/<slug> or .agents/skills/<slug> must contain a SKILL.md entry
      if (group.kind === 'claude_skill') {
        return group.files.some((f) => f.relativePath.toLowerCase() === 'skill.md');
      }
      return true;
    })
    .map((group) => ({
      id: `remote:${params.repoFullName.toLowerCase()}:${group.rootPath}`,
      name: group.name,
      slug: group.slug,
      description: `${params.repoFullName} (${group.entryPath})`,
      repoFullName: params.repoFullName,
      repoHtmlUrl: params.repoHtmlUrl,
      defaultBranch: params.defaultBranch,
      commitSha: params.commitSha,
      kind: group.kind,
      rootPath: group.rootPath,
      entryPath: group.entryPath,
      files: group.files
        .sort((a, b) => a.relativePath.localeCompare(b.relativePath))
        .slice(0, MAX_REMOTE_SKILL_FILES),
      stargazersCount: params.stargazersCount,
    }));
}

export function reconcileSkills(
  localSkills: LocalDiscoveredSkill[],
  remoteSkills: RemoteDiscoveredSkill[],
  aiAnalysisMap: Record<string, SkillAiAnalysis> = {},
): UnifiedSkillItem[] {
  return deduplicateAndReconcileSkills(localSkills, remoteSkills, aiAnalysisMap, {
    computeGitBlobSha1,
    slugifySkillName,
  });
}

export function isDiffTooLarge(oldText: string, newText: string): boolean {
  const totalChars = (oldText?.length ?? 0) + (newText?.length ?? 0);
  if (totalChars > MAX_DIFF_CHARS) return true;
  const oldLines = oldText ? oldText.split('\n').length : 0;
  const newLines = newText ? newText.split('\n').length : 0;
  return oldLines + newLines > MAX_DIFF_LINES;
}

export function computeSkillLineDiff(oldText: string, newText: string): SkillDiffLine[] {
  if (isDiffTooLarge(oldText, newText)) {
    return [];
  }
  const oldLines = oldText ? oldText.split('\n') : [];
  const newLines = newText ? newText.split('\n') : [];
  const result: SkillDiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < oldLines.length || j < newLines.length) {
    if (i < oldLines.length && j < newLines.length && oldLines[i] === newLines[j]) {
      result.push({ type: 'context', text: oldLines[i] });
      i += 1;
      j += 1;
    } else if (
      j < newLines.length &&
      (i >= oldLines.length || !oldLines.slice(i, i + 6).includes(newLines[j]))
    ) {
      result.push({ type: 'add', text: newLines[j] });
      j += 1;
    } else {
      result.push({ type: 'remove', text: oldLines[i] });
      i += 1;
    }
  }
  return result;
}

export function filterUnifiedSkills(
  items: UnifiedSkillItem[],
  criteria: SkillFilterCriteria,
): UnifiedSkillItem[] {
  const q = criteria.query.trim().toLowerCase();
  return items.filter((item) => {
    if (criteria.status !== 'all' && item.status !== criteria.status) {
      return false;
    }
    if (criteria.tag) {
      const tags = item.aiAnalysis?.tags ?? [];
      if (!tags.some((t) => t.toLowerCase() === criteria.tag!.toLowerCase())) {
        return false;
      }
    }
    if (q) {
      const haystack = [
        item.name,
        item.slug,
        item.description,
        item.sourceRepo ?? '',
        item.local?.rootLabel ?? '',
        ...(item.aiAnalysis?.tags ?? []),
      ]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });
}

export function collectAvailableSkillTags(
  items: UnifiedSkillItem[],
): Array<{ tag: string; count: number }> {
  const counts = new Map<string, number>();
  for (const item of items) {
    for (const tag of item.aiAnalysis?.tags ?? []) {
      const clean = tag.trim();
      if (!clean) continue;
      counts.set(clean, (counts.get(clean) ?? 0) + 1);
    }
  }
  return Array.from(counts.entries())
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}
