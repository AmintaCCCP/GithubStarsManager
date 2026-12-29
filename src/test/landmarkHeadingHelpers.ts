import { expect } from 'vitest';

export type LandmarkTag = 'nav' | 'aside';

function resolveAccessibleName(element: Element): string {
  const ariaLabel = element.getAttribute('aria-label')?.trim();
  if (ariaLabel) return ariaLabel;

  const labelledBy = element.getAttribute('aria-labelledby')?.trim();
  if (labelledBy) {
    const ownerDoc = element.ownerDocument ?? document;
    const text = labelledBy
      .split(/\s+/)
      .map((id) => ownerDoc.getElementById(id)?.textContent?.trim() ?? '')
      .filter(Boolean)
      .join(' ')
      .trim();
    if (text) return text;
  }

  return '';
}

function getHeadingLevel(element: Element): number | null {
  const tag = element.tagName.toLowerCase();
  if (/^h[1-6]$/.test(tag)) {
    return Number(tag.slice(1));
  }
  if (element.getAttribute('role') === 'heading') {
    const ariaLevel = Number(element.getAttribute('aria-level'));
    if (Number.isInteger(ariaLevel) && ariaLevel >= 1 && ariaLevel <= 6) {
      return ariaLevel;
    }
  }
  return null;
}

/**
 * Asserts that every `<nav>` and `<aside>` landmark inside `container`
 * exposes a non-empty accessible name and that same-type landmarks do not
 * share duplicate names (WCAG 2.2 SC 1.3.1 / ARIA11 / ARIA13).
 */
export function assertUniqueNamedLandmarks(
  container: ParentNode,
  tags: readonly LandmarkTag[] = ['nav', 'aside'],
): void {
  for (const tag of tags) {
    const elements = Array.from(container.querySelectorAll(tag));
    const seen = new Map<string, Element>();
    for (const el of elements) {
      const name = resolveAccessibleName(el);
      expect(
        name.length,
        `Expected <${tag}> landmark to have a non-empty aria-label or aria-labelledby`,
      ).toBeGreaterThan(0);

      const normalized = name.toLowerCase();
      expect(
        seen.has(normalized),
        `Expected unique <${tag}> landmark names, but found duplicate "${name}"`,
      ).toBe(false);
      seen.set(normalized, el);
    }
  }
}

/**
 * Asserts that headings inside `container` never skip levels when descending
 * (e.g. `h1 -> h3`, `h1 -> h4`, `h2 -> h4`) in DOM order (WCAG 2.2 SC 1.3.1 / 2.4.6).
 */
export function assertContinuousHeadingHierarchy(
  container: ParentNode,
  options?: { parentLevel?: number },
): void {
  const headingNodes = Array.from(
    container.querySelectorAll('h1, h2, h3, h4, h5, h6, [role="heading"]'),
  );
  const levels = headingNodes
    .map((node) => ({ node, level: getHeadingLevel(node) }))
    .filter((entry): entry is { node: Element; level: number } => entry.level !== null);

  let prevLevel = options?.parentLevel ?? null;
  for (const { node, level } of levels) {
    if (prevLevel !== null) {
      expect(
        level - prevLevel,
        `Heading level skipped from h${prevLevel} to h${level} ("${node.textContent?.trim() ?? ''}")`,
      ).toBeLessThanOrEqual(1);
    }
    prevLevel = level;
  }
}
