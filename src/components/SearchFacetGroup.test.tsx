import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SearchFacetGroup } from './SearchFacetGroup';
import { assertContinuousHeadingHierarchy } from '../test/landmarkHeadingHelpers';

const baseProps = {
  title: 'Languages',
  items: [
    { value: 'TypeScript', count: 12 },
    { value: 'Rust', count: 5 },
  ],
  selected: [],
  onToggle: vi.fn(),
  maxShown: 10,
  filterPlaceholder: 'Filter languages',
  filterAriaLabel: 'Filter languages',
  clearFilterAriaLabel: 'Clear',
  showAllLabel: (count: number) => `Show all (${count})`,
  showLessLabel: 'Show less',
  noMatchesLabel: 'No matches',
  chipBaseClass: 'chip-base',
  chipActiveClass: 'chip-active',
  chipInactiveClass: 'chip-inactive',
};

describe('SearchFacetGroup', () => {
  it('renders an h2 heading by default and avoids translucent opacity-70 counts', () => {
    const { container } = render(
      <div>
        <h1>Repositories</h1>
        <SearchFacetGroup {...baseProps} />
      </div>,
    );

    const heading = screen.getByRole('heading', { level: 2, name: /Languages/ });
    expect(heading).toBeInTheDocument();
    expect(container.querySelector('.opacity-70')).toBeNull();
    assertContinuousHeadingHierarchy(container);
  });

  it('supports custom headingLevel prop', () => {
    const { container } = render(
      <div>
        <h1>Repositories</h1>
        <h2>Filters</h2>
        <SearchFacetGroup {...baseProps} headingLevel="h3" />
      </div>,
    );

    expect(screen.getByRole('heading', { level: 3, name: /Languages/ })).toBeInTheDocument();
    assertContinuousHeadingHierarchy(container);
  });
});
