import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsPanel } from './SettingsPanel';
import { useSettingsDirtyGuard } from './settings/SettingsDirtyContext';
import { DialogProvider } from '../hooks/useDialog';
import { useAppStore } from '../store/useAppStore';
import { changeAppLanguage } from '../i18n';

vi.mock('../store/useAppStore', async (importOriginal) => importOriginal());

vi.mock('../services/electronProxy', () => ({
  isElectron: vi.fn(() => true),
}));

vi.mock('../features/settings/hooks/useBackendAvailability', () => ({
  useBackendAvailability: () => true,
}));

vi.mock('../features/settings/hooks/useUnindexedRepoCount', () => ({
  useUnindexedRepoCount: () => 0,
}));

const dirtyMockState = vi.hoisted(() => ({
  vectorDirty: false,
  saveResult: true,
  onSave: vi.fn(),
  onDiscard: vi.fn(),
  networkDirty: false,
  categoryDirty: false,
  backendDirty: false,
}));

vi.mock('./settings/GeneralPanel', () => ({
  GeneralPanel: () => <div data-testid="GeneralPanel-content">General</div>,
}));
vi.mock('./settings/AppearancePanel', () => ({
  AppearancePanel: () => <div data-testid="AppearancePanel-content">Appearance</div>,
}));
vi.mock('./settings/StarSyncPanel', () => ({
  StarSyncPanel: () => <div data-testid="StarSyncPanel-content">StarSync</div>,
}));
vi.mock('./settings/AIConfigPanel', () => ({
  AIConfigPanel: () => <div data-testid="AIConfigPanel-content">AIConfig</div>,
}));
vi.mock('./settings/VectorSearchSettings', () => ({
  VectorSearchSettings: () => {
    useSettingsDirtyGuard({
      isDirty: dirtyMockState.vectorDirty,
      onSave: () => {
        dirtyMockState.onSave();
        return dirtyMockState.saveResult;
      },
      onDiscard: () => {
        dirtyMockState.onDiscard();
      },
    });
    return <div data-testid="VectorSearchSettings-content">VectorSearch</div>;
  },
}));
vi.mock('./settings/WebDAVPanel', () => ({
  WebDAVPanel: () => <div data-testid="WebDAVPanel-content">WebDAV</div>,
}));
vi.mock('./settings/BackupPanel', () => ({
  BackupPanel: () => <div data-testid="BackupPanel-content">Backup</div>,
}));
vi.mock('./settings/BackendPanel', () => ({
  BackendPanel: () => {
    useSettingsDirtyGuard({
      isDirty: dirtyMockState.backendDirty,
      onDiscard: dirtyMockState.onDiscard,
    });
    return <div data-testid="BackendPanel-content">Backend</div>;
  },
}));
vi.mock('./settings/DataManagementPanel', () => ({
  DataManagementPanel: () => <div data-testid="DataManagementPanel-content">Data</div>,
}));
vi.mock('./settings/CategoryPanel', () => ({
  CategoryPanel: () => {
    useSettingsDirtyGuard({
      isDirty: dirtyMockState.categoryDirty,
      onSave: () => {
        dirtyMockState.onSave();
        return dirtyMockState.saveResult;
      },
      onDiscard: dirtyMockState.onDiscard,
    });
    return <div data-testid="CategoryPanel-content">Category</div>;
  },
}));
vi.mock('./settings/MenuManagementPanel', () => ({
  MenuManagementPanel: () => <div data-testid="MenuManagementPanel-content">Menu</div>,
}));
vi.mock('./settings/DiagnosticLogsPanel', () => ({
  DiagnosticLogsPanel: () => <div data-testid="DiagnosticLogsPanel-content">Logs</div>,
}));
vi.mock('./settings/NetworkPanel', () => ({
  NetworkPanel: () => {
    useSettingsDirtyGuard({
      isDirty: dirtyMockState.networkDirty,
      onSave: () => {
        dirtyMockState.onSave();
        return dirtyMockState.saveResult;
      },
      onDiscard: dirtyMockState.onDiscard,
    });
    return <div data-testid="NetworkPanel-content">Network</div>;
  },
}));
vi.mock('./settings/McpSettingsPanel', () => ({
  McpSettingsPanel: () => <div data-testid="McpSettingsPanel-content">MCP</div>,
}));
vi.mock('./settings/PluginSettingsPanel', () => ({
  PluginSettingsPanel: () => <div data-testid="PluginSettingsPanel-content">Plugins</div>,
}));

describe('SettingsPanel dirty-state guards', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    dirtyMockState.vectorDirty = false;
    dirtyMockState.saveResult = true;
    dirtyMockState.networkDirty = false;
    dirtyMockState.categoryDirty = false;
    dirtyMockState.backendDirty = false;
    window.history.replaceState(null, '', '/');
    sessionStorage.clear();
    useAppStore.setState({
      language: 'en',
      currentView: 'settings',
      settingsReturnView: 'repositories',
    });
    await changeAppLanguage('en');
  });

  it('switches sections, sub-tabs, and closes modal immediately when clean', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      <DialogProvider>
        <SettingsPanel isOpen isModal onClose={onClose} />
      </DialogProvider>,
    );

    const tablist = screen.getAllByRole('tablist', { name: 'Settings tabs' })[0];
    await user.click(within(tablist).getByRole('tab', { name: /AI & Search/i }));
    expect(await screen.findByTestId('AIConfigPanel-content')).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: /Vector Search/i }));
    expect(await screen.findByTestId('VectorSearchSettings-content')).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Advanced/i }));
    await user.click(within(tablist).getByRole('tab', { name: /Network/i }));
    expect(await screen.findByTestId('NetworkPanel-content')).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

    const closeButtons = screen.getAllByRole('button', { name: 'Close settings' });
    await user.click(closeButtons[closeButtons.length - 1]);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('intercepts sidebar switch, sub-tab switch, search jump, and modal close when dirty', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    dirtyMockState.vectorDirty = true;

    render(
      <DialogProvider>
        <SettingsPanel isOpen isModal onClose={onClose} />
      </DialogProvider>,
    );

    // Navigate to Vector Search (clean General -> AI & Search -> Vector Search)
    const tablist = screen.getAllByRole('tablist', { name: 'Settings tabs' })[0];
    await user.click(within(tablist).getByRole('tab', { name: /AI & Search/i }));
    await user.click(screen.getByRole('tab', { name: /Vector Search/i }));
    expect(await screen.findByTestId('VectorSearchSettings-content')).toBeInTheDocument();

    // 1. Expand Advanced group and sidebar switch to Network -> Keep editing
    await user.click(screen.getByRole('button', { name: /Advanced/i }));
    await user.click(within(tablist).getByRole('tab', { name: /Network/i }));
    const alertDialog = await screen.findByRole('alertdialog');
    expect(within(alertDialog).getByText(/Unsaved changes in Vector Search/i)).toBeInTheDocument();
    expect(within(alertDialog).getByRole('button', { name: 'Keep editing' })).toBeInTheDocument();
    expect(
      within(alertDialog).getByRole('button', { name: 'Discard changes' }),
    ).toBeInTheDocument();
    expect(within(alertDialog).getByRole('button', { name: 'Save and leave' })).toBeInTheDocument();

    await user.click(within(alertDialog).getByRole('button', { name: 'Keep editing' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });
    expect(screen.getByTestId('VectorSearchSettings-content')).toBeInTheDocument();

    // 2. Sub-tab switch to AI Config -> Keep editing
    await user.click(screen.getByRole('tab', { name: /AI Config/i }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Keep editing' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });
    expect(screen.getByTestId('VectorSearchSettings-content')).toBeInTheDocument();

    // 3. Search result jump -> Keep editing preserves search query
    const searchInputs = screen.getAllByRole('searchbox', { name: 'Search settings' });
    fireEvent.change(searchInputs[0], { target: { value: 'backup' } });
    const options = screen.getAllByRole('option');
    await user.click(options[0]);
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Keep editing' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });
    expect(searchInputs[0]).toHaveValue('backup');

    // 4. Close button -> Save and leave fails validation -> stays open
    dirtyMockState.saveResult = false;
    const closeButtons = screen.getAllByRole('button', { name: 'Close settings' });
    await user.click(closeButtons[closeButtons.length - 1]);
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save and leave' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });
    expect(dirtyMockState.onSave).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();

    // 5. Clear search and Save and leave succeeds -> switches to Network
    fireEvent.change(searchInputs[0], { target: { value: '' } });
    dirtyMockState.saveResult = true;
    await user.click(within(tablist).getByRole('tab', { name: /Network/i }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save and leave' }));
    expect(await screen.findByTestId('NetworkPanel-content')).toBeInTheDocument();
    expect(dirtyMockState.onSave).toHaveBeenCalledTimes(2);
  });

  it('guards return-to-caller in standalone mode and discards on confirmation', async () => {
    const user = userEvent.setup();
    dirtyMockState.backendDirty = true;

    render(
      <DialogProvider>
        <SettingsPanel isOpen />
      </DialogProvider>,
    );

    const sidebar = document.querySelector('[data-context-sidebar="settings"]') as HTMLElement;
    await user.click(within(sidebar).getByRole('button', { name: /Advanced/i }));
    await user.click(within(sidebar).getByRole('tab', { name: /WebDAV & Backend/i }));
    await user.click(screen.getByRole('tab', { name: /^Backend$/i }));
    expect(await screen.findByTestId('BackendPanel-content')).toBeInTheDocument();

    // BackendPanel does not provide onSave -> only 2 actions (Keep editing, Discard changes)
    const backButtons = screen.getAllByRole('button', { name: /Back to/i });
    await user.click(backButtons[backButtons.length - 1]);
    const alertDialog = await screen.findByRole('alertdialog');
    expect(
      within(alertDialog).queryByRole('button', { name: 'Save and leave' }),
    ).not.toBeInTheDocument();

    await user.click(within(alertDialog).getByRole('button', { name: 'Discard changes' }));
    await waitFor(() => {
      expect(useAppStore.getState().currentView).toBe('repositories');
    });
    expect(dirtyMockState.onDiscard).toHaveBeenCalledTimes(1);
  });
});
