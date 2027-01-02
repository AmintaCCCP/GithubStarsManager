import { describe, expect, it } from 'vitest';
import type { Gist } from '../../../types';
import {
  buildGistsExportPayload,
  gistNeedsContentHydration,
  inferVSCodeSnippetScope,
  isGistFileContentMissing,
} from './gistExport';

const makeGist = (overrides: Partial<Gist> = {}): Gist => ({
  id: 'g1',
  description: 'Deploy script',
  public: true,
  html_url: 'https://gist.github.com/me/g1',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-02T00:00:00Z',
  comments: 0,
  owner: { login: 'me', avatar_url: 'https://example.com/a.png' },
  files: {
    'deploy.sh': {
      filename: 'deploy.sh',
      type: 'application/x-sh',
      language: 'Shell',
      raw_url: 'https://gist.githubusercontent.com/me/g1/raw/deploy.sh',
      size: 24,
      content: 'echo "hello"',
    },
  },
  ...overrides,
});

describe('gistExport', () => {
  it('detects missing or truncated file contents', () => {
    expect(
      isGistFileContentMissing({
        filename: 'a.ts',
        type: 'text/plain',
        language: 'TypeScript',
        size: 10,
      }),
    ).toBe(true);
    expect(
      isGistFileContentMissing({
        filename: 'a.ts',
        type: 'text/plain',
        language: 'TypeScript',
        size: 10,
        content: 'partial',
        truncated: true,
      }),
    ).toBe(true);
    expect(gistNeedsContentHydration(makeGist())).toBe(false);
  });

  it('builds Markdown with dynamic fences and explicit missing notices', () => {
    const mdGist = makeGist({
      id: 'g-md',
      files: {
        'doc.md': {
          filename: 'doc.md',
          type: 'text/markdown',
          language: 'Markdown',
          size: 50,
          content: '```ts\nconst a = 1;\n```',
        },
        'missing.sh': {
          filename: 'missing.sh',
          type: 'application/x-sh',
          language: 'Shell',
          raw_url: 'https://gist.githubusercontent.com/me/g-md/raw/missing.sh',
          size: 10,
        },
      },
    });

    const payload = buildGistsExportPayload([mdGist], 'markdown', {
      customTagsMap: {},
      failedFilesByGistId: { 'g-md': ['missing.sh'] },
      formatMissingNotice: (rawUrl) => `// MISSING: ${rawUrl}`,
      timestamp: '2026-12-26',
    });

    expect(payload.filename).toBe('gists-export-2026-12-26.md');
    expect(payload.content).toContain('````markdown\n```ts\nconst a = 1;\n```\n````');
    expect(payload.content).toContain(
      '// MISSING: https://gist.githubusercontent.com/me/g-md/raw/missing.sh',
    );
  });

  it('keeps partial content and marks truncated files in Markdown even without a failure map entry', () => {
    const truncatedGist = makeGist({
      id: 'g-truncated',
      files: {
        'large.txt': {
          filename: 'large.txt',
          type: 'text/plain',
          language: 'Text',
          raw_url: 'https://gist.githubusercontent.com/me/g-truncated/raw/large.txt',
          size: 2000000,
          content: 'partial content',
          truncated: true,
        },
      },
    });

    const payload = buildGistsExportPayload([truncatedGist], 'markdown', {
      customTagsMap: {},
      formatMissingNotice: (rawUrl) => `// MISSING: ${rawUrl}`,
      timestamp: '2026-12-26',
    });

    expect(payload.content).toContain(
      'partial content\n\n// MISSING: https://gist.githubusercontent.com/me/g-truncated/raw/large.txt',
    );
  });

  it('handles content with a very large number of backtick runs without argument spread overflow', () => {
    const content = '`a'.repeat(130_000);
    const gistWithManyRuns = makeGist({
      id: 'g-many-runs',
      files: {
        'many.txt': {
          filename: 'many.txt',
          type: 'text/plain',
          language: 'Text',
          size: content.length,
          content,
        },
      },
    });

    const payload = buildGistsExportPayload([gistWithManyRuns], 'markdown', {
      customTagsMap: {},
      formatMissingNotice: (rawUrl) => rawUrl,
      timestamp: '2026-12-26',
    });

    expect(payload.content).toContain(content);
  });

  it('builds JSON with explicit content_missing and content_fetch_failed metadata', () => {
    const missingGist = makeGist({
      id: 'g-miss',
      files: {
        'missing.ts': {
          filename: 'missing.ts',
          type: 'text/plain',
          language: 'TypeScript',
          raw_url: 'https://gist.githubusercontent.com/me/g-miss/raw/missing.ts',
          size: 12,
        },
      },
    });

    const payload = buildGistsExportPayload([missingGist], 'json', {
      customTagsMap: { 'g-miss': ['ops'] },
      failedFilesByGistId: { 'g-miss': ['missing.ts'] },
      formatMissingNotice: (rawUrl) => rawUrl,
      timestamp: '2026-12-26',
    });

    const parsed = JSON.parse(payload.content);
    expect(parsed[0].tags).toEqual(['ops']);
    expect(parsed[0].content_fetch_failed_files).toEqual(['missing.ts']);
    expect(parsed[0].files['missing.ts'].content_missing).toBe(true);
    expect(parsed[0].files['missing.ts'].content_fetch_failed).toBe(true);
  });

  it('keeps a file named __proto__ as an own JSON entry', () => {
    const protoGist = makeGist({
      id: 'g-proto',
      files: Object.fromEntries([
        [
          '__proto__',
          {
            filename: '__proto__',
            type: 'text/plain',
            language: 'Text',
            size: 4,
            content: 'safe',
          },
        ],
      ]),
    });

    const payload = buildGistsExportPayload([protoGist], 'json', {
      customTagsMap: {},
      formatMissingNotice: (rawUrl) => rawUrl,
      timestamp: '2026-12-26',
    });

    const parsed = JSON.parse(payload.content);
    expect(Object.hasOwn(parsed[0].files, '__proto__')).toBe(true);
    expect(parsed[0].files['__proto__'].content).toBe('safe');
  });

  it('infers VS Code snippet scopes from filename extensions and GitHub languages', () => {
    expect(inferVSCodeSnippetScope('deploy.ts', 'TypeScript')).toBe('typescript');
    expect(inferVSCodeSnippetScope('App.tsx', null)).toBe('typescriptreact');
    expect(inferVSCodeSnippetScope('Dockerfile', null)).toBe('dockerfile');
    expect(inferVSCodeSnippetScope('Makefile', 'Python')).toBe('python');
    expect(inferVSCodeSnippetScope('README.unknown', null)).toBe('');
  });

  it('serializes multi-file Gists into VS Code .code-snippets with converted tabstops and unique keys', () => {
    const multiGist = makeGist({
      id: 'g-ide',
      description: 'DB helper',
      files: {
        'connect.sh': {
          filename: 'connect.sh',
          type: 'application/x-sh',
          language: 'Shell',
          size: 40,
          content: 'psql -h {{host:localhost}}\necho "$USER"',
        },
        'query.sql': {
          filename: 'query.sql',
          type: 'application/sql',
          language: 'SQL',
          size: 30,
          content: 'SELECT * FROM {{table:users}};',
        },
      },
    });

    const payload = buildGistsExportPayload([multiGist], 'vscode-snippets', {
      customTagsMap: {},
      formatMissingNotice: (rawUrl) => rawUrl,
      timestamp: '2026-12-26',
    });

    expect(payload.filename).toBe('gists-export-2026-12-26.code-snippets');
    expect(payload.mimeType).toContain('application/json');
    const parsed = JSON.parse(payload.content) as Record<
      string,
      { scope?: string; prefix: string; body: string[]; description: string }
    >;
    const entries = Object.values(parsed);
    expect(entries).toHaveLength(2);
    expect(entries[0].scope).toBe('shellscript');
    expect(entries[0].body).toEqual(['psql -h ${1:localhost}', 'echo "\\$USER"']);
    expect(entries[1].scope).toBe('sql');
    expect(entries[1].body).toEqual(['SELECT * FROM ${1:users};']);
    expect(entries[0].prefix).not.toBe(entries[1].prefix);
  });

  it('serializes Gists into Raycast Snippets JSON array with unique keywords', () => {
    const gist = makeGist({
      id: 'g-ray',
      description: 'Quick curl',
      files: {
        'req.sh': {
          filename: 'req.sh',
          type: 'application/x-sh',
          language: 'Shell',
          size: 30,
          content: 'curl https://{{domain:example.com}}',
        },
      },
    });

    const payload = buildGistsExportPayload([gist], 'raycast-snippets', {
      customTagsMap: {},
      formatMissingNotice: (rawUrl) => rawUrl,
      timestamp: '2026-12-26',
    });

    expect(payload.filename).toBe('gists-raycast-snippets-2026-12-26.json');
    const parsed = JSON.parse(payload.content) as Array<{
      name: string;
      text: string;
      keyword: string;
    }>;
    expect(parsed).toHaveLength(1);
    expect(parsed[0].text).toBe('curl https://{argument name="domain"}');
    expect(parsed[0].keyword).toMatch(/^!/);
  });
});
