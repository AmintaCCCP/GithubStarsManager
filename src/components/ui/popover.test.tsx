import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { KeepAliveViewActiveContext } from '../../hooks/useKeepAliveViewActive';
import { Popover, PopoverContent, PopoverTrigger } from './popover';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from './dropdown-menu';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './select';

describe('Radix Popover/DropdownMenu/Select keep-alive Portal suspension', () => {
  it('suspends an open Popover portal when the keep-alive view becomes inactive', async () => {
    const user = userEvent.setup();
    const renderView = (active: boolean) => (
      <KeepAliveViewActiveContext.Provider value={active}>
        <Popover>
          <PopoverTrigger asChild>
            <button type="button">Open popover</button>
          </PopoverTrigger>
          <PopoverContent>Popover body</PopoverContent>
        </Popover>
      </KeepAliveViewActiveContext.Provider>
    );

    const { rerender } = render(renderView(true));
    await user.click(screen.getByRole('button', { name: 'Open popover' }));
    expect(screen.getByText('Popover body')).toBeInTheDocument();

    rerender(renderView(false));
    expect(screen.queryByText('Popover body')).not.toBeInTheDocument();
  });

  it('suspends an open DropdownMenu portal when the keep-alive view becomes inactive', async () => {
    const user = userEvent.setup();
    const renderView = (active: boolean) => (
      <KeepAliveViewActiveContext.Provider value={active}>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button">Open menu</button>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem>Menu item A</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </KeepAliveViewActiveContext.Provider>
    );

    const { rerender } = render(renderView(true));
    await user.click(screen.getByRole('button', { name: 'Open menu' }));
    expect(screen.getByRole('menuitem', { name: 'Menu item A' })).toBeInTheDocument();

    rerender(renderView(false));
    expect(screen.queryByRole('menuitem', { name: 'Menu item A' })).not.toBeInTheDocument();
  });

  it('suspends an open Select portal when the keep-alive view becomes inactive', async () => {
    const user = userEvent.setup();
    const renderView = (active: boolean) => (
      <KeepAliveViewActiveContext.Provider value={active}>
        <Select defaultValue="a">
          <SelectTrigger aria-label="Choose option">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="a">Option A</SelectItem>
            <SelectItem value="b">Option B</SelectItem>
          </SelectContent>
        </Select>
      </KeepAliveViewActiveContext.Provider>
    );

    const { rerender } = render(renderView(true));
    await user.click(screen.getByRole('combobox', { name: 'Choose option' }));
    expect(await screen.findByRole('option', { name: 'Option B' })).toBeInTheDocument();

    rerender(renderView(false));
    expect(screen.queryByRole('option', { name: 'Option B' })).not.toBeInTheDocument();
  });
});
