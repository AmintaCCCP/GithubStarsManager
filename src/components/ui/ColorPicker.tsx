import * as React from 'react';
import { ChevronDown, Pipette, RotateCcw } from 'lucide-react';
import { cn } from '../../lib/utils';
import { composeAccessibleName } from '../../utils/accessibleName';
import { Button } from './button';
import { Input } from './input';
import { Popover, PopoverContent, PopoverTrigger } from './popover';

export interface ColorPickerProps {
  value: string | null; // '#rrggbb' or null when following preset
  fallbackColor: string; // '#rrggbb' displayed when value is null
  onChange: (hex: string) => void;
  onReset?: () => void;
  presets?: readonly { hex: string; label?: string }[];
  ariaLabel: string;
  resetLabel?: string;
  defaultBadgeLabel?: string;
  hexInputLabel?: string;
  eyedropperLabel?: string;
  padAriaLabel?: string;
  padRoleDescription?: string;
  padValueText?: (saturation: number, brightness: number) => string;
  hueAriaLabel?: string;
  disabled?: boolean;
  className?: string;
}

interface HsvColor {
  h: number; // 0..360
  s: number; // 0..100
  v: number; // 0..100
}

interface RgbColor {
  r: number; // 0..255
  g: number; // 0..255
  b: number; // 0..255
}

interface EyeDropperInstance {
  open: (options?: { signal?: AbortSignal }) => Promise<{ sRGBHex: string }>;
}

interface WindowWithEyeDropper extends Window {
  EyeDropper?: new () => EyeDropperInstance;
}

const DEFAULT_FALLBACK_HEX = '#000000';
const DEFAULT_PAD_VALUE_TEXT = (saturation: number, brightness: number) =>
  `Saturation ${saturation}%, Brightness ${brightness}%`;
const HUE_GRADIENT =
  'linear-gradient(to right, #ff0000 0%, #ffff00 17%, #00ff00 33%, #00ffff 50%, #0000ff 67%, #ff00ff 83%, #ff0000 100%)';

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function normalizeHex(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const sixDigit = /^#?([0-9a-fA-F]{6})$/.exec(trimmed);
  if (sixDigit) {
    return `#${sixDigit[1].toLowerCase()}`;
  }
  const threeDigit = /^#?([0-9a-fA-F]{3})$/.exec(trimmed);
  if (threeDigit) {
    const [r, g, b] = threeDigit[1].toLowerCase().split('');
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  return null;
}

function parseStrictHex6(raw: string): string | null {
  const match = /^#?([0-9a-fA-F]{6})$/.exec(raw.trim());
  return match ? `#${match[1].toLowerCase()}` : null;
}

function hexToRgb(hex: string): RgbColor {
  const normalized = normalizeHex(hex) ?? DEFAULT_FALLBACK_HEX;
  const int = Number.parseInt(normalized.slice(1), 16);
  return {
    r: (int >> 16) & 255,
    g: (int >> 8) & 255,
    b: int & 255,
  };
}

function rgbToHex(r: number, g: number, b: number): string {
  const toHex = (channel: number) =>
    clamp(Math.round(channel), 0, 255).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function rgbToHsv(r: number, g: number, b: number): HsvColor {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const delta = max - min;

  let h = 0;
  if (delta !== 0) {
    if (max === rn) {
      h = 60 * (((gn - bn) / delta) % 6);
    } else if (max === gn) {
      h = 60 * ((bn - rn) / delta + 2);
    } else {
      h = 60 * ((rn - gn) / delta + 4);
    }
  }
  if (h < 0) h += 360;

  const s = max === 0 ? 0 : (delta / max) * 100;
  const v = max * 100;
  return { h, s, v };
}

function hsvToRgb(h: number, s: number, v: number): RgbColor {
  const hh = ((h % 360) + 360) % 360;
  const sn = clamp(s, 0, 100) / 100;
  const vn = clamp(v, 0, 100) / 100;
  const c = vn * sn;
  const x = c * (1 - Math.abs(((hh / 60) % 2) - 1));
  const m = vn - c;

  let rp = 0;
  let gp = 0;
  let bp = 0;

  if (hh < 60) {
    rp = c;
    gp = x;
  } else if (hh < 120) {
    rp = x;
    gp = c;
  } else if (hh < 180) {
    gp = c;
    bp = x;
  } else if (hh < 240) {
    gp = x;
    bp = c;
  } else if (hh < 300) {
    rp = x;
    bp = c;
  } else {
    rp = c;
    bp = x;
  }

  return {
    r: Math.round((rp + m) * 255),
    g: Math.round((gp + m) * 255),
    b: Math.round((bp + m) * 255),
  };
}

function hsvToHex(h: number, s: number, v: number): string {
  const { r, g, b } = hsvToRgb(h, s, v);
  return rgbToHex(r, g, b);
}

function hexToHsv(hex: string): HsvColor {
  const { r, g, b } = hexToRgb(hex);
  return rgbToHsv(r, g, b);
}

export const ColorPicker: React.FC<ColorPickerProps> = ({
  value,
  fallbackColor,
  onChange,
  onReset,
  presets,
  ariaLabel,
  resetLabel = 'Follow preset',
  defaultBadgeLabel,
  hexInputLabel = 'Hex color',
  eyedropperLabel = 'Pick color from screen',
  padAriaLabel = 'Saturation and brightness',
  padRoleDescription = '2D color pad',
  padValueText = DEFAULT_PAD_VALUE_TEXT,
  hueAriaLabel = 'Hue',
  disabled = false,
  className,
}) => {
  const normalizedValue = normalizeHex(value);
  const normalizedFallback = normalizeHex(fallbackColor) ?? DEFAULT_FALLBACK_HEX;
  const displayHex = normalizedValue ?? normalizedFallback;

  const [open, setOpen] = React.useState(false);
  const [hsv, setHsv] = React.useState<HsvColor>(() => hexToHsv(displayHex));
  const [hexDraft, setHexDraft] = React.useState<string>(displayHex);
  const [isInputFocused, setIsInputFocused] = React.useState(false);

  const isDraggingPadRef = React.useRef(false);
  const isDraggingHueRef = React.useRef(false);
  const isDraftDirtyRef = React.useRef(false);
  const prevDisplayHexRef = React.useRef(displayHex);
  const eyeDropperAbortRef = React.useRef<AbortController | null>(null);

  // Sync HSV only when the external color prop changes to a value that differs from the current HSV.
  React.useEffect(() => {
    if (prevDisplayHexRef.current !== displayHex) {
      prevDisplayHexRef.current = displayHex;
      if (hsvToHex(hsv.h, hsv.s, hsv.v) !== displayHex) {
        setHsv(hexToHsv(displayHex));
      }
    }
  }, [displayHex, hsv]);

  React.useEffect(() => {
    if (!isInputFocused) {
      setHexDraft(displayHex);
      isDraftDirtyRef.current = false;
    }
  }, [displayHex, isInputFocused]);

  const commitHsv = React.useCallback(
    (nextHsv: HsvColor) => {
      const clamped: HsvColor = {
        h: clamp(nextHsv.h, 0, 360),
        s: clamp(nextHsv.s, 0, 100),
        v: clamp(nextHsv.v, 0, 100),
      };
      setHsv(clamped);
      const nextHex = hsvToHex(clamped.h, clamped.s, clamped.v);
      setHexDraft(nextHex);
      isDraftDirtyRef.current = false;
      if (nextHex !== normalizedValue) {
        onChange(nextHex);
      }
    },
    [normalizedValue, onChange],
  );

  const updatePadFromClientPoint = React.useCallback(
    (element: HTMLDivElement, clientX: number, clientY: number) => {
      const rect = element.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const s = clamp(((clientX - rect.left) / rect.width) * 100, 0, 100);
      const v = clamp((1 - (clientY - rect.top) / rect.height) * 100, 0, 100);
      commitHsv({ h: hsv.h, s, v });
    },
    [commitHsv, hsv.h],
  );

  const updateHueFromClientPoint = React.useCallback(
    (element: HTMLDivElement, clientX: number) => {
      const rect = element.getBoundingClientRect();
      if (rect.width <= 0) return;
      const h = clamp(((clientX - rect.left) / rect.width) * 360, 0, 360);
      commitHsv({ h, s: hsv.s, v: hsv.v });
    },
    [commitHsv, hsv.s, hsv.v],
  );

  const handlePadPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (disabled) return;
    event.preventDefault();
    isDraggingPadRef.current = true;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    event.currentTarget.focus();
    updatePadFromClientPoint(event.currentTarget, event.clientX, event.clientY);
  };

  const handlePadPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!isDraggingPadRef.current || disabled) return;
    updatePadFromClientPoint(event.currentTarget, event.clientX, event.clientY);
  };

  const handlePadPointerEnd = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!isDraggingPadRef.current) return;
    isDraggingPadRef.current = false;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture?.(event.pointerId);
    }
  };

  const handlePadKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const step = event.shiftKey ? 10 : 1;
    let nextS = hsv.s;
    let nextV = hsv.v;
    let handled = true;

    switch (event.key) {
      case 'ArrowLeft':
        nextS -= step;
        break;
      case 'ArrowRight':
        nextS += step;
        break;
      case 'ArrowUp':
        nextV += step;
        break;
      case 'ArrowDown':
        nextV -= step;
        break;
      case 'Home':
        nextS = 0;
        break;
      case 'End':
        nextS = 100;
        break;
      default:
        handled = false;
    }

    if (!handled) return;
    event.preventDefault();
    commitHsv({ h: hsv.h, s: nextS, v: nextV });
  };

  const handleHuePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (disabled) return;
    event.preventDefault();
    isDraggingHueRef.current = true;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    event.currentTarget.focus();
    updateHueFromClientPoint(event.currentTarget, event.clientX);
  };

  const handleHuePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!isDraggingHueRef.current || disabled) return;
    updateHueFromClientPoint(event.currentTarget, event.clientX);
  };

  const handleHuePointerEnd = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!isDraggingHueRef.current) return;
    isDraggingHueRef.current = false;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture?.(event.pointerId);
    }
  };

  const handleHueKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const step = event.shiftKey ? 15 : 1;
    let nextH = hsv.h;
    let handled = true;

    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowUp':
        nextH += step;
        break;
      case 'ArrowLeft':
      case 'ArrowDown':
        nextH -= step;
        break;
      case 'Home':
        nextH = 0;
        break;
      case 'End':
        nextH = 360;
        break;
      default:
        handled = false;
    }

    if (!handled) return;
    event.preventDefault();
    commitHsv({ h: nextH, s: hsv.s, v: hsv.v });
  };

  const handleHexInputFocus = () => {
    isDraftDirtyRef.current = false;
    setIsInputFocused(true);
  };

  const handleHexInputChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const nextRaw = event.target.value;
    isDraftDirtyRef.current = true;
    setHexDraft(nextRaw);
    const parsed = parseStrictHex6(nextRaw);
    if (parsed) {
      setHsv(hexToHsv(parsed));
      if (parsed !== normalizedValue) {
        onChange(parsed);
      }
    }
  };

  const commitHexDraft = () => {
    if (!isDraftDirtyRef.current) {
      setHexDraft(displayHex);
      isDraftDirtyRef.current = false;
      return;
    }
    isDraftDirtyRef.current = false;
    const parsed = parseStrictHex6(hexDraft);
    if (parsed) {
      setHexDraft(parsed);
      setHsv(hexToHsv(parsed));
      if (parsed !== normalizedValue) {
        onChange(parsed);
      }
    } else {
      setHexDraft(displayHex);
    }
  };

  const handleHexInputBlur = () => {
    setIsInputFocused(false);
    commitHexDraft();
  };

  const handleHexInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      commitHexDraft();
    }
  };

  const supportsEyeDropper = typeof window !== 'undefined' && 'EyeDropper' in window;

  React.useEffect(() => {
    if (disabled) {
      eyeDropperAbortRef.current?.abort();
      eyeDropperAbortRef.current = null;
      isDraftDirtyRef.current = false;
      setIsInputFocused(false);
    }
  }, [disabled]);

  React.useEffect(
    () => () => {
      eyeDropperAbortRef.current?.abort();
      eyeDropperAbortRef.current = null;
    },
    [],
  );

  const handleEyeDropperClick = async () => {
    if (disabled || !supportsEyeDropper) return;
    const EyeDropperCtor = (window as WindowWithEyeDropper).EyeDropper;
    if (!EyeDropperCtor) return;
    eyeDropperAbortRef.current?.abort();
    const controller = new AbortController();
    eyeDropperAbortRef.current = controller;
    try {
      const dropper = new EyeDropperCtor();
      const result = await dropper.open({ signal: controller.signal });
      if (controller.signal.aborted) return;
      const picked = normalizeHex(result?.sRGBHex);
      if (picked) {
        setHsv(hexToHsv(picked));
        setHexDraft(picked);
        isDraftDirtyRef.current = false;
        onChange(picked);
      }
    } catch {
      // User cancelled EyeDropper or platform aborted.
    } finally {
      if (eyeDropperAbortRef.current === controller) {
        eyeDropperAbortRef.current = null;
      }
    }
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (disabled) return;
    if (!nextOpen) {
      isDraftDirtyRef.current = false;
      setIsInputFocused(false);
      setHexDraft(displayHex);
    }
    setOpen(nextOpen);
  };

  const isFollowingPreset = normalizedValue === null;
  const isDraftInvalid =
    hexDraft.trim().length > 0 && !/^#?[0-9a-fA-F]{0,6}$/.test(hexDraft.trim());

  const pureHueHex = hsvToHex(hsv.h, 100, 100);
  const roundedS = Math.round(hsv.s);
  const roundedV = Math.round(hsv.v);
  const roundedH = Math.round(hsv.h);
  const triggerVisibleLabel =
    isFollowingPreset && defaultBadgeLabel ? defaultBadgeLabel : displayHex;

  return (
    <Popover open={open && !disabled} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          aria-label={composeAccessibleName(triggerVisibleLabel, ariaLabel)}
          className={cn(
            'group field-surface h-control rounded-md px-2 inline-flex items-center gap-2 text-left select-none disabled:cursor-not-allowed disabled:opacity-50',
            className,
          )}
        >
          <span
            aria-hidden="true"
            className="size-4 shrink-0 rounded-full ring-1 ring-inset ring-black/15 dark:ring-white/20"
            style={{ backgroundColor: displayHex }}
          />
          {isFollowingPreset && defaultBadgeLabel ? (
            <span className="truncate text-label-sm font-medium text-secondary">
              {defaultBadgeLabel}
            </span>
          ) : (
            <span className="font-mono text-label-sm tabular-nums text-foreground">
              {displayHex}
            </span>
          )}
          <ChevronDown
            aria-hidden="true"
            className="ml-auto size-3.5 shrink-0 text-tertiary transition-transform duration-micro group-data-[state=open]:rotate-180"
          />
        </button>
      </PopoverTrigger>

      <PopoverContent
        align="start"
        className="popover-styled bg-floating shadow-elev-2 rounded-lg w-[17rem] p-3 space-y-3"
      >
        {/* 2D Saturation / Value gradient pad */}
        <div
          role="slider"
          tabIndex={disabled ? -1 : 0}
          aria-label={padAriaLabel}
          aria-roledescription={padRoleDescription}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={roundedS}
          aria-valuetext={padValueText(roundedS, roundedV)}
          onPointerDown={handlePadPointerDown}
          onPointerMove={handlePadPointerMove}
          onPointerUp={handlePadPointerEnd}
          onPointerCancel={handlePadPointerEnd}
          onKeyDown={handlePadKeyDown}
          className="relative h-36 w-full cursor-crosshair select-none touch-none overflow-hidden rounded-md ring-1 ring-inset ring-black/10 dark:ring-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          style={{ backgroundColor: pureHueHex }}
        >
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0"
            style={{ backgroundImage: 'linear-gradient(to right, #ffffff, transparent)' }}
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0"
            style={{ backgroundImage: 'linear-gradient(to top, #000000, transparent)' }}
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,0.45),0_1px_3px_rgba(0,0,0,0.35)]"
            style={{
              left: `${hsv.s}%`,
              top: `${100 - hsv.v}%`,
              backgroundColor: displayHex,
            }}
          />
        </div>

        {/* Hue spectrum slider */}
        <div
          role="slider"
          tabIndex={disabled ? -1 : 0}
          aria-label={hueAriaLabel}
          aria-valuemin={0}
          aria-valuemax={360}
          aria-valuenow={roundedH}
          aria-valuetext={`${roundedH}°`}
          onPointerDown={handleHuePointerDown}
          onPointerMove={handleHuePointerMove}
          onPointerUp={handleHuePointerEnd}
          onPointerCancel={handleHuePointerEnd}
          onKeyDown={handleHueKeyDown}
          className="relative h-3 w-full cursor-pointer select-none touch-none rounded-full ring-1 ring-inset ring-black/10 dark:ring-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          style={{ backgroundImage: HUE_GRADIENT }}
        >
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,0.4),0_1px_3px_rgba(0,0,0,0.3)]"
            style={{
              left: `${(hsv.h / 360) * 100}%`,
              backgroundColor: pureHueHex,
            }}
          />
        </div>

        {/* Live swatch + Hex input + optional EyeDropper + optional Reset */}
        <div className="flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className="size-7 shrink-0 rounded-md ring-1 ring-inset ring-black/15 dark:ring-white/20"
            style={{ backgroundColor: displayHex }}
          />
          <Input
            type="text"
            aria-label={hexInputLabel}
            aria-invalid={isDraftInvalid || undefined}
            value={hexDraft}
            onFocus={handleHexInputFocus}
            onChange={handleHexInputChange}
            onBlur={handleHexInputBlur}
            onKeyDown={handleHexInputKeyDown}
            spellCheck={false}
            autoComplete="off"
            autoCorrect="off"
            disabled={disabled}
            className="h-control min-w-0 flex-1 px-2 font-mono text-label-sm lowercase"
          />
          {supportsEyeDropper && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              disabled={disabled}
              aria-label={eyedropperLabel}
              title={eyedropperLabel}
              onClick={handleEyeDropperClick}
              className="size-control shrink-0 text-secondary hover:text-foreground"
            >
              <Pipette className="size-3.5" aria-hidden="true" />
            </Button>
          )}
          {onReset && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              disabled={disabled}
              aria-label={resetLabel}
              title={resetLabel}
              onClick={() => {
                isDraftDirtyRef.current = false;
                onReset();
              }}
              className={cn(
                'size-control shrink-0',
                isFollowingPreset
                  ? 'text-tertiary hover:text-foreground'
                  : 'text-secondary hover:text-foreground',
              )}
            >
              <RotateCcw className="size-3.5" aria-hidden="true" />
            </Button>
          )}
        </div>

        {/* Optional preset swatches grid */}
        {presets && presets.length > 0 && (
          <div className="grid grid-cols-8 gap-2 border-t border-(--border-subtle) pt-2.5">
            {presets.map((preset, index) => {
              const presetHex = normalizeHex(preset.hex) ?? DEFAULT_FALLBACK_HEX;
              const isSelected = normalizedValue === presetHex;
              const label = preset.label ? `${preset.label} (${presetHex})` : presetHex;
              return (
                <button
                  key={`${presetHex}-${preset.label ?? ''}-${index}`}
                  type="button"
                  disabled={disabled}
                  aria-label={label}
                  aria-pressed={isSelected}
                  title={label}
                  onClick={() => {
                    isDraftDirtyRef.current = false;
                    setHsv(hexToHsv(presetHex));
                    setHexDraft(presetHex);
                    onChange(presetHex);
                  }}
                  className={cn(
                    'size-6 rounded-md transition-transform duration-micro focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    isSelected
                      ? 'scale-105 ring-2 ring-foreground ring-offset-2 ring-offset-floating'
                      : 'ring-1 ring-inset ring-black/15 hover:scale-105 dark:ring-white/20',
                  )}
                  style={{ backgroundColor: presetHex }}
                />
              );
            })}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
};
