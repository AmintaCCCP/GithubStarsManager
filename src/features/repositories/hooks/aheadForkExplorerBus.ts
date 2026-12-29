import { useSyncExternalStore } from 'react';
import type { Repository } from '../../../types';

type Listener = () => void;

interface AheadForkExplorerSessionState {
  isOpen: boolean;
  repository: Repository | null;
}

let sessionState: AheadForkExplorerSessionState = {
  isOpen: false,
  repository: null,
};

const listeners = new Set<Listener>();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function openAheadForkExplorer(repository: Repository): void {
  sessionState = {
    isOpen: true,
    repository,
  };
  emit();
}

export function closeAheadForkExplorer(): void {
  if (!sessionState.isOpen && sessionState.repository === null) return;
  sessionState = {
    isOpen: false,
    repository: null,
  };
  emit();
}

export function getAheadForkExplorerSession(): AheadForkExplorerSessionState {
  return sessionState;
}

function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useAheadForkExplorerSession(): AheadForkExplorerSessionState {
  return useSyncExternalStore(subscribe, getAheadForkExplorerSession, getAheadForkExplorerSession);
}
