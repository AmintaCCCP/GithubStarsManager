import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ComboboxListbox, Listbox, ListboxOption } from './listbox';

function MultiSelectListboxHarness({
  options = ['Alpha', 'Beta', 'Gamma'],
  loop = false,
}: {
  options?: string[];
  loop?: boolean;
}) {
  const [selected, setSelected] = useState<string[]>([]);

  const toggle = (item: string) => {
    setSelected((prev) =>
      prev.includes(item) ? prev.filter((value) => value !== item) : [...prev, item],
    );
  };

  return (
    <div>
      <p id="picker-heading">Choose repositories</p>
      <Listbox
        aria-labelledby="picker-heading"
        multiselectable
        loop={loop}
        isEmpty={options.length === 0}
        emptyState={<p>No options available</p>}
      >
        {options.map((item, index) => (
          <ListboxOption
            key={item}
            index={index}
            selected={selected.includes(item)}
            onSelect={() => toggle(item)}
          >
            {item}
          </ListboxOption>
        ))}
      </Listbox>
    </div>
  );
}

function ComboboxListboxHarness({
  items,
  onSelect,
}: {
  items: { id: string; label: string }[];
  onSelect: (item: { id: string; label: string }) => void;
}) {
  const [query, setQuery] = useState('');
  const filtered = query.trim()
    ? items.filter((item) => item.label.toLowerCase().includes(query.trim().toLowerCase()))
    : [];
  const isOpen = query.trim().length > 0;

  return (
    <ComboboxListbox
      isOpen={isOpen}
      items={filtered}
      getItemId={(item) => `combo-opt-${item.id}`}
      onSelect={(item) => {
        onSelect(item);
        setQuery('');
      }}
      onEscape={() => setQuery('')}
      listboxId="combo-listbox"
      resetKey={query}
    >
      {({ getInputProps, getListboxProps, getOptionProps }) => (
        <div>
          <input
            type="search"
            aria-label="Search items"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            {...getInputProps()}
          />
          {isOpen && (
            <Listbox
              {...getListboxProps()}
              aria-label="Search results"
              emptyState={<p>No matching results</p>}
            >
              {filtered.map((item, index) => (
                <ListboxOption key={item.id} {...getOptionProps(item, index)}>
                  {item.label}
                </ListboxOption>
              ))}
            </Listbox>
          )}
        </div>
      )}
    </ComboboxListbox>
  );
}

describe('Listbox (standalone roving-tabindex mode)', () => {
  it('exposes accessible name, multiselectable, and single roving tab stop', () => {
    render(<MultiSelectListboxHarness />);

    const listbox = screen.getByRole('listbox', { name: 'Choose repositories' });
    expect(listbox).toHaveAttribute('aria-multiselectable', 'true');

    const options = screen.getAllByRole('option');
    expect(options).toHaveLength(3);
    expect(options[0]).toHaveAttribute('tabindex', '0');
    expect(options[1]).toHaveAttribute('tabindex', '-1');
    expect(options[2]).toHaveAttribute('tabindex', '-1');
  });

  it('supports ArrowDown, ArrowUp, Home, End, Space, and Enter keyboard navigation', async () => {
    const user = userEvent.setup();
    render(<MultiSelectListboxHarness />);

    const options = screen.getAllByRole('option');
    options[0].focus();
    expect(options[0]).toHaveFocus();

    await user.keyboard('{ArrowDown}');
    expect(options[1]).toHaveFocus();
    expect(options[1]).toHaveAttribute('tabindex', '0');
    expect(options[0]).toHaveAttribute('tabindex', '-1');

    await user.keyboard(' ');
    expect(options[1]).toHaveAttribute('aria-selected', 'true');

    await user.keyboard('{End}');
    expect(options[2]).toHaveFocus();
    expect(options[2]).toHaveAttribute('tabindex', '0');

    await user.keyboard('{Enter}');
    expect(options[2]).toHaveAttribute('aria-selected', 'true');
    expect(options[1]).toHaveAttribute('aria-selected', 'true');

    await user.keyboard('{Home}');
    expect(options[0]).toHaveFocus();

    await user.keyboard('{ArrowUp}');
    expect(options[0]).toHaveFocus();

    await user.keyboard('{ArrowDown}');
    await user.keyboard(' ');
    expect(options[1]).toHaveAttribute('aria-selected', 'false');
  });

  it('renders empty state outside role="listbox"', () => {
    render(<MultiSelectListboxHarness options={[]} />);

    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(screen.getByText('No options available')).toBeInTheDocument();
  });
});

describe('ComboboxListbox + Listbox (combobox aria-activedescendant mode)', () => {
  const sampleItems = [
    { id: 'backup', label: 'Backup & Export' },
    { id: 'backend', label: 'Backend Service' },
    { id: 'base', label: 'Base Theme' },
  ];

  it('wires combobox ARIA attributes and supports ArrowDown, ArrowUp, Enter, and Escape', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<ComboboxListboxHarness items={sampleItems} onSelect={onSelect} />);

    const input = screen.getByRole('combobox', { name: 'Search items' });
    expect(input).toHaveAttribute('aria-expanded', 'false');
    expect(input).not.toHaveAttribute('aria-controls');
    expect(input).not.toHaveAttribute('aria-activedescendant');

    await user.type(input, 'ba');
    expect(input).toHaveAttribute('aria-expanded', 'true');
    expect(input).toHaveAttribute('aria-controls', 'combo-listbox');
    expect(input).toHaveAttribute('aria-activedescendant', 'combo-opt-backup');

    const listbox = screen.getByRole('listbox', { name: 'Search results' });
    expect(listbox).toHaveAttribute('id', 'combo-listbox');

    const options = screen.getAllByRole('option');
    expect(options).toHaveLength(3);
    expect(options[0]).toHaveAttribute('aria-selected', 'true');
    expect(options[0]).toHaveAttribute('data-active', 'true');
    expect(options[0]).toHaveAttribute('tabindex', '-1');

    // ArrowDown moves active descendant while keeping focus on the input
    await user.keyboard('{ArrowDown}');
    expect(input).toHaveFocus();
    expect(input).toHaveAttribute('aria-activedescendant', 'combo-opt-backend');
    expect(options[1]).toHaveAttribute('aria-selected', 'true');
    expect(options[0]).toHaveAttribute('aria-selected', 'false');

    // ArrowUp wraps around to the last option when at index 0
    await user.keyboard('{ArrowUp}');
    expect(input).toHaveAttribute('aria-activedescendant', 'combo-opt-backup');
    await user.keyboard('{ArrowUp}');
    expect(input).toHaveAttribute('aria-activedescendant', 'combo-opt-base');

    // Enter selects the active option
    await user.keyboard('{Enter}');
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(sampleItems[2]);
    expect(input).toHaveValue('');
    expect(input).toHaveAttribute('aria-expanded', 'false');

    // Escape clears query and closes listbox
    await user.type(input, 'ba');
    expect(screen.getByRole('listbox', { name: 'Search results' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(input).toHaveValue('');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('renders empty combobox results outside role="listbox" with aria-expanded="false"', async () => {
    const user = userEvent.setup();
    render(<ComboboxListboxHarness items={sampleItems} onSelect={vi.fn()} />);

    const input = screen.getByRole('combobox', { name: 'Search items' });
    await user.type(input, 'zzzzz');

    expect(input).toHaveAttribute('aria-expanded', 'false');
    expect(input).not.toHaveAttribute('aria-controls');
    expect(input).not.toHaveAttribute('aria-activedescendant');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(screen.getByText('No matching results')).toBeInTheDocument();
  });

  it('ignores Enter while IME composition is active', () => {
    const onSelect = vi.fn();
    render(<ComboboxListboxHarness items={sampleItems} onSelect={onSelect} />);

    const input = screen.getByRole('combobox', { name: 'Search items' });
    fireEvent.change(input, { target: { value: 'ba' } });
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });

    expect(onSelect).not.toHaveBeenCalled();
  });
});
