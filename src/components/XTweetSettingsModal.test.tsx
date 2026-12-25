import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { XTweetSettingsModal } from './XTweetSettingsModal';
import { DialogProvider } from '../hooks/useDialog';
import { useAppStore } from '../store/useAppStore';
import { changeAppLanguage } from '../i18n';

vi.mock('../store/useAppStore', async (importOriginal) => importOriginal());

vi.mock('../features/discovery/hooks/useXTweetProbe', () => ({
  useXTweetProbe: () => ({
    probe: vi.fn().mockResolvedValue(undefined),
    isProbing: false,
    message: null,
    probeOk: null,
  }),
}));

describe('XTweetSettingsModal button hierarchy and follow draft close guard', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    useAppStore.setState({
      language: 'en',
      xTweetFollows: [],
      xTweetAuth: null,
    });
    await changeAppLanguage('en');
  });

  it('keeps inline Add as the sole primary button and downgrades footer Done to secondary', () => {
    render(
      <DialogProvider>
        <XTweetSettingsModal isOpen onClose={vi.fn()} />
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

  it('guards unsaved handle draft on close, ignores whitespace, and resets after adding', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    render(
      <DialogProvider>
        <XTweetSettingsModal isOpen onClose={onClose} />
      </DialogProvider>,
    );

    const input = screen.getByRole('textbox', { name: /x handle/i });

    // Whitespace-only input does not block close
    fireEvent.change(input, { target: { value: '   ' } });
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

    // Unsubmitted handle draft prompts before closing
    fireEvent.change(input, { target: { value: '@geekbb' } });
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(onClose).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Keep editing' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(input).toHaveValue('@geekbb');

    // Submitting draft via Enter clears dirty flag so Done closes directly
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(input).toHaveValue('');
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });
});
