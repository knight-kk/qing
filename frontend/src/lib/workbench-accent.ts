// ============================================================
// Precision Workbench light-tinted custom accent derivation (Spec #1).
//
// Pure functions (zero DOM access) so Vitest runs them directly in Node.
// Keeps the DESIGN.md default tech blue (#0050cb light / #5e9bff dark) when
// no explicit custom accent is selected; derives calm, light-tinted containers
// and WCAG >= 4.5:1 foreground pairings for any user-supplied hex color.
// ============================================================

export type WorkbenchTheme = 'light' | 'dark';

export interface WorkbenchAccentTokens {
  '--wb-primary': string;
  '--wb-on-primary': string;
  '--wb-primary-container': string;
  '--wb-on-primary-container': string;
  '--wb-focus-ring': string;
  '--wb-rail-indicator': string;
  '--wb-row-sel-bg': string;
  '--wb-row-sel-indicator': string;
  '--wb-accent-hover': string;
  '--wb-accent-subtle': string;
}

export interface DeriveAccentOptions {
  /** When false, ignores legacy default hexes and returns DESIGN.md tech blue. */
  isExplicit?: boolean;
}

export const WB_DEFAULT_ACCENT_LIGHT = '#0050cb';
export const WB_DEFAULT_ACCENT_DARK = '#5e9bff';
export const LEGACY_DEFAULT_ACCENT = '#38bdf8';
export const LEGACY_AMBER_ACCENT = '#fcb334';

const LIGHT_SURFACE_LOWEST = '#ffffff';
const LIGHT_SURFACE = '#f3f6fb';
const DARK_SURFACE_LOWEST = '#07090e';
const DARK_SURFACE = '#0c1017';
const INK_LIGHT = '#ffffff';
const INK_DARK = '#05080d';

const DEFAULT_LIGHT_TOKENS: WorkbenchAccentTokens = {
  '--wb-primary': '#0050cb',
  '--wb-on-primary': '#ffffff',
  '--wb-primary-container': '#e8f1ff',
  '--wb-on-primary-container': '#002b75',
  '--wb-focus-ring': 'rgba(0, 80, 203, 0.30)',
  '--wb-rail-indicator': '#0050cb',
  '--wb-row-sel-bg': '#eef4ff',
  '--wb-row-sel-indicator': '#0050cb',
  '--wb-accent-hover': '#0042a8',
  '--wb-accent-subtle': 'rgba(0, 80, 203, 0.08)',
};

const DEFAULT_DARK_TOKENS: WorkbenchAccentTokens = {
  '--wb-primary': '#5e9bff',
  '--wb-on-primary': '#001b4d',
  '--wb-primary-container': '#0f2547',
  '--wb-on-primary-container': '#c7deff',
  '--wb-focus-ring': 'rgba(94, 155, 255, 0.40)',
  '--wb-rail-indicator': '#5e9bff',
  '--wb-row-sel-bg': '#112038',
  '--wb-row-sel-indicator': '#5e9bff',
  '--wb-accent-hover': '#7ab0ff',
  '--wb-accent-subtle': 'rgba(94, 155, 255, 0.12)',
};

type Rgb = [number, number, number];
type Hsl = [number, number, number];

/** Parse #rgb, rgb, #rrggbb, or rrggbb into normalized lowercase #rrggbb. */
export function normalizeHex(input: string | null | undefined): string | null {
  if (input == null) return null;
  let h = String(input).trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(h)) {
    h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  }
  if (!/^[0-9a-fA-F]{6}$/.test(h)) return null;
  return '#' + h.toLowerCase();
}

function hexToRgb(hex: string): Rgb {
  const n = normalizeHex(hex) ?? '#000000';
  return [
    parseInt(n.slice(1, 3), 16),
    parseInt(n.slice(3, 5), 16),
    parseInt(n.slice(5, 7), 16),
  ];
}

function rgbToHex(rgb: Rgb): string {
  return (
    '#' +
    rgb
      .map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0'))
      .join('')
  );
}

function mixHex(top: string, base: string, alpha: number): string {
  const t = hexToRgb(top);
  const b = hexToRgb(base);
  return rgbToHex([
    t[0] * alpha + b[0] * (1 - alpha),
    t[1] * alpha + b[1] * (1 - alpha),
    t[2] * alpha + b[2] * (1 - alpha),
  ]);
}

function shadeHex(hex: string, amount: number): string {
  const c = hexToRgb(hex);
  return rgbToHex([
    amount >= 0 ? c[0] + (255 - c[0]) * amount : c[0] * (1 + amount),
    amount >= 0 ? c[1] + (255 - c[1]) * amount : c[1] * (1 + amount),
    amount >= 0 ? c[2] + (255 - c[2]) * amount : c[2] * (1 + amount),
  ]);
}

function relativeLuminance(rgb: Rgb): number {
  const channel = (v: number): number => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2]);
}

/** WCAG 2.1 contrast ratio between two hex colors (1.0 .. 21.0). */
export function contrastRatio(hexA: string, hexB: string): number {
  const la = relativeLuminance(hexToRgb(hexA));
  const lb = relativeLuminance(hexToRgb(hexB));
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function rgbToHsl(rgb: Rgb): Hsl {
  const r = rgb[0] / 255;
  const g = rgb[1] / 255;
  const b = rgb[2] / 255;
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  const l = (mx + mn) / 2;
  if (mx === mn) return [0, 0, l];
  const d = mx - mn;
  const s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
  const h =
    mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, s, l];
}

function hslToRgb(h: number, s: number, l: number): Rgb {
  if (s === 0) {
    const v = l * 255;
    return [v, v, v];
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hue = (t: number): number => {
    let x = t;
    if (x < 0) x += 1;
    if (x > 1) x -= 1;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  return [hue(h + 1 / 3) * 255, hue(h) * 255, hue(h - 1 / 3) * 255];
}

function pickInk(bgHex: string): string {
  return contrastRatio(INK_LIGHT, bgHex) >= contrastRatio(INK_DARK, bgHex) ? INK_LIGHT : INK_DARK;
}

/**
 * Adjust lightness in HSL preserving hue until candidate reaches minRatio
 * against all target backgrounds.
 */
function ensureContrastOn(
  hex: string,
  backgrounds: string[],
  direction: 'darker' | 'lighter',
  minRatio: number,
  initialLightness?: number,
): string {
  const [h, s, rawL] = rgbToHsl(hexToRgb(hex));
  const startL = initialLightness ?? rawL;
  const startHex = rgbToHex(hslToRgb(h, s, startL));
  const meets = (cand: string): boolean => backgrounds.every((bg) => contrastRatio(cand, bg) >= minRatio);
  if (meets(startHex)) return startHex;

  let lo = direction === 'darker' ? 0.04 : startL;
  let hi = direction === 'darker' ? startL : 0.96;
  let best = direction === 'darker' ? rgbToHex(hslToRgb(h, s, lo)) : rgbToHex(hslToRgb(h, s, hi));

  for (let i = 0; i < 18; i++) {
    const mid = (lo + hi) / 2;
    const cand = rgbToHex(hslToRgb(h, s, mid));
    if (meets(cand)) {
      best = cand;
      if (direction === 'darker') lo = mid;
      else hi = mid;
    } else {
      if (direction === 'darker') hi = mid;
      else lo = mid;
    }
  }
  return best;
}

/**
 * Derive Precision Workbench accent tokens for a light or dark theme.
 * Falls back to exact DESIGN.md tech blue tokens when input is missing, invalid,
 * or explicitly marked non-explicit.
 */
export function deriveWorkbenchAccent(
  inputHex: string | null | undefined,
  theme: WorkbenchTheme,
  options?: DeriveAccentOptions,
): WorkbenchAccentTokens {
  const norm = normalizeHex(inputHex);
  if (!norm || options?.isExplicit === false) {
    return theme === 'light' ? { ...DEFAULT_LIGHT_TOKENS } : { ...DEFAULT_DARK_TOKENS };
  }

  const isLight = theme === 'light';
  const baseSurface = isLight ? LIGHT_SURFACE : DARK_SURFACE;
  const lowestSurface = isLight ? LIGHT_SURFACE_LOWEST : DARK_SURFACE_LOWEST;
  const primary = ensureContrastOn(
    norm,
    [lowestSurface, baseSurface],
    isLight ? 'darker' : 'lighter',
    4.5,
  );
  const onPrimary = pickInk(primary);
  const primaryContainer = mixHex(primary, isLight ? LIGHT_SURFACE_LOWEST : DARK_SURFACE, isLight ? 0.10 : 0.12);
  const onPrimaryContainer = ensureContrastOn(
    primary,
    [primaryContainer],
    isLight ? 'darker' : 'lighter',
    4.5,
    isLight ? 0.24 : 0.84,
  );
  const rowSelBg = mixHex(primary, isLight ? LIGHT_SURFACE_LOWEST : DARK_SURFACE, isLight ? 0.065 : 0.09);
  const accentHover = shadeHex(primary, isLight ? -0.10 : 0.12);
  const rgb = hexToRgb(primary);
  const focusRing = `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${isLight ? '0.32' : '0.40'})`;
  const accentSubtle = `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${isLight ? '0.09' : '0.14'})`;

  return {
    '--wb-primary': primary,
    '--wb-on-primary': onPrimary,
    '--wb-primary-container': primaryContainer,
    '--wb-on-primary-container': onPrimaryContainer,
    '--wb-focus-ring': focusRing,
    '--wb-rail-indicator': primary,
    '--wb-row-sel-bg': rowSelBg,
    '--wb-row-sel-indicator': primary,
    '--wb-accent-hover': accentHover,
    '--wb-accent-subtle': accentSubtle,
  };
}

/**
 * Resolve which accent should drive Precision Workbench tokens without mutating
 * legacy theme.ts parity.
 *
 * Legacy theme.ts treats ANY `qing.*` localStorage key (including new workbench
 * keys like `qing.theme` or `qing.motion`) as a legacy user and auto-writes
 * `qing.accent = '#fcb334'`. When the kernel reports `accentExplicit === false`
 * (or pre-boot localStorage had no accent before theme.ts ran), that auto-written
 * amber MUST NOT override DESIGN.md tech blue. Explicit user selections — whether
 * via `/api/theme` (`accentExplicit: true`), a cross-window `storage` write, or a
 * non-amber custom hex — remain respected.
 */
export interface ResolveAccentContext {
  storedAccent: string | null | undefined;
  preBootAccent?: string | null | undefined;
  kernelAccent?: string | null | undefined;
  kernelAccentExplicit?: boolean | null | undefined;
  explicitFromStorageEvent?: string | null | undefined;
}

export function resolveWorkbenchAccentInput(ctx: ResolveAccentContext): {
  accent: string | null;
  isExplicit: boolean;
} {
  if (ctx.kernelAccentExplicit === true) {
    const storedRaw = normalizeHex(ctx.storedAccent);
    const kernelRaw = normalizeHex(ctx.kernelAccent);
    const autoAmber = storedRaw === LEGACY_AMBER_ACCENT && ctx.preBootAccent === null;
    const chosen = autoAmber ? (kernelRaw ?? storedRaw) : (storedRaw ?? kernelRaw);
    return chosen ? { accent: chosen, isExplicit: true } : { accent: null, isExplicit: false };
  }

  const fromEvent = normalizeHex(ctx.explicitFromStorageEvent);
  if (fromEvent) {
    return { accent: fromEvent, isExplicit: true };
  }

  const stored = normalizeHex(ctx.storedAccent);
  if (!stored) {
    return { accent: null, isExplicit: false };
  }

  if (stored === LEGACY_AMBER_ACCENT) {
    // Kernel explicitly says user has NOT chosen an accent -> ignore legacy auto-persisted amber.
    if (ctx.kernelAccentExplicit === false) {
      return { accent: null, isExplicit: false };
    }
    // Kernel state unknown (e.g. offline/pending) and localStorage had no accent pre-boot
    // -> theme.ts's HAD_LEGACY_LS wrote '#fcb334' automatically during boot.
    if (ctx.preBootAccent === null) {
      return { accent: null, isExplicit: false };
    }
  }

  return { accent: stored, isExplicit: true };
}

/** Apply derived Precision Workbench accent vars inline onto a DOM element. */
export function applyWorkbenchAccentToElement(
  el: HTMLElement | null,
  tokens: WorkbenchAccentTokens,
): void {
  if (!el) return;
  for (const [k, v] of Object.entries(tokens)) {
    el.style.setProperty(k, v);
  }
}
