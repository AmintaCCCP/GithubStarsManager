import type { Repository } from '../../types';
import type {
  MigrationExportOptions,
  MigrationExportProvider,
  MigrationExportResult,
} from '../../plugins/migrationProviders';

const UTF8_BOM = '\uFEFF';

const CSV_FORMULA_PREFIX_RE = /^\s*[=+\-@\t\r]/;

function escapeCsvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  const str = String(value);
  const safeStr = typeof value === 'string' && CSV_FORMULA_PREFIX_RE.test(str) ? `'${str}` : str;
  if (/[",\r\n]/.test(safeStr)) {
    return `"${safeStr.replace(/"/g, '""')}"`;
  }
  return safeStr;
}

function escapeMarkdownCell(value: string | null | undefined): string {
  if (!value) return '';
  return value.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

function formatDateStamp(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * RFC 4180 compliant CSV exporter with UTF-8 BOM for seamless Excel compatibility.
 */
export const csvExportProvider: MigrationExportProvider = {
  id: 'builtin-csv',
  name: 'CSV (RFC 4180)',
  extension: '.csv',
  mimeType: 'text/csv;charset=utf-8',
  exportRepositories(
    repositories: readonly Repository[],
    options: MigrationExportOptions = {},
  ): MigrationExportResult {
    const includeTags = options.includeTags ?? true;
    const includeNotes = options.includeNotes ?? true;
    const includeAiSummary = options.includeAiSummary ?? true;

    const headers = [
      'full_name',
      'html_url',
      'description',
      'language',
      'stargazers_count',
      'custom_category',
      ...(includeTags ? ['ai_tags'] : []),
      ...(includeNotes ? ['custom_description'] : []),
      ...(includeAiSummary ? ['ai_summary'] : []),
      'starred_at',
      'pushed_at',
    ];

    const lines: string[] = [headers.join(',')];
    for (const repo of repositories) {
      const category = repo.custom_category || '';
      const row = [
        escapeCsvCell(repo.full_name),
        escapeCsvCell(repo.html_url),
        escapeCsvCell(repo.description ?? ''),
        escapeCsvCell(repo.language ?? ''),
        escapeCsvCell(repo.stargazers_count),
        escapeCsvCell(category),
        ...(includeTags ? [escapeCsvCell((repo.ai_tags ?? []).join('; '))] : []),
        ...(includeNotes ? [escapeCsvCell(repo.custom_description ?? '')] : []),
        ...(includeAiSummary ? [escapeCsvCell(repo.ai_summary ?? '')] : []),
        escapeCsvCell(repo.starred_at ?? ''),
        escapeCsvCell(repo.pushed_at ?? ''),
      ];
      lines.push(row.join(','));
    }

    return {
      content: `${UTF8_BOM}${lines.join('\r\n')}\r\n`,
      fileName: `github-stars-${formatDateStamp()}.csv`,
      mimeType: this.mimeType,
    };
  },
};

/**
 * Native Markdown exporter supporting both GFM Table and Category-Grouped Awesome layouts.
 */
export const markdownExportProvider: MigrationExportProvider = {
  id: 'builtin-markdown',
  name: 'Markdown',
  extension: '.md',
  mimeType: 'text/markdown;charset=utf-8',
  exportRepositories(
    repositories: readonly Repository[],
    options: MigrationExportOptions = {},
  ): MigrationExportResult {
    const layout = options.markdownLayout ?? 'grouped';
    const includeTags = options.includeTags ?? true;
    const includeNotes = options.includeNotes ?? true;
    const includeAiSummary = options.includeAiSummary ?? true;

    if (layout === 'table') {
      const headerCols = [
        'Repository',
        'Category',
        'Language',
        'Stars',
        ...(includeTags ? ['Tags'] : []),
        'Description',
      ];
      const dividerCols = headerCols.map(() => '---');
      const rows = [
        `# GitHub Stars (${repositories.length})`,
        '',
        `| ${headerCols.join(' | ')} |`,
        `| ${dividerCols.join(' | ')} |`,
      ];

      for (const repo of repositories) {
        const category = repo.custom_category || '';
        const descParts = [
          repo.description,
          includeNotes && repo.custom_description ? repo.custom_description : null,
          includeAiSummary && repo.ai_summary ? repo.ai_summary : null,
        ].filter(Boolean);
        const cells = [
          `[${escapeMarkdownCell(repo.full_name)}](${repo.html_url})`,
          escapeMarkdownCell(category),
          escapeMarkdownCell(repo.language ?? ''),
          String(repo.stargazers_count ?? 0),
          ...(includeTags ? [escapeMarkdownCell((repo.ai_tags ?? []).join(', '))] : []),
          escapeMarkdownCell(descParts.join(' — ')),
        ];
        rows.push(`| ${cells.join(' | ')} |`);
      }

      return {
        content: `${rows.join('\n')}\n`,
        fileName: `github-stars-table-${formatDateStamp()}.md`,
        mimeType: this.mimeType,
      };
    }

    // Category-grouped Awesome-style layout
    const grouped = new Map<string, Repository[]>();
    for (const repo of repositories) {
      const groupName = repo.custom_category || 'Uncategorized';
      const bucket = grouped.get(groupName);
      if (bucket) {
        bucket.push(repo);
      } else {
        grouped.set(groupName, [repo]);
      }
    }

    const sortedGroups = Array.from(grouped.entries()).sort(([a], [b]) => {
      if (a === 'Uncategorized') return 1;
      if (b === 'Uncategorized') return -1;
      return a.localeCompare(b);
    });

    const lines: string[] = [`# GitHub Stars (${repositories.length})`, ''];
    for (const [groupName, repos] of sortedGroups) {
      lines.push(`## ${groupName} (${repos.length})`, '');
      for (const repo of repos) {
        const desc =
          repo.description?.trim() || (includeAiSummary ? repo.ai_summary?.trim() : '') || '';
        const tagsSuffix =
          includeTags && repo.ai_tags && repo.ai_tags.length > 0
            ? ` \`${repo.ai_tags.join('` `')}\``
            : '';
        const noteSuffix =
          includeNotes && repo.custom_description?.trim()
            ? ` — ${repo.custom_description.trim().replace(/\r?\n/g, ' ')}`
            : '';
        const mainDesc = desc ? ` - ${desc.replace(/\r?\n/g, ' ')}` : '';
        lines.push(`- [${repo.full_name}](${repo.html_url})${mainDesc}${noteSuffix}${tagsSuffix}`);
      }
      lines.push('');
    }

    return {
      content: lines.join('\n'),
      fileName: `github-stars-grouped-${formatDateStamp()}.md`,
      mimeType: this.mimeType,
    };
  },
};

export const BUILTIN_EXPORT_PROVIDERS: readonly MigrationExportProvider[] = [
  csvExportProvider,
  markdownExportProvider,
];
