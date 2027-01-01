// ============================================================
// Unified Overlay Stack (M1-Parity #18 Phase 1)
//
// Centralizes overlay lifecycle for ModalShell, ContextMenu, Popover,
// ConfirmDialog, NameDialog, and KvOverlay:
// - Tiered monotonic z-index allocation (below #rcTip = --z-max = 99999)
// - LIFO Escape handling respecting #rcTip and IME composition
// - Outside-click routing (including anchor exemption / triggerCloses)
// - User-scroll & resize dismiss hooks (ignores programmatic scrolls)
// - Modal body scroll-lock reference counting & opener focus restoration
// - Pure viewport clamping, anchored flip/clamp placement, and submenu safe-triangle helpers
// ============================================================

export type OverlayKind = 'popover' | 'menu' | 'modal' | 'sub-modal' | 'confirm';

export type OverlayCloseReason =
  | 'escape'
  | 'outside'
  | 'above'
  | 'scroll'
  | 'resize'
  | 'backdrop'
  | 'api';

export type PopoverPlacement =
  | 'bottom-start'
  | 'bottom-end'
  | 'bottom-center'
  | 'top-start'
  | 'top-end'
  | 'top-center'
  | 'right-start'
  | 'left-start';

export interface RectLike {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width?: number;
  height?: number;
}

export interface AnchorPlacementOptions {
  placement?: PopoverPlacement;
  offset?: number;
  pad?: number;
}

export interface AnchorPlacementResult {
  x: number;
  y: number;
  placement: PopoverPlacement;
}

export interface OverlayEntry {
  id: string;
  kind: OverlayKind;
  /** Returns DOM nodes considered inside this overlay */
  getElements?: () => Array<Element | null | undefined>;
  /** Returns trigger/anchor DOM nodes exempt from outside-click unless triggerCloses is true */
  getAnchors?: () => Array<Element | null | undefined>;
  /** If true, clicking the anchor closes the overlay (context menu convention) */
  triggerCloses?: boolean;
  /** Close when pointerdown occurs outside (default false for modals/confirm, true for menu/popover) */
  closeOnOutside?: boolean;
  /** Close when user scrolls outside the overlay */
  closeOnScroll?: boolean;
  /** Close when window resizes */
  closeOnResize?: boolean;
  /** Optional resize callback (used when closeOnResize is false to reposition) */
  onResize?: () => void;
  /** Swallow the next click/contextmenu event after closing on outside pointerdown */
  swallowOutsideClick?: boolean;
  /** Lock document.body scroll while this overlay is open */
  lockScroll?: boolean;
  /** Restore focus to previously focused element on unregister */
  restoreFocus?: boolean;
  /** Override Esc priority (defaults: confirm=100, sub-modal=80, modal=70, menu=60, popover=50) */
  escPriority?: number;
  /** Custom Escape handler; return false to let lower overlays handle Escape */
  onEscape?: (event: KeyboardEvent) => boolean | void;
  /** Close callback invoked by stack routing */
  close: (reason: OverlayCloseReason) => void;
}

export interface OverlayHandle {
  id: string;
  zIndex: number;
  unregister: () => void;
}

export interface OverlaySnapshot {
  id: string;
  kind: OverlayKind;
  zIndex: number;
  priority: number;
  seq: number;
}

const BASE_Z: Record<OverlayKind, number> = {
  popover: 8500, // --z-pop
  menu: 9000, // --z-menu-top
  modal: 10050, // --z-modal-top
  'sub-modal': 10060, // --z-modal-top + 10
  confirm: 10070, // --z-modal-top + 20 (always above modals/sub-modals; below #rcTip = 99999)
};

const MAX_Z_CEILING: Record<OverlayKind, number> = {
  popover: 8998,
  menu: 10048,
  modal: 10058,
  'sub-modal': 10068,
  confirm: 99990,
};

const DEFAULT_PRIORITY: Record<OverlayKind, number> = {
  popover: 50,
  menu: 60,
  modal: 70,
  'sub-modal': 80,
  confirm: 100,
};

const USER_SCROLL_WINDOW_MS = 160;
const SCROLL_KEYS = new Set(['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', ' ']);

interface InternalOverlay {
  entry: OverlayEntry;
  zIndex: number;
  priority: number;
  seq: number;
  opener: HTMLElement | null;
}

const stack: InternalOverlay[] = [];
let seqCounter = 0;
let listenersBound = false;
let userScrollUntil = 0;
let wheelInOverlayUntil = 0;
let scrollLockCount = 0;
let savedBodyOverflow = '';
let swallowClickOnce = false;
let swallowCtxUntil = 0;
let swallowTimer: ReturnType<typeof setTimeout> | null = null;

const tierCursor: Record<OverlayKind, number> = {
  popover: BASE_Z.popover,
  menu: BASE_Z.menu,
  modal: BASE_Z.modal,
  'sub-modal': BASE_Z['sub-modal'],
  confirm: BASE_Z.confirm,
};

function isTypingTarget(el: EventTarget | null): boolean {
  if (!el || typeof el !== 'object') return false;
  const node = el as { tagName?: string; isContentEditable?: boolean };
  const tag = node.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(node.isContentEditable);
}

function allocateZ(kind: OverlayKind): number {
  const highestSame = stack
    .filter((o) => o.entry.kind === kind)
    .reduce((max, o) => (o.zIndex > max ? o.zIndex : max), BASE_Z[kind] - 2);
  let floor = BASE_Z[kind];
  // When a popover or menu is opened while a modal/sub-modal is already open,
  // place it above that modal so it is never hidden behind the backdrop.
  if (kind === 'popover' || kind === 'menu') {
    const highestModal = stack
      .filter((o) => o.entry.kind === 'modal' || o.entry.kind === 'sub-modal')
      .reduce((max, o) => (o.zIndex > max ? o.zIndex : max), -1);
    if (highestModal >= 0) {
      floor = Math.max(floor, highestModal + 2);
    }
  } else if (kind === 'confirm') {
    const highestOther = stack
      .filter((o) => o.entry.kind !== 'confirm')
      .reduce((max, o) => (o.zIndex > max ? o.zIndex : max), -1);
    if (highestOther >= 0) {
      floor = Math.max(floor, highestOther + 2);
    }
  }
  const ceiling = kind === 'popover' || kind === 'menu' ? Math.max(MAX_Z_CEILING[kind], floor) : MAX_Z_CEILING[kind];
  let next = Math.max(highestSame + 2, tierCursor[kind], floor);
  if (next > ceiling) {
    next = Math.min(highestSame + 2, ceiling);
  }
  // Keep popover/menu strictly below #rcTip and confirm ceiling
  next = Math.min(next, 99990);
  if (kind === 'confirm' || next <= MAX_Z_CEILING[kind]) {
    tierCursor[kind] = Math.min(next + 2, MAX_Z_CEILING[kind]);
  }
  return next;
}

function recomputeTierCursor(kind: OverlayKind): void {
  const highest = stack
    .filter((o) => o.entry.kind === kind)
    .reduce((max, o) => (o.zIndex > max ? o.zIndex : max), BASE_Z[kind] - 2);
  tierCursor[kind] = highest + 2;
}

function getEventPath(ev: Event): EventTarget[] {
  try {
    if (typeof ev.composedPath === 'function') return ev.composedPath();
  } catch {
    /* ignore */
  }
  return ev.target ? [ev.target] : [];
}

function hitElements(
  list: Array<Element | null | undefined> | undefined,
  target: EventTarget | null,
  path: EventTarget[],
): boolean {
  if (!list || list.length === 0) return false;
  for (const el of list) {
    if (!el) continue;
    if (path.includes(el)) return true;
    if (el === target) return true;
    if (typeof el.contains === 'function' && target && el.contains(target as Node)) return true;
  }
  return false;
}

function hitOverlay(item: InternalOverlay, target: EventTarget | null, path: EventTarget[]): boolean {
  return hitElements(item.entry.getElements?.(), target, path);
}

function hitOverlayOrAnchor(item: InternalOverlay, target: EventTarget | null, path: EventTarget[]): boolean {
  if (hitOverlay(item, target, path)) return true;
  if (item.entry.triggerCloses) return false;
  return hitElements(item.entry.getAnchors?.(), target, path);
}

function inAnyOverlay(target: EventTarget | null, path: EventTarget[]): boolean {
  return stack.some((item) => hitOverlay(item, target, path));
}

export function isRcTipOpen(): boolean {
  if (typeof document === 'undefined') return false;
  const tip = document.getElementById('rcTip');
  if (!tip) return false;
  if ((tip as HTMLElement).hidden) return false;
  return tip.classList.contains('show');
}

function armSwallow(button: number): void {
  swallowClickOnce = true;
  swallowCtxUntil = button === 2 ? Date.now() + 700 : 0;
  if (swallowTimer) clearTimeout(swallowTimer);
  swallowTimer = setTimeout(() => {
    swallowTimer = null;
    swallowClickOnce = false;
  }, 700);
}

function onSwallow(ev: Event): void {
  const now = Date.now();
  if (ev.type === 'contextmenu') {
    if (now > swallowCtxUntil) return;
    swallowClickOnce = false;
  } else if (swallowClickOnce) {
    swallowClickOnce = false;
  } else {
    return;
  }
  ev.preventDefault();
  ev.stopPropagation();
  if (typeof ev.stopImmediatePropagation === 'function') ev.stopImmediatePropagation();
}

function onKeyDown(ev: Event): void {
  const e = ev as KeyboardEvent;
  if (stack.length === 0) return;

  // Record scroll-key intent for user-scroll dismiss tracking
  if (SCROLL_KEYS.has(e.key) && !isTypingTarget(e.target) && !e.isComposing && e.keyCode !== 229) {
    const path = getEventPath(e);
    if (!inAnyOverlay(e.target, path)) {
      userScrollUntil = Date.now() + USER_SCROLL_WINDOW_MS;
    }
  }

  if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229 || e.defaultPrevented) return;
  // Respect #rcTip: tooltip consumes Esc first before any overlay closes
  if (isRcTipOpen()) return;

  const candidates = [...stack].sort((a, b) => b.priority - a.priority || b.seq - a.seq);
  for (const item of candidates) {
    let handled = true;
    try {
      if (item.entry.onEscape) {
        const res = item.entry.onEscape(e);
        handled = res !== false;
      } else {
        item.entry.close('escape');
      }
    } catch {
      handled = true;
    }
    if (!handled) continue;
    e.preventDefault();
    if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
    return;
  }
}

function onPointerDown(ev: Event): void {
  if (stack.length === 0) return;
  const e = ev as PointerEvent;
  const path = getEventPath(e);
  // Traverse confirm dialogs first, then strictly LIFO by open sequence (most recently opened first)
  const ordered = [...stack].sort((a, b) => {
    const aCfm = a.entry.kind === 'confirm' ? 1 : 0;
    const bCfm = b.entry.kind === 'confirm' ? 1 : 0;
    if (aCfm !== bCfm) return bCfm - aCfm;
    return b.seq - a.seq;
  });
  for (let i = 0; i < ordered.length; i++) {
    const item = ordered[i];
    if (hitOverlayOrAnchor(item, e.target, path)) {
      // Close overlays strictly above this one that allow outside close
      const above = ordered.slice(0, i);
      for (const top of above) {
        if (top.entry.closeOnOutside !== false) {
          top.entry.close('above');
        }
      }
      return;
    }
    // If an overlay does not allow outside-click dismissal (e.g. confirm dialog or blocking modal),
    // stop routing so clicks on its backdrop never close lower overlays.
    if (item.entry.closeOnOutside === false) {
      return;
    }
  }
  const shouldSwallow = ordered.some((o) => o.entry.swallowOutsideClick || o.entry.triggerCloses);
  for (const item of ordered) {
    if (item.entry.closeOnOutside !== false) {
      item.entry.close('outside');
    }
  }
  if (shouldSwallow) armSwallow(e.button ?? 0);
}

function onWheel(ev: Event): void {
  if (stack.length === 0) return;
  const path = getEventPath(ev);
  if (inAnyOverlay(ev.target, path)) {
    wheelInOverlayUntil = Date.now() + 200;
    return;
  }
  wheelInOverlayUntil = 0;
  userScrollUntil = Date.now() + USER_SCROLL_WINDOW_MS;
}

function onTouchMove(ev: Event): void {
  if (stack.length === 0) return;
  const path = getEventPath(ev);
  if (inAnyOverlay(ev.target, path)) return;
  userScrollUntil = Date.now() + USER_SCROLL_WINDOW_MS;
}

function onScroll(ev: Event): void {
  if (stack.length === 0) return;
  const path = getEventPath(ev);
  if (inAnyOverlay(ev.target, path)) return;
  const now = Date.now();
  // Ignore wheel bleed-through immediately after scrolling inside an overlay
  if (now < wheelInOverlayUntil) return;
  // Ignore programmatic scroll (e.g. live table auto-scroll)
  if (now > userScrollUntil) return;
  const targets = [...stack].filter((item) => item.entry.closeOnScroll);
  for (const item of targets) {
    item.entry.close('scroll');
  }
}

function onResize(): void {
  if (stack.length === 0) return;
  const snapshot = [...stack];
  for (const item of snapshot) {
    if (item.entry.closeOnResize) {
      item.entry.close('resize');
    } else if (item.entry.onResize) {
      item.entry.onResize();
    }
  }
}

function bindListeners(): void {
  if (listenersBound || typeof document === 'undefined' || typeof window === 'undefined') return;
  listenersBound = true;
  document.addEventListener('keydown', onKeyDown, true);
  document.addEventListener('pointerdown', onPointerDown, true);
  document.addEventListener('click', onSwallow, true);
  document.addEventListener('contextmenu', onSwallow, true);
  document.addEventListener('wheel', onWheel, { capture: true, passive: true });
  document.addEventListener('touchmove', onTouchMove, { capture: true, passive: true });
  document.addEventListener('scroll', onScroll, true);
  window.addEventListener('resize', onResize);
}

function unbindListeners(): void {
  if (!listenersBound || typeof document === 'undefined' || typeof window === 'undefined') return;
  listenersBound = false;
  document.removeEventListener('keydown', onKeyDown, true);
  document.removeEventListener('pointerdown', onPointerDown, true);
  document.removeEventListener('click', onSwallow, true);
  document.removeEventListener('contextmenu', onSwallow, true);
  document.removeEventListener('wheel', onWheel, true);
  document.removeEventListener('touchmove', onTouchMove, true);
  document.removeEventListener('scroll', onScroll, true);
  window.removeEventListener('resize', onResize);
}

function acquireScrollLock(): void {
  if (typeof document === 'undefined' || !document.body) return;
  if (scrollLockCount === 0) {
    savedBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  }
  scrollLockCount++;
}

function releaseScrollLock(): void {
  if (typeof document === 'undefined' || !document.body) return;
  if (scrollLockCount <= 0) return;
  scrollLockCount--;
  if (scrollLockCount === 0) {
    document.body.style.overflow = savedBodyOverflow;
    savedBodyOverflow = '';
  }
}

function captureOpener(): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const active = document.activeElement;
  if (!active || typeof active !== 'object') return null;
  if (typeof HTMLElement !== 'undefined' && active instanceof HTMLElement) return active;
  return typeof (active as HTMLElement).focus === 'function' ? (active as HTMLElement) : null;
}

export function registerOverlay(entry: OverlayEntry): OverlayHandle {
  bindListeners();
  const existingIdx = stack.findIndex((o) => o.entry.id === entry.id);
  if (existingIdx >= 0) {
    unregisterOverlay(entry.id);
  }
  const zIndex = allocateZ(entry.kind);
  const priority = entry.escPriority ?? DEFAULT_PRIORITY[entry.kind];
  const opener = entry.restoreFocus ? captureOpener() : null;
  const internal: InternalOverlay = {
    entry,
    zIndex,
    priority,
    seq: ++seqCounter,
    opener,
  };
  stack.push(internal);
  if (entry.lockScroll) acquireScrollLock();

  return {
    id: entry.id,
    zIndex,
    unregister: () => unregisterOverlay(entry.id),
  };
}

export function unregisterOverlay(id: string): void {
  const idx = stack.findIndex((o) => o.entry.id === id);
  if (idx < 0) return;
  const [removed] = stack.splice(idx, 1);
  recomputeTierCursor(removed.entry.kind);
  if (removed.entry.lockScroll) releaseScrollLock();
  if (removed.entry.restoreFocus && removed.opener) {
    const opener = removed.opener;
    if (opener.isConnected && typeof opener.focus === 'function') {
      try {
        opener.focus({ preventScroll: true });
      } catch {
        try {
          opener.focus();
        } catch {
          /* ignore */
        }
      }
    }
  }
  if (stack.length === 0) {
    unbindListeners();
  }
}

export function hasOpenOverlays(): boolean {
  return stack.length > 0;
}

export function hasOpenModal(): boolean {
  return stack.some(
    (o) => o.entry.kind === 'modal' || o.entry.kind === 'sub-modal' || o.entry.kind === 'confirm',
  );
}

export function isOverlayOpen(id: string): boolean {
  return stack.some((o) => o.entry.id === id);
}

export function getTopOverlay(): OverlaySnapshot | null {
  if (stack.length === 0) return null;
  const top = [...stack].sort((a, b) => b.priority - a.priority || b.seq - a.seq)[0];
  return {
    id: top.entry.id,
    kind: top.entry.kind,
    zIndex: top.zIndex,
    priority: top.priority,
    seq: top.seq,
  };
}

export function getOverlayStack(): OverlaySnapshot[] {
  return stack.map((o) => ({
    id: o.entry.id,
    kind: o.entry.kind,
    zIndex: o.zIndex,
    priority: o.priority,
    seq: o.seq,
  }));
}

export function closeOverlay(id: string, reason: OverlayCloseReason = 'api'): boolean {
  const item = stack.find((o) => o.entry.id === id);
  if (!item) return false;
  item.entry.close(reason);
  return true;
}

export function closeTopOverlay(reason: OverlayCloseReason = 'api'): boolean {
  const top = getTopOverlay();
  if (!top) return false;
  return closeOverlay(top.id, reason);
}

export function closeAllOverlays(reason: OverlayCloseReason = 'api'): boolean {
  if (stack.length === 0) return false;
  const ordered = [...stack].sort((a, b) => b.priority - a.priority || b.seq - a.seq);
  for (const item of ordered) {
    item.entry.close(reason);
  }
  return true;
}

/** Test-only helper to clear all overlay state between unit tests */
export function resetOverlayStackForTest(): void {
  stack.length = 0;
  seqCounter = 0;
  scrollLockCount = 0;
  savedBodyOverflow = '';
  userScrollUntil = 0;
  wheelInOverlayUntil = 0;
  swallowClickOnce = false;
  swallowCtxUntil = 0;
  if (swallowTimer) {
    clearTimeout(swallowTimer);
    swallowTimer = null;
  }
  tierCursor.popover = BASE_Z.popover;
  tierCursor.menu = BASE_Z.menu;
  tierCursor.modal = BASE_Z.modal;
  tierCursor['sub-modal'] = BASE_Z['sub-modal'];
  tierCursor.confirm = BASE_Z.confirm;
  unbindListeners();
}

// ============================================================
// Pure Viewport Geometry & Submenu Safe-Triangle Helpers
// ============================================================

export function clampToViewport(
  x: number,
  y: number,
  width: number,
  height: number,
  vw: number,
  vh: number,
  pad = 8,
): { x: number; y: number } {
  const maxX = Math.max(pad, vw - width - pad);
  const maxY = Math.max(pad, vh - height - pad);
  return {
    x: Math.max(pad, Math.min(Math.round(x), maxX)),
    y: Math.max(pad, Math.min(Math.round(y), maxY)),
  };
}

export function placeAnchored(
  anchor: RectLike,
  popWidth: number,
  popHeight: number,
  vw: number,
  vh: number,
  opts: AnchorPlacementOptions = {},
): AnchorPlacementResult {
  const requested = opts.placement ?? 'bottom-start';
  const offset = opts.offset ?? 6;
  const pad = opts.pad ?? 8;
  const anchorW = anchor.width ?? anchor.right - anchor.left;
  const anchorH = anchor.height ?? anchor.bottom - anchor.top;

  let placement: PopoverPlacement = requested;
  const spaceBelow = vh - anchor.bottom - pad;
  const spaceAbove = anchor.top - pad;
  const spaceRight = vw - anchor.right - pad;
  const spaceLeft = anchor.left - pad;

  if (placement.startsWith('bottom') && popHeight + offset > spaceBelow && spaceAbove > spaceBelow) {
    placement = placement.replace('bottom', 'top') as PopoverPlacement;
  } else if (placement.startsWith('top') && popHeight + offset > spaceAbove && spaceBelow > spaceAbove) {
    placement = placement.replace('top', 'bottom') as PopoverPlacement;
  } else if (placement === 'right-start' && popWidth + offset > spaceRight && spaceLeft > spaceRight) {
    placement = 'left-start';
  } else if (placement === 'left-start' && popWidth + offset > spaceLeft && spaceRight > spaceLeft) {
    placement = 'right-start';
  }

  let rawX = anchor.left;
  let rawY = anchor.bottom + offset;

  if (placement.startsWith('top')) {
    rawY = anchor.top - offset - popHeight;
  } else if (placement.startsWith('bottom')) {
    rawY = anchor.bottom + offset;
  }

  if (placement.endsWith('-end')) {
    rawX = anchor.right - popWidth;
  } else if (placement.endsWith('-center')) {
    rawX = anchor.left + anchorW / 2 - popWidth / 2;
  } else if (placement.endsWith('-start') && (placement.startsWith('bottom') || placement.startsWith('top'))) {
    rawX = anchor.left;
  } else if (placement === 'right-start') {
    rawX = anchor.right + offset;
    rawY = anchor.top;
    if (popHeight > vh - pad * 2) rawY = pad;
    void anchorH;
  } else if (placement === 'left-start') {
    rawX = anchor.left - offset - popWidth;
    rawY = anchor.top;
    if (popHeight > vh - pad * 2) rawY = pad;
  }

  const clamped = clampToViewport(rawX, rawY, popWidth, popHeight, vw, vh, pad);
  return { x: clamped.x, y: clamped.y, placement };
}

function pointInPolygon(pts: Array<[number, number]>, x: number, y: number): boolean {
  let hit = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      hit = !hit;
    }
  }
  return hit;
}

/**
 * Ported from legacy subhover.js bridge polygon: returns true when pointer (x, y)
 * lies in the safe corridor between the parent menu item and its open submenu.
 */
export function isInSafeTriangle(itemRect: RectLike, subRect: RectLike, x: number, y: number): boolean {
  let poly: Array<[number, number]> | null = null;
  if (subRect.left >= itemRect.right - 4) {
    poly = [
      [itemRect.right, itemRect.top - 4],
      [itemRect.right, itemRect.bottom + 4],
      [subRect.left, subRect.bottom + 6],
      [subRect.left, subRect.top - 6],
    ];
  } else if (subRect.right <= itemRect.left + 4) {
    poly = [
      [itemRect.left, itemRect.top - 4],
      [itemRect.left, itemRect.bottom + 4],
      [subRect.right, subRect.bottom + 6],
      [subRect.right, subRect.top - 6],
    ];
  }
  if (!poly) return false;
  return pointInPolygon(poly, x, y);
}

/** Collect focusable elements within a container for modal Tab focus trapping */
export function getFocusableElements(container: Element | null | undefined): HTMLElement[] {
  if (!container || typeof container.querySelectorAll !== 'function') return [];
  const sel = [
    'button:not([disabled])',
    'a[href]',
    'input:not([disabled]):not([type="hidden"])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    '[tabindex]:not([tabindex="-1"])',
  ].join(',');
  return Array.from(container.querySelectorAll<HTMLElement>(sel)).filter((el) => {
    if (el.hidden) return false;
    if (el.getAttribute('aria-hidden') === 'true') return false;
    if (el.style?.display === 'none' || el.style?.visibility === 'hidden') return false;
    return true;
  });
}
