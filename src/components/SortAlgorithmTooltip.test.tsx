import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { SortAlgorithmTooltip } from './SortAlgorithmTooltip';

describe('SortAlgorithmTooltip', () => {
  it('toggles the algorithm popover on click and Enter without opening on hover alone', async () => {
    const user = userEvent.setup();
    render(<SortAlgorithmTooltip channelId="hot-release" language="zh" />);

    const trigger = screen.getByRole('button', { name: '热门发布' });
    expect(trigger).not.toHaveAttribute('title');

    // Hovering alone should not open the click/focus Popover
    await user.hover(trigger);
    expect(screen.queryByText('🚀 跟踪项目最新动态')).not.toBeInTheDocument();

    // Clicking opens the popover and stays open after unhovering
    await user.click(trigger);
    expect(await screen.findByText('🚀 跟踪项目最新动态')).toBeInTheDocument();
    await user.unhover(trigger);
    expect(screen.getByText('🚀 跟踪项目最新动态')).toBeInTheDocument();

    // Escape closes it cleanly
    await user.keyboard('{Escape}');
    expect(screen.queryByText('🚀 跟踪项目最新动态')).not.toBeInTheDocument();

    // Keyboard Enter toggles it open
    trigger.focus();
    await user.keyboard('{Enter}');
    expect(await screen.findByText('🚀 跟踪项目最新动态')).toBeInTheDocument();
  });
});
