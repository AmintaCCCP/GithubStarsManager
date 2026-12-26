import { act, render, renderHook, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { SettingsConfigList, useModalOpenerFocus } from './SettingsConfigList';

interface TestConfig {
  id: string;
  name: string;
}

const defaultLabels = {
  add: 'Add Config',
  cancel: 'Cancel',
  test: 'Test Connection',
  edit: 'Edit',
  delete: 'Delete',
};

const defaultEmptyState = {
  icon: <span data-testid="empty-icon" />,
  title: 'No configurations yet',
  description: 'Click above to add one.',
};

describe('SettingsConfigList', () => {
  it('renders empty state when items is empty and forwards Add button opener', async () => {
    const user = userEvent.setup();
    const onAdd = vi.fn();

    render(
      <SettingsConfigList<TestConfig>
        title="Active Configuration"
        items={[]}
        activeId={null}
        onSelect={vi.fn()}
        radioIdPrefix="active-test"
        getItemAriaLabel={(item) => item.name}
        renderItemContent={(item) => <span>{item.name}</span>}
        testingId={null}
        showCancel={false}
        labels={defaultLabels}
        emptyState={defaultEmptyState}
        onAdd={onAdd}
        onCancel={vi.fn()}
        onTest={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
      />,
    );

    expect(screen.getByTestId('empty-icon')).toBeInTheDocument();
    expect(screen.getByText('No configurations yet')).toBeInTheDocument();
    expect(screen.getByText('Click above to add one.')).toBeInTheDocument();
    expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();

    const addButton = screen.getByRole('button', { name: 'Add Config' });
    await user.click(addButton);
    expect(onAdd).toHaveBeenCalledWith(addButton);
  });

  it('uses aria-labelledby when titleId is provided and aria-label when omitted', () => {
    const items: TestConfig[] = [{ id: '1', name: 'Primary' }];

    const { rerender } = render(
      <SettingsConfigList<TestConfig>
        title="Active AI Configuration"
        titleId="active-ai-heading"
        items={items}
        activeId="1"
        onSelect={vi.fn()}
        radioIdPrefix="active-ai"
        getItemAriaLabel={(item) => item.name}
        renderItemContent={(item) => <span>{item.name}</span>}
        testingId={null}
        showCancel={false}
        labels={defaultLabels}
        emptyState={defaultEmptyState}
        onAdd={vi.fn()}
        onCancel={vi.fn()}
        onTest={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
      />,
    );

    const groupWithTitleId = screen.getByRole('radiogroup', { name: 'Active AI Configuration' });
    expect(groupWithTitleId).toHaveAttribute('aria-labelledby', 'active-ai-heading');
    expect(groupWithTitleId).not.toHaveAttribute('aria-label');

    rerender(
      <SettingsConfigList<TestConfig>
        title="Active WebDAV Configuration"
        items={items}
        activeId="1"
        onSelect={vi.fn()}
        radioIdPrefix="active-webdav"
        getItemAriaLabel={(item) => item.name}
        renderItemContent={(item) => <span>{item.name}</span>}
        testingId={null}
        showCancel={false}
        labels={defaultLabels}
        emptyState={defaultEmptyState}
        onAdd={vi.fn()}
        onCancel={vi.fn()}
        onTest={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
      />,
    );

    const groupWithLabel = screen.getByRole('radiogroup', { name: 'Active WebDAV Configuration' });
    expect(groupWithLabel).toHaveAttribute('aria-label', 'Active WebDAV Configuration');
    expect(groupWithLabel).not.toHaveAttribute('aria-labelledby');
  });

  it('handles radio selection, testing spinner disabled state, Cancel button, and Edit opener forwarding', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const onCancel = vi.fn();
    const onTest = vi.fn();
    const onEdit = vi.fn();
    const onDelete = vi.fn();
    const items: TestConfig[] = [
      { id: 'cfg-1', name: 'Config One' },
      { id: 'cfg-2', name: 'Config Two' },
    ];

    render(
      <SettingsConfigList<TestConfig>
        title="Active Configuration"
        items={items}
        activeId="cfg-1"
        onSelect={onSelect}
        radioIdPrefix="active-test"
        getItemAriaLabel={(item) => item.name}
        renderItemContent={(item) => <span>{item.name}</span>}
        testingId="cfg-1"
        showCancel
        labels={defaultLabels}
        emptyState={defaultEmptyState}
        onAdd={vi.fn()}
        onCancel={onCancel}
        onTest={onTest}
        onEdit={onEdit}
        onDelete={onDelete}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);

    const radioOne = screen.getByRole('radio', { name: 'Config One' });
    const radioTwo = screen.getByRole('radio', { name: 'Config Two' });
    expect(radioOne).toHaveAttribute('id', 'active-test-cfg-1');
    expect(radioTwo).toHaveAttribute('id', 'active-test-cfg-2');

    await user.click(radioTwo);
    expect(onSelect).toHaveBeenCalledWith('cfg-2');

    const testButtons = screen.getAllByRole('button', { name: 'Test Connection' });
    expect(testButtons[0]).toBeDisabled();
    expect(testButtons[0].querySelector('svg.animate-spin')).not.toBeNull();
    expect(testButtons[1]).toBeEnabled();
    await user.click(testButtons[1]);
    expect(onTest).toHaveBeenCalledWith(items[1]);

    const editButtons = screen.getAllByRole('button', { name: 'Edit' });
    await user.click(editButtons[1]);
    expect(onEdit).toHaveBeenCalledWith(items[1], editButtons[1]);

    const deleteButtons = screen.getAllByRole('button', { name: 'Delete' });
    await user.click(deleteButtons[0]);
    expect(onDelete).toHaveBeenCalledWith(items[0]);
  });
});

describe('useModalOpenerFocus', () => {
  it('restores opener focus and runs onReset when closed with markClosing(true)', () => {
    const onReset = vi.fn();
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    const focusSpy = vi.spyOn(opener, 'focus');

    const { result } = renderHook(({ isOpen }) => useModalOpenerFocus(isOpen, onReset), {
      initialProps: { isOpen: false },
    });

    act(() => {
      result.current.recordOpener(opener);
      result.current.markClosing(true);
    });

    const event = new Event('closeAutoFocus', { cancelable: true });
    act(() => {
      result.current.handleCloseAutoFocus(event);
    });

    expect(event.defaultPrevented).toBe(true);
    expect(focusSpy).toHaveBeenCalledTimes(1);
    expect(onReset).toHaveBeenCalledTimes(1);

    opener.remove();
  });

  it('does not restore focus or reset when modal remains open (Keep editing)', () => {
    const onReset = vi.fn();
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    const focusSpy = vi.spyOn(opener, 'focus');

    const { result } = renderHook(({ isOpen }) => useModalOpenerFocus(isOpen, onReset), {
      initialProps: { isOpen: true },
    });

    act(() => {
      result.current.recordOpener(opener);
    });

    const event = new Event('closeAutoFocus', { cancelable: true });
    act(() => {
      result.current.handleCloseAutoFocus(event);
    });

    expect(event.defaultPrevented).toBe(false);
    expect(focusSpy).not.toHaveBeenCalled();
    expect(onReset).not.toHaveBeenCalled();

    opener.remove();
  });

  it('skips event.preventDefault() when opener is disconnected from the DOM', () => {
    const onReset = vi.fn();
    const opener = document.createElement('button');
    const focusSpy = vi.spyOn(opener, 'focus');

    const { result } = renderHook(({ isOpen }) => useModalOpenerFocus(isOpen, onReset), {
      initialProps: { isOpen: false },
    });

    act(() => {
      result.current.recordOpener(opener);
      result.current.markClosing(true);
    });

    const event = new Event('closeAutoFocus', { cancelable: true });
    act(() => {
      result.current.handleCloseAutoFocus(event);
    });

    expect(event.defaultPrevented).toBe(false);
    expect(focusSpy).not.toHaveBeenCalled();
    expect(onReset).toHaveBeenCalledTimes(1);
  });

  it('restores opener focus without calling onReset when closed with markClosing(false)', () => {
    const onReset = vi.fn();
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    const focusSpy = vi.spyOn(opener, 'focus');

    const { result } = renderHook(({ isOpen }) => useModalOpenerFocus(isOpen, onReset), {
      initialProps: { isOpen: false },
    });

    act(() => {
      result.current.recordOpener(opener);
      result.current.markClosing(false);
    });

    const event = new Event('closeAutoFocus', { cancelable: true });
    act(() => {
      result.current.handleCloseAutoFocus(event);
    });

    expect(event.defaultPrevented).toBe(true);
    expect(focusSpy).toHaveBeenCalledTimes(1);
    expect(onReset).not.toHaveBeenCalled();

    opener.remove();
  });

  it('selects item when clicking anywhere on row content via label htmlFor, without right-side buttons triggering selection', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const onEdit = vi.fn();
    const onDelete = vi.fn();
    const items: TestConfig[] = [
      { id: 'cfg-1', name: 'Primary NAS' },
      { id: 'cfg-2', name: 'Secondary NAS' },
    ];

    render(
      <SettingsConfigList<TestConfig>
        title="Active Configuration"
        items={items}
        activeId="cfg-1"
        onSelect={onSelect}
        radioIdPrefix="active-webdav"
        getItemAriaLabel={(item) => item.name}
        renderItemContent={(item) => <span>{item.name}</span>}
        testingId={null}
        showCancel={false}
        labels={defaultLabels}
        emptyState={defaultEmptyState}
        onAdd={vi.fn()}
        onCancel={vi.fn()}
        onTest={vi.fn()}
        onEdit={onEdit}
        onDelete={onDelete}
      />,
    );

    // Clicking item text inside the <label> selects cfg-2
    await user.click(screen.getByText('Secondary NAS'));
    expect(onSelect).toHaveBeenCalledWith('cfg-2');

    // Clicking Edit or Delete buttons does not trigger onSelect
    onSelect.mockClear();
    const editButtons = screen.getAllByRole('button', { name: 'Edit' });
    await user.click(editButtons[1]);
    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(onSelect).not.toHaveBeenCalled();

    const deleteButtons = screen.getAllByRole('button', { name: 'Delete' });
    await user.click(deleteButtons[1]);
    expect(onDelete).toHaveBeenCalledWith(items[1]);
    expect(onSelect).not.toHaveBeenCalled();
  });
});
