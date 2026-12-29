import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useMigrationImport } from './useMigrationImport';
import { useAppStore } from '../../../store/useAppStore';
import { importBatchStorage } from '../../../services/importBatchStorage';
import { PROFILES_UPDATED_EVENT } from '../../../services/profileStorage';
import { makeT } from '../../../i18n/useT';
import type { Repository } from '../../../types';

vi.mock('../../../store/useAppStore', async (importOriginal) => importOriginal());

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
}));

vi.mock('../../../hooks/useDialog', () => ({
  useOptionalDialog: () => ({ toast: mocks.toast }),
}));

const t = makeT('en', 'settings');

const EXISTING_REPO: Repository = {
  id: 101,
  name: 'react',
  full_name: 'facebook/react',
  owner: { login: 'facebook', avatar_url: '' },
  description: 'A declarative UI library',
  html_url: 'https://github.com/facebook/react',
  stargazers_count: 220000,
  forks_count: 45000,
  forks: 45000,
  language: 'JavaScript',
  created_at: '2013-05-24T16:15:54Z',
  updated_at: '2026-01-01T00:00:00Z',
  pushed_at: '2026-01-01T00:00:00Z',
  topics: ['ui'],
  ai_tags: ['frontend'],
  custom_category: '',
  custom_description: '',
};

describe('useMigrationImport', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    useAppStore.setState({
      user: { id: 1, login: 'alice', avatar_url: '', name: 'Alice' } as never,
      repositories: [EXISTING_REPO],
      customCategories: [],
    });
  });

  it('guards zero-change applyMigration without writing store or recording a batch', async () => {
    const recordSpy = vi.spyOn(importBatchStorage, 'recordBatch');
    const { result } = renderHook(() => useMigrationImport(t));

    // CSV contains only a new tag for existing repo (no note, no category, no new repo)
    const csvContent = 'full_name,ai_tags\nfacebook/react,ui-lib\n';
    const file = new File([csvContent], 'stars.csv', { type: 'text/csv' });

    await act(async () => {
      await result.current.parseMigrationFile(file);
    });
    expect(result.current.preview).not.toBeNull();

    // Uncheck mergeTags so there are zero effective changes
    let batch: ReturnType<typeof result.current.applyMigration> = null;
    act(() => {
      batch = result.current.applyMigration({
        addNewRepositories: false,
        mergeTags: false,
        mergeCategories: false,
        mergeNotes: true,
      });
    });

    expect(batch).toBeNull();
    expect(recordSpy).not.toHaveBeenCalled();
    expect(result.current.lastAppliedBatch).toBeNull();
    expect(mocks.toast).toHaveBeenCalledWith(
      t('settings:migrationImport.no-effective-changes-toast'),
      'info',
    );
    expect(useAppStore.getState().repositories[0].ai_tags).toEqual(['frontend']);
    recordSpy.mockRestore();
  });

  it('recomputes the plan on apply so reapplying the same preview is idempotent', async () => {
    const recordSpy = vi.spyOn(importBatchStorage, 'recordBatch');
    const { result } = renderHook(() => useMigrationImport(t));

    const csvContent = 'full_name,ai_tags,custom_description\nfacebook/react,ui-lib,new note\n';
    const file = new File([csvContent], 'stars.csv', { type: 'text/csv' });
    await act(async () => {
      await result.current.parseMigrationFile(file);
    });

    const options = {
      addNewRepositories: false,
      mergeTags: true,
      mergeCategories: true,
      mergeNotes: true,
    };
    let firstBatch: ReturnType<typeof result.current.applyMigration> = null;
    act(() => {
      firstBatch = result.current.applyMigration(options);
    });
    expect(firstBatch).not.toBeNull();
    expect(useAppStore.getState().repositories[0].ai_tags).toEqual(['frontend', 'ui-lib']);
    expect(useAppStore.getState().repositories[0].custom_description).toBe('new note');

    let secondBatch: ReturnType<typeof result.current.applyMigration> = null;
    act(() => {
      secondBatch = result.current.applyMigration(options);
    });
    expect(secondBatch).toBeNull();
    expect(useAppStore.getState().repositories).toHaveLength(1);
    expect(useAppStore.getState().repositories[0].ai_tags).toEqual(['frontend', 'ui-lib']);
    expect(useAppStore.getState().repositories[0].custom_description).toBe('new note');
    expect(recordSpy).toHaveBeenCalledTimes(1);
    expect(mocks.toast).toHaveBeenLastCalledWith(
      t('settings:migrationImport.no-effective-changes-toast'),
      'info',
    );
    recordSpy.mockRestore();
  });

  it('does not add a duplicate repository or orphan category when the workspace changed after preview', async () => {
    const { result } = renderHook(() => useMigrationImport(t));

    const csvContent = 'full_name,custom_category\nvitejs/vite,Build Tools\n';
    const file = new File([csvContent], 'stars.csv', { type: 'text/csv' });
    await act(async () => {
      await result.current.parseMigrationFile(file);
    });

    act(() => {
      useAppStore.setState({
        repositories: [
          EXISTING_REPO,
          {
            ...EXISTING_REPO,
            id: 202,
            name: 'vite',
            full_name: 'vitejs/vite',
            custom_category: 'Build Tools',
            category_locked: true,
          },
        ],
      });
    });

    let batch: ReturnType<typeof result.current.applyMigration> = null;
    act(() => {
      batch = result.current.applyMigration({
        addNewRepositories: true,
        mergeTags: true,
        mergeCategories: true,
        mergeNotes: true,
      });
    });

    expect(batch).toBeNull();
    expect(useAppStore.getState().repositories).toHaveLength(2);
    expect(useAppStore.getState().customCategories).toHaveLength(0);
  });

  it('discards an in-flight parse when the active user changes before file reading completes', async () => {
    const { result } = renderHook(() => useMigrationImport(t));
    let resolveText!: (value: string) => void;
    const textPromise = new Promise<string>((resolve) => {
      resolveText = resolve;
    });
    const file = {
      name: 'stars.csv',
      text: () => textPromise,
    } as File;

    let parsePromise!: Promise<boolean>;
    act(() => {
      parsePromise = result.current.parseMigrationFile(file);
    });
    act(() => {
      useAppStore.setState({
        user: { id: 2, login: 'bob', avatar_url: '', name: 'Bob' } as never,
      });
    });

    let parsed = true;
    await act(async () => {
      resolveText('full_name,ai_tags\nfacebook/react,ui-lib\n');
      parsed = await parsePromise;
    });

    expect(parsed).toBe(false);
    expect(result.current.preview).toBeNull();
    expect(result.current.isParsing).toBe(false);
  });

  it('refreshes recentBatches and clears stale preview when active user changes or PROFILES_UPDATED_EVENT fires', async () => {
    const listSpy = vi.spyOn(importBatchStorage, 'listBatches');
    const { result } = renderHook(() => useMigrationImport(t));

    const csvContent = 'full_name,ai_tags\nfacebook/react,ui-lib\n';
    const file = new File([csvContent], 'stars.csv', { type: 'text/csv' });

    await act(async () => {
      await result.current.parseMigrationFile(file);
    });
    expect(result.current.preview).not.toBeNull();
    listSpy.mockClear();

    // 1. Account switch clears preview and refreshes recentBatches
    act(() => {
      useAppStore.setState({
        user: { id: 2, login: 'bob', avatar_url: '', name: 'Bob' } as never,
      });
    });

    expect(result.current.preview).toBeNull();
    expect(result.current.lastAppliedBatch).toBeNull();
    expect(listSpy).toHaveBeenCalledTimes(1);

    // 2. Parse again, then dispatch PROFILES_UPDATED_EVENT
    await act(async () => {
      await result.current.parseMigrationFile(file);
    });
    expect(result.current.preview).not.toBeNull();
    listSpy.mockClear();

    act(() => {
      window.dispatchEvent(new CustomEvent(PROFILES_UPDATED_EVENT));
    });

    expect(result.current.preview).toBeNull();
    expect(listSpy).toHaveBeenCalledTimes(1);
    listSpy.mockRestore();
  });
});
