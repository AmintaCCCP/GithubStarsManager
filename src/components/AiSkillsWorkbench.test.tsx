import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { AiSkillsWorkbench } from './AiSkillsWorkbench';
import type { UnifiedSkillItem } from '../types/aiSkills';

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  confirm: vi.fn().mockResolvedValue(true),
  wb: {
    isDesktop: true,
    roots: [],
    workspaceDir: null,
    unifiedSkills: [] as UnifiedSkillItem[],
    filteredSkills: [] as UnifiedSkillItem[],
    statusCounts: {
      all: 2,
      update_available: 0,
      local_modified: 0,
      synced: 0,
      local_only: 2,
      remote_only: 0,
    },
    availableTags: [],
    statusFilter: 'all' as const,
    setStatusFilter: vi.fn(),
    tagFilter: null as string | null,
    setTagFilter: vi.fn(),
    searchQuery: '',
    setSearchQuery: vi.fn(),
    scanningLocal: false,
    probingRemote: false,
    probeProgress: null,
    analyzingSkillIds: new Set<string>(),
    batchAnalyzing: false,
    batchProgress: null,
    cancelBatchAnalyze: vi.fn(),
    retryFailedBatchSkills: vi.fn(),
    activeAiConfig: null,
    language: 'zh',
    syncingSkillId: null,
    rollingBackSlug: null,
    starringRepo: null,
    selectedSkill: null,
    selectSkill: vi.fn(),
    previewFiles: [],
    localEntryContent: '',
    loadingPreview: false,
    backups: [],
    scanLocal: vi.fn().mockResolvedValue(undefined),
    scanWorkspace: vi.fn(),
    probeRemote: vi.fn(),
    analyzeSingleSkill: vi.fn(),
    analyzeBatchSkills: vi.fn(),
    installOrSyncSkill: vi.fn(),
    rollbackSkill: vi.fn(),
    openSkillDir: vi.fn(),
    quickStarSourceRepo: vi.fn(),
  },
}));

vi.mock('../features/skills/hooks/useAiSkillsWorkbench', () => ({
  useAiSkillsWorkbench: () => mocks.wb,
}));

vi.mock('../hooks/useDialog', () => ({
  useDialog: () => ({
    toast: mocks.toast,
    confirm: mocks.confirm,
  }),
}));

vi.mock('../i18n/useT', () => ({
  useT: () => (key: string) => key,
}));

vi.mock('./SkillPreviewDrawer', () => ({
  SkillPreviewDrawer: () => null,
}));

describe('AiSkillsWorkbench (S3)', () => {
  beforeEach(() => {
    localStorage.clear();
    mocks.toast.mockClear();
    mocks.wb.searchQuery = '';
    mocks.wb.tagFilter = null;
    mocks.wb.unifiedSkills = [
      {
        id: 'skill-1',
        name: 'PR Security Auditor',
        slug: 'pr-security-auditor',
        description: 'Audits pull requests for security vulnerabilities',
        status: 'local_only',
        aiAnalysis: {
          skillId: 'skill-1',
          description: 'Audits pull requests for security vulnerabilities',
          tags: ['Security', 'PR', 'Audit', 'ExtraTag4', 'ExtraTag5'],
          language: 'zh',
          analyzedAt: '2026-01-01T00:00:00Z',
        },
        local: {
          id: 'skill-1',
          name: 'PR Security Auditor',
          slug: 'pr-security-auditor',
          description: '',
          rootId: 'claude',
          rootLabel: 'Claude',
          dirPath: '/tmp/sec',
          entryFilePath: '/tmp/sec/SKILL.md',
          entryFileName: 'SKILL.md',
          contentHash: 'h1',
          content: '# Security',
          isManaged: false,
          enabled: true,
          files: ['SKILL.md'],
          updatedAt: '2026-01-01T00:00:00Z',
        },
      },
      {
        id: 'skill-2',
        name: 'React Perf Optimizer',
        slug: 'react-perf',
        description: 'Optimizes React rendering performance',
        status: 'local_only',
        aiAnalysis: {
          skillId: 'skill-2',
          description: 'Optimizes React rendering performance',
          tags: ['React', 'Frontend'],
          language: 'zh',
          analyzedAt: '2026-01-01T00:00:00Z',
        },
        local: {
          id: 'skill-2',
          name: 'React Perf Optimizer',
          slug: 'react-perf',
          description: '',
          rootId: 'claude',
          rootLabel: 'Claude',
          dirPath: '/tmp/react',
          entryFilePath: '/tmp/react/SKILL.md',
          entryFileName: 'SKILL.md',
          contentHash: 'h2',
          content: '# React',
          isManaged: false,
          enabled: false,
          files: ['SKILL.md'],
          updatedAt: '2026-01-01T00:00:00Z',
        },
      },
    ];
  });

  it('hides AI tag filter panel by default and toggles it on demand, capping card tags at 3', () => {
    render(<AiSkillsWorkbench />);

    // Tag filter panel is hidden by default
    expect(screen.queryByTestId('ai-skills-tag-filter-panel')).toBeNull();
    // Card shows max 3 tags (ExtraTag4 and ExtraTag5 not shown on card)
    expect(screen.queryByText('ExtraTag4')).toBeNull();
    expect(screen.getByText('Security')).toBeTruthy();

    // Clicking tag filter toggle reveals the panel
    fireEvent.click(screen.getByTestId('ai-skills-tag-filter-toggle'));
    expect(screen.getByTestId('ai-skills-tag-filter-panel')).toBeTruthy();
  });

  it('renders context budget summary and generates scenario profiles on auto-classify', () => {
    render(<AiSkillsWorkbench />);

    expect(screen.getByTestId('context-budget-summary')).toBeTruthy();
    fireEvent.click(screen.getByTestId('ai-skills-auto-classify-btn'));
    expect(screen.getByText('PR & Security Review')).toBeTruthy();
    expect(screen.getByText('Frontend & UI')).toBeTruthy();
  });
});
