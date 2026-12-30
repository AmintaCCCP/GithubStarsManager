import { describe, expect, it } from 'vitest';
import { createClipboardLinkDedupeStore } from './clipboardLinkDedupe';

describe('createClipboardLinkDedupeStore', () => {
  it('suppresses repeated prompts after markHandled or markIgnored for same URL or hash', () => {
    const store = createClipboardLinkDedupeStore(10);

    expect(
      store.shouldPrompt({ normalizedUrl: 'https://github.com/vercel/ai', contentHash: 'h1' }),
    ).toBe(true);

    store.markIgnored({ normalizedUrl: 'https://github.com/vercel/ai', contentHash: 'h1' });
    expect(
      store.shouldPrompt({ normalizedUrl: 'HTTPS://GITHUB.COM/VERCEL/AI', contentHash: 'h1' }),
    ).toBe(false);
    expect(
      store.shouldPrompt({ normalizedUrl: 'https://github.com/other/repo', contentHash: 'h1' }),
    ).toBe(false);

    // New link prompts normally
    expect(
      store.shouldPrompt({ normalizedUrl: 'https://github.com/facebook/react', contentHash: 'h2' }),
    ).toBe(true);

    store.markHandled({ normalizedUrl: 'https://github.com/facebook/react', contentHash: 'h2' });
    expect(
      store.shouldPrompt({ normalizedUrl: 'https://github.com/facebook/react', contentHash: 'h2' }),
    ).toBe(false);
  });

  it('evicts oldest entries when maxEntries capacity is exceeded', () => {
    const store = createClipboardLinkDedupeStore(2);
    store.markHandled({ normalizedUrl: 'https://github.com/a/1', contentHash: '1' });
    store.markHandled({ normalizedUrl: 'https://github.com/a/2', contentHash: '2' });
    store.markHandled({ normalizedUrl: 'https://github.com/a/3', contentHash: '3' });

    expect(store.size()).toBe(2);
    expect(store.shouldPrompt({ normalizedUrl: 'https://github.com/a/1', contentHash: '1' })).toBe(
      true,
    );
    expect(store.shouldPrompt({ normalizedUrl: 'https://github.com/a/3', contentHash: '3' })).toBe(
      false,
    );
  });
});
