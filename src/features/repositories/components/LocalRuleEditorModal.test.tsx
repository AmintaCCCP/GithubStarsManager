import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { LocalRuleEditorModal } from './LocalRuleEditorModal';
import type { Category } from '../../../types';

const categories: Category[] = [
  { id: 'cat-1', name: 'Frontend', icon: 'code', keywords: [] },
  { id: 'cat-2', name: 'AI', icon: 'sparkles', keywords: [] },
];

describe('LocalRuleEditorModal accessibility', () => {
  it('binds all visible labels via FormField and exposes programmatic names for compact condition inputs', () => {
    render(
      <LocalRuleEditorModal
        isOpen
        onClose={vi.fn()}
        initialRule={null}
        categories={categories}
        onSave={vi.fn()}
      />,
    );

    expect(screen.getByLabelText(/规则名称|Rule name/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/条件组合方式|Match mode/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/归类到分类|Set category/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/追加自定义标签|Add tags/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/设置采用状态|Set adoption status/i)).toBeInTheDocument();

    // Non-between condition value input has an accessible name
    const condValueInput = screen.getByLabelText(/条件值|Condition value/i);
    expect(condValueInput).toBeInTheDocument();

    // Switching field to adoption_status renders a labelled select
    const fieldSelect = screen.getByLabelText(/字段|Field/i);
    fireEvent.change(fieldSelect, { target: { value: 'adoption_status' } });
    expect(screen.getByLabelText(/采用状态值|Adoption status value/i)).toBeInTheDocument();
  });

  it('associates rule name validation error with aria-describedby and aria-invalid via FormField', () => {
    const onSave = vi.fn();
    render(
      <LocalRuleEditorModal
        isOpen
        onClose={vi.fn()}
        initialRule={null}
        categories={categories}
        onSave={onSave}
      />,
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
});
