import type { RepositoryChatAgentBudget } from '../../types/repositoryChat';
import type { GitHubApiService } from '../githubApi';
import { readRepositoryFileWithCache } from './cache';
import {
  MARKDOWN_EVIDENCE_PATH,
  linkedDocumentationPaths,
  makeMarkdownHeadings,
  type CachedDocument,
  type RetrievalScope,
} from './retrieval';
import { isTransientAgentError } from './timeoutSignal';
import type { EvidenceToolbox } from './turnLifecycle';

export interface DocumentLoaderOptions {
  github: GitHubApiService;
  repoFullName: string;
  owner: string;
  repo: string;
  sourceRefSha: string;
  budget: Pick<RepositoryChatAgentBudget, 'maxReadFiles' | 'maxCodeReads'>;
  documents: Map<string, CachedDocument>;
  readPaths: Set<string>;
  budgetedReadPaths: Set<string>;
  codeReadPaths: Set<string>;
  documentationSet: Set<string>;
  invokeTool: EvidenceToolbox['invokeTool'];
  onReadFailure?: (path: string) => void;
}

export type DocumentLoader = (
  path: string,
  scope: RetrievalScope,
  round: number | undefined,
  summary: string,
  detail: string,
) => Promise<CachedDocument | null>;

export const createDocumentLoader = (opts: DocumentLoaderOptions): DocumentLoader => {
  const {
    github,
    repoFullName,
    owner,
    repo,
    sourceRefSha,
    budget,
    documents,
    readPaths,
    budgetedReadPaths,
    codeReadPaths,
    documentationSet,
    invokeTool,
    onReadFailure,
  } = opts;
  const readEvidenceFile = (path: string, signal: AbortSignal | undefined) =>
    readRepositoryFileWithCache(github, repoFullName, owner, repo, path, sourceRefSha, signal);
  const documentInFlight = new Map<string, Promise<CachedDocument | null>>();

  const loadDocumentUncached = async (
    path: string,
    scope: RetrievalScope,
    round: number | undefined,
    summary: string,
    detail: string,
  ): Promise<CachedDocument | null> => {
    if (budgetedReadPaths.size >= budget.maxReadFiles) return null;
    if (scope === 'code' && (budget.maxCodeReads <= 0 || codeReadPaths.size >= budget.maxCodeReads))
      return null;
    readPaths.add(path);
    budgetedReadPaths.add(path);
    if (scope === 'code') codeReadPaths.add(path);
    const fileResult = await invokeTool(
      'read_repo_file',
      { path, ref: sourceRefSha },
      summary,
      'retrieval',
      round,
      detail,
      async (signal) => {
        try {
          return await readEvidenceFile(path, signal);
        } catch (error) {
          if (!isTransientAgentError(error)) throw error;
          return await readEvidenceFile(path, signal);
        }
      },
    );
    if (!fileResult.ok) {
      readPaths.delete(path);
      budgetedReadPaths.delete(path);
      if (scope === 'code') codeReadPaths.delete(path);
      onReadFailure?.(path);
      return null;
    }
    const isMarkdown = MARKDOWN_EVIDENCE_PATH.test(path);
    const document: CachedDocument = {
      path: fileResult.value.path,
      content: fileResult.value.content,
      headings: isMarkdown ? makeMarkdownHeadings(fileResult.value.content) : [],
      linkedDocumentationPaths: isMarkdown
        ? linkedDocumentationPaths(fileResult.value.content, path, documentationSet)
        : [],
    };
    documents.set(path, document);
    return document;
  };

  return async (path, scope, round, summary, detail) => {
    const cached = documents.get(path);
    if (cached) return cached;
    const inFlight = documentInFlight.get(path);
    if (inFlight) return inFlight;
    const promise = loadDocumentUncached(path, scope, round, summary, detail);
    documentInFlight.set(path, promise);
    try {
      return await promise;
    } finally {
      documentInFlight.delete(path);
    }
  };
};
