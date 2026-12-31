import { describe, expect, it } from 'vitest';
import {
  defaultMcpConfig,
  defaultDiscoveryChannels,
  normalizeAICacheSettings,
  normalizeMcpConfig,
  normalizeRepositoryChatSettings,
} from './schema';

describe('normalizeMcpConfig', () => {
  it('keeps redactSensitive enabled by default and preserves explicit booleans', () => {
    expect(defaultMcpConfig.redactSensitive).toBe(true);
    expect(normalizeMcpConfig({}).redactSensitive).toBe(true);
    expect(normalizeMcpConfig({ redactSensitive: false }).redactSensitive).toBe(false);
    expect(normalizeMcpConfig({ redactSensitive: true }).redactSensitive).toBe(true);
  });

  it('falls back to redactSensitive enabled for non-boolean values', () => {
    expect(normalizeMcpConfig({ redactSensitive: 'false' }).redactSensitive).toBe(true);
    expect(normalizeMcpConfig({ redactSensitive: 0 }).redactSensitive).toBe(true);
    expect(normalizeMcpConfig({ redactSensitive: null }).redactSensitive).toBe(true);
  });
});

describe('normalizeRepositoryChatSettings', () => {
  it('migrates legacy tool limits into the evidence-driven agent budget', () => {
    const settings = normalizeRepositoryChatSettings({ maxToolsPerTurn: 7 });

    expect(settings.maxToolsPerTurn).toBe(7);
    expect(settings.agentBudget).toMatchObject({
      maxTurns: 4,
      maxToolCalls: 7,
      maxReadFiles: 8,
      maxCodeReads: 3,
      maxNoProgressRounds: 2,
      maxDurationMs: 90_000,
    });
  });

  it('normalizes every agent budget boundary and keeps code reads within file reads', () => {
    const settings = normalizeRepositoryChatSettings({
      maxToolsPerTurn: 1,
      agentBudget: {
        maxTurns: 99,
        maxToolCalls: 99,
        maxReadFiles: 2,
        maxCodeReads: 12,
        maxNoProgressRounds: 99,
        maxDurationMs: 999_999,
      },
    });

    expect(settings.maxToolsPerTurn).toBe(48);
    expect(settings.agentBudget).toEqual({
      maxTurns: 8,
      maxToolCalls: 48,
      maxReadFiles: 2,
      maxCodeReads: 2,
      maxNoProgressRounds: 4,
      maxDurationMs: 300_000,
    });
  });

  it('normalizes the task depth and rejects unknown values', () => {
    expect(normalizeRepositoryChatSettings({}).taskDepth).toBe('default');
    expect(normalizeRepositoryChatSettings({ taskDepth: 'quick' }).taskDepth).toBe('quick');
    expect(normalizeRepositoryChatSettings({ taskDepth: 'deep' }).taskDepth).toBe('deep');
    expect(normalizeRepositoryChatSettings({ taskDepth: 'unlimited' }).taskDepth).toBe('unlimited');
    expect(normalizeRepositoryChatSettings({ taskDepth: 'bogus' }).taskDepth).toBe('default');
    expect(normalizeRepositoryChatSettings({ taskDepth: 42 }).taskDepth).toBe('default');
  });

  it('keeps the README fast path enabled by default and honors explicit opt-outs', () => {
    expect(normalizeRepositoryChatSettings({}).fastPath).toBe(true);
    expect(normalizeRepositoryChatSettings({ fastPath: true }).fastPath).toBe(true);
    expect(normalizeRepositoryChatSettings({ fastPath: false }).fastPath).toBe(false);
  });

  it('normalizes the thread layout preference', () => {
    expect(normalizeRepositoryChatSettings({}).layout).toBe('sheet');
    expect(normalizeRepositoryChatSettings({ layout: 'fullscreen' }).layout).toBe('fullscreen');
    expect(normalizeRepositoryChatSettings({ layout: 'invalid' }).layout).toBe('sheet');
  });
});

describe('normalizeAICacheSettings', () => {
  it('snaps non-option retentionDays to the closest supported option so Select renders a label', () => {
    const normalized = normalizeAICacheSettings({
      releaseSummary: { enabled: false, retentionDays: 14 },
      discoveryAnalysis: { enabled: true, retentionDays: 25 },
    });
    expect(normalized).toEqual({
      releaseSummary: { enabled: false, retentionDays: 7 },
      discoveryAnalysis: { enabled: true, retentionDays: 30 },
    });

    expect(
      normalizeAICacheSettings({ releaseSummary: { retentionDays: 100 } }).releaseSummary
        .retentionDays,
    ).toBe(90);
    expect(
      normalizeAICacheSettings({ releaseSummary: { retentionDays: 999 } }).releaseSummary
        .retentionDays,
    ).toBe(365);
    expect(
      normalizeAICacheSettings({ releaseSummary: { retentionDays: -5 } }).releaseSummary
        .retentionDays,
    ).toBe(0);
    expect(
      normalizeAICacheSettings({ releaseSummary: { retentionDays: 0 } }).releaseSummary
        .retentionDays,
    ).toBe(0);
  });
});

describe('defaultDiscoveryChannels', () => {
  it('enables only the 5 core channels by default and marks the other 5 as opt-in while preserving all channel IDs', () => {
    const enabledIds = defaultDiscoveryChannels.filter((ch) => ch.enabled).map((ch) => ch.id);
    const disabledIds = defaultDiscoveryChannels.filter((ch) => !ch.enabled).map((ch) => ch.id);

    expect(enabledIds).toEqual(['trending', 'hot-release', 'following-radar', 'topic', 'search']);
    expect(disabledIds).toEqual(['most-popular', 'x-tweet', 'telegram', 'weekly', 'code-search']);
    expect(defaultDiscoveryChannels).toHaveLength(10);
  });
});
