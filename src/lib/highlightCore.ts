import hljs from 'highlight.js/lib/core';
import type { LanguageFn } from 'highlight.js';
import plaintext from 'highlight.js/lib/languages/plaintext';

hljs.registerLanguage('plaintext', plaintext);

const LANGUAGE_ALIASES: Record<string, string> = {
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  fish: 'bash',
  ksh: 'bash',
  csh: 'bash',
  tcsh: 'bash',
  'shell-session': 'bash',
  console: 'bash',
  yml: 'yaml',
  py: 'python',
  py3: 'python',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'javascript',
  ts: 'typescript',
  tsx: 'typescript',
  rb: 'ruby',
  cs: 'csharp',
  'c#': 'csharp',
  kt: 'kotlin',
  kts: 'kotlin',
  rs: 'rust',
  golang: 'go',
  md: 'markdown',
  mdx: 'markdown',
  h: 'c',
  cc: 'cpp',
  cxx: 'cpp',
  'c++': 'cpp',
  hpp: 'cpp',
  hh: 'cpp',
  ps1: 'powershell',
  pwsh: 'powershell',
  html: 'xml',
  htm: 'xml',
  svg: 'xml',
  xhtml: 'xml',
  vue: 'xml',
  docker: 'dockerfile',
  jsonc: 'json',
  json5: 'json',
  toml: 'ini',
  env: 'ini',
  dotenv: 'ini',
  cfg: 'ini',
  conf: 'ini',
  make: 'makefile',
  mk: 'makefile',
  bat: 'dos',
  cmd: 'dos',
  patch: 'diff',
  gql: 'graphql',
  objc: 'objectivec',
  'objective-c': 'objectivec',
  tex: 'latex',
  proto: 'protobuf',
  text: 'plaintext',
  txt: 'plaintext',
  plain: 'plaintext',
};

const LANGUAGE_LOADERS: Record<string, () => Promise<{ default: LanguageFn }>> = {
  bash: () => import('highlight.js/lib/languages/bash'),
  c: () => import('highlight.js/lib/languages/c'),
  clojure: () => import('highlight.js/lib/languages/clojure'),
  cmake: () => import('highlight.js/lib/languages/cmake'),
  cpp: () => import('highlight.js/lib/languages/cpp'),
  csharp: () => import('highlight.js/lib/languages/csharp'),
  css: () => import('highlight.js/lib/languages/css'),
  dart: () => import('highlight.js/lib/languages/dart'),
  diff: () => import('highlight.js/lib/languages/diff'),
  dockerfile: () => import('highlight.js/lib/languages/dockerfile'),
  dos: () => import('highlight.js/lib/languages/dos'),
  elixir: () => import('highlight.js/lib/languages/elixir'),
  go: () => import('highlight.js/lib/languages/go'),
  gradle: () => import('highlight.js/lib/languages/gradle'),
  graphql: () => import('highlight.js/lib/languages/graphql'),
  groovy: () => import('highlight.js/lib/languages/groovy'),
  haskell: () => import('highlight.js/lib/languages/haskell'),
  http: () => import('highlight.js/lib/languages/http'),
  ini: () => import('highlight.js/lib/languages/ini'),
  java: () => import('highlight.js/lib/languages/java'),
  javascript: () => import('highlight.js/lib/languages/javascript'),
  json: () => import('highlight.js/lib/languages/json'),
  kotlin: () => import('highlight.js/lib/languages/kotlin'),
  latex: () => import('highlight.js/lib/languages/latex'),
  less: () => import('highlight.js/lib/languages/less'),
  lua: () => import('highlight.js/lib/languages/lua'),
  makefile: () => import('highlight.js/lib/languages/makefile'),
  markdown: () => import('highlight.js/lib/languages/markdown'),
  nginx: () => import('highlight.js/lib/languages/nginx'),
  objectivec: () => import('highlight.js/lib/languages/objectivec'),
  perl: () => import('highlight.js/lib/languages/perl'),
  php: () => import('highlight.js/lib/languages/php'),
  plaintext: () => Promise.resolve({ default: plaintext }),
  powershell: () => import('highlight.js/lib/languages/powershell'),
  properties: () => import('highlight.js/lib/languages/properties'),
  protobuf: () => import('highlight.js/lib/languages/protobuf'),
  python: () => import('highlight.js/lib/languages/python'),
  r: () => import('highlight.js/lib/languages/r'),
  ruby: () => import('highlight.js/lib/languages/ruby'),
  rust: () => import('highlight.js/lib/languages/rust'),
  scala: () => import('highlight.js/lib/languages/scala'),
  scss: () => import('highlight.js/lib/languages/scss'),
  sql: () => import('highlight.js/lib/languages/sql'),
  swift: () => import('highlight.js/lib/languages/swift'),
  typescript: () => import('highlight.js/lib/languages/typescript'),
  xml: () => import('highlight.js/lib/languages/xml'),
  yaml: () => import('highlight.js/lib/languages/yaml'),
};

const pendingLanguages = new Map<string, Promise<string | null>>();

/** Normalize a language identifier or alias to its canonical highlight.js grammar name. */
export function normalizeHighlightLanguage(language?: string | null): string {
  if (!language) return '';
  const cleaned = language.trim().toLowerCase();
  if (!cleaned) return '';
  return LANGUAGE_ALIASES[cleaned] ?? cleaned;
}

/** Check whether a language (or alias) has an on-demand grammar loader registered. */
export function isSupportedHighlightLanguage(language?: string | null): boolean {
  const canonical = normalizeHighlightLanguage(language);
  return Boolean(canonical && Object.prototype.hasOwnProperty.call(LANGUAGE_LOADERS, canonical));
}

/** Check whether a language grammar is already registered in highlight.js/lib/core. */
export function isHighlightLanguageRegistered(language?: string | null): boolean {
  const canonical = normalizeHighlightLanguage(language);
  return Boolean(canonical && hljs.getLanguage(canonical));
}

/** Dynamically load and register a single highlight.js grammar on demand. */
export async function ensureHighlightLanguage(language?: string | null): Promise<string | null> {
  const canonical = normalizeHighlightLanguage(language);
  if (!canonical) return null;
  if (hljs.getLanguage(canonical)) return canonical;

  const loader = LANGUAGE_LOADERS[canonical];
  if (!loader) return null;

  const pending = pendingLanguages.get(canonical);
  if (pending) return pending;

  const promise = Promise.resolve()
    .then(() => loader())
    .then((mod) => {
      if (mod?.default) {
        hljs.registerLanguage(canonical, mod.default);
        return canonical;
      }
      return null;
    })
    .catch(() => null)
    .finally(() => {
      pendingLanguages.delete(canonical);
    });

  pendingLanguages.set(canonical, promise);
  return promise;
}

function highlightPlaintext(code: string): { html: string; language: string } {
  try {
    return {
      html: hljs.highlight(code, { language: 'plaintext', ignoreIllegals: true }).value,
      language: 'plaintext',
    };
  } catch {
    return {
      html: code
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;'),
      language: 'plaintext',
    };
  }
}

/** Synchronous fast path when the requested grammar is already registered. */
export function highlightCodeSync(
  code: string,
  language?: string | null,
): { html: string; language: string } | null {
  const canonical = normalizeHighlightLanguage(language);
  if (!canonical) {
    return highlightPlaintext(code);
  }
  if (!hljs.getLanguage(canonical)) {
    return null;
  }
  try {
    return {
      html: hljs.highlight(code, { language: canonical, ignoreIllegals: true }).value,
      language: canonical,
    };
  } catch {
    return highlightPlaintext(code);
  }
}

/**
 * Highlight code using `highlight.js/lib/core`, dynamically loading only the requested
 * grammar on demand and falling back to plaintext for unknown languages or load errors.
 */
export async function highlightCode(
  code: string,
  language?: string | null,
): Promise<{ html: string; language: string }> {
  const resolved = await ensureHighlightLanguage(language);
  if (!resolved) {
    return highlightPlaintext(code);
  }
  try {
    return {
      html: hljs.highlight(code, { language: resolved, ignoreIllegals: true }).value,
      language: resolved,
    };
  } catch {
    return highlightPlaintext(code);
  }
}
