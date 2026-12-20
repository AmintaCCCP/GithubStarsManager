import type { AppLanguage } from './languages';

/**
 * Resolves the external AI-generated documentation URL for a GitHub repository.
 * Chinese locales (`zh`, `zh-TW`) route to Zread (Chinese-first documentation),
 * while all other locales route to DeepWiki.
 */
export function getRepositoryDocsUrl(
  repository: { full_name: string; html_url: string },
  language: AppLanguage,
): string {
  if (language === 'zh' || language === 'zh-TW') {
    return `https://zread.ai/${repository.full_name}`;
  }
  return repository.html_url.replace('github.com', 'deepwiki.com');
}
