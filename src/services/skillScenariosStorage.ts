import type { SkillScenario } from '../features/skills/application/skillScenarios';

const SKILL_SCENARIOS_STORAGE_KEY = 'gsm:ai-skills-scenarios:v1';

function normalizeStoredScenario(value: unknown): SkillScenario | null {
  if (!value || typeof value !== 'object') return null;
  const item = value as Record<string, unknown>;
  if (typeof item.id !== 'string' || !item.id.trim()) return null;
  if (typeof item.name !== 'string' || !item.name.trim()) return null;
  if (!Array.isArray(item.skillIds)) return null;
  const now = new Date().toISOString();
  const createdAt =
    typeof item.createdAt === 'string' && item.createdAt.trim() ? item.createdAt : now;
  const updatedAt =
    typeof item.updatedAt === 'string' && item.updatedAt.trim() ? item.updatedAt : createdAt;
  const description =
    typeof item.description === 'string' && item.description.trim()
      ? item.description.trim()
      : undefined;
  return {
    id: item.id.trim(),
    name: item.name.trim(),
    description,
    skillIds: Array.from(
      new Set(
        item.skillIds
          .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
          .map((id) => id.trim()),
      ),
    ),
    enabled: item.enabled === true,
    isCustom: item.isCustom === true,
    createdAt,
    updatedAt,
  };
}

export function loadSkillScenarios(): SkillScenario[] {
  try {
    const raw = localStorage.getItem(SKILL_SCENARIOS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seenIds = new Set<string>();
    const scenarios: SkillScenario[] = [];
    for (const item of parsed) {
      const normalized = normalizeStoredScenario(item);
      if (!normalized || seenIds.has(normalized.id)) continue;
      seenIds.add(normalized.id);
      scenarios.push(normalized);
    }
    return scenarios;
  } catch {
    return [];
  }
}

export function saveSkillScenarios(scenarios: SkillScenario[]): void {
  try {
    localStorage.setItem(SKILL_SCENARIOS_STORAGE_KEY, JSON.stringify(scenarios));
  } catch {
    // Ignore storage quota errors
  }
}
