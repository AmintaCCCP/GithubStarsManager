import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  SocialFollowListCard,
  type SocialFollowListCardProps,
  type SocialFollowListLabels,
  type SocialProbeState,
} from './SocialFollowListCard';

const toastMock = vi.fn();
const toastUndoMock = vi.fn();

vi.mock('../hooks/useDialog', () => ({
  useDialog: () => ({
    toast: toastMock,
    toastUndo: toastUndoMock,
    alert: vi.fn(),
    confirm: vi.fn(),
  }),
}));

const defaultLabels: SocialFollowListLabels = {
  title: 'Follow list',
  description: 'Enter a handle or profile URL.',
  invalidAdd: 'Enter a valid handle.',
  duplicate: 'Already in the list.',
  added: 'Added to the follow list.',
  unfollowed: (item) => `Unfollowed @${item}.`,
  invalidProbe: 'Enter a valid handle to test.',
  emptyProbe: 'Fill in or add a handle to test first.',
  probeTitle: 'Verify connection',
  probing: 'Testing...',
  testConnection: 'Test connection',
  inputAriaLabel: 'Handle',
  addButton: 'Add',
  emptyState: 'No followed accounts yet.',
  unfollowTitle: 'Unfollow',
  unfollowAriaLabel: (item) => `Unfollow @${item}`,
};

const normalizeHandle = (raw: string): string | null => {
  const trimmed = raw.trim().replace(/^@+/, '');
  return /^[A-Za-z0-9_]{3,32}$/.test(trimmed) ? trimmed : null;
};

const renderCard = (overrides: Partial<SocialFollowListCardProps> = {}) => {
  const probe = vi.fn<(target: string) => Promise<void>>().mockResolvedValue(undefined);
  const probeState: SocialProbeState = {
    probe,
    isProbing: false,
    message: null,
    probeOk: null,
    ...overrides.probeState,
  };
  const onAdd = overrides.onAdd ?? vi.fn();
  const onRemove = overrides.onRemove ?? vi.fn();

  const utils = render(
    <SocialFollowListCard
      items={overrides.items ?? ['ExistingUser']}
      normalizeInput={overrides.normalizeInput ?? normalizeHandle}
      onAdd={onAdd}
      onRemove={onRemove}
      profileUrlPrefix={overrides.profileUrlPrefix ?? 'https://example.com/'}
      placeholder={overrides.placeholder ?? '@handle'}
      probeState={probeState}
      labels={overrides.labels ?? defaultLabels}
      onDirtyChange={overrides.onDirtyChange}
    />,
  );

  return { ...utils, onAdd, onRemove, probe: probeState.probe };
};

describe('SocialFollowListCard', () => {
  beforeEach(() => {
    toastMock.mockReset();
    toastUndoMock.mockReset();
  });

  it('adds a valid normalized item via click, clears the input, and shows a success toast', () => {
    const { onAdd } = renderCard();

    const input = screen.getByRole('textbox', { name: 'Handle' }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: '  @new_handle  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(onAdd).toHaveBeenCalledWith('new_handle');
    expect(input.value).toBe('');
    expect(toastMock).toHaveBeenCalledWith('Added to the follow list.', 'success');
  });

  it('rejects invalid input inline and case-insensitive duplicates with an info toast', () => {
    const { onAdd } = renderCard({ items: ['ExistingUser'] });

    const input = screen.getByRole('textbox', { name: 'Handle' }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'bad handle!' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    expect(onAdd).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a valid handle.');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(document.activeElement).toBe(input);
    expect(toastMock).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: '@existinguser' } });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(input).not.toHaveAttribute('aria-invalid', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    expect(onAdd).not.toHaveBeenCalled();
    expect(toastMock).toHaveBeenCalledWith('Already in the list.', 'info');
  });

  it('ignores Enter during IME composition and submits on non-composing Enter', () => {
    const { onAdd } = renderCard();

    const input = screen.getByRole('textbox', { name: 'Handle' }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'ime_user' } });

    const composingEvent = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true });
    Object.defineProperty(composingEvent, 'isComposing', { value: true });
    fireEvent(input, composingEvent);

    expect(onAdd).not.toHaveBeenCalled();
    expect(input.value).toBe('ime_user');

    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(onAdd).toHaveBeenCalledWith('ime_user');
    expect(input.value).toBe('');
  });

  it('removes an item and emits an undo toast that restores it, and renders the empty state when no items exist', () => {
    const { onAdd, onRemove, rerender } = renderCard({ items: ['alpha'] });

    const link = screen.getByRole('link', { name: 'https://example.com/alpha' });
    expect(link).toHaveAttribute('href', 'https://example.com/alpha');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');

    fireEvent.click(screen.getByRole('button', { name: 'Unfollow @alpha' }));
    expect(onRemove).toHaveBeenCalledTimes(1);
    expect(onRemove).toHaveBeenCalledWith('alpha');
    expect(toastUndoMock).toHaveBeenCalledTimes(1);
    expect(toastUndoMock).toHaveBeenCalledWith('Unfollowed @alpha.', expect.any(Function));

    const undoCallback = toastUndoMock.mock.calls[0][1] as () => void;
    undoCallback();
    expect(onAdd).toHaveBeenCalledWith('alpha');

    rerender(
      <SocialFollowListCard
        items={[]}
        normalizeInput={normalizeHandle}
        onAdd={vi.fn()}
        onRemove={onRemove}
        profileUrlPrefix="https://example.com/"
        placeholder="@handle"
        probeState={{ probe: vi.fn(), isProbing: false, message: null, probeOk: null }}
        labels={defaultLabels}
      />,
    );
    expect(screen.getByText('No followed accounts yet.')).toBeInTheDocument();
  });

  it('probes normalized input, rejects invalid non-empty input even when items exist, and falls back to the first item', () => {
    const { probe } = renderCard({ items: ['first_item', 'second_item'] });
    const input = screen.getByRole('textbox', { name: 'Handle' });
    const probeButton = screen.getByRole('button', { name: 'Test connection' });

    // Empty input falls back to items[0]
    fireEvent.click(probeButton);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(probe).toHaveBeenCalledWith('first_item');

    // Invalid non-empty input shows inline error instead of falling back to items[0]
    fireEvent.change(input, { target: { value: 'invalid handle!' } });
    fireEvent.click(probeButton);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a valid handle to test.');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(toastMock).not.toHaveBeenCalled();

    // Valid input clears error and probes the normalized input
    fireEvent.change(input, { target: { value: '@typed_target' } });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    fireEvent.click(probeButton);
    expect(probe).toHaveBeenCalledTimes(2);
    expect(probe).toHaveBeenLastCalledWith('typed_target');
  });

  it('disables the probe button when empty or probing and renders probe status banners', () => {
    const { rerender } = renderCard({ items: [] });

    const probeButton = screen.getByRole('button', { name: 'Test connection' });
    expect(probeButton).toBeDisabled();

    rerender(
      <SocialFollowListCard
        items={['first_item']}
        normalizeInput={normalizeHandle}
        onAdd={vi.fn()}
        onRemove={vi.fn()}
        profileUrlPrefix="https://example.com/"
        placeholder="@handle"
        probeState={{ probe: vi.fn(), isProbing: true, message: 'Connected OK', probeOk: true }}
        labels={defaultLabels}
      />,
    );

    expect(screen.getByRole('button', { name: 'Testing...' })).toBeDisabled();
    const okStatus = screen.getByRole('status');
    expect(okStatus).toHaveTextContent('Connected OK');
    expect(okStatus.className).toContain('bg-success-tint');

    rerender(
      <SocialFollowListCard
        items={['first_item']}
        normalizeInput={normalizeHandle}
        onAdd={vi.fn()}
        onRemove={vi.fn()}
        profileUrlPrefix="https://example.com/"
        placeholder="@handle"
        probeState={{ probe: vi.fn(), isProbing: false, message: 'Probe failed', probeOk: false }}
        labels={defaultLabels}
      />,
    );

    const failStatus = screen.getByRole('status');
    expect(failStatus).toHaveTextContent('Probe failed');
    expect(failStatus.className).toContain('bg-destructive-tint');
  });

  it('reports draft dirty state via onDirtyChange, ignores whitespace, resets after add, and resets on unmount', () => {
    const onDirtyChange = vi.fn();
    const { unmount } = renderCard({ onDirtyChange });
    const input = screen.getByRole('textbox', { name: 'Handle' });

    expect(onDirtyChange).toHaveBeenLastCalledWith(false);

    // Whitespace-only input is not dirty
    fireEvent.change(input, { target: { value: '   ' } });
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);

    // Non-empty input marks dirty
    fireEvent.change(input, { target: { value: '@draft_user' } });
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);

    // Submitting via click clears input and resets dirty state
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);

    // Submitting via Enter also resets dirty state
    fireEvent.change(input, { target: { value: '@enter_user' } });
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);

    // Unmounting with an active draft resets dirty state to false
    fireEvent.change(input, { target: { value: '@pending_user' } });
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    unmount();
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
  });
});
