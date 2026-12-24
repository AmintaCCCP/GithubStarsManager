import { describe, expect, it } from 'vitest';
import { cn } from './utils';

describe('cn', () => {
  it('treats shadow-elev-* as a shadow size so a colour override keeps it', () => {
    // Regression: without the `shadow` theme scale these both collapse into the
    // shadow-colour group and `shadow-black` deleted the elevation entirely.
    expect(cn('shadow-elev-1', 'shadow-black')).toBe('shadow-elev-1 shadow-black');
    expect(cn('shadow-elev-1', 'shadow-none')).toBe('shadow-none');
  });

  it('preserves and merges Tailwind v4 suffix important modifiers including custom theme utilities', () => {
    expect(cn('text-label', 'text-label-lg!', 'font-semibold!')).toBe(
      'text-label text-label-lg! font-semibold!',
    );
    expect(cn('text-label!', 'text-label-lg!')).toBe('text-label-lg!');
    expect(cn('h-control', 'h-row-sidebar!')).toBe('h-control h-row-sidebar!');
    expect(cn('h-9!', 'h-row-sidebar!')).toBe('h-row-sidebar!');
    expect(cn('lg:py-1!', 'lg:py-2!', 'hover:bg-fill-hover!', 'hover:bg-raised!')).toBe(
      'lg:py-2! hover:bg-raised!',
    );
    expect(cn('min-h-[40px]!', 'min-h-[44px]!')).toBe('min-h-[44px]!');
  });
});
