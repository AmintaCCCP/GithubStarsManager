import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The global test setup mocks the app store module, so this suite installs its
 * own controllable double that mimics the tiny slice of store behavior the
 * card needs (theme/themePreset plus their setters). Real store logic is
 * covered in useAppStore.test.ts.
 */
const mocks = vi.hoisted(() => {
  const state: Record<string, unknown> = {};
  const listeners = new Set<() => void>();
  const setState = (
    partial: Record<string, unknown> | ((s: Record<string, unknown>) => Record<string, unknown>),
  ) => {
    Object.assign(state, typeof partial === 'function' ? partial(state) : partial);
    listeners.forEach((listener) => listener());
  };
  return { state, listeners, setState };
});

vi.mock('../../store/useAppStore', async () => {
  const { useSyncExternalStore } = await import('react');
  const { state, listeners } = mocks;
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  const useAppStore = (selector?: (s: Record<string, unknown>) => unknown) =>
    useSyncExternalStore(subscribe, () => (selector ? selector(state) : state));
  return {
    useAppStore: Object.assign(useAppStore, { getState: () => state, setState: mocks.setState }),
  };
});

import { makeT } from '../../i18n/useT';
import { ThemeSettingsCard } from './ThemeSettingsCard';
import { getThemePreset, THEME_PRESETS } from '../../constants/themePresets';
import {
  DEFAULT_REPOSITORY_CARD_FIELDS,
  REPOSITORY_CARD_FIELD_IDS,
} from '../../types/repositoryCardFields';
import { DEFAULT_REPOSITORY_CARD_ACTIONS } from '../../types/repositoryCardActions';
import { DEFAULT_THEME_TOKENS, hslTripletToHex } from '../../utils/themeTokens';
import type { ThemeTokens } from '../../types/themeTokens';

const t = makeT('zh', 'app');
const getThemeTokens = () => mocks.state.themeTokens as ThemeTokens;

async function selectRadixOption(
  user: ReturnType<typeof userEvent.setup>,
  comboboxName: string,
  optionName: string,
) {
  const trigger = screen.getByRole('combobox', { name: comboboxName });
  await user.click(trigger);
  const option = await screen.findByRole('option', { name: optionName });
  await user.click(option);
}

beforeEach(() => {
  Object.assign(mocks.state, {
    language: 'zh',
    themeMode: 'dark',
    systemTheme: 'light',
    themePresetLight: 'default',
    themePresetDark: 'default',
    setThemeMode: vi.fn((mode: 'light' | 'dark' | 'system') => mocks.setState({ themeMode: mode })),
    setThemePresetLight: vi.fn((preset: string) => mocks.setState({ themePresetLight: preset })),
    setThemePresetDark: vi.fn((preset: string) => mocks.setState({ themePresetDark: preset })),
    // Theme token（开发守则 §14）：局部更新，内部与当前值合并
    themeTokens: { ...DEFAULT_THEME_TOKENS },
    updateThemeTokens: vi.fn((patch: Record<string, unknown>) =>
      mocks.setState({
        themeTokens: { ...(mocks.state.themeTokens as Record<string, unknown>), ...patch },
      }),
    ),
    setThemeModeColor: vi.fn((mode: 'light' | 'dark', key: string, color: string | null) =>
      mocks.setState((s: Record<string, unknown>) => {
        const tokens = s.themeTokens as ThemeTokens;
        return {
          themeTokens: {
            ...tokens,
            colors: {
              ...tokens.colors,
              [mode]: { ...tokens.colors[mode], [key]: color },
            },
          },
        };
      }),
    ),
    repositoryCardFields: { ...DEFAULT_REPOSITORY_CARD_FIELDS },
    setRepositoryCardField: vi.fn((id: string, visible: boolean) =>
      mocks.setState({
        repositoryCardFields: {
          ...(mocks.state.repositoryCardFields as Record<string, boolean>),
          [id]: visible,
        },
      }),
    ),
    repositoryCardActions: DEFAULT_REPOSITORY_CARD_ACTIONS.map((item) => ({ ...item })),
    setRepositoryCardActions: vi.fn((actions: unknown) =>
      mocks.setState({ repositoryCardActions: actions }),
    ),
  });
});

describe('ThemeSettingsCard', () => {
  it('keeps fine-tuning collapsed by default while card fields remain visible', async () => {
    const user = userEvent.setup();
    render(<ThemeSettingsCard t={t} />);

    expect(screen.queryByRole('combobox', { name: '字号' })).toBeNull();
    expect(screen.getByRole('button', { name: '描述' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByRole('button', { name: '微调外观' }));
    expect(screen.getByRole('combobox', { name: '字号' })).toBeTruthy();
  });

  it('toggles repository card fields independently from theme settings', async () => {
    const user = userEvent.setup();
    render(<ThemeSettingsCard t={t} />);

    await user.click(screen.getByRole('button', { name: '描述' }));
    expect(mocks.state.setRepositoryCardField).toHaveBeenCalledWith('description', false);
  });

  it('renders localized labels for all repository card fields including adoptionStatus and versionDelta', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<ThemeSettingsCard t={t} />);

    for (const fieldId of REPOSITORY_CARD_FIELD_IDS) {
      const label = t(`themeSettingsCard.card-field-${fieldId}`);
      expect(label).not.toBe(`themeSettingsCard.card-field-${fieldId}`);
      expect(screen.getByRole('button', { name: label })).toBeTruthy();
    }

    await user.click(screen.getByRole('button', { name: '采用状态胶囊' }));
    expect(mocks.state.setRepositoryCardField).toHaveBeenCalledWith('adoptionStatus', false);

    await user.click(screen.getByRole('button', { name: '版本演进徽章' }));
    expect(mocks.state.setRepositoryCardField).toHaveBeenCalledWith('versionDelta', false);

    const tEn = makeT('en', 'app');
    rerender(<ThemeSettingsCard t={tEn} />);
    expect(screen.getByRole('button', { name: 'Adoption status pill' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Version evolution badge' })).toBeTruthy();
  });

  it('reorders and hides quick actions without removing them from the configuration', async () => {
    const user = userEvent.setup();
    render(<ThemeSettingsCard t={t} />);

    await user.click(screen.getByRole('button', { name: '问答此仓库上移' }));
    expect(mocks.state.setRepositoryCardActions).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ id: 'ask', visible: true })]),
    );
    expect(
      (mocks.state.repositoryCardActions as typeof DEFAULT_REPOSITORY_CARD_ACTIONS)
        .map((item) => item.id)
        .slice(0, 2),
    ).toEqual(['ask', 'analyze']);

    await user.click(screen.getByRole('switch', { name: '在卡片上显示问答此仓库' }));
    expect(mocks.state.setRepositoryCardActions).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ id: 'ask', visible: false })]),
    );
  });

  it('restores the default quick-action order and visibility', async () => {
    const user = userEvent.setup();
    mocks.state.repositoryCardActions = [
      { id: 'github', visible: false },
      ...DEFAULT_REPOSITORY_CARD_ACTIONS.filter((item) => item.id !== 'github'),
    ];
    render(<ThemeSettingsCard t={t} />);

    await user.click(screen.getByRole('button', { name: '恢复默认按钮排列' }));
    expect(mocks.state.setRepositoryCardActions).toHaveBeenCalledWith(
      DEFAULT_REPOSITORY_CARD_ACTIONS,
    );
  });

  it('renders every registered preset as a radio option', () => {
    render(<ThemeSettingsCard t={t} />);
    const presetGroup = screen.getByRole('radiogroup', { name: '主题配色' });
    expect(presetGroup).toBeTruthy();
    expect(within(presetGroup).getAllByRole('radio')).toHaveLength(THEME_PRESETS.length);
  });

  it('keeps a single tab stop inside the preset radiogroup (roving tabindex)', () => {
    render(<ThemeSettingsCard t={t} />);
    const presetGroup = screen.getByRole('radiogroup', { name: '主题配色' });
    const radios = within(presetGroup).getAllByRole('radio');
    expect(radios.filter((el) => el.getAttribute('tabindex') === '0')).toHaveLength(1);
  });

  it('selects the focused preset when navigating with arrow keys', async () => {
    const user = userEvent.setup();
    render(<ThemeSettingsCard t={t} />);
    const presetGroup = screen.getByRole('radiogroup', { name: '主题配色' });
    const radios = within(presetGroup).getAllByRole('radio');
    radios[0].focus();
    await user.keyboard('{ArrowRight}');
    expect(mocks.state.themePresetDark).toBe(THEME_PRESETS[1].id);
  });

  it('marks exactly one preset active by default', () => {
    render(<ThemeSettingsCard t={t} />);
    const presetGroup = screen.getByRole('radiogroup', { name: '主题配色' });
    const checked = within(presetGroup)
      .getAllByRole('radio')
      .filter((el) => el.getAttribute('aria-checked') === 'true');
    expect(checked).toHaveLength(1);
  });

  it('switches presets on click and persists through the store action', async () => {
    const user = userEvent.setup();
    render(<ThemeSettingsCard t={t} />);
    await user.click(screen.getByRole('radio', { name: /Tokyo Night/ }));
    expect(mocks.state.themePresetDark).toBe('tokyo-night');
    expect(mocks.state.themeMode).toBe('dark');
  });

  it('switches display mode through the mode radio group', async () => {
    const user = userEvent.setup();
    render(<ThemeSettingsCard t={t} />);
    const modeGroup = screen.getByRole('radiogroup', { name: '显示模式' });
    await user.click(within(modeGroup).getByText('浅色'));
    expect(mocks.state.themeMode).toBe('light');

    await user.click(screen.getByRole('radio', { name: /Tokyo Night/ }));
    expect(mocks.state.themePresetLight).toBe('tokyo-night');
    expect(mocks.state.themePresetDark).toBe('default');
  });

  it('moves the preset edit target with arrow keys inside the mode radiogroup', async () => {
    const user = userEvent.setup();
    render(<ThemeSettingsCard t={t} />);
    const editGroup = screen.getByRole('radiogroup', { name: '配色适用模式' });
    const lightButton = within(editGroup).getByText('浅色');
    expect(within(editGroup).getByText('深色').closest('button')).toHaveAttribute(
      'aria-checked',
      'true',
    );
    lightButton.focus();
    await user.keyboard('{ArrowRight}');

    expect(lightButton.closest('button')).toHaveAttribute('aria-checked', 'true');

    await user.keyboard('{ArrowRight}');
    expect(within(editGroup).getByText('深色').closest('button')).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(lightButton.closest('button')).toHaveAttribute('aria-checked', 'false');
  });

  it('writes theme tokens through the store action using Radix Select and Switch controls', async () => {
    const user = userEvent.setup();
    render(<ThemeSettingsCard t={t} />);
    await user.click(screen.getByRole('button', { name: '微调外观' }));

    await user.click(screen.getByRole('button', { name: /强调色$/ }));
    await user.click(await screen.findByRole('button', { name: '绿色 (#16a34a)' }));
    await user.keyboard('{Escape}');
    expect(getThemeTokens().colors.dark.accentColor).toBe('#16a34a');
    expect(getThemeTokens().colors.light.accentColor).toBeNull();
    expect(mocks.state.themeTokens).toMatchObject({ radius: 'default' });

    const radiusTrigger = screen.getByRole('combobox', { name: '圆角' });
    expect(radiusTrigger).toHaveClass(
      'h-control',
      'w-52',
      'justify-between',
      'text-left',
      '[&>span]:text-left',
    );

    await selectRadixOption(user, '字体', '等宽字体');
    expect(mocks.state.themeTokens).toMatchObject({ fontFamily: 'mono' });

    await selectRadixOption(user, '字号', '125%');
    expect(mocks.state.themeTokens).toMatchObject({ fontScale: 1.25 });

    await selectRadixOption(user, '圆角', '大');
    expect(getThemeTokens().colors.dark.accentColor).toBe('#16a34a');
    expect(mocks.state.themeTokens).toMatchObject({ radius: 'large' });

    await selectRadixOption(user, '界面密度', '紧凑');
    expect(mocks.state.themeTokens).toMatchObject({ density: 'compact' });

    await selectRadixOption(user, '边框对比度', '清晰');
    expect(mocks.state.themeTokens).toMatchObject({ borderContrast: 'strong' });

    await selectRadixOption(user, '阴影强度', '柔和');
    expect(mocks.state.themeTokens).toMatchObject({ shadowStrength: 'subtle' });

    await user.click(screen.getByRole('switch', { name: '减弱动效' }));
    expect(mocks.state.themeTokens).toMatchObject({ animation: 'reduced' });
  });

  it.each([1.5, 1.13])('shows a persisted font scale of %s', async (fontScale) => {
    const user = userEvent.setup();
    mocks.state.themeTokens = { ...DEFAULT_THEME_TOKENS, fontScale };
    render(<ThemeSettingsCard t={t} />);
    await user.click(screen.getByRole('button', { name: '微调外观' }));

    const fontScaleTrigger = screen.getByRole('combobox', { name: '字号' });
    expect(fontScaleTrigger).toHaveTextContent(`${Math.round(fontScale * 100)}%`);
    await user.click(fontScaleTrigger);
    expect(
      await screen.findByRole('option', { name: `${Math.round(fontScale * 100)}%` }),
    ).toHaveAttribute('aria-selected', 'true');
  });

  it('uses the unified ColorPicker row for accent color without inline swatches and shows the active preset color', async () => {
    const user = userEvent.setup();
    render(<ThemeSettingsCard t={t} />);
    await user.click(screen.getByRole('button', { name: '微调外观' }));

    const expectedAccentHex = hslTripletToHex(getThemePreset('default').darkColors.primary);
    expect(screen.queryByRole('button', { name: '蓝色 (#2563eb)' })).toBeNull();
    expect(screen.queryByRole('button', { name: '跟随主题预设' })).toBeNull();

    const accentPickerTrigger = screen.getByRole('button', { name: '跟随主题预设, 强调色' });
    expect(accentPickerTrigger).toHaveClass('w-52');
    expect(accentPickerTrigger).toHaveTextContent('跟随主题预设');
    expect(accentPickerTrigger.parentElement).toHaveClass(
      'flex',
      'flex-wrap',
      'items-center',
      'justify-between',
      'gap-3',
    );

    await user.click(accentPickerTrigger);
    expect(await screen.findByRole('button', { name: '蓝色 (#2563eb)' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    expect(screen.getByRole('textbox', { name: '十六进制色值' })).toHaveValue(expectedAccentHex!);
    expect(screen.getByRole('slider', { name: '饱和度与亮度' })).toHaveAttribute(
      'aria-roledescription',
      '二维取色板',
    );
    expect(screen.getByRole('slider', { name: '色相' })).toBeInTheDocument();
  });

  it('updates and resets accent, background, surface, text, and border colors via ColorPicker', async () => {
    const user = userEvent.setup();
    render(<ThemeSettingsCard t={t} />);
    await user.click(screen.getByRole('button', { name: '微调外观' }));

    const darkColors = getThemePreset('default').darkColors;
    const cases: Array<{
      label: string;
      tokenKey: 'accentColor' | 'backgroundColor' | 'surfaceColor' | 'textColor' | 'borderColor';
      fallbackTriplet: string;
      nextHex: string;
    }> = [
      {
        label: '强调色',
        tokenKey: 'accentColor',
        fallbackTriplet: darkColors.primary,
        nextHex: '#123456',
      },
      {
        label: '背景色',
        tokenKey: 'backgroundColor',
        fallbackTriplet: darkColors.background,
        nextHex: '#101820',
      },
      {
        label: '表面色',
        tokenKey: 'surfaceColor',
        fallbackTriplet: darkColors.card,
        nextHex: '#202830',
      },
      {
        label: '文字色',
        tokenKey: 'textColor',
        fallbackTriplet: darkColors.foreground,
        nextHex: '#f1f5f9',
      },
      {
        label: '边框色',
        tokenKey: 'borderColor',
        fallbackTriplet: darkColors.border,
        nextHex: '#475569',
      },
    ];

    for (const item of cases) {
      const trigger = screen.getByRole('button', { name: new RegExp(`${item.label}$`) });
      await user.click(trigger);

      const hexInput = await screen.findByRole('textbox', { name: '十六进制色值' });
      expect(hexInput).toHaveValue(hslTripletToHex(item.fallbackTriplet)!);

      await user.clear(hexInput);
      await user.type(hexInput, `${item.nextHex}{Enter}`);
      expect(getThemeTokens().colors.dark[item.tokenKey]).toBe(item.nextHex);
      expect(getThemeTokens().colors.light[item.tokenKey]).toBeNull();
      expect(trigger).toHaveTextContent(item.nextHex);

      await user.click(screen.getByRole('button', { name: '跟随主题预设' }));
      expect(getThemeTokens().colors.dark[item.tokenKey]).toBeNull();

      await user.keyboard('{Escape}');
    }
  });

  it('resets every token back to DEFAULT_THEME_TOKENS and supports resetting current mode colors only', async () => {
    const user = userEvent.setup();
    mocks.state.themeTokens = {
      ...DEFAULT_THEME_TOKENS,
      colors: {
        light: {
          accentColor: '#16a34a',
          backgroundColor: '#f8fafc',
          surfaceColor: null,
          textColor: null,
          borderColor: null,
        },
        dark: {
          accentColor: '#2563eb',
          backgroundColor: '#0f172a',
          surfaceColor: '#182132',
          textColor: '#f8fafc',
          borderColor: '#334155',
        },
      },
      fontFamily: 'mono',
      fontScale: 1.25,
      radius: 'large',
      density: 'compact',
      borderContrast: 'strong',
      shadowStrength: 'strong',
      animation: 'reduced',
    };
    const { rerender } = render(<ThemeSettingsCard t={t} />);

    // Collapsed Fine-Tune accordion shows override count badge for active dark mode (5 overrides)
    expect(screen.getByText('深色已覆盖 5 项')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /微调外观/ }));

    // Reset current mode (dark) colors only — light colors & shared tokens remain intact
    await user.click(screen.getByRole('button', { name: '重置深色色彩' }));
    rerender(<ThemeSettingsCard t={t} />);
    expect(getThemeTokens().colors.dark).toEqual(DEFAULT_THEME_TOKENS.colors.dark);
    expect(getThemeTokens().colors.light.accentColor).toBe('#16a34a');
    expect(getThemeTokens().fontFamily).toBe('mono');

    // Reset all appearance tokens back to DEFAULT_THEME_TOKENS
    await user.click(screen.getByRole('button', { name: '恢复默认外观' }));
    expect(mocks.state.themeTokens).toEqual(DEFAULT_THEME_TOKENS);
  });

  it('shows non-blocking inline notice when switching presets while active mode has color overrides', async () => {
    const user = userEvent.setup();
    mocks.state.themeTokens = {
      ...DEFAULT_THEME_TOKENS,
      colors: {
        light: { ...DEFAULT_THEME_TOKENS.colors.light },
        dark: {
          ...DEFAULT_THEME_TOKENS.colors.dark,
          accentColor: '#2563eb',
          backgroundColor: '#0f172a',
        },
      },
    };
    const { rerender } = render(<ThemeSettingsCard t={t} />);

    // Switching dark preset shows inline notice without silently clearing overrides
    await user.click(screen.getByRole('radio', { name: /Tokyo Night/ }));
    expect(mocks.state.themePresetDark).toBe('tokyo-night');
    expect(getThemeTokens().colors.dark.accentColor).toBe('#2563eb');
    expect(screen.getByRole('status')).toHaveTextContent(/2/);

    // Clicking "Keep overrides" dismisses the notice while preserving custom colors
    await user.click(screen.getByRole('button', { name: '保留自定义' }));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(getThemeTokens().colors.dark.accentColor).toBe('#2563eb');

    // Switching preset again and clicking "Reset colors to follow preset" clears only dark overrides
    await user.click(screen.getByRole('radio', { name: /Nord/ }));
    expect(screen.getByRole('status')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '清除深色自定义颜色' }));
    rerender(<ThemeSettingsCard t={t} />);
    expect(getThemeTokens().colors.dark).toEqual(DEFAULT_THEME_TOKENS.colors.dark);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('passes localized color preset labels to ColorPicker popovers', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<ThemeSettingsCard t={t} />);
    await user.click(screen.getByRole('button', { name: '微调外观' }));

    await user.click(screen.getByRole('button', { name: /背景色$/ }));
    expect(await screen.findByRole('button', { name: '石板灰 50 (#f8fafc)' })).toBeInTheDocument();
    await user.keyboard('{Escape}');

    await user.click(screen.getByRole('button', { name: /表面色$/ }));
    expect(await screen.findByRole('button', { name: '象牙卡 (#fcfaf5)' })).toBeInTheDocument();
    await user.keyboard('{Escape}');

    const enT = makeT('en', 'app');
    rerender(<ThemeSettingsCard t={enT} />);
    await user.click(screen.getByRole('button', { name: /Background color$/ }));
    expect(await screen.findByRole('button', { name: 'Slate 50 (#f8fafc)' })).toBeInTheDocument();
  });

  it('omits the duplicate Appearance section heading because the page header already shows it', () => {
    render(<ThemeSettingsCard t={t} />);
    expect(
      screen.queryByRole('heading', { name: t('themeSettingsCard.appearance') }),
    ).not.toBeInTheDocument();
  });
});
