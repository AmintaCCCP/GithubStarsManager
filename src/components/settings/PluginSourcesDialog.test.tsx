import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PluginSourcesDialog } from './PluginSourcesDialog';
import { DialogProvider } from '../../hooks/useDialog';
import { makeT } from '../../i18n/useT';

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

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    await waitFor(() => {
      expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    });
    expect(onClose).not.toHaveBeenCalled();
  });
});
