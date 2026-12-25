import { expect } from 'vitest';

function normalizeAccessibleText(value: string | null | undefined): string {
  return (value ?? '').trim().replace(/\s+/g, ' ').toLocaleLowerCase();
}

/**
 * Reusable Vitest assertion for WCAG 2.2 SC 2.5.3 (Label in Name).
 *
 * Verifies that an element's programmatic accessible name (`aria-label` when
 * set, otherwise its rendered text) contains its visible text label in the
 * same order, and by default starts with it (Techniques G208 & G211).
 */
export function expectLabelInAccessibleName(
  element: HTMLElement,
  expectedVisibleLabel?: string,
  options?: { requirePrefix?: boolean },
): void {
  const visible = normalizeAccessibleText(expectedVisibleLabel ?? element.textContent);
  const ariaLabel = element.getAttribute('aria-label');
  const accessibleName = normalizeAccessibleText(ariaLabel ?? element.textContent);

  expect(visible.length).toBeGreaterThan(0);
  expect(accessibleName).toContain(visible);
  if (options?.requirePrefix !== false) {
    expect(accessibleName.startsWith(visible)).toBe(true);
  }
}
