import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useBulkToolbarOffset } from '../hooks/useToastViewportOffset';
import { GistBulkActionToolbar } from './GistBulkActionToolbar';

vi.mock('../store/useAppStore', () => ({
  useAppStore: (selector: (s: { language: string; currentView: string }) => unknown) =>
    selector({ language: 'en', currentView: 'gists' }),
}));

vi.mock('../hooks/useToastViewportOffset', () => ({
  useBulkToolbarOffset: vi.fn(),
}));

describe('GistBulkActionToolbar', () => {
  it('uses semantic z-toolbar token and reports the 16px bottom-4 inset to useBulkToolbarOffset', () => {
    render(
      <GistBulkActionToolbar
        isVisible
        selectedCount={1}
        totalVisibleCount={3}
        ownedSelectedCount={1}
        starredSelectedCount={0}
        bulkProgress={null}
        onSelectAll={vi.fn()}
        onClearSelection={vi.fn()}
        onBulkAddTag={vi.fn()}
        onBulkExport={vi.fn()}
        onBulkUnstar={vi.fn().mockResolvedValue(undefined)}
        onBulkDelete={vi.fn().mockResolvedValue(undefined)}
        onCancelBulk={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    const toolbar = screen.getByRole('region');
    expect(toolbar.className).toContain('z-toolbar');
    expect(toolbar.className).not.toContain('z-40');
    expect(useBulkToolbarOffset).toHaveBeenCalledWith(true, expect.any(Object), 72, 16);
  });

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

  it('offers VS Code and Raycast snippet export options in bulk export dropdown', async () => {
    const onBulkExport = vi.fn();
    const { default: userEvent } = await import('@testing-library/user-event');
    const user = userEvent.setup();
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
        onBulkAddTag={vi.fn()}
        onBulkExport={onBulkExport}
        onBulkUnstar={vi.fn().mockResolvedValue(undefined)}
        onBulkDelete={vi.fn().mockResolvedValue(undefined)}
        onCancelBulk={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Export' }));
    await user.click(
      await screen.findByRole('menuitem', { name: 'Export as VS Code / Cursor (.code-snippets)' }),
    );
    expect(onBulkExport).toHaveBeenCalledWith('vscode-snippets');

    await user.click(screen.getByRole('button', { name: 'Export' }));
    await user.click(
      await screen.findByRole('menuitem', { name: 'Export as Raycast Snippets (.json)' }),
    );
    expect(onBulkExport).toHaveBeenCalledWith('raycast-snippets');
  });
});
