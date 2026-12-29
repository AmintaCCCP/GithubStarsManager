import { act, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LiveStatusRegion, useProgressMilestoneAnnouncement } from './live-status-region';

function MilestoneHarness(props: {
  active: boolean;
  current: number;
  total: number;
  phase?: string;
}) {
  const announcement = useProgressMilestoneAnnouncement({
    active: props.active,
    current: props.current,
    total: props.total,
    phase: props.phase,
    formatMessage: ({ current, total, percent, phase }) =>
      `${phase ? `${phase}: ` : ''}${current}/${total} (${percent}%)`,
  });
  return <LiveStatusRegion message={announcement} />;
}

describe('LiveStatusRegion', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('stays mounted with sr-only polite live-region semantics without role="status" even when empty', () => {
    const { container, rerender } = render(<LiveStatusRegion message="" />);
    const region = container.querySelector<HTMLElement>('[aria-live="polite"]')!;
    expect(region).toHaveAttribute('aria-live', 'polite');
    expect(region).toHaveAttribute('aria-atomic', 'true');
    expect(region).not.toHaveAttribute('role');
    expect(region).toHaveClass('sr-only');
    expect(region).toHaveTextContent('');

    rerender(<LiveStatusRegion message="Vector search active" />);
    expect(region).toHaveTextContent('Vector search active');
  });

  it('debounces rapid status updates when debounceMs is provided', () => {
    vi.useFakeTimers();
    const { container, rerender } = render(
      <LiveStatusRegion message="10 repositories" debounceMs={300} />,
    );
    const region = container.querySelector<HTMLElement>('[aria-live="polite"]')!;
    expect(region).toHaveTextContent('');

    act(() => {
      vi.advanceTimersByTime(150);
    });
    rerender(<LiveStatusRegion message="5 repositories" debounceMs={300} />);
    expect(region).toHaveTextContent('');

    act(() => {
      vi.advanceTimersByTime(299);
    });
    expect(region).toHaveTextContent('');

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(region).toHaveTextContent('5 repositories');
  });

  it('throttles progress announcements to phase transitions and 25% milestones', () => {
    const { container, rerender } = render(
      <MilestoneHarness active={false} current={0} total={100} phase="readme" />,
    );
    const region = container.querySelector<HTMLElement>('[aria-live="polite"]')!;
    expect(region).toHaveTextContent('');

    // Start phase announces initial state
    rerender(<MilestoneHarness active current={0} total={100} phase="readme" />);
    expect(region).toHaveTextContent('readme: 0/100 (0%)');

    // Intermediate non-milestone ticks do not spam updates
    rerender(<MilestoneHarness active current={10} total={100} phase="readme" />);
    expect(region).toHaveTextContent('readme: 0/100 (0%)');

    rerender(<MilestoneHarness active current={24} total={100} phase="readme" />);
    expect(region).toHaveTextContent('readme: 0/100 (0%)');

    // Crossing 25% milestone updates
    rerender(<MilestoneHarness active current={25} total={100} phase="readme" />);
    expect(region).toHaveTextContent('readme: 25/100 (25%)');

    // Crossing 50% milestone updates
    rerender(<MilestoneHarness active current={52} total={100} phase="readme" />);
    expect(region).toHaveTextContent('readme: 52/100 (52%)');

    // Phase change announces immediately and resets bucket for new phase
    rerender(<MilestoneHarness active current={5} total={100} phase="embedding" />);
    expect(region).toHaveTextContent('embedding: 5/100 (5%)');

    // Completion announces
    rerender(<MilestoneHarness active current={100} total={100} phase="embedding" />);
    expect(region).toHaveTextContent('embedding: 100/100 (100%)');

    // Stopping clears announcement while keeping region mounted
    rerender(<MilestoneHarness active={false} current={100} total={100} phase="embedding" />);
    expect(region).toHaveTextContent('');
  });

  it('does not announce 100% before completion when the rounded percent reaches 100', () => {
    const { container, rerender } = render(
      <MilestoneHarness active current={150} total={200} phase="embedding" />,
    );
    const region = container.querySelector<HTMLElement>('[aria-live="polite"]')!;
    expect(region).toHaveTextContent('embedding: 150/200 (75%)');

    rerender(<MilestoneHarness active current={199} total={200} phase="embedding" />);
    // 99.5% rounds to 100% for display, but completion must not be announced yet.
    expect(region).toHaveTextContent('embedding: 150/200 (75%)');

    rerender(<MilestoneHarness active current={200} total={200} phase="embedding" />);
    expect(region).toHaveTextContent('embedding: 200/200 (100%)');
  });

  it('suppresses static initial message when silentOnMount is enabled and announces subsequent changes', () => {
    const { container, rerender } = render(<LiveStatusRegion message="10 forks" silentOnMount />);
    const region = container.querySelector<HTMLElement>('[aria-live="polite"]')!;
    expect(region).toHaveTextContent('');

    rerender(<LiveStatusRegion message="5 forks" silentOnMount />);
    expect(region).toHaveTextContent('5 forks');

    // Returning to the original value after a change is announced normally
    rerender(<LiveStatusRegion message="10 forks" silentOnMount />);
    expect(region).toHaveTextContent('10 forks');
  });

  it('supports politeness="assertive" without emitting role="status"', () => {
    const { container } = render(
      <LiveStatusRegion message="Permission missing" politeness="assertive" />,
    );
    const region = container.querySelector<HTMLElement>('[aria-live="assertive"]')!;
    expect(region).toHaveAttribute('aria-atomic', 'true');
    expect(region).not.toHaveAttribute('role');
    expect(region).toHaveClass('sr-only');
    expect(region).toHaveTextContent('Permission missing');
  });
});
