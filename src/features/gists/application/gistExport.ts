import type { Gist, GistFile } from '../../../types';
import { getGistTitle, isLocalGist } from '../../../utils/gistUtils';

export type GistExportFormat = 'markdown' | 'json';

export interface GistExportPayload {
  content: string;
  mimeType: string;
  filename: string;
}

export interface BuildGistsExportOptions {
  customTagsMap: Record<string, string[]>;
  folderPathsByGistId?: Record<string, string>;
  failedFilesByGistId?: Record<string, string[]>;
  formatMissingNotice: (rawUrl: string) => string;
  timestamp?: string;
}

/**
 * Returns true if a Gist file lacks complete content locally (either content is
 * missing from the list API response or the detail API marked it as truncated).
 */
export function isGistFileContentMissing(file: GistFile): boolean {
  return file.content === undefined || file.truncated === true;
}

/**
 * Returns true if any file in the Gist needs on-demand content hydration.
 */
export function gistNeedsContentHydration(gist: Gist): boolean {
  return Object.values(gist.files || {}).some(isGistFileContentMissing);
}

/**
 * Computes a Markdown backtick fence that is strictly longer than any run of
 * consecutive backticks inside `body` so exported code blocks never break.
 */
function buildCodeFence(body: string): string {
  const matches = body.match(/`+/g);
  let longest = 0;
  for (const run of matches ?? []) {
    if (run.length > longest) longest = run.length;
  }
  return '`'.repeat(Math.max(3, longest + 1));
}

/**
 * Serializes a list of Gists into Markdown or JSON export payload, explicitly
 * marking any files whose content could not be fetched.
 */
export function buildGistsExportPayload(
  targets: Gist[],
  format: GistExportFormat,
  options: BuildGistsExportOptions,
): GistExportPayload {
  const timestamp = options.timestamp ?? new Date().toISOString().slice(0, 10);
  const failedMap = options.failedFilesByGistId ?? {};

  if (format === 'json') {
    const serialized = targets.map((g) => {
      const failedSet = new Set(failedMap[g.id] ?? []);
      const filesWithStatus: Record<
        string,
        GistFile & { content_missing?: boolean; content_fetch_failed?: boolean }
      > = Object.fromEntries(
        Object.entries(g.files || {}).map(
          ([key, file]): [
            string,
            GistFile & { content_missing?: boolean; content_fetch_failed?: boolean },
          ] => {
            const missing = isGistFileContentMissing(file);
            const failed = failedSet.has(file.filename) || failedSet.has(key);
            return [
              key,
              missing || failed
                ? {
                    ...file,
                    content_missing: missing,
                    ...(failed ? { content_fetch_failed: true } : {}),
                  }
                : file,
            ];
          },
        ),
      );

      const folderPath = options.folderPathsByGistId?.[g.id];
      return {
        id: g.id,
        title: getGistTitle(g),
        description: g.description,
        storage_scope: isLocalGist(g) ? 'local' : 'github',
        ...(folderPath ? { folder_path: folderPath } : {}),
        html_url: g.html_url,
        public: g.public,
        owner: g.owner?.login ?? null,
        created_at: g.created_at,
        updated_at: g.updated_at,
        tags: options.customTagsMap[g.id] ?? [],
        ...(failedSet.size > 0 ? { content_fetch_failed_files: Array.from(failedSet) } : {}),
        files: filesWithStatus,
      };
    });

    return {
      content: JSON.stringify(serialized, null, 2),
      mimeType: 'application/json;charset=utf-8',
      filename: `gists-export-${timestamp}.json`,
    };
  }

  const blocks = targets.map((g) => {
    const title = getGistTitle(g);
    const failedSet = new Set(failedMap[g.id] ?? []);
    const filesMd = Object.entries(g.files || {})
      .map(([key, file]) => {
        const lang = (file.language || '').toLowerCase();
        const isIncomplete = isGistFileContentMissing(file);
        const isFailed = failedSet.has(file.filename) || failedSet.has(key);
        const fallbackUrl = file.raw_url ?? g.html_url;
        const notice = isIncomplete || isFailed ? options.formatMissingNotice(fallbackUrl) : '';
        const body = isIncomplete
          ? file.content
            ? `${file.content}\n\n${notice}`
            : notice
          : isFailed
            ? `${file.content ?? ''}\n\n${notice}`
            : (file.content ?? '');
        const fence = buildCodeFence(body);
        return `### ${file.filename}\n\n${fence}${lang}\n${body}\n${fence}`;
      })
      .join('\n\n');
    const folderPath = options.folderPathsByGistId?.[g.id];
    const metaLines = [
      ...(isLocalGist(g) ? ['- Scope: Local Offline'] : [`- URL: ${g.html_url}`]),
      ...(folderPath ? [`- Folder: ${folderPath}`] : []),
      `- Updated: ${g.updated_at}`,
    ];
    return `## ${title}\n\n${metaLines.join('\n')}\n\n${filesMd}`;
  });

  return {
    content: `# Gists Export (${targets.length})\n\n${blocks.join('\n\n---\n\n')}\n`,
    mimeType: 'text/markdown;charset=utf-8',
    filename: `gists-export-${timestamp}.md`,
  };
}
