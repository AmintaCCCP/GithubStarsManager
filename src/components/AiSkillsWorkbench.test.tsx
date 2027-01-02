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
    scanningWorkspace: false,
    probingRemote: false,
    probeProgress: null,
    analyzingSkillIds: new Set<string>(),
    batchAnalyzing: false,
    batchOperating: false,
    batchProgress: null as {
      completed: number;
      total: number;
      failedIds: string[];
      interrupted?: boolean;
    } | null,
    cancelBatchAnalyze: vi.fn(),
    dismissBatchProgress: vi.fn(),
    retryFailedBatchSkills: vi.fn(),
    activeAiConfig: null,
    language: 'zh',
    syncingSkillId: null,
    rollingBackSlug: null,
    rollingBackBackupId: null as string | null,
    starringRepo: null,
    selectedSkill: null,
    selectSkill: vi.fn(),
    previewFiles: [],
    localEntryContent: '',
    loadingPreview: false,
    backups: [],
    allBackups: [] as Array<{
      id: string;
      targetPath: string;
      relativePath: string;
      sourceRepo?: string;
      reason?: string;
      createdAt: string;
    }>,
    loadingBackups: false,
    loadAllBackups: vi.fn().mockResolvedValue(undefined),
    restoreBackupById: vi.fn().mockResolvedValue(true),
    undoDeleteSnapshots: vi.fn().mockResolvedValue(undefined),
    scanLocal: vi.fn().mockResolvedValue(undefined),
    scanWorkspace: vi.fn(),
    probeRemote: vi.fn(),
    analyzeSingleSkill: vi.fn(),
    analyzeBatchSkills: vi.fn(),
    installOrSyncSkill: vi.fn(),
    rollbackSkill: vi.fn(),
    openSkillDir: vi.fn(),
    quickStarSourceRepo: vi.fn(),
    batchUpdateLocalSkills: vi.fn().mockResolvedValue(undefined),
    batchSetLocalSkillsEnabled: vi.fn().mockResolvedValue(undefined),
    batchDeleteLocalSkills: vi.fn().mockResolvedValue(true),
    cleanupInvalidCache: vi.fn(),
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
    mocks.wb.statusFilter = 'all';
    mocks.wb.allBackups = [];
    mocks.wb.loadAllBackups.mockClear();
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

  it('renders context budget summary and generates localized scenario profiles on auto-classify', () => {
    render(<AiSkillsWorkbench />);

    expect(screen.getByTestId('context-budget-summary')).toBeTruthy();
    fireEvent.click(screen.getByTestId('ai-skills-auto-classify-btn'));
    expect(screen.getByText('代码审查与安全')).toBeTruthy();
    expect(screen.getByText('前端与界面')).toBeTruthy();
    expect(screen.getByTestId('scenario-toggle-scenario-review-security').textContent).toBe(
      'aiSkills.toggle-on',
    );
  });

  it('does not flip scenario enabled state or persist when IPC setSkillEnabled fails', async () => {
    const originalElectronAPI = window.electronAPI;
    const setSkillEnabledMock = vi.fn().mockResolvedValue({ ok: false, error: 'disk error' });
    window.electronAPI = {
      skills: {
        setSkillEnabled: setSkillEnabledMock,
      },
    } as unknown as typeof window.electronAPI;

    try {
      render(<AiSkillsWorkbench />);
      fireEvent.click(screen.getByTestId('ai-skills-auto-classify-btn'));

      const toggleBtn = screen.getByTestId('scenario-toggle-scenario-review-security');
      expect(toggleBtn.getAttribute('aria-pressed')).toBe('true');

      fireEvent.click(toggleBtn);
      await vi.waitFor(() => expect(setSkillEnabledMock).toHaveBeenCalledTimes(1));
      await vi.waitFor(() => expect(mocks.wb.scanLocal).toHaveBeenCalled());

      // State must remain true because IPC returned ok: false
      expect(toggleBtn.getAttribute('aria-pressed')).toBe('true');
      const stored = JSON.parse(
        localStorage.getItem('gsm:ai-skills-scenarios:v1') || '[]',
      ) as Array<{
        id: string;
        enabled: boolean;
      }>;
      expect(stored.find((s) => s.id === 'scenario-review-security')?.enabled).toBe(true);
    } finally {
      window.electronAPI = originalElectronAPI;
    }
  });

  it('renders cancelled batch status with dismiss action instead of partial failure', () => {
    mocks.wb.batchAnalyzing = false;
    mocks.wb.batchProgress = {
      completed: 2,
      total: 5,
      failedIds: [],
      interrupted: true,
    };

    try {
      render(<AiSkillsWorkbench />);
      const banner = screen.getByTestId('batch-analysis-status');
      expect(banner.textContent).toContain('aiSkills.batch-cancelled');
      expect(banner.textContent).not.toContain('aiSkills.batch-partial-failed');

      const closeBtn = screen.getByLabelText('syncModeChoiceModal.close');
      fireEvent.click(closeBtn);
      expect(mocks.wb.dismissBatchProgress).toHaveBeenCalledTimes(1);
    } finally {
      mocks.wb.batchProgress = null;
    }
  });

  it('opens scenario creation modal instead of inline silent binding of 6 skills', () => {
    render(<AiSkillsWorkbench />);

    fireEvent.click(screen.getByTestId('ai-skills-new-scenario-btn'));

    // Modal opens in create mode with empty selection (no silent slice(0, 6))
    const skillList = screen.getByTestId('scenario-edit-skill-list');
    const checkboxes = skillList.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect(Array.from(checkboxes).every((c) => !c.checked)).toBe(true);
  });

  it('disables scenario toggle as filter-only when scenario has zero writable local skills', () => {
    mocks.wb.unifiedSkills = [
      {
        id: 'remote-only-1',
        name: 'Remote Only Skill',
        slug: 'remote-only-1',
        description: 'Remote',
        status: 'remote_only',
      },
    ];
    localStorage.setItem(
      'gsm:ai-skills-scenarios:v1',
      JSON.stringify([
        {
          id: 'sc-remote',
          name: 'Remote Scenario',
          skillIds: ['remote-only-1'],
          enabled: false,
          isCustom: true,
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
        },
      ]),
    );

    render(<AiSkillsWorkbench />);

    const toggleBtn = screen.getByTestId('scenario-toggle-sc-remote') as HTMLButtonElement;
    expect(toggleBtn.disabled).toBe(true);
    expect(toggleBtn.textContent).toBe('aiSkills.scenario-filter-only');
  });

  it('prunes hidden batch selections on filter change and gates batch update on update_available skills', () => {
    mocks.wb.unifiedSkills = [
      {
        ...mocks.wb.unifiedSkills[0],
        id: 'skill-synced',
        status: 'synced',
      },
      {
        ...mocks.wb.unifiedSkills[1],
        id: 'skill-updatable',
        status: 'update_available',
        remote: {
          id: 'remote:acme/skills:react-perf',
          name: 'React Perf Optimizer',
          slug: 'react-perf',
          description: 'Optimizes React rendering performance',
          repoFullName: 'acme/skills',
          repoHtmlUrl: 'https://github.com/acme/skills',
          defaultBranch: 'main',
          commitSha: 'sha-new',
          kind: 'skill_md',
          rootPath: '.claude/skills/react-perf',
          entryPath: '.claude/skills/react-perf/SKILL.md',
          files: [],
          stargazersCount: 100,
        },
        local: {
          ...mocks.wb.unifiedSkills[1].local!,
          enabled: true,
        },
      },
    ];
    mocks.wb.statusFilter = 'all';

    const { rerender } = render(<AiSkillsWorkbench />);

    // Select both skills
    fireEvent.click(screen.getByTestId('skill-batch-checkbox-skill-synced'));
    fireEvent.click(screen.getByTestId('skill-batch-checkbox-skill-updatable'));

    const batchUpdateBtn = screen.getByTestId('batch-update-btn') as HTMLButtonElement;
    expect(batchUpdateBtn.disabled).toBe(false);

    // Switch filter so only synced skill is visible -> updatable selection is pruned
    mocks.wb.statusFilter = 'synced' as unknown as 'all';
    rerender(<AiSkillsWorkbench />);

    // Now only skill-synced is selected -> batch update must be disabled
    expect((screen.getByTestId('batch-update-btn') as HTMLButtonElement).disabled).toBe(true);

    // Reset filter for other tests
    mocks.wb.statusFilter = 'all';
  });

  it('shows contextual filtered empty state with one-click reset when search yields zero matches', () => {
    mocks.wb.searchQuery = 'nonexistent-query-xyz';
    render(<AiSkillsWorkbench />);

    expect(screen.getByTestId('ai-skills-filtered-empty')).toBeTruthy();
    fireEvent.click(screen.getByTestId('reset-all-filters-btn'));
    expect(mocks.wb.setSearchQuery).toHaveBeenCalledWith('');
    expect(mocks.wb.setStatusFilter).toHaveBeenCalledWith('all');
    expect(mocks.wb.setTagFilter).toHaveBeenCalledWith(null);
  });

  it('shows cold-start empty state when no skills exist and opens history backups drawer from header', () => {
    mocks.wb.unifiedSkills = [];
    mocks.wb.allBackups = [
      {
        id: 'bk-1',
        targetPath: '/tmp/review',
        relativePath: 'review',
        reason: 'delete',
        createdAt: '2026-04-10T10:00:00Z',
      },
    ];

    render(<AiSkillsWorkbench />);

    expect(screen.getByTestId('ai-skills-cold-empty')).toBeTruthy();
    expect(screen.getByTestId('ai-skills-more-actions-btn')).toBeTruthy();

    // The mount effect already loads backups for the badge; isolate the button's own refresh.
    mocks.wb.loadAllBackups.mockClear();
    fireEvent.click(screen.getByTestId('ai-skills-backups-btn'));
    expect(mocks.wb.loadAllBackups).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('skill-backups-drawer')).toBeTruthy();
  });

  it('keeps the new-scenario draft when the skills list refreshes while the dialog is open', () => {
    const { rerender } = render(<AiSkillsWorkbench />);

    // Prefill from the batch selection, then type a name and change the selection.
    fireEvent.click(screen.getByTestId('skill-batch-checkbox-skill-1'));
    fireEvent.click(screen.getByTestId('ai-skills-new-scenario-btn'));
    expect(screen.getByTestId('scenario-edit-skill-list')).toBeTruthy();

    fireEvent.change(screen.getByTestId('scenario-edit-name-input'), {
      target: { value: 'Security Bundle' },
    });
    let checkboxes = screen
      .getByTestId('scenario-edit-skill-list')
      .querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect(checkboxes[0].checked).toBe(true);
    expect(checkboxes[1].checked).toBe(false);
    fireEvent.click(checkboxes[1]);

    // Background refresh (scan / batch AI analysis) produces new item identities.
    mocks.wb.unifiedSkills = mocks.wb.unifiedSkills.map((skill) => ({
      ...skill,
      local: skill.local ? { ...skill.local } : undefined,
    }));
    rerender(<AiSkillsWorkbench />);

    expect((screen.getByTestId('scenario-edit-name-input') as HTMLInputElement).value).toBe(
      'Security Bundle',
    );
    checkboxes = screen
      .getByTestId('scenario-edit-skill-list')
      .querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect(checkboxes[0].checked).toBe(true);
    expect(checkboxes[1].checked).toBe(true);
  });

  it('uses semantic sibling controls in SkillCard so checkbox Space and AI button Enter/Space do not trigger preview', async () => {
    const user = (await import('@testing-library/user-event')).default.setup();
    mocks.wb.analyzeSingleSkill.mockClear();
    mocks.wb.selectSkill.mockClear();
    render(<AiSkillsWorkbench />);

    const card = screen.getByTestId('skill-card-skill-1');
    expect(card.tagName).toBe('ARTICLE');
    expect(card.getAttribute('role')).toBeNull();
    // No role="button" wrapping nested interactive controls
    expect(card.querySelector('[role="button"] input, [role="button"] button')).toBeNull();

    const checkbox = screen.getByTestId('skill-batch-checkbox-skill-1') as HTMLInputElement;
    expect(checkbox.className).toContain('focus-visible:ring-2');
    expect(checkbox.className).toContain('focus-visible:ring-ring');

    // Focusing checkbox and pressing Space toggles selection without opening preview
    checkbox.focus();
    await user.keyboard(' ');
    expect(checkbox.checked).toBe(true);
    expect(mocks.wb.selectSkill).not.toHaveBeenCalled();

    // Focusing single-skill AI analyze button and pressing Enter/Space triggers analysis without opening preview
    const analyzeButtons = screen.getAllByRole('button', { name: /aiSkills\.ai-analyze-short/ });
    analyzeButtons[0].focus();
    await user.keyboard('{Enter}');
    expect(mocks.wb.analyzeSingleSkill).toHaveBeenCalledTimes(1);
    expect(mocks.wb.selectSkill).not.toHaveBeenCalled();

    analyzeButtons[0].focus();
    await user.keyboard(' ');
    expect(mocks.wb.analyzeSingleSkill).toHaveBeenCalledTimes(2);
    expect(mocks.wb.selectSkill).not.toHaveBeenCalled();

    // Focusing preview trigger button and pressing Enter/Space opens preview
    const previewTrigger = screen.getByTestId('skill-preview-trigger-skill-1');
    expect(previewTrigger.className).toContain('focus-visible:ring-2');
    expect(previewTrigger.className).toContain('focus-visible:ring-ring');
    previewTrigger.focus();
    await user.keyboard('{Enter}');
    expect(mocks.wb.selectSkill).toHaveBeenCalledTimes(1);
    await user.keyboard(' ');
    expect(mocks.wb.selectSkill).toHaveBeenCalledTimes(2);
  });

  it('gives scenario edit button at least 24x24px hit area and consistent focus-visible rings on all scenario pill buttons', () => {
    localStorage.setItem(
      'gsm:ai-skills-scenarios:v1',
      JSON.stringify([
        {
          id: 'sc-1',
          name: 'Frontend',
          skillIds: ['skill-1'],
          enabled: true,
          isCustom: true,
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
        },
      ]),
    );

    render(<AiSkillsWorkbench />);

    const editBtn = screen.getByTestId('scenario-edit-btn-sc-1');
    expect(editBtn.className).toContain('min-h-6');
    expect(editBtn.className).toContain('min-w-6');
    expect(editBtn.className).toContain('focus-visible:ring-2');
    expect(editBtn.className).toContain('focus-visible:ring-ring');

    const toggleBtn = screen.getByTestId('scenario-toggle-sc-1');
    expect(toggleBtn.className).toContain('focus-visible:ring-2');
    expect(toggleBtn.className).toContain('focus-visible:ring-ring');

    const pillContainer = editBtn.parentElement!;
    const filterBtn = pillContainer.querySelector('button');
    expect(filterBtn?.className).toContain('focus-visible:ring-2');
    expect(filterBtn?.className).toContain('focus-visible:ring-ring');
  });
});
