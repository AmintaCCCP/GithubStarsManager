import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { SettingsNotice, SettingsSection, SettingsSubheading } from './SettingsPrimitives';
import { assertContinuousHeadingHierarchy } from '../../test/landmarkHeadingHelpers';

describe('SettingsPrimitives', () => {
  describe('SettingsSection', () => {
    it('renders h2 by default and supports optional h3 headingLevel', () => {
      const { rerender } = render(
        <SettingsSection title="General" titleId="general-heading">
          <div>Content</div>
        </SettingsSection>,
      );

      const h2 = screen.getByRole('heading', { level: 2, name: 'General' });
      expect(h2).toHaveAttribute('id', 'general-heading');

      rerender(
        <SettingsSection title="Nested" headingLevel="h3">
          <div>Content</div>
        </SettingsSection>,
      );

      expect(screen.getByRole('heading', { level: 3, name: 'Nested' })).toBeInTheDocument();
    });

    it('keeps title and description in a flex-1 min-w-0 container alongside shrink-0 actions', () => {
      render(
        <SettingsSection
          title="AI Client Setup"
          description="A very long desktop description that should wrap cleanly inside the left column without pushing actions onto a new line."
          actions={<button type="button">Refresh</button>}
        >
          <div>Content</div>
        </SettingsSection>,
      );

      const heading = screen.getByRole('heading', { level: 2, name: 'AI Client Setup' });
      const titleWrapper = heading.parentElement;
      expect(titleWrapper).toHaveClass('min-w-0', 'flex-1');

      const actionWrapper = screen.getByRole('button', { name: 'Refresh' }).parentElement;
      expect(actionWrapper).toHaveClass('shrink-0');
    });
  });

  describe('SettingsSubheading', () => {
    it('renders h3 by default under SettingsSection h2 and supports as="h4"', () => {
      const { container, rerender } = render(
        <div>
          <h1>Settings</h1>
          <SettingsSection title="Backup">
            <SettingsSubheading>Export Data</SettingsSubheading>
          </SettingsSection>
        </div>,
      );

      expect(screen.getByRole('heading', { level: 3, name: 'Export Data' })).toBeInTheDocument();
      assertContinuousHeadingHierarchy(container);

      rerender(
        <div>
          <h1>Settings</h1>
          <SettingsSection title="Backup">
            <SettingsSubheading>Export Data</SettingsSubheading>
            <SettingsSubheading as="h4">Details</SettingsSubheading>
          </SettingsSection>
        </div>,
      );
      expect(screen.getByRole('heading', { level: 4, name: 'Details' })).toBeInTheDocument();
      assertContinuousHeadingHierarchy(container);
    });
  });

  describe('SettingsNotice', () => {
    it('maps destructive tone to role="alert" and aria-live="assertive" by default', () => {
      render(<SettingsNotice tone="destructive">Connection failed</SettingsNotice>);
      const notice = screen.getByRole('alert');
      expect(notice).toHaveAttribute('aria-live', 'assertive');
      expect(notice).toHaveTextContent('Connection failed');
    });

    it('maps success and warning tones to role="status" and aria-live="polite" by default', () => {
      const { rerender } = render(<SettingsNotice tone="success">Saved</SettingsNotice>);
      let notice = screen.getByRole('status');
      expect(notice).toHaveAttribute('aria-live', 'polite');
      expect(notice).toHaveTextContent('Saved');

      rerender(<SettingsNotice tone="warning">Warning text</SettingsNotice>);
      notice = screen.getByRole('status');
      expect(notice).toHaveAttribute('aria-live', 'polite');
      expect(notice).toHaveTextContent('Warning text');
    });

    it('keeps neutral tone non-live by default', () => {
      render(<SettingsNotice tone="neutral">Informational note</SettingsNotice>);
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.getByText('Informational note').closest('[aria-live]')).toBeNull();
    });

    it('supports live={false} opt-out for static mount notices', () => {
      render(
        <SettingsNotice tone="success" live={false}>
          No cleanup needed
        </SettingsNotice>,
      );
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.getByText('No cleanup needed').closest('[aria-live]')).toBeNull();
    });

    it('preserves explicit role overrides', () => {
      render(
        <SettingsNotice tone="warning" role="alert">
          Urgent warning
        </SettingsNotice>,
      );
      const notice = screen.getByRole('alert');
      expect(notice).toHaveAttribute('aria-live', 'assertive');
    });

    it.each([
      ['warning', 'text-warning'],
      ['destructive', 'text-destructive'],
      ['success', 'text-status-green'],
      ['neutral', 'text-tertiary'],
    ] as const)(
      'scopes %s icon color to the leading icon wrapper without tinting action button SVGs',
      (tone, expectedIconClass) => {
        const { container } = render(
          <SettingsNotice
            tone={tone}
            icon={<svg data-testid="notice-leading-icon" />}
            action={
              <button type="button">
                <svg data-testid="notice-action-icon" />
                <span>Sync</span>
              </button>
            }
          >
            Notice message
          </SettingsNotice>,
        );

        const noticeRoot = container.firstElementChild as HTMLElement;
        expect(noticeRoot.className).not.toMatch(/\[&_svg\]:text-/);

        const leadingIconWrapper = screen.getByTestId('notice-leading-icon').parentElement;
        expect(leadingIconWrapper).toHaveClass(expectedIconClass);

        const actionIcon = screen.getByTestId('notice-action-icon');
        expect(actionIcon.closest(`.${expectedIconClass}`)).toBeNull();
      },
    );
  });
});
