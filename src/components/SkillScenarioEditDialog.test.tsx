import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SkillScenarioEditDialog } from './SkillScenarioEditDialog';
import type { SkillScenario } from '../features/skills/application/skillScenarios';
import type { UnifiedSkillItem } from '../types/aiSkills';

const mocks = vi.hoisted(() => ({
  confirm: vi.fn().mockResolvedValue(true),
  toast: vi.fn(),
}));

vi.mock('../hooks/useDialog', () => ({
  useDialog: () => ({
    confirm: mocks.confirm,
    toast: mocks.toast,
  }),
  useOptionalDialog: () => ({
    confirm: mocks.confirm,
    toast: mocks.toast,
  }),
}));

vi.mock('../i18n/useT', () => ({
  useT: () => (key: string) => key,
}));

const SKILLS: UnifiedSkillItem[] = [
  {
    id: 'skill-1',
    slug: 'code-review',
    name: 'Code Review',
    description: 'Reviews pull requests',
    status: 'local_only',
  },
  {
    id: 'skill-2',
    slug: 'frontend-ui',
    name: 'Frontend UI',
    description: 'Builds React layouts',
    status: 'synced',
  },
];

const SCENARIO: SkillScenario = {
  id: 'sc-1',
  name: 'Backend',
  description: 'Backend workflows',
  skillIds: ['skill-1'],
  enabled: true,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

describe('SkillScenarioEditDialog', () => {
  beforeEach(() => {
    mocks.confirm.mockReset().mockResolvedValue(true);
  });

  it('edits scenario metadata, toggles skill membership, and saves changes', () => {
    const onSave = vi.fn();
    const onDelete = vi.fn();
    const onClose = vi.fn();

    render(
      <SkillScenarioEditDialog
        scenario={SCENARIO}
        allSkills={SKILLS}
        onClose={onClose}
        onSave={onSave}
        onDelete={onDelete}
      />,
    );

    const nameInput = screen.getByTestId('scenario-edit-name-input') as HTMLInputElement;
    const descInput = screen.getByTestId('scenario-edit-desc-input') as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: 'Fullstack' } });
    fireEvent.change(descInput, { target: { value: 'All workflows' } });

    // Add skill-2
    const checkboxes = screen.getAllByRole('checkbox') as HTMLInputElement[];
    expect(checkboxes[0].checked).toBe(true);
    expect(checkboxes[1].checked).toBe(false);
    fireEvent.click(checkboxes[1]);

    fireEvent.click(screen.getByTestId('scenario-edit-save-btn'));

    expect(onSave).toHaveBeenCalledWith('sc-1', {
      name: 'Fullstack',
      description: 'All workflows',
      skillIds: ['skill-1', 'skill-2'],
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('asks for confirmation before deleting a scenario', async () => {
    const onDelete = vi.fn();
    const onClose = vi.fn();

    render(
      <SkillScenarioEditDialog
        scenario={SCENARIO}
        allSkills={SKILLS}
        onClose={onClose}
        onSave={vi.fn()}
        onDelete={onDelete}
      />,
    );

    fireEvent.click(screen.getByTestId('scenario-edit-delete-btn'));

    await waitFor(() => {
      expect(mocks.confirm).toHaveBeenCalledTimes(1);
      expect(onDelete).toHaveBeenCalledWith('sc-1');
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });
});
