import type { RemoteDiscoveredSkill, SkillAiAnalysis } from '../../../types/aiSkills';
import type { SkillScenario } from './skillScenarios';
import { isJunkSkillPath, isRemoteSkillAssetPath } from './skillsEngine';

export interface BatchCheckpointLike {
  pendingIds: string[];
  failedIds: string[];
  total: number;
  completed: number;
  language: string;
}

export interface SkillsCleanupSummary {
  removedRemoteSkills: number;
  removedAiAnalyses: number;
  removedScenarioRefs: number;
  removedDuplicateScenarios: number;
  removedCheckpointIds: number;
  totalCleaned: number;
}

const PLACEHOLDER_SKILL_NAMES = new Set([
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

function isJunkSkillId(id: string): boolean {
  if (!id || typeof id !== 'string') return true;
  if (!id.startsWith('remote:')) return false;
  // Format: remote:<owner/repo>:<rootPath>
  const firstColon = id.indexOf(':');
  const secondColon = id.indexOf(':', firstColon + 1);
  if (secondColon === -1) return true;
  const rootPath = id.slice(secondColon + 1);
  if (!rootPath) return true;
  if (isJunkSkillPath(rootPath)) return true;
  return false;
}

export function isValidCachedRemoteSkill(skill: unknown): skill is RemoteDiscoveredSkill {
  if (!skill || typeof skill !== 'object') return false;
  const item = skill as Partial<RemoteDiscoveredSkill>;
  if (typeof item.id !== 'string' || !item.id.trim()) return false;
  if (typeof item.name !== 'string' || !item.name.trim()) return false;
  if (typeof item.slug !== 'string' || !item.slug.trim()) return false;
  if (typeof item.repoFullName !== 'string' || !item.repoFullName.includes('/')) return false;
  if (typeof item.entryPath !== 'string' || !item.entryPath.trim()) return false;
  if (typeof item.rootPath !== 'string' || !item.rootPath.trim()) return false;
  if (!Array.isArray(item.files) || item.files.length === 0) return false;

  if (isJunkSkillPath(item.entryPath) || isJunkSkillPath(item.rootPath)) return false;
  if (!isRemoteSkillAssetPath(item.entryPath)) return false;

  const lowerName = item.name.trim().toLowerCase();
  if (PLACEHOLDER_SKILL_NAMES.has(lowerName)) return false;

  const lowerDesc = String(item.description || '')
    .trim()
    .toLowerCase();
  if (
    lowerDesc &&
    (PLACEHOLDER_SKILL_NAMES.has(lowerDesc) || lowerDesc === '...' || lowerDesc === 'n/a')
  ) {
    return false;
  }

  // Reject version-number-only names/slugs like 1.0.0, v1.2.3
  if (/^v?\d+\.\d+(?:\.\d+)?(?:-[0-9a-z.-]+)?$/i.test(item.slug.trim())) return false;
  if (/^v?\d+\.\d+(?:\.\d+)?(?:-[0-9a-z.-]+)?$/i.test(item.name.trim())) return false;

  return true;
}

export function cleanRemoteSkillsCache(raw: unknown): {
  cleaned: RemoteDiscoveredSkill[];
  removedCount: number;
} {
  if (!Array.isArray(raw)) {
    return { cleaned: [], removedCount: 0 };
  }
  const seenIds = new Set<string>();
  const cleaned: RemoteDiscoveredSkill[] = [];
  let removedCount = 0;

  for (const entry of raw) {
    if (!isValidCachedRemoteSkill(entry)) {
      removedCount += 1;
      continue;
    }
    if (seenIds.has(entry.id)) {
      removedCount += 1;
      continue;
    }
    seenIds.add(entry.id);
    cleaned.push(entry);
  }

  return { cleaned, removedCount };
}

export function cleanAiAnalysesCache(
  raw: unknown,
  validRemoteIds?: Set<string>,
): {
  cleaned: Record<string, SkillAiAnalysis>;
  removedCount: number;
} {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { cleaned: {}, removedCount: 0 };
  }
  const cleaned: Record<string, SkillAiAnalysis> = {};
  let removedCount = 0;

  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== 'object') {
      removedCount += 1;
      continue;
    }
    const analysis = value as Partial<SkillAiAnalysis>;
    if (
      typeof analysis.skillId !== 'string' ||
      !analysis.skillId.trim() ||
      typeof analysis.description !== 'string' ||
      !analysis.description.trim()
    ) {
      removedCount += 1;
      continue;
    }
    if (isJunkSkillId(key) || isJunkSkillId(analysis.skillId)) {
      removedCount += 1;
      continue;
    }
    if (validRemoteIds && key.startsWith('remote:') && !validRemoteIds.has(key)) {
      removedCount += 1;
      continue;
    }
    cleaned[key] = {
      skillId: analysis.skillId,
      description: analysis.description.trim(),
      tags: Array.isArray(analysis.tags)
        ? analysis.tags.filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
        : [],
      language: typeof analysis.language === 'string' ? analysis.language : 'en',
      analyzedAt: typeof analysis.analyzedAt === 'string' ? analysis.analyzedAt : '',
      contentHash: analysis.contentHash,
      promptVersion: analysis.promptVersion,
    };
  }

  return { cleaned, removedCount };
}

export function cleanScenariosCache(
  raw: unknown,
  validRemoteIds?: Set<string>,
): {
  cleaned: SkillScenario[];
  removedRefs: number;
  removedDuplicates: number;
} {
  if (!Array.isArray(raw)) {
    return { cleaned: [], removedRefs: 0, removedDuplicates: 0 };
  }
  const seenIds = new Set<string>();
  const cleaned: SkillScenario[] = [];
  let removedRefs = 0;
  let removedDuplicates = 0;

  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') {
      removedDuplicates += 1;
      continue;
    }
    const sc = entry as Partial<SkillScenario>;
    if (
      typeof sc.id !== 'string' ||
      !sc.id.trim() ||
      typeof sc.name !== 'string' ||
      !sc.name.trim()
    ) {
      removedDuplicates += 1;
      continue;
    }
    const id = sc.id.trim();
    if (seenIds.has(id)) {
      removedDuplicates += 1;
      continue;
    }
    seenIds.add(id);

    const rawSkillIds = Array.isArray(sc.skillIds) ? sc.skillIds : [];
    const uniqueValidIds: string[] = [];
    const seenSkillIds = new Set<string>();
    for (const sid of rawSkillIds) {
      if (typeof sid !== 'string' || !sid.trim()) {
        removedRefs += 1;
        continue;
      }
      const trimmed = sid.trim();
      if (seenSkillIds.has(trimmed)) {
        removedRefs += 1;
        continue;
      }
      if (isJunkSkillId(trimmed)) {
        removedRefs += 1;
        continue;
      }
      if (validRemoteIds && trimmed.startsWith('remote:') && !validRemoteIds.has(trimmed)) {
        removedRefs += 1;
        continue;
      }
      seenSkillIds.add(trimmed);
      uniqueValidIds.push(trimmed);
    }

    const now = new Date().toISOString();
    cleaned.push({
      id,
      name: sc.name.trim(),
      description:
        typeof sc.description === 'string' && sc.description.trim()
          ? sc.description.trim()
          : undefined,
      skillIds: uniqueValidIds,
      enabled: sc.enabled === true,
      isCustom: sc.isCustom === true,
      createdAt: typeof sc.createdAt === 'string' && sc.createdAt ? sc.createdAt : now,
      updatedAt: typeof sc.updatedAt === 'string' && sc.updatedAt ? sc.updatedAt : now,
    });
  }

  return { cleaned, removedRefs, removedDuplicates };
}

export function cleanBatchCheckpoint(
  raw: unknown,
  validRemoteIds?: Set<string>,
): {
  cleaned: BatchCheckpointLike | null;
  removedCount: number;
} {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { cleaned: null, removedCount: 0 };
  }
  const cp = raw as Partial<BatchCheckpointLike>;
  if (!Array.isArray(cp.pendingIds)) {
    return { cleaned: null, removedCount: 1 };
  }

  let removedCount = 0;
  const filterId = (id: unknown): id is string => {
    if (typeof id !== 'string' || !id.trim()) {
      removedCount += 1;
      return false;
    }
    if (isJunkSkillId(id)) {
      removedCount += 1;
      return false;
    }
    if (validRemoteIds && id.startsWith('remote:') && !validRemoteIds.has(id)) {
      removedCount += 1;
      return false;
    }
    return true;
  };

  const pendingIds = Array.from(new Set(cp.pendingIds.filter(filterId)));
  const failedIds = Array.isArray(cp.failedIds)
    ? Array.from(new Set(cp.failedIds.filter(filterId)))
    : [];

  if (pendingIds.length === 0) {
    return { cleaned: null, removedCount };
  }

  const total = Math.max(pendingIds.length, Math.floor(Number(cp.total) || pendingIds.length));
  const completed = Math.min(total, Math.max(0, Math.floor(Number(cp.completed) || 0)));

  return {
    cleaned: {
      pendingIds,
      failedIds,
      total,
      completed,
      language: typeof cp.language === 'string' ? cp.language : '',
    },
    removedCount,
  };
}
