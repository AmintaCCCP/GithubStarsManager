import type { SkillScenario } from '../features/skills/application/skillScenarios';

const SKILL_SCENARIOS_STORAGE_KEY = 'gsm:ai-skills-scenarios:v1';

export function loadSkillScenarios(): SkillScenario[] {
  try {
    const raw = localStorage.getItem(SKILL_SCENARIOS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is SkillScenario =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof item.id === 'string' &&
        typeof item.name === 'string' &&
        Array.isArray(item.skillIds),
    );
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
