/**
 * Pure WCAG 2.2 SC 2.5.3 (Label in Name) helper.
 *
 * Ensures programmatic `aria-label` strings always begin with the control's
 * visible text label (Techniques G208 & G211) while appending concise context
 * when non-empty and non-redundant.
 */
function normalizeWhitespace(value: string | null | undefined): string {
  return (value ?? '').trim().replace(/\s+/g, ' ');
}

export function composeAccessibleName(
  visibleLabel: string | null | undefined,
  contextLabel?: string | null,
): string {
  const normalizedVisible = normalizeWhitespace(visibleLabel);
  const normalizedContext = normalizeWhitespace(contextLabel);

  if (!normalizedVisible) {
    return normalizedContext;
  }

  if (!normalizedContext) {
    return normalizedVisible;
  }

  if (normalizedVisible.toLocaleLowerCase().includes(normalizedContext.toLocaleLowerCase())) {
    return normalizedVisible;
  }

  return `${normalizedVisible}, ${normalizedContext}`;
}
