import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { SkillBackupsDrawer } from './SkillBackupsDrawer';
import type { ElectronSkillBackupEntry } from '../types/electron-desktop-extensions';

vi.mock('../i18n/useT', () => ({
  useT: () => (key: string) => key,
}));

const BACKUPS: ElectronSkillBackupEntry[] = [
  {
    id: 'bk-del-1',
    targetPath: '/Users/tester/.claude/skills/review',
    relativePath: 'review',
    sourceRepo: 'acme/skills',
    reason: 'delete',
    createdAt: '2026-04-10T10:00:00.000Z',
  },
  {
    id: 'bk-ovw-1',
    targetPath: '/Users/tester/.claude/skills/lint',
    relativePath: 'lint',
    sourceRepo: 'acme/skills',
    reason: 'overwrite',
    createdAt: '2026-04-09T10:00:00.000Z',
  },
];

describe('SkillBackupsDrawer', () => {
  it('renders backups, filters by reason, and triggers restore callback', () => {
    const onRestore = vi.fn();
    const onRefresh = vi.fn();

    render(
      <SkillBackupsDrawer
        open={true}
        onClose={vi.fn()}
        backups={BACKUPS}
        loading={false}
        rollingBackId={null}
        language="zh"
        onRefresh={onRefresh}
        onRestore={onRestore}
      />,
    );

    expect(screen.getByTestId('backup-entry-bk-del-1')).toBeTruthy();
    expect(screen.getByTestId('backup-entry-bk-ovw-1')).toBeTruthy();

    // Filter to delete backups only
    fireEvent.click(screen.getByTestId('backups-filter-delete'));
    expect(screen.getByTestId('backup-entry-bk-del-1')).toBeTruthy();
    expect(screen.queryByTestId('backup-entry-bk-ovw-1')).toBeNull();

    // Filter to overwrite backups only
    fireEvent.click(screen.getByTestId('backups-filter-overwrite'));
    expect(screen.queryByTestId('backup-entry-bk-del-1')).toBeNull();
    expect(screen.getByTestId('backup-entry-bk-ovw-1')).toBeTruthy();

    // Click restore
    fireEvent.click(screen.getByTestId('backup-restore-btn-bk-ovw-1'));
    expect(onRestore).toHaveBeenCalledWith(BACKUPS[1]);

    // Refresh
    fireEvent.click(screen.getByTestId('skill-backups-refresh-btn'));
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it('renders empty state when no backups exist and disables restore while rolling back', () => {
    const { rerender } = render(
      <SkillBackupsDrawer
        open={true}
        onClose={vi.fn()}
        backups={[]}
        loading={false}
        rollingBackId={null}
        language="zh"
        onRefresh={vi.fn()}
        onRestore={vi.fn()}
      />,
    );

    expect(screen.getByTestId('skill-backups-empty')).toBeTruthy();

    rerender(
      <SkillBackupsDrawer
        open={true}
        onClose={vi.fn()}
        backups={BACKUPS}
        loading={false}
        rollingBackId="bk-del-1"
        language="zh"
        onRefresh={vi.fn()}
        onRestore={vi.fn()}
      />,
    );

    expect((screen.getByTestId('backup-restore-btn-bk-del-1') as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect((screen.getByTestId('backup-restore-btn-bk-ovw-1') as HTMLButtonElement).disabled).toBe(
      true,
    );
  });
});
