import { describe, expect, it } from 'vitest';
import {
  getWorkflowRunKey,
  isWorkflowRunnable,
  normalizeWorkflowState,
  parseWorkflowTriggerError,
} from './forkWorkflowStatus';

describe('forkWorkflowStatus', () => {
  it('classifies active vs all GitHub disabled/deleted workflow states accurately', () => {
    expect(normalizeWorkflowState('active')).toEqual({
      rawState: 'active',
      isActive: true,
      canRun: true,
    });
    expect(isWorkflowRunnable('active')).toBe(true);

    const disabledCases = [
      ['disabled_fork', 'disabled_fork'],
      ['disabled_manually', 'disabled_manually'],
      ['disabled_inactivity', 'disabled_inactivity'],
      ['deleted', 'deleted'],
      ['disabled', 'disabled'],
      ['warning', 'unknown_inactive'],
      ['', 'unknown_inactive'],
    ] as const;

    for (const [raw, expectedReason] of disabledCases) {
      const normalized = normalizeWorkflowState(raw);
      expect(normalized.rawState).toBe(raw);
      expect(normalized.isActive).toBe(false);
      expect(normalized.canRun).toBe(false);
      expect(normalized.reason).toBe(expectedReason);
      expect(isWorkflowRunnable(raw)).toBe(false);
    }
  });

  it('builds stable per-workflow run keys', () => {
    expect(getWorkflowRunKey(42, '.github/workflows/ci.yml')).toBe('42:.github/workflows/ci.yml');
  });

  it('parses HTTP 403, 404, 422, 429 and network errors into graded kinds', () => {
    const err403 = Object.assign(new Error('GitHub API error: 403 Forbidden'), {
      status: 403,
      githubMessage: 'Resource not accessible by integration',
    });
    expect(parseWorkflowTriggerError(err403)).toEqual({
      kind: '403',
      status: 403,
      githubMessage: 'Resource not accessible by integration',
    });

    const err404 = Object.assign(new Error('GitHub API error: 404 Not Found'), { status: 404 });
    expect(parseWorkflowTriggerError(err404).kind).toBe('404');

    const err422 = Object.assign(new Error('GitHub API error: 422 Unprocessable Entity'), {
      status: 422,
      githubMessage: 'Workflow does not have workflow_dispatch trigger',
    });
    expect(parseWorkflowTriggerError(err422)).toEqual({
      kind: '422',
      status: 422,
      githubMessage: 'Workflow does not have workflow_dispatch trigger',
    });

    const err429 = Object.assign(new Error('GitHub API error: 429 Too Many Requests'), {
      status: 429,
    });
    expect(parseWorkflowTriggerError(err429).kind).toBe('429');

    // Rate-limit 403 maps to 429
    const err403RateLimit = new Error('GitHub API rate limit exceeded. Resets at 12:00');
    expect(parseWorkflowTriggerError(err403RateLimit).kind).toBe('429');

    // Message-only fallback without .status property
    expect(parseWorkflowTriggerError(new Error('GitHub API error: 422 Unprocessable')).kind).toBe(
      '422',
    );

    // Network error falls through to other
    expect(parseWorkflowTriggerError(new TypeError('Failed to fetch')).kind).toBe('other');
  });
});
