import { describe, expect, it } from 'vitest';
import type { ElectronLocalAppInfo } from '../../../types/electron-desktop-extensions';
import type { RepoReleaseRule } from '../../../types/releaseMonitor';
import {
  findMatchingScannedAppForTarget,
  matchLocalAppsToRepos,
  resolveBoundTargetUpdates,
} from './localAppMatcher';

describe('localAppMatcher', () => {
  it('auto-binds high-confidence unique matches by bundle_id or exact non-generic name and path', () => {
    const apps: ElectronLocalAppInfo[] = [
      {
        type: 'macos_app',
        display_name: 'Caprine',
        bundle_id: 'com.sindresorhus.caprine',
        install_path: '/Applications/Caprine.app',
        version: '2.59.0',
      },
      {
        type: 'macos_app',
        display_name: 'Zed',
        bundle_id: 'dev.zed.Zed',
        install_path: '/Applications/Zed.app',
        version: '0.170.0',
      },
      {
        type: 'windows_registry',
        display_name: 'WezTerm',
        install_path: 'C:\\Program Files\\WezTerm\\wezterm-gui.exe',
        version: '20240203',
      },
    ];

    const repos = [
      { full_name: 'sindresorhus/caprine', name: 'caprine' },
      { full_name: 'zed-industries/zed', name: 'zed' },
      { full_name: 'wez/wezterm', name: 'wezterm' },
    ];

    const result = matchLocalAppsToRepos(apps, repos, {});
    expect(result.autoBindable.map((item) => item.repoKey).sort()).toEqual([
      'sindresorhus/caprine',
      'wez/wezterm',
      'zed-industries/zed',
    ]);
    expect(result.reviewCandidates).toEqual([]);
  });

  it('keeps low-confidence partial matches and generic names out of autoBindable', () => {
    const apps: ElectronLocalAppInfo[] = [
      {
        type: 'macos_app',
        display_name: 'Obsidian',
        bundle_id: 'md.obsidian',
        install_path: '/Applications/Obsidian.app',
        version: '1.7.0',
      },
      {
        type: 'macos_app',
        display_name: 'Notes',
        bundle_id: 'com.apple.Notes',
        install_path: '/System/Applications/Notes.app',
        version: '4.11',
      },
      {
        type: 'macos_app',
        display_name: 'Raycast',
        bundle_id: 'com.raycast.macos',
        install_path: '/Applications/Raycast.app',
        // Missing version cannot be auto-bound as a version baseline
      },
    ];

    const repos = [
      { full_name: 'obsidianmd/obsidian-releases', name: 'obsidian-releases' },
      { full_name: 'someone/notes', name: 'notes' },
      { full_name: 'raycast/raycast', name: 'raycast' },
    ];

    const result = matchLocalAppsToRepos(apps, repos, {});
    expect(result.autoBindable).toEqual([]);
    expect(result.candidatesByRepo['obsidianmd/obsidian-releases']).toHaveLength(1);
    expect(result.candidatesByRepo['obsidianmd/obsidian-releases'][0].confidence).toBe('low');
    expect(result.candidatesByRepo['raycast/raycast']).toHaveLength(1);
    expect(result.candidatesByRepo['raycast/raycast'][0].confidence).toBe('low');
  });

  it('demotes one-to-many and many-to-one high-confidence conflicts instead of auto-binding', () => {
    const apps: ElectronLocalAppInfo[] = [
      {
        type: 'macos_app',
        display_name: 'WezTerm',
        bundle_id: 'com.github.wez.wezterm',
        install_path: '/Applications/WezTerm.app',
        version: '20240101',
      },
      {
        type: 'macos_app',
        display_name: 'Zed',
        bundle_id: 'dev.zed.Zed',
        install_path: '/Applications/Zed.app',
        version: '0.160.0',
      },
      {
        type: 'macos_app',
        display_name: 'Zed',
        bundle_id: 'dev.zed.Zed-Preview',
        install_path: '/Applications/Zed Preview.app',
        version: '0.161.0',
      },
    ];

    // Many-to-one: two repos match the same WezTerm app
    // One-to-many: zed-industries/zed matches both Zed and Zed Preview? Let's test 1-to-many with 2 identical-repo installs
    const appsWithDuplicateInstall: ElectronLocalAppInfo[] = [
      ...apps.slice(0, 2),
      {
        type: 'executable',
        display_name: 'Zed',
        bundle_id: 'dev.zed.Zed',
        install_path: '/Users/dev/Applications/Zed.app',
        version: '0.161.0',
      },
    ];

    const repos = [
      { full_name: 'wez/wezterm', name: 'wezterm' },
      { full_name: 'fork-user/wezterm', name: 'wezterm' },
      { full_name: 'zed-industries/zed', name: 'zed' },
    ];

    const result = matchLocalAppsToRepos(appsWithDuplicateInstall, repos, {});
    expect(result.autoBindable).toEqual([]);
    expect(result.candidatesByRepo['wez/wezterm']?.[0].confidence).toBe('conflict');
    expect(result.candidatesByRepo['fork-user/wezterm']?.[0].confidence).toBe('conflict');
    expect(result.candidatesByRepo['zed-industries/zed']?.[0].confidence).toBe('conflict');
  });

  it('never overwrites repos that already have manual installed_version or local_target', () => {
    const apps: ElectronLocalAppInfo[] = [
      {
        type: 'macos_app',
        display_name: 'Caprine',
        bundle_id: 'com.sindresorhus.caprine',
        install_path: '/Applications/Caprine.app',
        version: '2.59.0',
      },
      {
        type: 'macos_app',
        display_name: 'Zed',
        bundle_id: 'dev.zed.Zed',
        install_path: '/Applications/Zed.app',
        version: '0.170.0',
      },
    ];

    const repos = [
      { full_name: 'sindresorhus/caprine', name: 'caprine' },
      { full_name: 'zed-industries/zed', name: 'zed' },
    ];

    const existingRules: Record<string, RepoReleaseRule> = {
      'sindresorhus/caprine': {
        prerelease_mode: 'inherit',
        version_include_regex: '',
        version_exclude_regex: '',
        installed_version: 'v2.58.0',
      },
      'zed-industries/zed': {
        prerelease_mode: 'inherit',
        version_include_regex: '',
        version_exclude_regex: '',
        local_target: { type: 'manual', display_name: 'Custom Zed' },
      },
    };

    const result = matchLocalAppsToRepos(apps, repos, existingRules);
    expect(result.autoBindable).toEqual([]);
    expect(result.reviewCandidates).toEqual([]);
  });

  it('does not auto-bind Tier 1 when a single bundle segment matches both owner and repo', () => {
    const apps: ElectronLocalAppInfo[] = [
      {
        type: 'macos_app',
        display_name: 'Mail',
        bundle_id: 'com.apple.mail',
        install_path: '/System/Applications/Mail.app',
        version: '16.0',
      },
      {
        type: 'macos_app',
        display_name: 'Notes',
        bundle_id: 'com.apple.Notes',
        install_path: '/System/Applications/Notes.app',
        version: '4.11',
      },
      {
        type: 'macos_app',
        display_name: 'Visual Studio Code',
        bundle_id: 'com.microsoft.code',
        install_path: '/Applications/Visual Studio Code.app',
        version: '1.95.0',
      },
      {
        type: 'macos_app',
        display_name: 'Apple Utility',
        bundle_id: 'com.apple.mytool',
        install_path: '/Applications/Apple Utility.app',
        version: '1.2.0',
      },
    ];

    const repos = [
      { full_name: 'mail/mail', name: 'mail' },
      { full_name: 'notes/notes', name: 'notes' },
      { full_name: 'code/code', name: 'code' },
      { full_name: 'mytools/mytool', name: 'mytool' },
    ];

    const result = matchLocalAppsToRepos(apps, repos, {});
    expect(result.autoBindable).toEqual([]);
    expect(result.candidatesByRepo['mail/mail']?.[0]?.confidence).toBe('low');
    expect(result.candidatesByRepo['notes/notes']?.[0]?.confidence).toBe('low');
    expect(result.candidatesByRepo['code/code']?.[0]?.confidence).toBe('low');
    expect(result.candidatesByRepo['mytools/mytool']?.[0]?.confidence).toBe('low');
  });

  it('treats multiple installations with the same bundle_id but different install_path as a conflict', () => {
    const apps: ElectronLocalAppInfo[] = [
      {
        type: 'macos_app',
        display_name: 'Caprine',
        bundle_id: 'com.sindresorhus.caprine',
        install_path: '/Applications/Caprine.app',
        version: '2.58.0',
      },
      {
        type: 'macos_app',
        display_name: 'Caprine',
        bundle_id: 'com.sindresorhus.caprine',
        install_path: '/Users/dev/Applications/Caprine.app',
        version: '2.59.0',
      },
    ];

    const repos = [{ full_name: 'sindresorhus/caprine', name: 'caprine' }];
    const result = matchLocalAppsToRepos(apps, repos, {});

    expect(result.autoBindable).toEqual([]);
    expect(result.candidatesByRepo['sindresorhus/caprine']).toHaveLength(2);
    expect(
      result.candidatesByRepo['sindresorhus/caprine']?.every(
        (candidate) => candidate.confidence === 'conflict',
      ),
    ).toBe(true);
  });

  it('does not auto-bind when the bundle owner only shares a prefix with the repo owner', () => {
    const apps: ElectronLocalAppInfo[] = [
      {
        type: 'macos_app',
        display_name: 'MetaMask',
        bundle_id: 'io.metamask.react',
        install_path: '/Applications/MetaMask.app',
        version: '12.0.0',
      },
    ];
    const repos = [{ full_name: 'meta/react', name: 'react' }];

    const result = matchLocalAppsToRepos(apps, repos, {});

    expect(result.autoBindable).toEqual([]);
    expect(result.candidatesByRepo['meta/react']?.[0]?.confidence).toBe('low');
  });

  it('resolves bound target version refreshes across macOS moves, Windows GUID changes, and executables', () => {
    const winUninstallPath = 'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall';
    const hkcuNewEntry = `HKCU\\${winUninstallPath}\\{NEW-GUID}`;
    const hklmOldEntry = `HKLM\\${winUninstallPath}\\{OLD-GUID}`;
    const apps: ElectronLocalAppInfo[] = [
      {
        type: 'macos_app',
        display_name: 'Caprine',
        bundle_id: 'com.sindresorhus.caprine',
        install_path: '/Applications/Caprine.app',
        version: '2.60.0',
      },
      {
        type: 'windows_registry',
        display_name: 'WezTerm',
        registry_key: hkcuNewEntry,
        install_path: 'C:\\Program Files\\WezTerm',
        version: '20250101',
      },
    ];

    const repos = [
      { full_name: 'sindresorhus/caprine', name: 'caprine' },
      { full_name: 'wez/wezterm', name: 'wezterm' },
      { full_name: 'BurntSushi/ripgrep', name: 'ripgrep' },
      { full_name: 'owner/manual-only', name: 'manual-only' },
    ];

    const existingRules: Record<string, RepoReleaseRule> = {
      'sindresorhus/caprine': {
        prerelease_mode: 'inherit',
        version_include_regex: '',
        version_exclude_regex: '',
        installed_version: '2.58.0',
        local_target: {
          type: 'macos_app',
          display_name: 'Caprine',
          bundle_id: 'com.sindresorhus.caprine',
          install_path: '/Users/dev/Applications/Caprine.app',
          team_id: 'TEAM123',
        },
      },
      'wez/wezterm': {
        prerelease_mode: 'inherit',
        version_include_regex: '',
        version_exclude_regex: '',
        installed_version: '20240203',
        local_target: {
          type: 'windows_registry',
          display_name: 'WezTerm',
          registry_key: hklmOldEntry,
          install_path: 'C:\\Program Files\\WezTerm',
        },
      },
      'burntsushi/ripgrep': {
        prerelease_mode: 'inherit',
        version_include_regex: '',
        version_exclude_regex: '',
        installed_version: '14.0.0',
        local_target: {
          type: 'executable',
          display_name: 'rg',
          install_path: '/usr/local/bin/rg',
          version_args: ['--version'],
        },
      },
      'owner/manual-only': {
        prerelease_mode: 'inherit',
        version_include_regex: '',
        version_exclude_regex: '',
        installed_version: '1.0.0',
        local_target: { type: 'manual', display_name: 'Manual' },
      },
    };

    const caprineRepo = 'sindresorhus/caprine';
    const plan = resolveBoundTargetUpdates(apps, repos, existingRules);
    expect(plan.scannedUpdates).toHaveLength(2);
    const caprineUpdate = plan.scannedUpdates.find((u) => u.repoKey === caprineRepo);
    expect(caprineUpdate?.installedVersion).toBe('2.60.0');
    expect(caprineUpdate?.localTarget.install_path).toBe('/Applications/Caprine.app');
    expect(caprineUpdate?.localTarget.team_id).toBe('TEAM123');

    const wezUpdate = plan.scannedUpdates.find((u) => u.repoKey === 'wez/wezterm');
    expect(wezUpdate?.installedVersion).toBe('20250101');
    expect(wezUpdate?.localTarget.registry_key).toContain('{NEW-GUID}');

    expect(plan.targetsToProbe).toHaveLength(1);
    expect(plan.targetsToProbe[0].repoKey).toBe('burntsushi/ripgrep');

    expect(
      findMatchingScannedAppForTarget({ type: 'manual', display_name: 'Manual' }, apps),
    ).toBeNull();
  });

  it('does not hijack Windows registry targets via shared install_path with higher-version unrelated apps', () => {
    const winUninstallPath = 'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall';
    const apps: ElectronLocalAppInfo[] = [
      {
        type: 'windows_registry',
        display_name: 'MyBoundApp',
        registry_key: `HKLM\\${winUninstallPath}\\{APP-A-V2}`,
        install_path: 'C:\\Program Files',
        version: '1.2.0',
      },
      {
        type: 'windows_registry',
        display_name: 'UnrelatedMegaSuite',
        registry_key: `HKLM\\${winUninstallPath}\\{OTHER-APP}`,
        install_path: 'C:\\Program Files',
        version: '9.9.9',
      },
      {
        type: 'windows_registry',
        display_name: 'AnotherToolsApp',
        registry_key: `HKCU\\${winUninstallPath}\\{TOOLS-APP}`,
        install_path: 'C:\\Users\\dev\\AppData\\Local\\Programs',
        version: '8.0.0',
      },
    ];

    // Tier 1 matches MyBoundApp by display_name even though UnrelatedMegaSuite has a higher version in C:\Program Files
    const matchedOwn = findMatchingScannedAppForTarget(
      {
        type: 'windows_registry',
        display_name: 'MyBoundApp',
        registry_key: `HKLM\\${winUninstallPath}\\{APP-A-V1}`,
        install_path: 'C:\\Program Files',
      },
      apps,
    );
    expect(matchedOwn?.display_name).toBe('MyBoundApp');
    expect(matchedOwn?.version).toBe('1.2.0');

    // When Tier 1 misses, shared root directories (C:\Program Files, AppData\Local\Programs) must never match an unrelated app
    expect(
      findMatchingScannedAppForTarget(
        {
          type: 'windows_registry',
          display_name: 'RemovedApp',
          registry_key: `HKLM\\${winUninstallPath}\\{REMOVED-GUID}`,
          install_path: 'C:\\Program Files',
        },
        apps,
      ),
    ).toBeNull();

    expect(
      findMatchingScannedAppForTarget(
        {
          type: 'windows_registry',
          display_name: 'MissingUserApp',
          registry_key: `HKCU\\${winUninstallPath}\\{MISSING-GUID}`,
          install_path: 'C:\\Users\\dev\\AppData\\Local\\Programs',
        },
        apps,
      ),
    ).toBeNull();

    // Non-shared directory with multiple apps requires display_name token overlap and rejects unrelated higher-version apps
    const suiteApps: ElectronLocalAppInfo[] = [
      {
        type: 'windows_registry',
        display_name: 'Gamma Studio',
        registry_key: `HKLM\\${winUninstallPath}\\{GAMMA}`,
        install_path: 'C:\\CustomVendor\\SuiteBin',
        version: '9.5.0',
      },
      {
        type: 'windows_registry',
        display_name: 'WezTerm Nightly',
        registry_key: `HKLM\\${winUninstallPath}\\{WEZ-PRO}`,
        install_path: 'C:\\CustomVendor\\SuiteBin',
        version: '2.4.0',
      },
    ];
    expect(
      findMatchingScannedAppForTarget(
        {
          type: 'windows_registry',
          display_name: 'WezTerm',
          registry_key: `HKLM\\${winUninstallPath}\\{WEZ-OLD}`,
          install_path: 'C:\\CustomVendor\\SuiteBin',
        },
        suiteApps,
      )?.display_name,
    ).toBe('WezTerm Nightly');

    expect(
      findMatchingScannedAppForTarget(
        {
          type: 'windows_registry',
          display_name: 'CompletelyDifferent',
          registry_key: `HKLM\\${winUninstallPath}\\{DIFF-OLD}`,
          install_path: 'C:\\CustomVendor\\SuiteBin',
        },
        suiteApps,
      ),
    ).toBeNull();

    // Unique non-shared install_path also rejects conflicting display_name and accepts overlapping display_name
    const singleDirApps: ElectronLocalAppInfo[] = [
      {
        type: 'windows_registry',
        display_name: 'Gamma Studio',
        registry_key: `HKLM\\${winUninstallPath}\\{GAMMA-ONLY}`,
        install_path: 'D:\\PortableApps\\ToolBox',
        version: '9.5.0',
      },
    ];
    expect(
      findMatchingScannedAppForTarget(
        {
          type: 'windows_registry',
          display_name: 'OldUnrelatedTool',
          registry_key: `HKLM\\${winUninstallPath}\\{OLD-TOOL}`,
          install_path: 'D:\\PortableApps\\ToolBox',
        },
        singleDirApps,
      ),
    ).toBeNull();
    expect(
      findMatchingScannedAppForTarget(
        {
          type: 'windows_registry',
          display_name: 'Gamma',
          registry_key: `HKLM\\${winUninstallPath}\\{GAMMA-OLD}`,
          install_path: 'D:\\PortableApps\\ToolBox',
        },
        singleDirApps,
      )?.display_name,
    ).toBe('Gamma Studio');
  });

  it('rejects macOS exact-path matches with a conflicting bundle_id and falls back to bundle_id match', () => {
    const apps: ElectronLocalAppInfo[] = [
      {
        type: 'macos_app',
        display_name: 'Different App',
        bundle_id: 'com.other.beta',
        install_path: '/Applications/Alpha.app',
        version: '9.0.0',
      },
      {
        type: 'macos_app',
        display_name: 'Alpha',
        bundle_id: 'com.owner.alpha',
        install_path: '/Users/dev/Applications/Alpha.app',
        version: '2.0.0',
      },
    ];
    const matched = findMatchingScannedAppForTarget(
      {
        type: 'macos_app',
        display_name: 'Alpha',
        bundle_id: 'com.owner.alpha',
        install_path: '/Applications/Alpha.app',
      },
      apps,
    );
    expect(matched?.version).toBe('2.0.0');
    expect(matched?.install_path).toBe('/Users/dev/Applications/Alpha.app');
  });
});
