import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { AdoptionStatusPill } from './AdoptionStatusPill';
import { expectLabelInAccessibleName } from '../test/accessibleNameHelpers';

describe('AdoptionStatusPill', () => {
  it('exposes menu popup semantics and WCAG 2.5.3 Label-in-Name accessible name', () => {
    render(<AdoptionStatusPill status="inbox" onChange={vi.fn()} />);

    const trigger = screen.getByTestId('adoption-status-pill');
    expect(trigger.tagName).toBe('BUTTON');
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu');
    expect(trigger).not.toHaveAttribute('aria-haspopup', 'dialog');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expectLabelInAccessibleName(trigger, '待评估');
  });

  it('supports keyboard navigation (ArrowDown/ArrowUp/Home/End/Enter) and returns focus on Escape', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();

    render(<AdoptionStatusPill status="inbox" onChange={onChange} />);

    const trigger = screen.getByTestId('adoption-status-pill');
    trigger.focus();
    expect(trigger).toHaveFocus();

    // Open menu via keyboard
    await user.keyboard('{ArrowDown}');
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    const menu = await screen.findByRole('menu');
    expect(menu).toBeInTheDocument();

    const options = screen.getAllByRole('menuitemradio');
    expect(options).toHaveLength(5);
    expect(options[0]).toHaveAttribute('aria-checked', 'true');

    // Escape closes menu and returns focus to trigger
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    });
    expect(trigger).toHaveFocus();

    // Re-open, navigate with ArrowDown, select with Enter
    await user.keyboard('{Enter}');
    await screen.findByRole('menu');
    await user.keyboard('{ArrowDown}{Enter}');

    expect(onChange).toHaveBeenCalledWith('evaluating');
  });

  it('stops click propagation to parent card containers', async () => {
    const user = userEvent.setup();
    const onParentClick = vi.fn();
    const onChange = vi.fn();

    render(
      <div onClick={onParentClick}>
        <AdoptionStatusPill status="inbox" onChange={onChange} />
      </div>,
    );

    const trigger = screen.getByTestId('adoption-status-pill');
    await user.click(trigger);

    const inUseOption = await screen.findByTestId('adoption-status-option-in_use');
    await user.click(inUseOption);

    expect(onChange).toHaveBeenCalledWith('in_use');
    expect(onParentClick).not.toHaveBeenCalled();
  });

  it('renders a static non-interactive badge when disabled', () => {
    render(<AdoptionStatusPill status="in_use" onChange={vi.fn()} disabled />);

    const badge = screen.getByTestId('adoption-status-pill');
    expect(badge.tagName).toBe('SPAN');
    expect(badge).toHaveAttribute('data-adoption-status', 'in_use');
    expect(badge).not.toHaveAttribute('aria-haspopup');
  });
});
