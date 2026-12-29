import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RepositoryEditModal } from './RepositoryEditModal';
import { deferOutsideDismiss } from './modalDismiss';
import { DialogProvider } from '../hooks/useDialog';
import type { Repository } from '../types';
import { useAppStore } from '../store/useAppStore';

vi.mock('../store/useAppStore', () => ({
  useAppStore: vi.fn(),
  getAllCategories: () => [],
  getOrderedCategories: () => [],
}));

vi.mock('../services/autoSync', () => ({
  forceSyncToBackend: vi.fn(),
}));

const repository: Repository = {
  id: 1,
  name: 'example-repository',
  full_name: 'owner/example-repository',
  description: 'Original repository description',
  html_url: 'https://github.com/owner/example-repository',
  stargazers_count: 128,
  forks_count: 3,
  forks: 3,
  language: 'TypeScript',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z',
  pushed_at: '2026-01-03T00:00:00.000Z',
  owner: {
    login: 'owner',
    avatar_url: 'https://example.com/avatar.png',
  },
  topics: ['test'],
  ai_platforms: ['web'],
};

const storeState = {
  updateRepository: vi.fn(),
  language: 'zh' as const,
  customCategories: [],
  hiddenDefaultCategoryIds: [],
  defaultCategoryOverrides: {},
};

const mockUseAppStore = vi.mocked(useAppStore);

beforeEach(() => {
  vi.clearAllMocks();
  mockUseAppStore.mockImplementation(((selector?: (state: typeof storeState) => unknown) =>
    selector ? selector(storeState) : storeState) as typeof useAppStore);
});

describe('RepositoryEditModal', () => {
  it('renders Description, Category, and Tags in Auto state with no precedence tip or raw Unicode status glyphs', () => {
    render(
      <RepositoryEditModal
        isOpen
        onClose={vi.fn()}
        repository={{ ...repository, ai_summary: 'AI summary' }}
      />,
    );

    const descSection = screen.getByTestId('edit-section-description');
    const catSection = screen.getByTestId('edit-section-category');
    const tagsSection = screen.getByTestId('edit-section-tags');

    expect(within(descSection).getByText('自动')).toBeInTheDocument();
    expect(within(catSection).getByText('自动')).toBeInTheDocument();
    expect(within(tagsSection).getByText('自动')).toBeInTheDocument();

    expect(within(descSection).getByLabelText('自定义描述')).toHaveAttribute('rows', '3');
    expect(screen.queryByText(/描述优先级/)).toBeNull();
    expect(screen.getByRole('dialog').textContent).not.toMatch(/✓|⚠️/);
  });

  it('switches Description to Custom when typed and reveals Reset to Auto in the header', async () => {
    render(
      <RepositoryEditModal
        isOpen
        onClose={vi.fn()}
        repository={{ ...repository, ai_summary: 'AI summary' }}
      />,
    );

    const descSection = screen.getByTestId('edit-section-description');
    expect(within(descSection).queryByRole('button', { name: '恢复自动' })).toBeNull();

    fireEvent.change(within(descSection).getByLabelText('自定义描述'), {
      target: { value: 'My tailored description' },
    });

    expect(within(descSection).getByText('自定义')).toBeInTheDocument();
    expect(within(descSection).getByRole('button', { name: '恢复自动' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => expect(storeState.updateRepository).toHaveBeenCalled());
    const saved = storeState.updateRepository.mock.calls[0][0] as Repository;
    expect(saved.custom_description).toBe('My tailored description');
  });

  it('clears custom_description and legacy description_display pin when Reset to Auto is saved', async () => {
    render(
      <RepositoryEditModal
        isOpen
        onClose={vi.fn()}
        repository={{
          ...repository,
          description_display: 'original',
          custom_description: 'My text',
        }}
      />,
    );

    const descSection = screen.getByTestId('edit-section-description');
    fireEvent.click(within(descSection).getByRole('button', { name: '恢复自动' }));
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => expect(storeState.updateRepository).toHaveBeenCalled());
    const saved = storeState.updateRepository.mock.calls[0][0] as Repository;
    expect(saved.description_display).toBeUndefined();
    expect(saved.custom_description).toBeUndefined();
  });

  it('switches Tags to Custom when adding a tag and clears legacy tags_display pin on Reset to Auto', async () => {
    render(
      <RepositoryEditModal
        isOpen
        onClose={vi.fn()}
        repository={{ ...repository, tags_display: 'topics' }}
      />,
    );

    const tagsSection = screen.getByTestId('edit-section-tags');
    const tagInput = within(tagsSection).getByLabelText('添加自定义标签');
    fireEvent.change(tagInput, { target: { value: 'custom-tag' } });
    fireEvent.click(within(tagsSection).getByRole('button', { name: '添加标签' }));

    expect(within(tagsSection).getByText('自定义')).toBeInTheDocument();
    const resetBtn = within(tagsSection).getByRole('button', { name: '恢复自动' });
    fireEvent.click(resetBtn);
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => expect(storeState.updateRepository).toHaveBeenCalled());
    const saved = storeState.updateRepository.mock.calls[0][0] as Repository;
    expect(saved.tags_display).toBeUndefined();
    expect(saved.custom_tags).toBeUndefined();
  });

  it('restores Auto (saves undefined) and shows an accurate fallback hint when emptying a Custom description', async () => {
    render(
      <RepositoryEditModal
        isOpen
        onClose={vi.fn()}
        repository={{
          ...repository,
          ai_summary: 'AI summary',
          custom_description: 'Old custom text',
        }}
      />,
    );

    const descSection = screen.getByTestId('edit-section-description');
    fireEvent.change(within(descSection).getByLabelText('自定义描述'), {
      target: { value: '' },
    });

    expect(
      within(descSection).getByText('内容为空，保存后将按列表页显示设置恢复自动内容。'),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => expect(storeState.updateRepository).toHaveBeenCalled());
    const saved = storeState.updateRepository.mock.calls[0][0] as Repository;
    expect(saved.custom_description).toBeUndefined();
    expect(saved.description_display).toBeUndefined();
  });

  it('restores Auto (saves undefined) and shows an accurate fallback hint when removing all Custom tags', async () => {
    render(
      <RepositoryEditModal
        isOpen
        onClose={vi.fn()}
        repository={{
          ...repository,
          ai_tags: ['ai-tag'],
          analyzed_at: '2026-01-05T00:00:00.000Z',
          custom_tags: ['only-custom'],
        }}
      />,
    );

    const tagsSection = screen.getByTestId('edit-section-tags');
    fireEvent.click(within(tagsSection).getByRole('button', { name: '移除标签 only-custom' }));

    expect(
      within(tagsSection).getByText('当前无自定义标签，保存后将按列表页显示设置恢复自动标签。'),
    ).toBeInTheDocument();
    expect(tagsSection.textContent).not.toMatch(/✓|⚠️/);

    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => expect(storeState.updateRepository).toHaveBeenCalled());
    const saved = storeState.updateRepository.mock.calls[0][0] as Repository;
    expect(saved.custom_tags).toBeUndefined();
    expect(saved.tags_display).toBeUndefined();
  });

  it('hides Description on card when Hide on card is chosen and saves an empty string', async () => {
    const user = userEvent.setup();
    render(
      <RepositoryEditModal
        isOpen
        onClose={vi.fn()}
        repository={{ ...repository, ai_summary: 'AI summary' }}
      />,
    );

    const descSection = screen.getByTestId('edit-section-description');
    await user.click(within(descSection).getByRole('button', { name: '描述 更多选项' }));
    await user.click(screen.getByRole('menuitem', { name: '在卡片上隐藏' }));

    expect(within(descSection).getByText('已隐藏')).toBeInTheDocument();
    expect(
      within(descSection).getByText(
        '已在卡片上隐藏。即使存在 AI 总结或原始描述，保存后也将保持空白。',
      ),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => expect(storeState.updateRepository).toHaveBeenCalled());
    const saved = storeState.updateRepository.mock.calls[0][0] as Repository;
    expect(saved.custom_description).toBe('');
  });

  it('hides Tags on card when Hide on card is chosen and saves an empty array', async () => {
    const user = userEvent.setup();
    render(
      <RepositoryEditModal
        isOpen
        onClose={vi.fn()}
        repository={{ ...repository, topics: ['react', 'ui'] }}
      />,
    );

    const tagsSection = screen.getByTestId('edit-section-tags');
    await user.click(within(tagsSection).getByRole('button', { name: '标签 更多选项' }));
    await user.click(screen.getByRole('menuitem', { name: '在卡片上隐藏' }));

    expect(within(tagsSection).getByText('已隐藏')).toBeInTheDocument();
    expect(
      within(tagsSection).getByText(
        '已在卡片上隐藏。即使存在 AI 标签或 GitHub Topics，保存后也将隐藏全部标签。',
      ),
    ).toBeInTheDocument();
    expect(tagsSection.textContent).not.toMatch(/✓|⚠️/);

    await user.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => expect(storeState.updateRepository).toHaveBeenCalled());
    const saved = storeState.updateRepository.mock.calls[0][0] as Repository;
    expect(saved.custom_tags).toEqual([]);
  });

  it('opens legacy hidden fields in Hidden state and restores Auto on click', async () => {
    render(
      <RepositoryEditModal
        isOpen
        onClose={vi.fn()}
        repository={{
          ...repository,
          custom_description: '',
          custom_tags: [],
        }}
      />,
    );

    const descSection = screen.getByTestId('edit-section-description');
    const tagsSection = screen.getByTestId('edit-section-tags');

    expect(within(descSection).getByText('已隐藏')).toBeInTheDocument();
    expect(within(tagsSection).getByText('已隐藏')).toBeInTheDocument();

    // Restore both via inline button
    fireEvent.click(within(descSection).getAllByRole('button', { name: '恢复自动' })[0]);
    fireEvent.click(within(tagsSection).getAllByRole('button', { name: '恢复自动' })[0]);
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => expect(storeState.updateRepository).toHaveBeenCalled());
    const saved = storeState.updateRepository.mock.calls[0][0] as Repository;
    expect(saved.custom_description).toBeUndefined();
    expect(saved.custom_tags).toBeUndefined();
  });

  it('keeps typed AI-summary text as custom when the repo is pinned to original', async () => {
    render(
      <RepositoryEditModal
        isOpen
        onClose={vi.fn()}
        repository={{
          ...repository,
          ai_summary: 'AI summary',
          description_display: 'original',
        }}
      />,
    );

    const description = screen.getByLabelText('自定义描述');
    fireEvent.change(description, { target: { value: 'AI summary' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => expect(storeState.updateRepository).toHaveBeenCalled());
    const saved = storeState.updateRepository.mock.calls[0][0] as Repository;
    expect(saved.custom_description).toBe('AI summary');
  });

  it('preserves an in-progress draft when polling replaces the repository object', () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <RepositoryEditModal isOpen onClose={onClose} repository={repository} />,
    );

    const description = screen.getByLabelText('自定义描述');
    fireEvent.change(description, {
      target: { value: 'Draft that must survive sync' },
    });
    expect(description).toHaveValue('Draft that must survive sync');

    rerender(
      <RepositoryEditModal
        isOpen
        onClose={onClose}
        repository={{ ...repository, updated_at: '2026-02-01T00:00:00.000Z' }}
      />,
    );

    expect(screen.getByLabelText('自定义描述')).toHaveValue('Draft that must survive sync');
  });

  it('renders a fixed shell with an independently scrollable content region and footer', () => {
    render(<RepositoryEditModal isOpen onClose={vi.fn()} repository={repository} />);

    const dialog = screen.getByRole('dialog');
    const scrollArea = screen.getByTestId('modal-scroll-area');
    const footer = screen.getByTestId('modal-footer');

    expect(dialog).toHaveClass('flex', 'flex-col', 'overflow-hidden');
    expect(scrollArea).toHaveClass('min-h-0', 'flex-1', 'overflow-y-auto', 'scrollbar-on-scroll');
    expect(footer).toHaveClass('shrink-0');
    expect(
      screen.getByText('编辑仓库信息').closest('[data-testid="modal-scroll-area"]'),
    ).toBeNull();
  });

  it('shows the modal scrollbar only during active scrolling', () => {
    vi.useFakeTimers();
    try {
      render(<RepositoryEditModal isOpen onClose={vi.fn()} repository={repository} />);
      const scrollArea = screen.getByTestId('modal-scroll-area');

      expect(scrollArea).not.toHaveClass('scrolling');
      fireEvent.scroll(scrollArea);
      expect(scrollArea).toHaveClass('scrolling');

      act(() => vi.advanceTimersByTime(700));
      expect(scrollArea).not.toHaveClass('scrolling');
    } finally {
      vi.useRealTimers();
    }
  });

  it('clears pending scroll state when the modal closes and reopens', () => {
    vi.useFakeTimers();
    try {
      const { rerender } = render(
        <RepositoryEditModal isOpen onClose={vi.fn()} repository={repository} />,
      );
      const scrollArea = screen.getByTestId('modal-scroll-area');
      fireEvent.scroll(scrollArea);
      expect(scrollArea).toHaveClass('scrolling');

      rerender(<RepositoryEditModal isOpen={false} onClose={vi.fn()} repository={repository} />);
      rerender(<RepositoryEditModal isOpen onClose={vi.fn()} repository={repository} />);

      expect(screen.getByTestId('modal-scroll-area')).not.toHaveClass('scrolling');
      act(() => vi.runOnlyPendingTimers());
      expect(screen.getByTestId('modal-scroll-area')).not.toHaveClass('scrolling');
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the overlay mounted until its outside-click sequence finishes', () => {
    vi.useFakeTimers();
    try {
      const onClose = vi.fn();
      const preventDefault = vi.fn();

      deferOutsideDismiss({ preventDefault }, onClose);
      expect(preventDefault).toHaveBeenCalledOnce();
      expect(onClose).not.toHaveBeenCalled();

      act(() => vi.runOnlyPendingTimers());
      expect(onClose).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('closes immediately when unmodified without showing ConfirmDialog', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    render(
      <DialogProvider>
        <RepositoryEditModal isOpen onClose={onClose} repository={repository} />
      </DialogProvider>,
    );

    await user.click(screen.getByRole('button', { name: '取消' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('intercepts dirty close, preserves edits on Keep editing, and discards on confirm', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    render(
      <DialogProvider>
        <RepositoryEditModal isOpen onClose={onClose} repository={repository} />
      </DialogProvider>,
    );

    const description = screen.getByLabelText('自定义描述');
    fireEvent.change(description, { target: { value: 'Edited repo description' } });

    await user.click(screen.getByRole('button', { name: '取消' }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(screen.getByText('放弃未保存的更改？')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: '继续编辑' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });
    expect(screen.getByLabelText('自定义描述')).toHaveValue('Edited repo description');
    expect(onClose).not.toHaveBeenCalled();

    await user.keyboard('{Escape}');
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '放弃更改' }));

    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  it('saves dirty changes directly without showing ConfirmDialog', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    render(
      <DialogProvider>
        <RepositoryEditModal isOpen onClose={onClose} repository={repository} />
      </DialogProvider>,
    );

    fireEvent.change(screen.getByLabelText('自定义描述'), {
      target: { value: 'Saved custom description' },
    });
    await user.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => {
      expect(storeState.updateRepository).toHaveBeenCalled();
      expect(onClose).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('keeps footer Save as the sole primary button and downgrades inline Add Tag button to secondary', () => {
    render(
      <DialogProvider>
        <RepositoryEditModal isOpen onClose={vi.fn()} repository={repository} />
      </DialogProvider>,
    );

    const dialog = screen.getByRole('dialog');
    const primaryButtons = dialog.querySelectorAll('button[data-ui-variant="primary"]');
    expect(primaryButtons).toHaveLength(1);
    expect(primaryButtons[0]).toBe(screen.getByRole('button', { name: '保存' }));
    expect(screen.getByRole('button', { name: '添加标签' })).toHaveAttribute(
      'data-ui-variant',
      'secondary',
    );
  });

  it('guards unsubmitted newTag draft on close while keeping Save disabled, and ignores whitespace', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    const { rerender } = render(
      <DialogProvider>
        <RepositoryEditModal isOpen onClose={onClose} repository={repository} />
      </DialogProvider>,
    );

    // Whitespace-only tag draft does not trigger close guard
    fireEvent.change(screen.getByLabelText('添加自定义标签'), { target: { value: '   ' } });
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: '取消' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

    // Reopen cleanly to test non-empty unsubmitted tag draft
    rerender(
      <DialogProvider>
        <RepositoryEditModal isOpen={false} onClose={onClose} repository={repository} />
      </DialogProvider>,
    );
    rerender(
      <DialogProvider>
        <RepositoryEditModal isOpen onClose={onClose} repository={repository} />
      </DialogProvider>,
    );

    // Unsubmitted non-duplicate tag draft enables Save, shows pending hint, and prompts on close
    fireEvent.change(screen.getByLabelText('添加自定义标签'), { target: { value: 'draft-tag' } });
    expect(screen.getByRole('button', { name: '保存' })).toBeEnabled();
    expect(screen.getByText(/待添加标签「draft-tag」/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '取消' }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(onClose).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: '放弃更改' }));
    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(2);
    });
  });

  it('auto-merges pending newTag on save and warns/disables add on duplicate tag', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const repoWithTag: Repository = { ...repository, custom_tags: ['frontend'] };

    render(
      <DialogProvider>
        <RepositoryEditModal isOpen onClose={onClose} repository={repoWithTag} />
      </DialogProvider>,
    );

    // Typing an already-existing tag shows duplicate warning and keeps Save/Add disabled
    fireEvent.change(screen.getByLabelText('添加自定义标签'), { target: { value: 'frontend' } });
    expect(screen.getByText(/标签「frontend」已存在/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '添加标签' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled();

    // Typing a new tag enables Save and merges it into custom_tags on save without clicking +
    fireEvent.change(screen.getByLabelText('添加自定义标签'), { target: { value: 'auto-merged' } });
    expect(screen.getByRole('button', { name: '保存' })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
    });
    expect(storeState.updateRepository).toHaveBeenCalledWith(
      expect.objectContaining({
        id: repoWithTag.id,
        custom_tags: ['frontend', 'auto-merged'],
      }),
    );
  });

  it('clears stale newTag draft after saving so reopening does not falsely prompt', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    const { rerender } = render(
      <DialogProvider>
        <RepositoryEditModal isOpen onClose={onClose} repository={repository} />
      </DialogProvider>,
    );

    fireEvent.change(screen.getByLabelText('自定义描述'), {
      target: { value: 'Updated summary' },
    });
    fireEvent.change(screen.getByLabelText('添加自定义标签'), {
      target: { value: 'leftover-draft' },
    });
    await user.click(screen.getByRole('button', { name: '保存' }));
    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    rerender(
      <DialogProvider>
        <RepositoryEditModal isOpen={false} onClose={onClose} repository={repository} />
      </DialogProvider>,
    );
    rerender(
      <DialogProvider>
        <RepositoryEditModal isOpen onClose={onClose} repository={repository} />
      </DialogProvider>,
    );

    expect(screen.getByLabelText('添加自定义标签')).toHaveValue('');
    await user.click(screen.getByRole('button', { name: '取消' }));
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('clears a manual starred_version with an explicit null on save', async () => {
    render(
      <RepositoryEditModal
        isOpen
        onClose={vi.fn()}
        repository={{ ...repository, starred_version: 'v1.0.0' }}
      />,
    );

    fireEvent.change(screen.getByTestId('edit-starred-version-input'), {
      target: { value: '' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => expect(storeState.updateRepository).toHaveBeenCalled());
    const saved = storeState.updateRepository.mock.calls[0][0] as Repository;
    expect(saved.starred_version).toBeNull();
  });
});
