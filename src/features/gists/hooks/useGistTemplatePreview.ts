import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  extractTemplateVariables,
  renderTemplate,
  type GistTemplateVariable,
} from '../application/gistTemplate';
import { detectGistPreviewKind, type GistPreviewKind } from '../application/gistPreview';

export type GistFileViewMode = 'source' | 'preview';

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

function buildDefaultValues(variables: GistTemplateVariable[]): Record<string, string> {
  const next: Record<string, string> = {};
  for (const variable of variables) {
    next[variable.name] = variable.defaultValue;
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

  const variablesSignature = useMemo(
    () => variables.map((v) => `${v.name}=${v.defaultValue}`).join('\0'),
    [variables],
  );

  const [values, setValues] = useState<Record<string, string>>(() => buildDefaultValues(variables));
  const [multilineFields, setMultilineFields] = useState<Record<string, boolean>>({});
  const [isVariableBarExpanded, setIsVariableBarExpanded] = useState<boolean>(true);
  const [viewMode, setViewModeState] = useState<GistFileViewMode>('source');

  // Reset variable values, multiline flags, and view mode whenever switching files.
  useEffect(() => {
    setValues(buildDefaultValues(variables));
    setMultilineFields({});
    setIsVariableBarExpanded(true);
    setViewModeState('source');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileKey]);

  // Sync defaults when async raw content finishes loading for the same fileKey.
  useEffect(() => {
    setValues((previous) => {
      const next: Record<string, string> = {};
      for (const variable of variables) {
        next[variable.name] = Object.hasOwn(previous, variable.name)
          ? previous[variable.name]
          : variable.defaultValue;
      }
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [variablesSignature]);

  // Fall back to source mode if preview becomes unavailable.
  useEffect(() => {
    if (!previewKind) {
      setViewModeState('source');
    }
  }, [previewKind]);

  const setVariableValue = useCallback((name: string, value: string) => {
    setValues((previous) => ({ ...previous, [name]: value }));
  }, []);

  const toggleMultiline = useCallback((name: string) => {
    setMultilineFields((previous) => ({ ...previous, [name]: !previous[name] }));
  }, []);

  const resetVariables = useCallback(() => {
    setValues(buildDefaultValues(variables));
  }, [variables]);

  const toggleVariableBar = useCallback(() => {
    setIsVariableBarExpanded((previous) => !previous);
  }, []);

  const setViewMode = useCallback(
    (mode: GistFileViewMode) => {
      if (mode === 'preview' && !previewKind) return;
      setViewModeState(mode);
    },
    [previewKind],
  );

  const renderedContent = useMemo(
    () => (hasVariables ? renderTemplate(content, values) : content),
    [content, hasVariables, values],
  );

  return {
    variables,
    hasVariables,
    values,
    multilineFields,
    isVariableBarExpanded,
    renderedContent,
    previewKind,
    viewMode: previewKind ? viewMode : 'source',
    setVariableValue,
    toggleMultiline,
    resetVariables,
    toggleVariableBar,
    setViewMode,
  };
}
