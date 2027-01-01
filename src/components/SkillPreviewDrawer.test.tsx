import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SkillPreviewDrawer } from './SkillPreviewDrawer';
import type { UnifiedSkillItem } from '../types/aiSkills';

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  confirm: vi.fn().mockResolvedValue(true),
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

vi.mock('./MarkdownRenderer', () => ({
  default: ({ content }: { content: string }) => (
    <div data-testid="markdown-preview">{content}</div>
  ),
}));

function makeLocalSkill(enabled = true): UnifiedSkillItem {
  return {
    id: 'local:demo',
    name: 'Code Review Helper',
    slug: 'code-review',
    description: 'Reviews PRs',
    status: 'local_only',
    local: {
      id: 'local:demo',
      name: 'Code Review Helper',
      slug: 'code-review',
      description: 'Reviews PRs',
      rootId: 'claude',
      rootLabel: 'Claude Code (~/.claude/skills)',
      dirPath: '/Users/tester/.claude/skills/code-review',
      entryFilePath: '/Users/tester/.claude/skills/code-review/SKILL.md',
      entryFileName: 'SKILL.md',
      contentHash: 'abc',
      content: '# Code Review Helper',
      isManaged: false,
      isReadOnly: false,
      enabled,
      files: ['code-review/SKILL.md'],
      updatedAt: '2026-01-01T00:00:00Z',
    },
  };
}

describe('SkillPreviewDrawer (S1)', () => {
  const originalElectronAPI = window.electronAPI;
  let readSkillTreeMock: ReturnType<typeof vi.fn>;
  let readSkillFileMock: ReturnType<typeof vi.fn>;
  let setSkillEnabledMock: ReturnType<typeof vi.fn>;
  let deleteSkillMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mocks.toast.mockClear();
    mocks.confirm.mockReset().mockResolvedValue(true);
    readSkillTreeMock = vi.fn().mockResolvedValue({
      ok: true,
      nodes: [
        { name: 'SKILL.md', relativePath: 'SKILL.md', type: 'file', ext: '.md', sizeBytes: 20 },
        {
          name: 'scripts',
          relativePath: 'scripts',
          type: 'dir',
          children: [
            {
              name: 'check.sh',
              relativePath: 'scripts/check.sh',
              type: 'file',
              ext: '.sh',
              sizeBytes: 32,
            },
          ],
        },
      ],
    });
    readSkillFileMock = vi.fn().mockResolvedValue({
      ok: true,
      relativePath: 'scripts/check.sh',
      content: '#!/bin/sh\necho ok',
      sizeBytes: 18,
    });
    setSkillEnabledMock = vi
      .fn()
      .mockResolvedValue({ ok: true, results: [{ ok: true }], succeeded: 1, failed: 0 });
    deleteSkillMock = vi
      .fn()
      .mockResolvedValue({ ok: true, results: [{ ok: true }], snapshotIds: ['snap-1'] });

    window.electronAPI = {
      skills: {
        scanLocal: vi.fn(),
        getTargets: vi.fn(),
        installOrUpdate: vi.fn(),
        rollback: vi.fn(),
        listBackups: vi.fn(),
        openDir: vi.fn(),
        readSkillTree: readSkillTreeMock,
        readSkillFile: readSkillFileMock,
        setSkillEnabled: setSkillEnabledMock,
        deleteSkill: deleteSkillMock,
      },
    } as unknown as typeof window.electronAPI;
  });

  afterEach(() => {
    window.electronAPI = originalElectronAPI;
  });

  it('renders dual-pane directory tree and loads nested files on demand', async () => {
    render(
      <SkillPreviewDrawer
        skill={makeLocalSkill(true)}
        onClose={vi.fn()}
        isDesktop={true}
        roots={[]}
        previewFiles={[]}
        localEntryContent="# Code Review Helper"
        loadingPreview={false}
        backups={[]}
        isAnalyzing={false}
        isSyncing={false}
        isRollingBack={false}
        isStarring={false}
        onAnalyze={vi.fn()}
        onInstallOrSync={vi.fn()}
        onRollback={vi.fn()}
        onOpenDir={vi.fn()}
        onQuickStar={vi.fn()}
      />,
    );

    await waitFor(() => expect(readSkillTreeMock).toHaveBeenCalled());
    expect(await screen.findByText('check.sh')).toBeTruthy();

    fireEvent.click(screen.getByText('check.sh'));
    await waitFor(() =>
      expect(readSkillFileMock).toHaveBeenCalledWith(
        '/Users/tester/.claude/skills/code-review',
        'scripts/check.sh',
      ),
    );
    expect(await screen.findByText(/echo ok/)).toBeTruthy();
    // Loading indicator must clear after file content resolves (regression test for cache-dep deadlock)
    expect(screen.queryByText('aiSkills.loading-preview')).toBeNull();

    // Switching back to SKILL.md and then back to cached check.sh renders immediately without re-fetching
    fireEvent.click(screen.getByText('SKILL.md'));
    expect(await screen.findByTestId('markdown-preview')).toBeTruthy();
    fireEvent.click(screen.getByText('check.sh'));
    expect(await screen.findByText(/echo ok/)).toBeTruthy();
    expect(screen.queryByText('aiSkills.loading-preview')).toBeNull();
    expect(readSkillFileMock).toHaveBeenCalledTimes(1);
  });

  it('strips leading YAML frontmatter in rendered Markdown preview while preserving raw source', async () => {
    const contentWithFrontmatter = '---\nname: Demo\ndescription: Test\n---\n# Real Heading\nBody';
    render(
      <SkillPreviewDrawer
        skill={makeLocalSkill(true)}
        onClose={vi.fn()}
        isDesktop={true}
        roots={[]}
        previewFiles={[]}
        localEntryContent={contentWithFrontmatter}
        loadingPreview={false}
        backups={[]}
        isAnalyzing={false}
        isSyncing={false}
        isRollingBack={false}
        isStarring={false}
        onAnalyze={vi.fn()}
        onInstallOrSync={vi.fn()}
        onRollback={vi.fn()}
        onOpenDir={vi.fn()}
        onQuickStar={vi.fn()}
      />,
    );

    const rendered = await screen.findByTestId('markdown-preview');
    expect(rendered.textContent).toContain('# Real Heading');
    expect(rendered.textContent).not.toContain('name: Demo');

    // Toggle raw source view -> shows full YAML frontmatter
    fireEvent.click(screen.getByText('aiSkills.view-source'));
    expect(await screen.findByText(/name: Demo/)).toBeTruthy();
  });

  it('toggles enable/disable and deletes with backup confirmation using single refresh path when onSkillMutated is provided', async () => {
    const onSkillMutated = vi.fn();
    const onClose = vi.fn();
    const onUndoDelete = vi.fn();
    const eventListener = vi.fn();
    window.addEventListener('gsm:skills-local-changed', eventListener);

    try {
      render(
        <SkillPreviewDrawer
          skill={makeLocalSkill(true)}
          onClose={onClose}
          isDesktop={true}
          roots={[]}
          previewFiles={[]}
          localEntryContent="# Code Review Helper"
          loadingPreview={false}
          backups={[]}
          isAnalyzing={false}
          isSyncing={false}
          isRollingBack={false}
          isStarring={false}
          onAnalyze={vi.fn()}
          onInstallOrSync={vi.fn()}
          onRollback={vi.fn()}
          onOpenDir={vi.fn()}
          onQuickStar={vi.fn()}
          onSkillMutated={onSkillMutated}
          onUndoDelete={onUndoDelete}
        />,
      );

      fireEvent.click(screen.getByTestId('skill-toggle-enabled-btn'));
      await waitFor(() =>
        expect(setSkillEnabledMock).toHaveBeenCalledWith(expect.any(Object), false),
      );
      expect(onSkillMutated).toHaveBeenCalledTimes(1);
      // Single refresh path: do not dispatch global event when onSkillMutated is provided
      expect(eventListener).toHaveBeenCalledTimes(0);

      fireEvent.click(screen.getByTestId('skill-delete-btn'));
      await waitFor(() => expect(mocks.confirm).toHaveBeenCalled());
      await waitFor(() => expect(deleteSkillMock).toHaveBeenCalled());
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(onSkillMutated).toHaveBeenCalledTimes(2);
      expect(eventListener).toHaveBeenCalledTimes(0);
      // Delete toast attaches undo action when snapshotIds exist
      expect(mocks.toast).toHaveBeenCalledWith(
        'aiSkills.delete-success',
        'success',
        expect.objectContaining({
          duration: 8000,
          action: expect.objectContaining({ label: 'aiSkills.undo-delete' }),
        }),
      );
    } finally {
      window.removeEventListener('gsm:skills-local-changed', eventListener);
    }
  });

  it('dispatches gsm:skills-local-changed when onSkillMutated is omitted', async () => {
    const eventListener = vi.fn();
    window.addEventListener('gsm:skills-local-changed', eventListener);

    try {
      render(
        <SkillPreviewDrawer
          skill={makeLocalSkill(true)}
          onClose={vi.fn()}
          isDesktop={true}
          roots={[]}
          previewFiles={[]}
          localEntryContent="# Code Review Helper"
          loadingPreview={false}
          backups={[]}
          isAnalyzing={false}
          isSyncing={false}
          isRollingBack={false}
          isStarring={false}
          onAnalyze={vi.fn()}
          onInstallOrSync={vi.fn()}
          onRollback={vi.fn()}
          onOpenDir={vi.fn()}
          onQuickStar={vi.fn()}
        />,
      );

      fireEvent.click(screen.getByTestId('skill-toggle-enabled-btn'));
      await waitFor(() =>
        expect(setSkillEnabledMock).toHaveBeenCalledWith(expect.any(Object), false),
      );
      expect(eventListener).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener('gsm:skills-local-changed', eventListener);
    }
  });

  it('previews a root-level local skill file without scanning the shared root directory', async () => {
    const base = makeLocalSkill(true);
    const rootLevelSkill: UnifiedSkillItem = {
      ...base,
      id: 'local:root-skill',
      local: {
        ...base.local!,
        rootDir: '/Users/tester/.claude/skills',
        dirPath: '/Users/tester/.claude/skills',
        entryFilePath: '/Users/tester/.claude/skills/SKILL.md',
        entryFileName: 'SKILL.md',
      },
    };

    render(
      <SkillPreviewDrawer
        skill={rootLevelSkill}
        onClose={vi.fn()}
        isDesktop={true}
        roots={[]}
        previewFiles={[]}
        localEntryContent="# Root Level Skill"
        loadingPreview={false}
        backups={[]}
        isAnalyzing={false}
        isSyncing={false}
        isRollingBack={false}
        isStarring={false}
        onAnalyze={vi.fn()}
        onInstallOrSync={vi.fn()}
        onRollback={vi.fn()}
        onOpenDir={vi.fn()}
        onQuickStar={vi.fn()}
      />,
    );

    expect((await screen.findAllByText('SKILL.md')).length).toBeGreaterThan(0);
    expect(readSkillTreeMock).not.toHaveBeenCalled();
    expect(await screen.findByTestId('markdown-preview')).toBeTruthy();
    expect(readSkillFileMock).not.toHaveBeenCalled();
  });

  it('uses wide sm:max-w-none drawer with resize handle and renders Agent injection toggles in Sync tab', async () => {
    const onToggleAgentInjection = vi.fn();
    const skillWithInstances: UnifiedSkillItem = {
      ...makeLocalSkill(true),
      localInstances: [
        {
          id: 'local:claude:code-review',
          rootId: 'claude',
          rootLabel: 'Claude Code',
          dirPath: '/Users/tester/.claude/skills/code-review',
          entryFilePath: '/Users/tester/.claude/skills/code-review/SKILL.md',
          entryFileName: 'SKILL.md',
          enabled: true,
          isManaged: true,
          contentHash: 'hash-1',
          updatedAt: '2026-04-01T00:00:00.000Z',
        },
      ],
    };

    render(
      <SkillPreviewDrawer
        skill={skillWithInstances}
        onClose={vi.fn()}
        isDesktop={true}
        roots={[]}
        previewFiles={[]}
        localEntryContent="# Code Review"
        loadingPreview={false}
        backups={[]}
        isAnalyzing={false}
        isSyncing={false}
        isRollingBack={false}
        isStarring={false}
        onAnalyze={vi.fn()}
        onInstallOrSync={vi.fn()}
        onRollback={vi.fn()}
        onOpenDir={vi.fn()}
        onQuickStar={vi.fn()}
        onToggleAgentInjection={onToggleAgentInjection}
      />,
    );

    const drawer = screen.getByTestId('skill-preview-drawer');
    expect(drawer.className).toContain('sm:max-w-none');
    expect(screen.getByTestId('skill-drawer-resize-handle')).toBeTruthy();

    fireEvent.click(screen.getByText('aiSkills.tab-local-sync'));
    expect(await screen.findByTestId('agent-injection-panel')).toBeTruthy();

    fireEvent.click(screen.getByTestId('agent-injection-toggle-windsurf'));
    expect(onToggleAgentInjection).toHaveBeenCalledWith(skillWithInstances, 'windsurf', true);
  });

  it('keeps a single Copy button in preview tab, hides Copy in local sync tab, and resets activeTab when skill switches', async () => {
    const skillA = makeLocalSkill(true);
    const skillB: UnifiedSkillItem = {
      ...makeLocalSkill(true),
      id: 'local:second-skill',
      name: 'Second Skill',
      slug: 'second-skill',
    };

    const { rerender } = render(
      <SkillPreviewDrawer
        skill={skillA}
        onClose={vi.fn()}
        isDesktop={true}
        roots={[]}
        previewFiles={[]}
        localEntryContent="# Skill A"
        loadingPreview={false}
        backups={[]}
        isAnalyzing={false}
        isSyncing={false}
        isRollingBack={false}
        isStarring={false}
        onAnalyze={vi.fn()}
        onInstallOrSync={vi.fn()}
        onRollback={vi.fn()}
        onOpenDir={vi.fn()}
        onQuickStar={vi.fn()}
      />,
    );

    // Exactly one Copy button in Preview tab
    expect(screen.getAllByText('aiSkills.copy')).toHaveLength(1);

    // Switch to Local Sync tab -> zero Copy buttons
    fireEvent.click(screen.getByText('aiSkills.tab-local-sync'));
    expect(screen.queryByText('aiSkills.copy')).toBeNull();

    // Switch to skillB -> activeTab resets to Preview and Copy button reappears
    rerender(
      <SkillPreviewDrawer
        skill={skillB}
        onClose={vi.fn()}
        isDesktop={true}
        roots={[]}
        previewFiles={[]}
        localEntryContent="# Skill B"
        loadingPreview={false}
        backups={[]}
        isAnalyzing={false}
        isSyncing={false}
        isRollingBack={false}
        isStarring={false}
        onAnalyze={vi.fn()}
        onInstallOrSync={vi.fn()}
        onRollback={vi.fn()}
        onOpenDir={vi.fn()}
        onQuickStar={vi.fn()}
      />,
    );

    expect(await screen.findAllByText('aiSkills.copy')).toHaveLength(1);
  });

  it('locks Analyze Skill to canonical SKILL.md and disables Copy when viewing unreadable subfile', async () => {
    const onAnalyze = vi.fn();
    readSkillFileMock.mockResolvedValue({
      ok: false,
      error: 'File too large to preview',
    });

    render(
      <SkillPreviewDrawer
        skill={makeLocalSkill(true)}
        onClose={vi.fn()}
        isDesktop={true}
        roots={[]}
        previewFiles={[]}
        localEntryContent="# Canonical Entry Doc"
        loadingPreview={false}
        backups={[]}
        isAnalyzing={false}
        isSyncing={false}
        isRollingBack={false}
        isStarring={false}
        onAnalyze={onAnalyze}
        onInstallOrSync={vi.fn()}
        onRollback={vi.fn()}
        onOpenDir={vi.fn()}
        onQuickStar={vi.fn()}
      />,
    );

    // Wait for tree to load and select subfile (scripts folder is expanded by default)
    fireEvent.click(await screen.findByText('check.sh'));

    await waitFor(() => expect(screen.getByText('File too large to preview')).toBeTruthy());

    // Copy must be disabled and NOT fall back to SKILL.md
    const copyBtn = screen.getByTestId('skill-file-copy-btn') as HTMLButtonElement;
    expect(copyBtn.disabled).toBe(true);

    // Analyze Skill still passes canonical SKILL.md entry content
    fireEvent.click(screen.getByTestId('skill-drawer-analyze-btn'));
    expect(onAnalyze).toHaveBeenCalledWith(expect.any(Object), '# Canonical Entry Doc');
  });

  it('shows quarantine directory path and Open Quarantine Dir button when local skill is disabled', async () => {
    const onOpenDir = vi.fn();
    const disabledSkill: UnifiedSkillItem = {
      ...makeLocalSkill(false),
      local: {
        ...makeLocalSkill(false).local!,
        enabled: false,
        dirPath: '/Users/tester/.gsm/disabled/code-review',
        originalDir: '/Users/tester/.claude/skills/code-review',
      },
    };

    render(
      <SkillPreviewDrawer
        skill={disabledSkill}
        onClose={vi.fn()}
        isDesktop={true}
        roots={[]}
        previewFiles={[]}
        localEntryContent="# Code Review"
        loadingPreview={false}
        backups={[]}
        isAnalyzing={false}
        isSyncing={false}
        isRollingBack={false}
        isStarring={false}
        onAnalyze={vi.fn()}
        onInstallOrSync={vi.fn()}
        onRollback={vi.fn()}
        onOpenDir={onOpenDir}
        onQuickStar={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByText('aiSkills.tab-local-sync'));

    expect(await screen.findByTestId('skill-local-dir-path')).toBeTruthy();
    expect(screen.getByTestId('skill-local-dir-path').textContent).toContain(
      '/Users/tester/.gsm/disabled/code-review',
    );
    expect(screen.getByTestId('skill-original-dir-path').textContent).toContain(
      '/Users/tester/.claude/skills/code-review',
    );

    const openQuarantineBtn = screen.getByTestId('skill-open-dir-btn');
    fireEvent.click(openQuarantineBtn);
    expect(onOpenDir).toHaveBeenCalledWith('/Users/tester/.gsm/disabled/code-review');
  });
});
