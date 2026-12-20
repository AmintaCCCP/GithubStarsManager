import { describe, expect, it } from 'vitest';
import { getRepositoryDocsUrl } from './externalLinks';

describe('getRepositoryDocsUrl', () => {
  const repo = {
    full_name: 'owner/demo',
    html_url: 'https://github.com/owner/demo',
  };

  it('routes Chinese locales (zh and zh-TW) to Zread', () => {
    expect(getRepositoryDocsUrl(repo, 'zh')).toBe('https://zread.ai/owner/demo');
    expect(getRepositoryDocsUrl(repo, 'zh-TW')).toBe('https://zread.ai/owner/demo');
  });

  it('routes non-Chinese locales to DeepWiki', () => {
    expect(getRepositoryDocsUrl(repo, 'en')).toBe('https://deepwiki.com/owner/demo');
    expect(getRepositoryDocsUrl(repo, 'ja')).toBe('https://deepwiki.com/owner/demo');
    expect(getRepositoryDocsUrl(repo, 'es')).toBe('https://deepwiki.com/owner/demo');
    expect(getRepositoryDocsUrl(repo, 'ar')).toBe('https://deepwiki.com/owner/demo');
  });
});
