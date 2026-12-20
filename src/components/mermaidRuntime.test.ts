import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  DEFAULT_MERMAID_RUNTIME_URL,
  loadMermaid,
  resolveMermaidRuntimeUrl,
  __resetMermaidRuntimeForTests,
  __setMermaidImporterForTests,
  type MermaidModule,
} from './mermaidRuntime';

const createMockMermaid = (): MermaidModule => ({
  initialize: vi.fn(),
  parse: vi.fn().mockResolvedValue(true),
  render: vi.fn().mockResolvedValue({ svg: '<svg />' }),
});

describe('mermaidRuntime', () => {
  beforeEach(() => {
    __resetMermaidRuntimeForTests();
    vi.unstubAllEnvs();
  });

  afterEach(() => {
    __resetMermaidRuntimeForTests();
    vi.unstubAllEnvs();
  });

  describe('resolveMermaidRuntimeUrl', () => {
    it('returns the pinned mermaid@12.4.1 ESM URL by default', () => {
      const url = resolveMermaidRuntimeUrl();
      expect(url).toBe(DEFAULT_MERMAID_RUNTIME_URL);
      expect(url).toContain('mermaid@12.4.1');
    });

    it('uses VITE_MERMAID_RUNTIME_URL when configured', () => {
      vi.stubEnv('VITE_MERMAID_RUNTIME_URL', 'https://static.internal.example/vendor/mermaid.esm.min.mjs');
      expect(resolveMermaidRuntimeUrl()).toBe(
        'https://static.internal.example/vendor/mermaid.esm.min.mjs',
      );
    });

    it('accepts same-origin relative paths', () => {
      expect(resolveMermaidRuntimeUrl('/vendor/mermaid.esm.min.mjs')).toBe('/vendor/mermaid.esm.min.mjs');
      expect(resolveMermaidRuntimeUrl('./mermaid.esm.min.mjs')).toBe('./mermaid.esm.min.mjs');
      expect(resolveMermaidRuntimeUrl('../assets/mermaid.esm.min.mjs')).toBe('../assets/mermaid.esm.min.mjs');
    });

    it('rejects non-https protocols, protocol-relative URLs, bare specifiers, and control chars', () => {
      const invalidUrls = [
        'http://cdn.example.com/mermaid.esm.min.mjs',
        'javascript:alert(1)',
        'data:text/javascript,export default {}',
        'file:///etc/passwd',
        '//evil.example.com/mermaid.esm.min.mjs',
        '/\\evil.example.com/mermaid.esm.min.mjs',
        'mermaid',
        'https://cdn.example.com/\nmermaid.mjs',
      ];

      for (const candidate of invalidUrls) {
        expect(() => resolveMermaidRuntimeUrl(candidate), candidate).toThrow();
      }
    });
  });

  describe('loadMermaid', () => {
    it('caches the runtime promise across calls', async () => {
      const mod = createMockMermaid();
      const importer = vi.fn(async () => mod);
      __setMermaidImporterForTests(importer);

      const [first, second] = await Promise.all([loadMermaid(), loadMermaid()]);
      expect(first).toBe(mod);
      expect(second).toBe(mod);
      expect(importer).toHaveBeenCalledTimes(1);
      expect(importer).toHaveBeenCalledWith(DEFAULT_MERMAID_RUNTIME_URL);
    });

    it('clears cached promise on failure so subsequent loads can retry', async () => {
      const mod = createMockMermaid();
      const importer = vi
        .fn<(_url: string) => Promise<MermaidModule>>()
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValueOnce(mod);
      __setMermaidImporterForTests(importer);

      await expect(loadMermaid()).rejects.toThrow('offline');
      await expect(loadMermaid()).resolves.toBe(mod);
      expect(importer).toHaveBeenCalledTimes(2);
    });
  });
});
