import { useCallback, useMemo, useState } from 'react';
import {
  extractTemplateVariables,
  renderTemplate,
  type GistTemplateVariable,
} from '../application/gistTemplate';
import { detectGistPreviewKind, type GistPreviewKind } from '../application/gistPreview';

export type GistFileViewMode = 'source' | 'filled' | 'preview';

export interface UseGistTemplatePreviewInput {
  /** Unique identifier for the currently selected file (e.g., gistId:filename:rawUrl). */
  fileKey: string | null;
  filename: string;
  language?: string | null;
  content: string;
  /** Must be true only when full file content is loaded (not truncated / not loading). */
  isContentReady: boolean;
}

export interface UseGistTemplatePreviewResult {
  variables: GistTemplateVariable[];
  hasVariables: boolean;
  hasModifiedVariables: boolean;
  values: Record<string, string>;
  multilineFields: Record<string, boolean>;
  isVariableBarExpanded: boolean;
  renderedContent: string;
  previewKind: GistPreviewKind | null;
  viewMode: GistFileViewMode;
  setVariableValue: (name: string, value: string) => void;
  toggleMultiline: (name: string) => void;
  resetVariables: () => void;
  toggleVariableBar: () => void;
  setViewMode: (mode: GistFileViewMode) => void;
}

interface TemplatePreviewState {
  fileKey: string | null;
  values: Record<string, string>;
  multilineFields: Record<string, boolean>;
  isVariableBarExpanded: boolean;
  viewMode: GistFileViewMode;
}

function buildDefaultValues(variables: GistTemplateVariable[]): Record<string, string> {
  return Object.fromEntries(variables.map((variable) => [variable.name, variable.defaultValue]));
}

function createTemplatePreviewState(
  fileKey: string | null,
  variables: GistTemplateVariable[],
): TemplatePreviewState {
  return {
    fileKey,
    values: buildDefaultValues(variables),
    multilineFields: {},
    isVariableBarExpanded: true,
    viewMode: 'source',
  };
}

function reconcileTemplatePreviewState(
  previous: TemplatePreviewState,
  fileKey: string | null,
  variables: GistTemplateVariable[],
  previewKind: GistPreviewKind | null,
): TemplatePreviewState {
  if (previous.fileKey !== fileKey) {
    return createTemplatePreviewState(fileKey, variables);
  }

  let next = previous;
  const hasAllVariables =
    Object.keys(previous.values).length === variables.length &&
    variables.every((variable) => Object.hasOwn(previous.values, variable.name));
  if (!hasAllVariables) {
    next = {
      ...next,
      values: Object.fromEntries(
        variables.map((variable): [string, string] => [
          variable.name,
          Object.hasOwn(previous.values, variable.name)
            ? previous.values[variable.name]
            : variable.defaultValue,
        ]),
      ),
    };
  }
  if (!previewKind && next.viewMode === 'preview') {
    next = { ...next, viewMode: 'source' };
  }
  if (variables.length === 0 && next.viewMode === 'filled') {
    next = { ...next, viewMode: 'source' };
  }
  return next;
}

export function useGistTemplatePreview({
  fileKey,
  filename,
  language,
  content,
  isContentReady,
}: UseGistTemplatePreviewInput): UseGistTemplatePreviewResult {
  const variables = useMemo(
    () => (isContentReady ? extractTemplateVariables(content) : []),
    [content, isContentReady],
  );

  const hasVariables = variables.length > 0;

  const previewKind = useMemo(
    () => (isContentReady && filename ? detectGistPreviewKind(filename, language) : null),
    [filename, language, isContentReady],
  );

  const [storedState, setStoredState] = useState<TemplatePreviewState>(() =>
    createTemplatePreviewState(fileKey, variables),
  );
  const currentState = reconcileTemplatePreviewState(storedState, fileKey, variables, previewKind);
  if (currentState !== storedState) {
    setStoredState(currentState);
  }
  const { values, multilineFields, isVariableBarExpanded, viewMode } = currentState;

  const setVariableValue = useCallback((name: string, value: string) => {
    setStoredState((previous) => ({
      ...previous,
      values: { ...previous.values, [name]: value },
      viewMode: previous.viewMode === 'source' ? 'filled' : previous.viewMode,
    }));
  }, []);

  const toggleMultiline = useCallback((name: string) => {
    setStoredState((previous) => ({
      ...previous,
      multilineFields: {
        ...previous.multilineFields,
        [name]: !(Object.hasOwn(previous.multilineFields, name) && previous.multilineFields[name]),
      },
    }));
  }, []);

  const resetVariables = useCallback(() => {
    setStoredState((previous) => ({ ...previous, values: buildDefaultValues(variables) }));
  }, [variables]);

  const toggleVariableBar = useCallback(() => {
    setStoredState((previous) => ({
      ...previous,
      isVariableBarExpanded: !previous.isVariableBarExpanded,
    }));
  }, []);

  const setViewMode = useCallback(
    (mode: GistFileViewMode) => {
      if (mode === 'preview' && !previewKind) return;
      if (mode === 'filled' && !hasVariables) return;
      setStoredState((previous) => ({ ...previous, viewMode: mode }));
    },
    [hasVariables, previewKind],
  );

  const hasModifiedVariables = useMemo(
    () => variables.some((variable) => (values[variable.name] ?? '') !== variable.defaultValue),
    [variables, values],
  );

  const renderedContent = useMemo(
    () => (hasVariables ? renderTemplate(content, values) : content),
    [content, hasVariables, values],
  );

  const effectiveViewMode: GistFileViewMode =
    viewMode === 'preview' && !previewKind
      ? 'source'
      : viewMode === 'filled' && !hasVariables
        ? 'source'
        : viewMode;

  return {
    variables,
    hasVariables,
    hasModifiedVariables,
    values,
    multilineFields,
    isVariableBarExpanded,
    renderedContent,
    previewKind,
    viewMode: effectiveViewMode,
    setVariableValue,
    toggleMultiline,
    resetVariables,
    toggleVariableBar,
    setViewMode,
  };
}
