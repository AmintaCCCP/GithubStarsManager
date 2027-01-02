import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_KNOWLEDGE_BASE_SYNC_PREFS,
  OBSIDIAN_EXPORTER_ID,
  OBSIDIAN_EXPORTER_PLUGIN_ID,
  buildKnowledgeBaseAccountKey,
  buildKnowledgeBaseExporterKey,
  clearLastKnowledgeBaseSyncError,
  loadKnowledgeBaseSyncPreferences,
  loadLastKnowledgeBaseSyncError,
  loadLastKnowledgeBaseSyncSummary,
  resolveObsidianExporter,
  saveKnowledgeBaseSyncPreferences,
  saveLastKnowledgeBaseSyncError,
  saveLastKnowledgeBaseSyncSummary,
} from './knowledgeBaseSyncConfig';

describe('knowledgeBaseSyncConfig', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('builds stable account keys and handles missing/anonymous users safely', () => {
    expect(buildKnowledgeBaseAccountKey({ id: 42 }, 'default')).toBe('default:u42');
    expect(buildKnowledgeBaseAccountKey({ id: 42 }, 'default')).toBe('default:u42');
    expect(buildKnowledgeBaseAccountKey({ id: 7 }, 'default')).not.toBe(
      buildKnowledgeBaseAccountKey({ id: 42 }, 'default'),
    );
    expect(buildKnowledgeBaseAccountKey({ id: 42 }, 'p_42')).not.toBe(
      buildKnowledgeBaseAccountKey({ id: 42 }, 'default'),
    );
    expect(buildKnowledgeBaseAccountKey(null, 'default')).toBe('default:anonymous');
    expect(buildKnowledgeBaseAccountKey(undefined, '')).toBe('default:anonymous');
    expect(buildKnowledgeBaseAccountKey({ id: Number.NaN }, 'default')).toBe('default:anonymous');
    expect(buildKnowledgeBaseAccountKey({ id: null }, 'default')).toBe('default:anonymous');
  });

  it('prefers obsidian-by-category and falls back to the first official exporter', () => {
    const markdown = { pluginId: OBSIDIAN_EXPORTER_PLUGIN_ID, id: 'obsidian-markdown' };
    const byCategory = { pluginId: OBSIDIAN_EXPORTER_PLUGIN_ID, id: OBSIDIAN_EXPORTER_ID };
    const thirdParty = { pluginId: 'com.example.other', id: 'obsidian-by-category' };

    expect(resolveObsidianExporter([markdown, byCategory, thirdParty])).toBe(byCategory);
    expect(resolveObsidianExporter([markdown, thirdParty])).toBe(markdown);
    expect(resolveObsidianExporter([thirdParty])).toBeNull();
    expect(resolveObsidianExporter([])).toBeNull();
  });

  it('scopes preferences, last-sync summary, and exporter keys per account/profile', () => {
    const accountA = buildKnowledgeBaseAccountKey({ id: 1 }, 'default');
    const accountB = buildKnowledgeBaseAccountKey({ id: 2 }, 'default');
    const sameUserOtherProfile = buildKnowledgeBaseAccountKey({ id: 1 }, 'p_1');

    expect(loadKnowledgeBaseSyncPreferences(accountA)).toEqual(DEFAULT_KNOWLEDGE_BASE_SYNC_PREFS);
    saveKnowledgeBaseSyncPreferences({ autoSyncAfterStars: true }, accountA);
    saveLastKnowledgeBaseSyncSummary(
      {
        targetDir: '/vault/a',
        fileCount: 1,
        createdCount: 1,
        updatedCount: 0,
        skippedCount: 0,
        archivedCount: 0,
        syncedAt: '2026-01-01T00:00:00.000Z',
        trigger: 'manual',
      },
      accountA,
    );

    expect(loadKnowledgeBaseSyncPreferences(accountA).autoSyncAfterStars).toBe(true);
    expect(loadKnowledgeBaseSyncPreferences(accountB).autoSyncAfterStars).toBe(false);
    expect(loadKnowledgeBaseSyncPreferences(sameUserOtherProfile).autoSyncAfterStars).toBe(false);
    expect(loadLastKnowledgeBaseSyncSummary(accountA)?.targetDir).toBe('/vault/a');
    expect(loadLastKnowledgeBaseSyncSummary(accountB)).toBeNull();
    expect(loadLastKnowledgeBaseSyncSummary(sameUserOtherProfile)).toBeNull();

    const exporter = { pluginId: OBSIDIAN_EXPORTER_PLUGIN_ID, id: OBSIDIAN_EXPORTER_ID };
    const exporterKeyA = buildKnowledgeBaseExporterKey(accountA, exporter);
    const exporterKeyB = buildKnowledgeBaseExporterKey(accountB, exporter);
    expect(exporterKeyA).not.toBe(exporterKeyB);
    expect(exporterKeyA).toContain(`${OBSIDIAN_EXPORTER_PLUGIN_ID}:${OBSIDIAN_EXPORTER_ID}`);
  });

  it('persists, isolates, and clears per-account last sync errors and supports movedCount', () => {
    const accountA = buildKnowledgeBaseAccountKey({ id: 10 }, 'default');
    const accountB = buildKnowledgeBaseAccountKey({ id: 20 }, 'default');

    saveLastKnowledgeBaseSyncError(
      {
        errorCode: 'PLUGIN_EXPORT_INVALID_DIRECTORY',
        failedAt: '2026-06-01T12:00:00.000Z',
        targetDir: null,
        trigger: 'auto',
      },
      accountA,
    );

    expect(loadLastKnowledgeBaseSyncError(accountA)).toEqual({
      errorCode: 'PLUGIN_EXPORT_INVALID_DIRECTORY',
      failedAt: '2026-06-01T12:00:00.000Z',
      targetDir: null,
      trigger: 'auto',
    });
    expect(loadLastKnowledgeBaseSyncError(accountB)).toBeNull();

    clearLastKnowledgeBaseSyncError(accountA);
    expect(loadLastKnowledgeBaseSyncError(accountA)).toBeNull();

    saveLastKnowledgeBaseSyncSummary(
      {
        targetDir: '/vault/moved',
        fileCount: 3,
        createdCount: 1,
        updatedCount: 1,
        movedCount: 2,
        skippedCount: 0,
        archivedCount: 0,
        syncedAt: '2026-06-01T12:05:00.000Z',
        trigger: 'manual',
      },
      accountA,
    );
    expect(loadLastKnowledgeBaseSyncSummary(accountA)?.movedCount).toBe(2);
  });
});
