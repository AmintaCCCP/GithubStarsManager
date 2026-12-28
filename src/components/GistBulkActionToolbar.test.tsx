import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { GistBulkActionToolbar } from './GistBulkActionToolbar';

vi.mock('../store/useAppStore', () => ({
  useAppStore: (selector: (s: { language: string; currentView: string }) => unknown) =>
    selector({ language: 'en', currentView: 'gists' }),
}));

vi.mock('../hooks/useToastViewportOffset', () => ({
  useToastBottomObstacle: vi.fn(),
  useBulkToolbarOffset: vi.fn(),
}));

describe('GistBulkActionToolbar', () => {
  it('guards bulk tag Enter submission against IME composition events', () => {
    const onBulkAddTag = vi.fn();
    render(
      <GistBulkActionToolbar
        isVisible
        selectedCount={2}
        totalVisibleCount={5}
        ownedSelectedCount={2}
        starredSelectedCount={1}
        bulkProgress={null}
        onSelectAll={vi.fn()}
        onClearSelection={vi.fn()}
        onBulkAddTag={onBulkAddTag}
        onBulkExport={vi.fn()}
        onBulkUnstar={vi.fn().mockResolvedValue(undefined)}
        onBulkDelete={vi.fn().mockResolvedValue(undefined)}
        onCancelBulk={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Add Tag' }));
    const input = screen.getByPlaceholderText('e.g. shell, docker');
    fireEvent.change(input, { target: { value: 'shell' } });

    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(onBulkAddTag).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: 'Enter', isComposing: false });
    expect(onBulkAddTag).toHaveBeenCalledWith('shell');
  });
});
