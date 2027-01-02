import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ShareableListImportError,
  fetchShareableListCandidates,
} from './shareableListImportService';

const mocks = vi.hoisted(() => ({
  getUserLists: vi.fn(),
  getUserStarredWithTimestamps: vi.fn(),
  getRepositoryReadme: vi.fn(),
  getRepositoryReadmeByPath: vi.fn(),
}));

vi.mock('./githubApiFactory', () => ({
  createGitHubListsApiService: () => ({
    getUserLists: mocks.getUserLists,
  }),
  createGitHubApiService: () => ({
    getUserStarredWithTimestamps: mocks.getUserStarredWithTimestamps,
    getRepositoryReadme: mocks.getRepositoryReadme,
    getRepositoryReadmeByPath: mocks.getRepositoryReadmeByPath,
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
    mocks.getRepositoryReadmeByPath.mockReset();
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

  it('falls back to rawFallbackUrl when getRepositoryReadmeByPath throws a non-abort error', async () => {
    mocks.getRepositoryReadmeByPath.mockRejectedValueOnce(new Error('404 Not Found'));
    fetchMock.mockResolvedValueOnce(
      new Response('## Feature Branch\n- [Vite](https://github.com/vitejs/vite)\n', {
        status: 200,
      }),
    );

    const result = await fetchShareableListCandidates(
      'https://github.com/octocat/awesome-lists/blob/feature-branch/docs/tools.md',
      'ghp_test',
    );

    expect(mocks.getRepositoryReadmeByPath).toHaveBeenCalledWith(
      'octocat',
      'awesome-lists',
      'docs/tools.md',
      undefined,
      'feature-branch',
    );
    expect(fetchMock).toHaveBeenCalledWith(
      'https://raw.githubusercontent.com/octocat/awesome-lists/feature-branch/docs/tools.md',
      expect.objectContaining({ method: 'GET', redirect: 'follow' }),
    );
    expect(result.sourceType).toBe('github-markdown-blob');
    expect(result.sourceTitle).toBe('octocat/awesome-lists/docs/tools.md');
    expect(result.candidates[0]).toMatchObject({
      repositoryFullName: 'vitejs/vite',
      groupName: 'Feature Branch',
    });
  });

  it('forwards the blob ref to the API and percent-encodes the raw fallback URL', async () => {
    mocks.getRepositoryReadmeByPath.mockResolvedValueOnce('');
    fetchMock.mockResolvedValueOnce(
      new Response('## Guide\n- [Vite](https://github.com/vitejs/vite)\n', { status: 200 }),
    );

    const result = await fetchShareableListCandidates(
      'https://github.com/octocat/awesome-lists/blob/feature%20branch/docs/c%23-guide.md',
      'ghp_test',
    );

    expect(mocks.getRepositoryReadmeByPath).toHaveBeenCalledWith(
      'octocat',
      'awesome-lists',
      'docs/c#-guide.md',
      undefined,
      'feature branch',
    );
    expect(fetchMock).toHaveBeenCalledWith(
      'https://raw.githubusercontent.com/octocat/awesome-lists/feature%20branch/docs/c%23-guide.md',
      expect.objectContaining({ method: 'GET', redirect: 'follow' }),
    );
    expect(result.sourceType).toBe('github-markdown-blob');
    expect(result.candidates[0]).toMatchObject({
      repositoryFullName: 'vitejs/vite',
      groupName: 'Guide',
    });
  });

  it('rethrows abort errors from getRepositoryReadmeByPath without falling back to raw URL', async () => {
    const controller = new AbortController();
    const abortError = new DOMException('Aborted', 'AbortError');
    controller.abort();
    mocks.getRepositoryReadmeByPath.mockRejectedValueOnce(abortError);

    await expect(
      fetchShareableListCandidates(
        'https://github.com/octocat/awesome-lists/blob/feature-branch/docs/tools.md',
        'ghp_test',
        controller.signal,
      ),
    ).rejects.toBe(abortError);

    expect(fetchMock).not.toHaveBeenCalled();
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
