import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useGistTemplatePreview, type UseGistTemplatePreviewInput } from './useGistTemplatePreview';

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
    expect(result.current.hasModifiedVariables).toBe(false);
    expect(result.current.previewKind).toBe('markdown');
    expect(result.current.viewMode).toBe('source');
    expect(result.current.values).toEqual({ host: '127.0.0.1', port: '5432' });
    expect(result.current.renderedContent).toBe('psql -h 127.0.0.1 -p 5432');

    act(() => {
      result.current.setVariableValue('host', '10.0.1.24');
      result.current.toggleMultiline('host');
    });

    expect(result.current.hasModifiedVariables).toBe(true);
    expect(result.current.viewMode).toBe('filled');
    expect(result.current.renderedContent).toBe('psql -h 10.0.1.24 -p 5432');
    expect(result.current.multilineFields.host).toBe(true);

    act(() => {
      result.current.setViewMode('preview');
    });
    expect(result.current.viewMode).toBe('preview');

    act(() => {
      result.current.resetVariables();
    });

    expect(result.current.hasModifiedVariables).toBe(false);
    expect(result.current.values.host).toBe('127.0.0.1');
    expect(result.current.renderedContent).toBe('psql -h 127.0.0.1 -p 5432');
  });

  it('preserves unfilled no-default placeholders and supports switching between source and filled modes', () => {
    const { result } = renderHook(() =>
      useGistTemplatePreview({
        fileKey: 'g1:env.sh:',
        filename: 'env.sh',
        language: 'Shell',
        content: 'export HOST={{host:localhost}} TOKEN={{api_token}}',
        isContentReady: true,
      }),
    );

    expect(result.current.viewMode).toBe('source');
    expect(result.current.hasModifiedVariables).toBe(false);
    expect(result.current.renderedContent).toBe('export HOST=localhost TOKEN={{api_token}}');

    act(() => {
      result.current.setViewMode('filled');
    });
    expect(result.current.viewMode).toBe('filled');

    act(() => {
      result.current.setVariableValue('api_token', 'sec_123');
    });
    expect(result.current.hasModifiedVariables).toBe(true);
    expect(result.current.renderedContent).toBe('export HOST=localhost TOKEN=sec_123');

    act(() => {
      result.current.setViewMode('source');
      result.current.toggleVariableBar();
    });
    expect(result.current.viewMode).toBe('source');
    expect(result.current.isVariableBarExpanded).toBe(false);
  });

  it('ignores filled viewMode when the file has no template variables', () => {
    const { result } = renderHook(() =>
      useGistTemplatePreview({
        fileKey: 'g1:plain.ts:',
        filename: 'plain.ts',
        language: 'TypeScript',
        content: 'const msg = "{{user.name}}";',
        isContentReady: true,
      }),
    );

    expect(result.current.hasVariables).toBe(false);
    act(() => {
      result.current.setViewMode('filled');
    });
    expect(result.current.viewMode).toBe('source');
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

  it('resets values to the new file defaults when switching files with the same variable name', () => {
    const { result, rerender } = renderHook(
      (props: UseGistTemplatePreviewInput) => useGistTemplatePreview(props),
      {
        initialProps: {
          fileKey: 'g1:a.md:',
          filename: 'a.md',
          language: 'Markdown',
          content: 'host={{host:first}}',
          isContentReady: true,
        },
      },
    );

    act(() => {
      result.current.setVariableValue('host', 'edited');
      result.current.toggleMultiline('host');
      result.current.setViewMode('preview');
    });
    expect(result.current.renderedContent).toBe('host=edited');
    expect(result.current.viewMode).toBe('preview');

    rerender({
      fileKey: 'g1:b.md:',
      filename: 'b.md',
      language: 'Markdown',
      content: 'host={{host:second}}',
      isContentReady: true,
    });

    expect(result.current.values.host).toBe('second');
    expect(result.current.renderedContent).toBe('host=second');
    expect(result.current.multilineFields.host).toBeUndefined();
    expect(result.current.viewMode).toBe('source');
  });

  it('keeps prototype-colliding variable names as own map entries', () => {
    const { result } = renderHook(() =>
      useGistTemplatePreview({
        fileKey: 'g1:template.txt:',
        filename: 'template.txt',
        content: '{{__proto__:fallback}} {{toString:other}}',
        isContentReady: true,
      }),
    );

    expect(Object.hasOwn(result.current.values, '__proto__')).toBe(true);
    expect(result.current.values.__proto__).toBe('fallback');
    expect(result.current.renderedContent).toBe('fallback other');

    act(() => {
      result.current.toggleMultiline('toString');
      result.current.setVariableValue('__proto__', 'custom');
    });
    expect(result.current.multilineFields.toString).toBe(true);
    expect(result.current.renderedContent).toBe('custom other');
  });
});
