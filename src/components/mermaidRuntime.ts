export interface MermaidInitializeConfig {
  startOnLoad: boolean;
  securityLevel: 'strict';
  theme: 'default' | 'dark';
}

export interface MermaidModule {
  initialize: (config: MermaidInitializeConfig) => void;
  parse: (text: string) => Promise<unknown> | unknown;
  render: (id: string, text: string) => Promise<{ svg: string }>;
}

/** Pinned immutable Mermaid v12 ESM runtime loaded on demand outside the Vite bundle. */
export const DEFAULT_MERMAID_RUNTIME_URL =
  'https://cdn.jsdelivr.net/npm/mermaid@12.4.1/dist/mermaid.esm.min.mjs';

const SYNTHETIC_ORIGIN = 'https://same-origin.invalid';
const SAME_ORIGIN_RELATIVE_PREFIX = /^(?:\/(?!\/)|\.{1,2}\/)/;

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/**
 * Resolves and validates the Mermaid ESM runtime URL.
 * Accepts only `https:` URLs or same-origin relative paths (`/`, `./`, `../`).
 */
export function resolveMermaidRuntimeUrl(overrideUrl?: string): string {
  const raw = (overrideUrl ?? import.meta.env.VITE_MERMAID_RUNTIME_URL ?? '').trim();
  const candidate = raw || DEFAULT_MERMAID_RUNTIME_URL;

  if (hasControlChars(candidate)) {
    throw new Error('Invalid Mermaid runtime URL: control characters are not allowed.');
  }

  if (SAME_ORIGIN_RELATIVE_PREFIX.test(candidate)) {
    let parsed: URL;
    try {
      parsed = new URL(candidate, SYNTHETIC_ORIGIN);
    } catch {
      throw new Error(`Invalid Mermaid runtime relative URL: ${candidate}`);
    }
    if (parsed.origin !== SYNTHETIC_ORIGIN) {
      throw new Error(`Mermaid runtime relative URL must stay same-origin: ${candidate}`);
    }
    return candidate;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error(
      `Invalid Mermaid runtime URL: expected an https: URL or same-origin relative path, received "${candidate}".`,
    );
  }

  if (parsed.protocol !== 'https:') {
    throw new Error(
      `Unsupported Mermaid runtime URL protocol "${parsed.protocol}": only https: or same-origin relative paths are allowed.`,
    );
  }

  return parsed.href;
}

type MermaidImporter = (url: string) => Promise<MermaidModule>;

const defaultMermaidImporter: MermaidImporter = async (url: string): Promise<MermaidModule> => {
  const mod = (await import(/* @vite-ignore */ url)) as { default?: MermaidModule };
  const candidate = mod?.default ?? (mod as unknown as MermaidModule);
  if (
    !candidate ||
    typeof candidate.initialize !== 'function' ||
    typeof candidate.parse !== 'function' ||
    typeof candidate.render !== 'function'
  ) {
    throw new Error('Loaded Mermaid runtime does not expose initialize/parse/render.');
  }
  return candidate;
};

let mermaidImporter: MermaidImporter = defaultMermaidImporter;
let mermaidPromise: Promise<MermaidModule> | null = null;

/**
 * Lazily loads the external Mermaid ESM runtime once and caches the promise.
 * Clears the cached promise on failure so subsequent renders can retry if connectivity returns.
 */
export const loadMermaid = (overrideUrl?: string): Promise<MermaidModule> => {
  if (!mermaidPromise) {
    const pending = Promise.resolve()
      .then(() => resolveMermaidRuntimeUrl(overrideUrl))
      .then((url) => mermaidImporter(url))
      .catch((err) => {
        if (mermaidPromise === pending) {
          mermaidPromise = null;
        }
        throw err;
      });
    mermaidPromise = pending;
  }
  return mermaidPromise;
};

/** Test-only hook to inject a custom dynamic importer. */
export function __setMermaidImporterForTests(importer: MermaidImporter | null): void {
  mermaidImporter = importer ?? defaultMermaidImporter;
}

/** Test-only hook to reset cached Mermaid runtime promise and importer. */
export function __resetMermaidRuntimeForTests(): void {
  mermaidPromise = null;
  mermaidImporter = defaultMermaidImporter;
}
