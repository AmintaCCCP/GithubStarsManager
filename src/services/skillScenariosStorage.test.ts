import { beforeEach, describe, expect, it } from 'vitest';
import { loadSkillScenarios, saveSkillScenarios } from './skillScenariosStorage';

const STORAGE_KEY = 'gsm:ai-skills-scenarios:v1';

describe('skillScenariosStorage', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('returns an empty list for missing or corrupt storage values', () => {
    expect(loadSkillScenarios()).toEqual([]);

    localStorage.setItem(STORAGE_KEY, '{not valid json');
    expect(loadSkillScenarios()).toEqual([]);

    localStorage.setItem(STORAGE_KEY, JSON.stringify({ scenarios: [] }));
    expect(loadSkillScenarios()).toEqual([]);
  });

  it('filters invalid records, dedupes ids and skill ids, and normalizes fields', () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify([
        null,
        { id: '', name: 'Empty id', skillIds: [] },
        { id: 'no-skills', name: 'Missing skillIds' },
        {
          id: '  scenario-a  ',
          name: '  Scenario A  ',
          description: '  Useful  ',
          skillIds: ['skill-1', ' skill-1 ', '', 42, 'skill-2'],
          enabled: true,
          isCustom: 'yes',
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '  ',
        },
        {
          id: 'scenario-a',
          name: 'Duplicate id',
          skillIds: ['skill-3'],
        },
        {
          id: 'scenario-b',
          name: 'Scenario B',
          skillIds: ['skill-2'],
        },
      ]),
    );

    const loaded = loadSkillScenarios();
    expect(loaded).toHaveLength(2);
    expect(loaded[0]).toEqual({
      id: 'scenario-a',
      name: 'Scenario A',
      description: 'Useful',
      skillIds: ['skill-1', 'skill-2'],
      enabled: true,
      isCustom: false,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
    expect(loaded[1].id).toBe('scenario-b');
    expect(loaded[1].enabled).toBe(false);
    expect(loaded[1].isCustom).toBe(false);
    expect(typeof loaded[1].createdAt).toBe('string');
    expect(loaded[1].createdAt.length).toBeGreaterThan(0);
  });

  it('round-trips saved scenarios', () => {
    const scenarios = [
      {
        id: 'scenario-custom-1',
        name: 'Custom',
        description: 'My custom scenario',
        skillIds: ['skill-1'],
        enabled: true,
        isCustom: true,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-02T00:00:00.000Z',
      },
    ];
    saveSkillScenarios(scenarios);
    expect(loadSkillScenarios()).toEqual(scenarios);
  });
});
