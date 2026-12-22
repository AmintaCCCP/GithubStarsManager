import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WeeklyIssueModal } from './WeeklyIssueModal';
import type { WeeklyIssueRef } from '../types';

const getWeeklyIssueMock = vi.fn();
const fetchWeeklyIssueBodyMock = vi.fn();

vi.mock('../services/weeklyIssuesService', () => ({
  getWeeklyIssue: (...args: unknown[]) => getWeeklyIssueMock(...args),
  fetchWeeklyIssueBody: (...args: unknown[]) => fetchWeeklyIssueBodyMock(...args),
}));

vi.mock('../store/useAppStore', () => ({
  useAppStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({ language: 'en', githubToken: 'ghp_test_token' }),
}));

const sampleIssue: WeeklyIssueRef = {
  number: 42,
  title: 'Awesome Weekly Project',
  html_url: 'https://github.com/ruanyf/weekly/issues/42',
  labels: ['weekly', 'issue-300'],
  createdAt: '2026-01-15T00:00:00Z',
};

describe('WeeklyIssueModal error recovery', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getWeeklyIssueMock.mockResolvedValue(null);
  });

  it('shows InlineErrorState on load failure and recovers when Retry is clicked', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const user = userEvent.setup();

    fetchWeeklyIssueBodyMock
      .mockRejectedValueOnce(new Error('ERR_SOCKET_HANG_UP raw secret'))
      .mockResolvedValueOnce({
        number: 42,
        title: 'Awesome Weekly Project',
        body: 'Recovered weekly issue content.',
        html_url: sampleIssue.html_url,
        labels: sampleIssue.labels,
        created_at: sampleIssue.createdAt,
        updated_at: sampleIssue.createdAt,
      });

    try {
      render(<WeeklyIssueModal isOpen onClose={vi.fn()} issue={sampleIssue} />);

      const alert = await screen.findByRole('alert');
      expect(alert).not.toHaveTextContent('ERR_SOCKET_HANG_UP');
      expect(consoleErrorSpy).toHaveBeenCalled();

      await user.click(screen.getByRole('button', { name: 'Retry' }));

      await waitFor(() => {
        expect(screen.getByText('Recovered weekly issue content.')).toBeInTheDocument();
      });
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(fetchWeeklyIssueBodyMock).toHaveBeenCalledTimes(2);
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });
});
