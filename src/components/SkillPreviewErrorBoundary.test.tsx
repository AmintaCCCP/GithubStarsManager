import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { SkillPreviewErrorBoundary } from './SkillPreviewErrorBoundary';

vi.mock('../i18n/useT', () => ({
  useT: () => (key: string) => key,
}));

const ThrowingChild: React.FC<{ shouldThrow: boolean }> = ({ shouldThrow }) => {
  if (shouldThrow) {
    throw new Error('Markdown exploded');
  }
  return <div data-testid="safe-preview-content">Preview OK</div>;
};

describe('SkillPreviewErrorBoundary', () => {
  it('catches render errors, displays fallback UI, and recovers on retry or resetKey change', () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const onClose = vi.fn();

    try {
      const { rerender } = render(
        <SkillPreviewErrorBoundary resetKey="skill-1" onClose={onClose}>
          <ThrowingChild shouldThrow={true} />
        </SkillPreviewErrorBoundary>,
      );

      expect(screen.getByTestId('skill-preview-error-boundary')).toBeTruthy();
      expect(screen.getByText('Markdown exploded')).toBeTruthy();

      fireEvent.click(screen.getByTestId('skill-preview-error-close-btn'));
      expect(onClose).toHaveBeenCalledTimes(1);

      // Switching resetKey clears error state automatically
      rerender(
        <SkillPreviewErrorBoundary resetKey="skill-2" onClose={onClose}>
          <ThrowingChild shouldThrow={false} />
        </SkillPreviewErrorBoundary>,
      );

      expect(screen.getByTestId('safe-preview-content')).toBeTruthy();
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });
});
