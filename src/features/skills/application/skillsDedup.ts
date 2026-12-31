import type {
  LocalDiscoveredSkill,
  LocalSkillInstance,
  RemoteDiscoveredSkill,
  SkillAiAnalysis,
  SkillSyncStatus,
  UnifiedSkillItem,
} from '../../../types/aiSkills';

export interface DedupOptions {
  computeGitBlobSha1: (content: string) => string;
  slugifySkillName: (raw: string) => string;
}

const AGENT_PRIORITY: Record<string, number> = {
  claude: 0,
  agents: 1,
  codex: 2,
  cursor: 3,
  windsurf: 4,
  workspace: 5,
};

export function normalizeSkillDedupKey(
  rawSlug: string | undefined,
  rawName: string | undefined,
  slugify: (raw: string) => string,
): string {
  const base = (rawSlug && rawSlug.trim()) || (rawName && rawName.trim()) || 'skill';
  return slugify(base.replace(/_/g, '-'));
}

export function toLocalSkillInstance(local: LocalDiscoveredSkill): LocalSkillInstance {
  return {
    id: local.id,
    rootId: local.rootId,
    rootLabel: local.rootLabel,
    rootDir: local.rootDir,
    dirPath: local.dirPath,
    entryFilePath: local.entryFilePath,
    entryFileName: local.entryFileName,
    enabled: local.enabled !== false,
    isManaged: local.isManaged,
    isReadOnly: local.isReadOnly,
    isSymlink: local.isSymlink,
    canonicalPath: local.canonicalPath,
    disabledId: local.disabledId,
    disabledAt: local.disabledAt,
    originalDir: local.originalDir,
    contentHash: local.contentHash,
    updatedAt: local.updatedAt,
  };
}

function pickPrimaryLocal(group: LocalDiscoveredSkill[]): LocalDiscoveredSkill {
  if (group.length === 1) return group[0];
  return [...group].sort((a, b) => {
    const aEnabled = a.enabled !== false ? 0 : 1;
    const bEnabled = b.enabled !== false ? 0 : 1;
    if (aEnabled !== bEnabled) return aEnabled - bEnabled;
    const aReadOnly = a.isReadOnly ? 1 : 0;
    const bReadOnly = b.isReadOnly ? 1 : 0;
    if (aReadOnly !== bReadOnly) return aReadOnly - bReadOnly;
    const aHasMeta = a.meta?.source_repo ? 0 : 1;
    const bHasMeta = b.meta?.source_repo ? 0 : 1;
    if (aHasMeta !== bHasMeta) return aHasMeta - bHasMeta;
    const aPrio = AGENT_PRIORITY[a.rootId] ?? 10;
    const bPrio = AGENT_PRIORITY[b.rootId] ?? 10;
    if (aPrio !== bPrio) return aPrio - bPrio;
    return a.dirPath.localeCompare(b.dirPath);
  })[0];
}

function remoteMatchKey(repoFullName: string, rootPath: string): string {
  return `${repoFullName.trim().toLowerCase()}::${rootPath.trim().toLowerCase()}`;
}

function sortRemoteSources(
  remotes: RemoteDiscoveredSkill[],
  preferredRepo?: string,
  preferredPath?: string,
): RemoteDiscoveredSkill[] {
  const prefRepoLower = preferredRepo?.trim().toLowerCase();
  const prefPathLower = preferredPath?.trim().toLowerCase();

  return [...remotes].sort((a, b) => {
    if (prefRepoLower) {
      const aExact =
        a.repoFullName.toLowerCase() === prefRepoLower &&
        (!prefPathLower ||
          a.rootPath.toLowerCase() === prefPathLower ||
          a.entryPath.toLowerCase() === prefPathLower)
          ? 0
          : 1;
      const bExact =
        b.repoFullName.toLowerCase() === prefRepoLower &&
        (!prefPathLower ||
          b.rootPath.toLowerCase() === prefPathLower ||
          b.entryPath.toLowerCase() === prefPathLower)
          ? 0
          : 1;
      if (aExact !== bExact) return aExact - bExact;

      const aRepo = a.repoFullName.toLowerCase() === prefRepoLower ? 0 : 1;
      const bRepo = b.repoFullName.toLowerCase() === prefRepoLower ? 0 : 1;
      if (aRepo !== bRepo) return aRepo - bRepo;
    }
    const starsDiff = (b.stargazersCount ?? 0) - (a.stargazersCount ?? 0);
    if (starsDiff !== 0) return starsDiff;
    return a.repoFullName.localeCompare(b.repoFullName);
  });
}

function dedupeRemotesById(remotes: RemoteDiscoveredSkill[]): RemoteDiscoveredSkill[] {
  const seen = new Set<string>();
  const out: RemoteDiscoveredSkill[] = [];
  for (const r of remotes) {
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    out.push(r);
  }
  return out;
}

function computeLocalRemoteSyncStatus(
  local: LocalDiscoveredSkill,
  remote: RemoteDiscoveredSkill,
  computeGitBlobSha1: (content: string) => string,
): SkillSyncStatus {
  const localModified =
    Boolean(local.meta?.content_hash) && local.meta?.content_hash !== local.contentHash;
  let remoteUpdated =
    Boolean(local.meta?.remote_sha) &&
    Boolean(remote.commitSha) &&
    local.meta?.remote_sha !== remote.commitSha;

  if (
    !local.meta?.remote_sha &&
    !local.isManaged &&
    !remoteUpdated &&
    typeof local.content === 'string'
  ) {
    const remoteEntry =
      remote.files.find((f) => f.path === remote.entryPath) ??
      remote.files.find((f) => f.relativePath.toLowerCase() === 'skill.md') ??
      remote.files[0];
    if (remoteEntry?.sha) {
      const localBlobSha = computeGitBlobSha1(local.content);
      if (localBlobSha !== remoteEntry.sha.toLowerCase()) {
        remoteUpdated = true;
      }
    }
  }

  if (localModified) return 'local_modified';
  if (remoteUpdated) return 'update_available';
  return 'synced';
}

function pickBestOriginalDescription(
  local?: LocalDiscoveredSkill,
  remote?: RemoteDiscoveredSkill,
): string {
  const localDesc = local?.description?.trim() ?? '';
  if (localDesc) return localDesc;
  const remoteDesc = remote?.description?.trim() ?? '';
  if (remoteDesc) return remoteDesc;
  return '';
}

/**
 * Deduplicate and aggregate local + remote skills by normalized name/slug while
 * preserving all local agent instances and all remote repository sources.
 */
export function deduplicateAndReconcileSkills(
  localSkills: LocalDiscoveredSkill[],
  remoteSkills: RemoteDiscoveredSkill[],
  aiAnalysisMap: Record<string, SkillAiAnalysis>,
  options: DedupOptions,
): UnifiedSkillItem[] {
  const { computeGitBlobSha1, slugifySkillName } = options;

  // 1. Group local skills by normalized slug (dedup across multiple Agent dirs)
  const localGroups = new Map<string, LocalDiscoveredSkill[]>();
  for (const local of localSkills) {
    const key = normalizeSkillDedupKey(local.slug, local.name, slugifySkillName);
    const list = localGroups.get(key);
    if (list) {
      list.push(local);
    } else {
      localGroups.set(key, [local]);
    }
  }

  // 2. Index remote skills by source key and by normalized slug
  const remoteBySource = new Map<string, RemoteDiscoveredSkill>();
  const remoteBySlug = new Map<string, RemoteDiscoveredSkill[]>();
  for (const remote of dedupeRemotesById(remoteSkills)) {
    remoteBySource.set(remoteMatchKey(remote.repoFullName, remote.rootPath), remote);
    remoteBySource.set(remoteMatchKey(remote.repoFullName, remote.entryPath), remote);
    const key = normalizeSkillDedupKey(remote.slug, remote.name, slugifySkillName);
    const list = remoteBySlug.get(key);
    if (list) {
      list.push(remote);
    } else {
      remoteBySlug.set(key, [remote]);
    }
  }

  const matchedRemoteIds = new Set<string>();
  const usedIds = new Set<string>();
  const unified: UnifiedSkillItem[] = [];

  // 3. Process each local skill group and match with remote sources
  for (const [slugKey, group] of localGroups.entries()) {
    const primaryLocal = pickPrimaryLocal(group);
    const localInstances = group.map(toLocalSkillInstance);

    const localWithSource = group.find((l) => Boolean(l.meta?.source_repo)) ?? primaryLocal;
    const sourceRepo = localWithSource.meta?.source_repo;
    const sourcePath = localWithSource.meta?.source_path;

    let matchedPrimaryRemote: RemoteDiscoveredSkill | undefined;
    if (sourceRepo && sourcePath) {
      matchedPrimaryRemote = remoteBySource.get(remoteMatchKey(sourceRepo, sourcePath));
    }
    if (!matchedPrimaryRemote && sourceRepo) {
      matchedPrimaryRemote = remoteSkills.find(
        (r) =>
          r.repoFullName.toLowerCase() === sourceRepo.toLowerCase() &&
          normalizeSkillDedupKey(r.slug, r.name, slugifySkillName) === slugKey,
      );
    }

    const slugRemoteCandidates = remoteBySlug.get(slugKey) ?? [];

    // If local has explicit source_repo pointing to a different repo, do not falsely bind
    // another repo's remote as its sync source.
    if (!matchedPrimaryRemote && !sourceRepo && slugRemoteCandidates.length > 0) {
      const sorted = sortRemoteSources(slugRemoteCandidates);
      matchedPrimaryRemote = sorted.find((r) => !matchedRemoteIds.has(r.id)) ?? sorted[0];
    }

    if (matchedPrimaryRemote) {
      const primaryRemoteSlugKey = normalizeSkillDedupKey(
        matchedPrimaryRemote.slug,
        matchedPrimaryRemote.name,
        slugifySkillName,
      );
      const primaryRemoteSlugCandidates =
        primaryRemoteSlugKey !== slugKey ? (remoteBySlug.get(primaryRemoteSlugKey) ?? []) : [];
      const aggregatedRemotes = sortRemoteSources(
        dedupeRemotesById([
          matchedPrimaryRemote,
          ...slugRemoteCandidates,
          ...primaryRemoteSlugCandidates,
        ]),
        sourceRepo ?? matchedPrimaryRemote.repoFullName,
        sourcePath ?? matchedPrimaryRemote.rootPath,
      );
      for (const r of aggregatedRemotes) {
        matchedRemoteIds.add(r.id);
      }

      const primaryRemote = aggregatedRemotes[0];
      const status = computeLocalRemoteSyncStatus(primaryLocal, primaryRemote, computeGitBlobSha1);
      const id = usedIds.has(primaryRemote.id)
        ? `${primaryRemote.id}::${primaryLocal.id}`
        : primaryRemote.id;
      usedIds.add(id);
      const aiAnalysis =
        aiAnalysisMap[id] ??
        aiAnalysisMap[primaryRemote.id] ??
        aiAnalysisMap[primaryLocal.id] ??
        group.map((l) => aiAnalysisMap[l.id]).find(Boolean) ??
        aggregatedRemotes.map((r) => aiAnalysisMap[r.id]).find(Boolean);
      const originalDescription = pickBestOriginalDescription(primaryLocal, primaryRemote);

      unified.push({
        id,
        name: primaryLocal.name || primaryRemote.name,
        slug: primaryLocal.slug || primaryRemote.slug,
        description: aiAnalysis?.description || originalDescription,
        originalDescription,
        status,
        local: primaryLocal,
        localInstances,
        remote: primaryRemote,
        remoteSources: aggregatedRemotes,
        aiAnalysis,
        sourceRepo: primaryRemote.repoFullName,
        sourcePath: primaryRemote.rootPath,
      });
    } else {
      const id = usedIds.has(primaryLocal.id)
        ? `${primaryLocal.id}::${primaryLocal.entryFilePath}`
        : primaryLocal.id;
      usedIds.add(id);
      const aiAnalysis =
        aiAnalysisMap[primaryLocal.id] ?? group.map((l) => aiAnalysisMap[l.id]).find(Boolean);
      const originalDescription = pickBestOriginalDescription(primaryLocal, undefined);

      unified.push({
        id,
        name: primaryLocal.name,
        slug: primaryLocal.slug,
        description: aiAnalysis?.description || originalDescription,
        originalDescription,
        status: 'local_only',
        local: primaryLocal,
        localInstances,
        aiAnalysis,
        sourceRepo,
        sourcePath,
      });
    }
  }

  // 4. Aggregate remaining unmatched remote skills by normalized slug
  for (const [, candidates] of remoteBySlug.entries()) {
    const remaining = candidates.filter((r) => !matchedRemoteIds.has(r.id));
    if (remaining.length === 0) continue;

    const sorted = sortRemoteSources(dedupeRemotesById(remaining));
    const primary = sorted[0];
    for (const r of sorted) {
      matchedRemoteIds.add(r.id);
    }
    const aiAnalysis =
      aiAnalysisMap[primary.id] ?? sorted.map((r) => aiAnalysisMap[r.id]).find(Boolean);
    const originalDescription = pickBestOriginalDescription(undefined, primary);

    unified.push({
      id: primary.id,
      name: primary.name,
      slug: primary.slug,
      description: aiAnalysis?.description || originalDescription,
      originalDescription,
      status: 'remote_only',
      remote: primary,
      remoteSources: sorted,
      aiAnalysis,
      sourceRepo: primary.repoFullName,
      sourcePath: primary.rootPath,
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
