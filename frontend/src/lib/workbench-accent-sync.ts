// ============================================================
// Reactive bridge connecting theme.ts / localStorage signals / body.light
// mutations to Precision Workbench accent tokens (--wb-*).
// Keeps theme.ts untouched so legacy parity stays unaffected.
// ============================================================
import { getJSON } from './api/http';
import { defineSignal, stringCodec } from './xwin';
import {
  applyWorkbenchAccentToElement,
  deriveWorkbenchAccent,
  normalizeHex,
  resolveWorkbenchAccentInput,
  type WorkbenchAccentTokens,
  type WorkbenchTheme,
} from './workbench-accent';

const ACCENT_KEY = 'qing.accent';
const UI_FONT_KEY = 'qing.uifont';

interface KernelThemeAccent {
  accent?: string;
  accentExplicit?: boolean;
}

const UI_FONT_DEFAULT_STACK =
  '"Inter",-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"PingFang SC","Microsoft YaHei",sans-serif';
const UI_FONT_SYSTEM_STACK =
  'system-ui,-apple-system,"Segoe UI",Roboto,"PingFang SC","Microsoft YaHei",sans-serif';

let preBootAccent: string | null | undefined;
let kernelAccent: string | null = null;
let kernelAccentExplicit: boolean | null = null;
let explicitFromStorageEvent: string | null = null;

function readStoredAccent(): string | null {
  try {
    return normalizeHex(localStorage.getItem(ACCENT_KEY));
  } catch {
    return null;
  }
}

/**
 * Snapshot `localStorage['qing.accent']` BEFORE legacy `theme.ts`'s `bootTheme()` runs,
 * so we can distinguish an auto-written legacy `#fcb334` from an existing value.
 */
export function capturePreBootAccentSnapshot(): void {
  if (preBootAccent !== undefined) return;
  preBootAccent = readStoredAccent();
}

function readEffectiveTheme(): WorkbenchTheme {
  return document.body.classList.contains('light') ? 'light' : 'dark';
}

function uiFontCssName(f: string): string {
  return '"' + String(f).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

function syncWorkbenchFont(): void {
  let saved = '';
  try {
    saved = localStorage.getItem(UI_FONT_KEY) ?? '';
  } catch {
    saved = '';
  }
  const el = document.documentElement;
  if (!saved) {
    el.style.removeProperty('--wb-font-ui-effective');
    return;
  }
  const stack =
    saved === 'system'
      ? UI_FONT_SYSTEM_STACK
      : `${uiFontCssName(saved)},${UI_FONT_DEFAULT_STACK}`;
  el.style.setProperty('--wb-font-ui-effective', stack);
}

/** Recompute and apply Precision Workbench accent tokens for the current DOM theme. */
export function syncWorkbenchAccent(explicitOverride?: string | null): WorkbenchAccentTokens {
  const effective = readEffectiveTheme();
  const resolved =
    explicitOverride !== undefined
      ? { accent: normalizeHex(explicitOverride), isExplicit: Boolean(normalizeHex(explicitOverride)) }
      : resolveWorkbenchAccentInput({
          storedAccent: readStoredAccent(),
          preBootAccent,
          kernelAccent,
          kernelAccentExplicit,
          explicitFromStorageEvent,
        });
  const tokens = deriveWorkbenchAccent(resolved.accent, effective, {
    isExplicit: resolved.isExplicit,
  });
  applyWorkbenchAccentToElement(document.documentElement, tokens);
  applyWorkbenchAccentToElement(document.body, tokens);
  return tokens;
}

async function refreshKernelAccentMeta(): Promise<void> {
  try {
    const tj = await getJSON<KernelThemeAccent>('/api/theme', { cache: 'no-store' });
    if (tj && typeof tj.accentExplicit === 'boolean') {
      kernelAccentExplicit = tj.accentExplicit;
      kernelAccent = normalizeHex(tj.accent);
      syncWorkbenchAccent();
    }
  } catch {
    /* ignore: keep pre-boot snapshot heuristic */
  }
}

let bound = false;

/**
 * Subscribe to theme class toggles (body.light), accent changes, and UI font changes.
 * Safe to call multiple times (idempotent).
 */
export function bindWorkbenchAccentSync(): void {
  syncWorkbenchFont();
  syncWorkbenchAccent();
  void refreshKernelAccentMeta();
  if (bound) return;
  bound = true;

  defineSignal(ACCENT_KEY, stringCodec()).subscribe((v, cause) => {
    if (cause === 'storage') {
      explicitFromStorageEvent = normalizeHex(v);
      if (!v) {
        kernelAccentExplicit = false;
        kernelAccent = null;
      }
      void refreshKernelAccentMeta();
    }
    syncWorkbenchAccent();
  });

  defineSignal(UI_FONT_KEY, stringCodec()).subscribe(() => {
    syncWorkbenchFont();
  });

  const observer = new MutationObserver(() => {
    syncWorkbenchAccent();
  });
  observer.observe(document.body, {
    attributes: true,
    attributeFilter: ['class'],
  });
}
