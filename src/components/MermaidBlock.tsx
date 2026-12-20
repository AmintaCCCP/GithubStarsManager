import React, { memo, useEffect, useState } from 'react';
import { useAppStore } from '../store/useAppStore';
import { resolveTheme } from '../store/selectors';
import { useT } from '../i18n/useT';
import { loadMermaid, type MermaidModule } from './mermaidRuntime';

const initializedThemes = new WeakMap<MermaidModule, 'light' | 'dark'>();
let renderCounter = 0;

interface MermaidErrorState {
  kind: 'load' | 'render';
  message: string;
}

/**
 * Renders a ```mermaid fenced block as an SVG diagram.
 *
 * The pinned Mermaid v12 ESM runtime is loaded lazily on demand from an
 * external URL (or VITE_MERMAID_RUNTIME_URL override) outside the Vite bundle.
 * The SVG is produced by mermaid.render() with securityLevel 'strict'
 * (mermaid sanitizes its own output), so injecting it via
 * dangerouslySetInnerHTML is safe. When offline or when diagram syntax is
 * invalid, a localized fallback renders the raw Mermaid source code.
 */
const MermaidBlock: React.FC<{ code: string }> = ({ code }) => {
  const theme = useAppStore((state) => resolveTheme(state.themeMode, state.systemTheme));
  const t = useT('errors');
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<MermaidErrorState | null>(null);

  useEffect(() => {
    const resolvedTheme: 'light' | 'dark' = theme === 'dark' ? 'dark' : 'light';
    let cancelled = false;
    loadMermaid().then(
      async (mermaid) => {
        try {
          if (!initializedThemes.has(mermaid) || initializedThemes.get(mermaid) !== resolvedTheme) {
            mermaid.initialize({
              startOnLoad: false,
              securityLevel: 'strict',
              theme: resolvedTheme === 'dark' ? 'dark' : 'default',
            });
            initializedThemes.set(mermaid, resolvedTheme);
          }
          await mermaid.parse(code); // throws ParseError on invalid syntax
          renderCounter += 1;
          const { svg: rendered } = await mermaid.render(`mermaid-svg-${renderCounter}`, code);
          if (!cancelled) {
            setSvg(rendered);
            setError(null);
          }
        } catch (err) {
          if (!cancelled) {
            setSvg(null);
            setError({
              kind: 'render',
              message: err instanceof Error ? err.message : String(err),
            });
          }
        }
      },
      (err) => {
        if (!cancelled) {
          setSvg(null);
          setError({
            kind: 'load',
            message: err instanceof Error ? err.message : String(err),
          });
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [code, theme]);

  if (error) {
    const isLoadError = error.kind === 'load';
    return (
      <div
        data-translate="false"
        role="alert"
        className={
          isLoadError
            ? 'my-3 rounded-md border border-border bg-muted/50 px-4 py-3 text-sm text-foreground'
            : 'my-3 rounded-md border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm text-destructive'
        }
      >
        <p className="font-semibold">
          {isLoadError ? t('mermaid.loadFailedTitle') : t('mermaid.renderFailedTitle')}
        </p>
        {isLoadError ? (
          <p className="mt-1 text-xs text-muted-foreground">
            {t('mermaid.loadFailedDescription')}
          </p>
        ) : (
          <pre className="mt-2 whitespace-pre-wrap break-words font-mono text-xs">{error.message}</pre>
        )}
        <pre className="mt-2 overflow-x-auto rounded border border-border/60 bg-background/80 p-3 font-mono text-xs text-foreground">
          <code>{code}</code>
        </pre>
      </div>
    );
  }

  if (!svg) {
    return <div data-translate="false" className="my-3 h-16 animate-pulse rounded-md bg-muted dark:bg-muted/40" />;
  }

  return (
    <div
      data-translate="false"
      className="mermaid my-3 flex justify-center overflow-x-auto"
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
};

MermaidBlock.displayName = 'MermaidBlock';

export default memo(MermaidBlock);
