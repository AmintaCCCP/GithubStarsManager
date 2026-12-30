import { describe, expect, it } from 'vitest';
import { BOOKMARKLET_PRESETS, buildBookmarkletScript } from './bookmarkletUtils';

describe('bookmarkletUtils', () => {
  it('generates valid javascript: bookmarklets for all 4 presets', () => {
    expect(BOOKMARKLET_PRESETS).toHaveLength(4);
    for (const preset of BOOKMARKLET_PRESETS) {
      expect(preset.script).toMatch(/^javascript:\(function\(\)\{.*\}\)\(\);$/);
      expect(preset.script).toContain('github-stars-manager://');
      expect(preset.script).not.toContain('\n');
    }
  });

  it('maps each preset to its expected protocol action', () => {
    const auto = buildBookmarkletScript('auto');
    expect(auto).toContain('save-snippet?url=');
    expect(auto).toContain('watch-release?url=');
    expect(auto).toContain('add-repo?url=');
    expect(auto).toContain('batch-star?content=');

    expect(buildBookmarkletScript('watch-release')).toContain('watch-release?url=');
    expect(buildBookmarkletScript('save-snippet')).toContain('save-snippet?');
    expect(buildBookmarkletScript('open-repo')).toContain('open-repo?url=');
  });
});
