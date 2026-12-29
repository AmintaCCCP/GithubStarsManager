import { createRef } from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ScrollableRegion } from './scrollable-region';

describe('ScrollableRegion', () => {
  it('renders a keyboard-focusable div region with aria-label and inset focus ring by default', () => {
    const ref = createRef<HTMLDivElement>();
    render(
      <ScrollableRegion ref={ref} aria-label="Diagnostic logs" className="overflow-y-auto">
        <p>Log line</p>
      </ScrollableRegion>,
    );

    const region = screen.getByRole('region', { name: 'Diagnostic logs' });
    expect(region.tagName).toBe('DIV');
    expect(region).toHaveAttribute('tabindex', '0');
    expect(region.className).toContain('focus-visible:ring-2');
    expect(region.className).toContain('focus-visible:ring-ring');
    expect(region.className).toContain('focus-visible:ring-inset');
    expect(region.className).toContain('overflow-y-auto');
    expect(ref.current).toBe(region);
  });

  it('supports rendering as a pre element with aria-labelledby and forwarded ref', () => {
    const ref = createRef<HTMLPreElement>();
    render(
      <div>
        <h3 id="code-heading">Diff snippet</h3>
        <ScrollableRegion as="pre" ref={ref} aria-labelledby="code-heading">
          const x = 1;
        </ScrollableRegion>
      </div>,
    );

    const region = screen.getByRole('region', { name: 'Diff snippet' });
    expect(region.tagName).toBe('PRE');
    expect(region).toHaveAttribute('tabindex', '0');
    expect(region).toHaveAttribute('aria-labelledby', 'code-heading');
    expect(ref.current).toBe(region);
  });
});
