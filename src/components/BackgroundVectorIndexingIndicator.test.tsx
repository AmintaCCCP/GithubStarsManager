import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BackgroundVectorIndexingIndicator } from './BackgroundVectorIndexingIndicator';
import { vectorIndexingJobController } from '../hooks/vectorIndexingJobController';
import { NAVIGATE_SETTINGS_TAB_EVENT, PENDING_SETTINGS_TAB_KEY } from '../hooks/useWebHashRouting';

const mocks = vi.hoisted(() => ({
  setCurrentView: vi.fn(),
  setSettingsReturnView: vi.fn(),
  storeState: {
    language: 'en' as const,
    currentView: 'repositories' as string,
    setCurrentView: vi.fn(),
    setSettingsReturnView: vi.fn(),
    vectorIndexingState: {
      isIndexing: false,
      phase: null as 'readme' | 'embedding' | 'uploading' | null,
      phaseDone: 0,
      phaseTotal: 0,
      result: null,
    },
  },
}));

vi.mock('../store/useAppStore', () => {
  const useAppStore = (selector?: (state: typeof mocks.storeState) => unknown) =>
    selector ? selector(mocks.storeState) : mocks.storeState;
  useAppStore.getState = () => mocks.storeState;
  return { useAppStore };
});

describe('BackgroundVectorIndexingIndicator', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    vectorIndexingJobController._resetForTests();
    mocks.storeState.currentView = 'repositories';
    mocks.storeState.setCurrentView = mocks.setCurrentView;
    mocks.storeState.setSettingsReturnView = mocks.setSettingsReturnView;
    mocks.storeState.vectorIndexingState = {
      isIndexing: false,
      phase: null,
      phaseDone: 0,
      phaseTotal: 0,
      result: null,
    };
  });

  afterEach(() => {
    vectorIndexingJobController._resetForTests();
    vi.restoreAllMocks();
  });

  it('renders nothing when vector indexing is idle', () => {
    const { container } = render(<BackgroundVectorIndexingIndicator />);
    expect(container.firstChild).toBeNull();
  });

  it('renders floating progress card when indexing is active outside Vector Search settings', () => {
    mocks.storeState.currentView = 'settings';
    mocks.storeState.vectorIndexingState = {
      isIndexing: true,
      phase: 'embedding',
      phaseDone: 184,
      phaseTotal: 420,
      result: null,
    };

    render(<BackgroundVectorIndexingIndicator />);

    expect(screen.getByRole('status')).toHaveAttribute('data-overlay-item', 'vector-indexing');
    expect(screen.getByText('Vector indexing · In progress')).toBeInTheDocument();
    expect(screen.getByText('184 / 420')).toBeInTheDocument();
    expect(screen.getByText('Generating embeddings · 44%')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Abort' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Return to Vector Search' })).toBeInTheDocument();
  });

  it('hides itself when user is on Settings and VectorSearchSettings panel is mounted', () => {
    mocks.storeState.currentView = 'settings';
    mocks.storeState.vectorIndexingState = {
      isIndexing: true,
      phase: 'uploading',
      phaseDone: 10,
      phaseTotal: 20,
      result: null,
    };

    const unregister = vectorIndexingJobController.registerSettingsPanelMount();
    const { container, rerender } = render(<BackgroundVectorIndexingIndicator />);
    expect(container.firstChild).toBeNull();

    // Switching away from settings view reveals the indicator even if keep-alive keeps panel mounted
    mocks.storeState.currentView = 'repositories';
    rerender(<BackgroundVectorIndexingIndicator />);
    expect(screen.getByText('Vector indexing · In progress')).toBeInTheDocument();

    // Returning to settings while panel is unmounted (e.g. General tab) keeps indicator visible
    act(() => {
      unregister();
    });
    mocks.storeState.currentView = 'settings';
    rerender(<BackgroundVectorIndexingIndicator />);
    expect(screen.getByText('Vector indexing · In progress')).toBeInTheDocument();
  });

  it('aborts the active singleton job when Abort is clicked', () => {
    const abortSpy = vi.spyOn(vectorIndexingJobController, 'abortIndexing');
    mocks.storeState.vectorIndexingState = {
      isIndexing: true,
      phase: 'readme',
      phaseDone: 3,
      phaseTotal: 10,
      result: null,
    };

    render(<BackgroundVectorIndexingIndicator />);
    fireEvent.click(screen.getByRole('button', { name: 'Abort' }));
    expect(abortSpy).toHaveBeenCalledTimes(1);
  });

  it('navigates to Settings -> Vector Search when Return to Vector Search is clicked', () => {
    const navigateListener = vi.fn();
    window.addEventListener(NAVIGATE_SETTINGS_TAB_EVENT, navigateListener);
    mocks.storeState.vectorIndexingState = {
      isIndexing: true,
      phase: null,
      phaseDone: 0,
      phaseTotal: 0,
      result: null,
    };

    render(<BackgroundVectorIndexingIndicator />);
    fireEvent.click(screen.getByRole('button', { name: 'Return to Vector Search' }));

    expect(sessionStorage.getItem(PENDING_SETTINGS_TAB_KEY)).toBe('vectorSearch');
    expect(mocks.setSettingsReturnView).toHaveBeenCalledWith('repositories');
    expect(mocks.setCurrentView).toHaveBeenCalledWith('settings');
    expect(navigateListener).toHaveBeenCalledTimes(1);
    const event = navigateListener.mock.calls[0][0] as CustomEvent<{ tab: string }>;
    expect(event.detail).toEqual({ tab: 'vectorSearch' });

    window.removeEventListener(NAVIGATE_SETTINGS_TAB_EVENT, navigateListener);
  });

  it('does not overwrite settingsReturnView when already on settings view', () => {
    mocks.storeState.currentView = 'settings';
    mocks.storeState.vectorIndexingState = {
      isIndexing: true,
      phase: 'embedding',
      phaseDone: 2,
      phaseTotal: 10,
      result: null,
    };

    render(<BackgroundVectorIndexingIndicator />);
    fireEvent.click(screen.getByRole('button', { name: 'Return to Vector Search' }));

    expect(mocks.setSettingsReturnView).not.toHaveBeenCalled();
    expect(mocks.setCurrentView).toHaveBeenCalledWith('settings');
  });
});
