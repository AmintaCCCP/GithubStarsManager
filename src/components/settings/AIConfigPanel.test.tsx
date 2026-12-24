import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AIConfigPanel } from './AIConfigPanel';
import { useAppStore } from '../../store/useAppStore';
import { DEFAULT_AI_CACHE_SETTINGS } from '../../types';

const dialogMocks = vi.hoisted(() => ({
  toast: vi.fn(),
  confirm: vi.fn().mockResolvedValue(false),
}));

const cacheStorageMocks = vi.hoisted(() => ({
  releaseCount: vi.fn(),
  releasePurgeExpired: vi.fn(),
  releaseClearAll: vi.fn(),
  releaseSubscribe: vi.fn(() => () => undefined),
  discoveryCount: vi.fn(),
  discoveryPurgeExpired: vi.fn(),
  discoveryClearAll: vi.fn(),
  discoverySubscribe: vi.fn(() => () => undefined),
}));

vi.mock('../../store/useAppStore', async (importOriginal) => importOriginal());

vi.mock('../../hooks/useDialog', () => ({
  useDialog: () => ({
    toast: dialogMocks.toast,
    confirm: dialogMocks.confirm,
  }),
}));

vi.mock('../../services/releaseSummaryCacheStorage', () => ({
  releaseSummaryCacheStorage: {
    count: cacheStorageMocks.releaseCount,
    purgeExpired: cacheStorageMocks.releasePurgeExpired,
    clearAll: cacheStorageMocks.releaseClearAll,
    subscribe: cacheStorageMocks.releaseSubscribe,
  },
}));

vi.mock('../../services/discoveryAnalysisStorage', () => ({
  discoveryAnalysisStorage: {
    count: cacheStorageMocks.discoveryCount,
    purgeExpired: cacheStorageMocks.discoveryPurgeExpired,
    clearAll: cacheStorageMocks.discoveryClearAll,
    subscribe: cacheStorageMocks.discoverySubscribe,
  },
}));

vi.mock('../../features/settings/hooks/useAIConfigActions', () => ({
  useAIConfigActions: () => ({
    testingId: null,
    testingForm: false,
    testConfig: vi.fn(),
    testDraft: vi.fn(),
  }),
}));

const t = (key: string, params?: Record<string, unknown>) =>
  params && 'count' in params ? `${key}:${params.count}` : key;

describe('AIConfigPanel switch and disclosure controls', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dialogMocks.confirm.mockResolvedValue(false);
    cacheStorageMocks.releaseCount.mockResolvedValue(0);
    cacheStorageMocks.discoveryCount.mockResolvedValue(0);
    cacheStorageMocks.releasePurgeExpired.mockResolvedValue(0);
    cacheStorageMocks.discoveryPurgeExpired.mockResolvedValue(0);
    cacheStorageMocks.releaseClearAll.mockResolvedValue(undefined);
    cacheStorageMocks.discoveryClearAll.mockResolvedValue(undefined);

    const state = useAppStore.getState();
    useAppStore.setState({
      aiConfigs: [],
      activeAIConfig: null,
      autoTranslateRepoDescription: false,
      aiCacheSettings: {
        releaseSummary: { ...DEFAULT_AI_CACHE_SETTINGS.releaseSummary },
        discoveryAnalysis: { ...DEFAULT_AI_CACHE_SETTINGS.discoveryAnalysis },
      },
      repositoryChatSettings: {
        ...state.repositoryChatSettings,
        enabled: false,
        enableWebTools: false,
        enableAgentToolLoop: false,
      },
    });
  });

  it('toggles repository chat and automatic translation from the control and label', async () => {
    const user = userEvent.setup();
    render(<AIConfigPanel t={t} />);

    const chat = screen.getByRole('switch', { name: 'aIConfigPanel.enable-repository-chat' });
    expect(chat).toHaveAttribute('data-state', 'unchecked');
    await user.click(chat);
    await waitFor(() => {
      expect(chat).toHaveAttribute('data-state', 'checked');
      expect(useAppStore.getState().repositoryChatSettings.enabled).toBe(true);
    });

    const translation = screen.getByRole('switch', {
      name: /aIConfigPanel.auto-translate-repo-descriptions/,
    });
    expect(translation).toHaveAttribute('data-state', 'unchecked');
    await user.click(screen.getByText('aIConfigPanel.auto-translate-repo-descriptions'));
    await waitFor(() => {
      expect(translation).toHaveAttribute('data-state', 'checked');
      expect(useAppStore.getState().autoTranslateRepoDescription).toBe(true);
    });
  });

  it('expands and collapses Repository Chat advanced settings via SettingsDisclosure and toggles advanced switches', async () => {
    const user = userEvent.setup();
    const { container } = render(<AIConfigPanel t={t} />);

    expect(container.querySelector('details')).toBeNull();

    const trigger = screen.getByRole('button', { name: /aIConfigPanel\.advanced-settings/ });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(
      screen.queryByRole('switch', { name: /aIConfigPanel\.external-web-search-and-fetch/ }),
    ).toBeNull();

    await user.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');

    const webTools = screen.getByRole('switch', {
      name: /aIConfigPanel\.external-web-search-and-fetch/,
    });
    const agentLoop = screen.getByRole('switch', {
      name: /aIConfigPanel\.tool-loop-mode-experimental/,
    });
    const fastPath = screen.getByRole('switch', {
      name: /aIConfigPanel\.readme-fast-path/,
    });

    expect(webTools).toHaveAttribute('id', 'repository-chat-web-tools');
    expect(agentLoop).toHaveAttribute('id', 'repository-chat-agent-loop');
    expect(fastPath).toHaveAttribute('id', 'repository-chat-fast-path');

    await user.click(webTools);
    await user.click(screen.getByText('aIConfigPanel.tool-loop-mode-experimental'));
    const initialFastPath = useAppStore.getState().repositoryChatSettings.fastPath;
    await user.click(fastPath);

    await waitFor(() => {
      expect(useAppStore.getState().repositoryChatSettings.enableWebTools).toBe(true);
      expect(useAppStore.getState().repositoryChatSettings.enableAgentToolLoop).toBe(true);
      expect(useAppStore.getState().repositoryChatSettings.fastPath).toBe(!initialFastPath);
    });

    await user.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(
      screen.queryByRole('switch', { name: /aIConfigPanel\.external-web-search-and-fetch/ }),
    ).toBeNull();
  });

  it('keeps modal form submit options as checkboxes', async () => {
    const user = userEvent.setup();
    render(<AIConfigPanel t={t} />);

    await user.click(screen.getByRole('button', { name: /aIConfigPanel.add-ai-config/ }));
    expect(
      screen.getByRole('checkbox', {
        name: /aIConfigPanel\.supports-tool-calling-function-calling/,
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('checkbox', { name: 'aIConfigPanel.use-custom-prompt' }),
    ).toBeInTheDocument();
  });

  it('renders AI cache settings, toggles policies, updates retention, and clears caches with confirmation', async () => {
    cacheStorageMocks.releaseCount.mockResolvedValue(5);
    cacheStorageMocks.discoveryCount.mockResolvedValue(3);
    cacheStorageMocks.releaseClearAll.mockImplementationOnce(async () => {
      cacheStorageMocks.releaseCount.mockResolvedValue(0);
    });
    dialogMocks.confirm.mockResolvedValue(true);

    const user = userEvent.setup();
    render(<AIConfigPanel t={t} />);

    expect(screen.getByRole('heading', { name: 'aIConfigPanel.ai-cache' })).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByText('aIConfigPanel.cached-items-count:5')).toBeInTheDocument();
      expect(screen.getByText('aIConfigPanel.cached-items-count:3')).toBeInTheDocument();
    });

    const releaseSwitch = screen.getByRole('switch', {
      name: 'aIConfigPanel.release-summary-cache',
    });
    expect(releaseSwitch).toHaveAttribute('data-state', 'checked');
    await user.click(releaseSwitch);
    await waitFor(() => {
      expect(useAppStore.getState().aiCacheSettings.releaseSummary.enabled).toBe(false);
    });

    const discoverySwitch = screen.getByRole('switch', {
      name: 'aIConfigPanel.discovery-analysis-cache',
    });
    expect(discoverySwitch).toHaveAttribute('data-state', 'checked');
    await user.click(discoverySwitch);
    await waitFor(() => {
      expect(useAppStore.getState().aiCacheSettings.discoveryAnalysis.enabled).toBe(false);
    });

    const retentionTriggers = screen.getAllByRole('combobox', {
      name: 'aIConfigPanel.cache-retention',
    });
    expect(retentionTriggers).toHaveLength(2);
    await user.click(retentionTriggers[0]);
    await user.click(screen.getByRole('option', { name: 'aIConfigPanel.cache-retention-7-days' }));
    await waitFor(() => {
      expect(useAppStore.getState().aiCacheSettings.releaseSummary.retentionDays).toBe(7);
      expect(cacheStorageMocks.releasePurgeExpired).toHaveBeenCalledWith(7);
    });

    await user.click(retentionTriggers[1]);
    await user.click(screen.getByRole('option', { name: 'aIConfigPanel.cache-retention-never' }));
    await waitFor(() => {
      expect(useAppStore.getState().aiCacheSettings.discoveryAnalysis.retentionDays).toBe(0);
    });
    expect(cacheStorageMocks.discoveryPurgeExpired).not.toHaveBeenCalled();

    const clearButtons = screen.getAllByRole('button', { name: 'aIConfigPanel.clear-cache' });
    expect(clearButtons).toHaveLength(2);
    expect(clearButtons[0]).toBeEnabled();
    expect(clearButtons[1]).toBeEnabled();

    await user.click(clearButtons[0]);
    await waitFor(() => {
      expect(dialogMocks.confirm).toHaveBeenCalledWith(
        'aIConfigPanel.clear-release-summary-cache-title',
        'aIConfigPanel.clear-release-summary-cache-desc',
        expect.objectContaining({ type: 'danger', confirmText: 'aIConfigPanel.clear-cache' }),
      );
      expect(cacheStorageMocks.releaseClearAll).toHaveBeenCalledTimes(1);
      expect(dialogMocks.toast).toHaveBeenCalledWith(
        'aIConfigPanel.release-summary-cache-cleared',
        'success',
      );
    });

    await waitFor(() => {
      expect(screen.getByText('aIConfigPanel.cached-items-count:0')).toBeInTheDocument();
      expect(clearButtons[0]).toBeEnabled();
    });

    cacheStorageMocks.discoveryClearAll.mockRejectedValueOnce(new Error('clear failed'));
    await user.click(clearButtons[1]);
    await waitFor(() => {
      expect(dialogMocks.confirm).toHaveBeenCalledWith(
        'aIConfigPanel.clear-discovery-analysis-cache-title',
        'aIConfigPanel.clear-discovery-analysis-cache-desc',
        expect.objectContaining({ type: 'danger', confirmText: 'aIConfigPanel.clear-cache' }),
      );
      expect(dialogMocks.toast).toHaveBeenCalledWith('aIConfigPanel.clear-cache-failed', 'error');
    });
  });

  it('keeps clear cache buttons enabled when cached counts are zero and disables them only while clearing', async () => {
    let resolveClear!: () => void;
    cacheStorageMocks.releaseClearAll.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveClear = resolve;
        }),
    );
    dialogMocks.confirm.mockResolvedValue(true);

    const user = userEvent.setup();
    render(<AIConfigPanel t={t} />);

    const clearButtons = screen.getAllByRole('button', { name: 'aIConfigPanel.clear-cache' });
    expect(clearButtons).toHaveLength(2);
    expect(clearButtons[0]).toBeEnabled();
    expect(clearButtons[1]).toBeEnabled();

    await user.click(clearButtons[0]);
    await waitFor(() => {
      expect(clearButtons[0]).toBeDisabled();
    });

    resolveClear();
    await waitFor(() => {
      expect(clearButtons[0]).toBeEnabled();
    });
  });

  it('snaps non-option retentionDays from store state so the Select trigger displays a valid option', () => {
    const state = useAppStore.getState();
    useAppStore.setState({
      aiCacheSettings: {
        ...state.aiCacheSettings,
        releaseSummary: { enabled: true, retentionDays: 14 },
        discoveryAnalysis: { enabled: true, retentionDays: 25 },
      },
    });

    render(<AIConfigPanel t={t} />);
    const retentionTriggers = screen.getAllByRole('combobox', {
      name: 'aIConfigPanel.cache-retention',
    });
    expect(retentionTriggers[0]).toHaveTextContent('aIConfigPanel.cache-retention-7-days');
    expect(retentionTriggers[1]).toHaveTextContent('aIConfigPanel.cache-retention-30-days');
  });

  it('shows persistent inline errors on empty AI config submit, focuses first invalid field, and clears each error on edit', async () => {
    const user = userEvent.setup();
    render(<AIConfigPanel t={t} />);

    await user.click(screen.getByRole('button', { name: /aIConfigPanel.add-ai-config/ }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    // Base URL defaults to OpenAI endpoint, so name, apiKey, and model are empty
    await user.click(screen.getByRole('button', { name: 'aIConfigPanel.save' }));

    const nameInput = screen.getByLabelText(/aIConfigPanel.configuration-name/);
    const apiKeyInput = screen.getByLabelText(/aIConfigPanel.api-key/);
    const modelInput = screen.getByLabelText(/aIConfigPanel.model-name/);

    expect(screen.getByText('aIConfigPanel.enter-configuration-name')).toHaveAttribute(
      'role',
      'alert',
    );
    expect(screen.getByText('aIConfigPanel.enter-api-key-required')).toHaveAttribute(
      'role',
      'alert',
    );
    expect(screen.getByText('aIConfigPanel.enter-model-name')).toHaveAttribute('role', 'alert');
    expect(nameInput).toHaveAttribute('aria-invalid', 'true');
    expect(apiKeyInput).toHaveAttribute('aria-invalid', 'true');
    expect(modelInput).toHaveAttribute('aria-invalid', 'true');
    expect(document.activeElement).toBe(nameInput);
    expect(dialogMocks.toast).not.toHaveBeenCalled();

    await user.type(nameInput, 'OpenAI Prod');
    expect(screen.queryByText('aIConfigPanel.enter-configuration-name')).not.toBeInTheDocument();
    expect(nameInput).not.toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('aIConfigPanel.enter-api-key-required')).toBeInTheDocument();
  });
});
