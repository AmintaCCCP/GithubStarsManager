import type { Repository } from '../types';
import { makeT } from '../i18n/useT';

export function buildDeterministicMatchReason(
  repo: Repository,
  query: string,
  language: string,
  extraTerms: readonly string[] = [],
): string {
  const t = makeT(language, 'search');
  const tokens = [
    ...query.toLowerCase().split(/\s+/).filter(Boolean),
    ...extraTerms.map((term) => term.toLowerCase()).filter(Boolean),
  ];

  const matchedFields: string[] = [];
  const hasToken = (text: string | null | undefined): boolean => {
    if (!text) return false;
    const lower = text.toLowerCase();
    return tokens.some((token) => lower.includes(token));
  };

  if (hasToken(repo.custom_alias)) matchedFields.push(t('aiSearchReasons.field-alias'));
  if (hasToken(repo.name) || hasToken(repo.full_name))
    matchedFields.push(t('aiSearchReasons.field-name'));
  if (hasToken(repo.custom_notes)) matchedFields.push(t('aiSearchReasons.field-notes'));
  if (
    hasToken(repo.ai_summary) ||
    hasToken(repo.custom_description) ||
    hasToken(repo.description)
  ) {
    matchedFields.push(t('aiSearchReasons.field-summary'));
  }
  const allTags = [...(repo.custom_tags ?? []), ...(repo.ai_tags ?? []), ...(repo.topics ?? [])];
  if (allTags.some((tag) => hasToken(tag))) {
    matchedFields.push(t('aiSearchReasons.field-tags'));
  }
  if (hasToken(repo.language)) {
    matchedFields.push(repo.language!);
  }

  if (matchedFields.length > 0) {
    return t('aiSearchReasons.matched-fields', {
      fields: matchedFields.slice(0, 2).join(' · '),
    });
  }

  return t('aiSearchReasons.semantic-match');
}

export function buildDeterministicMatchReasonsMap(
  repositories: readonly Repository[],
  query: string,
  language: string,
  extraTerms: readonly string[] = [],
): Record<number, string> {
  const reasons: Record<number, string> = {};
  for (const repo of repositories) {
    reasons[repo.id] = buildDeterministicMatchReason(repo, query, language, extraTerms);
  }
  return reasons;
}

export function buildDeterministicSearchOverview(
  query: string,
  repositories: readonly Repository[],
  language: string,
): string {
  const t = makeT(language, 'search');
  const topLanguages = [
    ...new Set(
      repositories.map((repo) => repo.language).filter((lang): lang is string => Boolean(lang)),
    ),
  ].slice(0, 2);

  if (topLanguages.length > 0) {
    return t('aiSearchReasons.overview-with-languages', {
      count: repositories.length,
      query: query.trim().slice(0, 24),
      languages: topLanguages.join(' / '),
    });
  }

  return t('aiSearchReasons.overview-basic', {
    count: repositories.length,
    query: query.trim().slice(0, 24),
  });
}
