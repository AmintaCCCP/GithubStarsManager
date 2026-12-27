import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SandboxedSvgPreview } from './SandboxedSvgPreview';

vi.mock('../../../store/useAppStore', () => ({
  useAppStore: (selector: (s: { language: string }) => unknown) => selector({ language: 'en' }),
}));

describe('SandboxedSvgPreview', () => {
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

  it('toggles between light and dark checkerboard backdrops', () => {
    render(<SandboxedSvgPreview svgContent="<svg />" filename="icon.svg" />);

    const lightBtn = screen.getByRole('button', { name: 'Light' });
    const darkBtn = screen.getByRole('button', { name: 'Dark' });
    const iframe = screen.getByTitle('Sandboxed SVG preview for icon.svg');

    expect(lightBtn).toHaveAttribute('aria-pressed', 'true');
    expect(iframe.getAttribute('srcdoc')).toContain('#f8fafc');

    fireEvent.click(darkBtn);
    expect(darkBtn).toHaveAttribute('aria-pressed', 'true');
    expect(lightBtn).toHaveAttribute('aria-pressed', 'false');
    expect(iframe.getAttribute('srcdoc')).toContain('#0f172a');
  });
});
