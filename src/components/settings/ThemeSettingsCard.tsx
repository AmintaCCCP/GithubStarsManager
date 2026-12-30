import type { TranslateFn } from '../../i18n/useT';
import React from 'react';
import { Check, Info, MonitorCog, Moon, Sun } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { useShallow } from 'zustand/react/shallow';
import { resolveTheme } from '../../store/selectors';
import { getThemePreset, THEME_PRESETS } from '../../constants/themePresets';
import type { ThemePresetId } from '../../constants/themePresets';
import { getThemeSwatch } from '../../lib/themePresets';
import { cn } from '../../lib/utils';
import { Button } from '../ui/button';
import { ColorPicker } from '../ui/ColorPicker';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import { Switch } from '../ui/switch';
import {
  ACCENT_PRESETS,
  ACCENT_PRESET_NAME_KEYS,
  BACKGROUND_PRESETS,
  BORDER_CONTRAST_OPTIONS,
  BORDER_PRESETS,
  cloneDefaultThemeTokens,
  countThemeModeColorOverrides,
  DENSITY_OPTIONS,
  FONT_FAMILY_OPTIONS,
  FONT_SCALE_OPTIONS,
  getThemeModeColors,
  RADIUS_OPTIONS,
  SHADOW_STRENGTH_OPTIONS,
  SURFACE_PRESETS,
  TEXT_PRESETS,
  THEME_COLOR_TOKEN_KEYS,
  hslTripletToHex,
  type ThemeBorderContrast,
  type ThemeColorTokenKey,
  type ThemeDensity,
  type ThemeFontFamily,
  type ThemeRadius,
  type ThemeShadowStrength,
} from '../../utils/themeTokens';
import { Label } from '../ui/label';
import { RadioGroup, RadioGroupItem } from '../ui/radio-group';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '../ui/accordion';
import { REPOSITORY_CARD_FIELD_IDS } from '../../types/repositoryCardFields';
import { isRepositoryCardFieldVisible } from '../../utils/repositoryCardFields';
import { RepositoryCardActionsSettings } from './RepositoryCardActionsSettings';
import { SettingsCard, SettingsDivider, SettingsSection } from './SettingsPrimitives';

const FONT_FAMILY_LABEL_KEYS: Record<ThemeFontFamily, string> = {
  default: 'themeSettingsCard.follow-the-theme-preset',
  system: 'themeSettingsCard.font-family-system',
  serif: 'themeSettingsCard.font-family-serif',
  mono: 'themeSettingsCard.font-family-mono',
};

const RADIUS_LABEL_KEYS: Record<ThemeRadius, string> = {
  default: 'themeSettingsCard.follow-the-theme-preset',
  none: 'themeSettingsCard.radius-none',
  small: 'themeSettingsCard.radius-small',
  medium: 'themeSettingsCard.radius-medium',
  large: 'themeSettingsCard.radius-large',
};

const DENSITY_LABEL_KEYS: Record<ThemeDensity, string> = {
  default: 'themeSettingsCard.density-default',
  compact: 'themeSettingsCard.density-compact',
  comfortable: 'themeSettingsCard.density-comfortable',
};

const BORDER_CONTRAST_LABEL_KEYS: Record<ThemeBorderContrast, string> = {
  default: 'themeSettingsCard.border-contrast-default',
  subtle: 'themeSettingsCard.border-contrast-subtle',
  strong: 'themeSettingsCard.border-contrast-strong',
};

const SHADOW_STRENGTH_LABEL_KEYS: Record<ThemeShadowStrength, string> = {
  default: 'themeSettingsCard.shadow-strength-default',
  none: 'themeSettingsCard.shadow-strength-none',
  subtle: 'themeSettingsCard.shadow-strength-subtle',
  strong: 'themeSettingsCard.shadow-strength-strong',
};

interface TokenSelectOption {
  value: string;
  label: string;
}

interface TokenSelectRowProps {
  label: string;
  value: string;
  onValueChange: (value: string) => void;
  options: readonly TokenSelectOption[];
  triggerClassName?: string;
}

const TokenSelectRow: React.FC<TokenSelectRowProps> = ({
  label,
  value,
  onValueChange,
  options,
  triggerClassName,
}) => (
  <div className="flex flex-wrap items-center justify-between gap-3">
    <span className="text-label font-medium text-foreground">{label}</span>
    <Select value={value} onValueChange={onValueChange}>
      <SelectTrigger aria-label={label} className={cn('h-control w-52', triggerClassName)}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((opt) => (
          <SelectItem key={opt.value} value={opt.value}>
            {opt.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  </div>
);

interface FineTuneSubgroupProps {
  title: string;
  children: React.ReactNode;
}

const FineTuneSubgroup: React.FC<FineTuneSubgroupProps> = ({ title, children }) => (
  <div className="space-y-3">
    <p className="text-label-sm font-medium text-tertiary">{title}</p>
    <div className="space-y-3">{children}</div>
  </div>
);

interface ColorTokenConfig {
  key: ThemeColorTokenKey;
  labelKey: string;
  fallbackColor: string;
  presets: readonly { hex: string; label: string }[];
}

const THEME_PRESET_LABEL_KEYS: Partial<Record<ThemePresetId, string>> = {
  default: 'themeSettingsCard.preset-default',
  catppuccin: 'themeSettingsCard.preset-catppuccin',
  dracula: 'themeSettingsCard.preset-dracula',
  ghostty: 'themeSettingsCard.preset-ghostty',
  github: 'themeSettingsCard.preset-github',
  gruvbox: 'themeSettingsCard.preset-gruvbox',
  haze: 'themeSettingsCard.preset-haze',
  'night-owl': 'themeSettingsCard.preset-night-owl',
  nord: 'themeSettingsCard.preset-nord',
  'one-dark-pro': 'themeSettingsCard.preset-one-dark-pro',
  paper: 'themeSettingsCard.preset-paper',
  pierre: 'themeSettingsCard.preset-pierre',
  'rose-pine': 'themeSettingsCard.preset-rose-pine',
  solarized: 'themeSettingsCard.preset-solarized',
  'tokyo-night': 'themeSettingsCard.preset-tokyo-night',
  vitesse: 'themeSettingsCard.preset-vitesse',
};

interface ThemeSettingsCardProps {
  t: TranslateFn;
}

export const ThemeSettingsCard: React.FC<ThemeSettingsCardProps> = ({ t }) => {
  const {
    themeMode,
    systemTheme,
    setThemeMode,
    themePresetLight,
    themePresetDark,
    setThemePresetLight,
    setThemePresetDark,
    themeTokens,
    updateThemeTokens,
    setThemeModeColor,
    repositoryCardFields,
    setRepositoryCardField,
  } = useAppStore(
    useShallow((state) => ({
      themeMode: state.themeMode,
      systemTheme: state.systemTheme,
      setThemeMode: state.setThemeMode,
      themePresetLight: state.themePresetLight,
      themePresetDark: state.themePresetDark,
      setThemePresetLight: state.setThemePresetLight,
      setThemePresetDark: state.setThemePresetDark,
      themeTokens: state.themeTokens,
      updateThemeTokens: state.updateThemeTokens,
      setThemeModeColor: state.setThemeModeColor,
      repositoryCardFields: state.repositoryCardFields,
      setRepositoryCardField: state.setRepositoryCardField,
    })),
  );

  const theme = resolveTheme(themeMode, systemTheme);
  const [editMode, setEditMode] = React.useState<'light' | 'dark'>(theme);
  const [presetSwitchNotice, setPresetSwitchNotice] = React.useState<{
    mode: 'light' | 'dark';
    presetId: ThemePresetId;
  } | null>(null);
  const editPresetId = editMode === 'dark' ? themePresetDark : themePresetLight;
  const activePreset = getThemePreset(editPresetId);
  const editModeColors = React.useMemo(
    () => getThemeModeColors(themeTokens, editMode),
    [themeTokens, editMode],
  );
  const editModeOverrideCount = countThemeModeColorOverrides(themeTokens, editMode);
  const editModeLabel = t(
    editMode === 'light' ? 'themeSettingsCard.light' : 'themeSettingsCard.dark',
  );

  const updateEditModeColor = React.useCallback(
    (key: ThemeColorTokenKey, hex: string | null) => {
      setThemeModeColor(editMode, key, hex);
    },
    [editMode, setThemeModeColor],
  );

  const resetEditModeColors = React.useCallback(() => {
    for (const key of THEME_COLOR_TOKEN_KEYS) setThemeModeColor(editMode, key, null);
    setPresetSwitchNotice(null);
  }, [editMode, setThemeModeColor]);

  const setEditPreset = React.useCallback(
    (preset: ThemePresetId) => {
      const changed = preset !== editPresetId;
      if (editMode === 'dark') {
        setThemePresetDark(preset);
      } else {
        setThemePresetLight(preset);
      }
      if (changed && editModeOverrideCount > 0) {
        setPresetSwitchNotice({ mode: editMode, presetId: preset });
      } else if (!changed) {
        setPresetSwitchNotice(null);
      }
    },
    [editMode, editModeOverrideCount, editPresetId, setThemePresetDark, setThemePresetLight],
  );

  React.useEffect(() => {
    if (themeMode === 'light' || themeMode === 'dark') setEditMode(themeMode);
  }, [themeMode]);

  React.useEffect(() => {
    if (
      presetSwitchNotice &&
      (presetSwitchNotice.mode !== editMode || editModeOverrideCount === 0)
    ) {
      setPresetSwitchNotice(null);
    }
  }, [editMode, editModeOverrideCount, presetSwitchNotice]);

  const activeColors = editMode === 'dark' ? activePreset.darkColors : activePreset.lightColors;
  const presetAccentColor = hslTripletToHex(activeColors.primary) ?? '#2563eb';
  const presetBackgroundColor =
    hslTripletToHex(activeColors.background) ?? (editMode === 'dark' ? '#0f172a' : '#f8fafc');
  const presetSurfaceColor =
    hslTripletToHex(activeColors.card) ?? (editMode === 'dark' ? '#182132' : '#ffffff');
  const presetTextColor =
    hslTripletToHex(activeColors.foreground) ?? (editMode === 'dark' ? '#f8fafc' : '#0f172a');
  const presetBorderColor =
    hslTripletToHex(activeColors.border) ?? (editMode === 'dark' ? '#334155' : '#e2e8f0');

  const colorPickerLabels = React.useMemo(
    () => ({
      resetLabel: t('themeSettingsCard.follow-the-theme-preset'),
      defaultBadgeLabel: t('themeSettingsCard.follow-the-theme-preset'),
      hexInputLabel: t('themeSettingsCard.hex-color-input'),
      eyedropperLabel: t('themeSettingsCard.pick-color-from-screen'),
      padAriaLabel: t('themeSettingsCard.color-pad-aria-label'),
      padRoleDescription: t('themeSettingsCard.color-pad-role-description'),
      padValueText: (saturation: number, brightness: number) =>
        t('themeSettingsCard.color-pad-value-text', { saturation, brightness }),
      hueAriaLabel: t('themeSettingsCard.color-hue-aria-label'),
    }),
    [t],
  );

  const colorTokenRows: readonly ColorTokenConfig[] = React.useMemo(
    () => [
      {
        key: 'accentColor',
        labelKey: 'themeSettingsCard.accent-color',
        fallbackColor: presetAccentColor,
        presets: ACCENT_PRESETS.map((hex) => ({ hex, label: t(ACCENT_PRESET_NAME_KEYS[hex]) })),
      },
      {
        key: 'backgroundColor',
        labelKey: 'themeSettingsCard.background-color',
        fallbackColor: presetBackgroundColor,
        presets: BACKGROUND_PRESETS.map((preset) => ({
          hex: preset.hex,
          label: t(preset.labelKey),
        })),
      },
      {
        key: 'surfaceColor',
        labelKey: 'themeSettingsCard.surface-color',
        fallbackColor: presetSurfaceColor,
        presets: SURFACE_PRESETS.map((preset) => ({ hex: preset.hex, label: t(preset.labelKey) })),
      },
      {
        key: 'textColor',
        labelKey: 'themeSettingsCard.text-color',
        fallbackColor: presetTextColor,
        presets: TEXT_PRESETS.map((preset) => ({ hex: preset.hex, label: t(preset.labelKey) })),
      },
      {
        key: 'borderColor',
        labelKey: 'themeSettingsCard.border-color',
        fallbackColor: presetBorderColor,
        presets: BORDER_PRESETS.map((preset) => ({ hex: preset.hex, label: t(preset.labelKey) })),
      },
    ],
    [
      presetAccentColor,
      presetBackgroundColor,
      presetBorderColor,
      presetSurfaceColor,
      presetTextColor,
      t,
    ],
  );

  const fontFamilyOptions = React.useMemo(
    () => FONT_FAMILY_OPTIONS.map((value) => ({ value, label: t(FONT_FAMILY_LABEL_KEYS[value]) })),
    [t],
  );

  const fontScaleOptions = React.useMemo(() => {
    const base = FONT_SCALE_OPTIONS.map((scale) => ({
      value: String(scale),
      label: `${Math.round(scale * 100)}%`,
    }));
    if (!FONT_SCALE_OPTIONS.some((scale) => scale === themeTokens.fontScale)) {
      base.push({
        value: String(themeTokens.fontScale),
        label: `${Math.round(themeTokens.fontScale * 100)}%`,
      });
    }
    return base;
  }, [themeTokens.fontScale]);

  const radiusOptions = React.useMemo(
    () => RADIUS_OPTIONS.map((value) => ({ value, label: t(RADIUS_LABEL_KEYS[value]) })),
    [t],
  );

  const densityOptions = React.useMemo(
    () => DENSITY_OPTIONS.map((value) => ({ value, label: t(DENSITY_LABEL_KEYS[value]) })),
    [t],
  );

  const borderContrastOptions = React.useMemo(
    () =>
      BORDER_CONTRAST_OPTIONS.map((value) => ({
        value,
        label: t(BORDER_CONTRAST_LABEL_KEYS[value]),
      })),
    [t],
  );

  const shadowStrengthOptions = React.useMemo(
    () =>
      SHADOW_STRENGTH_OPTIONS.map((value) => ({
        value,
        label: t(SHADOW_STRENGTH_LABEL_KEYS[value]),
      })),
    [t],
  );

  const handlePresetGridKeyDown = React.useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      const keys = ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End'];
      if (!keys.includes(event.key)) return;
      const buttons = Array.from(
        event.currentTarget.querySelectorAll<HTMLButtonElement>(
          '[role="radio"][data-theme-preset-id]',
        ),
      );
      if (buttons.length === 0) return;
      const currentIndex = buttons.findIndex((button) => button === document.activeElement);
      let nextIndex: number;
      if (event.key === 'Home') {
        nextIndex = 0;
      } else if (event.key === 'End') {
        nextIndex = buttons.length - 1;
      } else {
        const forward = event.key === 'ArrowRight' || event.key === 'ArrowDown';
        nextIndex =
          currentIndex === -1
            ? 0
            : (currentIndex + (forward ? 1 : -1) + buttons.length) % buttons.length;
      }
      const nextButton = buttons[nextIndex];
      const nextPresetId = nextButton?.dataset.themePresetId;
      if (nextPresetId) {
        setEditPreset(nextPresetId as ThemePresetId);
      }
      event.preventDefault();
      nextButton?.focus();
    },
    [setEditPreset],
  );

  const handleEditModeKeyDown = React.useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      const keys = ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End'];
      if (!keys.includes(event.key)) return;
      let nextMode: 'light' | 'dark';
      if (event.key === 'Home') {
        nextMode = 'light';
      } else if (event.key === 'End') {
        nextMode = 'dark';
      } else {
        nextMode = editMode === 'light' ? 'dark' : 'light';
      }
      const nextButton = event.currentTarget.querySelector<HTMLButtonElement>(
        `[data-edit-mode='${nextMode}']`,
      );
      setEditMode(nextMode);
      nextButton?.focus();
      event.preventDefault();
    },
    [editMode],
  );

  const modeOptions = [
    { value: 'light' as const, icon: Sun, label: t('themeSettingsCard.light') },
    { value: 'dark' as const, icon: Moon, label: t('themeSettingsCard.dark') },
    { value: 'system' as const, icon: MonitorCog, label: t('themeSettingsCard.system') },
  ];

  return (
    <>
      <SettingsSection>
        <SettingsCard>
          <div className="px-3.5 py-3">
            <p id="theme-mode-label" className="text-label font-medium text-foreground">
              {t('themeSettingsCard.display-mode')}
            </p>
            <RadioGroup
              aria-labelledby="theme-mode-label"
              value={themeMode}
              onValueChange={(value) => setThemeMode(value as 'light' | 'dark' | 'system')}
              className="mt-2.5 grid max-w-xl grid-cols-[repeat(auto-fit,minmax(min(100%,9.5rem),1fr))] gap-2"
            >
              {modeOptions.map((opt) => {
                const Icon = opt.icon;
                const isSelected = themeMode === opt.value;
                return (
                  <Label
                    key={opt.value}
                    htmlFor={`theme-mode-${opt.value}`}
                    className={cn(
                      'flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 transition-[background-color,box-shadow] duration-micro ease-out-subtle hover:duration-instant',
                      isSelected
                        ? 'bg-fill-selected shadow-elev-0'
                        : 'bg-sunken/60 shadow-elev-0 hover:bg-fill-hover',
                    )}
                  >
                    <RadioGroupItem
                      value={opt.value}
                      id={`theme-mode-${opt.value}`}
                      aria-labelledby={`theme-mode-${opt.value}-label`}
                    />
                    <Icon
                      className={cn('size-4', isSelected ? 'text-foreground' : 'text-tertiary')}
                      aria-hidden="true"
                    />
                    <span
                      id={`theme-mode-${opt.value}-label`}
                      className="whitespace-nowrap text-label font-medium text-foreground"
                    >
                      {opt.label}
                    </span>
                  </Label>
                );
              })}
            </RadioGroup>
          </div>

          <SettingsDivider />

          <div className="px-3.5 py-3.5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <p id="theme-preset-label" className="text-label font-medium text-foreground">
                  {t('themeSettingsCard.theme-color')}
                </p>
                <p className="mt-px text-label-sm leading-[18px] text-secondary">
                  {t('themeSettingsCard.switch-the-interface-color-scheme-instantly-chan')}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div
                  role="radiogroup"
                  aria-label={t('themeSettingsCard.color-mode-target')}
                  className="inline-flex h-control items-center gap-0.5 rounded-md bg-fill-hover p-0.5"
                  onKeyDown={handleEditModeKeyDown}
                >
                  {(['light', 'dark'] as const).map((mode) => {
                    const isTarget = editMode === mode;
                    return (
                      <button
                        key={mode}
                        type="button"
                        role="radio"
                        aria-checked={isTarget}
                        tabIndex={isTarget ? 0 : -1}
                        data-edit-mode={mode}
                        onClick={() => setEditMode(mode)}
                        className={cn(
                          'motion-press inline-flex h-control-sm items-center gap-1.5 rounded-sm px-2.5 text-label-sm font-medium transition-[background-color,color,box-shadow] duration-micro ease-out-subtle hover:duration-instant',
                          isTarget
                            ? 'bg-floating text-foreground shadow-elev-1'
                            : 'text-secondary hover:text-foreground',
                        )}
                      >
                        {mode === 'light' ? (
                          <Sun className="size-3.5" aria-hidden="true" />
                        ) : (
                          <Moon className="size-3.5" aria-hidden="true" />
                        )}
                        {t(mode === 'light' ? 'themeSettingsCard.light' : 'themeSettingsCard.dark')}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
            <p className="mt-1.5 text-label-sm text-tertiary">
              {t('themeSettingsCard.per-mode-hint')}
            </p>

            <div
              role="radiogroup"
              aria-labelledby="theme-preset-label"
              className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-4"
              onKeyDown={handlePresetGridKeyDown}
            >
              {THEME_PRESETS.map((preset) => {
                const swatch = getThemeSwatch(preset, editMode === 'dark');
                const isActive = editPresetId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    role="radio"
                    aria-checked={isActive}
                    tabIndex={isActive ? 0 : -1}
                    data-theme-preset-id={preset.id}
                    onClick={() => setEditPreset(preset.id as ThemePresetId)}
                    className={cn(
                      'group relative flex flex-col items-stretch gap-2 rounded-md p-2 text-left transition-[background-color,box-shadow] duration-micro ease-out-subtle hover:duration-instant',
                      isActive
                        ? 'bg-fill-selected ring-2 ring-primary shadow-elev-1'
                        : 'bg-sunken/40 shadow-elev-0 hover:bg-fill-hover',
                    )}
                  >
                    <span
                      aria-hidden="true"
                      className="relative flex h-12 w-full overflow-hidden rounded-sm p-1 shadow-elev-0"
                      style={{ background: swatch.background }}
                    >
                      {/* Miniature navigator sidebar */}
                      <span className="flex w-[26%] flex-col gap-1 pr-1 pt-1">
                        <span
                          className="h-1 w-full rounded-full opacity-35"
                          style={{ background: swatch.foreground }}
                        />
                        <span
                          className="h-1 w-3/4 rounded-full opacity-20"
                          style={{ background: swatch.foreground }}
                        />
                      </span>
                      {/* Miniature paper pane */}
                      <span
                        className="flex flex-1 flex-col justify-center gap-1 rounded-xs px-1.5 py-1"
                        style={{
                          background: swatch.card,
                          boxShadow: `0 0 0 1px color-mix(in srgb, ${swatch.foreground} 10%, transparent)`,
                        }}
                      >
                        <span
                          className="block h-1.5 w-8 rounded-full"
                          style={{ background: swatch.primary }}
                        />
                        <span
                          className="block h-1 w-10 rounded-full opacity-30"
                          style={{ background: swatch.foreground }}
                        />
                        <span
                          className="block h-1 w-6 rounded-full"
                          style={{ background: swatch.accent }}
                        />
                      </span>
                      {isActive && (
                        <span className="absolute right-1 top-1 flex size-4 items-center justify-center rounded-full bg-accent-solid text-on-accent shadow-elev-1">
                          <Check className="size-2.5" strokeWidth={2.5} aria-hidden="true" />
                        </span>
                      )}
                    </span>
                    <span className="truncate px-0.5 text-label-sm font-medium text-foreground">
                      {THEME_PRESET_LABEL_KEYS[preset.id]
                        ? t(THEME_PRESET_LABEL_KEYS[preset.id]!)
                        : preset.labelEn}
                    </span>
                  </button>
                );
              })}
            </div>

            {presetSwitchNotice && editModeOverrideCount > 0 && (
              <div
                role="status"
                data-testid="theme-preset-override-notice"
                className="mt-3.5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-warning/30 bg-warning/10 px-3.5 py-2.5"
              >
                <div className="flex min-w-0 items-center gap-2 text-label-sm text-foreground">
                  <Info className="size-4 shrink-0 text-warning" aria-hidden="true" />
                  <span className="min-w-0">
                    {t('themeSettingsCard.preset-override-notice', {
                      preset: THEME_PRESET_LABEL_KEYS[presetSwitchNotice.presetId]
                        ? t(THEME_PRESET_LABEL_KEYS[presetSwitchNotice.presetId]!)
                        : getThemePreset(presetSwitchNotice.presetId).labelEn,
                      mode: editModeLabel,
                      count: editModeOverrideCount,
                    })}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <Button type="button" variant="outline" size="sm" onClick={resetEditModeColors}>
                    {t('themeSettingsCard.clear-mode-custom-colors', { mode: editModeLabel })}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setPresetSwitchNotice(null)}
                  >
                    {t('themeSettingsCard.keep-custom-colors')}
                  </Button>
                </div>
              </div>
            )}
          </div>

          <SettingsDivider />

          <Accordion type="single" collapsible className="px-3.5">
            <AccordionItem value="fine-tune" className="border-0">
              <AccordionTrigger className="py-3 text-label font-medium">
                <span className="flex min-w-0 flex-1 items-center justify-between gap-2 pr-2">
                  <span>{t('themeSettingsCard.fine-tune-appearance')}</span>
                  {editModeOverrideCount > 0 && (
                    <span
                      data-testid="fine-tune-override-badge"
                      className="inline-flex shrink-0 items-center rounded-full border border-subtle bg-sunken px-2 py-0.5 text-caption font-medium text-secondary"
                    >
                      {t('themeSettingsCard.mode-color-overrides-badge', {
                        mode: editModeLabel,
                        count: editModeOverrideCount,
                      })}
                    </span>
                  )}
                </span>
              </AccordionTrigger>
              <AccordionContent className="space-y-4 pb-3.5 pt-1">
                <FineTuneSubgroup
                  title={t('themeSettingsCard.group-colors-for-mode', { mode: editModeLabel })}
                >
                  {colorTokenRows.map((config) => (
                    <div
                      key={config.key}
                      className="flex flex-wrap items-center justify-between gap-3"
                    >
                      <span className="text-label font-medium text-foreground">
                        {t(config.labelKey)}
                      </span>
                      <ColorPicker
                        value={editModeColors[config.key] ?? null}
                        fallbackColor={config.fallbackColor}
                        onChange={(hex) => updateEditModeColor(config.key, hex)}
                        onReset={() => updateEditModeColor(config.key, null)}
                        presets={config.presets}
                        ariaLabel={t(config.labelKey)}
                        {...colorPickerLabels}
                        className="w-52"
                      />
                    </div>
                  ))}
                </FineTuneSubgroup>

                <SettingsDivider />

                <FineTuneSubgroup title={t('themeSettingsCard.group-typography-layout')}>
                  <TokenSelectRow
                    label={t('themeSettingsCard.font-family')}
                    value={themeTokens.fontFamily ?? 'default'}
                    onValueChange={(value) =>
                      updateThemeTokens({ fontFamily: value as ThemeFontFamily })
                    }
                    options={fontFamilyOptions}
                  />
                  <TokenSelectRow
                    label={t('themeSettingsCard.font-scale')}
                    value={String(themeTokens.fontScale)}
                    onValueChange={(value) => updateThemeTokens({ fontScale: Number(value) })}
                    options={fontScaleOptions}
                    triggerClassName="tabular-nums"
                  />
                  <TokenSelectRow
                    label={t('themeSettingsCard.border-radius')}
                    value={themeTokens.radius ?? 'default'}
                    onValueChange={(value) => updateThemeTokens({ radius: value as ThemeRadius })}
                    options={radiusOptions}
                  />
                  <TokenSelectRow
                    label={t('themeSettingsCard.density')}
                    value={themeTokens.density ?? 'default'}
                    onValueChange={(value) => updateThemeTokens({ density: value as ThemeDensity })}
                    options={densityOptions}
                  />
                </FineTuneSubgroup>

                <SettingsDivider />

                <FineTuneSubgroup title={t('themeSettingsCard.group-depth-motion')}>
                  <TokenSelectRow
                    label={t('themeSettingsCard.border-contrast')}
                    value={themeTokens.borderContrast ?? 'default'}
                    onValueChange={(value) =>
                      updateThemeTokens({ borderContrast: value as ThemeBorderContrast })
                    }
                    options={borderContrastOptions}
                  />
                  <TokenSelectRow
                    label={t('themeSettingsCard.shadow-strength')}
                    value={themeTokens.shadowStrength ?? 'default'}
                    onValueChange={(value) =>
                      updateThemeTokens({ shadowStrength: value as ThemeShadowStrength })
                    }
                    options={shadowStrengthOptions}
                  />
                  <div className="flex items-center justify-between gap-4">
                    <div>
                      <p className="text-label font-medium text-foreground">
                        {t('themeSettingsCard.reduce-motion')}
                      </p>
                      <p className="mt-px text-label-sm leading-[18px] text-secondary">
                        {t('themeSettingsCard.reduce-motion-hint')}
                      </p>
                    </div>
                    <Switch
                      aria-label={t('themeSettingsCard.reduce-motion')}
                      checked={themeTokens.animation === 'reduced'}
                      onCheckedChange={(checked) =>
                        updateThemeTokens({
                          animation: checked ? 'reduced' : 'normal',
                        })
                      }
                    />
                  </div>
                </FineTuneSubgroup>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={resetEditModeColors}
                    disabled={editModeOverrideCount === 0}
                  >
                    {t('themeSettingsCard.reset-mode-colors', { mode: editModeLabel })}
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      updateThemeTokens(cloneDefaultThemeTokens());
                      setPresetSwitchNotice(null);
                    }}
                  >
                    {t('themeSettingsCard.reset-appearance')}
                  </Button>
                </div>
              </AccordionContent>
            </AccordionItem>
          </Accordion>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection
        title={t('themeSettingsCard.card-fields')}
        description={t('themeSettingsCard.card-fields-hint')}
      >
        <SettingsCard className="p-3.5">
          <div className="flex flex-wrap gap-2">
            {REPOSITORY_CARD_FIELD_IDS.map((id) => {
              const visible = isRepositoryCardFieldVisible(repositoryCardFields, id);
              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={visible}
                  onClick={() => setRepositoryCardField(id, !visible)}
                  className={cn(
                    'motion-press inline-flex h-control-sm items-center gap-1.5 rounded-sm px-2.5 text-label-sm font-medium transition-[background-color,color,box-shadow] duration-micro ease-out-subtle hover:duration-instant',
                    visible
                      ? 'bg-accent-tint text-accent-text shadow-elev-0'
                      : 'bg-sunken text-secondary shadow-elev-0 hover:bg-fill-hover hover:text-foreground',
                  )}
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      'flex size-3.5 items-center justify-center rounded-xs',
                      visible
                        ? 'bg-accent-solid text-on-accent'
                        : 'border border-alpha-strong text-transparent',
                    )}
                  >
                    <Check className="size-2.5" strokeWidth={2.5} />
                  </span>
                  {t(`themeSettingsCard.card-field-${id}`)}
                </button>
              );
            })}
          </div>
        </SettingsCard>
      </SettingsSection>

      <RepositoryCardActionsSettings
        title={t('themeSettingsCard.card-actions')}
        hint={t('themeSettingsCard.card-actions-hint')}
        resetLabel={t('themeSettingsCard.reset-card-actions')}
        moveUpLabel={(action) => t('menuManagementPanel.move-v1-up', { v1: action })}
        moveDownLabel={(action) => t('menuManagementPanel.move-v1-down', { v1: action })}
        visibilityLabel={(action) => t('themeSettingsCard.quick-action-visibility', { action })}
        dragHandleLabel={(action) => t('themeSettingsCard.drag-handle-v1', { v1: action })}
      />
    </>
  );
};
