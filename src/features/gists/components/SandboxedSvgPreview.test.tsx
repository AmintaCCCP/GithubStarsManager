import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SandboxedSvgPreview } from './SandboxedSvgPreview';

const storeState = vi.hoisted(() => ({
  language: 'en' as const,
  themeMode: 'light' as 'light' | 'dark' | 'system',
  systemTheme: 'light' as 'light' | 'dark',
}));

vi.mock('../../../store/useAppStore', () => ({
  useAppStore: (selector: (s: typeof storeState) => unknown) => selector(storeState),
}));

describe('SandboxedSvgPreview', () => {
  beforeEach(() => {
    storeState.themeMode = 'light';
    storeState.systemTheme = 'light';
  });

  it('renders SVG inside a strictly sandboxed iframe with CSP and never injects SVG into host DOM', () => {
    const maliciousSvg =
      '<svg data-untrusted-svg="true"><script>window.__xss = true;</script><circle r="10"/></svg>';
    const { container } = render(
      <SandboxedSvgPreview svgContent={maliciousSvg} filename="icon.svg" />,
    );

    expect(container.querySelector('[data-untrusted-svg="true"]')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
    const iframe = screen.getByTitle('Sandboxed SVG preview for icon.svg') as HTMLIFrameElement;
    expect(iframe).toBeInTheDocument();
    expect(iframe.getAttribute('sandbox')).toBe('');
    expect(iframe.getAttribute('srcdoc')).toContain("default-src 'none'");
    expect(iframe.getAttribute('srcdoc')).toContain(maliciousSvg);
  });

  it('defaults to dark checkerboard with high-contrast foreground and color-scheme in dark theme', () => {
    storeState.themeMode = 'dark';
    render(
      <SandboxedSvgPreview
        svgContent='<svg viewBox="0 0 24 24" stroke="currentColor"><path d="M0 0h24v24H0z"/></svg>'
        filename="star.svg"
      />,
    );

    const lightBtn = screen.getByRole('button', { name: 'Light' });
    const darkBtn = screen.getByRole('button', { name: 'Dark' });
    const srcdoc = screen.getByTitle('Sandboxed SVG preview for star.svg').getAttribute('srcdoc');

    expect(darkBtn).toHaveAttribute('aria-pressed', 'true');
    expect(lightBtn).toHaveAttribute('aria-pressed', 'false');
    expect(srcdoc).toContain('#0f172a');
    expect(srcdoc).toContain('color-scheme: dark;');
    expect(srcdoc).toContain('color: #f8fafc;');
  });

  it('follows app theme changes until manually overridden, and enforces definite stage bounds for viewBox-only SVGs', () => {
    storeState.themeMode = 'system';
    storeState.systemTheme = 'light';
    const { rerender } = render(
      <SandboxedSvgPreview
        svgContent='<svg viewBox="0 0 400 200"><text x="200" y="100">Badge</text></svg>'
        filename="badge.svg"
      />,
    );

    const lightBtn = screen.getByRole('button', { name: 'Light' });
    const darkBtn = screen.getByRole('button', { name: 'Dark' });
    const iframe = screen.getByTitle('Sandboxed SVG preview for badge.svg');

    expect(lightBtn).toHaveAttribute('aria-pressed', 'true');
    expect(iframe.getAttribute('srcdoc')).toContain('color-scheme: light;');
    expect(iframe.getAttribute('srcdoc')).toContain('color: #0f172a;');
    expect(iframe.getAttribute('srcdoc')).toContain('height: 100%;');
    expect(iframe.getAttribute('srcdoc')).toContain('.svg-stage > svg:not([width]):not([height])');

    // Follow global theme switch to dark when not manually overridden
    storeState.systemTheme = 'dark';
    rerender(
      <SandboxedSvgPreview
        svgContent='<svg viewBox="0 0 400 200"><text x="200" y="100">Badge</text></svg>'
        filename="badge.svg"
      />,
    );
    expect(darkBtn).toHaveAttribute('aria-pressed', 'true');
    expect(iframe.getAttribute('srcdoc')).toContain('#0f172a');

    // Manually override to light -> stays light even if app theme changes again
    fireEvent.click(lightBtn);
    expect(lightBtn).toHaveAttribute('aria-pressed', 'true');
    expect(darkBtn).toHaveAttribute('aria-pressed', 'false');

    storeState.systemTheme = 'light';
    rerender(
      <SandboxedSvgPreview
        svgContent='<svg viewBox="0 0 400 200"><text x="200" y="100">Badge</text></svg>'
        filename="badge.svg"
      />,
    );
    storeState.systemTheme = 'dark';
    rerender(
      <SandboxedSvgPreview
        svgContent='<svg viewBox="0 0 400 200"><text x="200" y="100">Badge</text></svg>'
        filename="badge.svg"
      />,
    );
    expect(lightBtn).toHaveAttribute('aria-pressed', 'true');
    expect(iframe.getAttribute('srcdoc')).toContain('#f8fafc');
  });
});
