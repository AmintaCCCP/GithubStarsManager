import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { NumberInput, type DraftCommitMeta } from './NumberInput';

function DraftHarness({
  initial = '5',
  min = 1,
  max = 10,
  onCommit,
  onCancel,
}: {
  initial?: string;
  min?: number;
  max?: number;
  onCommit: (parsed: number | null, meta?: DraftCommitMeta) => void;
  onCancel?: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  return (
    <div>
      <label htmlFor="max-turns">Max turns</label>
      <NumberInput
        id="max-turns"
        draftValue={draft}
        min={min}
        max={max}
        onDraftChange={setDraft}
        onDraftCommit={onCommit}
        onDraftCancel={() => {
          setDraft(initial);
          onCancel?.();
        }}
      />
    </div>
  );
}

describe('NumberInput draft mode (Escape cancel & clamp/invalid metadata)', () => {
  it('cancels draft edits on Escape and calls onDraftCancel without committing', () => {
    const onDraftCommit = vi.fn();
    const onDraftCancel = vi.fn();

    render(<DraftHarness onCommit={onDraftCommit} onCancel={onDraftCancel} />);

    const input = screen.getByLabelText('Max turns') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '99' } });
    expect(input.value).toBe('99');

    fireEvent.keyDown(input, { key: 'Escape' });
    expect(input.value).toBe('5');
    expect(onDraftCancel).toHaveBeenCalledTimes(1);
    expect(onDraftCommit).not.toHaveBeenCalled();

    fireEvent.blur(input);
    expect(onDraftCommit).not.toHaveBeenCalled();
  });

  it('reports clamped and invalid metadata on commit', () => {
    const onDraftCommit = vi.fn();

    render(<DraftHarness onCommit={onDraftCommit} />);

    const input = screen.getByLabelText('Max turns') as HTMLInputElement;

    fireEvent.change(input, { target: { value: '50' } });
    fireEvent.blur(input);
    expect(onDraftCommit).toHaveBeenLastCalledWith(10, {
      status: 'clamped',
      raw: '50',
      parsed: 50,
      clamped: 10,
    });

    fireEvent.change(input, { target: { value: '' } });
    fireEvent.blur(input);
    expect(onDraftCommit).toHaveBeenLastCalledWith(null, {
      status: 'invalid',
      raw: '',
      parsed: null,
      clamped: null,
    });
  });

  it('keeps normal blur commits after Escape when no cancel handler is provided', () => {
    const onDraftCommit = vi.fn();
    function NoCancelHarness() {
      const [draft, setDraft] = useState('5');
      return (
        <div>
          <label htmlFor="no-cancel">No cancel</label>
          <NumberInput
            id="no-cancel"
            draftValue={draft}
            min={1}
            max={10}
            onDraftChange={setDraft}
            onDraftCommit={onDraftCommit}
          />
        </div>
      );
    }

    render(<NoCancelHarness />);
    const input = screen.getByLabelText('No cancel') as HTMLInputElement;

    fireEvent.change(input, { target: { value: '7' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onDraftCommit).not.toHaveBeenCalled();

    fireEvent.blur(input);
    expect(onDraftCommit).toHaveBeenLastCalledWith(7, {
      status: 'committed',
      raw: '7',
      parsed: 7,
      clamped: 7,
    });
  });
});
