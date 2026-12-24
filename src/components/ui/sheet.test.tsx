import { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { KeepAliveViewActiveContext } from '../../hooks/useKeepAliveViewActive';
import { Sheet, SheetContent, SheetTitle } from './sheet';

const SheetHarness = ({ onContainerClick }: { onContainerClick: () => void }) => {
  const [open, setOpen] = useState(true);

  return (
    <div onClick={onContainerClick}>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="right">
          <div>Sheet empty area</div>
        </SheetContent>
      </Sheet>
    </div>
  );
};

describe('Sheet portal event boundaries', () => {
  it('does not bubble an overlay click to the React parent', () => {
    const onContainerClick = vi.fn();
    render(<SheetHarness onContainerClick={onContainerClick} />);

    const overlay = document.querySelector<HTMLElement>('[data-slot="sheet-overlay"]');
    expect(overlay).not.toBeNull();
    fireEvent.click(overlay!);

    expect(onContainerClick).not.toHaveBeenCalled();
    expect(screen.getByText('Sheet empty area')).toBeInTheDocument();
  });

  it('does not bubble a click on Sheet blank content to the React parent', () => {
    const onContainerClick = vi.fn();
    render(<SheetHarness onContainerClick={onContainerClick} />);

    fireEvent.click(screen.getByText('Sheet empty area'));

    expect(onContainerClick).not.toHaveBeenCalled();
  });

  it('merges closeClassName into the built-in close button so custom headers can align it', () => {
    render(
      <Sheet open>
        <SheetContent side="right" closeLabel="关闭" closeClassName="top-2">
          <div>Sheet empty area</div>
        </SheetContent>
      </Sheet>,
    );

    const closeButton = screen.getByRole('button', { name: '关闭' });
    // tailwind-merge 保证 top-2 覆盖默认 top-3（与头部行垂直居中）
    expect(closeButton.className).toContain('top-2');
    expect(closeButton.className).not.toMatch(/\btop-3\b/);
    expect(closeButton.className).toContain('focus-visible:ring-ring');
    expect(closeButton.className).not.toContain('focus-visible:ring-ring/50');
  });

  it('resolves localized default closeLabel when closeLabel prop is omitted', () => {
    render(
      <Sheet open>
        <SheetContent side="right">
          <div>Sheet default close</div>
        </SheetContent>
      </Sheet>,
    );

    expect(screen.getByRole('button', { name: '关闭' })).toBeInTheDocument();
  });

  it.each(['top', 'right', 'bottom', 'left'] as const)(
    'applies native CSS slide animation class for side="%s"',
    (side) => {
      render(
        <Sheet open>
          <SheetContent side={side}>
            <div>Sheet {side}</div>
          </SheetContent>
        </Sheet>,
      );

      const dialog = screen.getByRole('dialog');
      expect(dialog.className).toContain(`motion-sheet-${side}`);
      expect(dialog.className).not.toContain('animate-in');
      expect(dialog.className).not.toContain('slide-in-from-');
    },
  );

  it('suspends portal when KeepAliveViewActiveContext becomes false without calling onOpenChange and reopens on return', async () => {
    const onOpenChange = vi.fn();
    const onCloseAutoFocus = vi.fn();

    const { rerender } = render(
      <KeepAliveViewActiveContext value={true}>
        <Sheet open onOpenChange={onOpenChange}>
          <SheetContent side="right" onCloseAutoFocus={onCloseAutoFocus}>
            <SheetTitle>Release Sheet</SheetTitle>
            <div>Sheet body</div>
          </SheetContent>
        </Sheet>
      </KeepAliveViewActiveContext>,
    );

    expect(screen.getByRole('dialog', { name: 'Release Sheet' })).toBeInTheDocument();

    rerender(
      <KeepAliveViewActiveContext value={false}>
        <Sheet open onOpenChange={onOpenChange}>
          <SheetContent side="right" onCloseAutoFocus={onCloseAutoFocus}>
            <SheetTitle>Release Sheet</SheetTitle>
            <div>Sheet body</div>
          </SheetContent>
        </Sheet>
      </KeepAliveViewActiveContext>,
    );

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(onCloseAutoFocus).not.toHaveBeenCalled();

    rerender(
      <KeepAliveViewActiveContext value={true}>
        <Sheet open onOpenChange={onOpenChange}>
          <SheetContent side="right" onCloseAutoFocus={onCloseAutoFocus}>
            <SheetTitle>Release Sheet</SheetTitle>
            <div>Sheet body</div>
          </SheetContent>
        </Sheet>
      </KeepAliveViewActiveContext>,
    );

    expect(screen.getByRole('dialog', { name: 'Release Sheet' })).toBeInTheDocument();

    rerender(
      <KeepAliveViewActiveContext value={true}>
        <Sheet open={false} onOpenChange={onOpenChange}>
          <SheetContent side="right" onCloseAutoFocus={onCloseAutoFocus}>
            <SheetTitle>Release Sheet</SheetTitle>
            <div>Sheet body</div>
          </SheetContent>
        </Sheet>
      </KeepAliveViewActiveContext>,
    );

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => {
      expect(onCloseAutoFocus).toHaveBeenCalledTimes(1);
    });
  });
});
