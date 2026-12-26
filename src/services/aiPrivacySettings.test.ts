import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getAIPrivacySettings,
  getExcludePersonalNotesFromRemoteAI,
  setExcludePersonalNotesFromRemoteAI,
  subscribeAIPrivacySettings,
} from './aiPrivacySettings';
import { buildEmbeddingText } from './vectorSearchService';
import { buildCrossEncoderDocument } from './crossEncoderReranker';
import type { Repository } from '../types';

const sampleRepo: Repository = {
  id: 101,
  name: 'awesome-rag',
  full_name: 'acme/awesome-rag',
  description: 'A fast local RAG toolkit',
  html_url: 'https://github.com/acme/awesome-rag',
  stargazers_count: 1200,
  forks_count: 80,
  forks: 80,
  language: 'TypeScript',
  topics: ['rag', 'ai'],
  created_at: '2025-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  pushed_at: '2026-01-01T00:00:00Z',
  owner: { login: 'acme', avatar_url: 'https://example.com/a.png' },
  custom_notes: 'SECRET_INTERNAL_TOKEN_DO_NOT_LEAK',
};

describe('aiPrivacySettings', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('defaults excludePersonalNotesFromRemoteAI to false and persists updates', () => {
    expect(getExcludePersonalNotesFromRemoteAI()).toBe(false);
    expect(getAIPrivacySettings()).toEqual({ excludePersonalNotesFromRemoteAI: false });

    const listener = vi.fn();
    const unsubscribe = subscribeAIPrivacySettings(listener);

    setExcludePersonalNotesFromRemoteAI(true);
    expect(getExcludePersonalNotesFromRemoteAI()).toBe(true);
    expect(listener).toHaveBeenCalledWith({ excludePersonalNotesFromRemoteAI: true });

    unsubscribe();
    setExcludePersonalNotesFromRemoteAI(false);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('omits custom_notes from buildEmbeddingText and buildCrossEncoderDocument when enabled', () => {
    setExcludePersonalNotesFromRemoteAI(false);
    expect(buildEmbeddingText(sampleRepo)).toContain('SECRET_INTERNAL_TOKEN_DO_NOT_LEAK');
    expect(buildCrossEncoderDocument(sampleRepo)).toContain('SECRET_INTERNAL_TOKEN_DO_NOT_LEAK');

    setExcludePersonalNotesFromRemoteAI(true);
    expect(buildEmbeddingText(sampleRepo)).not.toContain('SECRET_INTERNAL_TOKEN_DO_NOT_LEAK');
    expect(buildCrossEncoderDocument(sampleRepo)).not.toContain(
      'SECRET_INTERNAL_TOKEN_DO_NOT_LEAK',
    );
  });
});
