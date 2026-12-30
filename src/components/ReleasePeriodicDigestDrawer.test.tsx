import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ReleasePeriodicDigestDrawer } from './ReleasePeriodicDigestDrawer';
import type { PeriodicReleaseDigest } from '../features/releases/application/periodicReleaseDigest';

const sampleDigest: PeriodicReleaseDigest = {
  id: 'digest-1',
  cadence: 'daily',
  generatedAt: '2026-06-10T09:00:00.000Z',
  periodStart: '2026-06-09T09:00:00.000Z',
  periodEnd: '2026-06-10T09:00:00.000Z',
  source: 'local_fallback',
  fallbackReason: 'ai_unconfigured',
  stats: {
    totalReleases: 3,
    repoCount: 2,
    securityFixCount: 1,
    breakingChangeCount: 1,
  },
  markdown: '## Daily Digest\n\n- **acme/demo v2.0.0**: Patched CVE-2026-12345',
  entries: [
    {
      releaseId: 42,
      repoFullName: 'acme/demo',
      tagName: 'v2.0.0',
      releaseName: 'v2.0.0',
      publishedAt: '2026-06-10T08:00:00.000Z',
      htmlUrl: 'https://github.com/acme/demo/releases/tag/v2.0.0',
      hasSecurityFix: true,
      hasBreakingChange: true,
      cveIds: ['CVE-2026-12345'],
      ghsaIds: [],
      securityIdentifiers: ['CVE-2026-12345'],
      securityHighlights: ['Patched CVE-2026-12345'],
      breakingHighlights: ['Dropped legacy flag'],
      bodyExcerpt: 'Patched CVE-2026-12345',
    },
  ],
};

describe('ReleasePeriodicDigestDrawer', () => {
  it('renders local fallback banner, high-risk quick jump, and triggers callbacks', async () => {
    const user = userEvent.setup();
    const onJumpToRelease = vi.fn();
    const onRegenerate = vi.fn().mockResolvedValue(undefined);
    const onSendWebhook = vi.fn().mockResolvedValue(undefined);

    render(
      <ReleasePeriodicDigestDrawer
        isOpen
        onClose={vi.fn()}
        digest={sampleDigest}
        isGenerating={false}
        isSendingWebhook={false}
        hasEnabledWebhooks
        onRegenerate={onRegenerate}
        onSendWebhook={onSendWebhook}
        onJumpToRelease={onJumpToRelease}
      />,
    );

    expect(screen.getAllByText(/acme\/demo/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/CVE-2026-12345/).length).toBeGreaterThanOrEqual(1);

    const jumpBtn = screen.getByRole('button', { name: /定位|Locate/i });
    await user.click(jumpBtn);
    expect(onJumpToRelease).toHaveBeenCalledWith(42);

    const regenerateBtn = screen.getByRole('button', { name: /重新生成|Regenerate/i });
    await user.click(regenerateBtn);
    expect(onRegenerate).toHaveBeenCalledTimes(1);

    const pushBtn = screen.getByRole('button', { name: /推送到 Webhook|Push to Webhook/i });
    await user.click(pushBtn);
    expect(onSendWebhook).toHaveBeenCalledWith(sampleDigest);
  });
});
