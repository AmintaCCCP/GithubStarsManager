import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useGistTemplatePreview } from './useGistTemplatePreview';

describe('useGistTemplatePreview', () => {
  it('extracts template variables, updates values, toggles multiline, and resets defaults', () => {
    const { result } = renderHook(() =>
      useGistTemplatePreview({
        fileKey: 'g1:deploy.md:',
        filename: 'deploy.md',
        language: 'Markdown',
        content: 'psql -h {{host:127.0.0.1}} -p {{port:5432}}',
        isContentReady: true,
      }),
    );

    expect(result.current.hasVariables).toBe(true);
    expect(result.current.previewKind).toBe('markdown');
    expect(result.current.values).toEqual({ host: '127.0.0.1', port: '5432' });
    expect(result.current.renderedContent).toBe('psql -h 127.0.0.1 -p 5432');

    act(() => {
      result.current.setVariableValue('host', '10.0.1.24');
      result.current.toggleMultiline('host');
      result.current.setViewMode('preview');
    });

    expect(result.current.renderedContent).toBe('psql -h 10.0.1.24 -p 5432');
    expect(result.current.multilineFields.host).toBe(true);
    expect(result.current.viewMode).toBe('preview');

    act(() => {
      result.current.resetVariables();
    });

    expect(result.current.values.host).toBe('127.0.0.1');
    expect(result.current.renderedContent).toBe('psql -h 127.0.0.1 -p 5432');
  });

  it('disables variable extraction and preview when content is not ready', () => {
    const { result } = renderHook(() =>
      useGistTemplatePreview({
        fileKey: 'g1:big.md:',
        filename: 'big.md',
        language: 'Markdown',
        content: '{{host:localhost}}',
        isContentReady: false,
      }),
    );

    expect(result.current.hasVariables).toBe(false);
    expect(result.current.previewKind).toBeNull();
    expect(result.current.viewMode).toBe('source');
  });
});
