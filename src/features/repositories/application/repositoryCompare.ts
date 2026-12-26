import type { Release, Repository, RepositoryHealthSnapshot } from '../../../types';
import { NO_LICENSE_SENTINEL, normalizeLicense } from '../../../utils/licenseFilter';
import {
  deriveRepositoryHealthSnapshot,
  NO_RECENT_ACTIVITY_DAYS,
} from '../../../utils/repositoryHealth';

export const COMPARE_MIN_REPOS = 2;
export const COMPARE_MAX_REPOS = 5;

export interface CompareHealthFactTags {
  activity: 'active' | 'inactive' | 'unknown';
  license: 'declared' | 'missing';
  archive: 'archived' | 'active' | 'unknown';
}

export interface RepositoryCompareColumn {
  repo: Repository;
  alias: string | null;
  language: string | null;
  stars: number;
  forks: number;
  pushedAt: string | null;
  license: string | null;
  healthSnapshot: RepositoryHealthSnapshot;
  healthFacts: CompareHealthFactTags;
  aiSummary: string | null;
  description: string | null;
  notes: string | null;
}

export type CompareChatTurnKind = 'summary' | 'followup';
export type CompareChatTurnStatus = 'completed' | 'stopped' | 'error';

export interface CompareChatTurn {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  kind?: CompareChatTurnKind;
  status?: CompareChatTurnStatus;
  errorMessage?: string;
}

/**
 * Filters out failed assistant turns (and their immediately preceding user question)
 * as well as empty assistant turns so subsequent prompts and Markdown exports remain clean.
 */
export function filterValidCompareHistoryTurns(
  turns: readonly CompareChatTurn[],
): CompareChatTurn[] {
  const excludedIndexes = new Set<number>();
  for (let i = 0; i < turns.length; i += 1) {
    const turn = turns[i];
    if (!turn) continue;
    if (turn.role === 'assistant') {
      const isFailed = turn.status === 'error';
      const isEmpty = turn.content.trim().length === 0;
      if (isFailed || isEmpty) {
        excludedIndexes.add(i);
        const prev = i > 0 ? turns[i - 1] : undefined;
        if (prev?.role === 'user') {
          excludedIndexes.add(i - 1);
        }
      }
    }
  }
  return turns.filter(
    (turn, index) => !excludedIndexes.has(index) && turn.content.trim().length > 0,
  );
}

export function isCompareCountValid(count: number): boolean {
  return count >= COMPARE_MIN_REPOS && count <= COMPARE_MAX_REPOS;
}

export function buildRepositoryCompareColumns(
  repositories: readonly Repository[],
  releases: readonly Release[] = [],
  now: number = Date.now(),
): RepositoryCompareColumn[] {
  return repositories.slice(0, COMPARE_MAX_REPOS).map((repo) => {
    const healthSnapshot = deriveRepositoryHealthSnapshot(repo, releases, undefined, now);
    const normalizedLicense = normalizeLicense(repo.license);
    const license = normalizedLicense === NO_LICENSE_SENTINEL ? null : normalizedLicense;

    const activity: CompareHealthFactTags['activity'] =
      healthSnapshot.daysSinceLastPush === null
        ? 'unknown'
        : healthSnapshot.daysSinceLastPush < NO_RECENT_ACTIVITY_DAYS
          ? 'active'
          : 'inactive';

    const archive: CompareHealthFactTags['archive'] =
      healthSnapshot.archived === true
        ? 'archived'
        : healthSnapshot.archived === false
          ? 'active'
          : 'unknown';

    return {
      repo,
      alias: repo.custom_alias?.trim() || null,
      language: repo.language || null,
      stars: healthSnapshot.stars,
      forks: healthSnapshot.forks,
      pushedAt: healthSnapshot.pushedAt,
      license,
      healthSnapshot,
      healthFacts: {
        activity,
        license: license ? 'declared' : 'missing',
        archive,
      },
      aiSummary: repo.ai_summary?.trim() || null,
      description: repo.description?.trim() || null,
      notes: repo.custom_notes?.trim() || null,
    };
  });
}

/**
 * Builds structured context describing the compared repositories for AI selection summary & follow-up Q&A.
 */
export function buildComparePromptContext(
  columns: readonly RepositoryCompareColumn[],
  options?: { excludePersonalNotes?: boolean },
): string {
  const excludePersonalNotes = options?.excludePersonalNotes ?? false;
  return columns
    .map((col, idx) => {
      const lines = [
        `### ${idx + 1}. ${col.repo.full_name}`,
        col.alias ? `- Alias: ${col.alias}` : null,
        `- Language: ${col.language ?? 'Unknown'}`,
        `- Stars: ${col.stars} | Forks: ${col.forks}`,
        `- Last Pushed: ${col.pushedAt ?? 'Unknown'}`,
        `- License: ${col.license ?? 'None / Undeclared'}`,
        `- Objective Health Facts: activity=${col.healthFacts.activity}, license=${col.healthFacts.license}, archive=${col.healthFacts.archive}`,
        col.aiSummary ? `- AI Summary: ${col.aiSummary}` : null,
        col.description ? `- GitHub Description: ${col.description}` : null,
        !excludePersonalNotes && col.notes
          ? `- User Personal Notes:\n${col.notes.slice(0, 1000)}`
          : null,
      ].filter((line): line is string => Boolean(line));
      return lines.join('\n');
    })
    .join('\n\n');
}

export interface CompareMarkdownLabels {
  title: string;
  dimension: string;
  alias: string;
  language: string;
  starsForks: string;
  lastPushed: string;
  license: string;
  healthFacts: string;
  aiSummary: string;
  notes: string;
  aiConclusion: string;
  none: string;
  formatHealthFacts: (facts: CompareHealthFactTags) => string;
  formatDate: (iso: string | null) => string;
}

function escapeMarkdownCell(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

/**
 * Exports the side-by-side comparison matrix and any AI conclusions into a clean Markdown report.
 */
export function buildCompareMarkdownReport(
  columns: readonly RepositoryCompareColumn[],
  turns: readonly CompareChatTurn[],
  labels: CompareMarkdownLabels,
): string {
  const headerCells = [labels.dimension, ...columns.map((col) => `\`${col.repo.full_name}\``)];
  const separatorCells = headerCells.map(() => '---');

  const rows: string[][] = [
    [labels.alias, ...columns.map((col) => escapeMarkdownCell(col.alias || labels.none))],
    [labels.language, ...columns.map((col) => escapeMarkdownCell(col.language || labels.none))],
    [labels.starsForks, ...columns.map((col) => `${col.stars} / ${col.forks}`)],
    [
      labels.lastPushed,
      ...columns.map((col) => escapeMarkdownCell(labels.formatDate(col.pushedAt))),
    ],
    [labels.license, ...columns.map((col) => escapeMarkdownCell(col.license || labels.none))],
    [
      labels.healthFacts,
      ...columns.map((col) => escapeMarkdownCell(labels.formatHealthFacts(col.healthFacts))),
    ],
    [
      labels.aiSummary,
      ...columns.map((col) => escapeMarkdownCell(col.aiSummary || col.description || labels.none)),
    ],
    [
      labels.notes,
      ...columns.map((col) =>
        escapeMarkdownCell(col.notes ? col.notes.slice(0, 240) : labels.none),
      ),
    ],
  ];

  const lines: string[] = [
    `# ${labels.title} (${columns.length})`,
    '',
    `| ${headerCells.join(' | ')} |`,
    `| ${separatorCells.join(' | ')} |`,
    ...rows.map((row) => `| ${row.join(' | ')} |`),
  ];

  const validTurns = filterValidCompareHistoryTurns(turns);
  if (validTurns.length > 0) {
    lines.push('', `## ${labels.aiConclusion}`, '');
    for (const turn of validTurns) {
      if (turn.role === 'user') {
        lines.push(`**Q:** ${turn.content.trim()}`, '');
      } else {
        lines.push(turn.content.trim(), '');
      }
    }
  }

  return `${lines.join('\n').trim()}\n`;
}
