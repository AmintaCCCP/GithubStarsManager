import { describe, expect, it } from 'vitest';
import type { Repository } from '../types';
import {
  buildZipArchive,
  generateKnowledgeBaseFiles,
  GSM_AUTO_END,
  GSM_AUTO_START,
  runBuiltinKnowledgeBaseExporter,
} from './builtinKnowledgeBaseExporter';

const sampleRepo: Repository = {
  id: 101,
  name: 'awesome-tool',
  full_name: 'alice/awesome-tool',
  description: 'A fast CLI utility',
  html_url: 'https://github.com/alice/awesome-tool',
  stargazers_count: 1234,
  forks_count: 42,
  forks: 42,
  language: 'TypeScript',
  created_at: '2024-01-01T00:00:00Z',
  updated_at: '2025-01-01T00:00:00Z',
  pushed_at: '2025-01-01T00:00:00Z',
  owner: { login: 'alice', avatar_url: 'https://example.com/a.png' },
  topics: ['cli', 'productivity'],
  custom_category: 'Developer Tools',
  custom_description: 'My private benchmark note',
  custom_tags: ['favorite'],
  ai_summary: 'Concise AI summary of awesome-tool.',
};

describe('builtinKnowledgeBaseExporter', () => {
  it('generates index.md and category-organized repo notes with YAML frontmatter and GSM markers', () => {
    const files = generateKnowledgeBaseFiles([sampleRepo], { organization: 'by-category' });
    expect(files.map((f) => f.relativePath)).toEqual([
      'index.md',
      'Repositories/Developer Tools/alice--awesome-tool.md',
    ]);

    const note = files[1].content;
    expect(note).toContain('full_name: "alice/awesome-tool"');
    expect(note).toContain(GSM_AUTO_START);
    expect(note).toContain(GSM_AUTO_END);
    expect(note).toContain('Concise AI summary of awesome-tool.');
    expect(note).toContain('My private benchmark note');
    expect(note).toContain('favorite');

    const index = files[0].content;
    expect(index).toContain('## Developer Tools (1)');
    expect(index).toContain(
      '[[Repositories/Developer Tools/alice--awesome-tool|alice/awesome-tool]]',
    );
  });

  it('supports by-language, flat organization, and optional README snapshots', () => {
    const byLang = generateKnowledgeBaseFiles([sampleRepo], {
      organization: 'by-language',
      includeReadmes: true,
      readmeMap: { 101: '# Awesome Tool README' },
    });
    expect(byLang.map((f) => f.relativePath)).toContain(
      'Repositories/TypeScript/alice--awesome-tool.md',
    );
    expect(byLang.map((f) => f.relativePath)).toContain('_readmes/alice--awesome-tool.md');

    const flat = generateKnowledgeBaseFiles([sampleRepo], { organization: 'flat' });
    expect(flat.map((f) => f.relativePath)).toContain('Repositories/alice--awesome-tool.md');
  });

  it('returns both markdown digest and multi-file array from runBuiltinKnowledgeBaseExporter', () => {
    const result = runBuiltinKnowledgeBaseExporter([sampleRepo]);
    expect(result.fileName).toBe('github-stars-knowledge-base.md');
    expect(result.mimeType).toBe('text/markdown;charset=utf-8');
    expect(result.files?.length).toBe(2);
    expect(result.content).toContain('alice/awesome-tool');
  });

  it('builds a valid uncompressed PKZIP archive', () => {
    const files = generateKnowledgeBaseFiles([sampleRepo]);
    const zip = buildZipArchive(files);
    // PK\x03\x04 local file header magic
    expect(zip[0]).toBe(0x50);
    expect(zip[1]).toBe(0x4b);
    expect(zip[2]).toBe(0x03);
    expect(zip[3]).toBe(0x04);
    // End of central directory signature PK\x05\x06 at tail (22 bytes from end)
    const eocdOffset = zip.length - 22;
    expect(zip[eocdOffset]).toBe(0x50);
    expect(zip[eocdOffset + 1]).toBe(0x4b);
    expect(zip[eocdOffset + 2]).toBe(0x05);
    expect(zip[eocdOffset + 3]).toBe(0x06);
  });
});
