/**
 * Pure bookmarklet script builders for triggering `github-stars-manager://`
 * deep links directly from the user's browser bookmark bar.
 */

export type BookmarkletActionId = 'auto' | 'watch-release' | 'save-snippet' | 'open-repo';

const SCHEME = 'github-stars-manager://';

/**
 * Generates a compact, single-line `javascript:` bookmarklet URL for the given
 * action preset. Scripts only read `location`, `document.title`, and
 * `window.getSelection()` in the active browser tab and navigate to the local
 * `github-stars-manager://` custom protocol.
 */
export function buildBookmarkletScript(action: BookmarkletActionId): string {
  const e = 'encodeURIComponent';
  switch (action) {
    case 'watch-release':
      return `javascript:(function(){var u=location.href;location.href='${SCHEME}watch-release?url='+${e}(u);})();`;
    case 'save-snippet':
      return `javascript:(function(){var h=location.hostname.toLowerCase(),s=(window.getSelection&&String(window.getSelection()).trim())||'';if(h==='gist.github.com'){location.href='${SCHEME}save-snippet?url='+${e}(location.href);return;}var q='title='+${e}(document.title||'')+(s?'&content='+${e}(s):'&content='+${e}(location.href));location.href='${SCHEME}save-snippet?'+q;})();`;
    case 'open-repo':
      return `javascript:(function(){var u=location.href;location.href='${SCHEME}open-repo?url='+${e}(u);})();`;
    case 'auto':
    default:
      return `javascript:(function(){var h=location.hostname.toLowerCase(),p=location.pathname,u=location.href;if(h==='gist.github.com'){location.href='${SCHEME}save-snippet?url='+${e}(u);return;}if(h==='github.com'||h==='www.github.com'){var seg=p.split('/').filter(Boolean);if(seg.length>=3&&seg[2].toLowerCase()==='releases'){location.href='${SCHEME}watch-release?url='+${e}(u);return;}if(seg.length>=2){location.href='${SCHEME}add-repo?url='+${e}(u)+'&star=true';return;}}var s=(window.getSelection&&String(window.getSelection()).trim())||u;location.href='${SCHEME}batch-star?content='+${e}(s);})();`;
  }
}

export const BOOKMARKLET_PRESETS: ReadonlyArray<{
  id: BookmarkletActionId;
  script: string;
}> = [
  { id: 'auto', script: buildBookmarkletScript('auto') },
  { id: 'watch-release', script: buildBookmarkletScript('watch-release') },
  { id: 'save-snippet', script: buildBookmarkletScript('save-snippet') },
  { id: 'open-repo', script: buildBookmarkletScript('open-repo') },
];
