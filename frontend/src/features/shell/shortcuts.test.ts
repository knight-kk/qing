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
      },
      configurable: true,
      writable: true,
    });
  }
});

import {
  QPLAT,
  SC_MAP_KEY,
  SHORTCUT_CATEGORIES,
  SHORTCUT_ENTRIES,
  bindEquals,
  createShortcutRegistry,
  eventToKey,
  formatBind,
  formatBindPlain,
  normKeyName,
  setPlatformOS,
  toWireBinding,
} from './shortcuts';

function memStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

afterEach(() => {
  setPlatformOS('windows');
});

describe('shortcuts registry (QSC + QPLAT)', () => {
  it('defines 5 categories (+ all) and 70+ unique shortcut entries', () => {
    expect(SHORTCUT_CATEGORIES.map((c) => c.id)).toEqual([
      'all',
      'general',
      'file',
      'debug',
      'flow',
      'highlight',
    ]);
    expect(SHORTCUT_ENTRIES.length).toBeGreaterThanOrEqual(70);
    const ids = SHORTCUT_ENTRIES.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('normalizes keys and shifted aliases cleanly', () => {
    expect(normKeyName(' ')).toBe('Space');
    expect(normKeyName('f11')).toBe('F11');
    expect(normKeyName('Esc')).toBe('Escape');
    expect(normKeyName('Del')).toBe('Delete');
    expect(eventToKey({ key: 'P', shiftKey: true, code: 'KeyP' })).toBe('p');
    expect(eventToKey({ key: '{', shiftKey: true })).toBe('[');
    expect(eventToKey({ key: 'Control' })).toBe('');
  });

  it('formats shortcuts for Windows/Linux and macOS', () => {
    setPlatformOS('windows');
    expect(formatBindPlain({ ctrl: true, shift: true, alt: false, meta: false, key: 'p' })).toBe(
      'Ctrl+Shift+P',
    );
    expect(QPLAT.isDeleteKey({ key: 'Delete' })).toBe(true);
    expect(QPLAT.isDeleteKey({ key: 'Backspace' })).toBe(false);

    setPlatformOS('darwin');
    expect(formatBind({ ctrl: true, shift: true, alt: false, meta: false, key: 'p' })).toBe(
      '⇧\u2009⌘\u2009P',
    );
    expect(formatBind({ ctrl: true, shift: false, alt: false, meta: false, key: 'c', rawCtrl: true })).toBe(
      '⌃\u2009C',
    );
    expect(QPLAT.isDeleteKey({ key: 'Backspace' })).toBe(true);
    expect(QPLAT.formatShortcut('Ctrl+Shift+P')).toBe('⇧\u2009⌘\u2009P');
    expect(QPLAT.formatShortcut('Ctrl+Delete')).toBe('⌘\u2009⌫');
  });

  it('matches Cmd or Ctrl on macOS for Ctrl-based default bindings', () => {
    const reg = createShortcutRegistry({ storage: memStorage(), pushServer: () => {} });
    setPlatformOS('darwin');
    expect(
      reg.matchesId('tools.palette', { key: 'P', code: 'KeyP', metaKey: true, shiftKey: true }),
    ).toBe(true);
    expect(
      reg.matchesId('tools.palette', { key: 'P', code: 'KeyP', ctrlKey: true, shiftKey: true }),
    ).toBe(true);
    setPlatformOS('windows');
    expect(
      reg.matchesId('tools.palette', { key: 'P', code: 'KeyP', metaKey: true, shiftKey: true }),
    ).toBe(false);
    expect(
      reg.matchesId('tools.palette', { key: 'P', code: 'KeyP', ctrlKey: true, shiftKey: true }),
    ).toBe(true);
  });

  it('detects conflicts and supports clearIds + resetOne + resetAll', () => {
    const store = memStorage();
    const reg = createShortcutRegistry({ storage: store, pushServer: () => {} });
    // Assign tools.palette shortcut (Ctrl+Shift+P) to app.settings -> conflict
    reg.setBinding('app.settings', { ctrl: true, shift: true, alt: false, meta: false, key: 'p' });
    const conflicts = reg.computeConflicts();
    expect(conflicts['app.settings']).toContain('tools.palette');
    expect(conflicts['tools.palette']).toContain('app.settings');

    // Re-assign with clearIds unbinds the conflicting entry
    reg.setBinding(
      'app.settings',
      { ctrl: true, shift: true, alt: false, meta: false, key: 'p' },
      { clearIds: ['tools.palette'] },
    );
    expect(reg.isUnbound('tools.palette')).toBe(true);
    expect(reg.computeConflicts()['app.settings']).toBeUndefined();

    // Persisted in qing.shortcuts.v2
    const saved = JSON.parse(store.map.get(SC_MAP_KEY) || '{}');
    expect(saved.bindings['app.settings'].key).toBe('p');

    reg.resetOne('tools.palette');
    expect(reg.isUnbound('tools.palette')).toBe(false);

    reg.resetAll();
    expect(reg.isModified('app.settings')).toBe(false);
    expect(reg.getHlMod()).toBe('alt');
  });

  it('switches highlight modifier between alt and ctrl and strips rawCtrl for wire payload', () => {
    const reg = createShortcutRegistry({ storage: memStorage(), pushServer: () => {} });
    reg.setHlMod('ctrl');
    expect(reg.getHlMod()).toBe('ctrl');
    const red = reg.effectiveBind('hl.red');
    expect(red?.ctrl).toBe(true);
    expect(red?.alt).toBe(false);

    const wire = toWireBinding({ ctrl: true, shift: false, alt: false, meta: false, key: 'x', rawCtrl: true });
    expect('rawCtrl' in wire).toBe(false);
    expect(bindEquals(wire, { ctrl: true, shift: false, alt: false, meta: false, key: 'x' })).toBe(true);
  });

  it('respects input and dialog guards when matching keyboard events', () => {
    const reg = createShortcutRegistry({ storage: memStorage(), pushServer: () => {} });
    // Regular shortcut blocked in input
    expect(
      reg.matchEvent({ key: 'g', code: 'KeyG', ctrlKey: true, target: { tagName: 'INPUT' } }),
    ).toBeNull();
    // F11 Zen allowed in input and dialog
    expect(
      reg.matchEvent(
        { key: 'F11', target: { tagName: 'INPUT' } },
        { inDialog: true },
      )?.id,
    ).toBe('view.zen');
  });

  it('pushes updates to server after markServerReady / applyFromServer', async () => {
    vi.useFakeTimers();
    const push = vi.fn();
    const store = memStorage();
    const reg = createShortcutRegistry({ storage: store, pushServer: push });
    reg.applyFromServer({ hlMod: 'ctrl', bindings: {} });
    expect(reg.getHlMod()).toBe('ctrl');

    reg.setBinding('app.settings', { ctrl: true, shift: false, alt: true, meta: false, key: 's' });
    vi.advanceTimersByTime(300);
    expect(push).toHaveBeenCalledTimes(1);
    expect(push.mock.calls[0][0].bindings['app.settings'].key).toBe('s');
    vi.useRealTimers();
  });
});
