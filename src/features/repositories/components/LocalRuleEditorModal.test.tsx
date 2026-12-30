import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { DialogProvider } from '../../../hooks/useDialog';
import { LocalRuleEditorModal } from './LocalRuleEditorModal';
import type { Category } from '../../../types';
import type { LocalAutoRule } from '../../../types/localRule';

const categories: Category[] = [
  { id: 'cat-1', name: 'Frontend', icon: 'code', keywords: [] },
  { id: 'cat-2', name: 'AI', icon: 'sparkles', keywords: [] },
];

const sampleRule: LocalAutoRule = {
  id: 'rule-1',
  name: 'AI Auto Tag',
  enabled: true,
  combinator: 'ALL',
  conditions: [
    {
      id: 'cond-1',
      field: 'language',
      operator: 'equals',
      value: 'TypeScript',
    },
  ],
  actions: {
    assignCategory: 'cat-2',
    addTags: ['ai'],
    setAdoptionStatus: 'evaluating',
  },
  stopOnMatch: true,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

describe('LocalRuleEditorModal', () => {
  it('binds all visible labels via FormField and exposes programmatic names for compact condition inputs', async () => {
    const user = userEvent.setup();
    render(
      <DialogProvider>
        <LocalRuleEditorModal
          isOpen
          onClose={vi.fn()}
          initialRule={null}
          categories={categories}
          onSave={vi.fn()}
        />
      </DialogProvider>,
    );

    expect(screen.getByLabelText(/规则名称|Rule name/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/条件组合方式|Match mode/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/归类到分类|Set category/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/追加自定义标签|Add tags/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/设置采用状态|Set adoption status/i)).toBeInTheDocument();

    // Non-between condition value input has an accessible name
    const condValueInput = screen.getByLabelText(/条件值|Condition value/i);
    expect(condValueInput).toBeInTheDocument();

    // Switching field to adoption_status via design-system Select renders a labelled select
    const fieldSelect = screen.getByLabelText(/字段|Field/i);
    await user.click(fieldSelect);
    await user.click(await screen.findByRole('option', { name: /采用状态|Adoption status/i }));
    expect(screen.getByLabelText(/采用状态值|Adoption status value/i)).toBeInTheDocument();
  });

  it('associates rule name validation error with aria-describedby and aria-invalid via FormField', () => {
    const onSave = vi.fn();
    render(
      <DialogProvider>
        <LocalRuleEditorModal
          isOpen
          onClose={vi.fn()}
          initialRule={null}
          categories={categories}
          onSave={onSave}
        />
      </DialogProvider>,
    );

    const saveButton = screen.getByRole('button', { name: /保存规则|Save rule|保存|Save/i });
    fireEvent.click(saveButton);

    const nameInput = screen.getByLabelText(/规则名称|Rule name/i);
    expect(nameInput).toHaveAttribute('aria-invalid', 'true');
    const describedBy = nameInput.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();

    const errorEl = document.getElementById(describedBy!);
    expect(errorEl).not.toBeNull();
    expect(errorEl).toHaveAttribute('role', 'alert');
    expect(onSave).not.toHaveBeenCalled();
  });

  it('closes immediately when clean and guards Cancel, Escape, and Close button when dirty', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    render(
      <DialogProvider>
        <LocalRuleEditorModal
          isOpen
          onClose={onClose}
          initialRule={sampleRule}
          categories={categories}
          onSave={vi.fn()}
        />
      </DialogProvider>,
    );

    // Clean cancel closes immediately without confirmation
    await user.click(screen.getByRole('button', { name: /取消|Cancel/i }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

    // Edit tags input -> dirty
    fireEvent.change(screen.getByTestId('local-rule-action-tags'), {
      target: { value: 'ai, llm' },
    });

    // Cancel triggers unsaved-changes confirm; Keep editing preserves draft
    await user.click(screen.getByRole('button', { name: /取消|Cancel/i }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(onClose).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: /继续编辑|Keep editing/i }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(screen.getByTestId('local-rule-action-tags')).toHaveValue('ai, llm');

    // Escape triggers unsaved-changes confirm; Keep editing preserves draft
    await user.keyboard('{Escape}');
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /继续编辑|Keep editing/i }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());

    // Header close button -> Discard changes closes modal
    await user.click(screen.getByRole('button', { name: /关闭|Close/i }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /放弃更改|Discard changes/i }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(2));
  });

  it('maps nullable category and adoption status sentinel options back to undefined on save', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();

    render(
      <DialogProvider>
        <LocalRuleEditorModal
          isOpen
          onClose={vi.fn()}
          initialRule={sampleRule}
          categories={categories}
          onSave={onSave}
        />
      </DialogProvider>,
    );

    // Clear category via __none__ sentinel
    await user.click(screen.getByTestId('local-rule-action-category'));
    await user.click(
      await screen.findByRole('option', { name: /不修改分类|Do not change category/i }),
    );

    // Clear adoption status via __none__ sentinel
    await user.click(screen.getByTestId('local-rule-action-adoption-status'));
    await user.click(
      await screen.findByRole('option', { name: /不更改采用状态|Do not change adoption status/i }),
    );

    await user.click(screen.getByTestId('local-rule-save-btn'));
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        actions: expect.objectContaining({
          assignCategory: undefined,
          setAdoptionStatus: undefined,
          addTags: ['ai'],
        }),
      }),
    );
  });

  it('treats legacy empty action values as none and ignores legacy tag whitespace', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const legacyRule = {
      ...sampleRule,
      actions: {
        ...sampleRule.actions,
        assignCategory: '',
        addTags: [' ai ', '  '],
        setAdoptionStatus: '',
      },
    } as unknown as LocalAutoRule;

    render(
      <DialogProvider>
        <LocalRuleEditorModal
          isOpen
          onClose={onClose}
          initialRule={legacyRule}
          categories={categories}
          onSave={vi.fn()}
        />
      </DialogProvider>,
    );

    expect(screen.getByTestId('local-rule-action-category')).toHaveTextContent(
      /不修改分类|Do not change category/i,
    );
    expect(screen.getByTestId('local-rule-action-adoption-status')).toHaveTextContent(
      /不更改采用状态|Do not change adoption status/i,
    );

    await user.click(screen.getByRole('button', { name: /取消|Cancel/i }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });
});
