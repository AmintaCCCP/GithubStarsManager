import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { DialogProvider } from '../hooks/useDialog';
import { RepoReleaseRuleModal } from './RepoReleaseRuleModal';
import { DEFAULT_REPO_RELEASE_RULE } from '../types/releaseMonitor';

describe('RepoReleaseRuleModal unsaved-changes guard', () => {
  it('closes immediately via Cancel when unmodified', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    render(
      <DialogProvider>
        <RepoReleaseRuleModal
          isOpen
          repoFullName="owner/repo"
          currentRule={DEFAULT_REPO_RELEASE_RULE}
          globalIncludePreRelease={false}
          sampleReleases={[]}
          onClose={onClose}
          onSave={vi.fn()}
        />
      </DialogProvider>,
    );

    await user.click(screen.getByRole('button', { name: /取消|Cancel/i }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('guards Cancel, Escape, and header Close button when draft is modified', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    render(
      <DialogProvider>
        <RepoReleaseRuleModal
          isOpen
          repoFullName="owner/repo"
          currentRule={DEFAULT_REPO_RELEASE_RULE}
          globalIncludePreRelease={false}
          sampleReleases={[]}
          onClose={onClose}
          onSave={vi.fn()}
        />
      </DialogProvider>,
    );

    const includeInput = document.getElementById('repo-release-include-regex') as HTMLInputElement;
    fireEvent.change(includeInput, { target: { value: '^v\\d+\\.\\d+\\.\\d+$' } });

    // Cancel -> Keep editing preserves draft
    await user.click(screen.getByRole('button', { name: /取消|Cancel/i }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: /继续编辑|Keep editing/i }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(includeInput).toHaveValue('^v\\d+\\.\\d+\\.\\d+$');

    // Escape -> Keep editing
    await user.keyboard('{Escape}');
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /继续编辑|Keep editing/i }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());

    // Header Close -> Discard changes closes modal
    await user.click(screen.getByRole('button', { name: /关闭|Close/i }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /放弃更改|Discard changes/i }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });
});
