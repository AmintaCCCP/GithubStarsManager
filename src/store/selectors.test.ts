import { describe, expect, it } from 'vitest';
import type { Repository } from '../types';
import type { AppStoreState } from './types';
import { selectReleaseTimelineState, selectSubscribedReleaseRepositories } from './selectors';

const makeRepo = (id: number, overrides: Partial<Repository> = {}): Repository => ({
  id,
  name: `repo-${id}`,
  full_name: `owner/repo-${id}`,
  description: `Description ${id}`,
  html_url: `https://github.com/owner/repo-${id}`,
  stargazers_count: 10,
  forks_count: 1,
  forks: 1,
  language: 'TypeScript',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  pushed_at: '2026-01-01T00:00:00.000Z',
  owner: { login: 'owner', avatar_url: 'https://github.com/owner.png' },
  topics: ['cli', 'desktop'],
  ai_summary: 'initial summary',
  ai_tags: ['tool'],
  ...overrides,
});

describe('selectReleaseTimelineState & selectSubscribedReleaseRepositories', () => {
  it('omits raw repositories and projects only subscribed repositories with narrowed fields', () => {
    const subscribed = makeRepo(1);
    const unsubscribed = makeRepo(2);
    const state = {
      repositories: [subscribed, unsubscribed],
      releaseSubscriptions: new Set([1]),
    } as unknown as AppStoreState;

    const selected = selectReleaseTimelineState(state);
    expect(selected).not.toHaveProperty('repositories');
    expect(selected.subscribedRepositories).toEqual([
      {
        id: 1,
        full_name: 'owner/repo-1',
        description: 'Description 1',
        language: 'TypeScript',
        topics: ['cli', 'desktop'],
      },
    ]);
    expect(selected.subscribedRepositories[0]).not.toHaveProperty('ai_summary');
    expect(selected.subscribedRepositories[0]).not.toHaveProperty('ai_tags');
    expect(selected.subscribedRepositories[0]).not.toHaveProperty('stargazers_count');
  });

  it('preserves referential stability for unsubscribed repo updates and AI-only subscribed repo edits', () => {
    const repo1 = makeRepo(1);
    const repo2 = makeRepo(2);
    const releaseSubscriptions = new Set([1]);

    const first = selectSubscribedReleaseRepositories({
      repositories: [repo1, repo2],
      releaseSubscriptions,
    });

    // Unsubscribed repo mutated -> new repositories array, same subscribed projection reference
    const afterUnsubscribedEdit = selectSubscribedReleaseRepositories({
      repositories: [repo1, { ...repo2, description: 'changed', ai_summary: 'new ai' }],
      releaseSubscriptions,
    });
    expect(afterUnsubscribedEdit).toBe(first);

    // Subscribed repo AI-only & star count mutated -> same subscribed projection reference
    const afterAiOnlyEdit = selectSubscribedReleaseRepositories({
      repositories: [
        {
          ...repo1,
          ai_summary: 'updated summary',
          ai_tags: ['ai', 'updated'],
          stargazers_count: 999,
          topics: [...repo1.topics],
        },
        repo2,
      ],
      releaseSubscriptions,
    });
    expect(afterAiOnlyEdit).toBe(first);
  });

  it('returns a new projection when subscribed repo release metadata or releaseSubscriptions change', () => {
    const repo1 = makeRepo(1);
    const repo2 = makeRepo(2);
    const subscriptions = new Set([1]);

    const first = selectSubscribedReleaseRepositories({
      repositories: [repo1, repo2],
      releaseSubscriptions: subscriptions,
    });

    const afterDescriptionChange = selectSubscribedReleaseRepositories({
      repositories: [{ ...repo1, description: 'Updated desc' }, repo2],
      releaseSubscriptions: subscriptions,
    });
    expect(afterDescriptionChange).not.toBe(first);
    expect(afterDescriptionChange[0].description).toBe('Updated desc');

    const afterTopicsChange = selectSubscribedReleaseRepositories({
      repositories: [
        { ...repo1, description: 'Updated desc', topics: ['cli', 'desktop', 'rust'] },
        repo2,
      ],
      releaseSubscriptions: subscriptions,
    });
    expect(afterTopicsChange).not.toBe(afterDescriptionChange);
    expect(afterTopicsChange[0].topics).toEqual(['cli', 'desktop', 'rust']);

    const afterSubscriptionChange = selectSubscribedReleaseRepositories({
      repositories: [
        { ...repo1, description: 'Updated desc', topics: ['cli', 'desktop', 'rust'] },
        repo2,
      ],
      releaseSubscriptions: new Set([1, 2]),
    });
    expect(afterSubscriptionChange).not.toBe(afterTopicsChange);
    expect(afterSubscriptionChange.map((repo) => repo.id)).toEqual([1, 2]);
  });
});
