import { describe, expect, it } from 'vitest';
import type { Category, Repository } from '../../types';
import { migrationProviderRegistry } from '../../plugins/migrationProviders';
import {
  astralJsonImporter,
  awesomeMarkdownImporter,
  browserBookmarksHtmlImporter,
  csvImporter,
  extractGitHubFullName,
  ohMyStarJsonImporter,
  starfolioGithubJsonImporter,
} from './builtinImporters';
import { csvExportProvider, markdownExportProvider } from './builtinExporters';
import {
  applyMigrationPlan,
  buildMigrationDiffPlan,
  resolveEffectiveMigrationPlan,
} from './migrationDiffEngine';
import { ensureBuiltinMigrationProvidersRegistered } from './registerBuiltinProviders';

const SAMPLE_REPO: Repository = {
  id: 101,
  name: 'react',
  full_name: 'facebook/react',
  owner: { login: 'facebook', avatar_url: '' },
  description: 'A declarative UI library',
  html_url: 'https://github.com/facebook/react',
  stargazers_count: 220000,
  forks_count: 45000,
  forks: 45000,
  language: 'JavaScript',
  created_at: '2013-05-24T16:15:54Z',
  updated_at: '2026-01-01T00:00:00Z',
  pushed_at: '2026-01-01T00:00:00Z',
  topics: ['ui'],
  ai_tags: ['frontend'],
  custom_category: '',
  custom_description: 'Existing note',
};

describe('migration providers, importers, exporters & diff engine', () => {
  it('registers built-in providers and allows custom plugin providers to be registered/unregistered', () => {
    ensureBuiltinMigrationProvidersRegistered();
    expect(migrationProviderRegistry.getImportProviders().length).toBeGreaterThanOrEqual(6);
    expect(migrationProviderRegistry.getExportProvider('builtin-csv')).toBeDefined();
    expect(migrationProviderRegistry.getExportProvider('builtin-markdown')).toBeDefined();

    const unregister = migrationProviderRegistry.registerImportProvider({
      id: 'custom-test-plugin',
      name: 'Custom Plugin Format',
      extensions: ['.custom'],
      detect: (_c, name) => (name.endsWith('.custom') ? 99 : 0),
      parse: () => ({
        sourceId: 'custom-test-plugin',
        sourceName: 'Custom Plugin Format',
        items: [
          { fullName: 'acme/widget', url: 'https://github.com/acme/widget', tags: ['custom'] },
        ],
        warnings: [],
        ignoredCount: 0,
      }),
    });

    const detected = migrationProviderRegistry.detectImportProvider('hello', 'stars.custom');
    expect(detected?.provider.id).toBe('custom-test-plugin');
    unregister();
    expect(migrationProviderRegistry.getImportProvider('custom-test-plugin')).toBeUndefined();
  });

  it('parses Netscape Browser Bookmarks HTML and extracts folders as category/tags', () => {
    const html = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<DL><p>
  <DT><H3>Bookmarks Bar</H3>
  <DL><p>
    <DT><H3>DevTools</H3>
    <DL><p>
      <DT><A HREF="https://github.com/facebook/react" ADD_DATE="1700000000">React Library</A>
      <DD>Awesome UI framework
      <DT><A HREF="https://github.com/settings/profile">Profile</A>
      <DT><A HREF="https://example.com/not-github">Other</A>
    </DL><p>
  </DL><p>
</DL><p>`;
    expect(browserBookmarksHtmlImporter.detect(html, 'bookmarks.html')).toBeGreaterThan(80);
    const result = browserBookmarksHtmlImporter.parse(html, 'bookmarks.html');
    expect(result.items).toHaveLength(1);
    expect(result.items[0].fullName).toBe('facebook/react');
    expect(result.items[0].category).toBe('DevTools');
    expect(result.items[0].note).toContain('Awesome UI framework');
    expect(result.ignoredCount).toBe(2);
  });

  it('parses Astral JSON, OhMyStar JSON, Starfolio JSON, Awesome Markdown, and CSV', () => {
    const astral = JSON.stringify({
      tags: [{ id: 1, name: 'UI' }],
      stars: [{ full_name: 'vuejs/core', tags: [1], notes: 'Vue 3 core' }],
    });
    expect(astralJsonImporter.detect(astral, 'astral.json')).toBeGreaterThan(80);
    expect(astralJsonImporter.parse(astral, 'astral.json').items[0]).toMatchObject({
      fullName: 'vuejs/core',
      tags: ['UI'],
      note: 'Vue 3 core',
    });

    const ohmystar = JSON.stringify({
      repos: [
        { repo_name: 'sveltejs/svelte', tags: ['compiler'], memo: 'Fast UI', category: 'Web' },
      ],
    });
    expect(ohMyStarJsonImporter.detect(ohmystar, 'ohmystar.json')).toBeGreaterThan(80);
    expect(ohMyStarJsonImporter.parse(ohmystar, 'ohmystar.json').items[0]).toMatchObject({
      fullName: 'sveltejs/svelte',
      category: 'Web',
      note: 'Fast UI',
    });

    const starfolio = JSON.stringify([
      {
        repo: { full_name: 'vitejs/vite', description: 'Next gen bundler', topics: ['build'] },
        starred_at: '2025-01-01T00:00:00Z',
      },
    ]);
    expect(starfolioGithubJsonImporter.detect(starfolio, 'stars.json')).toBeGreaterThan(70);
    expect(starfolioGithubJsonImporter.parse(starfolio, 'stars.json').items[0].fullName).toBe(
      'vitejs/vite',
    );

    const md = `## Build Tools\n- [Vite](https://github.com/vitejs/vite) - Fast frontend tooling\n`;
    expect(awesomeMarkdownImporter.detect(md, 'awesome.md')).toBeGreaterThan(80);
    expect(awesomeMarkdownImporter.parse(md, 'awesome.md').items[0]).toMatchObject({
      fullName: 'vitejs/vite',
      category: 'Build Tools',
      note: 'Fast frontend tooling',
    });

    const csv = `\uFEFFfull_name,custom_category,ai_tags,custom_description\r\n"facebook/react","Frontend","react; ui","Great ""quoted"" note"\r\n`;
    expect(csvImporter.detect(csv, 'stars.csv')).toBeGreaterThan(80);
    expect(csvImporter.parse(csv, 'stars.csv').items[0]).toMatchObject({
      fullName: 'facebook/react',
      category: 'Frontend',
      tags: ['react', 'ui'],
      note: 'Great "quoted" note',
    });
  });

  it('exports RFC 4180 CSV with UTF-8 BOM and Markdown in grouped & table layouts', () => {
    const csvOut = csvExportProvider.exportRepositories([SAMPLE_REPO]);
    expect(csvOut.content.startsWith('\uFEFF')).toBe(true);
    expect(csvOut.content).toContain('facebook/react');
    expect(csvOut.fileName).toMatch(/\.csv$/);

    const mdGrouped = markdownExportProvider.exportRepositories([SAMPLE_REPO], {
      markdownLayout: 'grouped',
    });
    expect(mdGrouped.content).toContain('## Uncategorized (1)');
    expect(mdGrouped.content).toContain('[facebook/react](https://github.com/facebook/react)');

    const mdTable = markdownExportProvider.exportRepositories([SAMPLE_REPO], {
      markdownLayout: 'table',
    });
    expect(mdTable.content).toContain(
      '| Repository | Category | Language | Stars | Tags | Description |',
    );
    expect(mdTable.content).toContain('[facebook/react](https://github.com/facebook/react)');
  });

  it('performs add-only lossless merge and records undo snapshots', () => {
    const existingCategories: Category[] = [];
    const plan = buildMigrationDiffPlan([SAMPLE_REPO], existingCategories, [
      {
        fullName: 'facebook/react',
        url: 'https://github.com/facebook/react',
        tags: ['frontend', 'ui-lib'],
        category: 'Frontend',
        note: 'Imported memo',
      },
      {
        fullName: 'vitejs/vite',
        url: 'https://github.com/vitejs/vite',
        tags: ['bundler'],
        category: 'Build Tools',
      },
    ]);

    expect(plan.matchedWithChanges).toHaveLength(1);
    expect(plan.matchedWithChanges[0].addedTags).toEqual(['ui-lib']);
    expect(plan.newItems).toHaveLength(1);
    expect(plan.newCategoryNames).toEqual(['Frontend', 'Build Tools']);

    const applied = applyMigrationPlan([SAMPLE_REPO], existingCategories, plan, {
      addNewRepositories: true,
      mergeTags: true,
      mergeCategories: true,
      mergeNotes: true,
    });

    const updatedReact = applied.nextRepositories.find((r) => r.full_name === 'facebook/react');
    expect(updatedReact?.ai_tags).toEqual(['frontend', 'ui-lib']);
    expect(updatedReact?.custom_category).toBe('Frontend');
    expect(updatedReact?.custom_description).toBe('Existing note\n\nImported memo');
    expect(applied.updatedRepoSnapshots[101]?.custom_description).toBe('Existing note');
    expect(applied.addedRepoIds).toHaveLength(1);
    expect(applied.createdCategoryIds).toHaveLength(2);
  });

  it('validates GitHub hosts, strips nested HTML tags, and escapes Markdown backslashes and pipes', () => {
    expect(extractGitHubFullName('facebook/react')).toBe('facebook/react');
    expect(extractGitHubFullName('github.com/facebook/react')).toBe('facebook/react');
    expect(extractGitHubFullName('https://github.com/facebook/react.git')).toBe('facebook/react');
    expect(extractGitHubFullName('https://evil.com/github.com/facebook/react')).toBeNull();
    expect(extractGitHubFullName('github.com/facebook')).toBeNull();

    const nestedHtml = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<DL><p>
  <DT><H3>Tools<scr<script>ipt></H3>
  <DL><p>
    <DT><A HREF="https://github.com/facebook/react">React<scr<script>ipt>Lib</A>
  </DL><p>
</DL><p>`;
    const parsed = browserBookmarksHtmlImporter.parse(nestedHtml, 'bookmarks.html');
    expect(parsed.items).toHaveLength(1);
    expect(parsed.items[0].category).not.toContain('<');
    expect(parsed.items[0].note).not.toContain('<');

    const mdTable = markdownExportProvider.exportRepositories(
      [{ ...SAMPLE_REPO, description: 'path\\to|pipe' }],
      { markdownLayout: 'table' },
    );
    expect(mdTable.content).toContain('path\\\\to\\|pipe');
  });

  it('neutralizes CSV formula/DDE injection payloads before RFC 4180 quoting', () => {
    const formulaRepo: Repository = {
      ...SAMPLE_REPO,
      description: '=HYPERLINK("https://evil.example","click")',
      custom_category: "+cmd|'/C calc'!A0",
      custom_description: '  -2+3',
      ai_summary: '@SUM(1+1)',
      ai_tags: ['\t=1+1', '\r=2+2'],
    };
    const csvOut = csvExportProvider.exportRepositories([formulaRepo]);
    const lines = csvOut.content.replace(/^\uFEFF/, '').split('\r\n');
    expect(lines[1]).toContain('"\'=HYPERLINK(""https://evil.example"",""click"")"');
    expect(lines[1]).toContain("'+cmd|'/C calc'!A0");
    expect(lines[1]).toContain("'  -2+3");
    expect(lines[1]).toContain("'@SUM(1+1)");
    expect(lines[1]).toContain('"\'\t=1+1; \r=2+2"');
  });

  it('leaves empty CSV stargazers_count cells undefined while preserving explicit zero', () => {
    const csv = [
      'full_name,stargazers_count',
      'facebook/react,',
      'vuejs/core,   ',
      'sveltejs/svelte,0',
      'vitejs/vite,42',
    ].join('\n');
    const result = csvImporter.parse(csv, 'stars.csv');
    expect(
      result.items.find((i) => i.fullName === 'facebook/react')?.stargazersCount,
    ).toBeUndefined();
    expect(result.items.find((i) => i.fullName === 'vuejs/core')?.stargazersCount).toBeUndefined();
    expect(result.items.find((i) => i.fullName === 'sveltejs/svelte')?.stargazersCount).toBe(0);
    expect(result.items.find((i) => i.fullName === 'vitejs/vite')?.stargazersCount).toBe(42);
  });

  it('notifies subscribers when migration providers are dynamically registered or unregistered', () => {
    let notifications = 0;
    const unsubscribe = migrationProviderRegistry.subscribe(() => {
      notifications += 1;
    });
    const unregister = migrationProviderRegistry.registerImportProvider({
      id: 'dynamic-sub-test',
      name: 'Dynamic Test Provider',
      extensions: ['.dyn'],
      detect: () => 0,
      parse: () => ({
        sourceId: 'dynamic-sub-test',
        sourceName: 'Dynamic Test Provider',
        items: [],
        warnings: [],
        ignoredCount: 0,
      }),
    });
    expect(notifications).toBe(1);
    unregister();
    expect(notifications).toBe(2);
    unsubscribe();
  });

  it('resolves effective migration plan dynamically and creates zero orphan categories when addNewRepositories is unchecked or category is locked', () => {
    const lockedRepo: Repository = {
      ...SAMPLE_REPO,
      id: 202,
      name: 'vue',
      full_name: 'vuejs/core',
      custom_category: 'Existing Locked Cat',
      category_locked: true,
      ai_tags: ['vue'],
      custom_description: 'Already noted',
    };
    const existingCategories: Category[] = [
      {
        id: 'cat-locked',
        name: 'Existing Locked Cat',
        icon: 'Folder',
        keywords: [],
        isCustom: true,
      },
    ];

    const plan = buildMigrationDiffPlan([SAMPLE_REPO, lockedRepo], existingCategories, [
      {
        fullName: 'facebook/react',
        url: 'https://github.com/facebook/react',
        tags: ['ui-extra'],
        category: 'Frontend',
      },
      {
        fullName: 'vuejs/core',
        url: 'https://github.com/vuejs/core',
        tags: ['reactivity'],
        category: 'Locked Orphan Candidate',
      },
      {
        fullName: 'vitejs/vite',
        url: 'https://github.com/vitejs/vite',
        tags: ['bundler'],
        category: 'New Repo Only Cat',
      },
    ]);

    // 1. Unchecking addNewRepositories should NOT create 'New Repo Only Cat' or 'Locked Orphan Candidate'
    const optsNoNew = {
      addNewRepositories: false,
      mergeTags: true,
      mergeCategories: true,
      mergeNotes: true,
    };
    const effNoNew = resolveEffectiveMigrationPlan(plan, optsNoNew, existingCategories);
    expect(effNoNew.effectiveNewItems).toHaveLength(0);
    expect(effNoNew.newCategoryNames).toEqual(['Frontend']);
    expect(effNoNew.hasEffectiveChanges).toBe(true);

    const appliedNoNew = applyMigrationPlan(
      [SAMPLE_REPO, lockedRepo],
      existingCategories,
      plan,
      optsNoNew,
    );
    expect(appliedNoNew.addedRepoIds).toHaveLength(0);
    expect(appliedNoNew.createdCategoryIds).toHaveLength(1);
    expect(appliedNoNew.nextCategories.map((c) => c.name)).toEqual([
      'Existing Locked Cat',
      'Frontend',
    ]);

    // 2. When only mergeNotes is checked on a tag/category-only diff, hasEffectiveChanges is false
    const optsNotesOnly = {
      addNewRepositories: false,
      mergeTags: false,
      mergeCategories: false,
      mergeNotes: true,
    };
    const effNotesOnly = resolveEffectiveMigrationPlan(plan, optsNotesOnly, existingCategories);
    expect(effNotesOnly.hasEffectiveChanges).toBe(false);
    expect(effNotesOnly.effectiveUpdates).toHaveLength(0);
    expect(effNotesOnly.effectiveNewItems).toHaveLength(0);
    expect(effNotesOnly.newCategoryNames).toHaveLength(0);

    const appliedNotesOnly = applyMigrationPlan(
      [SAMPLE_REPO, lockedRepo],
      existingCategories,
      plan,
      optsNotesOnly,
    );
    expect(appliedNotesOnly.addedRepoIds).toHaveLength(0);
    expect(appliedNotesOnly.createdCategoryIds).toHaveLength(0);
    expect(Object.keys(appliedNotesOnly.updatedRepoSnapshots)).toHaveLength(0);
  });
});
