// ============================================================
// ContextMenu Types & Imperative Controller (M1-Parity #18 Phase 1)
//
// Keeps non-Svelte modules (.ts) decoupled from ContextMenu.svelte so any
// view/controller can call showContextMenu(x, y, items, opts) directly.
// ============================================================

import type { IconName } from './icon-names';

export type ContextMenuItemKind = 'item' | 'separator' | 'header';

export interface ContextMenuItemBase {
  id?: string;
  label?: string;
  /** Optional SVG sprite icon name (from icon-names.ts) */
  icon?: IconName;
  /** Optional shortcut hint rendered on the right (e.g. "Ctrl+C") */
  shortcut?: string;
  disabled?: boolean;
  hidden?: boolean;
  /** Danger/destructive styling */
  danger?: boolean;
  /** Hover tooltip via data-tip (never native title) */
  tip?: string;
  /** Checkmark state (menuitemcheckbox semantics) */
  checked?: boolean;
  /** Radio dot state (menuitemradio semantics) */
  radio?: boolean;
  /** Called when item is activated */
  action?: () => void | Promise<void>;
  /** Nested cascading submenu (static array or lazy factory) */
  submenu?: ContextMenuItem[] | (() => ContextMenuItem[]);
  /** Keep menu open after activation */
  keepOpen?: boolean;
  /** Optional data-testid attribute */
  testId?: string;
}

export interface ContextMenuSeparator {
  kind: 'separator';
  hidden?: boolean;
}

export interface ContextMenuHeader {
  kind: 'header';
  label: string;
  hidden?: boolean;
}

export type ContextMenuItem =
  | (ContextMenuItemBase & { kind?: 'item' })
  | ContextMenuSeparator
  | ContextMenuHeader;

export interface ContextMenuOptions {
  /** Optional overlay ID (defaults to 'qing-context-menu') */
  id?: string;
  /** Optional data-testid for the root menu panel */
  testId?: string;
  /** Accessible label for the root menu */
  ariaLabel?: string;
  /** Minimum menu panel width in px (default 180) */
  minWidth?: number;
  /** Maximum menu panel width in px (default 340) */
  maxWidth?: number;
  /** Hover delay before opening a submenu in ms (default 80) */
  submenuOpenDelayMs?: number;
  /** Grace delay before closing a submenu when pointer leaves in ms (default 260) */
  submenuCloseDelayMs?: number;
  /** Element to restore focus to when closed */
  restoreFocusTo?: HTMLElement | null;
  /** Clicking the original trigger closes menu without re-opening (default true) */
  triggerCloses?: boolean;
  /** Callback fired after the menu closes */
  onClose?: () => void;
}

export interface ContextMenuRequest {
  x: number;
  y: number;
  items: ContextMenuItem[];
  opts: ContextMenuOptions;
  seq: number;
}

type ContextMenuListener = (req: ContextMenuRequest | null) => void;

let currentRequest: ContextMenuRequest | null = null;
let requestSeq = 0;
const listeners = new Set<ContextMenuListener>();

function notify(): void {
  for (const fn of listeners) {
    fn(currentRequest);
  }
}

export function subscribeContextMenu(listener: ContextMenuListener): () => void {
  listeners.add(listener);
  listener(currentRequest);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Show the global singleton ContextMenu at viewport coordinates (x, y).
 * Requires `<DialogHost />` (or `<ContextMenu singleton />`) to be mounted.
 */
export function showContextMenu(
  x: number,
  y: number,
  items: ContextMenuItem[],
  opts: ContextMenuOptions = {},
): void {
  currentRequest = {
    x,
    y,
    items: items.filter((item) => !item.hidden),
    opts,
    seq: ++requestSeq,
  };
  notify();
}

export function closeContextMenu(): void {
  if (!currentRequest) return;
  const prev = currentRequest;
  currentRequest = null;
  notify();
  prev.opts.onClose?.();
}

export function isContextMenuOpen(): boolean {
  return currentRequest !== null;
}

export function isContextMenuActionItem(
  item: ContextMenuItem,
): item is ContextMenuItemBase & { kind?: 'item' } {
  return item.kind !== 'separator' && item.kind !== 'header';
}

export function hasSubmenu(item: ContextMenuItem): boolean {
  if (!isContextMenuActionItem(item)) return false;
  if (typeof item.submenu === 'function') return true;
  return Array.isArray(item.submenu) && item.submenu.some((sub) => !sub.hidden);
}

export function resolveSubmenuItems(item: ContextMenuItem): ContextMenuItem[] {
  if (!isContextMenuActionItem(item) || !item.submenu) return [];
  const raw = typeof item.submenu === 'function' ? item.submenu() : item.submenu;
  return raw.filter((sub) => !sub.hidden);
}
