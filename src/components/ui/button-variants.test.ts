import { describe, expect, it } from 'vitest';
import { buttonVariants } from './button-variants';

describe('buttonVariants', () => {
  it('keeps soft surface elevation on outline and secondary variants without border-control borders', () => {
    const outlineClasses = buttonVariants({ variant: 'outline' }).split(/\s+/);
    expect(outlineClasses).toContain('bg-raised');
    expect(outlineClasses).toContain('shadow-elev-1');
    expect(outlineClasses).not.toContain('border');
    expect(outlineClasses).not.toContain('border-control');
    expect(outlineClasses).not.toContain('hover:border-control-hover');

    const secondaryClasses = buttonVariants({ variant: 'secondary' }).split(/\s+/);
    expect(secondaryClasses).toContain('bg-secondary');
    expect(secondaryClasses).toContain('shadow-elev-0');
    expect(secondaryClasses).not.toContain('border');
    expect(secondaryClasses).not.toContain('border-control');
    expect(secondaryClasses).not.toContain('hover:border-control-hover');
  });

  it('preserves keyboard focus-visible ring across variants', () => {
    for (const variant of ['default', 'primary', 'outline', 'secondary', 'ghost'] as const) {
      const classes = buttonVariants({ variant }).split(/\s+/);
      expect(classes).toContain('focus-visible:ring-2');
      expect(classes).toContain('focus-visible:ring-ring');
    }
  });
});
