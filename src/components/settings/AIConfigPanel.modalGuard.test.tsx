import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AIConfigPanel } from './AIConfigPanel';
import { DialogProvider } from '../../hooks/useDialog';
import { useAppStore } from '../../store/useAppStore';
import { changeAppLanguage, i18n } from '../../i18n';
import { DEFAULT_AI_CACHE_SETTINGS } from '../../types';

vi.mock('../../store/useAppStore', async (importOriginal) => importOriginal());

vi.mock('../../services/releaseSummaryCacheStorage', () => ({
  releaseSummaryCacheStorage: {
    count: vi.fn().mockResolvedValue(0),
    purgeExpired: vi.fn().mockResolvedValue(0),
    clearAll: vi.fn().mockResolvedValue(undefined),
    subscribe: vi.fn(() => () => undefined),
  },
}));

vi.mock('../../services/discoveryAnalysisStorage', () => ({
  discoveryAnalysisStorage: {
    count: vi.fn().mockResolvedValue(0),
    purgeExpired: vi.fn().mockResolvedValue(0),
    clearAll: vi.fn().mockResolvedValue(undefined),
    subscribe: vi.fn(() => () => undefined),
  },
}));

const aiConfigActionsMock = vi.hoisted(() => ({
  testingId: null as string | null,
  testingForm: false,
  testConfig: vi.fn(),
  testDraft: vi.fn(),
}));

vi.mock('../../features/settings/hooks/useAIConfigActions', () => ({
  useAIConfigActions: () => aiConfigActionsMock,
}));

describe('AIConfigPanel modal unsaved-changes guard', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    aiConfigActionsMock.testingId = null;
    aiConfigActionsMock.testingForm = false;
    useAppStore.setState({
      language: 'en',
      aiConfigs: [],
      activeAIConfig: null,
      aiCacheSettings: {
        releaseSummary: { ...DEFAULT_AI_CACHE_SETTINGS.releaseSummary },
        discoveryAnalysis: { ...DEFAULT_AI_CACHE_SETTINGS.discoveryAnalysis },
      },
    });
    await changeAppLanguage('en');
  });

  const renderPanel = () => {
    const t = i18n.getFixedT('en', 'app');
    return render(
      <DialogProvider>
        <AIConfigPanel t={(key, params) => t(key, params ?? {}) as string} />
      </DialogProvider>,
    );
  };

  it('closes immediately when unmodified and restores focus to opener', async () => {
    const user = userEvent.setup();
    renderPanel();

    const addButton = screen.getByRole('button', { name: 'Add AI Config' });
    const focusSpy = vi.spyOn(addButton, 'focus');
    await user.click(addButton);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    focusSpy.mockClear();

    const modalCancel = screen
      .getByTestId('modal-footer')
      .querySelector('button') as HTMLButtonElement;
    await user.click(modalCancel);

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    await waitFor(() => {
      expect(addButton).toHaveFocus();
    });
    expect(focusSpy).toHaveBeenCalledTimes(1);
  });

  it('intercepts dirty close, preserves edits without restoring opener focus on Keep editing, and restores focus once on Discard changes', async () => {
    const user = userEvent.setup();
    renderPanel();

    const addButton = screen.getByRole('button', { name: 'Add AI Config' });
    const focusSpy = vi.spyOn(addButton, 'focus');
    await user.click(addButton);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    focusSpy.mockClear();

    const nameInput = screen.getByLabelText(/Configuration Name/i);
    fireEvent.change(nameInput, { target: { value: 'My OpenAI Config' } });

    // Also modify custom prompt to verify customPrompt dirty tracking
    await user.click(screen.getByRole('checkbox', { name: 'Use Custom Prompt' }));
    const promptTextarea = screen.getByLabelText(/^Custom Prompt/i);
    fireEvent.change(promptTextarea, { target: { value: 'Custom analysis prompt' } });

    const modalCancel = screen
      .getByTestId('modal-footer')
      .querySelector('button') as HTMLButtonElement;
    await user.click(modalCancel);

    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(screen.getByText('Discard unsaved changes?')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Keep editing' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByLabelText(/Configuration Name/i)).toHaveValue('My OpenAI Config');
    expect(screen.getByLabelText(/^Custom Prompt/i)).toHaveValue('Custom analysis prompt');
    expect(addButton).not.toHaveFocus();
    expect(focusSpy).not.toHaveBeenCalled();

    // Escape -> Discard changes
    await user.keyboard('{Escape}');
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Discard changes' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    await waitFor(() => {
      expect(addButton).toHaveFocus();
    });
    expect(focusSpy).toHaveBeenCalledTimes(1);

    // Reopening starts clean
    await user.click(addButton);
    expect(screen.getByLabelText(/Configuration Name/i)).toHaveValue('');
  });

  it('saves dirty AI config directly without triggering discard confirmation and restores opener focus once', async () => {
    const user = userEvent.setup();
    renderPanel();

    const addButton = screen.getByRole('button', { name: 'Add AI Config' });
    const focusSpy = vi.spyOn(addButton, 'focus');
    await user.click(addButton);
    fireEvent.change(screen.getByLabelText(/Configuration Name/i), {
      target: { value: 'Prod OpenAI' },
    });
    fireEvent.change(screen.getByLabelText(/API Key/i), { target: { value: 'sk-test-123' } });
    fireEvent.change(screen.getByLabelText(/Model Name/i), { target: { value: 'gpt-4o' } });
    focusSpy.mockClear();

    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    await waitFor(() => {
      expect(addButton).toHaveFocus();
    });
    expect(focusSpy).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().aiConfigs).toHaveLength(1);
    expect(useAppStore.getState().aiConfigs[0].name).toBe('Prod OpenAI');
  });

  it('locks dismissal and disables footer Cancel and Save buttons while testingForm is true', async () => {
    const user = userEvent.setup();
    const { rerender } = renderPanel();

    await user.click(screen.getByRole('button', { name: 'Add AI Config' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    aiConfigActionsMock.testingForm = true;
    const t = i18n.getFixedT('en', 'app');
    rerender(
      <DialogProvider>
        <AIConfigPanel t={(key, params) => t(key, params ?? {}) as string} />
      </DialogProvider>,
    );

    expect(screen.queryByRole('button', { name: 'Close' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Test Connection' })).toBeDisabled();

    await user.keyboard('{Escape}');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

    aiConfigActionsMock.testingForm = false;
    rerender(
      <DialogProvider>
        <AIConfigPanel t={(key, params) => t(key, params ?? {}) as string} />
      </DialogProvider>,
    );

    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();

    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });
});
