import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TelegramSettingsModal } from './TelegramSettingsModal';
import { DialogProvider } from '../hooks/useDialog';
import { useAppStore } from '../store/useAppStore';
import { changeAppLanguage } from '../i18n';

vi.mock('../store/useAppStore', async (importOriginal) => importOriginal());

vi.mock('../features/discovery/hooks/useTelegramProbe', () => ({
  useTelegramProbe: () => ({
    probe: vi.fn().mockResolvedValue(undefined),
    isProbing: false,
    message: null,
    probeOk: null,
  }),
}));

describe('TelegramSettingsModal button hierarchy and draft close guard', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    useAppStore.setState({
      language: 'en',
      telegramFollows: [],
    });
    await changeAppLanguage('en');
  });

  it('keeps inline Add as the sole primary button and downgrades footer Done to secondary', () => {
    render(
      <DialogProvider>
        <TelegramSettingsModal isOpen onClose={vi.fn()} />
      </DialogProvider>,
    );

    const dialog = screen.getByRole('dialog');
    const primaryButtons = dialog.querySelectorAll('button[data-ui-variant="primary"]');
    expect(primaryButtons).toHaveLength(1);
    expect(primaryButtons[0]).toBe(screen.getByRole('button', { name: 'Add' }));
    expect(screen.getByRole('button', { name: 'Done' })).toHaveAttribute(
      'data-ui-variant',
      'secondary',
    );
  });

  it('guards unsaved channel input on close, ignores whitespace, and resets after adding', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    render(
      <DialogProvider>
        <TelegramSettingsModal isOpen onClose={onClose} />
      </DialogProvider>,
    );

    const input = screen.getByRole('textbox', { name: /channel name/i });

    // Whitespace-only input closes directly without confirmation
    fireEvent.change(input, { target: { value: '   ' } });
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

    // Non-empty draft prompts before closing
    fireEvent.change(input, { target: { value: '@geekhub23' } });
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(onClose).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Keep editing' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(input).toHaveValue('@geekhub23');

    // Submitting draft clears dirty state so Done closes immediately
    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(input).toHaveValue('');
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });
});
