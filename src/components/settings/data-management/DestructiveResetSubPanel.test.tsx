import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { TranslateFn } from '../../../i18n/useT';
import { DestructiveResetSubPanel } from './DestructiveResetSubPanel';

const mockT = ((key: string) => key) as unknown as TranslateFn;

describe('DestructiveResetSubPanel', () => {
  it('uses an h3 heading under SettingsSection and renders a keyboard-scrollable semantic table for operation logs', () => {
    render(
      <DestructiveResetSubPanel
        t={mockT}
        onRequestDeleteAll={vi.fn()}
        operationLogs={[
          {
            id: 'log-1',
            timestamp: '2026-01-01 10:00:00',
            operation: 'Clear cache',
            success: true,
            details: 'Cleared 42 items',
          },
        ]}
      />,
    );

    const dangerHeading = screen.getByRole('heading', {
      level: 3,
      name: 'dataManagementPanel.delete-all-data-2',
    });
    expect(dangerHeading.tagName).toBe('H3');

    const region = screen.getByRole('region', {
      name: 'settings:dataManagementPanel.operation-logs-region',
    });
    expect(region).toHaveAttribute('tabindex', '0');

    const table = screen.getByRole('table', {
      name: 'settings:dataManagementPanel.operation-logs-caption',
    });
    expect(region.contains(table)).toBe(true);

    const headers = screen.getAllByRole('columnheader');
    expect(headers).toHaveLength(3);
    for (const header of headers) {
      expect(header).toHaveAttribute('scope', 'col');
    }
  });
});
