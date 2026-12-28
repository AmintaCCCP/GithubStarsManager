import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ForkMonitorSettingsModal } from './ForkMonitorSettingsModal';
import type { ForkMonitorConfig } from '../../../types';

const baseConfig: ForkMonitorConfig = {
  enabled: false,
  intervalMinutes: 60,
  desktopNotificationEnabled: true,
  aggregateSummary: true,
  quietHours: {
    enabled: true,
    start: '22:30',
    end: '07:15',
  },
};

describe('ForkMonitorSettingsModal', () => {
  const originalNotification = globalThis.Notification;

  afterEach(() => {
    Object.defineProperty(globalThis, 'Notification', {
      value: originalNotification,
      configurable: true,
      writable: true,
    });
  });

  it('disables and dims sub-controls when master switch is off while preserving draft values', async () => {
    const user = userEvent.setup();
    render(
      <ForkMonitorSettingsModal
        isOpen
        onClose={vi.fn()}
        config={baseConfig}
        lastSummary={null}
        schedulerMode="electron"
        isMonitoringNow={false}
        language="zh"
        onSave={vi.fn()}
        onRunNow={vi.fn()}
      />,
    );

    const subcontrols = screen.getByTestId('fork-monitor-subcontrols');
    expect(subcontrols).toHaveClass('opacity-50');
    expect(document.getElementById('fork-monitor-desktop-notification')).toBeDisabled();
    expect(document.getElementById('fork-monitor-aggregate')).toBeDisabled();
    expect(document.getElementById('fork-monitor-quiet-hours')).toBeDisabled();
    expect(document.getElementById('fork-monitor-quiet-start')).toBeDisabled();
    expect(document.getElementById('fork-monitor-quiet-end')).toBeDisabled();

    // Toggle master switch ON -> subcontrols become enabled with preserved values
    const masterSwitch = document.getElementById('fork-monitor-enabled')!;
    await user.click(masterSwitch);

    expect(subcontrols).not.toHaveClass('opacity-50');
    expect(document.getElementById('fork-monitor-desktop-notification')).not.toBeDisabled();
    expect(document.getElementById('fork-monitor-quiet-start')).toHaveValue('22:30');
    expect(document.getElementById('fork-monitor-quiet-end')).toHaveValue('07:15');

    // Toggle master switch OFF again -> values remain preserved in draft
    await user.click(masterSwitch);
    expect(subcontrols).toHaveClass('opacity-50');
    expect(document.getElementById('fork-monitor-quiet-start')).toHaveValue('22:30');
    expect(document.getElementById('fork-monitor-quiet-end')).toHaveValue('07:15');
  });

  it('shows scheduler mode strip and Notification.permission denied warning', () => {
    Object.defineProperty(globalThis, 'Notification', {
      value: { permission: 'denied' },
      configurable: true,
      writable: true,
    });

    render(
      <ForkMonitorSettingsModal
        isOpen
        onClose={vi.fn()}
        config={{ ...baseConfig, enabled: true }}
        lastSummary={null}
        nextRunAt={new Date(Date.now() + 30 * 60 * 1000).toISOString()}
        schedulerMode="backend"
        isMonitoringNow={false}
        language="zh"
        onSave={vi.fn()}
        onRunNow={vi.fn()}
      />,
    );

    expect(screen.getByTestId('fork-monitor-scheduler-status')).toHaveTextContent(/本地后端服务/);
    expect(screen.getByTestId('fork-monitor-notification-denied')).toBeInTheDocument();
  });

  it('switches Run Now to Save & Run Now when dirty and saves before running', async () => {
    const user = userEvent.setup();
    const callOrder: string[] = [];
    const onSave = vi.fn(async () => {
      callOrder.push('save');
    });
    const onRunNow = vi.fn(async () => {
      callOrder.push('run');
    });

    render(
      <ForkMonitorSettingsModal
        isOpen
        onClose={vi.fn()}
        config={baseConfig}
        lastSummary={null}
        schedulerMode="electron"
        isMonitoringNow={false}
        language="zh"
        onSave={onSave}
        onRunNow={onRunNow}
      />,
    );

    expect(screen.getByRole('button', { name: /立即巡检/ })).toBeInTheDocument();

    // Flip master switch to make draft dirty
    await user.click(document.getElementById('fork-monitor-enabled')!);
    const saveAndRunBtn = screen.getByRole('button', { name: /保存并立即检测/ });
    expect(saveAndRunBtn).toBeInTheDocument();

    await user.click(saveAndRunBtn);
    await waitFor(() => {
      expect(callOrder).toEqual(['save', 'run']);
    });
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ enabled: true }));
  });

  it('disables close and shows saving state while onSave is pending', async () => {
    const user = userEvent.setup();
    let resolveSave!: () => void;
    const onSave = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveSave = resolve;
        }),
    );
    const onClose = vi.fn();

    render(
      <ForkMonitorSettingsModal
        isOpen
        onClose={onClose}
        config={baseConfig}
        lastSummary={null}
        schedulerMode="renderer"
        isMonitoringNow={false}
        language="zh"
        onSave={onSave}
        onRunNow={vi.fn()}
      />,
    );

    await user.click(document.getElementById('fork-monitor-enabled')!);
    await user.click(screen.getByRole('button', { name: /保存设置/ }));

    expect(screen.getByRole('button', { name: /正在保存/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /取消/ })).toBeDisabled();

    resolveSave();
    await waitFor(() => {
      expect(onClose).toHaveBeenCalledOnce();
    });
  });
});
