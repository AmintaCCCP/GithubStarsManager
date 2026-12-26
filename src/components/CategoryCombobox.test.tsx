import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { CategoryCombobox } from './CategoryCombobox';
import type { Category } from '../types';

const categories: Category[] = [
  { id: 'cat-1', name: 'Frontend', icon: 'code', keywords: ['react'] },
  { id: 'cat-2', name: 'Backend', icon: 'server', keywords: ['node'] },
  { id: 'cat-3', name: 'AI Agents', icon: 'bot', keywords: ['llm'] },
];

describe('CategoryCombobox', () => {
  it('opens popover, filters categories by query, and selects a matching category', () => {
    const onValueChange = vi.fn();
    render(
      <CategoryCombobox
        categories={categories}
        value=""
        onValueChange={onValueChange}
        ariaLabel="Category"
        placeholder="Select category"
        emptyOptionLabel="Uncategorized"
      />,
    );

    fireEvent.click(screen.getByRole('combobox'));

    const searchInput = document.querySelector('input') as HTMLInputElement;
    fireEvent.change(searchInput, { target: { value: 'agent' } });

    expect(screen.getByRole('option', { name: /AI Agents/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Frontend/ })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('option', { name: /AI Agents/ }));
    expect(onValueChange).toHaveBeenCalledWith('AI Agents');
  });

  it('shows empty state when no categories match and supports clearing search', () => {
    render(
      <CategoryCombobox
        categories={categories}
        value="Frontend"
        onValueChange={vi.fn()}
        ariaLabel="Category"
        placeholder="Select category"
        emptyOptionLabel="Uncategorized"
      />,
    );

    fireEvent.click(screen.getByRole('combobox'));
    const searchInput = document.querySelector('input') as HTMLInputElement;
    fireEvent.change(searchInput, { target: { value: 'zzzzz' } });

    expect(screen.queryByRole('option', { name: /Frontend/ })).not.toBeInTheDocument();

    fireEvent.change(searchInput, { target: { value: '' } });
    expect(screen.getByRole('option', { name: /Frontend/ })).toBeInTheDocument();
  });

  it('allows selecting the uncategorized option to emit empty string', () => {
    const onValueChange = vi.fn();
    render(
      <CategoryCombobox
        categories={categories}
        value="Frontend"
        onValueChange={onValueChange}
        ariaLabel="Category"
        placeholder="Select category"
        emptyOptionLabel="Uncategorized"
      />,
    );

    fireEvent.click(screen.getByRole('combobox'));
    fireEvent.click(screen.getByRole('option', { name: /Uncategorized/ }));
    expect(onValueChange).toHaveBeenCalledWith('');
  });
});
