// ============================================================
// Unified Shortcut Registry & Platform Adapter (QSC + QPLAT)
// Ported from src/core/internal/uisrv/web/js/shortcuts_registry.js
// and src/core/internal/uisrv/web/js/platform_mac.js.
//
// - 5 categories (general, file, debug, flow, highlight) + 'all'
// - 70+ customizable shortcuts with conflict detection & legacy key migration
// - macOS Cmd/Ctrl + Delete mapping and symbol formatting
// - Synced via localStorage ('qing.shortcuts.v2') and PUT /api/listui
// - Zero hardcoded CJK; all labels/descriptions use t(...) from zh-CN.json
// ============================================================
import { putJSON } from '../../lib/api/http';
import { t } from '../../lib/i18n.svelte';
import type { IconName } from '../../lib/ui/icon-names';
import { defineSignal, stringCodec } from '../../lib/xwin';

export type ShortcutCategoryId = 'all' | 'general' | 'file' | 'debug' | 'flow' | 'highlight';
export type HighlightMod = 'alt' | 'ctrl';

export interface ShortcutBinding {
  ctrl: boolean;
  shift: boolean;
  alt: boolean;
  meta: boolean;
  key: string;
  /** On macOS, true binds literal Control instead of remapping Ctrl -> Command */
  rawCtrl?: boolean;
}

export interface ShortcutCategoryDef {
  readonly id: ShortcutCategoryId;
  readonly icon: IconName;
  readonly label: () => string;
}

export interface ShortcutEntry {
  readonly id: string;
  readonly cat: Exclude<ShortcutCategoryId, 'all'>;
  readonly scope?: 'flowList' | 'live';
  readonly label: () => string;
  readonly desc: () => string;
  readonly def?: ShortcutBinding;
  readonly readonly?: boolean;
  readonly fixedText?: string;
  readonly allowInInput?: boolean;
  readonly allowInDlg?: boolean;
  readonly managedExternally?: boolean;
  readonly altMatch?: readonly ShortcutBinding[];
  readonly hlVal?: string;
  readonly hlKey?: string;
}

export interface ShortcutDocument {
  hlMod: HighlightMod;
  bindings: Record<string, ShortcutBinding>;
}

export interface KeyEventLike {
  key: string;
  code?: string;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  target?: { tagName?: string; isContentEditable?: boolean } | null;
}

export const SC_MAP_KEY = 'qing.shortcuts.v2';
export const SC_LEGACY_KEY = 'qing.shortcut';
export const SC_HL_LEGACY_KEY = 'qing.shortcut.highlight';
export const MAC_SEP = '\u2009';

const SC_CHORD_RE =
  /(?:(?:Ctrl|Control|Alt|Opt|Option|Shift|Cmd|Meta|Win)\+)+(?:Enter|Return|Escape|Esc|Backspace|Delete|Del|Space|Tab|F(?:1[0-2]|[1-9])|[A-Za-z0-9]|[+\-=[\]\\/.,;↑↓←→])/gi;
const SC_SINGLE_RE = /\b(Enter|Return|Escape|Esc|Backspace|Delete|Del)\b/g;

const SHIFTED_ALIAS: Record<string, string> = {
  '{': '[',
  '}': ']',
  '+': '=',
  '_': '-',
  '!': '1',
  '@': '2',
  '#': '3',
  '$': '4',
  '%': '5',
  '^': '6',
  '&': '7',
  '*': '8',
  '(': '9',
  ')': '0',
  '<': ',',
  '>': '.',
  '?': '/',
  ':': ';',
  '"': "'",
  '~': '`',
  '|': '\\',
};

const CODE_KEY_MAP: Record<string, string> = {
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Slash: '/',
  Backslash: '\\',
  Comma: ',',
  Period: '.',
  Semicolon: ';',
  Quote: "'",
  Backquote: '`',
  Space: 'Space',
};

const KEY_DISPLAY: Record<string, string> = {
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
  Space: 'Space',
  Enter: 'Enter',
  Escape: 'Esc',
  Delete: 'Del',
  Backspace: 'Backspace',
  Tab: 'Tab',
  Home: 'Home',
  End: 'End',
  PageUp: 'PgUp',
  PageDown: 'PgDn',
};

function detectMac(): boolean {
  try {
    const plat =
      typeof navigator !== 'undefined' ? navigator.platform || navigator.userAgent || '' : '';
    return /Mac|iPhone|iPad|iPod/i.test(plat);
  } catch {
    return false;
  }
}

let macFlag = detectMac();

export function isMacOS(): boolean {
  return macFlag;
}

export function setPlatformOS(osName: 'darwin' | 'windows' | 'linux'): void {
  macFlag = osName === 'darwin';
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.classList.toggle('plat-mac', macFlag);
  }
}

function formatKeyToken(tk: string): string {
  const low = tk.toLowerCase();
  if (low === 'del' || low === 'delete' || low === 'backspace') return '⌫';
  if (low === 'enter' || low === 'return') return '↩';
  if (low === 'esc' || low === 'escape') return '⎋';
  return tk;
}

function formatOneShortcut(part: string): string {
  const trimmed = String(part).trim();
  if (!trimmed) return trimmed;
  const mods = { ctrl: false, alt: false, shift: false, meta: false };
  let s = trimmed;
  while (s.length) {
    const m = /^(ctrl|control|alt|opt|option|shift|cmd|meta|win)\s*\+\s*/i.exec(s);
    if (!m) break;
    const low = m[1].toLowerCase();
    if (low === 'ctrl' || low === 'control') mods.ctrl = true;
    else if (low === 'alt' || low === 'opt' || low === 'option') mods.alt = true;
    else if (low === 'shift') mods.shift = true;
    else if (low === 'cmd' || low === 'meta' || low === 'win') mods.meta = true;
    s = s.slice(m[0].length);
  }
  const syms: string[] = [];
  if (mods.alt) syms.push('⌥');
  if (mods.shift) syms.push('⇧');
  if (mods.ctrl || mods.meta) syms.push('⌘');
  if (s) syms.push(formatKeyToken(s));
  return syms.join(MAC_SEP);
}

export const QPLAT = {
  get isMac(): boolean {
    return macFlag;
  },
  macSep: MAC_SEP,
  setOS: setPlatformOS,
  modKey(e: KeyEventLike | null | undefined): boolean {
    return Boolean(e && (e.metaKey || e.ctrlKey));
  },
  eventKey(e: KeyEventLike | null | undefined): string {
    if (!e) return '';
    if (e.altKey && typeof e.code === 'string') {
      const mKey = /^Key([A-Z])$/.exec(e.code);
      if (mKey) return mKey[1].toLowerCase();
      const mDig = /^Digit([0-9])$/.exec(e.code);
      if (mDig) return mDig[1];
    }
    return String(e.key || '').toLowerCase();
  },
  isDeleteKey(e: KeyEventLike | null | undefined): boolean {
    if (!e) return false;
    return e.key === 'Delete' || (macFlag && e.key === 'Backspace');
  },
  formatShortcut(str: string | null | undefined): string {
    if (!macFlag || !str) return str || '';
    const s = String(str).trim();
    if (!s) return s;
    if (
      /[⌃⌥⇧⌘]/.test(s) &&
      !/(?:^|[\s+/(（])(?:ctrl|control|alt|opt|option|shift|cmd|meta|win)\s*\+/i.test(s)
    ) {
      return s;
    }
    return s.split(/\s+\/\s+/).map(formatOneShortcut).join(' / ');
  },
  formatShortcutText(text: string | null | undefined): string {
    if (!macFlag || !text) return text || '';
    const out = String(text).replace(SC_CHORD_RE, (m) => formatOneShortcut(m));
    return out.replace(SC_SINGLE_RE, (m) => formatKeyToken(m));
  },
  isMacShell(): boolean {
    if (typeof window === 'undefined') return false;
    const w = window as unknown as Record<string, unknown>;
    return typeof w['__qingMacShell'] === 'object' && w['__qingMacShell'] !== null;
  },
};

export const SHORTCUT_CATEGORIES: readonly ShortcutCategoryDef[] = [
  { id: 'all', icon: 'ic_bar_shortcut', label: () => t('qsc.cat_all') },
  { id: 'general', icon: 'ic_tab_settings', label: () => t('qsc.cat_general') },
  { id: 'file', icon: 'ic_tab_history', label: () => t('qsc.cat_file') },
  { id: 'debug', icon: 'ic_capture_breakpoint', label: () => t('qsc.cat_debug') },
  { id: 'flow', icon: 'ui_search', label: () => t('qsc.cat_flow') },
  { id: 'highlight', icon: 'ic_theme_day', label: () => t('qsc.cat_highlight') },
] as const;

export function emptyBinding(): ShortcutBinding {
  return { ctrl: false, shift: false, alt: false, meta: false, key: '' };
}

export function normKeyName(k: string | null | undefined): string {
  if (k == null || k === '') return '';
  const s = String(k);
  if (s === ' ' || s === 'Spacebar' || s.toLowerCase() === 'space') return 'Space';
  if (/^F([1-9]|1[0-2])$/i.test(s)) return s.toUpperCase();
  if (s === 'Esc') return 'Escape';
  if (s === 'Del') return 'Delete';
  if (s.length === 1) return s.toLowerCase();
  return s;
}

const B = (
  key: string,
  opts?: Partial<Pick<ShortcutBinding, 'ctrl' | 'shift' | 'alt' | 'meta' | 'rawCtrl'>>,
): ShortcutBinding => ({
  ctrl: Boolean(opts?.ctrl),
  shift: Boolean(opts?.shift),
  alt: Boolean(opts?.alt),
  meta: Boolean(opts?.meta),
  key: normKeyName(key),
  ...(opts?.ctrl && opts?.rawCtrl ? { rawCtrl: true } : {}),
});
const C = (k: string) => B(k, { ctrl: true });
const CS = (k: string) => B(k, { ctrl: true, shift: true });
const CA = (k: string) => B(k, { ctrl: true, alt: true });
const CSA = (k: string) => B(k, { ctrl: true, shift: true, alt: true });
const A = (k: string) => B(k, { alt: true });
const AS = (k: string) => B(k, { alt: true, shift: true });
const F = (k: string) => B(k, {});

export function eventToKey(e: KeyEventLike | null | undefined): string {
  if (!e) return '';
  const k = e.key || '';
  if (k === 'Control' || k === 'Shift' || k === 'Alt' || k === 'Meta') return '';
  if (k === ' ' || k === 'Spacebar') return 'Space';
  if (/^F([1-9]|1[0-2])$/i.test(k)) return k.toUpperCase();
  if (typeof e.code === 'string' && e.code) {
    const mKey = /^Key([A-Z])$/.exec(e.code);
    if (mKey) return mKey[1].toLowerCase();
    const mDig = /^Digit([0-9])$/.exec(e.code);
    if (mDig) return mDig[1];
    if (CODE_KEY_MAP[e.code]) return CODE_KEY_MAP[e.code];
  }
  if (e.altKey) {
    const pk = QPLAT.eventKey(e);
    if (pk && pk.length === 1) return pk.toLowerCase();
  }
  if (k.length === 1) {
    if (e.shiftKey && SHIFTED_ALIAS[k]) return SHIFTED_ALIAS[k];
    return k.toLowerCase();
  }
  return normKeyName(k);
}

export function normBindObj(o: Partial<ShortcutBinding> | null | undefined): ShortcutBinding | null {
  if (!o || typeof o !== 'object') return null;
  const key = normKeyName(o.key);
  if (!key) return emptyBinding();
  const out: ShortcutBinding = {
    ctrl: Boolean(o.ctrl),
    shift: Boolean(o.shift),
    alt: Boolean(o.alt),
    meta: Boolean(o.meta),
    key,
  };
  if (out.ctrl && o.rawCtrl === true) out.rawCtrl = true;
  return out;
}

/** Strip UI-only fields (e.g. rawCtrl) before sending to Go /api/listui (DisallowUnknownFields) */
export function toWireBinding(b: ShortcutBinding): {
  ctrl: boolean;
  shift: boolean;
  alt: boolean;
  meta: boolean;
  key: string;
} {
  return {
    ctrl: Boolean(b.ctrl),
    shift: Boolean(b.shift),
    alt: Boolean(b.alt),
    meta: Boolean(b.meta),
    key: normKeyName(b.key),
  };
}

export function bindSig(b: ShortcutBinding | null | undefined): string {
  if (!b || !b.key) return '';
  const rc = macFlag && b.ctrl && b.rawCtrl === true ? 'RC' : '';
  return [b.ctrl ? 'C' : '', rc, b.alt ? 'A' : '', b.shift ? 'S' : '', b.meta ? 'M' : '', normKeyName(b.key)].join(':');
}

export function bindEquals(
  a: ShortcutBinding | null | undefined,
  b: ShortcutBinding | null | undefined,
): boolean {
  return bindSig(a) === bindSig(b);
}

export function formatBindPlain(b: ShortcutBinding | null | undefined): string {
  if (!b || !b.key) return '';
  const parts: string[] = [];
  if (b.ctrl) parts.push('Ctrl');
  if (b.alt) parts.push('Alt');
  if (b.shift) parts.push('Shift');
  if (b.meta) parts.push('Win');
  const disp = KEY_DISPLAY[b.key] || (b.key.length === 1 ? b.key.toUpperCase() : b.key);
  parts.push(disp);
  return parts.join('+');
}

export function formatBind(b: ShortcutBinding | null | undefined): string {
  if (!b || !b.key) return '';
  if (macFlag) {
    const syms: string[] = [];
    if (b.ctrl && b.rawCtrl === true) syms.push('⌃');
    if (b.alt) syms.push('⌥');
    if (b.shift) syms.push('⇧');
    if (b.meta || (b.ctrl && b.rawCtrl !== true)) syms.push('⌘');
    const disp = KEY_DISPLAY[b.key] || (b.key.length === 1 ? b.key.toUpperCase() : b.key);
    syms.push(QPLAT.formatShortcut(disp));
    return syms.join(MAC_SEP);
  }
  return formatBindPlain(b);
}

function ruleEntry(
  id: string,
  ruleKey: Parameters<typeof t>[0],
  kind: 'toggle' | 'add' | 'manage',
  def: ShortcutBinding,
): ShortcutEntry {
  return {
    id,
    cat: 'debug',
    label: () => {
      const rule = t(ruleKey);
      if (kind === 'toggle') return t('qsc.e.rule_toggle_l', { rule });
      if (kind === 'add') return t('qsc.e.rule_add_l', { rule });
      return t('qsc.e.rule_manage_l', { rule });
    },
    desc: () => {
      const rule = t(ruleKey);
      if (kind === 'toggle') return t('qsc.e.rule_toggle_d', { rule });
      if (kind === 'add') return t('qsc.e.rule_add_d', { rule });
      return t('qsc.e.rule_manage_d', { rule });
    },
    def,
  };
}

function tabNEntry(n: number): ShortcutEntry {
  return {
    id: `tab.${n}`,
    cat: 'file',
    label: () => t('qsc.e.tab_n_l', { n }),
    desc: () => t('qsc.e.tab_n_d'),
    def: C(String(n)),
  };
}

function hlColorEntry(
  id: string,
  colorKey: Parameters<typeof t>[0],
  hlVal: string,
  hlKey: string,
): ShortcutEntry {
  return {
    id,
    cat: 'highlight',
    scope: 'flowList',
    label: () => t('qsc.e.hl_color_l', { color: t(colorKey) }),
    desc: () => t('qsc.e.hl_color_d', { color: t(colorKey) }),
    def: A(hlKey),
    hlVal,
    hlKey,
  };
}

/** Complete 5-category registry (90+ entries matching legacy shortcuts_registry.js) */
export const SHORTCUT_ENTRIES: readonly ShortcutEntry[] = [
  // ── General & Window (32) ──
  { id: 'tools.palette', cat: 'general', label: () => t('qsc.e.tools_palette_l'), desc: () => t('qsc.e.tools_palette_d'), def: CS('p') },
  { id: 'app.settings', cat: 'general', label: () => t('qsc.e.app_settings_l'), desc: () => t('qsc.e.app_settings_d'), def: emptyBinding() },
  { id: 'view.quickbar', cat: 'general', label: () => t('qsc.e.view_quickbar_l'), desc: () => t('qsc.e.view_quickbar_d'), def: emptyBinding() },
  { id: 'view.shortcuts', cat: 'general', label: () => t('qsc.e.view_shortcuts_l'), desc: () => t('qsc.e.view_shortcuts_d'), def: emptyBinding() },
  { id: 'view.sidebar', cat: 'general', label: () => t('qsc.e.view_sidebar_l'), desc: () => t('qsc.e.view_sidebar_d'), def: CS('[') },
  { id: 'view.layout', cat: 'general', label: () => t('qsc.e.view_layout_l'), desc: () => t('qsc.e.view_layout_d'), def: CS(']') },
  { id: 'view.zen', cat: 'general', label: () => t('qsc.e.view_zen_l'), desc: () => t('qsc.e.view_zen_d'), def: F('F11'), allowInInput: true, allowInDlg: true },
  { id: 'view.zoomIn', cat: 'general', label: () => t('qsc.e.view_zoomin_l'), desc: () => t('qsc.e.view_zoomin_d'), def: C('='), allowInDlg: true, altMatch: [CS('=')] },
  { id: 'view.zoomOut', cat: 'general', label: () => t('qsc.e.view_zoomout_l'), desc: () => t('qsc.e.view_zoomout_d'), def: C('-'), allowInDlg: true },
  { id: 'view.zoomReset', cat: 'general', label: () => t('qsc.e.view_zoomrst_l'), desc: () => t('qsc.e.view_zoomrst_d'), def: C('0'), allowInDlg: true },
  { id: 'view.workbench', cat: 'general', label: () => t('menu.view.workbench'), desc: () => t('qsc.e.view_wb_d'), def: F('F1'), allowInDlg: true },
  { id: 'view.collections', cat: 'general', label: () => t('menu.view.collections'), desc: () => t('qsc.e.view_coll_d'), def: F('F2'), allowInDlg: true },
  { id: 'view.envs', cat: 'general', label: () => t('menu.view.envs'), desc: () => t('qsc.e.view_envs_d'), def: F('F3'), allowInDlg: true },
  { id: 'view.history', cat: 'general', label: () => t('menu.view.history'), desc: () => t('qsc.e.view_hist_d'), def: F('F4'), allowInDlg: true },
  { id: 'view.devices', cat: 'general', label: () => t('menu.view.devices'), desc: () => t('qsc.e.view_dev_d'), def: F('F5'), allowInDlg: true },
  { id: 'view.toolbox', cat: 'general', label: () => t('menu.view.toolbox'), desc: () => t('qsc.e.view_tb_d'), def: F('F6'), allowInDlg: true },
  { id: 'tools.terminal', cat: 'general', label: () => t('menu.tools.terminal'), desc: () => t('qsc.e.tools_term_d'), def: A('t') },
  { id: 'tools.grpc', cat: 'general', label: () => t('qsc.tools_grpc'), desc: () => t('qb.grpc_desc'), def: emptyBinding() },
  { id: 'tools.protobuf', cat: 'general', label: () => t('qsc.tools_protobuf'), desc: () => t('qb.pb_desc'), def: emptyBinding() },
  { id: 'tools.scriptEnv', cat: 'general', label: () => t('menu.tools.script_env'), desc: () => t('qsc.e.tools_scenv_d'), def: emptyBinding() },
  { id: 'tools.mcp', cat: 'general', label: () => t('qsc.e.tools_mcp_l'), desc: () => t('qsc.e.tools_mcp_d'), def: emptyBinding() },
  { id: 'tools.curlOpt', cat: 'general', label: () => t('menu.tools.curl_opt'), desc: () => t('qsc.e.tools_curl_d'), def: emptyBinding() },
  { id: 'tools.tokens', cat: 'general', label: () => t('menu.tools.token'), desc: () => t('qsc.e.tools_tok_d'), def: emptyBinding() },
  { id: 'tools.qrcode', cat: 'general', label: () => t('qsc.e.tools_qr_l'), desc: () => t('qsc.e.tools_qr_d'), def: emptyBinding() },
  { id: 'tools.ipquery', cat: 'general', label: () => t('menu.tools.ipquery'), desc: () => t('qsc.e.tools_ip_d'), def: emptyBinding() },
  { id: 'tools.timestamp', cat: 'general', label: () => t('qsc.e.tools_ts_l'), desc: () => t('qsc.e.tools_ts_d'), def: emptyBinding() },
  { id: 'tools.uuid', cat: 'general', label: () => t('qsc.e.tools_uuid_l'), desc: () => t('qsc.e.tools_uuid_d'), def: emptyBinding() },
  { id: 'tools.regex', cat: 'general', label: () => t('qsc.e.tools_re_l'), desc: () => t('qsc.e.tools_re_d'), def: emptyBinding() },
  { id: 'help.feedback', cat: 'general', label: () => t('menu.help.feedback'), desc: () => t('qsc.e.help_fb_d'), def: emptyBinding() },
  { id: 'help.about', cat: 'general', label: () => t('menu.help.about'), desc: () => t('qsc.e.help_about_d'), def: emptyBinding() },
  { id: 'help.update', cat: 'general', label: () => t('qsc.e.help_upd_l'), desc: () => t('qsc.e.help_upd_d'), def: emptyBinding() },
  { id: 'app.quit', cat: 'general', label: () => t('menu.file.quit'), desc: () => t('qsc.e.app_quit_d'), def: emptyBinding() },

  // ── File & Tabs (22) ──
  { id: 'file.newHttp', cat: 'file', label: () => t('menu.file.new_http'), desc: () => t('qsc.e.file_newhttp_d'), def: C('t') },
  { id: 'file.newWs', cat: 'file', label: () => t('menu.file.new_ws'), desc: () => t('qsc.e.file_newws_d'), def: CS('t') },
  { id: 'file.newRaw', cat: 'file', label: () => t('menu.file.new_raw'), desc: () => t('qsc.e.file_newraw_d'), def: emptyBinding() },
  { id: 'file.open', cat: 'file', label: () => t('menu.file.open'), desc: () => t('qsc.e.file_open_d'), def: C('o') },
  { id: 'file.openClipboard', cat: 'file', label: () => t('menu.file.open_clip'), desc: () => t('qsc.e.file_clip_d'), def: CS('o') },
  { id: 'file.closeTab', cat: 'file', label: () => t('qsc.e.file_close_l'), desc: () => t('qsc.e.file_close_d'), def: C('w') },
  { id: 'file.closeAllTabs', cat: 'file', label: () => t('menu.file.close_all_tabs'), desc: () => t('qsc.e.file_closeall_d'), def: CS('w') },
  { id: 'tab.prev', cat: 'file', label: () => t('qsc.e.tab_prev_l'), desc: () => t('qsc.e.tab_prev_d'), def: C('[') },
  { id: 'tab.next', cat: 'file', label: () => t('qsc.e.tab_next_l'), desc: () => t('qsc.e.tab_next_d'), def: C(']') },
  { id: 'tab.prevAlt', cat: 'file', label: () => t('qsc.e.tab_prevalt_l'), desc: () => t('qsc.e.tab_prevalt_d'), def: A('ArrowLeft') },
  { id: 'tab.nextAlt', cat: 'file', label: () => t('qsc.e.tab_nextalt_l'), desc: () => t('qsc.e.tab_nextalt_d'), def: A('ArrowRight') },
  { id: 'tab.back', cat: 'file', label: () => t('qsc.e.tab_back_l'), desc: () => t('qsc.e.tab_back_d'), def: AS('ArrowLeft') },
  { id: 'tab.last', cat: 'file', label: () => t('qsc.e.tab_last_l'), desc: () => t('qsc.e.tab_last_d'), def: AS('ArrowRight') },
  tabNEntry(1),
  tabNEntry(2),
  tabNEntry(3),
  tabNEntry(4),
  tabNEntry(5),
  tabNEntry(6),
  tabNEntry(7),
  tabNEntry(8),
  tabNEntry(9),

  // ── Debug & Rules (34) ──
  { id: 'debug.capture', cat: 'debug', label: () => t('qsc.e.dbg_cap_l'), desc: () => t('qsc.e.dbg_cap_d'), def: C('g') },
  { id: 'flows.clear', cat: 'debug', scope: 'live', label: () => t('qsc.e.flows_clr_l'), desc: () => t('qsc.e.flows_clr_d'), def: CS('r') },
  { id: 'proxy.sysproxy', cat: 'debug', label: () => t('qsc.e.proxy_sys_l'), desc: () => t('qsc.e.proxy_sys_d'), def: F('F12'), allowInDlg: true },
  { id: 'proxy.autoDebug', cat: 'debug', label: () => t('qsc.e.proxy_auto_l'), desc: () => t('qsc.e.proxy_auto_d'), def: emptyBinding() },
  { id: 'proxy.port', cat: 'debug', label: () => t('menu.proxy.edit_port'), desc: () => t('qsc.e.proxy_port_d'), def: emptyBinding() },
  { id: 'proxy.upstream', cat: 'debug', label: () => t('qsc.e.proxy_up_l'), desc: () => t('qsc.e.proxy_up_d'), def: emptyBinding() },
  { id: 'proxy.upstreamWin', cat: 'debug', label: () => t('qsc.e.proxy_upwin_l'), desc: () => t('qsc.e.proxy_upwin_d'), def: emptyBinding() },
  { id: 'debug.sslWin', cat: 'debug', label: () => t('qsc.e.dbg_sslwin_l'), desc: () => t('qsc.e.dbg_sslwin_d'), def: CA('p') },
  { id: 'debug.sslAutoBypassWin', cat: 'debug', label: () => t('qsc.e.dbg_sslabwin_l'), desc: () => t('qsc.e.dbg_sslabwin_d'), def: CA('b') },
  { id: 'debug.sslToggle', cat: 'debug', label: () => t('qsc.e.dbg_ssltgl_l'), desc: () => t('qsc.e.dbg_ssltgl_d'), def: emptyBinding() },
  { id: 'debug.turbo', cat: 'debug', label: () => t('menu.debug.turbo'), desc: () => t('qsc.e.dbg_turbo_d'), def: F('F9'), allowInDlg: true },
  { id: 'debug.incognito', cat: 'debug', label: () => t('menu.debug.incognito'), desc: () => t('qsc.e.dbg_incog_d'), def: F('F10'), allowInDlg: true },
  ruleEntry('rule.gateway.toggle', 'rule.label.gateway', 'toggle', CS('g')),
  ruleEntry('rule.gateway.add', 'rule.label.gateway', 'add', AS('g')),
  ruleEntry('rule.gateway.manage', 'rule.label.gateway', 'manage', A('g')),
  ruleEntry('rule.rewrite.toggle', 'rule.label.rewrite', 'toggle', CS('k')),
  ruleEntry('rule.rewrite.add', 'rule.label.rewrite', 'add', AS('k')),
  ruleEntry('rule.rewrite.manage', 'rule.label.rewrite', 'manage', A('k')),
  ruleEntry('rule.breakpoint.toggle', 'rule.label.breakpoint', 'toggle', CS('b')),
  ruleEntry('rule.breakpoint.add', 'rule.label.breakpoint', 'add', AS('b')),
  ruleEntry('rule.breakpoint.manage', 'rule.label.breakpoint', 'manage', A('b')),
  ruleEntry('rule.mirror.toggle', 'rule.label.mirror', 'toggle', CS('m')),
  ruleEntry('rule.mirror.add', 'rule.label.mirror', 'add', AS('m')),
  ruleEntry('rule.mirror.manage', 'rule.label.mirror', 'manage', A('m')),
  ruleEntry('rule.script.toggle', 'rule.label.script', 'toggle', CSA('p')),
  ruleEntry('rule.script.add', 'rule.label.script', 'add', AS('p')),
  ruleEntry('rule.script.manage', 'rule.label.script', 'manage', A('p')),
  ruleEntry('rule.throttle.toggle', 'rule.label.throttle', 'toggle', CS('j')),
  ruleEntry('rule.throttle.add', 'rule.label.throttle', 'add', emptyBinding()),
  ruleEntry('rule.throttle.manage', 'rule.label.throttle', 'manage', emptyBinding()),
  { id: 'rule.hosts.manage', cat: 'debug', label: () => t('qsc.e.rule_hosts_l'), desc: () => t('qsc.e.rule_hosts_d'), def: emptyBinding() },
  { id: 'rule.rp.manage', cat: 'debug', label: () => t('qsc.e.rule_rp_l'), desc: () => t('qsc.e.rule_rp_d'), def: emptyBinding() },
  { id: 'cert.manage', cat: 'debug', label: () => t('qsc.e.cert_mgr_l'), desc: () => t('qsc.e.cert_mgr_d'), def: emptyBinding() },
  { id: 'cert.qr', cat: 'debug', label: () => t('qb.qr_lbl'), desc: () => t('qsc.e.cert_qr_d'), def: emptyBinding() },

  // ── Flow List & Detail (23) ──
  { id: 'edit.find', cat: 'flow', label: () => t('qsc.e.edit_find_l'), desc: () => t('qsc.e.edit_find_d'), def: C('f'), allowInInput: true, managedExternally: true },
  { id: 'flow.locate', cat: 'flow', scope: 'flowList', label: () => t('qsc.e.flow_loc_l'), desc: () => t('qsc.e.flow_loc_d'), def: C('l') },
  { id: 'flow.openWin', cat: 'flow', scope: 'flowList', label: () => t('qsc.e.flow_win_l'), desc: () => t('qsc.e.flow_win_d'), def: C('n') },
  { id: 'flow.replay', cat: 'flow', scope: 'flowList', label: () => t('qsc.e.flow_rep_l'), desc: () => t('qsc.e.flow_rep_d'), def: C('Enter') },
  { id: 'flow.editResend', cat: 'flow', scope: 'flowList', label: () => t('qsc.e.flow_edit_l'), desc: () => t('qsc.e.flow_edit_d'), def: CS('Enter') },
  { id: 'flow.copyCurl', cat: 'flow', scope: 'flowList', label: () => t('rs.copy_curl'), desc: () => t('qsc.e.flow_curl_d'), def: CS('c') },
  { id: 'flow.codegen', cat: 'flow', scope: 'flowList', label: () => t('qsc.e.flow_code_l'), desc: () => t('qsc.e.flow_code_d'), def: A('s') },
  { id: 'flow.viewUrl', cat: 'flow', scope: 'flowList', label: () => t('qsc.e.flow_url_l'), desc: () => t('qsc.e.flow_url_d'), def: C('u') },
  { id: 'flow.qr', cat: 'flow', scope: 'flowList', label: () => t('qsc.e.flow_qr_l'), desc: () => t('qsc.e.flow_qr_d'), def: A('u') },
  { id: 'flow.ai', cat: 'flow', scope: 'flowList', label: () => t('qsc.e.flow_ai_l'), desc: () => t('qsc.e.flow_ai_d'), def: CS('i') },
  { id: 'flow.aiOpen', cat: 'flow', label: () => t('qsc.e.flow_aiopen_l'), desc: () => t('qsc.e.flow_aiopen_d'), def: emptyBinding() },
  { id: 'flow.remark', cat: 'flow', scope: 'flowList', label: () => t('qsc.e.flow_rem_l'), desc: () => t('qsc.e.flow_rem_d'), def: emptyBinding() },
  { id: 'flow.bookmark', cat: 'flow', scope: 'flowList', label: () => t('qsc.e.flow_bm_l'), desc: () => t('qsc.e.flow_bm_d'), def: emptyBinding() },
  { id: 'flow.markRead', cat: 'flow', scope: 'flowList', label: () => t('qsc.e.flow_read_l'), desc: () => t('qsc.e.flow_read_d'), def: emptyBinding() },

  // Readonly system-fixed entries
  { id: 'sys.copyUrl', cat: 'flow', label: () => t('qsc.e.sys_copyurl_l'), desc: () => t('qsc.e.sys_copyurl_d'), readonly: true, fixedText: 'Ctrl+C' },
  { id: 'sys.openDetail', cat: 'flow', label: () => t('qsc.e.sys_opendet_l'), desc: () => t('qsc.e.sys_opendet_d'), readonly: true, fixedText: 'Enter' },
  { id: 'sys.selectAll', cat: 'flow', label: () => t('qsc.e.sys_selall_l'), desc: () => t('qsc.e.sys_selall_d'), readonly: true, fixedText: 'Ctrl+A' },
  { id: 'sys.rangeSelect', cat: 'flow', label: () => t('qsc.e.sys_rangesel_l'), desc: () => t('qsc.e.sys_rangesel_d'), readonly: true, fixedText: 'Shift+A' },
  { id: 'sys.delete', cat: 'flow', label: () => t('qsc.e.sys_del_l'), desc: () => t('qsc.e.sys_del_d'), readonly: true, fixedText: 'Delete' },
  { id: 'sys.nav', cat: 'flow', label: () => t('qsc.e.sys_nav_l'), desc: () => t('qsc.e.sys_nav_d'), readonly: true, fixedText: '↑ / ↓' },
  { id: 'sys.navRange', cat: 'flow', label: () => t('qsc.e.sys_navrng_l'), desc: () => t('qsc.e.sys_navrng_d'), readonly: true, fixedText: 'Shift+↑ / ↓' },
  { id: 'sys.navEdge', cat: 'flow', label: () => t('qsc.e.sys_navedge_l'), desc: () => t('qsc.e.sys_navedge_d'), readonly: true, fixedText: 'Alt+↑ / ↓' },
  { id: 'sys.esc', cat: 'flow', label: () => t('qsc.e.sys_esc_l'), desc: () => t('qsc.e.sys_esc_d'), readonly: true, fixedText: 'Esc' },

  // ── Highlight Markers (7) ──
  hlColorEntry('hl.red', 'fl.hl_red', 'red', '1'),
  hlColorEntry('hl.yellow', 'fl.hl_yellow', 'yellow', '2'),
  hlColorEntry('hl.green', 'fl.hl_green', 'green', '3'),
  hlColorEntry('hl.blue', 'fl.hl_blue', 'blue', '4'),
  hlColorEntry('hl.teal', 'fl.hl_teal', 'teal', '5'),
  { id: 'hl.strike', cat: 'highlight', scope: 'flowList', label: () => t('qsc.e.hl_strike_l'), desc: () => t('qsc.e.hl_strike_d'), def: A('-'), hlVal: 'strike', hlKey: '-' },
  { id: 'hl.clear', cat: 'highlight', scope: 'flowList', label: () => t('qsc.e.hl_clear_l'), desc: () => t('qsc.e.hl_clear_d'), def: A('0'), hlVal: '', hlKey: '0' },
] as const;

const ENTRY_BY_ID = new Map<string, ShortcutEntry>(SHORTCUT_ENTRIES.map((it) => [it.id, it]));

export function getShortcutEntry(id: string): ShortcutEntry | undefined {
  return ENTRY_BY_ID.get(id);
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): StorageLike | null {
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    /* ignore */
  }
  return null;
}

export interface ShortcutStoreOptions {
  storage?: StorageLike | null;
  pushServer?: (doc: ShortcutDocument) => Promise<void> | void;
}

export function createShortcutRegistry(opts?: ShortcutStoreOptions) {
  const storage = opts?.storage ?? defaultStorage();
  const pushServer =
    opts?.pushServer ??
    ((doc: ShortcutDocument) => {
      const wireBindings: Record<string, ReturnType<typeof toWireBinding>> = {};
      for (const [id, b] of Object.entries(doc.bindings)) {
        wireBindings[id] = toWireBinding(b);
      }
      return putJSON('/api/listui', {
        shortcuts: { hlMod: doc.hlMod, bindings: wireBindings },
      })
        .then(() => {})
        .catch(() => {});
    });

  let hlMod: HighlightMod = 'alt';
  let overrides: Record<string, ShortcutBinding> = {};
  let serverReady = false;
  let pushTimer: ReturnType<typeof setTimeout> | null = null;
  const listeners = new Set<() => void>();

  function emit(): void {
    for (const fn of listeners) fn();
  }

  function effectiveBind(id: string): ShortcutBinding | null {
    const it = ENTRY_BY_ID.get(id);
    if (!it || it.readonly) return null;
    if (Object.prototype.hasOwnProperty.call(overrides, id)) {
      return normBindObj(overrides[id]) || emptyBinding();
    }
    return it.def ? { ...it.def } : emptyBinding();
  }

  function isModified(id: string): boolean {
    const it = ENTRY_BY_ID.get(id);
    if (!it || it.readonly) return false;
    return !bindEquals(effectiveBind(id), it.def || emptyBinding());
  }

  function isUnbound(id: string): boolean {
    const b = effectiveBind(id);
    return !b || !b.key;
  }

  function getTextPlain(id: string): string {
    const it = ENTRY_BY_ID.get(id);
    if (!it) return '';
    if (it.readonly) return it.fixedText || '';
    const b = effectiveBind(id);
    if (macFlag && b && b.ctrl && b.rawCtrl === true) return formatBind(b);
    return formatBindPlain(b);
  }

  function getText(id: string): string {
    const it = ENTRY_BY_ID.get(id);
    if (!it) return '';
    if (it.readonly) {
      return macFlag ? QPLAT.formatShortcut(it.fixedText || '') : it.fixedText || '';
    }
    return formatBind(effectiveBind(id));
  }

  function computeConflicts(): Record<string, string[]> {
    const bySig = new Map<string, string[]>();
    for (const it of SHORTCUT_ENTRIES) {
      if (it.readonly) continue;
      const sig = bindSig(effectiveBind(it.id));
      if (!sig) continue;
      const list = bySig.get(sig) ?? [];
      list.push(it.id);
      bySig.set(sig, list);
    }
    const out: Record<string, string[]> = {};
    for (const ids of bySig.values()) {
      if (ids.length <= 1) continue;
      for (const id of ids) {
        out[id] = ids.filter((x) => x !== id);
      }
    }
    return out;
  }

  function matchBind(b: ShortcutBinding | null | undefined, e: KeyEventLike): boolean {
    if (!b || !b.key) return false;
    const ek = eventToKey(e);
    if (!ek || ek !== normKeyName(b.key)) return false;
    if (Boolean(b.shift) !== Boolean(e.shiftKey)) return false;
    if (Boolean(b.alt) !== Boolean(e.altKey)) return false;
    if (macFlag && b.ctrl && !b.meta && b.rawCtrl !== true) {
      return Boolean(e.metaKey || e.ctrlKey);
    }
    return Boolean(b.ctrl) === Boolean(e.ctrlKey) && Boolean(b.meta) === Boolean(e.metaKey);
  }

  function matchesId(id: string, e: KeyEventLike): boolean {
    const b = effectiveBind(id);
    if (!b || !b.key) return false;
    if (matchBind(b, e)) return true;
    const it = ENTRY_BY_ID.get(id);
    if (it?.altMatch && !Object.prototype.hasOwnProperty.call(overrides, id)) {
      for (const ab of it.altMatch) {
        if (matchBind(ab, e)) {
          const sig = bindSig(ab);
          const taken = SHORTCUT_ENTRIES.some(
            (x) => x.id !== id && !x.readonly && bindSig(effectiveBind(x.id)) === sig,
          );
          if (!taken) return true;
        }
      }
    }
    return false;
  }

  function toDoc(): ShortcutDocument {
    const bindings: Record<string, ShortcutBinding> = {};
    for (const [id, raw] of Object.entries(overrides)) {
      const it = ENTRY_BY_ID.get(id);
      if (!it || it.readonly) continue;
      const nb = normBindObj(raw) || emptyBinding();
      if (!bindEquals(nb, it.def || emptyBinding())) {
        bindings[id] = nb;
      }
    }
    return { hlMod, bindings };
  }

  function applyDocObject(doc: Partial<ShortcutDocument> | null | undefined): void {
    if (!doc || typeof doc !== 'object') return;
    hlMod = doc.hlMod === 'ctrl' ? 'ctrl' : 'alt';
    const next: Record<string, ShortcutBinding> = {};
    if (doc.bindings && typeof doc.bindings === 'object') {
      for (const [id, raw] of Object.entries(doc.bindings)) {
        const it = ENTRY_BY_ID.get(id);
        if (!it || it.readonly) continue;
        const nb = normBindObj(raw);
        if (nb && !bindEquals(nb, it.def || emptyBinding())) {
          next[id] = nb;
        }
      }
    }
    overrides = next;
  }

  function save(saveOpts?: { skipPush?: boolean }): void {
    const doc = toDoc();
    if (storage) {
      try {
        storage.setItem(SC_MAP_KEY, JSON.stringify(doc));
        const clr = effectiveBind('flows.clear');
        if (clr) storage.setItem(SC_LEGACY_KEY, JSON.stringify(clr));
        storage.setItem(SC_HL_LEGACY_KEY, hlMod);
      } catch {
        /* ignore unavailable storage */
      }
    }
    emit();
    if (!saveOpts?.skipPush && serverReady) {
      if (pushTimer) clearTimeout(pushTimer);
      pushTimer = setTimeout(() => {
        pushTimer = null;
        void pushServer(doc);
      }, 250);
    }
  }

  function loadLocal(): void {
    let loaded = false;
    if (storage) {
      try {
        const raw = storage.getItem(SC_MAP_KEY);
        if (raw) {
          applyDocObject(JSON.parse(raw) as Partial<ShortcutDocument>);
          loaded = true;
        }
      } catch {
        /* ignore malformed cache */
      }
      if (!loaded) {
        try {
          const oldClr = storage.getItem(SC_LEGACY_KEY);
          const defClr = ENTRY_BY_ID.get('flows.clear')?.def;
          if (oldClr && defClr) {
            const o = normBindObj(JSON.parse(oldClr) as Partial<ShortcutBinding>);
            if (o && !bindEquals(o, defClr)) overrides['flows.clear'] = o;
          }
        } catch {
          /* ignore */
        }
        try {
          const oldHl = storage.getItem(SC_HL_LEGACY_KEY);
          if (oldHl === 'ctrl' || oldHl === 'alt') {
            hlMod = oldHl;
            if (oldHl === 'ctrl') applyHlModOverrides('ctrl');
          }
        } catch {
          /* ignore */
        }
      }
    }
    emit();
  }

  function applyHlModOverrides(mod: HighlightMod): void {
    const useCtrl = mod === 'ctrl';
    for (const it of SHORTCUT_ENTRIES) {
      if (it.cat !== 'highlight' || !it.hlKey) continue;
      const nb = B(it.hlKey, useCtrl ? { ctrl: true } : { alt: true });
      if (bindEquals(nb, it.def || emptyBinding())) delete overrides[it.id];
      else overrides[it.id] = nb;
    }
  }

  function applyFromServer(doc: Partial<ShortcutDocument> | null | undefined): void {
    serverReady = true;
    const hasLocal = storage ? storage.getItem(SC_MAP_KEY) !== null : false;
    if (doc && typeof doc === 'object') {
      if (!hasLocal) {
        applyDocObject(doc);
        save({ skipPush: true });
      }
    } else if (hasLocal || Object.keys(overrides).length > 0 || hlMod !== 'alt') {
      void pushServer(toDoc());
    }
  }

  function setBinding(
    id: string,
    bindObj: Partial<ShortcutBinding> | null,
    setOpts?: { clearIds?: string[] },
  ): boolean {
    const it = ENTRY_BY_ID.get(id);
    if (!it || it.readonly) return false;
    const nb = bindObj ? normBindObj(bindObj) || emptyBinding() : emptyBinding();
    if (setOpts?.clearIds) {
      for (const cid of setOpts.clearIds) {
        const cit = ENTRY_BY_ID.get(cid);
        if (!cit || cit.readonly || cid === id) continue;
        if (bindEquals(emptyBinding(), cit.def || emptyBinding())) delete overrides[cid];
        else overrides[cid] = emptyBinding();
      }
    }
    if (bindEquals(nb, it.def || emptyBinding())) delete overrides[id];
    else overrides[id] = nb;
    save();
    return true;
  }

  function resetOne(id: string): void {
    const it = ENTRY_BY_ID.get(id);
    if (!it || it.readonly) return;
    delete overrides[id];
    save();
  }

  function resetAll(): void {
    hlMod = 'alt';
    overrides = {};
    save();
  }

  function setHlMod(mod: HighlightMod): void {
    const next: HighlightMod = mod === 'ctrl' ? 'ctrl' : 'alt';
    hlMod = next;
    applyHlModOverrides(next);
    save();
  }

  function isEditableTarget(target: KeyEventLike['target']): boolean {
    if (!target) return false;
    if (target.isContentEditable) return true;
    const tag = (target.tagName ?? '').toUpperCase();
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  }

  function matchEvent(
    e: KeyEventLike,
    ctx?: { inDialog?: boolean; scope?: 'flowList' | 'live' | null },
  ): ShortcutEntry | null {
    const inInput = isEditableTarget(e.target);
    const inDlg = Boolean(ctx?.inDialog);
    for (const it of SHORTCUT_ENTRIES) {
      if (it.readonly || it.managedExternally) continue;
      if (inInput && !it.allowInInput) continue;
      if (inDlg && !it.allowInDlg) continue;
      if (it.scope === 'flowList' && ctx?.scope === 'live') continue;
      if (matchesId(it.id, e)) return it;
    }
    return null;
  }

  function bindCrossWindowSync(): () => void {
    if (typeof window === 'undefined') return () => {};
    const sig = defineSignal(SC_MAP_KEY, stringCodec());
    return sig.subscribe((raw) => {
      if (!raw) return;
      try {
        applyDocObject(JSON.parse(raw) as Partial<ShortcutDocument>);
        emit();
      } catch {
        /* ignore malformed sync */
      }
    });
  }

  const QUICKBAR_SC_MAP: Record<string, string> = {
    ai: 'flow.aiOpen',
    throttle: 'rule.throttle.toggle',
    gateway: 'rule.gateway.toggle',
    rewrite: 'rule.rewrite.toggle',
    breakpoint: 'rule.breakpoint.toggle',
    mirror: 'rule.mirror.toggle',
    script: 'rule.script.toggle',
    mcp: 'tools.mcp',
    upstream: 'proxy.upstream',
    sysproxy: 'proxy.sysproxy',
    ssl: 'debug.sslToggle',
    qr: 'tools.qrcode',
  };

  function quickBarHint(toolId: string): string {
    const scId = QUICKBAR_SC_MAP[toolId];
    return scId ? getText(scId) : '';
  }

  loadLocal();

  return {
    entries: SHORTCUT_ENTRIES,
    categories: SHORTCUT_CATEGORIES,
    getHlMod: () => hlMod,
    effectiveBind,
    isModified,
    isUnbound,
    getText,
    getTextPlain,
    computeConflicts,
    matchBind,
    matchesId,
    matchEvent,
    setBinding,
    resetOne,
    resetAll,
    setHlMod,
    toDoc,
    loadLocal,
    applyFromServer,
    markServerReady: () => {
      serverReady = true;
    },
    quickBarHint,
    bindCrossWindowSync,
    subscribe(fn: () => void): () => void {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
  };
}

export type ShortcutRegistry = ReturnType<typeof createShortcutRegistry>;

let singleton: ShortcutRegistry | null = null;

export function getShortcutRegistry(): ShortcutRegistry {
  if (!singleton) {
    singleton = createShortcutRegistry();
  }
  return singleton;
}
