import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WebDAVPanel } from './WebDAVPanel';
import { useAppStore } from '../../store/useAppStore';

vi.mock('../../store/useAppStore', async (importOriginal) => importOriginal());

const mockSave = vi.fn();
const mockTestDraft = vi.fn();
const mockToast = vi.fn();
const mockActionsState = { testingForm: false };

vi.mock('../../hooks/useDialog', () => ({
  useDialog: () => ({ toast: mockToast, confirm: vi.fn().mockResolvedValue(false) }),
}));

vi.mock('../../features/settings/hooks/useWebDAVActions', () => ({
  useWebDAVActions: () => ({
    testingId: null,
    testingForm: mockActionsState.testingForm,
    save: mockSave,
    test: vi.fn(),
    testDraft: mockTestDraft,
  }),
}));

const t = (key: string) => key;

// 弹窗不是由 DialogTrigger 打开的，Radix 关闭时会把焦点丢到 body；这里锁住"还给打开按钮"。
describe('WebDAVPanel dialog focus and inline validation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockActionsState.testingForm = false;
    mockSave.mockReturnValue({ ok: false, fieldErrors: {} });
    mockTestDraft.mockResolvedValue({ ok: true });
    useAppStore.setState({ webdavConfigs: [], activeWebDAVConfig: null });
  });

  it('returns focus to the Add button after the dialog is dismissed with Escape', async () => {
    const user = userEvent.setup();
    render(<WebDAVPanel t={t} />);

    const addButton = screen.getByRole('button', { name: /webDAVPanel.add-webdav/ });
    await user.click(addButton);
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    await user.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(document.activeElement).toBe(addButton);
  });

  it('shows inline errors, focuses first invalid field, and clears errors on edit', async () => {
    const user = userEvent.setup();
    mockSave.mockReturnValue({
      ok: false,
      fieldErrors: {
        name: 'Name is required',
        url: 'URL is required',
      },
    });
    render(<WebDAVPanel t={t} />);

    await user.click(screen.getByRole('button', { name: /webDAVPanel.add-webdav/ }));
    await user.click(screen.getByRole('button', { name: 'webDAVPanel.save' }));

    const nameInput = screen.getByLabelText(/webDAVPanel.configuration-name/);
    const urlInput = screen.getByLabelText(/webDAVPanel.webdav-url/);

    expect(screen.getByText('Name is required')).toHaveAttribute('role', 'alert');
    expect(screen.getByText('URL is required')).toHaveAttribute('role', 'alert');
    expect(nameInput).toHaveAttribute('aria-invalid', 'true');
    expect(urlInput).toHaveAttribute('aria-invalid', 'true');
    expect(document.activeElement).toBe(nameInput);
    expect(mockToast).not.toHaveBeenCalled();

    await user.type(nameInput, 'My NAS');
    expect(screen.queryByText('Name is required')).not.toBeInTheDocument();
    expect(nameInput).not.toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('URL is required')).toBeInTheDocument();
  });

  it('supports testing draft connection inside the modal and disables footer actions while testingForm is true', async () => {
    const user = userEvent.setup();
    mockTestDraft.mockResolvedValueOnce({
      ok: false,
      fieldErrors: { url: 'URL is required' },
    });
    const { rerender } = render(<WebDAVPanel t={t} />);

    await user.click(screen.getByRole('button', { name: /webDAVPanel.add-webdav/ }));
    const testButton = screen.getByRole('button', { name: 'webDAVPanel.test-connection' });
    await user.click(testButton);

    expect(mockTestDraft).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('URL is required')).toHaveAttribute('role', 'alert');

    // While testingForm is true, Cancel / Test Connection / Save are disabled
    mockActionsState.testingForm = true;
    rerender(<WebDAVPanel t={t} />);
    expect(screen.getByRole('button', { name: 'webDAVPanel.cancel' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'webDAVPanel.test-connection' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'webDAVPanel.save' })).toBeDisabled();
  });
});
