import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Avatar } from './avatar';

describe('Avatar', () => {
  it('renders the image when src is valid and falls back to an uppercase monogram on error', () => {
    render(
      <Avatar
        src="https://example.com/octocat.png"
        alt="octocat"
        fallbackName="octocat"
        fallbackTestId="avatar-monogram"
        className="size-7 rounded-sm"
      />,
    );

    const img = screen.getByRole('img', { name: 'octocat' });
    expect(img).toHaveAttribute('src', 'https://example.com/octocat.png');

    fireEvent.error(img);

    expect(screen.queryByRole('img', { name: 'octocat' })).not.toBeInTheDocument();
    const fallback = screen.getByTestId('avatar-monogram');
    expect(fallback).toHaveTextContent('O');
    expect(fallback).toHaveAttribute('aria-hidden', 'true');
    expect(fallback.className).toContain('size-7');
  });

  it('resets error state when src changes to a new URL', () => {
    const { rerender } = render(
      <Avatar
        src="https://example.com/broken.png"
        alt="alice"
        fallbackTestId="avatar-monogram"
        className="size-6 rounded-sm"
      />,
    );

    fireEvent.error(screen.getByRole('img', { name: 'alice' }));
    expect(screen.getByTestId('avatar-monogram')).toHaveTextContent('A');

    rerender(
      <Avatar
        src="https://example.com/recovered.png"
        alt="alice"
        fallbackTestId="avatar-monogram"
        className="size-6 rounded-sm"
      />,
    );

    expect(screen.queryByTestId('avatar-monogram')).not.toBeInTheDocument();
    const recoveredImg = screen.getByRole('img', { name: 'alice' });
    expect(recoveredImg).toHaveAttribute('src', 'https://example.com/recovered.png');
  });

  it('renders monogram fallback immediately when src is empty or missing', () => {
    render(
      <Avatar
        src={null}
        alt=""
        fallbackName="beta-org"
        fallbackTestId="avatar-monogram"
        className="size-5 rounded-sm"
      />,
    );

    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(screen.getByTestId('avatar-monogram')).toHaveTextContent('B');
  });

  it('falls back to question mark when neither fallbackName nor alt is provided', () => {
    render(<Avatar src="" alt="" fallbackTestId="avatar-monogram" />);
    expect(screen.getByTestId('avatar-monogram')).toHaveTextContent('?');
  });
});
