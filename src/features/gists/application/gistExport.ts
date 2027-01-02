import type { Gist, GistFile } from '../../../types';
import { getGistTitle, isLocalGist } from '../../../utils/gistUtils';
import { convertTemplateToRaycastSnippet, convertTemplateToVSCodeSnippet } from './gistTemplate';

export type GistExportFormat = 'markdown' | 'json' | 'vscode-snippets' | 'raycast-snippets';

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

const VSCODE_SCOPE_BY_EXT: Record<string, string> = {
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  tsx: 'typescriptreact',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'javascriptreact',
  py: 'python',
  sh: 'shellscript',
  bash: 'shellscript',
  zsh: 'shellscript',
  fish: 'shellscript',
  ps1: 'powershell',
  json: 'json',
  jsonc: 'jsonc',
  yml: 'yaml',
  yaml: 'yaml',
  toml: 'toml',
  md: 'markdown',
  markdown: 'markdown',
  html: 'html',
  htm: 'html',
  css: 'css',
  scss: 'scss',
  less: 'less',
  sql: 'sql',
  go: 'go',
  rs: 'rust',
  java: 'java',
  kt: 'kotlin',
  swift: 'swift',
  rb: 'ruby',
  php: 'php',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  cc: 'cpp',
  hpp: 'cpp',
  cs: 'csharp',
  xml: 'xml',
  svg: 'xml',
  dockerfile: 'dockerfile',
  tf: 'terraform',
  lua: 'lua',
  r: 'r',
  dart: 'dart',
  vue: 'vue',
  svelte: 'svelte',
  graphql: 'graphql',
  gql: 'graphql',
};

const VSCODE_SCOPE_BY_LANGUAGE: Record<string, string> = {
  typescript: 'typescript',
  javascript: 'javascript',
  python: 'python',
  shell: 'shellscript',
  bash: 'shellscript',
  powershell: 'powershell',
  json: 'json',
  yaml: 'yaml',
  markdown: 'markdown',
  html: 'html',
  css: 'css',
  scss: 'scss',
  sql: 'sql',
  go: 'go',
  rust: 'rust',
  java: 'java',
  kotlin: 'kotlin',
  swift: 'swift',
  ruby: 'ruby',
  php: 'php',
  c: 'c',
  'c++': 'cpp',
  'c#': 'csharp',
  xml: 'xml',
  dockerfile: 'dockerfile',
  lua: 'lua',
  dart: 'dart',
  vue: 'vue',
  svelte: 'svelte',
  graphql: 'graphql',
  toml: 'toml',
};

/**
 * Infers a VS Code / Cursor snippet `scope` identifier from a Gist file's
 * filename extension or GitHub language field.
 */
export function inferVSCodeSnippetScope(filename: string, language?: string | null): string {
  const lowerFilename = filename.trim().toLowerCase();
  const baseName = lowerFilename.split('/').pop() ?? lowerFilename;
  if (baseName === 'dockerfile' || baseName.startsWith('dockerfile.')) {
    return 'dockerfile';
  }
  const dotIndex = baseName.lastIndexOf('.');
  if (dotIndex > 0 && dotIndex < baseName.length - 1) {
    const ext = baseName.slice(dotIndex + 1);
    if (Object.hasOwn(VSCODE_SCOPE_BY_EXT, ext)) {
      return VSCODE_SCOPE_BY_EXT[ext];
    }
  }
  if (language) {
    const normalizedLang = language.trim().toLowerCase();
    if (Object.hasOwn(VSCODE_SCOPE_BY_LANGUAGE, normalizedLang)) {
      return VSCODE_SCOPE_BY_LANGUAGE[normalizedLang];
    }
  }
  return '';
}

function slugifySnippetToken(raw: string, fallback: string): string {
  const withoutExt = raw.replace(/\.[^.\s]+$/, '');
  const slug = withoutExt
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return slug || fallback;
}

function ensureUniqueKey(base: string, used: Set<string>): string {
  if (!used.has(base)) {
    used.add(base);
    return base;
  }
  let suffix = 2;
  while (used.has(`${base}-${suffix}`)) {
    suffix += 1;
  }
  const unique = `${base}-${suffix}`;
  used.add(unique);
  return unique;
}

function resolveSnippetBodyContent(
  gist: Gist,
  key: string,
  file: GistFile,
  failedSet: Set<string>,
  formatMissingNotice: (rawUrl: string) => string,
): string {
  const isIncomplete = isGistFileContentMissing(file);
  const isFailed = failedSet.has(file.filename) || failedSet.has(key);
  if (!isIncomplete && !isFailed) {
    return file.content ?? '';
  }
  const fallbackUrl = file.raw_url ?? gist.html_url;
  const notice = formatMissingNotice(fallbackUrl);
  if (isIncomplete) {
    return file.content ? `${file.content}\n\n${notice}` : notice;
  }
  return file.content ? `${file.content}\n\n${notice}` : notice;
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

  if (format === 'vscode-snippets') {
    const snippets: Record<
      string,
      { scope?: string; prefix: string; body: string[]; description: string }
    > = {};
    const usedNames = new Set<string>();
    const usedPrefixes = new Set<string>();

    for (const gist of targets) {
      const title = getGistTitle(gist);
      const failedSet = new Set(failedMap[gist.id] ?? []);
      const fileEntries = Object.entries(gist.files || {});
      const isMultiFile = fileEntries.length > 1;

      for (const [key, file] of fileEntries) {
        const rawBody = resolveSnippetBodyContent(
          gist,
          key,
          file,
          failedSet,
          options.formatMissingNotice,
        );
        const converted = convertTemplateToVSCodeSnippet(rawBody);
        const bodyLines = converted.replace(/\r\n/g, '\n').split('\n');
        const scope = inferVSCodeSnippetScope(file.filename, file.language);
        const baseName = isMultiFile ? `${title} - ${file.filename}` : title;
        const snippetName = ensureUniqueKey(baseName, usedNames);
        const basePrefix = slugifySnippetToken(
          isMultiFile ? `${title}-${file.filename}` : file.filename || title,
          `gist-${gist.id.slice(0, 6)}`,
        );
        const prefix = ensureUniqueKey(basePrefix, usedPrefixes);
        snippets[snippetName] = {
          ...(scope ? { scope } : {}),
          prefix,
          body: bodyLines,
          description: gist.description?.trim() || file.filename || title,
        };
      }
    }

    return {
      content: JSON.stringify(snippets, null, 2),
      mimeType: 'application/json;charset=utf-8',
      filename: `gists-export-${timestamp}.code-snippets`,
    };
  }

  if (format === 'raycast-snippets') {
    const items: Array<{ name: string; text: string; keyword: string }> = [];
    const usedNames = new Set<string>();
    const usedKeywords = new Set<string>();

    for (const gist of targets) {
      const title = getGistTitle(gist);
      const failedSet = new Set(failedMap[gist.id] ?? []);
      const fileEntries = Object.entries(gist.files || {});
      const isMultiFile = fileEntries.length > 1;

      for (const [key, file] of fileEntries) {
        const rawBody = resolveSnippetBodyContent(
          gist,
          key,
          file,
          failedSet,
          options.formatMissingNotice,
        );
        const converted = convertTemplateToRaycastSnippet(rawBody);
        const baseName = isMultiFile ? `${title} - ${file.filename}` : title;
        const name = ensureUniqueKey(baseName, usedNames);
        const baseKeyword = slugifySnippetToken(
          isMultiFile ? `${title}-${file.filename}` : file.filename || title,
          `gist-${gist.id.slice(0, 6)}`,
        );
        const keyword = ensureUniqueKey(`!${baseKeyword}`, usedKeywords);
        items.push({
          name,
          text: converted,
          keyword,
        });
      }
    }

    return {
      content: JSON.stringify(items, null, 2),
      mimeType: 'application/json;charset=utf-8',
      filename: `gists-raycast-snippets-${timestamp}.json`,
    };
  }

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
