import React, { useCallback, useEffect, useState } from 'react';
import { useT } from '../i18n/useT';

function findActiveTarget(id: string): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const candidates = document.querySelectorAll<HTMLElement>(`[id="${id}"]`);
  for (const element of candidates) {
    if (!element.closest('[hidden], [inert], [aria-hidden="true"]')) {
      return element;
    }
  }
  if (id === 'main-content') {
    const main = document.querySelector<HTMLElement>('main');
    if (main && !main.closest('[hidden], [inert], [aria-hidden="true"]')) {
      return main;
    }
  }
  return null;
}

export const SkipLinks: React.FC = () => {
  const t = useT('common');
  const [hasSidebar, setHasSidebar] = useState<boolean>(() =>
    Boolean(findActiveTarget('workspace-sidebar')),
  );

  const syncSidebarPresence = useCallback(() => {
    setHasSidebar(Boolean(findActiveTarget('workspace-sidebar')));
  }, []);

  useEffect(() => {
    syncSidebarPresence();
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') {
      return undefined;
    }
    const observer = new MutationObserver(syncSidebarPresence);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['id', 'hidden', 'inert', 'aria-hidden'],
    });
    return () => observer.disconnect();
  }, [syncSidebarPresence]);

  const handleSkip = useCallback(
    (targetId: string) => (event: React.MouseEvent<HTMLAnchorElement>) => {
      event.preventDefault();
      const target = findActiveTarget(targetId);
      if (!target) return;
      if (!target.hasAttribute('tabindex')) {
        target.setAttribute('tabindex', '-1');
      }
      target.focus();
    },
    [],
  );

  return (
    <nav
      aria-label={t('skipLinks.navigation-label')}
      onFocus={syncSidebarPresence}
      className="sr-only focus-within:not-sr-only focus-within:fixed focus-within:left-3 focus-within:top-2 focus-within:z-[100] focus-within:flex focus-within:items-center focus-within:gap-2 focus-within:rounded-lg focus-within:border focus-within:border-default focus-within:bg-floating focus-within:p-1.5 focus-within:shadow-elev-2"
    >
      <a
        href="#main-content"
        onClick={handleSkip('main-content')}
        className="inline-flex h-8 items-center rounded-md bg-foreground px-3 text-label-sm font-medium text-background no-underline transition-colors hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-floating"
      >
        {t('skipLinks.skip-to-main')}
      </a>
      {hasSidebar && (
        <a
          href="#workspace-sidebar"
          onClick={handleSkip('workspace-sidebar')}
          className="inline-flex h-8 items-center rounded-md border border-default bg-raised px-3 text-label-sm font-medium text-foreground no-underline transition-colors hover:bg-fill-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-floating"
        >
          {t('skipLinks.skip-to-sidebar')}
        </a>
      )}
    </nav>
  );
};
