import fs from 'node:fs';
import path from 'node:path';
import postcss, { type AtRule, type ChildNode, type Node, type Rule } from 'postcss';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Modal } from './components/Modal';
import { WorkspacePageHeader } from './components/WorkspacePageHeader';

const indexCssPath = path.resolve(__dirname, 'index.css');
const indexCssSource = fs.readFileSync(indexCssPath, 'utf8');
const parsedCss = postcss.parse(indexCssSource, { from: indexCssPath });

function isInsideComponentsLayer(node: ChildNode): boolean {
  let current: Node | undefined = node.parent;
  while (current) {
    if (
      current.type === 'atrule' &&
      (current as AtRule).name === 'layer' &&
      (current as AtRule).params.trim() === 'components'
    ) {
      return true;
    }
    current = current.parent;
  }
  return false;
}

function isInsideMobileOnlyMedia(node: ChildNode): boolean {
  let current: Node | undefined = node.parent;
  while (current) {
    if (
      current.type === 'atrule' &&
      (current as AtRule).name === 'media' &&
      (current as AtRule).params.includes('max-width: 639px')
    ) {
      return true;
    }
    current = current.parent;
  }
  return false;
}

function findRulesMatching(pattern: RegExp): Rule[] {
  const matched: Rule[] = [];
  parsedCss.walkRules((rule) => {
    if (!isInsideMobileOnlyMedia(rule) && pattern.test(rule.selector)) {
      matched.push(rule);
    }
  });
  return matched;
}

describe('index.css Tailwind v4 @layer components cascade', () => {
  it('wraps all .app-dialog-* rules in @layer components without !important or manual width/padding/gap whitelists', () => {
    const dialogRules = findRulesMatching(/(?:^|,\s*)\.app-dialog-/);
    expect(dialogRules.length).toBeGreaterThan(0);

    for (const rule of dialogRules) {
      expect(
        isInsideComponentsLayer(rule),
        `Expected selector "${rule.selector}" to be inside @layer components`,
      ).toBe(true);
      rule.walkDecls((decl) => {
        expect(
          Boolean(decl.important),
          `Unexpected !important on "${rule.selector}" declaration "${decl.prop}: ${decl.value}"`,
        ).toBe(false);
      });
    }

    // Manual 6-class width whitelist and manual p-0 / gap-0 overrides must be removed
    expect(findRulesMatching(/\.app-dialog-content\.max-w-/)).toHaveLength(0);
    expect(findRulesMatching(/\.app-dialog-content\.p-0\b/)).toHaveLength(0);
    expect(findRulesMatching(/\.app-dialog-content\.gap-0\b/)).toHaveLength(0);

    // Default width and fullscreen layout rules must remain intact
    const contentRules = findRulesMatching(/^\.app-dialog-content$/);
    expect(contentRules).toHaveLength(1);
    expect(contentRules[0].toString()).toContain('max-width: var(--app-dialog-default-width)');

    const fullscreenRules = findRulesMatching(/\.app-dialog-content\.app-dialog-fullscreen\b/);
    expect(fullscreenRules.length).toBeGreaterThanOrEqual(1);
  });

  it('wraps .app-workspace-meta-pill and workspace header rules in @layer components while keeping .app-list-row-tag styling', () => {
    const workspaceRules = findRulesMatching(
      /\.app-workspace-(?:page-header|breadcrumb|title|description|meta|page-actions|header-note)/,
    );
    expect(workspaceRules.length).toBeGreaterThan(0);

    for (const rule of workspaceRules) {
      expect(
        isInsideComponentsLayer(rule),
        `Expected selector "${rule.selector}" to be inside @layer components`,
      ).toBe(true);
      rule.walkDecls((decl) => {
        expect(Boolean(decl.important)).toBe(false);
      });
    }

    const listRowTagRules = findRulesMatching(/\.app-list-row-tag/);
    expect(listRowTagRules.length).toBeGreaterThan(0);
    expect(listRowTagRules[0].toString()).toContain('border: 1px solid var(--border-subtle)');
  });

  it('defines the shared --app-overlay-right-inset token and removes deprecated dock/back-to-top CSS vars', () => {
    expect(indexCssSource).toContain('--app-overlay-right-inset: 1.25rem;');
    expect(indexCssSource).not.toContain('--app-overlay-dock-height');
    expect(indexCssSource).not.toContain('--app-back-to-top-bottom');
  });

  it('renders scrollable Modal with width utility and header padding utilities, and keeps fullscreen modals uncapped', () => {
    const { rerender } = render(
      <Modal isOpen onClose={() => {}} title="New Gist" maxWidth="max-w-4xl" scrollable>
        <div>Body</div>
      </Modal>,
    );

    const dialog = screen.getByRole('dialog');
    expect(dialog.className).toContain('app-dialog-content');
    expect(dialog.className).toContain('max-w-4xl');
    expect(dialog.className).toContain('p-0');
    expect(dialog.className).toContain('gap-0');
    expect(dialog.className).toContain('max-h-[85vh]');

    const header = dialog.querySelector('.app-dialog-header') as HTMLElement;
    expect(header).not.toBeNull();
    expect(header.className).toContain('pr-12');
    expect(header.className).toContain('py-4');

    rerender(
      <Modal isOpen onClose={() => {}} title="Fullscreen Plugin" fullscreen scrollable>
        <div>Plugin Body</div>
      </Modal>,
    );

    const fullscreenDialog = screen.getByRole('dialog');
    expect(fullscreenDialog.className).toContain('app-dialog-fullscreen');
    expect(fullscreenDialog.className).not.toContain('max-h-[85vh]');

    rerender(
      <Modal isOpen onClose={() => {}} title="Fullscreen Non-Scrollable" fullscreen>
        <div>Fullscreen Body</div>
      </Modal>,
    );

    const nonScrollableFullscreenDialog = screen.getByRole('dialog');
    expect(nonScrollableFullscreenDialog.className).toContain('app-dialog-fullscreen');
    expect(nonScrollableFullscreenDialog.className).not.toContain('overflow-y-auto');
    expect(nonScrollableFullscreenDialog.className).not.toContain('max-h-[85vh]');
  });

  it('renders WorkspacePageHeader with utility overrides targeting .app-workspace-meta-pill', () => {
    render(
      <WorkspacePageHeader
        title="Gists"
        meta={<span className="app-workspace-meta-pill">4 gists</span>}
      />,
    );

    const pill = screen.getByText('4 gists');
    const wrapper = pill.parentElement as HTMLElement;
    expect(wrapper.className).toContain('[&_.app-workspace-meta-pill]:border-0');
    expect(wrapper.className).toContain('[&_.app-workspace-meta-pill]:bg-transparent');
    expect(wrapper.className).toContain('[&_.app-workspace-meta-pill]:p-0');
    expect(wrapper.className).toContain('[&_.app-workspace-meta-pill]:min-h-0');
  });
});
