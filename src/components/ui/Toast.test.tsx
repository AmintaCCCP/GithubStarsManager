import React from 'react';
import * as ToastPrimitive from '@radix-ui/react-toast';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Toast } from './Toast';

const renderToast = (props: React.ComponentProps<typeof Toast>) =>
  render(
    <ToastPrimitive.Provider swipeDirection="up">
      <Toast {...props} />
      <ToastPrimitive.Viewport />
    </ToastPrimitive.Provider>,
  );

describe('Toast layout and overflow protection', () => {
  it('constrains long unbroken incremental vector index error text, action button, and close button inside the container', () => {
    const onOpenSettings = vi.fn();
    const onClose = vi.fn();
    const longErrorMessage =
      '增量索引仓库向量失败：Error: Failed to connect to https://github-stars-vector-worker.example.workers.dev/api/v1/vectors/upsert?batch=1234567890abcdef (ECONNREFUSED)';

    renderToast({
      message: longErrorMessage,
      type: 'error',
      closeLabel: '关闭',
      onClose,
      action: {
        label: '前往向量搜索设置',
        onClick: onOpenSettings,
      },
    });

    const description = screen.getByText(longErrorMessage);
    const toastRoot = description.closest('li[data-toast-type="error"]') as HTMLElement;
    const contentWrapper = description.parentElement as HTMLElement;
    const actionButton = screen.getByRole('button', { name: '前往向量搜索设置' });
    const closeButton = screen.getByRole('button', { name: '关闭' });

    expect(toastRoot).not.toBeNull();
    expect(toastRoot.className).toContain('overflow-hidden');
    expect(toastRoot.className).toContain('max-w-full');
    expect(toastRoot.className).toContain('items-start');

    expect(contentWrapper.className).toContain('min-w-0');
    expect(contentWrapper.className).toContain('flex-1');
    expect(contentWrapper.className).toContain('flex-wrap');

    expect(description.className).toContain('min-w-0');
    expect(description.className).toContain('break-words');
    expect(description.className).toContain('[overflow-wrap:anywhere]');

    // Soft border and keyboard focus ring preserved on action button
    expect(actionButton.className).toContain('border-default');
    expect(actionButton.className).not.toContain('border-control');
    expect(actionButton.className).toContain('focus-visible:ring-2');
    expect(actionButton.className).toContain('max-w-full');
    expect(actionButton.className).not.toContain('whitespace-nowrap');

    // Close button remains shrink-0 and focus-visible accessible
    expect(closeButton.className).toContain('shrink-0');
    expect(closeButton.className).toContain('focus-visible:ring-2');

    fireEvent.click(actionButton);
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it('supports English incremental vector indexing failure copy with Vector Search Settings action', () => {
    const onOpenSettings = vi.fn();
    const message =
      'Incremental vector indexing failed: Request failed with status 502 Bad Gateway at https://vector-worker.example.workers.dev/api/v1/upsert';

    renderToast({
      message,
      type: 'error',
      closeLabel: 'Close',
      onClose: vi.fn(),
      action: {
        label: 'Vector Search Settings',
        onClick: onOpenSettings,
      },
    });

    const actionButton = screen.getByRole('button', { name: 'Vector Search Settings' });
    const closeButton = screen.getByRole('button', { name: 'Close' });
    expect(actionButton).toBeInTheDocument();
    expect(closeButton).toBeInTheDocument();

    fireEvent.click(actionButton);
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });
});
