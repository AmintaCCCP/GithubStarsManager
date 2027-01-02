import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SHAREABLE_LIST_MAX_BLOB_REF_CANDIDATES,
  SHAREABLE_LIST_MAX_MARKDOWN_BYTES,
  ShareableListImportError,
  buildBlobRefPathCandidates,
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
      { throwOnError: true },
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
      { throwOnError: true },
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

  it('rejects oversized remote Markdown immediately when Content-Length exceeds the byte limit', async () => {
    let pulled = false;
    let canceled = false;
    let receivedSignal: AbortSignal | null | undefined;

    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulled = true;
          controller.enqueue(new Uint8Array(1024));
        },
        cancel() {
          canceled = true;
        },
      },
      { highWaterMark: 0 },
    );
    const getReaderSpy = vi.spyOn(stream, 'getReader');

    fetchMock.mockImplementationOnce(async (_input, init) => {
      receivedSignal = init?.signal;
      return new Response(stream, {
        status: 200,
        headers: {
          'content-length': String(SHAREABLE_LIST_MAX_MARKDOWN_BYTES + 1),
        },
      });
    });

    await expect(
      fetchShareableListCandidates('http://127.0.0.1:8080/huge.md', 'ghp_test'),
    ).rejects.toMatchObject({
      name: 'ShareableListImportError',
      code: 'response-too-large',
    });

    expect(getReaderSpy).not.toHaveBeenCalled();
    expect(pulled).toBe(false);
    expect(canceled).toBe(true);
    expect(receivedSignal?.aborted).toBe(true);
  });

  it('cancels and aborts streaming Markdown responses without Content-Length once the byte limit is exceeded', async () => {
    const chunkSize = 2 * 1024 * 1024; // 2 MiB per chunk -> exceeds 10 MiB on chunk 6
    const maxChunks = 100;
    let chunksPulled = 0;
    let canceled = false;
    let receivedSignal: AbortSignal | null | undefined;

    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksPulled += 1;
        if (chunksPulled > maxChunks) {
          controller.close();
          return;
        }
        controller.enqueue(new Uint8Array(chunkSize));
      },
      cancel() {
        canceled = true;
      },
    });

    fetchMock.mockImplementationOnce(async (_input, init) => {
      receivedSignal = init?.signal;
      return new Response(stream, { status: 200 });
    });

    await expect(
      fetchShareableListCandidates(
        'https://raw.githubusercontent.com/org/repo/main/huge.md',
        'ghp_test',
      ),
    ).rejects.toMatchObject({
      name: 'ShareableListImportError',
      code: 'response-too-large',
    });

    expect(chunksPulled).toBeLessThanOrEqual(7);
    expect(canceled).toBe(true);
    expect(receivedSignal?.aborted).toBe(true);
  });

  it('builds bounded ref/path disambiguation candidates for GitHub blob URLs', () => {
    expect(buildBlobRefPathCandidates('main', 'README.md')).toEqual([
      { ref: 'main', path: 'README.md' },
    ]);
    expect(buildBlobRefPathCandidates('feature', 'my-list/README.md')).toEqual([
      { ref: 'feature', path: 'my-list/README.md' },
      { ref: 'feature/my-list', path: 'README.md' },
    ]);
    expect(buildBlobRefPathCandidates('release', 'v2/docs/lists/awesome.md')).toEqual([
      { ref: 'release', path: 'v2/docs/lists/awesome.md' },
      { ref: 'release/v2', path: 'docs/lists/awesome.md' },
      { ref: 'release/v2/docs', path: 'lists/awesome.md' },
      { ref: 'release/v2/docs/lists', path: 'awesome.md' },
    ]);
    expect(buildBlobRefPathCandidates('a', 'b/c/d/e/f/g/h/list.md')).toHaveLength(
      SHAREABLE_LIST_MAX_BLOB_REF_CANDIDATES,
    );
  });

  it('disambiguates GitHub blob URLs with a slash in the branch name (feature/my-list)', async () => {
    mocks.getRepositoryReadmeByPath.mockImplementation(
      async (_owner, _repo, filePath, _sig, ref) => {
        if (ref === 'feature/my-list' && filePath === 'README.md') {
          return '## Slash Branch\n- [React](https://github.com/facebook/react)\n';
        }
        return '';
      },
    );

    const result = await fetchShareableListCandidates(
      'https://github.com/octocat/awesome-lists/blob/feature/my-list/README.md',
      'ghp_test',
    );

    expect(mocks.getRepositoryReadmeByPath).toHaveBeenNthCalledWith(
      1,
      'octocat',
      'awesome-lists',
      'my-list/README.md',
      undefined,
      'feature',
      { throwOnError: true },
    );
    expect(mocks.getRepositoryReadmeByPath).toHaveBeenNthCalledWith(
      2,
      'octocat',
      'awesome-lists',
      'README.md',
      undefined,
      'feature/my-list',
      { throwOnError: true },
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.sourceType).toBe('github-markdown-blob');
    expect(result.sourceTitle).toBe('octocat/awesome-lists/README.md');
    expect(result.candidates[0]).toMatchObject({
      repositoryFullName: 'facebook/react',
      groupName: 'Slash Branch',
    });
  });

  it('disambiguates multi-slash branch names (release/v2/docs) via API and falls back cleanly to raw URL', async () => {
    mocks.getRepositoryReadmeByPath.mockImplementation(
      async (_owner, _repo, filePath, _sig, ref) => {
        if (ref === 'release/v2/docs' && filePath === 'lists/awesome.md') {
          return '## Release V2\n- [Zustand](https://github.com/pmndrs/zustand)\n';
        }
        return '';
      },
    );

    const apiResult = await fetchShareableListCandidates(
      'https://github.com/octocat/awesome-lists/blob/release/v2/docs/lists/awesome.md',
      'ghp_test',
    );

    expect(mocks.getRepositoryReadmeByPath).toHaveBeenNthCalledWith(
      3,
      'octocat',
      'awesome-lists',
      'lists/awesome.md',
      undefined,
      'release/v2/docs',
      { throwOnError: true },
    );
    expect(apiResult.sourceTitle).toBe('octocat/awesome-lists/lists/awesome.md');
    expect(apiResult.candidates[0]).toMatchObject({
      repositoryFullName: 'pmndrs/zustand',
      groupName: 'Release V2',
    });

    // When API returns empty for all candidates, raw.githubusercontent.com fallback preserves literal slashes
    mocks.getRepositoryReadmeByPath.mockReset();
    mocks.getRepositoryReadmeByPath.mockResolvedValue('');
    fetchMock.mockResolvedValueOnce(
      new Response('## Release V2 Raw\n- [Zustand](https://github.com/pmndrs/zustand)\n', {
        status: 200,
      }),
    );

    const rawResult = await fetchShareableListCandidates(
      'https://github.com/octocat/awesome-lists/blob/release/v2/docs/lists/awesome.md',
      'ghp_test',
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://raw.githubusercontent.com/octocat/awesome-lists/release/v2/docs/lists/awesome.md',
      expect.objectContaining({ method: 'GET', redirect: 'follow' }),
    );
    expect(rawResult.sourceType).toBe('github-markdown-blob');
    expect(rawResult.candidates[0]).toMatchObject({
      repositoryFullName: 'pmndrs/zustand',
      groupName: 'Release V2 Raw',
    });
  });

  it('preserves single-segment main branch behavior without extra disambiguation requests', async () => {
    mocks.getRepositoryReadmeByPath.mockResolvedValueOnce(
      '## Main\n- [Vite](https://github.com/vitejs/vite)\n',
    );

    const result = await fetchShareableListCandidates(
      'https://github.com/octocat/awesome-lists/blob/main/docs/tools.md',
      'ghp_test',
    );

    expect(mocks.getRepositoryReadmeByPath).toHaveBeenCalledTimes(1);
    expect(mocks.getRepositoryReadmeByPath).toHaveBeenCalledWith(
      'octocat',
      'awesome-lists',
      'docs/tools.md',
      undefined,
      'main',
      { throwOnError: true },
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.sourceTitle).toBe('octocat/awesome-lists/docs/tools.md');
  });

  it('caps blob disambiguation attempts and throws fetch-failed when all candidates fail', async () => {
    mocks.getRepositoryReadmeByPath.mockResolvedValue('');
    fetchMock.mockResolvedValueOnce(new Response('Not Found', { status: 404 }));

    await expect(
      fetchShareableListCandidates(
        'https://github.com/octocat/awesome-lists/blob/a/b/c/d/e/f/g/h/list.md',
        'ghp_test',
      ),
    ).rejects.toMatchObject({
      name: 'ShareableListImportError',
      code: 'fetch-failed',
    });

    expect(mocks.getRepositoryReadmeByPath).toHaveBeenCalledTimes(
      SHAREABLE_LIST_MAX_BLOB_REF_CANDIDATES,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('enforces the response byte limit when blob URL falls back to raw.githubusercontent.com', async () => {
    mocks.getRepositoryReadmeByPath.mockResolvedValue('');
    fetchMock.mockResolvedValueOnce(
      new Response(new Uint8Array(16), {
        status: 200,
        headers: { 'content-length': String(SHAREABLE_LIST_MAX_MARKDOWN_BYTES + 1) },
      }),
    );

    await expect(
      fetchShareableListCandidates(
        'https://github.com/octocat/awesome-lists/blob/feature/my-list/README.md',
        'ghp_test',
      ),
    ).rejects.toMatchObject({
      name: 'ShareableListImportError',
      code: 'response-too-large',
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('aborts synchronously before cancel and does not hang when Content-Length exceeds limit and cancel() never resolves', async () => {
    const events: string[] = [];
    let receivedSignal: AbortSignal | null | undefined;

    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          controller.enqueue(new Uint8Array(1024));
        },
        cancel() {
          events.push('cancel');
          return new Promise<void>(() => {});
        },
      },
      { highWaterMark: 0 },
    );

    fetchMock.mockImplementationOnce(async (_input, init) => {
      receivedSignal = init?.signal;
      init?.signal?.addEventListener('abort', () => {
        events.push('abort');
      });
      return new Response(stream, {
        status: 200,
        headers: {
          'content-length': String(SHAREABLE_LIST_MAX_MARKDOWN_BYTES + 1),
        },
      });
    });

    await expect(
      fetchShareableListCandidates('http://127.0.0.1:8080/stuck-cancel-header.md', 'ghp_test'),
    ).rejects.toMatchObject({
      name: 'ShareableListImportError',
      code: 'response-too-large',
    });

    expect(receivedSignal?.aborted).toBe(true);
    expect(events).toEqual(['abort', 'cancel']);
  });

  it('aborts synchronously before cancel and does not hang when streaming body exceeds limit and cancel() never resolves', async () => {
    const chunkSize = 2 * 1024 * 1024;
    const events: string[] = [];
    let receivedSignal: AbortSignal | null | undefined;

    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(chunkSize));
      },
      cancel() {
        events.push('cancel');
        return new Promise<void>(() => {});
      },
    });

    fetchMock.mockImplementationOnce(async (_input, init) => {
      receivedSignal = init?.signal;
      init?.signal?.addEventListener('abort', () => {
        events.push('abort');
      });
      return new Response(stream, { status: 200 });
    });

    await expect(
      fetchShareableListCandidates('http://127.0.0.1:8080/stuck-cancel-stream.md', 'ghp_test'),
    ).rejects.toMatchObject({
      name: 'ShareableListImportError',
      code: 'response-too-large',
    });

    expect(receivedSignal?.aborted).toBe(true);
    expect(events).toEqual(['abort', 'cancel']);
  });

  it('rejects responses without a readable stream body without calling response.text()', async () => {
    const textSpy = vi.fn(async () => '## Huge\n- [Foo](https://github.com/foo/bar)\n');
    let receivedSignal: AbortSignal | null | undefined;

    fetchMock.mockImplementationOnce(async (_input, init) => {
      receivedSignal = init?.signal;
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        headers: new Headers(),
        body: null,
        text: textSpy,
      } as unknown as Response;
    });

    await expect(
      fetchShareableListCandidates('http://127.0.0.1:8080/no-stream.md', 'ghp_test'),
    ).rejects.toMatchObject({
      name: 'ShareableListImportError',
      code: 'fetch-failed',
    });

    expect(textSpy).not.toHaveBeenCalled();
    expect(receivedSignal?.aborted).toBe(true);
  });

  it.each([
    {
      label: '401 auth error',
      error: new Error('GitHub token is invalid or expired. Please check your token.'),
    },
    {
      label: '403 rate limit error',
      error: new Error('GitHub API rate limit exceeded. Resets at 2027-01-02'),
    },
    {
      label: '403 forbidden status error',
      error: Object.assign(new Error('GitHub API error: 403 Forbidden'), { status: 403 }),
    },
    {
      label: '429 rate limit status error',
      error: Object.assign(new Error('GitHub API error: 429 Too Many Requests'), { status: 429 }),
    },
    {
      label: 'network failure',
      error: new TypeError('Failed to fetch'),
    },
  ])('stops blob disambiguation immediately without raw fallback on $label', async ({ error }) => {
    mocks.getRepositoryReadmeByPath.mockRejectedValueOnce(error);

    await expect(
      fetchShareableListCandidates(
        'https://github.com/octocat/awesome-lists/blob/release/v2/docs/lists/awesome.md',
        'ghp_test',
      ),
    ).rejects.toBe(error);

    expect(mocks.getRepositoryReadmeByPath).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
