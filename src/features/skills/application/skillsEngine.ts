import type {
  LocalDiscoveredSkill,
  RemoteDiscoveredSkill,
  SkillAiAnalysis,
  SkillAssetKind,
  SkillDiffLine,
  SkillFileEntry,
  SkillFilterCriteria,
  SkillSyncStatus,
  UnifiedSkillItem,
} from '../../../types/aiSkills';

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
  for (const line of match[1].split(/\r?\n/)) {
    const kv = line.match(/^\s*([a-zA-Z0-9_-]+)\s*:\s*(.+?)\s*$/);
    if (!kv) continue;
    const key = kv[1].toLowerCase();
    const value = kv[2].replace(/^['"]|['"]$/g, '').trim();
    if (key === 'name' && value) result.name = value;
    if (key === 'description' && value) result.description = value;
  }
  return result;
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

  return Array.from(groups.values()).map((group) => ({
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
    files: group.files.sort((a, b) => a.relativePath.localeCompare(b.relativePath)),
    stargazersCount: params.stargazersCount,
  }));
}

function remoteMatchKey(repoFullName: string, rootPath: string): string {
  return `${repoFullName.trim().toLowerCase()}::${rootPath.trim().toLowerCase()}`;
}

export function reconcileSkills(
  localSkills: LocalDiscoveredSkill[],
  remoteSkills: RemoteDiscoveredSkill[],
  aiAnalysisMap: Record<string, SkillAiAnalysis> = {},
): UnifiedSkillItem[] {
  const remoteBySource = new Map<string, RemoteDiscoveredSkill>();
  const remoteBySlug = new Map<string, RemoteDiscoveredSkill[]>();

  for (const remote of remoteSkills) {
    remoteBySource.set(remoteMatchKey(remote.repoFullName, remote.rootPath), remote);
    remoteBySource.set(remoteMatchKey(remote.repoFullName, remote.entryPath), remote);
    const slugMatches = remoteBySlug.get(remote.slug);
    if (slugMatches) {
      slugMatches.push(remote);
    } else {
      remoteBySlug.set(remote.slug, [remote]);
    }
  }

  const matchedRemoteIds = new Set<string>();
  const unified: UnifiedSkillItem[] = [];

  for (const local of localSkills) {
    let matchedRemote: RemoteDiscoveredSkill | undefined;
    if (local.meta?.source_repo && local.meta?.source_path) {
      matchedRemote = remoteBySource.get(
        remoteMatchKey(local.meta.source_repo, local.meta.source_path),
      );
    }
    if (!matchedRemote && local.meta?.source_repo) {
      matchedRemote = remoteSkills.find(
        (r) =>
          r.repoFullName.toLowerCase() === local.meta?.source_repo?.toLowerCase() &&
          r.slug === local.slug,
      );
    }
    if (!matchedRemote && !local.meta?.source_repo) {
      const slugCandidates = remoteBySlug.get(local.slug) ?? [];
      const slugCandidate = slugCandidates.length === 1 ? slugCandidates[0] : undefined;
      if (slugCandidate && !matchedRemoteIds.has(slugCandidate.id)) {
        matchedRemote = slugCandidate;
      }
    }

    if (matchedRemote) {
      matchedRemoteIds.add(matchedRemote.id);
      const localModified =
        Boolean(local.meta?.content_hash) && local.meta?.content_hash !== local.contentHash;
      const remoteUpdated =
        Boolean(local.meta?.remote_sha) &&
        Boolean(matchedRemote.commitSha) &&
        local.meta?.remote_sha !== matchedRemote.commitSha;

      let status: SkillSyncStatus = 'synced';
      if (localModified) {
        status = 'local_modified';
      } else if (remoteUpdated) {
        status = 'update_available';
      }

      const id = matchedRemote.id;
      const aiAnalysis = aiAnalysisMap[id] ?? aiAnalysisMap[local.id];
      unified.push({
        id,
        name: local.name || matchedRemote.name,
        slug: local.slug || matchedRemote.slug,
        description: aiAnalysis?.description || local.description || matchedRemote.description,
        status,
        local,
        remote: matchedRemote,
        aiAnalysis,
        sourceRepo: matchedRemote.repoFullName,
        sourcePath: matchedRemote.rootPath,
      });
    } else {
      const aiAnalysis = aiAnalysisMap[local.id];
      unified.push({
        id: local.id,
        name: local.name,
        slug: local.slug,
        description: aiAnalysis?.description || local.description,
        status: 'local_only',
        local,
        aiAnalysis,
        sourceRepo: local.meta?.source_repo,
        sourcePath: local.meta?.source_path,
      });
    }
  }

  for (const remote of remoteSkills) {
    if (matchedRemoteIds.has(remote.id)) continue;
    const aiAnalysis = aiAnalysisMap[remote.id];
    unified.push({
      id: remote.id,
      name: remote.name,
      slug: remote.slug,
      description: aiAnalysis?.description || remote.description,
      status: 'remote_only',
      remote,
      aiAnalysis,
      sourceRepo: remote.repoFullName,
      sourcePath: remote.rootPath,
    });
  }

  const priority: Record<SkillSyncStatus, number> = {
    update_available: 0,
    local_modified: 1,
    synced: 2,
    local_only: 3,
    remote_only: 4,
  };

  return unified.sort((a, b) => {
    const pDiff = priority[a.status] - priority[b.status];
    if (pDiff !== 0) return pDiff;
    return a.name.localeCompare(b.name);
  });
}

export function computeSkillLineDiff(oldText: string, newText: string): SkillDiffLine[] {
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
