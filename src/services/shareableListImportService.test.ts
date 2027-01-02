import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ShareableListImportError,
  fetchShareableListCandidates,
} from './shareableListImportService';

const mocks = vi.hoisted(() => ({
  getUserLists: vi.fn(),
  getUserStarredWithTimestamps: vi.fn(),
  getRepositoryReadme: vi.fn(),
  getRepositoryFileContent: vi.fn(),
}));

vi.mock('./githubApiFactory', () => ({
  createGitHubListsApiService: () => ({
    getUserLists: mocks.getUserLists,
  }),
  createGitHubApiService: () => ({
    getUserStarredWithTimestamps: mocks.getUserStarredWithTimestamps,
    getRepositoryReadme: mocks.getRepositoryReadme,
    getRepositoryFileContent: mocks.getRepositoryFileContent,
  }),
}));

describe('shareableListImportService', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
    mocks.getUserLists.mockReset();
    mocks.getUserStarredWithTimestamps.mockReset();
    mocks.getRepositoryReadme.mockReset();
    mocks.getRepositoryFileContent.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('fetches a GitHub Star List by slug via GitHubListsApiService', async () => {
    mocks.getUserLists.mockResolvedValueOnce([
      {
        id: 'list-1',
        name: 'AI Tools',
        description: 'Favorite AI repos',
        items: ['openai/codex', 'anthropics/claude-code'],
      },
    ]);

    const result = await fetchShareableListCandidates(
      'https://github.com/stars/octocat/lists/ai-tools',
      'ghp_test',
    );

    expect(mocks.getUserLists).toHaveBeenCalledWith('octocat', undefined);
    expect(result.sourceTitle).toBe('AI Tools');
    expect(result.sourceType).toBe('github-star-list');
    expect(result.candidates.map((c) => c.repositoryFullName)).toEqual([
      'openai/codex',
      'anthropics/claude-code',
    ]);
    expect(result.candidates.every((c) => c.groupName === 'AI Tools')).toBe(true);
  });

  it('throws list-not-found when a Star List slug does not exist', async () => {
    mocks.getUserLists.mockResolvedValueOnce([
      {
        id: 'list-1',
        name: 'Other',
        items: [],
      },
    ]);

    await expect(
      fetchShareableListCandidates('https://github.com/stars/octocat/lists/missing', 'ghp_test'),
    ).rejects.toMatchObject({
      code: 'list-not-found',
    });
  });

  it('fetches public user stars via GitHub REST API', async () => {
    mocks.getUserStarredWithTimestamps.mockResolvedValueOnce({
      items: [
        { repo: { full_name: 'vitejs/vite', description: 'Next gen bundler' } },
        { repo: { full_name: 'facebook/react', description: 'UI library' } },
      ],
    });

    const result = await fetchShareableListCandidates(
      'https://github.com/octocat?tab=stars',
      'ghp_test',
    );

    expect(result.sourceType).toBe('github-user-stars');
    expect(result.candidates.map((c) => c.repositoryFullName)).toEqual([
      'vitejs/vite',
      'facebook/react',
    ]);
  });

  it('fetches Awesome repository README and preserves Markdown heading groups', async () => {
    const readmeMarkdown = [
      '# Awesome Dev',
      '## Frameworks',
      '- [React](https://github.com/facebook/react) - UI library',
      '## Tooling',
      '- [Vite](https://github.com/vitejs/vite) - Fast bundler',
    ].join('\n');

    mocks.getRepositoryReadme.mockResolvedValueOnce(readmeMarkdown);

    const result = await fetchShareableListCandidates(
      'https://github.com/sindresorhus/awesome',
      'ghp_test',
    );

    expect(mocks.getRepositoryReadme).toHaveBeenCalledWith('sindresorhus', 'awesome', undefined);
    expect(result.sourceType).toBe('github-repo-readme');
    expect(result.candidates.map((c) => [c.repositoryFullName, c.groupName])).toEqual([
      ['facebook/react', 'Frameworks'],
      ['vitejs/vite', 'Tooling'],
    ]);
  });

  it('fetches raw Markdown URLs directly with redirect follow and supports localhost/LAN URLs', async () => {
    const markdown = '## Local List\n- [Foo](https://github.com/foo/bar) - Local doc\n';
    fetchMock.mockResolvedValueOnce(new Response(markdown, { status: 200 }));

    const result = await fetchShareableListCandidates(
      'http://127.0.0.1:8080/awesome.md',
      'ghp_test',
    );

    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:8080/awesome.md',
      expect.objectContaining({ redirect: 'follow' }),
    );
    expect(result.sourceType).toBe('raw-markdown-url');
    expect(result.candidates[0]).toMatchObject({
      repositoryFullName: 'foo/bar',
      groupName: 'Local List',
    });
  });

  it('throws unsupported-url for non-supported URLs', async () => {
    await expect(
      fetchShareableListCandidates('not-a-valid-url', 'ghp_test'),
    ).rejects.toBeInstanceOf(ShareableListImportError);
    await expect(fetchShareableListCandidates('not-a-valid-url', 'ghp_test')).rejects.toMatchObject(
      {
        code: 'unsupported-url',
      },
    );
  });
});
