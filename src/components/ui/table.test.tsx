import { createRef } from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from './table';

describe('Table', () => {
  it('renders TableCaption (visible and srOnly) and sets default scope="col" on TableHead', () => {
    render(
      <Table>
        <TableCaption srOnly>Comparison matrix</TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead>Metric</TableHead>
            <TableHead>Repo A</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow>
            <TableHead scope="row">Stars</TableHead>
            <TableCell>1200</TableCell>
          </TableRow>
        </TableBody>
      </Table>,
    );

    const table = screen.getByRole('table', { name: 'Comparison matrix' });
    const caption = table.querySelector('caption');
    expect(caption).toBeTruthy();
    expect(caption?.className).toContain('sr-only');

    const headers = screen.getAllByRole('columnheader');
    expect(headers).toHaveLength(2);
    expect(headers[0]).toHaveAttribute('scope', 'col');
    expect(headers[1]).toHaveAttribute('scope', 'col');

    const rowHeader = screen.getByRole('rowheader', { name: 'Stars' });
    expect(rowHeader).toHaveAttribute('scope', 'row');
  });

  it('wraps table in a keyboard-focusable ScrollableRegion when regionLabel is provided', () => {
    const containerRef = createRef<HTMLDivElement>();
    render(
      <Table regionLabel="Operation logs" containerRef={containerRef}>
        <TableBody>
          <TableRow>
            <TableCell>Entry</TableCell>
          </TableRow>
        </TableBody>
      </Table>,
    );

    const region = screen.getByRole('region', { name: 'Operation logs' });
    expect(region).toHaveAttribute('tabindex', '0');
    expect(containerRef.current).toBe(region);
    expect(region.querySelector('table')).toBeTruthy();
  });

  it('wraps table in ScrollableRegion when regionLabelledBy is provided', () => {
    render(
      <div>
        <h3 id="tbl-title">Metrics</h3>
        <Table regionLabelledBy="tbl-title">
          <TableCaption>Visible caption</TableCaption>
          <TableBody>
            <TableRow>
              <TableCell>Value</TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </div>,
    );

    const region = screen.getByRole('region', { name: 'Metrics' });
    expect(region).toHaveAttribute('tabindex', '0');
    const caption = screen.getByText('Visible caption');
    expect(caption.className).not.toContain('sr-only');
  });

  it('renders a plain div container without role="region" when no regionLabel is provided', () => {
    const { container } = render(
      <Table>
        <TableBody>
          <TableRow>
            <TableCell>Plain</TableCell>
          </TableRow>
        </TableBody>
      </Table>,
    );

    expect(screen.queryByRole('region')).toBeNull();
    expect(container.firstElementChild?.tagName).toBe('DIV');
    expect(container.firstElementChild).not.toHaveAttribute('tabindex');
  });
});
