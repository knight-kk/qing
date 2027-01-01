import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clampToViewport,
  closeAllOverlays,
  closeOverlay,
  closeTopOverlay,
  getOverlayStack,
  getTopOverlay,
  hasOpenModal,
  hasOpenOverlays,
  isInSafeTriangle,
  isOverlayOpen,
  placeAnchored,
  registerOverlay,
  resetOverlayStackForTest,
  unregisterOverlay,
  type OverlayCloseReason,
} from './overlay-stack';

interface FakeListenerEntry {
  fn: EventListenerOrEventListenerObject;
  capture: boolean;
}

class FakeClassList {
  private set = new Set<string>();
  add(...names: string[]): void {
    names.forEach((n) => this.set.add(n));
  }
  remove(...names: string[]): void {
    names.forEach((n) => this.set.delete(n));
  }
  contains(name: string): boolean {
    return this.set.has(name);
  }
}

class FakeElement {
  id = '';
  hidden = false;
  isConnected = true;
  classList = new FakeClassList();
  style: Record<string, string> = {};
  children: FakeElement[] = [];
  tabIndex = 0;
  focusCalls = 0;

  constructor(id = '') {
    this.id = id;
  }

  contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }

  focus(): void {
    this.focusCalls++;
    if (fakeEnv) fakeEnv.doc.activeElement = this;
  }
}

const asEl = (el: FakeElement): Element => el as unknown as Element;

interface FakeEvent {
  type: string;
  key?: string;
  keyCode?: number;
  isComposing?: boolean;
  defaultPrevented: boolean;
  target: unknown;
  button?: number;
  composedPath: () => unknown[];
  preventDefault: () => void;
  stopPropagation: () => void;
  stopImmediatePropagation: () => void;
}

class FakeEventTarget {
  private listeners = new Map<string, FakeListenerEntry[]>();

  addEventListener(
    type: string,
    fn: EventListenerOrEventListenerObject,
    opts?: boolean | AddEventListenerOptions,
  ): void {
    const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
    const list = this.listeners.get(type) ?? [];
    list.push({ fn, capture });
    this.listeners.set(type, list);
  }

  removeEventListener(
    type: string,
    fn: EventListenerOrEventListenerObject,
    opts?: boolean | EventListenerOptions,
  ): void {
    const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
    const list = this.listeners.get(type);
    if (!list) return;
    this.listeners.set(
      type,
      list.filter((e) => !(e.fn === fn && e.capture === capture)),
    );
  }

  dispatch(init: Partial<FakeEvent> & { type: string }): FakeEvent {
    let stoppedImmediate = false;
    const ev: FakeEvent = {
      type: init.type,
      key: init.key,
      keyCode: init.keyCode,
      isComposing: init.isComposing ?? false,
      defaultPrevented: init.defaultPrevented ?? false,
      target: init.target ?? null,
      button: init.button ?? 0,
      composedPath: init.composedPath ?? (() => (init.target ? [init.target] : [])),
      preventDefault: () => {
        ev.defaultPrevented = true;
      },
      stopPropagation: () => {},
      stopImmediatePropagation: () => {
        stoppedImmediate = true;
      },
    };
    const list = this.listeners.get(init.type) ?? [];
    // Capture first, then bubble
    const ordered = [...list.filter((e) => e.capture), ...list.filter((e) => !e.capture)];
    for (const entry of ordered) {
      if (stoppedImmediate) break;
      if (typeof entry.fn === 'function') {
        entry.fn(ev as unknown as Event);
      } else {
        entry.fn.handleEvent(ev as unknown as Event);
      }
    }
    return ev;
  }
}

let fakeEnv: {
  doc: FakeEventTarget & {
    body: FakeElement;
    activeElement: FakeElement | null;
    getElementById: (id: string) => FakeElement | null;
  };
  win: FakeEventTarget & { innerWidth: number; innerHeight: number };
  elementsById: Map<string, FakeElement>;
} | null = null;

function installFakeDom(): void {
  const elementsById = new Map<string, FakeElement>();
  const body = new FakeElement('body');
  const doc = Object.assign(new FakeEventTarget(), {
    body,
    activeElement: null as FakeElement | null,
    getElementById: (id: string) => elementsById.get(id) ?? null,
  });
  const win = Object.assign(new FakeEventTarget(), {
    innerWidth: 1280,
    innerHeight: 800,
  });
  fakeEnv = { doc, win, elementsById };
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', win);
  vi.stubGlobal('HTMLElement', FakeElement);
}

describe('overlay-stack', () => {
  beforeEach(() => {
    installFakeDom();
    resetOverlayStackForTest();
  });

  afterEach(() => {
    resetOverlayStackForTest();
    vi.unstubAllGlobals();
    fakeEnv = null;
  });

  it('allocates monotonic z-index values tiered by overlay kind', () => {
    const pop = registerOverlay({ id: 'pop-1', kind: 'popover', close: () => {} });
    const menu1 = registerOverlay({ id: 'menu-1', kind: 'menu', close: () => {} });
    const menu2 = registerOverlay({ id: 'menu-2', kind: 'menu', close: () => {} });
    const modal = registerOverlay({ id: 'modal-1', kind: 'modal', close: () => {} });
    const sub = registerOverlay({ id: 'sub-1', kind: 'sub-modal', close: () => {} });
    const cfm = registerOverlay({ id: 'cfm-1', kind: 'confirm', close: () => {} });

    expect(pop.zIndex).toBeLessThan(menu1.zIndex);
    expect(menu1.zIndex).toBeLessThan(menu2.zIndex);
    expect(menu2.zIndex).toBeLessThan(modal.zIndex);
    expect(modal.zIndex).toBeLessThan(sub.zIndex);
    expect(sub.zIndex).toBeLessThan(cfm.zIndex);
    expect(cfm.zIndex).toBeLessThan(99999);
    expect(hasOpenOverlays()).toBe(true);
    expect(hasOpenModal()).toBe(true);
    expect(getTopOverlay()?.id).toBe('cfm-1');
    expect(getOverlayStack().map((e) => e.id)).toEqual([
      'pop-1',
      'menu-1',
      'menu-2',
      'modal-1',
      'sub-1',
      'cfm-1',
    ]);

    // Opening a popover/menu while a modal is open raises it above the modal (still below confirm)
    const popOverModal = registerOverlay({ id: 'pop-over-modal', kind: 'popover', close: () => {} });
    expect(popOverModal.zIndex).toBeGreaterThan(sub.zIndex);
    expect(popOverModal.zIndex).toBeLessThan(99999);
  });

  it('handles Esc in LIFO order by priority and sequence', () => {
    const closed: Array<{ id: string; reason: OverlayCloseReason }> = [];
    registerOverlay({
      id: 'm1',
      kind: 'modal',
      close: (r) => {
        closed.push({ id: 'm1', reason: r });
        unregisterOverlay('m1');
      },
    });
    registerOverlay({
      id: 'pop1',
      kind: 'popover',
      close: (r) => {
        closed.push({ id: 'pop1', reason: r });
        unregisterOverlay('pop1');
      },
    });
    registerOverlay({
      id: 'cfm1',
      kind: 'confirm',
      close: (r) => {
        closed.push({ id: 'cfm1', reason: r });
        unregisterOverlay('cfm1');
      },
    });

    // Confirm has priority 100 > modal (70) > popover (50)
    const ev1 = fakeEnv!.doc.dispatch({ type: 'keydown', key: 'Escape' });
    expect(ev1.defaultPrevented).toBe(true);
    expect(closed[0]).toEqual({ id: 'cfm1', reason: 'escape' });

    // Modal (70) > popover (50)
    const ev2 = fakeEnv!.doc.dispatch({ type: 'keydown', key: 'Escape' });
    expect(ev2.defaultPrevented).toBe(true);
    expect(closed[1]).toEqual({ id: 'm1', reason: 'escape' });

    const ev3 = fakeEnv!.doc.dispatch({ type: 'keydown', key: 'Escape' });
    expect(ev3.defaultPrevented).toBe(true);
    expect(closed[2]).toEqual({ id: 'pop1', reason: 'escape' });

    expect(hasOpenOverlays()).toBe(false);
  });

  it('respects #rcTip when visible and does not close overlays on Esc', () => {
    const tip = new FakeElement('rcTip');
    tip.hidden = false;
    tip.classList.add('show');
    fakeEnv!.elementsById.set('rcTip', tip);

    const onClose = vi.fn();
    registerOverlay({ id: 'm1', kind: 'modal', close: onClose });

    const ev = fakeEnv!.doc.dispatch({ type: 'keydown', key: 'Escape' });
    expect(ev.defaultPrevented).toBe(false);
    expect(onClose).not.toHaveBeenCalled();

    // Once #rcTip hides, Esc closes the modal
    tip.classList.remove('show');
    const ev2 = fakeEnv!.doc.dispatch({ type: 'keydown', key: 'Escape' });
    expect(ev2.defaultPrevented).toBe(true);
    expect(onClose).toHaveBeenCalledWith('escape');
  });

  it('ignores IME composing Escape events', () => {
    const onClose = vi.fn();
    registerOverlay({ id: 'm1', kind: 'modal', close: onClose });
    fakeEnv!.doc.dispatch({ type: 'keydown', key: 'Escape', isComposing: true });
    fakeEnv!.doc.dispatch({ type: 'keydown', key: 'Escape', keyCode: 229 });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('routes outside-click to close only layers above the clicked overlay', () => {
    const modalEl = new FakeElement('modal');
    const popEl = new FakeElement('pop');
    const outsideEl = new FakeElement('outside');
    const closeModal = vi.fn(() => unregisterOverlay('m1'));
    const closePop = vi.fn(() => unregisterOverlay('p1'));

    registerOverlay({
      id: 'm1',
      kind: 'modal',
      getElements: () => [asEl(modalEl)],
      closeOnOutside: true,
      close: closeModal,
    });
    registerOverlay({
      id: 'p1',
      kind: 'popover',
      getElements: () => [asEl(popEl)],
      closeOnOutside: true,
      close: closePop,
    });

    // Click inside modal closes popover above it, keeps modal open
    fakeEnv!.doc.dispatch({ type: 'pointerdown', target: modalEl });
    expect(closePop).toHaveBeenCalledWith('above');
    expect(closeModal).not.toHaveBeenCalled();

    // Click outside closes modal
    fakeEnv!.doc.dispatch({ type: 'pointerdown', target: outsideEl });
    expect(closeModal).toHaveBeenCalledWith('outside');
  });

  it('does not close when clicking anchor unless triggerCloses is true', () => {
    const anchor = new FakeElement('btn');
    const popEl = new FakeElement('pop');
    const closePop = vi.fn(() => unregisterOverlay('p1'));
    registerOverlay({
      id: 'p1',
      kind: 'popover',
      getElements: () => [asEl(popEl)],
      getAnchors: () => [asEl(anchor)],
      closeOnOutside: true,
      close: closePop,
    });
    fakeEnv!.doc.dispatch({ type: 'pointerdown', target: anchor });
    expect(closePop).not.toHaveBeenCalled();

    unregisterOverlay('p1');
    const closeMenu = vi.fn(() => unregisterOverlay('menu1'));
    registerOverlay({
      id: 'menu1',
      kind: 'menu',
      getElements: () => [asEl(popEl)],
      getAnchors: () => [asEl(anchor)],
      closeOnOutside: true,
      triggerCloses: true,
      close: closeMenu,
    });
    fakeEnv!.doc.dispatch({ type: 'pointerdown', target: anchor });
    expect(closeMenu).toHaveBeenCalledWith('outside');
  });

  it('blocks outside-click fallthrough when a modal has closeOnOutside: false', () => {
    const backdrop = new FakeElement('backdrop');
    const closeLower = vi.fn();
    const closeUpper = vi.fn();
    registerOverlay({ id: 'lower', kind: 'popover', closeOnOutside: true, close: closeLower });
    registerOverlay({ id: 'upper', kind: 'confirm', closeOnOutside: false, close: closeUpper });

    fakeEnv!.doc.dispatch({ type: 'pointerdown', target: backdrop });
    expect(closeUpper).not.toHaveBeenCalled();
    expect(closeLower).not.toHaveBeenCalled();
  });

  it('dismisses on user scroll outside overlay and on resize', () => {
    const popEl = new FakeElement('pop');
    const innerEl = new FakeElement('inner');
    popEl.children.push(innerEl);
    const scroller = new FakeElement('scroller');
    const closePop = vi.fn(() => unregisterOverlay('p1'));

    registerOverlay({
      id: 'p1',
      kind: 'popover',
      getElements: () => [asEl(popEl)],
      closeOnScroll: true,
      closeOnResize: true,
      close: closePop,
    });

    // Programmatic scroll without wheel/touch/key does not dismiss
    fakeEnv!.doc.dispatch({ type: 'scroll', target: scroller });
    expect(closePop).not.toHaveBeenCalled();

    // User wheel inside overlay does not dismiss
    fakeEnv!.doc.dispatch({ type: 'wheel', target: innerEl });
    fakeEnv!.doc.dispatch({ type: 'scroll', target: innerEl });
    expect(closePop).not.toHaveBeenCalled();

    // User wheel outside overlay + scroll dismisses
    fakeEnv!.doc.dispatch({ type: 'wheel', target: scroller });
    fakeEnv!.doc.dispatch({ type: 'scroll', target: scroller });
    expect(closePop).toHaveBeenCalledWith('scroll');

    // Resize dismiss
    const closeMenu = vi.fn(() => unregisterOverlay('m1'));
    registerOverlay({
      id: 'm1',
      kind: 'menu',
      closeOnResize: true,
      close: closeMenu,
    });
    fakeEnv!.win.dispatch({ type: 'resize' });
    expect(closeMenu).toHaveBeenCalledWith('resize');
  });

  it('locks and restores body scroll only across nested lockScroll overlays', () => {
    fakeEnv!.doc.body.style.overflow = 'auto';
    registerOverlay({ id: 'm1', kind: 'modal', lockScroll: true, close: () => {} });
    expect(fakeEnv!.doc.body.style.overflow).toBe('hidden');

    registerOverlay({ id: 'm2', kind: 'sub-modal', lockScroll: true, close: () => {} });
    expect(fakeEnv!.doc.body.style.overflow).toBe('hidden');

    unregisterOverlay('m2');
    expect(fakeEnv!.doc.body.style.overflow).toBe('hidden');

    unregisterOverlay('m1');
    expect(fakeEnv!.doc.body.style.overflow).toBe('auto');
  });

  it('restores focus to the opener element when a modal closes', () => {
    const opener = new FakeElement('opener');
    fakeEnv!.doc.activeElement = opener;

    registerOverlay({ id: 'm1', kind: 'modal', restoreFocus: true, close: () => {} });
    // Simulate focus moving inside modal
    fakeEnv!.doc.activeElement = new FakeElement('inside');

    unregisterOverlay('m1');
    expect(opener.focusCalls).toBe(1);
    expect(fakeEnv!.doc.activeElement).toBe(opener);
  });

  it('supports closeOverlay, closeTopOverlay, closeAllOverlays, and isOverlayOpen', () => {
    const log: string[] = [];
    registerOverlay({
      id: 'a',
      kind: 'popover',
      close: (r) => {
        log.push(`a:${r}`);
        unregisterOverlay('a');
      },
    });
    registerOverlay({
      id: 'b',
      kind: 'menu',
      close: (r) => {
        log.push(`b:${r}`);
        unregisterOverlay('b');
      },
    });
    registerOverlay({
      id: 'c',
      kind: 'modal',
      close: (r) => {
        log.push(`c:${r}`);
        unregisterOverlay('c');
      },
    });

    expect(isOverlayOpen('b')).toBe(true);
    expect(closeOverlay('b', 'api')).toBe(true);
    expect(isOverlayOpen('b')).toBe(false);
    expect(closeTopOverlay('api')).toBe(true);
    expect(closeAllOverlays('api')).toBe(true);
    expect(log).toEqual(['b:api', 'c:api', 'a:api']);
    expect(closeTopOverlay('api')).toBe(false);
  });

  it('respects onEscape returning false to skip closing', () => {
    const onClose = vi.fn();
    registerOverlay({
      id: 'sticky',
      kind: 'modal',
      onEscape: () => false,
      close: onClose,
    });
    const ev = fakeEnv!.doc.dispatch({ type: 'keydown', key: 'Escape' });
    expect(ev.defaultPrevented).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('viewport geometry helpers', () => {
  it('clamps floating surfaces inside viewport padding', () => {
    expect(clampToViewport(100, 120, 200, 150, 1000, 800, 8)).toEqual({ x: 100, y: 120 });
    expect(clampToViewport(950, 750, 200, 150, 1000, 800, 8)).toEqual({ x: 792, y: 642 });
    expect(clampToViewport(-50, -20, 200, 150, 1000, 800, 8)).toEqual({ x: 8, y: 8 });
  });

  it('flips anchored popover upward when below space is insufficient', () => {
    const anchor = { left: 100, top: 720, right: 200, bottom: 750, width: 100, height: 30 };
    const placed = placeAnchored(anchor, 220, 180, 1000, 800, {
      placement: 'bottom-start',
      offset: 6,
      pad: 8,
    });
    expect(placed.placement.startsWith('top')).toBe(true);
    expect(placed.y).toBe(720 - 6 - 180);
    expect(placed.x).toBe(100);
  });

  it('clamps anchored popover horizontally inside right edge', () => {
    const anchor = { left: 900, top: 100, right: 980, bottom: 130, width: 80, height: 30 };
    const placed = placeAnchored(anchor, 240, 120, 1000, 800, {
      placement: 'bottom-start',
      offset: 6,
      pad: 8,
    });
    expect(placed.x).toBe(1000 - 240 - 8);
    expect(placed.y).toBe(136);
  });

  it('detects points inside the submenu safe triangle', () => {
    const item = { left: 100, top: 100, right: 260, bottom: 128 };
    const sub = { left: 264, top: 60, right: 440, bottom: 260 };
    expect(isInSafeTriangle(item, sub, 262, 180)).toBe(true);
    expect(isInSafeTriangle(item, sub, 50, 10)).toBe(false);
  });
});
