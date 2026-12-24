import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToastOptions } from '../components/ui/Toast';
import type { AIConfig, WebDAVConfig } from '../types';
import {
  getAIConfigStatus,
  requireActiveAIConfig,
  requireActiveWebDAVConfig,
} from './configGuards';

const mocks = vi.hoisted(() => ({
  navigateToSettingsTab: vi.fn(),
}));

vi.mock('./settingsNavigation', () => ({
  navigateToSettingsTab: mocks.navigateToSettingsTab,
}));

const validAIConfig: AIConfig = {
  id: 'ai-1',
  name: 'Primary AI',
  apiType: 'openai',
  baseUrl: 'https://api.example.com/v1',
  apiKey: 'sk-valid-key',
  model: 'gpt-4o-mini',
  isActive: true,
};

const validWebDAVConfig: WebDAVConfig = {
  id: 'webdav-1',
  name: 'Primary WebDAV',
  url: 'https://dav.example.com',
  username: 'alice',
  password: 'secret',
  path: '/stars',
  isActive: true,
};

describe('requireActiveAIConfig', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns the active AI config without toasting when complete and valid', () => {
    const toast = vi.fn();
    const result = requireActiveAIConfig({
      aiConfigs: [validAIConfig],
      activeAIConfig: 'ai-1',
      toast,
      language: 'en',
    });

    expect(result).toBe(validAIConfig);
    expect(toast).not.toHaveBeenCalled();
  });

  it('emits an actionable error toast opening the ai Settings tab when no active config exists', () => {
    const toast = vi.fn();
    const result = requireActiveAIConfig({
      aiConfigs: [],
      activeAIConfig: null,
      toast,
      language: 'en',
    });

    expect(result).toBeNull();
    expect(toast).toHaveBeenCalledWith(
      'Please configure AI service in Settings first.',
      'error',
      expect.objectContaining({
        action: expect.objectContaining({
          label: 'Open AI Settings',
          onClick: expect.any(Function),
        }),
      }),
    );

    const options = toast.mock.calls[0][2] as ToastOptions;
    options.action?.onClick();
    expect(mocks.navigateToSettingsTab).toHaveBeenCalledWith('ai');
  });

  it.each(['decrypt_failed', 'empty'] as const)(
    'emits an actionable error toast when apiKeyStatus is %s',
    (apiKeyStatus) => {
      const toast = vi.fn();
      const result = requireActiveAIConfig({
        aiConfigs: [{ ...validAIConfig, apiKey: '', apiKeyStatus }],
        activeAIConfig: 'ai-1',
        toast,
        language: 'en',
      });

      expect(result).toBeNull();
      expect(toast).toHaveBeenCalledWith(
        'The AI service API key could not be decrypted or is empty. Please re-enter and save it in Settings.',
        'error',
        expect.objectContaining({
          action: expect.objectContaining({
            label: 'Open AI Settings',
            onClick: expect.any(Function),
          }),
        }),
      );
      const options = toast.mock.calls[0][2] as ToastOptions;
      options.action?.onClick();
      expect(mocks.navigateToSettingsTab).toHaveBeenCalledWith('ai');
    },
  );

  it.each(['decrypt_failed', 'empty'] as const)(
    'accepts a usable locally entered apiKey even when the synced apiKeyStatus is stale (%s)',
    (apiKeyStatus) => {
      const toast = vi.fn();
      const config = { ...validAIConfig, apiKeyStatus };
      const result = requireActiveAIConfig({
        aiConfigs: [config],
        activeAIConfig: 'ai-1',
        toast,
        language: 'en',
      });

      expect(result).toBe(config);
      expect(toast).not.toHaveBeenCalled();
    },
  );

  it.each([
    { baseUrl: '' },
    { apiKey: '' },
    { model: '' },
    { baseUrl: '   ' },
    { apiKey: '\t' },
    { model: ' \n ' },
  ])('emits an actionable error toast when required field is missing (%o)', (override) => {
    const toast = vi.fn();
    const result = requireActiveAIConfig({
      aiConfigs: [{ ...validAIConfig, ...override }],
      activeAIConfig: 'ai-1',
      toast,
      language: 'en',
    });

    expect(result).toBeNull();
    expect(toast).toHaveBeenCalledWith(
      'AI service configuration is incomplete. Please check API endpoint, API key, and model name.',
      'error',
      expect.objectContaining({
        action: expect.objectContaining({
          label: 'Open AI Settings',
          onClick: expect.any(Function),
        }),
      }),
    );
  });
});

describe('requireActiveWebDAVConfig', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns the active WebDAV config when present', () => {
    const toast = vi.fn();
    const result = requireActiveWebDAVConfig({
      activeConfig: validWebDAVConfig,
      toast,
      language: 'en',
    });

    expect(result).toBe(validWebDAVConfig);
    expect(toast).not.toHaveBeenCalled();
  });

  it.each([
    { url: '' },
    { username: '' },
    { password: '' },
    { path: '' },
    { url: '   ' },
    { username: ' \t ' },
    { password: '  ' },
    { path: '  ' },
    { url: 'dav.example.com' },
    { path: 'stars' },
  ])('rejects an incomplete or malformed WebDAV config (%o)', (override) => {
    const toast = vi.fn();
    const result = requireActiveWebDAVConfig({
      activeConfig: { ...validWebDAVConfig, ...override },
      toast,
      language: 'en',
    });

    expect(result).toBeNull();
    expect(toast).toHaveBeenCalledWith(
      'Please configure and activate WebDAV service first.',
      'error',
      expect.objectContaining({
        action: expect.objectContaining({
          label: 'Configure WebDAV',
          onClick: expect.any(Function),
        }),
      }),
    );
  });

  it('resolves the active config from the config list when no activeConfig object is passed', () => {
    const toast = vi.fn();
    const result = requireActiveWebDAVConfig({
      webdavConfigs: [validWebDAVConfig],
      activeWebDAVConfig: 'webdav-1',
      toast,
      language: 'en',
    });

    expect(result).toBe(validWebDAVConfig);
    expect(toast).not.toHaveBeenCalled();
  });

  it('emits an actionable error toast opening the webdav Settings tab when missing', () => {
    const toast = vi.fn();
    const result = requireActiveWebDAVConfig({
      activeConfig: undefined,
      toast,
      language: 'en',
    });

    expect(result).toBeNull();
    expect(toast).toHaveBeenCalledWith(
      'Please configure and activate WebDAV service first.',
      'error',
      expect.objectContaining({
        action: expect.objectContaining({
          label: 'Configure WebDAV',
          onClick: expect.any(Function),
        }),
      }),
    );

    const options = toast.mock.calls[0][2] as ToastOptions;
    options.action?.onClick();
    expect(mocks.navigateToSettingsTab).toHaveBeenCalledWith('webdav');
  });
});

describe('getAIConfigStatus', () => {
  it('returns configured status with activeConfig when valid', () => {
    expect(getAIConfigStatus([validAIConfig], 'ai-1')).toEqual({
      isConfigured: true,
      reason: 'ready',
      activeConfig: validAIConfig,
    });
  });

  it('returns missing when no active AI config exists', () => {
    expect(getAIConfigStatus([], null)).toEqual({
      isConfigured: false,
      reason: 'missing',
      activeConfig: null,
    });
  });

  it('returns key_invalid when apiKeyStatus is decrypt_failed and apiKey is empty', () => {
    const config = { ...validAIConfig, apiKey: '', apiKeyStatus: 'decrypt_failed' as const };
    expect(getAIConfigStatus([config], 'ai-1')).toEqual({
      isConfigured: false,
      reason: 'key_invalid',
      activeConfig: null,
    });
  });

  it('returns incomplete when a required field is blank', () => {
    const config = { ...validAIConfig, model: '   ' };
    expect(getAIConfigStatus([config], 'ai-1')).toEqual({
      isConfigured: false,
      reason: 'incomplete',
      activeConfig: null,
    });
  });
});
