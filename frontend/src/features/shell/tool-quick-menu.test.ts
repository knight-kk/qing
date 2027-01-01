import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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

import { createDefaultToolStates, getToolById } from '../../lib/tool-registry';
import {
  isContextMenuActionItem,
  resolveSubmenuItems,
  type ContextMenuItem,
} from '../../lib/ui/context-menu-types';
import {
  buildToolQuickMenuItems,
  createLiveBadgeController,
  isSocks5AuthMutexBlocked,
  type LiveBadgeUpdate,
} from './tool-quick-menu';

function makeLocalStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    get length() {
      return store.size;
    },
  };
}

type ContextMenuAction = Extract<ContextMenuItem, { action?: unknown; submenu?: unknown }>;

function findActionItem(
  items: Awaited<ReturnType<typeof buildToolQuickMenuItems>>,
  id: string,
): ContextMenuAction | undefined {
  return items.find((i): i is ContextMenuAction => isContextMenuActionItem(i) && i.id === id);
}

describe('tool-quick-menu', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    (window as unknown as { __qingWinHidden?: boolean }).__qingWinHidden = false;
    Object.defineProperty(globalThis, 'localStorage', {
      value: makeLocalStorage(),
      configurable: true,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('detects SOCKS5 / proxy-auth mutual exclusion', () => {
    expect(isSocks5AuthMutexBlocked(null)).toBe(false);
    expect(isSocks5AuthMutexBlocked({ proxyAuthEnabled: false })).toBe(false);
    expect(isSocks5AuthMutexBlocked({ proxyAuthEnabled: true })).toBe(true);
  });

  it('puts master toggle first and exposes SSL auto-bypass count', async () => {
    const states = createDefaultToolStates();
    states.ssl = true;
    const onAb = vi.fn();
    const items = await buildToolQuickMenuItems(getToolById('ssl'), {
      states,
      sysproxyConfig: null,
      sslAutoBypassCount: 4,
      onToggleMaster: vi.fn(),
      onOpenWindow: vi.fn(),
      onOpenSSLAutoBypass: onAb,
    });
    expect(items[0]).toMatchObject({ id: 'ssl.master', checked: true });
    const ab = findActionItem(items, 'ssl.autobypass');
    expect(ab).toBeDefined();
    expect(ab?.label).toContain('4');
    await ab?.action?.();
    expect(onAb).toHaveBeenCalledTimes(1);
  });

  it('disables SOCKS5 option in sysproxy menu when proxyAuthEnabled=true', async () => {
    const states = createDefaultToolStates();
    const items = await buildToolQuickMenuItems(getToolById('sysproxy'), {
      states,
      sysproxyConfig: {
        proxyType: 'http',
        listenIP: '127.0.0.1',
        port: 9000,
        systemProxy: false,
        sysProxyAuto: false,
        sysProxyRule: 1,
        sysProxyLoopback: true,
        sysProxyBypass: '',
        proxyAuthEnabled: true,
      },
      sslAutoBypassCount: 0,
      onToggleMaster: vi.fn(),
      onOpenWindow: vi.fn(),
    });
    const socks = findActionItem(items, 'sysproxy.socks5');
    expect(socks?.disabled).toBe(true);
    expect(socks?.tip).toBeTruthy();
  });

  it('builds folder-cascaded rule toggles for rewrite from /api/rules + /api/rewrite/config', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.includes('/api/rewrite/config')) {
          return new Response(JSON.stringify({ enabled: true, folders: ['API'] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/api/rules')) {
          return new Response(
            JSON.stringify([
              { id: 'r1', name: 'Rule in folder', folder: 'API', enabled: true },
              { id: 'r2', name: 'Root rule', enabled: false },
            ]),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response('{}', { status: 404 });
      }),
    );
    const states = createDefaultToolStates();
    states.rewrite = true;
    const items = await buildToolQuickMenuItems(getToolById('rewrite'), {
      states,
      sysproxyConfig: null,
      sslAutoBypassCount: 0,
      onToggleMaster: vi.fn(),
      onOpenWindow: vi.fn(),
    });
    expect(items[0]).toMatchObject({ id: 'rewrite.master', checked: true });
    const folder = findActionItem(items, 'rewrite.folder.API');
    expect(folder).toBeDefined();
    const sub = folder ? resolveSubmenuItems(folder) : [];
    expect(sub).toHaveLength(1);
    expect(sub[0]).toMatchObject({ id: 'rewrite.rule.r1', checked: true });
    const rootRule = findActionItem(items, 'rewrite.rule.r2');
    expect(rootRule).toMatchObject({ checked: false });
  });

  it('includes retry item for degraded upstream and triggers POST /api/upstream/retry', async () => {
    const fetchMock = vi.fn(async () => new Response('{"ok":true}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const states = createDefaultToolStates();
    states.upstream = true;
    const items = await buildToolQuickMenuItems(getToolById('upstream'), {
      states,
      sysproxyConfig: null,
      sslAutoBypassCount: 0,
      upstreamStatus: 'degraded',
      upstreamPresets: [{ id: 'p1', name: 'Corporate', url: 'http://127.0.0.1:7890' }],
      onToggleMaster: vi.fn(),
      onOpenWindow: vi.fn(),
    });
    const retry = findActionItem(items, 'upstream.retry');
    expect(retry).toBeDefined();
    retry?.action?.();
    await new Promise((r) => setTimeout(r, 0));
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/upstream/retry',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('updates 6 live badges via polling controller and triggers breakpoint activation', async () => {
    const execSpy = vi.fn();
    Object.defineProperty(globalThis, 'window', {
      value: {
        activateBreakpointExec: execSpy,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
      configurable: true,
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.includes('/api/breakpoints/pending')) {
          return new Response(
            JSON.stringify({ count: 2, pending: [{ id: 'bp1', phase: 'request' }] }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/sslproxying/autobypass')) {
          return new Response(
            JSON.stringify({ items: [{ host: 'pin.example.com', expiresAt: Date.now() + 60_000 }] }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.includes('/api/cert')) {
          return new Response(JSON.stringify({ installed: false }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/api/mcp')) {
          return new Response(JSON.stringify({ available: true, clients: 3 }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/api/proxy/config')) {
          return new Response(
            JSON.stringify({
              upstreamProxyEnabled: true,
              upstreamStatus: { status: 'degraded', fallbackCount: 2 },
              systemProxyExternal: true,
              systemProxyDrift: true,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response('{}', { status: 200 });
      }),
    );

    let latest: LiveBadgeUpdate | null = null;
    const ctrl = createLiveBadgeController({
      onUpdate: (u) => {
        latest = u;
      },
    });
    await ctrl.refreshAll();
    expect(latest).toMatchObject({
      bpPendingCount: 2,
      sslAbCount: 1,
      certInstalled: false,
      mcpActive: true,
      upstreamStatus: 'degraded',
      sysproxyDrift: true,
      sysproxyExternal: true,
    });
    expect(execSpy).toHaveBeenCalledTimes(1);
    ctrl.stop();
  });
});
