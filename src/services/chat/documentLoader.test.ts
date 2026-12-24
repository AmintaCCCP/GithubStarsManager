import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GitHubApiService } from '../githubApi';
import { createDocumentLoader } from './documentLoader';
import type { CachedDocument } from './retrieval';
import type { EvidenceToolbox } from './turnLifecycle';

const mockReadRepositoryFileWithCache = vi.fn();

vi.mock('./cache', () => ({
  readRepositoryFileWithCache: (...args: unknown[]) => mockReadRepositoryFileWithCache(...args),
}));

const makeInvokeTool = (): EvidenceToolbox['invokeTool'] =>
  vi.fn(async (_name, _params, _summary, _stage, _round, _detail, action) => {
    try {
      return { ok: true as const, value: await action(new AbortController().signal) };
    } catch (error) {
      return {
        ok: false as const,
        errorCode: 'tool_error' as const,
        message: (error as Error).message,
      };
    }
  });

describe('createDocumentLoader', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('loads and caches Markdown documents with headings and linked docs, and deduplicates concurrent loads', async () => {
    let releaseRead!: () => void;
    const readGate = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    mockReadRepositoryFileWithCache.mockImplementation(async () => {
      await readGate;
      return {
        path: 'README.md',
        content: '# Intro\n\nSee [Guide](docs/guide.md).\n\n## Usage\nRun it.',
      };
    });
    const invokeTool = makeInvokeTool();
    const documents = new Map<string, CachedDocument>();
    const readPaths = new Set<string>();
    const budgetedReadPaths = new Set<string>();
    const codeReadPaths = new Set<string>();

    const loadDocument = createDocumentLoader({
      github: {} as GitHubApiService,
      repoFullName: 'owner/demo',
      owner: 'owner',
      repo: 'demo',
      sourceRefSha: 'abc123456789',
      budget: { maxReadFiles: 4, maxCodeReads: 2 },
      documents,
      readPaths,
      budgetedReadPaths,
      codeReadPaths,
      documentationSet: new Set(['README.md', 'docs/guide.md']),
      invokeTool,
    });

    const firstPromise = loadDocument('README.md', 'documentation', 1, 'README.md', 'read doc');
    const secondPromise = loadDocument('README.md', 'documentation', 1, 'README.md', 'read doc');
    releaseRead();
    const [first, second] = await Promise.all([firstPromise, secondPromise]);

    expect(first).toBe(second);
    expect(first?.headings.map((heading) => heading.title)).toEqual(['Intro', 'Usage']);
    expect(first?.linkedDocumentationPaths).toEqual(['docs/guide.md']);
    expect(invokeTool).toHaveBeenCalledTimes(1);

    // Subsequent call returns cached entry without invoking tool again.
    const cached = await loadDocument('README.md', 'documentation', 2, 'README.md', 'read again');
    expect(cached).toBe(first);
    expect(invokeTool).toHaveBeenCalledTimes(1);
  });

  it('retries transient errors once and rolls back budget + notifies onReadFailure when reads fail', async () => {
    mockReadRepositoryFileWithCache
      .mockRejectedValueOnce(new Error('503 upstream temporary failure'))
      .mockResolvedValueOnce({ path: 'src/app.ts', content: 'export const x = 1;' })
      .mockRejectedValueOnce(new Error('404 Not Found'));

    const invokeTool = makeInvokeTool();
    const documents = new Map<string, CachedDocument>();
    const readPaths = new Set<string>();
    const budgetedReadPaths = new Set<string>();
    const codeReadPaths = new Set<string>();
    const onReadFailure = vi.fn();

    const loadDocument = createDocumentLoader({
      github: {} as GitHubApiService,
      repoFullName: 'owner/demo',
      owner: 'owner',
      repo: 'demo',
      sourceRefSha: 'abc123456789',
      budget: { maxReadFiles: 4, maxCodeReads: 2 },
      documents,
      readPaths,
      budgetedReadPaths,
      codeReadPaths,
      documentationSet: new Set(),
      invokeTool,
      onReadFailure,
    });

    const retried = await loadDocument('src/app.ts', 'code', 1, 'src/app.ts', 'read code');
    expect(retried?.content).toBe('export const x = 1;');
    expect(retried?.headings).toEqual([]);
    expect(codeReadPaths.has('src/app.ts')).toBe(true);

    const failed = await loadDocument('src/missing.ts', 'code', 1, 'src/missing.ts', 'read code');
    expect(failed).toBeNull();
    expect(readPaths.has('src/missing.ts')).toBe(false);
    expect(budgetedReadPaths.has('src/missing.ts')).toBe(false);
    expect(codeReadPaths.has('src/missing.ts')).toBe(false);
    expect(onReadFailure).toHaveBeenCalledWith('src/missing.ts');
  });

  it('enforces maxReadFiles and maxCodeReads budgets', async () => {
    const invokeTool = makeInvokeTool();
    const loadDocument = createDocumentLoader({
      github: {} as GitHubApiService,
      repoFullName: 'owner/demo',
      owner: 'owner',
      repo: 'demo',
      sourceRefSha: 'abc123456789',
      budget: { maxReadFiles: 1, maxCodeReads: 0 },
      documents: new Map(),
      readPaths: new Set(),
      budgetedReadPaths: new Set(['README.md']),
      codeReadPaths: new Set(),
      documentationSet: new Set(['docs/guide.md']),
      invokeTool,
    });

    expect(await loadDocument('docs/guide.md', 'documentation', 1, 'guide', 'detail')).toBeNull();
    expect(await loadDocument('src/index.ts', 'code', 1, 'index', 'detail')).toBeNull();
    expect(invokeTool).not.toHaveBeenCalled();
  });
});
