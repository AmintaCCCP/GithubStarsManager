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
  });
});
