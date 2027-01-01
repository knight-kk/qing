// ============================================================
// Single data-driven 12-item tool registry for the Precision Workbench (Spec #1 / Ticket #3).
//
// Powers BOTH workbench layouts from the exact same metadata and state:
//   - "rail"   (default): compact topbar + 48px right icon rail + resizable docked drawer (320px default)
//   - "topbar": grouped 3-cluster quick toolbar in topbar (right rail hidden)
//
// Also manages persisted layout mode, clamped drawer width (260..520px),
// active badge resolution, keyboard shortcut dispatch, bypass domain helpers,
// and the 11 low-frequency native tool window entries.
// ============================================================
import type { I18nKey } from './i18n.svelte';
import type { OpenWindowName } from './shell';
import type { IconName } from './ui/icon-names';
import { defineSignal, stringCodec } from './xwin';

export type ToolId =
  | 'ai'
  | 'throttle'
  | 'qr'
  | 'gateway'
  | 'rewrite'
  | 'breakpoint'
  | 'mirror'
  | 'script'
  | 'mcp'
  | 'upstream'
  | 'sysproxy'
  | 'ssl';

export type ToolGroup = 'assistant' | 'intercept' | 'proxy';
export type ToolLayoutMode = 'rail' | 'topbar';
export type ToolBadgeTone = 'primary' | 'success' | 'warning';
export type ToolDrawerId = 'sysproxy';

export interface ToolShortcut {
  key: string;
  ctrl?: boolean;
  shift?: boolean;
  alt?: boolean;
  meta?: boolean;
}

export type ToolStates = Record<ToolId, boolean>;

export interface ToolBadgeState {
  active: boolean;
  tone: ToolBadgeTone;
}

export interface ToolEntry {
  readonly id: ToolId;
  readonly group: ToolGroup;
  readonly labelKey: I18nKey;
  readonly icon: IconName;
  readonly inactiveIcon?: IconName;
  readonly toggleable: boolean;
  readonly badgeTone: ToolBadgeTone;
  readonly drawerId?: ToolDrawerId;
  readonly windowFn?: OpenWindowName;
  readonly shortcut?: ToolShortcut;
  readonly resolveActive: (states: ToolStates) => boolean;
}

export interface LowFreqToolEntry {
  readonly id: string;
  readonly labelKey: I18nKey;
  readonly icon: IconName;
  readonly windowFn: OpenWindowName;
  readonly testId: string;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const TOOL_LAYOUT_STORAGE_KEY = 'qing.wb.toolLayout';
export const DRAWER_WIDTH_STORAGE_KEY = 'qing.wb.drawerWidth';
export const DRAWER_DEFAULT_WIDTH = 320;
export const DRAWER_MIN_WIDTH = 260;
export const DRAWER_MAX_WIDTH = 520;

export function createDefaultToolStates(): ToolStates {
  return {
    ai: false,
    throttle: false,
    qr: false,
    gateway: false,
    rewrite: false,
    breakpoint: false,
    mirror: false,
    script: false,
    mcp: false,
    upstream: false,
    sysproxy: false,
    ssl: false,
  };
}

export const TOOL_REGISTRY: readonly ToolEntry[] = [
  // Cluster 1: Assistant & Environment
  {
    id: 'ai',
    group: 'assistant',
    labelKey: 'win.title.aiwin',
    icon: 'ic_tool_ai',
    toggleable: false,
    badgeTone: 'primary',
    windowFn: 'openAIWindow',
    resolveActive: (s) => s.ai,
  },
  {
    id: 'throttle',
    group: 'assistant',
    labelKey: 'rule.label.throttle',
    icon: 'ic_capture_network_throttling',
    toggleable: true,
    badgeTone: 'warning',
    windowFn: 'openThrottleWindow',
    resolveActive: (s) => s.throttle,
  },
  {
    id: 'qr',
    group: 'assistant',
    labelKey: 'win.title.qrwin',
    icon: 'ic_capture_device_qrcode',
    toggleable: false,
    badgeTone: 'primary',
    windowFn: 'openQRWindow',
    resolveActive: (s) => s.qr,
  },

  // Cluster 2: Traffic Intervention
  {
    id: 'gateway',
    group: 'intercept',
    labelKey: 'rule.label.gateway',
    icon: 'ic_capture_gateway',
    toggleable: true,
    badgeTone: 'success',
    windowFn: 'openGatewayWindow',
    resolveActive: (s) => s.gateway,
  },
  {
    id: 'rewrite',
    group: 'intercept',
    labelKey: 'rule.label.rewrite',
    icon: 'ic_capture_rewrite',
    toggleable: true,
    badgeTone: 'success',
    windowFn: 'openRewriteWindow',
    resolveActive: (s) => s.rewrite,
  },
  {
    id: 'breakpoint',
    group: 'intercept',
    labelKey: 'rule.label.breakpoint',
    icon: 'ic_capture_breakpoint',
    toggleable: true,
    badgeTone: 'warning',
    windowFn: 'openBreakpointWindow',
    resolveActive: (s) => s.breakpoint,
  },
  {
    id: 'mirror',
    group: 'intercept',
    labelKey: 'rule.label.mirror',
    icon: 'ic_capture_mirror',
    toggleable: true,
    badgeTone: 'success',
    windowFn: 'openMirrorWindow',
    resolveActive: (s) => s.mirror,
  },
  {
    id: 'script',
    group: 'intercept',
    labelKey: 'rule.label.script',
    icon: 'ic_capture_script',
    toggleable: true,
    badgeTone: 'success',
    windowFn: 'openScriptWindow',
    shortcut: { key: 'p', ctrl: true, shift: true, alt: true },
    resolveActive: (s) => s.script,
  },

  // Cluster 3: Protocol & Proxy
  {
    id: 'mcp',
    group: 'proxy',
    labelKey: 'win.title.mcpwin',
    icon: 'ic_tool_mcp',
    toggleable: false,
    badgeTone: 'primary',
    windowFn: 'openMcpWindow',
    resolveActive: (s) => s.mcp,
  },
  {
    id: 'upstream',
    group: 'proxy',
    labelKey: 'win.title.upstreamwin',
    icon: 'ic_upstream_plane_on',
    toggleable: true,
    badgeTone: 'success',
    windowFn: 'openUpstreamWindow',
    resolveActive: (s) => s.upstream,
  },
  {
    id: 'sysproxy',
    group: 'proxy',
    labelKey: 'menu.proxy.system',
    icon: 'ic_state_network_on',
    inactiveIcon: 'ic_state_network_off',
    toggleable: true,
    badgeTone: 'success',
    drawerId: 'sysproxy',
    windowFn: 'openSettingsWindow',
    resolveActive: (s) => s.sysproxy,
  },
  {
    id: 'ssl',
    group: 'proxy',
    labelKey: 'fx.ssl_proxy',
    icon: 'ic_capture_ssl_proxying',
    toggleable: true,
    badgeTone: 'success',
    windowFn: 'openSSLWindow',
    resolveActive: (s) => s.ssl,
  },
] as const;

export const TOOL_GROUPS: readonly { readonly id: ToolGroup; readonly items: readonly ToolEntry[] }[] = [
  { id: 'assistant', items: TOOL_REGISTRY.filter((item) => item.group === 'assistant') },
  { id: 'intercept', items: TOOL_REGISTRY.filter((item) => item.group === 'intercept') },
  { id: 'proxy', items: TOOL_REGISTRY.filter((item) => item.group === 'proxy') },
] as const;

export const LOW_FREQ_TOOLS: readonly LowFreqToolEntry[] = [
  {
    id: 'terminal',
    labelKey: 'win.title.terminalwin',
    icon: 'ic_bar_console',
    windowFn: 'openTerminalWindow',
    testId: 'wb-lowfreq-terminal',
  },
  {
    id: 'codec',
    labelKey: 'win.title.codecwin',
    icon: 'ic_tab_toolbox',
    windowFn: 'openCodecWindow',
    testId: 'wb-lowfreq-codec',
  },
  {
    id: 'devtools',
    labelKey: 'win.title.devtoolswin',
    icon: 'ic_tool_regex',
    windowFn: 'openDevToolsWindow',
    testId: 'wb-lowfreq-devtools',
  },
  {
    id: 'ipquery',
    labelKey: 'win.title.ipquerywin',
    icon: 'ic_action_locate',
    windowFn: 'openIPQueryWindow',
    testId: 'wb-lowfreq-ipquery',
  },
  {
    id: 'curlopt',
    labelKey: 'win.title.curloptwin',
    icon: 'ic_editor_raw',
    windowFn: 'openCurlOptWindow',
    testId: 'wb-lowfreq-curlopt',
  },
  {
    id: 'reverseproxy',
    labelKey: 'win.title.reverseproxywin',
    icon: 'ic_state_link_on',
    windowFn: 'openReverseProxyWindow',
    testId: 'wb-lowfreq-reverseproxy',
  },
  {
    id: 'upstream',
    labelKey: 'win.title.upstreamwin',
    icon: 'ic_upstream_plane_on',
    windowFn: 'openUpstreamWindow',
    testId: 'wb-lowfreq-upstream',
  },
  {
    id: 'shortcuts',
    labelKey: 'win.title.shortcutswin',
    icon: 'ic_bar_shortcut',
    windowFn: 'openShortcutsWindow',
    testId: 'wb-lowfreq-shortcuts',
  },
  {
    id: 'grpc',
    labelKey: 'win.title.grpcwin',
    icon: 'ic_tab_grpc',
    windowFn: 'openGrpcWindow',
    testId: 'wb-lowfreq-grpc',
  },
  {
    id: 'protobuf',
    labelKey: 'win.title.protobufwin',
    icon: 'ic_file_protobuf',
    windowFn: 'openProtobufWindow',
    testId: 'wb-lowfreq-protobuf',
  },
  {
    id: 'diff',
    labelKey: 'win.title.diffwin',
    icon: 'ic_action_sort',
    windowFn: 'openDiffWindow',
    testId: 'wb-lowfreq-diff',
  },
] as const;

export function getToolById(id: ToolId): ToolEntry {
  const hit = TOOL_REGISTRY.find((item) => item.id === id);
  if (!hit) {
    throw new Error(`Unknown tool id: ${id}`);
  }
  return hit;
}

export function normalizeToolLayout(raw: string | null | undefined): ToolLayoutMode {
  return raw === 'topbar' ? 'topbar' : 'rail';
}

export function clampDrawerWidth(width: number): number {
  if (!Number.isFinite(width)) return DRAWER_DEFAULT_WIDTH;
  const rounded = Math.round(width);
  if (rounded < DRAWER_MIN_WIDTH) return DRAWER_MIN_WIDTH;
  if (rounded > DRAWER_MAX_WIDTH) return DRAWER_MAX_WIDTH;
  return rounded;
}

function defaultStorage(): StorageLike | null {
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    /* ignore unavailable storage */
  }
  return null;
}

export function readToolLayout(storage: StorageLike | null = defaultStorage()): ToolLayoutMode {
  if (!storage) return 'rail';
  try {
    return normalizeToolLayout(storage.getItem(TOOL_LAYOUT_STORAGE_KEY));
  } catch {
    return 'rail';
  }
}

export function writeToolLayout(
  mode: ToolLayoutMode,
  storage: StorageLike | null = defaultStorage(),
): ToolLayoutMode {
  const next = normalizeToolLayout(mode);
  if (storage) {
    try {
      storage.setItem(TOOL_LAYOUT_STORAGE_KEY, next);
    } catch {
      /* ignore unavailable storage */
    }
  }
  return next;
}

export function readDrawerWidth(storage: StorageLike | null = defaultStorage()): number {
  if (!storage) return DRAWER_DEFAULT_WIDTH;
  try {
    const raw = storage.getItem(DRAWER_WIDTH_STORAGE_KEY);
    if (raw == null || raw.trim() === '') return DRAWER_DEFAULT_WIDTH;
    return clampDrawerWidth(Number(raw));
  } catch {
    return DRAWER_DEFAULT_WIDTH;
  }
}

export function writeDrawerWidth(
  width: number,
  storage: StorageLike | null = defaultStorage(),
): number {
  const next = clampDrawerWidth(width);
  if (storage) {
    try {
      storage.setItem(DRAWER_WIDTH_STORAGE_KEY, String(next));
    } catch {
      /* ignore unavailable storage */
    }
  }
  return next;
}

/** Subscribe to cross-window layout & drawer width changes via xwin.ts */
export function bindToolLayoutSync(callbacks: {
  onLayout: (mode: ToolLayoutMode) => void;
  onDrawerWidth: (width: number) => void;
}): () => void {
  const layoutSig = defineSignal(TOOL_LAYOUT_STORAGE_KEY, stringCodec());
  const widthSig = defineSignal(DRAWER_WIDTH_STORAGE_KEY, stringCodec());
  const offLayout = layoutSig.subscribe((raw) => {
    callbacks.onLayout(normalizeToolLayout(raw));
  });
  const offWidth = widthSig.subscribe((raw) => {
    if (raw == null || raw.trim() === '') return;
    callbacks.onDrawerWidth(clampDrawerWidth(Number(raw)));
  });
  return () => {
    offLayout();
    offWidth();
  };
}

export function resolveToolBadges(states: ToolStates): Record<ToolId, ToolBadgeState> {
  const out = {} as Record<ToolId, ToolBadgeState>;
  for (const entry of TOOL_REGISTRY) {
    out[entry.id] = {
      active: Boolean(entry.resolveActive(states)),
      tone: entry.badgeTone,
    };
  }
  return out;
}

export interface ShortcutEventLike {
  key: string;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  target?: { tagName?: string; isContentEditable?: boolean } | null;
}

function isEditableTarget(target: ShortcutEventLike['target']): boolean {
  if (!target) return false;
  if (target.isContentEditable) return true;
  const tag = (target.tagName ?? '').toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

export function matchToolShortcut(event: ShortcutEventLike): ToolEntry | null {
  if (isEditableTarget(event.target)) return null;
  const key = (event.key ?? '').toLowerCase();
  if (!key) return null;
  for (const entry of TOOL_REGISTRY) {
    const sc = entry.shortcut;
    if (!sc) continue;
    if (sc.key.toLowerCase() !== key) continue;
    if (Boolean(sc.ctrl) !== Boolean(event.ctrlKey)) continue;
    if (Boolean(sc.shift) !== Boolean(event.shiftKey)) continue;
    if (Boolean(sc.alt) !== Boolean(event.altKey)) continue;
    if (Boolean(sc.meta) !== Boolean(event.metaKey)) continue;
    return entry;
  }
  return null;
}

export function dispatchToolShortcut(
  event: ShortcutEventLike,
  handlers: {
    onToggle?: (tool: ToolEntry) => void;
    onPrimary?: (tool: ToolEntry) => void;
  },
): ToolEntry | null {
  const matched = matchToolShortcut(event);
  if (!matched) return null;
  if (matched.toggleable && handlers.onToggle) {
    handlers.onToggle(matched);
  } else if (handlers.onPrimary) {
    handlers.onPrimary(matched);
  }
  return matched;
}

/** Parse comma/semicolon/whitespace-separated bypass domains with case-insensitive dedup */
export function parseBypassList(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const parts = raw.split(/[,;\s]+/);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of parts) {
    const item = p.trim();
    if (!item) continue;
    const key = item.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

export function formatBypassList(domains: readonly string[]): string {
  return domains.map((d) => d.trim()).filter(Boolean).join(';');
}

export function addBypassDomain(domains: readonly string[], entry: string): string[] {
  const clean = entry.trim();
  if (!clean) return [...domains];
  const key = clean.toLowerCase();
  if (domains.some((d) => d.toLowerCase() === key)) return [...domains];
  return [...domains, clean];
}

export function removeBypassDomain(domains: readonly string[], entry: string): string[] {
  const key = entry.trim().toLowerCase();
  return domains.filter((d) => d.toLowerCase() !== key);
}

export interface ToolRegistrySnapshot {
  layout: ToolLayoutMode;
  openDrawer: ToolDrawerId | null;
  drawerWidth: number;
  states: ToolStates;
  badges: Record<ToolId, ToolBadgeState>;
}

export function createToolRegistryState(opts?: {
  storage?: StorageLike | null;
  initialDrawer?: ToolDrawerId | null;
  initialStates?: Partial<ToolStates>;
}) {
  const storage = opts?.storage ?? defaultStorage();
  let layout: ToolLayoutMode = readToolLayout(storage);
  let openDrawer: ToolDrawerId | null = opts?.initialDrawer ?? null;
  let drawerWidth: number = readDrawerWidth(storage);
  let states: ToolStates = { ...createDefaultToolStates(), ...(opts?.initialStates ?? {}) };
  const listeners = new Set<(snap: ToolRegistrySnapshot) => void>();

  function getSnapshot(): ToolRegistrySnapshot {
    return {
      layout,
      openDrawer,
      drawerWidth,
      states: { ...states },
      badges: resolveToolBadges(states),
    };
  }

  function emit(): void {
    const snap = getSnapshot();
    for (const fn of listeners) fn(snap);
  }

  return {
    getSnapshot,
    subscribe(fn: (snap: ToolRegistrySnapshot) => void): () => void {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    setLayout(next: ToolLayoutMode): void {
      const normalized = writeToolLayout(next, storage);
      if (normalized === layout) return;
      layout = normalized;
      emit();
    },
    toggleLayout(): void {
      const next: ToolLayoutMode = layout === 'rail' ? 'topbar' : 'rail';
      layout = writeToolLayout(next, storage);
      emit();
    },
    toggleDrawer(drawer: ToolDrawerId): void {
      openDrawer = openDrawer === drawer ? null : drawer;
      emit();
    },
    setOpenDrawer(drawer: ToolDrawerId | null): void {
      if (openDrawer === drawer) return;
      openDrawer = drawer;
      emit();
    },
    setDrawerWidth(width: number): void {
      const next = writeDrawerWidth(width, storage);
      if (next === drawerWidth) return;
      drawerWidth = next;
      emit();
    },
    setStates(patch: Partial<ToolStates>): void {
      states = { ...states, ...patch };
      emit();
    },
  };
}
