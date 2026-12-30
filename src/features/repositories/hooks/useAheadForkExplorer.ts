import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { Repository } from '../../../types';
import { useAppStore } from '../../../store/useAppStore';
import { useT } from '../../../i18n/useT';
import { useAIConfigStatus } from '../../../hooks/useAIConfigStatus';
import { useOptionalDialog } from '../../../hooks/useDialog';
import { createGitHubApiService } from '../../../services/githubApiFactory';
import { isGitHubRateLimitError } from '../../../services/githubApi';
import { AIService, isAbortError } from '../../../services/aiService';
import {
  getCachedAheadForkSummary,
  setCachedAheadForkSummary,
} from '../../../services/aheadForkSummaryCache';
import {
  assessCommunityRelay,
  buildBaselineInfo,
  buildGitHubCompareUrl,
  buildGitRemoteAddCommand,
  filterAndSortAheadForks,
  filterEmptyShellForks,
  isRepositoryStaleOrArchived,
  parseAheadForkAISummary,
  resolveAheadForkCacheHeadKey,
  toAheadForkRepoSummary,
  toLocalStarredRepository,
  type AheadForkAISummary,
  type AheadForkExplorerPerspective,
  type AheadForkItem,
  type AheadForkRateLimitInfo,
  type AheadForkRepoSummary,
  type AheadForkSortBy,
  type AheadForkUpstreamContext,
} from '../application/aheadForkExplorer';

const FORKS_PER_PAGE = 50;
const COMPARE_CONCURRENCY = 4;
const BATCH_AI_TOP_COUNT = 5;

export interface AheadForkScanStats {
  stage: 'idle' | 'loading-context' | 'loading-forks' | 'comparing' | 'done' | 'error';
  rawForkCount: number;
  filteredEmptyCount: number;
  candidateCount: number;
  comparedCount: number;
  errorMessage: string | null;
  rateLimited?: boolean;
  rateLimitResetAt?: number | null;
}

export interface UseAheadForkExplorerOptions {
  repository: Repository | null;
  isOpen: boolean;
}

export interface UseAheadForkExplorerResult {
  baseRepo: AheadForkRepoSummary | null;
  upstreamContext: AheadForkUpstreamContext | null;
  isCurrentRepoFork: boolean;
  perspective: AheadForkExplorerPerspective;
  setPerspective: (next: AheadForkExplorerPerspective) => void;
  onlyAhead: boolean;
  setOnlyAhead: (next: boolean) => void;
  sortBy: AheadForkSortBy;
  setSortBy: (next: AheadForkSortBy) => void;
  forkFetchSort: 'stargazers' | 'newest';
  setForkFetchSort: (next: 'stargazers' | 'newest') => void;
  items: AheadForkItem[];
  allItemsCount: number;
  pausedCount: number;
  selectedForkId: number | null;
  setSelectedForkId: (id: number | null) => void;
  selectedItem: AheadForkItem | null;
  scanStats: AheadForkScanStats;
  rateLimit: AheadForkRateLimitInfo;
  baseHealth: { isArchived: boolean; isStale: boolean; monthsSincePush: number | null };
  hasGithubToken: boolean;
  aiConfigStatus: ReturnType<typeof useAIConfigStatus>;
  summariesByForkId: Record<number, AheadForkAISummary>;
  summarizingForkIds: Set<number>;
  summaryErrorsByForkId: Record<number, string>;
  isBatchSummarizing: boolean;
  batchProgress: { current: number; total: number };
  starringForkIds: Set<number>;
  isForkStarred: (repo: AheadForkRepoSummary) => boolean;
  refresh: () => void;
  resumeRemainingCompares: () => Promise<void>;
  retryCompareFork: (item: AheadForkItem) => Promise<void>;
  starFork: (item: AheadForkItem) => Promise<void>;
  generateSummaryForFork: (item: AheadForkItem, force?: boolean) => Promise<void>;
  batchSummarizeTopForks: () => Promise<void>;
  cancelBatchSummarize: () => void;
  copyForkUrl: (item: AheadForkItem) => Promise<boolean>;
  copyGitRemoteCommand: (item: AheadForkItem) => Promise<boolean>;
}

const LANGUAGE_OUTPUT_NAMES: Record<string, string> = {
  zh: 'Simplified Chinese (简体中文)',
  'zh-TW': 'Traditional Chinese (繁體中文)',
  en: 'English',
  ja: 'Japanese (日本語)',
  es: 'Spanish (Español)',
  'pt-BR': 'Brazilian Portuguese (Português do Brasil)',
  ru: 'Russian (Русский)',
  fr: 'French (Français)',
  de: 'German (Deutsch)',
  ko: 'Korean (한국어)',
  ar: 'Arabic (العربية)',
};

function getPromptLanguageLabel(lang: string): string {
  return LANGUAGE_OUTPUT_NAMES[lang] ?? 'English';
}

function splitOwnerRepo(fullName: string): [string, string] | null {
  const parts = fullName.split('/').filter(Boolean);
  if (parts.length !== 2) return null;
  return [parts[0], parts[1]];
}

function getDefaultPerspectiveForRepo(repo: Repository | null): AheadForkExplorerPerspective {
  return repo?.fork === false ? 'siblings' : 'vs-upstream';
}

function isCompareRateLimitError(error: unknown, snapshot: AheadForkRateLimitInfo | null): boolean {
  if (snapshot?.remaining === 0) return true;
  if (isGitHubRateLimitError(error)) return true;
  if (!(error instanceof Error)) return false;
  const status = (error as { status?: unknown }).status;
  const githubMessage = (error as { githubMessage?: unknown }).githubMessage;
  const combined = `${error.message} ${typeof githubMessage === 'string' ? githubMessage : ''}`;
  if (status === 403 && /rate limit|abuse/i.test(combined)) {
    return true;
  }
  return /secondary rate limit/i.test(combined);
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export function useAheadForkExplorer({
  repository,
  isOpen,
}: UseAheadForkExplorerOptions): UseAheadForkExplorerResult {
  const t = useT('repositories');
  const dialog = useOptionalDialog();
  const aiConfigStatus = useAIConfigStatus();
  const { githubToken, repositories, aiConfigs, activeAIConfig, language } = useAppStore(
    useShallow((state) => ({
      githubToken: state.githubToken,
      repositories: state.repositories,
      aiConfigs: state.aiConfigs,
      activeAIConfig: state.activeAIConfig,
      language: state.language,
    })),
  );

  const repositoryId = repository?.id ?? null;
  const [upstreamContext, setUpstreamContext] = useState<AheadForkUpstreamContext | null>(null);
  const [perspectiveState, setPerspectiveState] = useState<{
    repoId: number | null;
    value: AheadForkExplorerPerspective;
  }>(() => ({
    repoId: repositoryId,
    value: getDefaultPerspectiveForRepo(repository),
  }));
  const perspective: AheadForkExplorerPerspective =
    perspectiveState.repoId === repositoryId
      ? perspectiveState.value
      : getDefaultPerspectiveForRepo(repository);
  const [onlyAhead, setOnlyAhead] = useState<boolean>(true);
  const [sortBy, setSortBy] = useState<AheadForkSortBy>('ahead');
  const [forkFetchSortState, setForkFetchSortState] = useState<{
    repoId: number | null;
    value: 'stargazers' | 'newest';
  }>(() => ({
    repoId: repositoryId,
    value: 'stargazers',
  }));
  const forkFetchSort: 'stargazers' | 'newest' =
    forkFetchSortState.repoId === repositoryId ? forkFetchSortState.value : 'stargazers';
  const [rawItems, setRawItems] = useState<AheadForkItem[]>([]);
  const [selectedForkId, setSelectedForkId] = useState<number | null>(null);
  const [scanStats, setScanStats] = useState<AheadForkScanStats>({
    stage: 'idle',
    rawForkCount: 0,
    filteredEmptyCount: 0,
    candidateCount: 0,
    comparedCount: 0,
    errorMessage: null,
  });
  const [rateLimit, setRateLimit] = useState<AheadForkRateLimitInfo>({
    remaining: null,
    limit: null,
    resetAt: null,
  });
  const [summariesByForkId, setSummariesByForkId] = useState<Record<number, AheadForkAISummary>>(
    {},
  );
  const [summarizingForkIds, setSummarizingForkIds] = useState<Set<number>>(new Set());
  const [summaryErrorsByForkId, setSummaryErrorsByForkId] = useState<Record<number, string>>({});
  const [isBatchSummarizing, setIsBatchSummarizing] = useState(false);
  const [batchProgress, setBatchProgress] = useState({ current: 0, total: 0 });
  const [starringForkIds, setStarringForkIds] = useState<Set<number>>(new Set());
  const [refreshTick, setRefreshTick] = useState(0);

  const requestGenRef = useRef(0);
  const scanAbortRef = useRef<AbortController | null>(null);
  const retryControllersRef = useRef<Set<AbortController>>(new Set());
  const aiAbortRef = useRef<AbortController | null>(null);
  const batchActiveForkIdRef = useRef<number | null>(null);
  const singleAiControllersRef = useRef<Set<AbortController>>(new Set());
  const summaryLanguageRef = useRef(language);
  const rawItemsRef = useRef<AheadForkItem[]>(rawItems);
  rawItemsRef.current = rawItems;
  const isScanningRef = useRef(false);
  isScanningRef.current =
    scanStats.stage === 'loading-context' ||
    scanStats.stage === 'loading-forks' ||
    scanStats.stage === 'comparing';
  const scanContextRef = useRef<{
    effectiveBase: AheadForkRepoSummary;
    baseOwner: string;
    baseName: string;
    tagsBySha: Map<string, string>;
  } | null>(null);

  const abortActiveWork = useCallback(() => {
    requestGenRef.current += 1;
    scanAbortRef.current?.abort();
    scanAbortRef.current = null;
    for (const controller of retryControllersRef.current) {
      controller.abort();
    }
    retryControllersRef.current.clear();
    aiAbortRef.current?.abort();
    aiAbortRef.current = null;
    batchActiveForkIdRef.current = null;
    for (const controller of singleAiControllersRef.current) {
      controller.abort();
    }
    singleAiControllersRef.current.clear();
    setIsBatchSummarizing(false);
    setBatchProgress({ current: 0, total: 0 });
    setSummarizingForkIds(new Set());
  }, []);

  // Ensure all in-flight scan and AI requests are aborted on unmount
  useEffect(() => {
    return () => {
      abortActiveWork();
    };
  }, [abortActiveWork]);

  // Reset per-repository transient state when switching to a different repository
  useEffect(() => {
    if (repositoryId === null) return;
    setSelectedForkId(null);
    setSummariesByForkId({});
    setSummaryErrorsByForkId({});
    setRawItems([]);
    setUpstreamContext(null);
    scanContextRef.current = null;
  }, [repositoryId]);

  const isCurrentRepoFork = useMemo(() => {
    if (upstreamContext) {
      return Boolean(
        upstreamContext.currentRepo.fork && (upstreamContext.parent || upstreamContext.source),
      );
    }
    return Boolean(repository?.fork);
  }, [upstreamContext, repository?.fork]);

  // Base repository depends on whether current repo is a fork & active perspective
  const baseRepo = useMemo<AheadForkRepoSummary | null>(() => {
    if (!repository) return null;
    if (upstreamContext) {
      if (isCurrentRepoFork) {
        if (perspective === 'vs-upstream') {
          return upstreamContext.parent ?? upstreamContext.source ?? upstreamContext.currentRepo;
        }
        return upstreamContext.source ?? upstreamContext.parent ?? upstreamContext.currentRepo;
      }
      return upstreamContext.currentRepo;
    }
    return toAheadForkRepoSummary(repository);
  }, [repository, upstreamContext, isCurrentRepoFork, perspective]);

  const baseHealth = useMemo(() => {
    if (!baseRepo) return { isArchived: false, isStale: false, monthsSincePush: null };
    return isRepositoryStaleOrArchived(baseRepo);
  }, [baseRepo]);

  // Local starred lookup sets (active stars only)
  const { starredIdSet, starredFullNameSet } = useMemo(() => {
    const ids = new Set<number>();
    const names = new Set<string>();
    for (const repo of repositories) {
      if (repo.star_status && repo.star_status !== 'active') continue;
      ids.add(repo.id);
      if (repo.full_name) {
        names.add(repo.full_name.toLowerCase());
      }
    }
    return { starredIdSet: ids, starredFullNameSet: names };
  }, [repositories]);

  const isForkStarred = useCallback(
    (repo: AheadForkRepoSummary) =>
      starredIdSet.has(repo.id) || starredFullNameSet.has(repo.full_name.toLowerCase()),
    [starredIdSet, starredFullNameSet],
  );

  // Hydrate cached AI summaries whenever rawItems or language changes
  useEffect(() => {
    const languageChanged = summaryLanguageRef.current !== language;
    summaryLanguageRef.current = language;
    setSummariesByForkId((prev) => {
      let changed = languageChanged;
      const next = languageChanged ? {} : { ...prev };
      for (const item of rawItems) {
        if (item.compareStatus !== 'ready' || !item.headSha || !item.baseSha) continue;
        const cached = getCachedAheadForkSummary(item.headSha, item.baseSha, language);
        if (cached && next[item.id] !== cached) {
          next[item.id] = cached;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [rawItems, language]);

  // Main scan effect
  useEffect(() => {
    if (!isOpen || !repository) {
      abortActiveWork();
      return;
    }

    abortActiveWork();
    const generation = requestGenRef.current;
    const controller = new AbortController();
    scanAbortRef.current = controller;
    const isCurrent = () => !controller.signal.aborted && requestGenRef.current === generation;

    if (!githubToken) {
      setScanStats({
        stage: 'error',
        rawForkCount: 0,
        filteredEmptyCount: 0,
        candidateCount: 0,
        comparedCount: 0,
        errorMessage: t('aheadForkExplorer.missing-token'),
      });
      return;
    }

    const ownerRepo = splitOwnerRepo(repository.full_name);
    if (!ownerRepo) {
      setScanStats({
        stage: 'error',
        rawForkCount: 0,
        filteredEmptyCount: 0,
        candidateCount: 0,
        comparedCount: 0,
        errorMessage: t('aheadForkExplorer.invalid-repository'),
      });
      return;
    }

    const [repoOwner, repoName] = ownerRepo;
    const api = createGitHubApiService(githubToken);

    const runScan = async () => {
      setRawItems([]);
      setSelectedForkId(null);
      setSummaryErrorsByForkId({});
      setScanStats({
        stage: 'loading-context',
        rawForkCount: 0,
        filteredEmptyCount: 0,
        candidateCount: 0,
        comparedCount: 0,
        errorMessage: null,
      });

      try {
        // Fetch fresh repository details to detect parent/source upstream
        const { context, rateLimit: contextRate } = await api.getRepositoryWithUpstream(
          repoOwner,
          repoName,
          controller.signal,
        );
        if (!isCurrent()) return;
        setUpstreamContext(context);
        setRateLimit(contextRate);

        const repoIsFork = Boolean(context.currentRepo.fork && (context.parent || context.source));
        const effectivePerspective: AheadForkExplorerPerspective = repoIsFork
          ? perspective
          : 'siblings';
        const effectiveBase = repoIsFork
          ? effectivePerspective === 'vs-upstream'
            ? (context.parent ?? context.source ?? context.currentRepo)
            : (context.source ?? context.parent ?? context.currentRepo)
          : context.currentRepo;

        const baseOwnerRepo = splitOwnerRepo(effectiveBase.full_name);
        if (!baseOwnerRepo) {
          throw new Error(t('aheadForkExplorer.invalid-repository'));
        }
        const [baseOwner, baseName] = baseOwnerRepo;

        // Best-effort fetch tags for optional baseline tag enrichment (never fails scan)
        const tagsPromise = api
          .getRepositoryTags(baseOwner, baseName, 30, controller.signal)
          .catch(() => new Map<string, string>());

        if (repoIsFork && effectivePerspective === 'vs-upstream') {
          // Single direct compare: current fork vs its upstream parent
          const pendingItem: AheadForkItem = {
            id: context.currentRepo.id,
            repo: context.currentRepo,
            compareStatus: 'loading',
            aheadBy: 0,
            behindBy: 0,
            totalCommits: 0,
            headSha: '',
            baseSha: '',
            compareHtmlUrl: buildGitHubCompareUrl(
              baseOwner,
              baseName,
              effectiveBase.default_branch,
              context.currentRepo.owner.login,
              context.currentRepo.default_branch,
            ),
            baseline: null,
            commits: [],
            relay: { isRelay: false, reasons: [] },
          };
          setRawItems([pendingItem]);
          setSelectedForkId(context.currentRepo.id);
          setScanStats({
            stage: 'comparing',
            rawForkCount: 1,
            filteredEmptyCount: 0,
            candidateCount: 1,
            comparedCount: 0,
            errorMessage: null,
          });

          const [tagsBySha, compare] = await Promise.all([
            tagsPromise,
            api.compareRepositoryRefs(
              baseOwner,
              baseName,
              effectiveBase.default_branch,
              `${context.currentRepo.owner.login}:${context.currentRepo.default_branch}`,
              controller.signal,
            ),
          ]);
          if (!isCurrent()) return;

          setRateLimit(compare.rateLimit);
          const baseline = buildBaselineInfo(compare.mergeBaseCommit, compare.behindBy, tagsBySha);
          const relay = assessCommunityRelay(effectiveBase, {
            archived: context.currentRepo.archived,
            pushed_at: context.currentRepo.pushed_at,
            stargazers_count: context.currentRepo.stargazers_count,
            aheadBy: compare.aheadBy,
          });
          const readyItem: AheadForkItem = {
            ...pendingItem,
            compareStatus: 'ready',
            aheadBy: compare.aheadBy,
            behindBy: compare.behindBy,
            totalCommits: compare.totalCommits,
            headSha: resolveAheadForkCacheHeadKey({
              headSha: compare.headSha,
              aheadBy: compare.aheadBy,
              commitsCount: compare.commits.length,
              pushedAt: context.currentRepo.pushed_at,
              commitsTruncated: compare.commitsTruncated,
            }),
            baseSha: compare.baseSha,
            compareHtmlUrl: compare.htmlUrl || pendingItem.compareHtmlUrl,
            baseline,
            commits: compare.commits,
            relay,
          };
          setRawItems([readyItem]);
          setSelectedForkId(readyItem.id);
          setScanStats({
            stage: 'done',
            rawForkCount: 1,
            filteredEmptyCount: 0,
            candidateCount: 1,
            comparedCount: 1,
            errorMessage: null,
          });
          return;
        }

        // Stage 1: Fetch top 50 forks of effectiveBase
        setScanStats({
          stage: 'loading-forks',
          rawForkCount: 0,
          filteredEmptyCount: 0,
          candidateCount: 0,
          comparedCount: 0,
          errorMessage: null,
        });

        const [{ forks, rateLimit: forksRate }, tagsBySha] = await Promise.all([
          api.getRepositoryForksPage(
            baseOwner,
            baseName,
            { sort: forkFetchSort, perPage: FORKS_PER_PAGE, page: 1 },
            controller.signal,
          ),
          tagsPromise,
        ]);
        if (!isCurrent()) return;
        setRateLimit(forksRate);
        scanContextRef.current = {
          effectiveBase,
          baseOwner,
          baseName,
          tagsBySha,
        };

        // Exclude self when exploring sibling forks of upstream
        const eligibleForks = repoIsFork
          ? forks.filter((f) => f.id !== context.currentRepo.id)
          : forks;

        const { candidates, filteredEmptyCount } = filterEmptyShellForks(eligibleForks);

        if (candidates.length === 0) {
          setRawItems([]);
          setScanStats({
            stage: 'done',
            rawForkCount: eligibleForks.length,
            filteredEmptyCount,
            candidateCount: 0,
            comparedCount: 0,
            errorMessage: null,
          });
          return;
        }

        const initialItems: AheadForkItem[] = candidates.map((forkRepo) => ({
          id: forkRepo.id,
          repo: forkRepo,
          compareStatus: 'pending',
          aheadBy: 0,
          behindBy: 0,
          totalCommits: 0,
          headSha: '',
          baseSha: '',
          compareHtmlUrl: buildGitHubCompareUrl(
            baseOwner,
            baseName,
            effectiveBase.default_branch,
            forkRepo.owner.login,
            forkRepo.default_branch,
          ),
          baseline: null,
          commits: [],
          relay: { isRelay: false, reasons: [] },
        }));

        setRawItems(initialItems);
        setScanStats({
          stage: 'comparing',
          rawForkCount: eligibleForks.length,
          filteredEmptyCount,
          candidateCount: candidates.length,
          comparedCount: 0,
          errorMessage: null,
        });

        // Stage 2: Controlled concurrency Compare (limit = 4) with 403/429 rate-limit circuit breaker
        let nextIndex = 0;
        let completed = 0;
        let rateLimited = false;
        let rateLimitResetAt: number | null = null;
        const workerCount = Math.min(COMPARE_CONCURRENCY, initialItems.length);

        const runWorker = async () => {
          while (isCurrent() && !rateLimited) {
            const idx = nextIndex;
            nextIndex += 1;
            if (idx >= initialItems.length) break;

            const target = initialItems[idx];
            setRawItems((prev) =>
              prev.map((entry) =>
                entry.id === target.id ? { ...entry, compareStatus: 'loading' } : entry,
              ),
            );

            let didComplete = false;
            try {
              const compare = await api.compareRepositoryRefs(
                baseOwner,
                baseName,
                effectiveBase.default_branch,
                `${target.repo.owner.login}:${target.repo.default_branch}`,
                controller.signal,
              );
              if (!isCurrent()) return;

              setRateLimit(compare.rateLimit);
              if (compare.rateLimit.remaining === 0) {
                rateLimited = true;
                rateLimitResetAt = compare.rateLimit.resetAt;
              }
              const baseline = buildBaselineInfo(
                compare.mergeBaseCommit,
                compare.behindBy,
                tagsBySha,
              );
              const relay = assessCommunityRelay(effectiveBase, {
                archived: target.repo.archived,
                pushed_at: target.repo.pushed_at,
                stargazers_count: target.repo.stargazers_count,
                aheadBy: compare.aheadBy,
              });
              const cacheHeadKey = resolveAheadForkCacheHeadKey({
                headSha: compare.headSha,
                aheadBy: compare.aheadBy,
                commitsCount: compare.commits.length,
                pushedAt: target.repo.pushed_at,
                commitsTruncated: compare.commitsTruncated,
              });

              didComplete = true;
              setRawItems((prev) =>
                prev.map((entry) =>
                  entry.id === target.id
                    ? {
                        ...entry,
                        compareStatus: 'ready',
                        aheadBy: compare.aheadBy,
                        behindBy: compare.behindBy,
                        totalCommits: compare.totalCommits,
                        headSha: cacheHeadKey,
                        baseSha: compare.baseSha,
                        compareHtmlUrl: compare.htmlUrl || entry.compareHtmlUrl,
                        baseline,
                        commits: compare.commits,
                        relay,
                      }
                    : entry,
                ),
              );
            } catch (error) {
              if (!isCurrent()) return;
              const snapshot =
                typeof api.getRateLimitSnapshot === 'function' ? api.getRateLimitSnapshot() : null;
              if (snapshot) {
                setRateLimit(snapshot);
              }
              if (isAbortError(error)) {
                // Cancelling the global rate-limit wait aborts this request without aborting the scan.
                rateLimited = true;
                rateLimitResetAt = snapshot?.resetAt ?? rateLimitResetAt;
                setRawItems((prev) =>
                  prev.map((entry) =>
                    entry.id === target.id ? { ...entry, compareStatus: 'paused' } : entry,
                  ),
                );
                return;
              }
              if (isCompareRateLimitError(error, snapshot)) {
                rateLimited = true;
                if (snapshot?.resetAt) {
                  rateLimitResetAt = snapshot.resetAt;
                }
                const message = error instanceof Error ? error.message : String(error);
                setRawItems((prev) =>
                  prev.map((entry) =>
                    entry.id === target.id
                      ? { ...entry, compareStatus: 'paused', compareError: message }
                      : entry,
                  ),
                );
                return;
              }
              const message = error instanceof Error ? error.message : String(error);
              didComplete = true;
              setRawItems((prev) =>
                prev.map((entry) =>
                  entry.id === target.id
                    ? { ...entry, compareStatus: 'error', compareError: message }
                    : entry,
                ),
              );
            } finally {
              if (didComplete && isCurrent()) {
                completed += 1;
                setScanStats((prev) => ({
                  ...prev,
                  comparedCount: completed,
                }));
              }
            }
          }
        };

        await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
        if (!isCurrent()) return;

        if (rateLimited) {
          setRawItems((prev) =>
            prev.map((entry) =>
              entry.compareStatus === 'pending' ? { ...entry, compareStatus: 'paused' } : entry,
            ),
          );
        }

        setScanStats((prev) => ({
          ...prev,
          stage: 'done',
          comparedCount: rateLimited ? completed : candidates.length,
          rateLimited: Boolean(prev.rateLimited || rateLimited),
          rateLimitResetAt: rateLimitResetAt ?? prev.rateLimitResetAt ?? null,
        }));
      } catch (error) {
        if (isAbortError(error) || !isCurrent()) return;
        const message = error instanceof Error ? error.message : String(error);
        setScanStats((prev) => ({
          ...prev,
          stage: 'error',
          errorMessage: message,
        }));
      }
    };

    void runScan();

    return () => {
      controller.abort();
    };
  }, [
    isOpen,
    repository,
    githubToken,
    perspective,
    forkFetchSort,
    refreshTick,
    abortActiveWork,
    t,
  ]);

  const items = useMemo(
    () =>
      filterAndSortAheadForks(rawItems, {
        onlyAhead: isCurrentRepoFork && perspective === 'vs-upstream' ? false : onlyAhead,
        sortBy,
      }),
    [rawItems, onlyAhead, sortBy, isCurrentRepoFork, perspective],
  );

  // Auto-select first visible item if current selection is absent
  useEffect(() => {
    if (items.length === 0) {
      if (selectedForkId !== null) setSelectedForkId(null);
      return;
    }
    if (selectedForkId === null || !items.some((item) => item.id === selectedForkId)) {
      setSelectedForkId(items[0].id);
    }
  }, [items, selectedForkId]);

  const selectedItem = useMemo(
    () => items.find((item) => item.id === selectedForkId) ?? null,
    [items, selectedForkId],
  );

  const setPerspective = useCallback(
    (next: AheadForkExplorerPerspective) => {
      setPerspectiveState({
        repoId: repositoryId,
        value: next,
      });
    },
    [repositoryId],
  );

  const setForkFetchSort = useCallback(
    (next: 'stargazers' | 'newest') => {
      setForkFetchSortState({
        repoId: repositoryId,
        value: next,
      });
    },
    [repositoryId],
  );

  const refresh = useCallback(() => {
    setRefreshTick((prev) => prev + 1);
  }, []);

  const starFork = useCallback(
    async (item: AheadForkItem) => {
      if (!githubToken) {
        dialog?.toast(t('aheadForkExplorer.missing-token'), 'error');
        return;
      }
      if (isForkStarred(item.repo)) return;
      if (item.repo.archived) {
        dialog?.toast(t('useRepositoryCardActions.archived-repository-star-restricted'), 'error');
        return;
      }
      const ownerRepo = splitOwnerRepo(item.repo.full_name);
      if (!ownerRepo) return;

      setStarringForkIds((prev) => new Set(prev).add(item.id));
      try {
        const api = createGitHubApiService(githubToken);
        await api.starRepository(ownerRepo[0], ownerRepo[1]);
        const localRepo = toLocalStarredRepository({
          ...item.repo,
          stargazers_count: item.repo.stargazers_count + 1,
        });
        useAppStore.getState().addRepository(localRepo);
        setRawItems((prev) =>
          prev.map((entry) =>
            entry.id === item.id
              ? {
                  ...entry,
                  repo: {
                    ...entry.repo,
                    stargazers_count: entry.repo.stargazers_count + 1,
                  },
                }
              : entry,
          ),
        );
        dialog?.toast(t('aheadForkExplorer.star-success', { repo: item.repo.full_name }), 'info');
      } catch (error) {
        const message =
          error instanceof Error && error.message
            ? error.message
            : t('aheadForkExplorer.star-failed');
        dialog?.toast(message, 'error');
      } finally {
        setStarringForkIds((prev) => {
          const next = new Set(prev);
          next.delete(item.id);
          return next;
        });
      }
    },
    [dialog, githubToken, isForkStarred, t],
  );

  const buildAIService = useCallback((): AIService | null => {
    const activeConfig = aiConfigs.find((config) => config.id === activeAIConfig);
    if (
      !activeConfig ||
      activeConfig.apiKeyStatus === 'decrypt_failed' ||
      activeConfig.apiKeyStatus === 'empty' ||
      !activeConfig.baseUrl ||
      !activeConfig.apiKey ||
      !activeConfig.model
    ) {
      return null;
    }
    return new AIService(activeConfig, language);
  }, [aiConfigs, activeAIConfig, language]);

  const generateSummaryInternal = useCallback(
    async (item: AheadForkItem, force: boolean, signal?: AbortSignal): Promise<void> => {
      const generation = requestGenRef.current;
      const isActive = () => requestGenRef.current === generation && !signal?.aborted;
      if (!isActive() || item.compareStatus !== 'ready' || !baseRepo) return;

      if (!force && item.headSha && item.baseSha) {
        const cached = getCachedAheadForkSummary(item.headSha, item.baseSha, language);
        if (cached) {
          if (isActive()) {
            setSummariesByForkId((prev) => ({ ...prev, [item.id]: cached }));
          }
          return;
        }
      }

      const aiService = buildAIService();
      if (!aiService) {
        if (isActive()) {
          setSummaryErrorsByForkId((prev) => ({
            ...prev,
            [item.id]: t('aheadForkExplorer.ai-not-configured'),
          }));
        }
        return;
      }

      setSummarizingForkIds((prev) => new Set(prev).add(item.id));
      setSummaryErrorsByForkId((prev) => {
        if (!(item.id in prev)) return prev;
        const next = { ...prev };
        delete next[item.id];
        return next;
      });

      try {
        const commitLines = item.commits
          .slice(-40)
          .map((c) => `- ${c.shortSha} (${c.date.slice(0, 10) || 'n/a'}): ${c.firstLine}`)
          .join('\n');

        const promptLang = getPromptLanguageLabel(language);
        const system = [
          'You are a senior software engineer analyzing how a GitHub fork diverges from its base repository.',
          `Respond ONLY with valid JSON written in ${promptLang}.`,
          'Schema:',
          '{',
          '  "oneLiner": "1 concise sentence (<= 90 chars) positioning what this fork focuses on",',
          '  "coreFeatures": ["bullet point 1", "..."],',
          '  "bugFixesAndCompatibility": ["bullet point 1", "..."],',
          '  "dependencyAndArchitecture": ["bullet point 1", "..."]',
          '}',
          'Keep each array to at most 4 concise, high-signal bullets. Return [] for dimensions with no evidence in commits.',
        ].join('\n');

        const user = [
          `Base Repository: ${baseRepo.full_name} (default branch: ${baseRepo.default_branch})`,
          `Base Description: ${baseRepo.description || 'N/A'}`,
          `Fork Repository: ${item.repo.full_name} (stars: ${item.repo.stargazers_count}, pushed: ${item.repo.pushed_at})`,
          `Fork Description: ${item.repo.description || 'N/A'}`,
          `Divergence: +${item.aheadBy} ahead, -${item.behindBy} behind`,
          `Commits (${item.commits.length} shown):`,
          commitLines || '(No commit messages available)',
        ].join('\n');

        const result = await aiService.generateChatTextDetailed({
          system,
          user,
          temperature: 0.2,
          maxTokens: 900,
          signal,
          purpose: 'internal-json',
        });

        if (!isActive()) return;

        const parsed = parseAheadForkAISummary(result.text);
        if (!parsed) {
          throw new Error(t('aheadForkExplorer.ai-summary-parse-failed'));
        }

        if (item.headSha && item.baseSha) {
          setCachedAheadForkSummary(item.headSha, item.baseSha, language, parsed);
        }
        if (!isActive()) return;
        setSummariesByForkId((prev) => ({ ...prev, [item.id]: parsed }));
      } catch (error) {
        if (isAbortError(error) || !isActive()) return;
        const message =
          error instanceof Error && error.message
            ? error.message
            : t('aheadForkExplorer.ai-summary-failed');
        setSummaryErrorsByForkId((prev) => ({ ...prev, [item.id]: message }));
      } finally {
        if (isActive()) {
          setSummarizingForkIds((prev) => {
            const next = new Set(prev);
            next.delete(item.id);
            return next;
          });
        }
      }
    },
    [baseRepo, buildAIService, language, t],
  );

  const generateSummaryForFork = useCallback(
    async (item: AheadForkItem, force: boolean = false) => {
      const controller = new AbortController();
      singleAiControllersRef.current.add(controller);
      try {
        await generateSummaryInternal(item, force, controller.signal);
      } finally {
        singleAiControllersRef.current.delete(controller);
      }
    },
    [generateSummaryInternal],
  );

  const batchSummarizeTopForks = useCallback(async () => {
    if (isBatchSummarizing) return;
    if (!aiConfigStatus.isConfigured) {
      dialog?.toast(t('aheadForkExplorer.ai-not-configured'), 'error');
      return;
    }

    const targets = items
      .filter(
        (item) => item.compareStatus === 'ready' && item.aheadBy > 0 && !summariesByForkId[item.id],
      )
      .slice(0, BATCH_AI_TOP_COUNT);

    if (targets.length === 0) {
      dialog?.toast(t('aheadForkExplorer.batch-ai-nothing-to-summarize'), 'info');
      return;
    }

    aiAbortRef.current?.abort();
    const generation = requestGenRef.current;
    const controller = new AbortController();
    aiAbortRef.current = controller;

    setIsBatchSummarizing(true);
    setBatchProgress({ current: 0, total: targets.length });

    try {
      for (let i = 0; i < targets.length; i += 1) {
        if (controller.signal.aborted || requestGenRef.current !== generation) break;
        batchActiveForkIdRef.current = targets[i].id;
        await generateSummaryInternal(targets[i], false, controller.signal);
        batchActiveForkIdRef.current = null;
        if (controller.signal.aborted || requestGenRef.current !== generation) break;
        setBatchProgress({ current: i + 1, total: targets.length });
      }
    } finally {
      batchActiveForkIdRef.current = null;
      if (aiAbortRef.current === controller) {
        aiAbortRef.current = null;
      }
      if (requestGenRef.current === generation) {
        setIsBatchSummarizing(false);
      }
    }
  }, [
    aiConfigStatus.isConfigured,
    dialog,
    generateSummaryInternal,
    isBatchSummarizing,
    items,
    summariesByForkId,
    t,
  ]);

  const cancelBatchSummarize = useCallback(() => {
    const activeForkId = batchActiveForkIdRef.current;
    batchActiveForkIdRef.current = null;
    aiAbortRef.current?.abort();
    aiAbortRef.current = null;
    setIsBatchSummarizing(false);
    setBatchProgress({ current: 0, total: 0 });
    if (activeForkId !== null) {
      setSummarizingForkIds((prev) => {
        if (!prev.has(activeForkId)) return prev;
        const next = new Set(prev);
        next.delete(activeForkId);
        return next;
      });
    }
  }, []);

  const resumeRemainingCompares = useCallback(async () => {
    const ctx = scanContextRef.current;
    if (!ctx || !githubToken) return;
    const pausedItems = rawItemsRef.current.filter((entry) => entry.compareStatus === 'paused');
    if (pausedItems.length === 0) return;

    scanAbortRef.current?.abort();
    const generation = requestGenRef.current;
    const controller = new AbortController();
    scanAbortRef.current = controller;
    const isCurrent = () => !controller.signal.aborted && requestGenRef.current === generation;

    const api = createGitHubApiService(githubToken);
    setScanStats((prev) => ({
      ...prev,
      stage: 'comparing',
      rateLimited: false,
      rateLimitResetAt: null,
    }));

    let nextIndex = 0;
    let rateLimited = false;
    let rateLimitResetAt: number | null = null;
    const workerCount = Math.min(COMPARE_CONCURRENCY, pausedItems.length);

    const runWorker = async () => {
      while (isCurrent() && !rateLimited) {
        const idx = nextIndex;
        nextIndex += 1;
        if (idx >= pausedItems.length) break;

        const target = pausedItems[idx];
        setRawItems((prev) =>
          prev.map((entry) =>
            entry.id === target.id
              ? { ...entry, compareStatus: 'loading', compareError: undefined }
              : entry,
          ),
        );

        let didComplete = false;
        try {
          const compare = await api.compareRepositoryRefs(
            ctx.baseOwner,
            ctx.baseName,
            ctx.effectiveBase.default_branch,
            `${target.repo.owner.login}:${target.repo.default_branch}`,
            controller.signal,
          );
          if (!isCurrent()) return;

          setRateLimit(compare.rateLimit);
          if (compare.rateLimit.remaining === 0) {
            rateLimited = true;
            rateLimitResetAt = compare.rateLimit.resetAt;
          }
          const baseline = buildBaselineInfo(
            compare.mergeBaseCommit,
            compare.behindBy,
            ctx.tagsBySha,
          );
          const relay = assessCommunityRelay(ctx.effectiveBase, {
            archived: target.repo.archived,
            pushed_at: target.repo.pushed_at,
            stargazers_count: target.repo.stargazers_count,
            aheadBy: compare.aheadBy,
          });
          const cacheHeadKey = resolveAheadForkCacheHeadKey({
            headSha: compare.headSha,
            aheadBy: compare.aheadBy,
            commitsCount: compare.commits.length,
            pushedAt: target.repo.pushed_at,
            commitsTruncated: compare.commitsTruncated,
          });

          didComplete = true;
          setRawItems((prev) =>
            prev.map((entry) =>
              entry.id === target.id
                ? {
                    ...entry,
                    compareStatus: 'ready',
                    compareError: undefined,
                    aheadBy: compare.aheadBy,
                    behindBy: compare.behindBy,
                    totalCommits: compare.totalCommits,
                    headSha: cacheHeadKey,
                    baseSha: compare.baseSha,
                    compareHtmlUrl: compare.htmlUrl || entry.compareHtmlUrl,
                    baseline,
                    commits: compare.commits,
                    relay,
                  }
                : entry,
            ),
          );
        } catch (error) {
          if (!isCurrent()) return;
          const snapshot =
            typeof api.getRateLimitSnapshot === 'function' ? api.getRateLimitSnapshot() : null;
          if (snapshot) {
            setRateLimit(snapshot);
          }
          if (isAbortError(error)) {
            rateLimited = true;
            rateLimitResetAt = snapshot?.resetAt ?? rateLimitResetAt;
            setRawItems((prev) =>
              prev.map((entry) =>
                entry.id === target.id ? { ...entry, compareStatus: 'paused' } : entry,
              ),
            );
            return;
          }
          if (isCompareRateLimitError(error, snapshot)) {
            rateLimited = true;
            if (snapshot?.resetAt) {
              rateLimitResetAt = snapshot.resetAt;
            }
            const message = error instanceof Error ? error.message : String(error);
            setRawItems((prev) =>
              prev.map((entry) =>
                entry.id === target.id
                  ? { ...entry, compareStatus: 'paused', compareError: message }
                  : entry,
              ),
            );
            return;
          }
          const message = error instanceof Error ? error.message : String(error);
          didComplete = true;
          setRawItems((prev) =>
            prev.map((entry) =>
              entry.id === target.id
                ? { ...entry, compareStatus: 'error', compareError: message }
                : entry,
            ),
          );
        } finally {
          if (didComplete && isCurrent()) {
            setScanStats((prev) => ({
              ...prev,
              comparedCount: Math.min(prev.candidateCount, prev.comparedCount + 1),
            }));
          }
        }
      }
    };

    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
    if (!isCurrent()) return;

    if (rateLimited) {
      setRawItems((prev) =>
        prev.map((entry) =>
          entry.compareStatus === 'pending' ? { ...entry, compareStatus: 'paused' } : entry,
        ),
      );
    }

    setScanStats((prev) => ({
      ...prev,
      stage: 'done',
      rateLimited: Boolean(prev.rateLimited || rateLimited),
      rateLimitResetAt: rateLimitResetAt ?? prev.rateLimitResetAt ?? null,
    }));
  }, [githubToken]);

  const retryCompareFork = useCallback(
    async (item: AheadForkItem) => {
      const canRetryPending = item.compareStatus === 'pending' && !isScanningRef.current;
      if (item.compareStatus !== 'paused' && item.compareStatus !== 'error' && !canRetryPending) {
        return;
      }
      const ctx = scanContextRef.current;
      if (!ctx || !githubToken) return;

      const wasError = item.compareStatus === 'error';
      const wasUncompared = item.compareStatus === 'paused' || item.compareStatus === 'pending';
      const generation = requestGenRef.current;
      const controller = new AbortController();
      retryControllersRef.current.add(controller);
      const isCurrent = () => !controller.signal.aborted && requestGenRef.current === generation;

      setRawItems((prev) =>
        prev.map((entry) =>
          entry.id === item.id
            ? { ...entry, compareStatus: 'loading', compareError: undefined }
            : entry,
        ),
      );

      const api = createGitHubApiService(githubToken);
      try {
        const compare = await api.compareRepositoryRefs(
          ctx.baseOwner,
          ctx.baseName,
          ctx.effectiveBase.default_branch,
          `${item.repo.owner.login}:${item.repo.default_branch}`,
          controller.signal,
        );
        if (!isCurrent()) return;

        setRateLimit(compare.rateLimit);
        const baseline = buildBaselineInfo(
          compare.mergeBaseCommit,
          compare.behindBy,
          ctx.tagsBySha,
        );
        const relay = assessCommunityRelay(ctx.effectiveBase, {
          archived: item.repo.archived,
          pushed_at: item.repo.pushed_at,
          stargazers_count: item.repo.stargazers_count,
          aheadBy: compare.aheadBy,
        });
        const cacheHeadKey = resolveAheadForkCacheHeadKey({
          headSha: compare.headSha,
          aheadBy: compare.aheadBy,
          commitsCount: compare.commits.length,
          pushedAt: item.repo.pushed_at,
          commitsTruncated: compare.commitsTruncated,
        });

        setRawItems((prev) =>
          prev.map((entry) =>
            entry.id === item.id
              ? {
                  ...entry,
                  compareStatus: 'ready',
                  compareError: undefined,
                  aheadBy: compare.aheadBy,
                  behindBy: compare.behindBy,
                  totalCommits: compare.totalCommits,
                  headSha: cacheHeadKey,
                  baseSha: compare.baseSha,
                  compareHtmlUrl: compare.htmlUrl || entry.compareHtmlUrl,
                  baseline,
                  commits: compare.commits,
                  relay,
                }
              : entry,
          ),
        );

        const hitZeroRemaining = compare.rateLimit.remaining === 0;
        setScanStats((prev) => ({
          ...prev,
          comparedCount: wasUncompared
            ? Math.min(prev.candidateCount, prev.comparedCount + 1)
            : prev.comparedCount,
          ...(hitZeroRemaining
            ? { rateLimited: true, rateLimitResetAt: compare.rateLimit.resetAt }
            : {}),
        }));
      } catch (error) {
        if (!isCurrent()) return;
        const snapshot =
          typeof api.getRateLimitSnapshot === 'function' ? api.getRateLimitSnapshot() : null;
        if (snapshot) {
          setRateLimit(snapshot);
        }
        if (isAbortError(error) || isCompareRateLimitError(error, snapshot)) {
          setScanStats((prev) => ({
            ...prev,
            comparedCount: wasError ? Math.max(0, prev.comparedCount - 1) : prev.comparedCount,
            rateLimited: true,
            rateLimitResetAt: snapshot?.resetAt ?? prev.rateLimitResetAt,
          }));
          setRawItems((prev) =>
            prev.map((entry) =>
              entry.id === item.id
                ? {
                    ...entry,
                    compareStatus: 'paused',
                    compareError: error instanceof Error ? error.message : String(error),
                  }
                : entry,
            ),
          );
          return;
        }
        const message = error instanceof Error ? error.message : String(error);
        setRawItems((prev) =>
          prev.map((entry) =>
            entry.id === item.id
              ? { ...entry, compareStatus: 'error', compareError: message }
              : entry,
          ),
        );
        if (wasUncompared) {
          setScanStats((prev) => ({
            ...prev,
            comparedCount: Math.min(prev.candidateCount, prev.comparedCount + 1),
          }));
        }
      } finally {
        retryControllersRef.current.delete(controller);
      }
    },
    [githubToken],
  );

  const pausedCount = useMemo(
    () => rawItems.filter((entry) => entry.compareStatus === 'paused').length,
    [rawItems],
  );

  const copyForkUrl = useCallback(
    async (item: AheadForkItem): Promise<boolean> => {
      const ok = await copyTextToClipboard(item.repo.html_url);
      if (ok) {
        dialog?.toast(t('aheadForkExplorer.copied-url'), 'info');
      }
      return ok;
    },
    [dialog, t],
  );

  const copyGitRemoteCommand = useCallback(
    async (item: AheadForkItem): Promise<boolean> => {
      const cmd = buildGitRemoteAddCommand(item.repo.owner.login, item.repo.html_url);
      const ok = await copyTextToClipboard(cmd);
      if (ok) {
        dialog?.toast(t('aheadForkExplorer.copied-git-remote'), 'info');
      }
      return ok;
    },
    [dialog, t],
  );

  return {
    baseRepo,
    upstreamContext,
    isCurrentRepoFork,
    perspective,
    setPerspective,
    onlyAhead,
    setOnlyAhead,
    sortBy,
    setSortBy,
    forkFetchSort,
    setForkFetchSort,
    items,
    allItemsCount: rawItems.length,
    pausedCount,
    selectedForkId,
    setSelectedForkId,
    selectedItem,
    scanStats,
    rateLimit,
    baseHealth,
    hasGithubToken: Boolean(githubToken),
    aiConfigStatus,
    summariesByForkId,
    summarizingForkIds,
    summaryErrorsByForkId,
    isBatchSummarizing,
    batchProgress,
    starringForkIds,
    isForkStarred,
    refresh,
    resumeRemainingCompares,
    retryCompareFork,
    starFork,
    generateSummaryForFork,
    batchSummarizeTopForks,
    cancelBatchSummarize,
    copyForkUrl,
    copyGitRemoteCommand,
  };
}
