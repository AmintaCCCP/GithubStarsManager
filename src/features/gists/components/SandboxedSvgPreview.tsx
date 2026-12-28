import React, { useMemo, useState } from 'react';
import { Moon, Sun } from 'lucide-react';
import { useT } from '../../../i18n/useT';
import { Button } from '../../../components/ui/button';
import { useAppStore } from '../../../store/useAppStore';
import { resolveTheme } from '../../../store/selectors';

export interface SandboxedSvgPreviewProps {
  svgContent: string;
  filename: string;
}

type SvgBackdrop = 'light' | 'dark';

const SVG_SANDBOX_CSP =
  "default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none';";

function buildSandboxedSvgDocument(svgContent: string, backdrop: SvgBackdrop): string {
  const lightChecker =
    'background-color:#f8fafc;background-image:linear-gradient(45deg,#e2e8f0 25%,transparent 25%),linear-gradient(-45deg,#e2e8f0 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#e2e8f0 75%),linear-gradient(-45deg,transparent 75%,#e2e8f0 75%);';
  const darkChecker =
    'background-color:#0f172a;background-image:linear-gradient(45deg,#1e293b 25%,transparent 25%),linear-gradient(-45deg,#1e293b 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#1e293b 75%),linear-gradient(-45deg,transparent 75%,#1e293b 75%);';
  const backgroundCss = backdrop === 'dark' ? darkChecker : lightChecker;
  const colorScheme = backdrop === 'dark' ? 'dark' : 'light';
  const foregroundColor = backdrop === 'dark' ? '#f8fafc' : '#0f172a';

  // The empty sandbox="" attribute + strict CSP keep untrusted SVG/HTML
  // isolated: scripts, forms, popups, and parent/same-origin access stay blocked.
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="${SVG_SANDBOX_CSP}" />
<style>
  html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    color-scheme: ${colorScheme};
    color: ${foregroundColor};
    ${backgroundCss}
    background-size: 16px 16px;
    background-position: 0 0, 0 8px, 8px -8px, -8px 0;
  }
  .svg-stage {
    width: 100%;
    height: 100%;
    box-sizing: border-box;
    padding: 24px;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
  }
  .svg-stage > svg {
    display: block;
    max-width: 100%;
    max-height: 100%;
  }
  .svg-stage > svg:not([width]):not([height]) {
    width: 100%;
    height: 100%;
  }
</style>
</head>
<body>
  <div class="svg-stage">${svgContent}</div>
</body>
</html>`;
}

/**
 * Renders untrusted SVG markup inside an isolated <iframe sandbox="" srcDoc>
 * with a strict Content Security Policy so scripts, same-origin access, forms,
 * and popups are completely disabled.
 */
export const SandboxedSvgPreview: React.FC<SandboxedSvgPreviewProps> = ({
  svgContent,
  filename,
}) => {
  const t = useT('gists');
  const resolvedTheme = useAppStore((state) =>
    resolveTheme(state.themeMode, state.systemTheme) === 'dark' ? 'dark' : 'light',
  );
  const [manualBackdrop, setManualBackdrop] = useState<SvgBackdrop | null>(null);
  const backdrop: SvgBackdrop = manualBackdrop ?? resolvedTheme;

  const srcDoc = useMemo(
    () => buildSandboxedSvgDocument(svgContent, backdrop),
    [svgContent, backdrop],
  );

  return (
    <div className="overflow-hidden rounded-md border border-subtle bg-sunken">
      <div className="flex items-center justify-between border-b border-subtle bg-elevated px-3 py-1.5">
        <span className="text-caption text-tertiary">{t('gistPreview.svg-sandbox-notice')}</span>
        <div
          role="group"
          aria-label={t('gistPreview.svg-backdrop-label')}
          className="inline-flex items-center rounded-md border border-subtle bg-sunken p-0.5"
        >
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-pressed={backdrop === 'light'}
            onClick={() => setManualBackdrop('light')}
            className={`h-6 gap-1 px-2 text-caption ${
              backdrop === 'light'
                ? 'bg-elevated text-foreground shadow-elev-0'
                : 'text-secondary hover:text-foreground'
            }`}
          >
            <Sun className="size-3" aria-hidden="true" />
            {t('gistPreview.backdrop-light')}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-pressed={backdrop === 'dark'}
            onClick={() => setManualBackdrop('dark')}
            className={`h-6 gap-1 px-2 text-caption ${
              backdrop === 'dark'
                ? 'bg-elevated text-foreground shadow-elev-0'
                : 'text-secondary hover:text-foreground'
            }`}
          >
            <Moon className="size-3" aria-hidden="true" />
            {t('gistPreview.backdrop-dark')}
          </Button>
        </div>
      </div>
      <iframe
        title={t('gistPreview.svg-frame-title', { filename })}
        sandbox=""
        srcDoc={srcDoc}
        referrerPolicy="no-referrer"
        className="block h-[320px] w-full border-0"
      />
    </div>
  );
};
