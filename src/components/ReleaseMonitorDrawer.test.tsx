import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DialogProvider } from '../hooks/useDialog';
import { ReleaseMonitorDrawer } from './ReleaseMonitorDrawer';
import {
  DEFAULT_PERIODIC_DIGEST_CONFIG,
  DEFAULT_RELEASE_MONITOR_CONFIG,
  type ReleaseMonitorConfig,
  type WebhookDeliveryFailure,
} from '../types/releaseMonitor';

const makeConfig = (overrides: Partial<ReleaseMonitorConfig> = {}): ReleaseMonitorConfig => ({
  ...DEFAULT_RELEASE_MONITOR_CONFIG,
  periodicDigest: { ...DEFAULT_PERIODIC_DIGEST_CONFIG },
  webhooks: [],
  ...overrides,
});

const renderDrawer = (props: Parameters<typeof ReleaseMonitorDrawer>[0]) =>
  render(
    <DialogProvider>
      <ReleaseMonitorDrawer {...props} />
    </DialogProvider>,
  );

describe('ReleaseMonitorDrawer', () => {
  it('blocks saving enabled channel with invalid URL, auto-expands it, and focuses the URL input', async () => {
    const user = userEvent.setup();
    const onSaveConfig = vi.fn();
    const config = makeConfig({
      webhooks: [
        {
          id: 'wh-1',
          name: 'Broken Channel',
          enabled: true,
          template: 'generic',
          url: 'not-a-valid-url',
          method: 'POST',
        },
      ],
    });

    renderDrawer({
      isOpen: true,
      onClose: vi.fn(),
      config,
      failedDeliveries: [],
      onSaveConfig,
      onTestWebhook: vi.fn().mockResolvedValue({ ok: true, message: 'OK' }),
      onResendFailedWebhook: vi.fn().mockResolvedValue(true),
      onDismissFailedWebhook: vi.fn(),
      onRunNow: vi.fn().mockResolvedValue(undefined),
      isRefreshing: false,
    });

    const saveBtn = screen.getByRole('button', { name: /保存配置|Save/i });
    await user.click(saveBtn);

    expect(onSaveConfig).not.toHaveBeenCalled();
    const urlInput = await screen.findByDisplayValue('not-a-valid-url');
    expect(urlInput).toHaveAttribute('aria-invalid', 'true');
    await waitFor(() => {
      expect(document.activeElement).toBe(urlInput);
    });
  });

  it('allows saving when an invalid channel is disabled as a draft', async () => {
    const user = userEvent.setup();
    const onSaveConfig = vi.fn();
    const config = makeConfig({
      webhooks: [
        {
          id: 'wh-draft',
          name: 'Draft Channel',
          enabled: false,
          template: 'generic',
          url: '',
          method: 'POST',
        },
      ],
    });

    renderDrawer({
      isOpen: true,
      onClose: vi.fn(),
      config,
      failedDeliveries: [],
      onSaveConfig,
      onTestWebhook: vi.fn().mockResolvedValue({ ok: true, message: 'OK' }),
      onResendFailedWebhook: vi.fn().mockResolvedValue(true),
      onDismissFailedWebhook: vi.fn(),
      onRunNow: vi.fn().mockResolvedValue(undefined),
      isRefreshing: false,
    });

    const saveBtn = screen.getByRole('button', { name: /保存配置|Save/i });
    await user.click(saveBtn);

    await waitFor(() => {
      expect(onSaveConfig).toHaveBeenCalledTimes(1);
    });
  });

  it('renders localized error summary and keyboard-accessible expandable raw details for test failures and failed deliveries', async () => {
    const user = userEvent.setup();
    const onTestWebhook = vi.fn().mockResolvedValue({
      ok: false,
      statusCode: 401,
      message: 'HTTP 401 Unauthorized: invalid bot token',
    });
    const config = makeConfig({
      webhooks: [
        {
          id: 'wh-1',
          name: 'Prod Webhook',
          enabled: true,
          template: 'generic',
          url: 'https://hooks.example.com/services/T1/B1/SECRET',
          method: 'POST',
        },
      ],
    });
    const failures: WebhookDeliveryFailure[] = [
      {
        id: 'fail-1',
        channelId: 'wh-1',
        channelName: 'Prod Webhook',
        repoFullName: 'acme/demo',
        tagName: 'v1.2.3',
        releaseName: 'v1.2.3',
        releaseUrl: 'https://github.com/acme/demo/releases/tag/v1.2.3',
        publishedAt: '2026-06-10T09:50:00.000Z',
        summary: 'Release notes',
        error: 'HTTP 502 Bad Gateway from upstream proxy',
        statusCode: 502,
        failedAt: '2026-06-10T10:00:00.000Z',
      },
    ];

    renderDrawer({
      isOpen: true,
      onClose: vi.fn(),
      config,
      failedDeliveries: failures,
      onSaveConfig: vi.fn(),
      onTestWebhook,
      onResendFailedWebhook: vi.fn().mockResolvedValue(true),
      onDismissFailedWebhook: vi.fn(),
      onRunNow: vi.fn().mockResolvedValue(undefined),
      isRefreshing: false,
    });

    const testBtn = screen.getByRole('button', { name: /测试|Test/i });
    await user.click(testBtn);

    await waitFor(() => {
      expect(onTestWebhook).toHaveBeenCalledTimes(1);
    });

    const detailToggles = screen.getAllByRole('button', { name: /详情|details/i });
    expect(detailToggles.length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText('HTTP 401 Unauthorized: invalid bot token')).not.toBeInTheDocument();
    expect(screen.queryByText('HTTP 502 Bad Gateway from upstream proxy')).not.toBeInTheDocument();

    await user.click(detailToggles[0]);
    expect(screen.getByText('HTTP 401 Unauthorized: invalid bot token')).toBeInTheDocument();

    await user.click(detailToggles[1]);
    expect(screen.getByText('HTTP 502 Bad Gateway from upstream proxy')).toBeInTheDocument();
  });
});
