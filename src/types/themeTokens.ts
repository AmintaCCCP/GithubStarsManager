/**
 * Theme Token 的类型（开发守则 §14）。
 *
 * 用户偏好只保存这几项声明式数据，落到 `<html>` 的 CSS 变量与 `data-*` 属性上；
 * 组件不依赖任何 DOM selector，也不接受注入 HTML / JS / React 组件。
 */

export type ThemeFontFamily = 'default' | 'system' | 'serif' | 'mono';

export type ThemeRadius = 'default' | 'none' | 'small' | 'medium' | 'large';

export type ThemeDensity = 'default' | 'compact' | 'comfortable';

export type ThemeBorderContrast = 'default' | 'subtle' | 'strong';

export type ThemeShadowStrength = 'default' | 'none' | 'subtle' | 'strong';

/** reduced = 减弱动效；enhanced 目前没有可增强的对象，先不做。 */
export type ThemeAnimation = 'normal' | 'reduced';

export type ThemeColorMode = 'light' | 'dark';

export type ThemeColorTokenKey =
  'accentColor' | 'backgroundColor' | 'surfaceColor' | 'textColor' | 'borderColor';

export interface ThemeModeColorTokens {
  /** `#rrggbb`；null 表示跟随主题预设的 primary。 */
  accentColor: string | null;
  /** `#rrggbb`；null 表示跟随主题预设的 background。 */
  backgroundColor: string | null;
  /** `#rrggbb`；null 表示跟随主题预设的 card / popover。 */
  surfaceColor: string | null;
  /** `#rrggbb`；null 表示跟随主题预设的 foreground。 */
  textColor: string | null;
  /** `#rrggbb`；null 表示跟随主题预设的 border / input。 */
  borderColor: string | null;
}

export interface ThemeTokens {
  /** 按浅色 / 深色模式分别隔离的 5 项自定义颜色覆盖。 */
  colors: Record<ThemeColorMode, ThemeModeColorTokens>;
  /** default 表示跟随主题预设的 --font-sans。 */
  fontFamily: ThemeFontFamily;
  /** 根字号缩放，1 表示不覆盖。 */
  fontScale: number;
  /** default 表示跟随主题预设的 --radius。 */
  radius: ThemeRadius;
  /** default 表示使用基础间距与控件高度。 */
  density: ThemeDensity;
  /** default 表示使用基础边框对比度。 */
  borderContrast: ThemeBorderContrast;
  /** default 表示跟随主题预设或基础层级阴影。 */
  shadowStrength: ThemeShadowStrength;
  animation: ThemeAnimation;
}
