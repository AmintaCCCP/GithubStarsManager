import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { Repository } from '../types';
import { formatDate } from '../i18n/format';
import { AdoptionStatusPill } from './AdoptionStatusPill';
import { RepositoryCommitSparkline } from './RepositoryCommitSparkline';
import { RepositoryHealthPanel } from './RepositoryHealthPanel';

const makeRepo = (overrides: Partial<Repository> = {}): Repository => ({
  id: 501,
  name: 'awesome-lib',
  full_name: 'acme/awesome-lib',
  description: 'Library description',
  html_url: 'https://github.com/acme/awesome-lib',
  stargazers_count: 4200,
  forks: 310,
  forks_count: 310,
  open_issues_count: 18,
  language: 'TypeScript',
  topics: ['ui'],
  created_at: '2021-01-01T00:00:00Z',
  updated_at: '2023-01-01T00:00:00Z',
  pushed_at: '2023-01-01T00:00:00Z',
  starred_at: '2023-06-01T00:00:00Z',
  default_branch: 'main',
  archived: false,
  disabled: false,
  license: 'MIT',
  adoption_status: 'in_use',
  owner: {
    login: 'acme',
    avatar_url: 'https://avatars.githubusercontent.com/u/2?v=4',
  },
  ...overrides,
});

describe('AdoptionStatusPill', () => {
  it('switches status in 2 clicks without propagating click to parent', () => {
    const parentClick = vi.fn();
    const onChange = vi.fn();

    render(
      <div onClick={parentClick}>
        <AdoptionStatusPill status="inbox" onChange={onChange} />
      </div>,
    );

    const trigger = screen.getByTestId('adoption-status-pill');
    expect(trigger).toHaveAttribute('data-adoption-status', 'inbox');

    fireEvent.click(trigger);
    expect(parentClick).not.toHaveBeenCalled();

    const inUseOption = screen.getByTestId('adoption-status-option-in_use');
    fireEvent.click(inUseOption);

    expect(onChange).toHaveBeenCalledWith('in_use');
    expect(parentClick).not.toHaveBeenCalled();
  });

  it('renders static span when disabled', () => {
    const onChange = vi.fn();
    render(<AdoptionStatusPill status="evaluating" onChange={onChange} disabled />);
    const pill = screen.getByTestId('adoption-status-pill');
    expect(pill.tagName).toBe('SPAN');
    expect(pill).toHaveAttribute('data-adoption-status', 'evaluating');
  });
});

describe('RepositoryCommitSparkline', () => {
  it('renders SVG sparkline for 52-week commit data', () => {
    const weeks = Array.from({ length: 52 }, (_, idx) => (idx % 7) * 3);
    render(<RepositoryCommitSparkline weeks={weeks} status="ready" language="en" />);
    expect(screen.getByTestId('repository-commit-sparkline')).toBeInTheDocument();
  });

  it('renders computing fallback when GitHub returns 202', () => {
    render(<RepositoryCommitSparkline weeks={undefined} status="computing" language="en" />);
    expect(screen.getByTestId('commit-sparkline-computing')).toBeInTheDocument();
  });

  it('renders empty fallback when status is unavailable', () => {
    render(<RepositoryCommitSparkline weeks={[]} status="unavailable" language="en" />);
    expect(screen.getByTestId('commit-sparkline-empty')).toBeInTheDocument();
  });

  it('shows the formatted week-start date in the hovered week tooltip', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(2026, 11, 29, 12, 0, 0));
      const weeks = Array.from({ length: 52 }, (_, idx) => (idx === 51 ? 5 : 1));
      render(<RepositoryCommitSparkline weeks={weeks} status="ready" language="en" />);

      const sparkline = screen.getByTestId('repository-commit-sparkline');
      const rects = sparkline.querySelectorAll('rect');
      expect(rects).toHaveLength(52);
      fireEvent.mouseEnter(rects[51]);

      expect(sparkline).toHaveTextContent(formatDate(new Date(2026, 11, 27), 'en'));
      expect(sparkline).not.toHaveTextContent('W52');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('RepositoryHealthPanel enriched sections', () => {
  it('renders license compliance badge, license change banner, version evolution, in_use inactivity notice, advisories & sparkline', () => {
    const repo = makeRepo();
    const advisories = Array.from({ length: 4 }, (_, i) => ({
      ghsaId: `GHSA-0000-0000-000${i}`,
      cveId: `CVE-2026-000${i}`,
      severity: i === 0 ? ('critical' as const) : ('medium' as const),
      summary: `Advisory summary #${i}`,
      publishedAt: '2026-01-01T00:00:00Z',
      htmlUrl: `https://github.com/advisories/GHSA-0000-0000-000${i}`,
    }));
    const weeks = Array.from({ length: 52 }, (_, idx) => idx + 1);

    render(
      <RepositoryHealthPanel
        repository={repo}
        language="en"
        enrichment={{
          securityAdvisories: advisories,
          commitActivity52w: weeks,
          commitActivityStatus: 'ready',
          fetchedAt: '2026-02-01T00:00:00Z',
        }}
        licenseChange={{
          previousLicense: 'MIT',
          currentLicense: 'BSL-1.1',
          detectedAt: '2026-01-15T00:00:00Z',
        }}
        versionEvolution={{
          baselineVersion: 'v1.2.0',
          latestVersion: 'v2.0.0',
          releasesSinceStarCount: 5,
          majorUpgradeDetected: true,
          baselineFromManual: false,
        }}
      />,
    );

    expect(screen.getByTestId('health-panel-adoption-status')).toBeInTheDocument();
    expect(screen.getByTestId('health-panel-license-change')).toBeInTheDocument();
    expect(screen.getByTestId('health-panel-version-evolution')).toHaveTextContent(
      'v1.2.0 → v2.0.0',
    );
    expect(screen.getByTestId('health-panel-in-use-stale-notice')).toBeInTheDocument();
    expect(screen.getByTestId('health-panel-security-advisories')).toBeInTheDocument();
    expect(screen.getByText('CVE-2026-0000')).toBeInTheDocument();
    expect(screen.queryByText('CVE-2026-0003')).not.toBeInTheDocument();

    // Expand to show all 4 advisories
    const advisoriesBox = screen.getByTestId('health-panel-security-advisories');
    const toggleBtn = advisoriesBox.querySelector('button');
    expect(toggleBtn).not.toBeNull();
    fireEvent.click(toggleBtn!);
    expect(screen.getByText('CVE-2026-0003')).toBeInTheDocument();

    expect(screen.getByTestId('repository-commit-sparkline')).toBeInTheDocument();
  });
});
