import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PluginUninstallDialog } from './PluginUninstallDialog';
import type { InstalledPlugin } from '../../plugins/types';
import type { TranslateFn } from '../../i18n/useT';

const tMock: TranslateFn = ((key: string, params?: Record<string, unknown>) =>
  params?.v1 ? `${key}:${String(params.v1)}` : key) as TranslateFn;

const makePlugin = (): InstalledPlugin =>
  ({
    manifest: {
      id: 'com.example.demo-plugin',
      name: 'Demo Plugin',
      version: '1.0.0',
      description: 'A demo plugin for testing',
    },
  }) as InstalledPlugin;

describe('PluginUninstallDialog', () => {
  it('composes ConfirmDialog with danger styling, break-words, and all three actions', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onUninstall = vi.fn();

    render(
      <PluginUninstallDialog
        target={makePlugin()}
        t={tMock}
        onClose={onClose}
        onUninstall={onUninstall}
      />,
    );

    const dialog = screen.getByRole('alertdialog');
    expect(dialog).toHaveAttribute('data-confirm-type', 'danger');
    expect(dialog.querySelector('.break-all')).toBeNull();

    const keepDataBtn = screen.getByRole('button', {
      name: 'pluginSettingsPanel.uninstall-keep-data',
    });
    await user.click(keepDataBtn);
    expect(onUninstall).toHaveBeenCalledWith(false);
    expect(onClose).not.toHaveBeenCalled();

    const deleteDataBtn = screen.getByRole('button', {
      name: 'pluginSettingsPanel.uninstall-and-delete-data',
    });
    expect(deleteDataBtn).toHaveClass('bg-destructive', 'text-destructive-foreground');
    await user.click(deleteDataBtn);
    expect(onUninstall).toHaveBeenCalledWith(true);
  });
});
