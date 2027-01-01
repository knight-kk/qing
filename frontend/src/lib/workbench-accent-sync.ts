// ============================================================
// Reactive bridge connecting theme.ts / localStorage signals / body.light
// mutations to Precision Workbench accent tokens (--wb-*).
// Keeps theme.ts untouched so legacy parity stays unaffected.
// ============================================================
import { defineSignal, stringCodec } from './xwin';
import {
  applyWorkbenchAccentToElement,
  deriveWorkbenchAccent,
  normalizeHex,
  type WorkbenchAccentTokens,
  type WorkbenchTheme,
} from './workbench-accent';

const ACCENT_KEY = 'qing.accent';
const UI_FONT_KEY = 'qing.uifont';

const UI_FONT_DEFAULT_STACK =
  '"Inter",-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"PingFang SC","Microsoft YaHei",sans-serif';
const UI_FONT_SYSTEM_STACK =
  'system-ui,-apple-system,"Segoe UI",Roboto,"PingFang SC","Microsoft YaHei",sans-serif';

function readExplicitAccent(): string | null {
  try {
    return normalizeHex(localStorage.getItem(ACCENT_KEY));
  } catch {
    return null;
  }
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
  const explicit = explicitOverride !== undefined ? explicitOverride : readExplicitAccent();
  const tokens = deriveWorkbenchAccent(explicit, effective, {
    isExplicit: Boolean(explicit),
  });
  applyWorkbenchAccentToElement(document.documentElement, tokens);
  applyWorkbenchAccentToElement(document.body, tokens);
  return tokens;
}

let bound = false;

/**
 * Subscribe to theme class toggles (body.light), accent changes, and UI font changes.
 * Safe to call multiple times (idempotent).
 */
export function bindWorkbenchAccentSync(): void {
  syncWorkbenchFont();
  syncWorkbenchAccent();
  if (bound) return;
  bound = true;

  defineSignal(ACCENT_KEY, stringCodec()).subscribe(() => {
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
