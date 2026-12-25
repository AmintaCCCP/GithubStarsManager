import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PluginSourcesDialog } from './PluginSourcesDialog';
import { DialogProvider } from '../../hooks/useDialog';
import { makeT } from '../../i18n/useT';
import type { MarketplaceSourceEntry } from '../../plugins/types';

const mocks = vi.hoisted(() => ({
  addSource: vi.fn(),
  updateSource: vi.fn(),
  removeSource: vi.fn(),
}));

vi.mock('../../services/pluginMarketplaceService', () => ({
  pluginMarketplaceService: {
    addSource: mocks.addSource,
    updateSource: mocks.updateSource,
    removeSource: mocks.removeSource,
  },
}));

const t = makeT('en', 'app');

describe('PluginSourcesDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.addSource.mockResolvedValue({ success: true, state: { entries: [] } });
  });

  it('validates the GitHub URL inline via FormField without native required and focuses the input', async () => {
    render(
      <DialogProvider>
        <PluginSourcesDialog isOpen onClose={vi.fn()} t={t} entries={[]} onChanged={vi.fn()} />
      </DialogProvider>,
    );

    fireEvent.click(screen.getByTestId('plugin-sources-add'));

    const urlInput = screen.getByLabelText(t('pluginSettingsPanel.sources-url'), {
      exact: false,
    });
    expect(urlInput).not.toHaveAttribute('required');

    fireEvent.change(urlInput, { target: { value: 'not-a-github-url' } });
    fireEvent.click(screen.getByRole('button', { name: t('pluginSettingsPanel.sources-save') }));

    await waitFor(() => {
      expect(urlInput).toHaveAttribute('aria-invalid', 'true');
    });
    expect(screen.getByText(t('pluginSettingsPanel.sources-url-invalid'))).toBeInTheDocument();
    expect(document.activeElement).toBe(urlInput);
    expect(mocks.addSource).not.toHaveBeenCalled();
  });

  it('prompts before closing when there are unsaved source draft changes', async () => {
    const onClose = vi.fn();
    render(
      <DialogProvider>
        <PluginSourcesDialog isOpen onClose={onClose} t={t} entries={[]} onChanged={vi.fn()} />
      </DialogProvider>,
    );

    fireEvent.click(screen.getByTestId('plugin-sources-add'));
    fireEvent.change(
      screen.getByLabelText(t('pluginSettingsPanel.sources-url'), { exact: false }),
      {
        target: { value: 'https://github.com/example/plugins' },
      },
    );

    fireEvent.click(screen.getByRole('button', { name: '关闭' }));

    await waitFor(() => {
      expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('locks dismissal while removing a source and restores close after completion', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onChanged = vi.fn();
    const deferred: {
      resolve:
        ((value: { success: true; state: { entries: MarketplaceSourceEntry[] } }) => void) | null;
    } = { resolve: null };

    mocks.removeSource.mockImplementation(
      () =>
        new Promise((resolve) => {
          deferred.resolve = resolve;
        }),
    );

    const entry: MarketplaceSourceEntry = {
      source: {
        id: 'src-1',
        name: 'Community Source',
        url: 'https://github.com/example/plugins',
        addedAt: '2026-01-01T00:00:00Z',
      },
      status: 'ok',
      plugins: [],
      warnings: [],
      error: null,
      fetchedAt: '2026-01-01T00:00:00Z',
    };

    render(
      <DialogProvider>
        <PluginSourcesDialog
          isOpen
          onClose={onClose}
          t={t}
          entries={[entry]}
          onChanged={onChanged}
        />
      </DialogProvider>,
    );

    const removeButton = screen.getByRole('button', {
      name: t('pluginSettingsPanel.sources-remove-source-v1', { v1: 'Community Source' }),
    });
    await user.click(removeButton);

    // Confirm removal dialog
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    await user.click(
      screen.getByRole('button', { name: t('pluginSettingsPanel.sources-remove-confirm') }),
    );

    await waitFor(() => {
      expect(mocks.removeSource).toHaveBeenCalledWith({ id: 'src-1' });
    });

    // While removeSource is in flight, close button is hidden and Escape is blocked
    expect(screen.queryByRole('button', { name: '关闭' })).not.toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(onClose).not.toHaveBeenCalled();

    // Resolving restores close button and Escape closes the modal
    await act(async () => {
      deferred.resolve?.({ success: true, state: { entries: [] } });
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(
        within(screen.getByRole('dialog')).getByRole('button', { name: '关闭' }),
      ).toBeInTheDocument();
    });
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '关闭' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
