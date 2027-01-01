import { describe, expect, it, vi } from 'vitest';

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
});

import {
  CODEC_SUB,
  MENU_ACTIONS,
  MENU_GROUP_ORDER,
  buildMenuGroupItems,
  createDefaultMenuState,
  executeMenuAction,
  filterMenuActions,
  resolveCodecToolPage,
  resolveMenuActions,
  type MenuActionDispatcher,
} from './menu-actions';

describe('menu-actions', () => {
  it('exposes 46+ unique canonical menu actions across all 7 groups', () => {
    expect(MENU_GROUP_ORDER).toEqual(['file', 'tools', 'view', 'debug', 'proxy', 'cert', 'help']);
    expect(MENU_ACTIONS.length).toBeGreaterThanOrEqual(46);
    const ids = MENU_ACTIONS.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('defines all 7 codec groups matching legacy CODEC_SUB', () => {
    expect(Object.keys(CODEC_SUB)).toEqual([
      'decode',
      'encode',
      'hash',
      'hmac',
      'encrypt',
      'decrypt',
      'view',
    ]);
    expect(resolveCodecToolPage('decode', 'jwt')).toEqual({ id: 'jwt' });
    expect(resolveCodecToolPage('decode', 'qrcode')).toEqual({ id: 'qr', params: { mode: 'decode' } });
    expect(resolveCodecToolPage('encode', 'base64')).toEqual({ id: 'base64', params: { dir: 'encode' } });
    expect(resolveCodecToolPage('hash', 'sha256')).toEqual({ id: 'hash', params: { algo: 'sha256' } });
    expect(resolveCodecToolPage('encrypt', 'aes')).toEqual({ id: 'cipher', params: { dir: 'encrypt', algo: 'aes' } });
    expect(resolveCodecToolPage('view', 'json_fmt')).toEqual({ id: 'json', params: { act: 'fmt' } });
  });

  it('resolves checkable and disabled states accurately', () => {
    const state = {
      ...createDefaultMenuState(),
      zen: true,
      turbo: true,
      sysProxyOn: true,
      proxyType: 'socks5' as const,
      dnsCacheEnabled: false,
    };
    const resolved = resolveMenuActions(state);
    const byId = new Map(resolved.map((a) => [a.id, a]));
    expect(byId.get('view.toggleZen')?.checked).toBe(true);
    expect(byId.get('debug.turbo')?.checked).toBe(true);
    expect(byId.get('proxy.sysProxy')?.checked).toBe(true);
    expect(byId.get('proxy.type.socks5')?.checked).toBe(true);
    expect(byId.get('proxy.type.http')?.checked).toBe(false);
    expect(byId.get('debug.dnsCache.toggle')?.checked).toBe(false);
    expect(byId.get('view.devices')?.disabled).toBe(true);
    expect(byId.get('help.docs')?.disabled).toBe(true);
  });

  it('filters actions with fuzzy/substring matching', () => {
    const resolved = resolveMenuActions(createDefaultMenuState());
    const hits = filterMenuActions(resolved, 'socks5');
    expect(hits.some((a) => a.id === 'proxy.type.socks5')).toBe(true);
    const fuzzy = filterMenuActions(resolved, 'zrst');
    expect(fuzzy.some((a) => a.id === 'view.zoomReset')).toBe(true);
    expect(filterMenuActions(resolved, '').length).toBe(resolved.length);
  });

  it('dispatches macOS native bridge actions and codec/rule arguments', () => {
    const dispatcher: MenuActionDispatcher = {
      newRequest: vi.fn(),
      openCodec: vi.fn(),
      openToolPage: vi.fn(),
      ruleAction: vi.fn(),
      dnsCacheAction: vi.fn(),
      setProxyType: vi.fn(),
      exportCert: vi.fn(),
      openUpdateCheck: vi.fn(),
      openAbout: vi.fn(),
    };
    executeMenuAction('file.newWs', undefined, dispatcher);
    executeMenuAction('tools.codec', 'decode:jwt', dispatcher);
    executeMenuAction('tools.devtools', 'regex', dispatcher);
    executeMenuAction('debug.rule', 'rewrite|__toggle', dispatcher);
    executeMenuAction('debug.dnsCache', '__clear', dispatcher);
    executeMenuAction('proxy.type', 'socks5', dispatcher);
    executeMenuAction('cert.export', 'pem', dispatcher);
    executeMenuAction('help.checkUpdate', undefined, dispatcher);
    executeMenuAction('help.about', undefined, dispatcher);

    expect(dispatcher.newRequest).toHaveBeenCalledWith('ws');
    expect(dispatcher.openCodec).toHaveBeenCalledWith('decode', 'jwt');
    expect(dispatcher.openToolPage).toHaveBeenCalledWith('regex');
    expect(dispatcher.ruleAction).toHaveBeenCalledWith('rewrite', '__toggle');
    expect(dispatcher.dnsCacheAction).toHaveBeenCalledWith('__clear');
    expect(dispatcher.setProxyType).toHaveBeenCalledWith('socks5');
    expect(dispatcher.exportCert).toHaveBeenCalledWith('pem');
    expect(dispatcher.openUpdateCheck).toHaveBeenCalledTimes(1);
    expect(dispatcher.openAbout).toHaveBeenCalledTimes(1);
  });

  it('builds 7 non-empty Windows menu group item lists', () => {
    const state = {
      ...createDefaultMenuState(),
      recentFiles: [{ path: '/tmp/a.har', name: 'a.har', abs: true }],
    };
    for (const g of MENU_GROUP_ORDER) {
      const items = buildMenuGroupItems(g, state, {});
      expect(items.length).toBeGreaterThan(2);
    }
  });
});
