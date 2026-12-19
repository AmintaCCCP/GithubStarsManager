import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { getPageNumbers, PaginationBar } from './PaginationBar';

const defaultLabels = {
  first: 'First page',
  previous: 'Previous page',
  next: 'Next page',
  last: 'Last page',
};

describe('getPageNumbers', () => {
  it('returns empty array for non-positive totalPages and [1] for single page', () => {
    expect(getPageNumbers(1, 0)).toEqual([]);
    expect(getPageNumbers(1, -2)).toEqual([]);
    expect(getPageNumbers(1, 1)).toEqual([1]);
  });

  it('returns all pages without ellipsis for small page counts', () => {
    expect(getPageNumbers(1, 2)).toEqual([1, 2]);
    expect(getPageNumbers(3, 5)).toEqual([1, 2, 3, 4, 5]);
    expect(getPageNumbers(3, 6)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('formats trailing, leading, and double ellipsis with delta = 2', () => {
    expect(getPageNumbers(1, 10)).toEqual([1, 2, 3, '…', 10]);
    expect(getPageNumbers(4, 10)).toEqual([1, 2, 3, 4, 5, 6, '…', 10]);
    expect(getPageNumbers(5, 10)).toEqual([1, '…', 3, 4, 5, 6, 7, '…', 10]);
    expect(getPageNumbers(7, 10)).toEqual([1, '…', 5, 6, 7, 8, 9, 10]);
    expect(getPageNumbers(10, 10)).toEqual([1, '…', 8, 9, 10]);
  });

  it('clamps out-of-range currentPage values', () => {
    expect(getPageNumbers(-5, 10)).toEqual([1, 2, 3, '…', 10]);
    expect(getPageNumbers(99, 10)).toEqual([1, '…', 8, 9, 10]);
  });
});

describe('PaginationBar', () => {
  it('renders nothing when totalPages is 0 or 1', () => {
    const onPageChange = vi.fn();
    const { container, rerender } = render(
      <PaginationBar
        currentPage={1}
        totalPages={0}
        onPageChange={onPageChange}
        labels={defaultLabels}
      />,
    );
    expect(container.firstChild).toBeNull();

    rerender(
      <PaginationBar
        currentPage={1}
        totalPages={1}
        onPageChange={onPageChange}
        labels={defaultLabels}
      />,
    );
    expect(container.firstChild).toBeNull();
  });

  it('disables first and previous buttons on page 1 and enables next and last', () => {
    render(
      <PaginationBar
        currentPage={1}
        totalPages={5}
        onPageChange={vi.fn()}
        labels={defaultLabels}
      />,
    );

    expect(screen.getByRole('button', { name: 'First page' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Previous page' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Next page' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Last page' })).toBeEnabled();
    expect(screen.getByRole('button', { name: '1' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('button', { name: '2' })).not.toHaveAttribute('aria-current');
  });

  it('disables next and last buttons on the last page', () => {
    render(
      <PaginationBar
        currentPage={5}
        totalPages={5}
        onPageChange={vi.fn()}
        labels={defaultLabels}
      />,
    );

    expect(screen.getByRole('button', { name: 'First page' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Previous page' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Last page' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '5' })).toHaveAttribute('aria-current', 'page');
  });

  it('renders Unicode ellipsis markers and marks active page with aria-current="page"', () => {
    render(
      <PaginationBar
        currentPage={5}
        totalPages={10}
        onPageChange={vi.fn()}
        labels={defaultLabels}
      />,
    );

    expect(screen.getAllByText('…')).toHaveLength(2);
    expect(screen.getByRole('button', { name: '5' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('button', { name: '1' })).not.toHaveAttribute('aria-current');
    expect(screen.getByRole('button', { name: '10' })).not.toHaveAttribute('aria-current');
  });

  it('applies custom aria-labels and invokes onPageChange for all controls', async () => {
    const user = userEvent.setup();
    const onPageChange = vi.fn();
    const customLabels = {
      first: 'Go to start',
      previous: 'Go back',
      next: 'Go forward',
      last: 'Go to end',
    };

    render(
      <PaginationBar
        currentPage={5}
        totalPages={10}
        onPageChange={onPageChange}
        labels={customLabels}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Go to start' }));
    await user.click(screen.getByRole('button', { name: 'Go back' }));
    await user.click(screen.getByRole('button', { name: '7' }));
    await user.click(screen.getByRole('button', { name: 'Go forward' }));
    await user.click(screen.getByRole('button', { name: 'Go to end' }));

    expect(onPageChange.mock.calls).toEqual([[1], [4], [7], [6], [10]]);
  });

  it('clamps out-of-range currentPage for active state and disabled boundary buttons', () => {
    const { rerender } = render(
      <PaginationBar
        currentPage={0}
        totalPages={5}
        onPageChange={vi.fn()}
        labels={defaultLabels}
      />,
    );

    expect(screen.getByRole('button', { name: '1' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('button', { name: 'First page' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Previous page' })).toBeDisabled();

    rerender(
      <PaginationBar
        currentPage={99}
        totalPages={5}
        onPageChange={vi.fn()}
        labels={defaultLabels}
      />,
    );

    expect(screen.getByRole('button', { name: '5' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Last page' })).toBeDisabled();
  });
});
