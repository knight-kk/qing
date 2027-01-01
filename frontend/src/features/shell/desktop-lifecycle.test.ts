import { afterEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  if (typeof globalThis.window === 'undefined') {
    const et = new EventTarget();
    Object.defineProperty(globalThis, 'window', {
      value: {
        addEventListener: et.addEventListener.bind(et),
        removeEventListener: et.removeEventListener.bind(et),
        dispatchEvent: et.dispatchEvent.bind(et),
      },
      configurable: true,
      writable: true,
    });
  }
  if (typeof globalThis.document === 'undefined') {
    const docEt = new EventTarget();
    Object.defineProperty(globalThis, 'document', {
      value: {
        hidden: false,
        addEventListener: docEt.addEventListener.bind(docEt),
        removeEventListener: docEt.removeEventListener.bind(docEt),
        createElement: (tag: string) => {
          const upper = tag.toUpperCase();
          const el = {
            tagName: upper,
            isContentEditable: false,
            closest: (sel: string) =>
              sel.split(',').some((p) => p.trim().toUpperCase() === upper) ? el : null,
          };
          return el;
        },
      },
      configurable: true,
      writable: true,
    });
  }
  if (typeof globalThis.location === 'undefined') {
    Object.defineProperty(globalThis, 'location', {
      value: { protocol: 'http:', origin: '' },
      configurable: true,
      writable: true,
    });
  }
});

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

describe('desktop-lifecycle', () => {
  it('installs __qingOnWinVis and updates __qingWinHidden + dispatches event', () => {
    const dispose = installVisibilityHook();
    const received: boolean[] = [];
    const listener = (e: Event) => {
      received.push((e as CustomEvent<{ visible: boolean }>).detail.visible);
    };
    window.addEventListener('qing:win-vis', listener);
    const w = window as unknown as {
      __qingWinHidden?: boolean;
      __qingOnWinVis?: (v: boolean) => void;
    };
    w.__qingOnWinVis?.(false);
    expect(w.__qingWinHidden).toBe(true);
    w.__qingOnWinVis?.(false); // duplicate no-op
    w.__qingOnWinVis?.(true);
    expect(w.__qingWinHidden).toBe(false);
    expect(received).toEqual([false, true]);
    window.removeEventListener('qing:win-vis', listener);
    dispose();
  });

  it('runs __qingFlushHistory -> flushes workspace & capture -> calls winFinishClose()', async () => {
    const order: string[] = [];
    const winFinishClose = vi.fn(() => order.push('finish'));
    (window as unknown as { winFinishClose?: () => void }).winFinishClose = winFinishClose;
    const dispose = installExitFlushHook({
      flushWorkspace: () => {
        order.push('workspace');
      },
      flushCapture: async () => {
        order.push('capture');
      },
      logPerf: () => {},
    });
    const w = window as unknown as { __qingFlushHistory?: () => Promise<void> };
    await w.__qingFlushHistory?.();
    expect(order).toEqual(['workspace', 'capture', 'finish']);
    expect(winFinishClose).toHaveBeenCalledTimes(1);
    dispose();
    delete (window as unknown as { winFinishClose?: () => void }).winFinishClose;
  });

  it('allows native contextmenu only inside editable controls or non-empty selections', () => {
    const input = document.createElement('input');
    const div = document.createElement('div');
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
