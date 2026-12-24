import { resolvePromptTemplateLang } from '../../i18n/aiLanguage';
import type { AppLanguage } from '../../i18n/languages';
import type { Repository } from '../../types';
import type { ToolEvidence } from '../../types/repositoryChat';
import type { GitHubApiService } from '../githubApi';
import {
  META_ISSUES_TARGET,
  META_RELEASES_TARGET,
  buildIssuesEvidence,
  buildNoIssuesEvidence,
  buildNoReleasesEvidence,
  buildReleasesEvidence,
  hydrateIssueHitComments,
} from '../repositoryChatMetaSources';
import type { EvidenceToolbox } from './turnLifecycle';

export interface MetaSourceFetchContext {
  github: GitHubApiService;
  repository: Repository;
  owner: string;
  repo: string;
  language: AppLanguage;
  metaFetched: Set<string>;
  invokeTool: EvidenceToolbox['invokeTool'];
}

export type MetaSourceFetchResult =
  | { ok: true; evidences: ToolEvidence[] }
  | { ok: false; reason: 'already_fetched' }
  | {
      ok: false;
      reason: 'tool_failed';
      errorCode: 'budget_exhausted' | 'duplicate_action' | 'tool_error';
      message: string;
    };

const MAX_META_SOURCES_PER_TURN = 2;

export const fetchMetaReleases = async (
  ctx: MetaSourceFetchContext,
  round: number,
): Promise<MetaSourceFetchResult> => {
  if (
    ctx.metaFetched.has(META_RELEASES_TARGET) ||
    ctx.metaFetched.size >= MAX_META_SOURCES_PER_TURN
  ) {
    return { ok: false, reason: 'already_fetched' };
  }
  const zh = resolvePromptTemplateLang(ctx.language) === 'zh';
  ctx.metaFetched.add(META_RELEASES_TARGET);
  const result = await ctx.invokeTool(
    'read_releases',
    { source: 'releases', limit: 5 },
    zh
      ? '读取最近 5 个 Release 的说明与构建包'
      : 'Read the 5 most recent releases and build assets',
    'retrieval',
    round,
    zh
      ? '补充仓库元信息：发布历史、资产清单与平台标签。'
      : 'Supplement repository metadata: release history, assets, and platform tags.',
    async (signal) => await ctx.github.getRepositoryReleases(ctx.owner, ctx.repo, 1, 5, signal),
  );
  if (!result.ok) {
    if (result.errorCode === 'tool_error') ctx.metaFetched.delete(META_RELEASES_TARGET);
    return {
      ok: false,
      reason: 'tool_failed',
      errorCode: result.errorCode,
      message: result.message,
    };
  }
  const evidences =
    result.value.length > 0
      ? buildReleasesEvidence(ctx.repository, result.value)
      : [buildNoReleasesEvidence(ctx.repository, new Date())];
  return { ok: true, evidences };
};

export const fetchMetaIssues = async (
  ctx: MetaSourceFetchContext,
  keywords: string[],
  fallbackQuestion: string,
  round: number,
): Promise<MetaSourceFetchResult> => {
  if (
    ctx.metaFetched.has(META_ISSUES_TARGET) ||
    ctx.metaFetched.size >= MAX_META_SOURCES_PER_TURN
  ) {
    return { ok: false, reason: 'already_fetched' };
  }
  const zh = resolvePromptTemplateLang(ctx.language) === 'zh';
  ctx.metaFetched.add(META_ISSUES_TARGET);
  const result = await ctx.invokeTool(
    'search_issues',
    { source: 'issues', keywords },
    zh
      ? `搜索相关 Issue（关键词：${keywords.join(' ') || '问题原文'}）`
      : `Search related issues (keywords: ${keywords.join(' ') || 'question text'})`,
    'retrieval',
    round,
    zh
      ? '补充仓库元信息：已知问题与解决方案线索。'
      : 'Supplement repository metadata: known issues and resolution leads.',
    async (signal) => {
      const searchKeywords = keywords.length > 0 ? keywords : [fallbackQuestion.slice(0, 120)];
      const hits = await ctx.github.searchRepositoryIssues(ctx.owner, ctx.repo, searchKeywords, {
        signal,
      });
      return await hydrateIssueHitComments(ctx.github, ctx.owner, ctx.repo, hits, signal);
    },
  );
  if (!result.ok) {
    if (result.errorCode === 'tool_error') ctx.metaFetched.delete(META_ISSUES_TARGET);
    return {
      ok: false,
      reason: 'tool_failed',
      errorCode: result.errorCode,
      message: result.message,
    };
  }
  const evidences =
    result.value.length > 0
      ? buildIssuesEvidence(ctx.repository, result.value)
      : [buildNoIssuesEvidence(ctx.repository, keywords, new Date())];
  return { ok: true, evidences };
};
