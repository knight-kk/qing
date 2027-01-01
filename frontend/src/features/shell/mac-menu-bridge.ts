// ============================================================
// macOS Native Top Menu Bar Bridge (M1-Parity #19)
// Ported from src/core/internal/uisrv/web/js/menubar_upstream.js.
//
// Exposes:
//   - window.__qingRunNativeMenuAction(actionId, arg)  (50+ action IDs)
//   - window.__qingScheduleMacMenuStateSync()
//   - window.__qingInstallMacMenuStateObserver()
// Pushes state updates to window.__qingMacShell.syncMenuState(...)
// ============================================================
import { t } from '../../lib/i18n.svelte';
import {
  executeMenuAction,
  type MenuActionDispatcher,
  type MenuStateSnapshot,
} from './menu-actions';

export interface MacMenuStatePayload {
  sidebarOpen: boolean;
  layout: 'horizontal' | 'vertical';
  zen: boolean;
  turbo: boolean;
  sysProxyOn?: boolean;
  recentFiles: Array<{ path: string; name: string; abs: boolean }>;
}

interface MacMenuBridgeGlobal {
  __qingMacShell?: {
    syncMenuState?: (payload: MacMenuStatePayload) => void;
    [k: string]: unknown;
  };
  __qingRunNativeMenuAction?: (actionId: string, arg?: string) => void | Promise<void>;
  __qingScheduleMacMenuStateSync?: () => void;
  __qingInstallMacMenuStateObserver?: () => void;
}

function getWin(): MacMenuBridgeGlobal | null {
  if (typeof window === 'undefined') return null;
  return window as unknown as MacMenuBridgeGlobal;
}

export function hasMacMenuSyncBridge(): boolean {
  const w = getWin();
  return Boolean(w?.__qingMacShell && typeof w.__qingMacShell.syncMenuState === 'function');
}

export function toMacMenuStatePayload(state: MenuStateSnapshot): MacMenuStatePayload {
  return {
    sidebarOpen: Boolean(state.sidebarOpen),
    layout: state.layout === 'vertical' ? 'vertical' : 'horizontal',
    zen: Boolean(state.zen),
    turbo: Boolean(state.turbo),
    sysProxyOn: typeof state.sysProxyOn === 'boolean' ? state.sysProxyOn : undefined,
    recentFiles: (state.recentFiles ?? []).map((f) => ({
      path: String(f.path || ''),
      name: String(f.name || f.path || ''),
      abs: Boolean(f.abs ?? /^([a-zA-Z]:[\\/]|\/)/.test(String(f.path || ''))),
    })),
  };
}

export interface MacMenuBridgeOptions {
  getState: () => MenuStateSnapshot;
  dispatcher: MenuActionDispatcher;
  onBeforeAction?: (actionId: string) => void;
  onError?: (message: string, err: unknown) => void;
  observeIds?: readonly string[];
  observeLayoutSelector?: string;
}

export interface MacMenuBridgeHandle {
  scheduleSync: () => void;
  flushSyncNow: () => void;
  installObserver: () => void;
  dispose: () => void;
}

export function installMacMenuBridge(opts: MacMenuBridgeOptions): MacMenuBridgeHandle {
  const w = getWin();
  let syncTimer: ReturnType<typeof setTimeout> | null = null;
  let observer: MutationObserver | null = null;

  const pushNow = (): void => {
    if (!hasMacMenuSyncBridge()) return;
    try {
      const payload = toMacMenuStatePayload(opts.getState());
      w?.__qingMacShell?.syncMenuState?.(payload);
    } catch {
      /* never break workbench on native bridge errors */
    }
  };

  const scheduleSync = (): void => {
    if (!hasMacMenuSyncBridge()) return;
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
      syncTimer = null;
      pushNow();
    }, 50);
  };

  const runAction = (actionId: string, arg?: string): void | Promise<void> => {
    const id = String(actionId || '');
    if (id !== 'tools.palette') {
      opts.onBeforeAction?.(id);
    }
    try {
      const ret = executeMenuAction(id, arg, opts.dispatcher);
      if (ret && typeof (ret as Promise<void>).then === 'function') {
        return (ret as Promise<void>)
          .catch((err) => {
            const msg = t('menu.action_fail', {
              msg: err instanceof Error ? err.message : String(err),
            });
            if (opts.onError) opts.onError(msg, err);
            else opts.dispatcher.notify?.(msg);
          })
          .finally(() => {
            scheduleSync();
          });
      }
      scheduleSync();
      return ret;
    } catch (err) {
      const msg = t('menu.action_fail', {
        msg: err instanceof Error ? err.message : String(err),
      });
      if (opts.onError) opts.onError(msg, err);
      else opts.dispatcher.notify?.(msg);
      scheduleSync();
      return undefined;
    }
  };

  const installObserver = (): void => {
    if (observer || typeof MutationObserver !== 'function') return;
    if (!hasMacMenuSyncBridge()) return;
    const obs = new MutationObserver(() => {
      scheduleSync();
    });
    const ids = opts.observeIds ?? ['workPane', 'collPane', 'envPane', 'statsPane', 'histPane'];
    for (const id of ids) {
      const el = document.getElementById(id);
      if (el) obs.observe(el, { attributes: true, attributeFilter: ['hidden', 'class'] });
    }
    const mainArea = opts.observeLayoutSelector
      ? document.querySelector(opts.observeLayoutSelector)
      : document.getElementById('mainArea');
    if (mainArea) obs.observe(mainArea, { attributes: true, attributeFilter: ['data-layout'] });
    if (document.body) obs.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    observer = obs;
  };

  if (w) {
    w.__qingRunNativeMenuAction = runAction;
    w.__qingScheduleMacMenuStateSync = scheduleSync;
    w.__qingInstallMacMenuStateObserver = installObserver;
  }

  installObserver();
  scheduleSync();

  return {
    scheduleSync,
    flushSyncNow: pushNow,
    installObserver,
    dispose: () => {
      if (syncTimer) {
        clearTimeout(syncTimer);
        syncTimer = null;
      }
      if (observer) {
        observer.disconnect();
        observer = null;
      }
      if (w) {
        if (w.__qingRunNativeMenuAction === runAction) delete w.__qingRunNativeMenuAction;
        if (w.__qingScheduleMacMenuStateSync === scheduleSync) {
          delete w.__qingScheduleMacMenuStateSync;
        }
        if (w.__qingInstallMacMenuStateObserver === installObserver) {
          delete w.__qingInstallMacMenuStateObserver;
        }
      }
    },
  };
}
