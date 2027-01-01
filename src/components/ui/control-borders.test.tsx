import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Checkbox } from './checkbox';
import { RadioGroup, RadioGroupItem } from './radio-group';
import { Input } from './input';
import { Textarea } from './textarea';

const indexCss = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8');
const themeCss = readFileSync(resolve(process.cwd(), 'src/styles/theme.css'), 'utf8');
const selectTsx = readFileSync(resolve(process.cwd(), 'src/components/ui/select.tsx'), 'utf8');
const dropdownTsx = readFileSync(
  resolve(process.cwd(), 'src/components/ui/dropdown-menu.tsx'),
  'utf8',
);
const forkCardTsx = readFileSync(resolve(process.cwd(), 'src/components/ForkCard.tsx'), 'utf8');
const releaseCardTsx = readFileSync(
  resolve(process.cwd(), 'src/components/ReleaseCard.tsx'),
  'utf8',
);

describe('UI control soft borders and sticky header layering', () => {
  it('uses soft default/alpha-strong borders on .field-surface and .ui-field without border-control', () => {
    const fieldSurfaceBlock = indexCss.match(/\.field-surface\s*\{[^}]*\}/)?.[0] ?? '';
    const fieldSurfaceHoverBlock =
      indexCss.match(/\.field-surface:hover:not\(:disabled\)\s*\{[^}]*\}/)?.[0] ?? '';
    const uiFieldBlock = indexCss.match(/\.ui-field\s*\{[^}]*\}/)?.[0] ?? '';
    const uiFieldHoverBlock = indexCss.match(/\.ui-field:hover\s*\{[^}]*\}/)?.[0] ?? '';

    expect(fieldSurfaceBlock).toContain('var(--border-default)');
    expect(fieldSurfaceBlock).not.toContain('var(--border-control)');
    expect(fieldSurfaceHoverBlock).toContain('var(--border-alpha-strong)');
    expect(fieldSurfaceHoverBlock).not.toContain('var(--border-control-hover)');

    expect(uiFieldBlock).toContain('var(--border-default)');
    expect(uiFieldBlock).not.toContain('var(--border-control)');
    expect(uiFieldHoverBlock).toContain('var(--border-alpha-strong)');
    expect(uiFieldHoverBlock).not.toContain('var(--border-control-hover)');
  });

  it('keeps focus-visible keyboard ring on select and dropdown items without pointer-hover focus:ring-2', () => {
    expect(selectTsx).not.toContain('focus:ring-2');
    expect(selectTsx).toContain('focus-visible:ring-2');
    expect(dropdownTsx).not.toContain('focus:ring-2');
    expect(dropdownTsx).toContain('focus-visible:ring-2');
  });

  it('renders Input, Textarea, Checkbox, and RadioGroupItem with soft border classes', () => {
    const { container } = render(
      <div>
        <Input aria-label="search" />
        <Textarea aria-label="notes" />
        <Checkbox aria-label="agree" />
        <RadioGroup defaultValue="a">
          <RadioGroupItem value="a" aria-label="option-a" />
        </RadioGroup>
      </div>,
    );

    const input = container.querySelector('input');
    const textarea = container.querySelector('textarea');
    const checkbox = container.querySelector('[role="checkbox"]');
    const radio = container.querySelector('[role="radio"]');

    expect(input?.className).toContain('field-surface');
    expect(textarea?.className).toContain('field-surface');
    expect(checkbox?.className).not.toContain('border-control');
    expect(checkbox?.className).toContain('border-alpha-strong');
    expect(radio?.className).not.toContain('border-control');
    expect(radio?.className).toContain('border-alpha-strong');
  });

  it('defines --z-index-header above z-toolbar and below z-modal in theme.css', () => {
    const toolbar = Number(themeCss.match(/--z-index-toolbar:\s*(\d+)/)?.[1]);
    const header = Number(themeCss.match(/--z-index-header:\s*(\d+)/)?.[1]);
    const modal = Number(themeCss.match(/--z-index-modal:\s*(\d+)/)?.[1]);

    expect(header).toBeGreaterThan(toolbar);
    expect(header).toBeLessThan(modal);
  });

  it('keeps ForkCard action grid constrained and ReleaseCard actions language-adaptive at desktop widths', () => {
    expect(forkCardTsx).toContain('xl:grid-cols-[2rem_7.75rem_9.5rem_8.75rem_2rem]');
    expect(forkCardTsx).toContain('data-fork-action-label');
    expect(forkCardTsx).toContain('min-w-0 truncate text-label-sm font-medium');

    expect(releaseCardTsx).not.toContain('xl:grid-cols-[6.5rem_6.25rem_7.25rem_2rem_2rem]');
    expect(releaseCardTsx).toContain('data-release-actions');
    expect(releaseCardTsx).toContain('data-release-action-label');
    expect(releaseCardTsx).toContain('data-release-action-placeholder');
    expect(indexCss).not.toMatch(
      /\.release-card\s+\.app-row-actions\s*\{[^}]*min-width:\s*18\.5rem/,
    );
  });
});
