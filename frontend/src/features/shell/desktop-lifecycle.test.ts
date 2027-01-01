import { afterEach, describe, expect, it, vi } from 'vitest';
import { settleConfirmDialog, subscribeConfirmDialog } from '../../lib/ui/dialog-service';
import {
  createConfigStreamHub,
  createHealthMonitor,
  handleNeedCertGate,
  installExitFlushHook,
  installVisibilityHook,
  promptPortConflictSwitch,
  shouldAllowNativeContextMenu,
} from './desktop-lifecycle';

afterEach(() => {
  vi.useRealTimers();
});

function withWindowStub<T>(fn: (win: EventTarget & Record<string, unknown>) => T): T {
  const prevWin = (globalThis as { window?: unknown }).window;
  const prevDoc = (globalThis as { document?: unknown }).document;
  const win = new EventTarget() as EventTarget & Record<string, unknown>;
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  (globalThis as { window?: unknown }).window = win;
  (globalThis as { document?: unknown }).document = doc;
  const cleanup = () => {
    if (prevWin === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = prevWin;
    if (prevDoc === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = prevDoc;
  };
  try {
    const res = fn(win);
    if (res instanceof Promise) {
      return res.finally(cleanup) as T;
    }
    cleanup();
    return res;
  } catch (err) {
    cleanup();
    throw err;
  }
}

describe('desktop-lifecycle', () => {
  it('installs __qingOnWinVis and updates __qingWinHidden + dispatches event', () => {
    withWindowStub((win) => {
      const dispose = installVisibilityHook();
      const received: boolean[] = [];
      const listener = (e: Event) => {
        received.push((e as CustomEvent<{ visible: boolean }>).detail.visible);
      };
      win.addEventListener('qing:win-vis', listener);
      const w = win as {
        __qingWinHidden?: boolean;
        __qingOnWinVis?: (v: boolean) => void;
      };
      w.__qingOnWinVis?.(false);
      expect(w.__qingWinHidden).toBe(true);
      w.__qingOnWinVis?.(false); // duplicate no-op
      w.__qingOnWinVis?.(true);
      expect(w.__qingWinHidden).toBe(false);
      expect(received).toEqual([false, true]);
      win.removeEventListener('qing:win-vis', listener);
      dispose();
    });
  });

  it('runs __qingFlushHistory -> flushes workspace & capture -> calls winFinishClose()', async () => {
    await withWindowStub(async (win) => {
      const order: string[] = [];
      const winFinishClose = vi.fn(() => order.push('finish'));
      win.winFinishClose = winFinishClose;
      const dispose = installExitFlushHook({
        flushWorkspace: () => {
          order.push('workspace');
        },
        flushCapture: async () => {
          order.push('capture');
        },
        logPerf: () => {},
      });
      const w = win as { __qingFlushHistory?: () => Promise<void> };
      await w.__qingFlushHistory?.();
      expect(order).toEqual(['workspace', 'capture', 'finish']);
      expect(winFinishClose).toHaveBeenCalledTimes(1);
      dispose();
    });
  });

  it('allows native contextmenu only inside editable controls or non-empty selections', () => {
    const input = { tagName: 'INPUT', closest: (sel: string) => (sel.includes('input') ? {} : null) } as unknown as Element;
    const div = { tagName: 'DIV', closest: () => null } as unknown as Element;
    expect(shouldAllowNativeContextMenu(input)).toBe(true);
    expect(shouldAllowNativeContextMenu(div)).toBe(false);
  });

  it('deduplicates config_changed rev numbers and delivers to matching domain subscribers', () => {
    vi.useFakeTimers();
    const hub = createConfigStreamHub();
    const hits: number[] = [];
    const off = hub.subscribe('rewrite', (p) => {
      hits.push(Number(p.rev) || 0);
    });
    hub.emitConfigChange({ type: 'config_changed', domain: 'rewrite', rev: 5 }, false);
    hub.emitConfigChange({ type: 'config_changed', domain: 'rewrite', rev: 3 }, false); // stale
    hub.emitConfigChange({ type: 'config_changed', domain: 'ssl', rev: 9 }, false); // wrong domain
    hub.emitConfigChange({ type: 'config_changed', domain: 'rewrite', rev: 6 }, false);
    vi.advanceTimersByTime(150);
    expect(hits).toEqual([6]);
    off();
    hub.dispose();
  });

  it('triggers CA trust gate when needCert is true', () => {
    const openCert = vi.fn();
    const notify = vi.fn();
    expect(handleNeedCertGate({ ok: false, needCert: true }, openCert, notify)).toBe(true);
    expect(openCert).toHaveBeenCalledWith({ reason: 'enable-ssl', tab: 'local' });
    expect(notify).toHaveBeenCalledTimes(1);
    expect(handleNeedCertGate({ ok: true }, openCert, notify)).toBe(false);
  });

  it('prompts port conflict switch via confirmDialog and switches port', async () => {
    const applyPort = vi.fn(async () => ({ ok: true }));
    const startCapture = vi.fn(async () => true);
    const enableSysProxy = vi.fn(async () => {});
    const onPortSwitched = vi.fn();

    const unsub = subscribeConfirmDialog((s) => {
      if (s) settleConfirmDialog(true);
    });
    const ok = await promptPortConflictSwitch(
      { conflictPort: 9000, suggestedPort: 9005 },
      { enableSysProxyAfter: true, startCapture, enableSysProxy, onPortSwitched, applyPort },
    );
    unsub();

    expect(ok).toBe(true);
    expect(applyPort).toHaveBeenCalledWith(9005);
    expect(onPortSwitched).toHaveBeenCalledWith(9005);
    expect(startCapture).toHaveBeenCalledTimes(1);
    expect(enableSysProxy).toHaveBeenCalledTimes(1);
  });

  it('monitors /api/health, reports uncaptured badge & capturing drift, and reconnects', async () => {
    let fail = false;
    let uncap = 3;
    const onUncap = vi.fn();
    const onDrift = vi.fn();
    const onReconnect = vi.fn();
    const mon = createHealthMonitor({
      intervalMs: 60_000,
      fetcher: async () => {
        if (fail) throw new Error('offline');
        return { ok: true, uncaptured: uncap, capturing: true, listenAddr: '127.0.0.1:9000' };
      },
      onUncapturedChange: onUncap,
      onCapturingDrift: onDrift,
      onReconnect,
      getUiCapturing: () => false,
    });

    await mon.probe();
    expect(onUncap).toHaveBeenCalledWith(3);
    expect(onDrift).toHaveBeenCalledWith(true, '127.0.0.1:9000');

    fail = true;
    await mon.probe();
    expect(mon.isOnline()).toBe(false);

    fail = false;
    uncap = 5;
    await mon.probe();
    expect(mon.isOnline()).toBe(true);
    expect(onReconnect).toHaveBeenCalledTimes(1);
    expect(onUncap).toHaveBeenCalledWith(5);
    mon.stop();
  });
});
