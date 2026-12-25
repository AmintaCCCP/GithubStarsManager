/**
 * Shared repository display helpers used by RepositoryCard and SubscriptionRepoCard.
 */

export const DEFAULT_LANGUAGE_COLOR = '#6b7280';

export const LANGUAGE_COLORS: Readonly<Record<string, string>> = {
  JavaScript: '#f1e05a',
  TypeScript: '#3178c6',
  Python: '#3572A5',
  Java: '#b07219',
  'C++': '#f34b7d',
  C: '#555555',
  'C#': '#239120',
  Go: '#00ADD8',
  Rust: '#dea584',
  PHP: '#4F5D95',
  Ruby: '#701516',
  Swift: '#fa7343',
  Kotlin: '#A97BFF',
  Dart: '#00B4AB',
  Shell: '#89e051',
  HTML: '#e34c26',
  CSS: '#1572B6',
  Vue: '#4FC08D',
  React: '#61DAFB',
};

export function formatNumber(num: number): string {
  if (num >= 1000000) return `${(num / 1000000).toFixed(1)}M`;
  if (num >= 1000) return `${(num / 1000).toFixed(1)}K`;
  return num.toString();
}

export function getLanguageColor(language: string | null | undefined): string {
  if (language && Object.hasOwn(LANGUAGE_COLORS, language)) {
    return LANGUAGE_COLORS[language];
  }
  return DEFAULT_LANGUAGE_COLOR;
}
