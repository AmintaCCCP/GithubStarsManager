/**
 * Session-scoped in-memory deduplication for clipboard-detected GitHub/Gist links.
 * Pure application helper: tracks normalized URLs and content hashes without
 * persisting anything to disk or logging raw clipboard content.
 */

const DEFAULT_MAX_ENTRIES = 500;

export interface ClipboardDedupeKey {
  normalizedUrl: string;
  contentHash?: string;
}

export interface ClipboardLinkDedupeStore {
  shouldPrompt: (key: ClipboardDedupeKey) => boolean;
  markHandled: (key: ClipboardDedupeKey) => void;
  markIgnored: (key: ClipboardDedupeKey) => void;
  clear: () => void;
  size: () => number;
}

function normalizeUrlKey(raw: string): string {
  return raw.trim().toLowerCase();
}

export function createClipboardLinkDedupeStore(
  maxEntries: number = DEFAULT_MAX_ENTRIES,
): ClipboardLinkDedupeStore {
  const limit = Number.isFinite(maxEntries) && maxEntries >= 1 ? Math.trunc(maxEntries) : 500;
  const seenUrls = new Set<string>();
  const seenHashes = new Set<string>();

  const remember = (key: ClipboardDedupeKey): void => {
    const urlKey = normalizeUrlKey(key.normalizedUrl);
    if (urlKey) {
      if (seenUrls.has(urlKey)) {
        seenUrls.delete(urlKey);
      }
      seenUrls.add(urlKey);
      while (seenUrls.size > limit) {
        const oldest = seenUrls.values().next().value;
        if (oldest === undefined) break;
        seenUrls.delete(oldest);
      }
    }

    const hashKey = key.contentHash?.trim().toLowerCase();
    if (hashKey) {
      if (seenHashes.has(hashKey)) {
        seenHashes.delete(hashKey);
      }
      seenHashes.add(hashKey);
      while (seenHashes.size > limit) {
        const oldest = seenHashes.values().next().value;
        if (oldest === undefined) break;
        seenHashes.delete(oldest);
      }
    }
  };

  return {
    shouldPrompt(key: ClipboardDedupeKey): boolean {
      const urlKey = normalizeUrlKey(key.normalizedUrl);
      if (!urlKey) return false;
      if (seenUrls.has(urlKey)) return false;
      const hashKey = key.contentHash?.trim().toLowerCase();
      if (hashKey && seenHashes.has(hashKey)) return false;
      return true;
    },
    markHandled(key: ClipboardDedupeKey): void {
      remember(key);
    },
    markIgnored(key: ClipboardDedupeKey): void {
      remember(key);
    },
    clear(): void {
      seenUrls.clear();
      seenHashes.clear();
    },
    size(): number {
      return seenUrls.size;
    },
  };
}
