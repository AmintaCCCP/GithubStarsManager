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

  it('supports create mode with empty default selection, hides delete button, and submits via onCreate', () => {
    const onCreate = vi.fn();
    const onClose = vi.fn();
    const skillsWithTypes: UnifiedSkillItem[] = [
      {
        ...SKILLS[0],
        local: {
          id: 'skill-1',
          name: 'Code Review',
          slug: 'code-review',
          description: '',
          rootId: 'claude',
          rootLabel: 'Claude',
          dirPath: '/tmp/skill-1',
          entryFilePath: '/tmp/skill-1/SKILL.md',
          entryFileName: 'SKILL.md',
          contentHash: 'h1',
          content: '# Review',
          isManaged: false,
          isReadOnly: false,
          enabled: true,
          files: ['SKILL.md'],
          updatedAt: '2026-01-01T00:00:00Z',
        },
      },
      {
        id: 'skill-remote',
        slug: 'remote-skill',
        name: 'Remote Skill',
        description: 'Remote only',
        status: 'remote_only',
      },
    ];

    render(
      <SkillScenarioEditDialog
        mode="create"
        open={true}
        scenario={null}
        allSkills={skillsWithTypes}
        onClose={onClose}
        onSave={vi.fn()}
        onCreate={onCreate}
        onDelete={vi.fn()}
      />,
    );

    expect(screen.queryByTestId('scenario-edit-delete-btn')).toBeNull();
    const checkboxes = screen.getAllByRole('checkbox') as HTMLInputElement[];
    expect(checkboxes.every((c) => !c.checked)).toBe(true);

    // Writability badges are displayed
    expect(screen.getByText('aiSkills.skill-writable-local')).toBeTruthy();
    expect(screen.getByText('aiSkills.skill-remote-only')).toBeTruthy();

    fireEvent.change(screen.getByTestId('scenario-edit-name-input'), {
      target: { value: 'Daily Dev' },
    });
    fireEvent.change(screen.getByTestId('scenario-edit-desc-input'), {
      target: { value: 'Core daily tools' },
    });
    fireEvent.click(checkboxes[0]);
    fireEvent.click(screen.getByTestId('scenario-edit-save-btn'));

    expect(onCreate).toHaveBeenCalledWith({
      name: 'Daily Dev',
      description: 'Core daily tools',
      skillIds: ['skill-1'],
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('prefills initialSkillIds from batch selection in create mode', () => {
    const onCreate = vi.fn();

    render(
      <SkillScenarioEditDialog
        mode="create"
        open={true}
        scenario={null}
        initialSkillIds={['skill-2']}
        allSkills={SKILLS}
        onClose={vi.fn()}
        onSave={vi.fn()}
        onCreate={onCreate}
        onDelete={vi.fn()}
      />,
    );

    const checkboxes = screen.getAllByRole('checkbox') as HTMLInputElement[];
    expect(checkboxes[0].checked).toBe(false);
    expect(checkboxes[1].checked).toBe(true);
    expect(screen.getByText('aiSkills.scenario-prefilled-batch')).toBeTruthy();
  });

  it('keeps the in-progress create draft when the parent passes a new initialSkillIds array identity', () => {
    const onCreate = vi.fn();
    const props = {
      mode: 'create' as const,
      open: true,
      scenario: null,
      allSkills: SKILLS,
      onClose: vi.fn(),
      onSave: vi.fn(),
      onCreate,
      onDelete: vi.fn(),
    };
    const { rerender } = render(
      <SkillScenarioEditDialog {...props} initialSkillIds={['skill-2']} />,
    );

    fireEvent.change(screen.getByTestId('scenario-edit-name-input'), {
      target: { value: 'Daily Dev' },
    });
    fireEvent.change(screen.getByTestId('scenario-edit-desc-input'), {
      target: { value: 'typed by the user' },
    });
    const checkboxes = screen.getAllByRole('checkbox') as HTMLInputElement[];
    fireEvent.click(checkboxes[0]); // skill-1 on
    fireEvent.click(checkboxes[1]); // skill-2 off

    // Simulate a background list refresh in the parent: same contents, new identities.
    rerender(
      <SkillScenarioEditDialog
        {...props}
        allSkills={SKILLS.map((s) => ({ ...s }))}
        initialSkillIds={['skill-2']}
      />,
    );

    expect((screen.getByTestId('scenario-edit-name-input') as HTMLInputElement).value).toBe(
      'Daily Dev',
    );
    expect((screen.getByTestId('scenario-edit-desc-input') as HTMLInputElement).value).toBe(
      'typed by the user',
    );
    const after = screen.getAllByRole('checkbox') as HTMLInputElement[];
    expect(after[0].checked).toBe(true);
    expect(after[1].checked).toBe(false);

    // The submitted payload reflects the user's edits, not the re-seeded prefill.
    fireEvent.click(screen.getByTestId('scenario-edit-save-btn'));
    expect(onCreate).toHaveBeenCalledWith({
      name: 'Daily Dev',
      description: 'typed by the user',
      skillIds: ['skill-1'],
    });
  });
});
