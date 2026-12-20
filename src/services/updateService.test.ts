import { afterEach, describe, expect, it, vi } from 'vitest';
import { UpdateCheckError, UpdateService, isUpdateCheckError } from './updateService';

describe('UpdateService', () => {
  afterEach(() => {
    vi.mocked(window.fetch).mockReset();
  });

  it('throws NETWORK_ERROR when fetch rejects', async () => {
    vi.mocked(window.fetch).mockRejectedValueOnce(new TypeError('Failed to fetch'));

    const err = await UpdateService.checkForUpdates().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UpdateCheckError);
    expect(isUpdateCheckError(err)).toBe(true);
    expect((err as UpdateCheckError).code).toBe('NETWORK_ERROR');
  });

  it('throws HTTP_ERROR with status when response is not ok', async () => {
    vi.mocked(window.fetch).mockResolvedValueOnce({
      ok: false,
      status: 503,
      text: async () => 'Service Unavailable',
    } as unknown as Response);

    const err = await UpdateService.checkForUpdates().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UpdateCheckError);
    expect((err as UpdateCheckError).code).toBe('HTTP_ERROR');
    expect((err as UpdateCheckError).status).toBe(503);
    expect((err as UpdateCheckError).message).not.toContain('HTTP error! status:');
  });

  it('throws PARSE_ERROR without hardcoded Chinese when XML fails to parse', async () => {
    vi.mocked(window.fetch).mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: async () => '<versions><version><number>99.0.0</versions>',
    } as unknown as Response);

    const err = await UpdateService.checkForUpdates().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UpdateCheckError);
    expect((err as UpdateCheckError).code).toBe('PARSE_ERROR');
    expect((err as UpdateCheckError).message).not.toContain('XML解析失败');
  });

  it('returns latest version when a newer release exists in XML', async () => {
    vi.mocked(window.fetch).mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: async () => `
        <versions>
          <version>
            <number>99.0.0</number>
            <releaseDate>2026-12-01</releaseDate>
            <downloadUrl>https://example.com/v99.0.0</downloadUrl>
            <changelog>
              <item>Improved update checks</item>
            </changelog>
          </version>
        </versions>
      `,
    } as unknown as Response);

    const result = await UpdateService.checkForUpdates();
    expect(result.hasUpdate).toBe(true);
    expect(result.latestVersion).toEqual({
      number: '99.0.0',
      releaseDate: '2026-12-01',
      downloadUrl: 'https://example.com/v99.0.0',
      changelog: ['Improved update checks'],
    });
  });

  it('returns hasUpdate false when feed has no newer version', async () => {
    vi.mocked(window.fetch).mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: async () => `
        <versions>
          <version>
            <number>0.0.1</number>
            <releaseDate>2024-01-01</releaseDate>
            <downloadUrl>https://example.com/v0.0.1</downloadUrl>
          </version>
        </versions>
      `,
    } as unknown as Response);

    const result = await UpdateService.checkForUpdates();
    expect(result.hasUpdate).toBe(false);
    expect(result.latestVersion).toBeUndefined();
  });
});
