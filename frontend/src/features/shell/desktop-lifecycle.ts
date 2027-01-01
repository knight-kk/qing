// ============================================================
// Desktop Shell Lifecycle & Cross-Window Contracts (M1-Parity #19)
//
// Consolidates:
//   1. Exit flush handshake: window.__qingFlushHistory -> flush callbacks -> window.winFinishClose()
//   2. Visibility hook: window.__qingOnWinVis(visible) / window.__qingWinHidden + 'qing:win-vis' event
//   3. Global native contextmenu suppression (preserves inputs, textareas, contentEditable, selection)
//   4. BroadcastChannel('qing.config.stream') hub (+ localStorage fallback & rev dedup)
//   5. Typed xwin.ts signals: qing.sync, qing.prefill, qing.tool.intent.*, qing.settings.goto,
//      qing.ai.flowIds, qing.qr.url, qing.detail.flowRef
//   6. CA trust gate helper (needCert)
//   7. Port conflict switch confirmation helper (portConflict via confirmDialog)
//   8. /api/health heartbeat & disconnect self-heal monitor (uncaptured, capturing drift, reconnect)
//
// Strictly uses lib/api/http helpers (never raw fetch) and dialog-service (never native confirm).
// ============================================================
import { getJSON, postJSON } from '../../lib/api/http';
import { t } from '../../lib/i18n.svelte';
import { confirmDialog } from '../../lib/ui/dialog-service';
import { defineSignal, jsonCodec, stringCodec } from '../../lib/xwin';

export interface ConfigChangePayload {
  type?: string;
  domain: string;
  rev?: number;
  [k: string]: unknown;
}

export interface HealthSnapshot {
  ok?: boolean;
  version?: string;
  uncaptured?: number;
  nativeDialogs?: boolean;
  capturing?: boolean;
  listenAddr?: string;
  [k: string]: unknown;
}

export interface PortConflictPayload {
  conflictPort?: number;
  suggestedPort?: number;
  error?: string;
}

// ---------- Typed Cross-Window Signals (`xwin.ts`) ----------
export const xwinSignals = {
  sync: defineSignal('qing.sync', stringCodec()),
  prefill: defineSignal('qing.prefill', jsonCodec<Record<string, unknown> | null>(null)),
  toolIntentGrpc: defineSignal('qing.tool.intent.grpc', jsonCodec<Record<string, unknown> | null>(null)),
  toolIntentProtobuf: defineSignal(
    'qing.tool.intent.protobuf',
    jsonCodec<Record<string, unknown> | null>(null),
  ),
  toolIntentDiff: defineSignal('qing.tool.intent.diff', jsonCodec<Record<string, unknown> | null>(null)),
  settingsGoto: defineSignal('qing.settings.goto', stringCodec()),
  aiFlowIds: defineSignal('qing.ai.flowIds', jsonCodec<string[] | null>(null)),
  qrUrl: defineSignal('qing.qr.url', stringCodec()),
  detailFlowRef: defineSignal('qing.detail.flowRef', jsonCodec<Record<string, unknown> | null>(null)),
};

export function emitCrossWindowSync(domain?: string): void {
  const tag = domain ? `${domain}:${Date.now()}` : String(Date.now());
  xwinSignals.sync.set(tag);
}

// ---------- Window Visibility Hook ----------
interface LifecycleWindowGlobal {
  __qingWinHidden?: boolean;
  __qingOnWinVis?: (visible: boolean) => void;
  __qingFlushHistory?: () => Promise<void>;
  __qingEmitConfigChange?: (payload: ConfigChangePayload, shouldBroadcast?: boolean) => void;
  __qingSetFlowStreamActive?: (active: boolean) => void;
  winFinishClose?: () => unknown;
}

function getWin(): LifecycleWindowGlobal | null {
  if (typeof window === 'undefined') return null;
  return window as unknown as LifecycleWindowGlobal;
}

export function isWindowHiddenNow(): boolean {
  if (typeof document !== 'undefined' && document.hidden) return true;
  return Boolean(getWin()?.__qingWinHidden);
}

export function installVisibilityHook(): () => void {
  const w = getWin();
  if (!w) return () => {};
  if (typeof w.__qingWinHidden !== 'boolean') w.__qingWinHidden = false;
  const onWinVis = (visible: boolean): void => {
    const hidden = !visible;
    if (w.__qingWinHidden === hidden) return;
    w.__qingWinHidden = hidden;
    try {
      window.dispatchEvent(new CustomEvent('qing:win-vis', { detail: { visible: !hidden } }));
    } catch {
      /* ignore */
    }
  };
  w.__qingOnWinVis = onWinVis;
  return () => {
    if (w.__qingOnWinVis === onWinVis) delete w.__qingOnWinVis;
  };
}

// ---------- Exit Flush Handshake (`__qingFlushHistory` -> `winFinishClose`) ----------
export interface ExitFlushOptions {
  flushCapture?: () => void | Promise<void>;
  flushWorkspace?: () => void | Promise<void>;
  logPerf?: (data: Record<string, unknown>) => void;
}

export function installExitFlushHook(opts: ExitFlushOptions): () => void {
  const w = getWin();
  if (!w) return () => {};

  const logPerf =
    opts.logPerf ??
    ((kv: Record<string, unknown>) => {
      postJSON('/api/perf-log', { tag: 'close', kv }, { keepalive: true }).catch(() => {});
    });

  const flushAll = async (): Promise<void> => {
    const t0 = Date.now();
    logPerf({ js: 'js-start', at: t0, dt: 0, hasFinish: typeof w.winFinishClose === 'function' });
    let errText = '';
    try {
      await Promise.resolve(opts.flushWorkspace?.());
    } catch (e) {
      errText = e instanceof Error ? e.message : String(e);
    }
    try {
      await Promise.resolve(opts.flushCapture?.());
    } catch (e) {
      errText = errText || (e instanceof Error ? e.message : String(e));
    }
    logPerf({ js: 'js-saved', at: t0, dt: Date.now() - t0, err: errText });
    try {
      if (typeof w.winFinishClose === 'function') {
        w.winFinishClose();
      } else {
        logPerf({ js: 'js-no-finish', at: t0, dt: Date.now() - t0 });
      }
    } catch {
      logPerf({ js: 'js-finish-throw', at: t0, dt: Date.now() - t0 });
    }
  };

  const onUnload = (): void => {
    try {
      void opts.flushWorkspace?.();
    } catch {
      /* ignore */
    }
    try {
      void opts.flushCapture?.();
    } catch {
      /* ignore */
    }
  };

  const onVisChange = (): void => {
    if (document.visibilityState === 'hidden') onUnload();
  };

  w.__qingFlushHistory = flushAll;
  window.addEventListener('beforeunload', onUnload);
  window.addEventListener('pagehide', onUnload);
  document.addEventListener('visibilitychange', onVisChange);

  return () => {
    if (w.__qingFlushHistory === flushAll) delete w.__qingFlushHistory;
    window.removeEventListener('beforeunload', onUnload);
    window.removeEventListener('pagehide', onUnload);
    document.removeEventListener('visibilitychange', onVisChange);
  };
}

// ---------- Native ContextMenu Suppression ----------
export function shouldAllowNativeContextMenu(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (el && typeof el.closest === 'function') {
    if (el.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]')) {
      return true;
    }
  }
  try {
    const sel = typeof window !== 'undefined' ? window.getSelection?.() : null;
    if (sel && sel.toString().trim().length > 0) {
      return true;
    }
  } catch {
    /* ignore */
  }
  return false;
}

export function installContextMenuGuard(): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = (e: MouseEvent): void => {
    if (e.defaultPrevented) return;
    if (shouldAllowNativeContextMenu(e.target)) return;
    e.preventDefault();
  };
  window.addEventListener('contextmenu', handler);
  return () => {
    window.removeEventListener('contextmenu', handler);
  };
}

// ---------- BroadcastChannel('qing.config.stream') Hub ----------
const CONFIG_CH_NAME = 'qing.config.stream';
const CONFIG_LS_KEY = 'qing.config.stream.msg';

interface BusMessage {
  from: string;
  ts: number;
  kind: 'cfg' | 'main_alive' | 'ping_main';
  payload?: ConfigChangePayload;
}

export function createConfigStreamHub() {
  const senderId = `${Math.random().toString(36).slice(2)}:${Date.now()}`;
  const lastRevByDomain = new Map<string, number>();
  const subs = new Set<{
    domains: Set<string>;
    all: boolean;
    fn: (payload: ConfigChangePayload) => void | Promise<void>;
    timer: ReturnType<typeof setTimeout> | null;
  }>();

  let bc: BroadcastChannel | null = null;
  let flowStreamActive = false;

  const postBus = (msg: Omit<BusMessage, 'from' | 'ts'>): void => {
    const full: BusMessage = { ...msg, from: senderId, ts: Date.now() };
    if (bc) {
      try {
        bc.postMessage(full);
        return;
      } catch {
        /* fall through to localStorage */
      }
    }
    try {
      localStorage.setItem(CONFIG_LS_KEY, JSON.stringify(full));
    } catch {
      /* ignore */
    }
  };

  const dispatchPayload = (payload: ConfigChangePayload, shouldBroadcast: boolean): void => {
    if (!payload || typeof payload !== 'object') return;
    if (payload.type && payload.type !== 'config_changed') return;
    const domain = String(payload.domain || '').trim().toLowerCase();
    if (!domain) return;
    const rev = Number(payload.rev) || 0;
    if (rev > 0) {
      const prev = lastRevByDomain.get(domain) ?? 0;
      if (rev <= prev) return;
      lastRevByDomain.set(domain, rev);
    }
    if (shouldBroadcast) {
      postBus({ kind: 'cfg', payload });
    }
    for (const sub of subs) {
      if (!sub.all && !sub.domains.has(domain)) continue;
      if (sub.timer) clearTimeout(sub.timer);
      sub.timer = setTimeout(() => {
        sub.timer = null;
        try {
          const res = sub.fn(payload);
          if (res && typeof (res as Promise<void>).catch === 'function') {
            (res as Promise<void>).catch(() => {});
          }
        } catch {
          /* ignore subscriber errors */
        }
      }, 100);
    }
  };

  const handleBus = (msg: BusMessage | null | undefined): void => {
    if (!msg || typeof msg !== 'object' || msg.from === senderId) return;
    if (msg.kind === 'cfg' && msg.payload) {
      dispatchPayload(msg.payload, false);
    } else if (msg.kind === 'ping_main' && flowStreamActive) {
      postBus({ kind: 'main_alive' });
    }
  };

  let storageListener: ((ev: StorageEvent) => void) | null = null;
  if (typeof BroadcastChannel === 'function') {
    try {
      bc = new BroadcastChannel(CONFIG_CH_NAME);
      bc.onmessage = (ev) => handleBus(ev?.data as BusMessage);
    } catch {
      bc = null;
    }
  }
  if (!bc && typeof window !== 'undefined') {
    storageListener = (ev: StorageEvent) => {
      if (!ev || ev.key !== CONFIG_LS_KEY || !ev.newValue) return;
      try {
        handleBus(JSON.parse(ev.newValue) as BusMessage);
      } catch {
        /* ignore */
      }
    };
    window.addEventListener('storage', storageListener);
  }

  const w = getWin();
  if (w) {
    w.__qingEmitConfigChange = (payload, shouldBroadcast = true) => {
      dispatchPayload(payload, shouldBroadcast !== false);
    };
    w.__qingSetFlowStreamActive = (active) => {
      flowStreamActive = Boolean(active);
      if (flowStreamActive) postBus({ kind: 'main_alive' });
    };
  }

  return {
    emitConfigChange: (payload: ConfigChangePayload, broadcast = true) =>
      dispatchPayload(payload, broadcast),
    setFlowStreamActive: (active: boolean) => {
      flowStreamActive = Boolean(active);
      if (flowStreamActive) postBus({ kind: 'main_alive' });
    },
    subscribe(
      domains: string | string[],
      fn: (payload: ConfigChangePayload) => void | Promise<void>,
    ): () => void {
      const list = Array.isArray(domains) ? domains : [domains];
      const set = new Set<string>();
      let all = false;
      for (const raw of list) {
        const s = String(raw || '').trim().toLowerCase();
        if (!s) continue;
        if (s === '*') all = true;
        else set.add(s);
      }
      if (!all && set.size === 0) return () => {};
      const sub = { domains: set, all, fn, timer: null as ReturnType<typeof setTimeout> | null };
      subs.add(sub);
      return () => {
        if (sub.timer) clearTimeout(sub.timer);
        subs.delete(sub);
      };
    },
    dispose(): void {
      for (const sub of subs) {
        if (sub.timer) clearTimeout(sub.timer);
      }
      subs.clear();
      if (bc) {
        try {
          bc.close();
        } catch {
          /* ignore */
        }
        bc = null;
      }
      if (storageListener && typeof window !== 'undefined') {
        window.removeEventListener('storage', storageListener);
        storageListener = null;
      }
    },
  };
}

// ---------- CA Trust Gate (`needCert`) ----------
export function handleNeedCertGate(
  resp: { ok?: boolean; needCert?: boolean } | null | undefined,
  onOpenCertModal: (opts: { reason: 'enable-ssl'; tab: 'local' }) => void,
  onNotify?: (msg: string) => void,
): boolean {
  if (!resp || resp.ok !== false || !resp.needCert) return false;
  onNotify?.(t('ssl.ca_not_installed'));
  onOpenCertModal({ reason: 'enable-ssl', tab: 'local' });
  return true;
}

// ---------- Port Conflict Suggested-Port Switch ----------
export async function promptPortConflictSwitch(
  conflict: PortConflictPayload,
  hooks: {
    enableSysProxyAfter: boolean;
    startCapture: () => Promise<boolean>;
    enableSysProxy?: () => Promise<void>;
    onPortSwitched?: (port: number) => void;
    onNotify?: (msg: string) => void;
    applyPort?: (port: number) => Promise<{ ok?: boolean; error?: string }>;
  },
): Promise<boolean> {
  const suggest = Number(conflict.suggestedPort) || 0;
  if (!(suggest > 0)) {
    hooks.onNotify?.(conflict.error || t('cap.op_failed'));
    return false;
  }
  const ok = await confirmDialog({
    text: t('cap.port_conflict_confirm', {
      port: conflict.conflictPort ? String(conflict.conflictPort) : '',
      suggest,
    }),
    okText: t('cap.port_conflict_switch_btn', { suggest }),
    okVariant: 'primary',
  });
  if (!ok) return false;

  const applyPort =
    hooks.applyPort ??
    ((port: number) =>
      postJSON<{ ok?: boolean; error?: string }>('/api/proxy/config', { port }));
  const res = await applyPort(suggest);
  if (!res || res.ok === false) {
    hooks.onNotify?.(res?.error || t('cap.op_failed'));
    return false;
  }
  hooks.onPortSwitched?.(suggest);
  const started = await hooks.startCapture();
  if (!started) return false;
  if (hooks.enableSysProxyAfter && hooks.enableSysProxy) {
    await hooks.enableSysProxy();
  } else {
    hooks.onNotify?.(t('cap.port_switched_ok', { port: suggest }));
  }
  return true;
}

// ---------- /api/health Heartbeat & Disconnect Self-Heal ----------
export interface HealthMonitorOptions {
  intervalMs?: number;
  fetcher?: () => Promise<HealthSnapshot>;
  onHealth?: (snap: HealthSnapshot) => void;
  onUncapturedChange?: (count: number) => void;
  onCapturingDrift?: (liveCapturing: boolean, listenAddr: string) => void;
  onReconnect?: () => void | Promise<void>;
  onOffline?: (err: unknown) => void;
  getUiCapturing?: () => boolean;
}

export function createHealthMonitor(opts: HealthMonitorOptions) {
  const intervalMs = opts.intervalMs ?? 3000;
  const fetcher = opts.fetcher ?? (() => getJSON<HealthSnapshot>('/api/health', { cache: 'no-store' }));

  let timer: ReturnType<typeof setInterval> | null = null;
  let online = true;
  let wasOffline = false;
  let lastUncaptured = -1;
  let inFlight = false;

  const probe = async (): Promise<void> => {
    if (inFlight || isWindowHiddenNow()) return;
    inFlight = true;
    try {
      const snap = await fetcher();
      opts.onHealth?.(snap);
      const uncap = Number(snap?.uncaptured ?? 0) | 0;
      if (uncap !== lastUncaptured) {
        lastUncaptured = uncap;
        opts.onUncapturedChange?.(uncap);
      }
      if (typeof snap?.capturing === 'boolean' && opts.getUiCapturing) {
        if (opts.getUiCapturing() !== snap.capturing) {
          opts.onCapturingDrift?.(snap.capturing, String(snap.listenAddr ?? ''));
        }
      }
      if (!online || wasOffline) {
        online = true;
        if (wasOffline) {
          wasOffline = false;
          await opts.onReconnect?.();
        }
      }
    } catch (err) {
      if (online) wasOffline = true;
      online = false;
      opts.onOffline?.(err);
    } finally {
      inFlight = false;
    }
  };

  const onVis = (): void => {
    if (!isWindowHiddenNow()) void probe();
  };

  const start = (): void => {
    if (timer) return;
    void probe();
    timer = setInterval(() => void probe(), intervalMs);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVis);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('qing:win-vis', onVis);
    }
  };

  const stop = (): void => {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVis);
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('qing:win-vis', onVis);
    }
  };

  return {
    start,
    stop,
    probe,
    isOnline: () => online,
  };
}
