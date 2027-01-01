<script module lang="ts">
  export {
    closeContextMenu,
    isContextMenuOpen,
    showContextMenu,
    type ContextMenuHeader,
    type ContextMenuItem,
    type ContextMenuItemBase,
    type ContextMenuOptions,
    type ContextMenuSeparator,
  } from './context-menu-types';
</script>

<script lang="ts">
  // ============================================================
  // Cascading ContextMenu Primitive (M1-Parity #18 Phase 1)
  //
  // Supports both:
  // - Global singleton host (<ContextMenu singleton /> inside DialogHost)
  // - Declarative controlled host (<ContextMenu bind:open {x} {y} {items} />)
  // Features:
  // - Multi-level cascading submenus with hover delay + safe-triangle corridor
  // - Icons (SVG sprite), shortcuts, checkmarks/radio dots, dividers, headers, disabled items
  // - Keyboard navigation: Up/Down/Home/End/Left/Right/Enter/Space/Esc/Tab
  // - Viewport clamping & smart flip left/up for submenus
  // - Registered in overlay-stack (kind: 'menu')
  // ============================================================
  import {
    closeContextMenu,
    hasSubmenu,
    isContextMenuActionItem,
    resolveSubmenuItems,
    subscribeContextMenu,
    type ContextMenuItem,
    type ContextMenuOptions,
    type ContextMenuRequest,
  } from './context-menu-types';
  import Icon from './Icon.svelte';
  import { qmBooting, qmDur } from './motion';
  import {
    clampToViewport,
    isInSafeTriangle,
    registerOverlay,
    unregisterOverlay,
    type RectLike,
  } from './overlay-stack';

  interface Props {
    /** Mount as global imperative singleton driven by showContextMenu() */
    singleton?: boolean;
    /** Declarative controlled mode open state */
    open?: boolean;
    x?: number;
    y?: number;
    items?: ContextMenuItem[];
    opts?: ContextMenuOptions;
    onClose?: () => void;
  }

  let {
    singleton = false,
    open = $bindable(false),
    x = 0,
    y = 0,
    items = [],
    opts = {},
    onClose,
  }: Props = $props();

  interface MenuLevel {
    level: number;
    items: ContextMenuItem[];
    anchorX: number;
    anchorY: number;
    parentRect: RectLike | null;
    left: number;
    top: number;
    activeIndex: number;
    parentItemIndex: number;
  }

  let singletonBox = $state<{ req: ContextMenuRequest | null }>({ req: null });
  const singletonReq = $derived(singletonBox.req);

  $effect(() => {
    if (!singleton) return;
    return subscribeContextMenu((req) => {
      singletonBox.req = req;
    });
  });

  const activeOpen = $derived(singleton ? singletonReq !== null : open);
  const activeX = $derived(singleton ? (singletonReq?.x ?? 0) : x);
  const activeY = $derived(singleton ? (singletonReq?.y ?? 0) : y);
  const activeItems = $derived(
    singleton ? (singletonReq?.items ?? []) : items.filter((it) => !it.hidden),
  );
  const activeOpts = $derived<ContextMenuOptions>(singleton ? (singletonReq?.opts ?? {}) : opts);
  const activeSeq = $derived(singleton ? (singletonReq?.seq ?? 0) : 0);

  const uid = `ctxmenu-${Math.random().toString(36).slice(2, 9)}`;
  const overlayId = $derived(activeOpts.id || (singleton ? 'qing-context-menu' : uid));
  const openDelayMs = $derived(activeOpts.submenuOpenDelayMs ?? 80);
  const closeDelayMs = $derived(activeOpts.submenuCloseDelayMs ?? 260);

  let levels: MenuLevel[] = $state([]);
  let panelEls: Array<HTMLElement | null> = $state([]);
  let rendered = $state(false);
  let leaving = $state(false);
  let zIndex = $state(9000);
  let openTimer: ReturnType<typeof setTimeout> | null = null;
  let closeTimer: ReturnType<typeof setTimeout> | null = null;
  let leaveTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingSub: { level: number; itemIndex: number } | null = null;
  let openerToRestore: HTMLElement | null = null;

  function clearTimers(): void {
    if (openTimer) {
      clearTimeout(openTimer);
      openTimer = null;
    }
    if (closeTimer) {
      clearTimeout(closeTimer);
      closeTimer = null;
    }
    pendingSub = null;
  }

  function clearLeaveTimer(): void {
    if (leaveTimer) {
      clearTimeout(leaveTimer);
      leaveTimer = null;
    }
  }

  function isEnabledIndex(list: ContextMenuItem[], idx: number): boolean {
    const it = list[idx];
    return Boolean(it && isContextMenuActionItem(it) && !it.disabled && !it.hidden);
  }

  function nextEnabledIndex(list: ContextMenuItem[], from: number, step: 1 | -1): number {
    if (list.length === 0) return -1;
    let idx = from;
    for (let i = 0; i < list.length; i++) {
      idx = (idx + step + list.length) % list.length;
      if (isEnabledIndex(list, idx)) return idx;
    }
    return -1;
  }

  function firstEnabledIndex(list: ContextMenuItem[]): number {
    return list.findIndex((it) => isContextMenuActionItem(it) && !it.disabled && !it.hidden);
  }

  function lastEnabledIndex(list: ContextMenuItem[]): number {
    for (let i = list.length - 1; i >= 0; i--) {
      if (isEnabledIndex(list, i)) return i;
    }
    return -1;
  }

  function clampLevel(lvlIdx: number): void {
    const lvl = levels[lvlIdx];
    const el = panelEls[lvlIdx];
    if (!lvl || !el) return;
    const rect = el.getBoundingClientRect();
    const w = rect.width || activeOpts.minWidth || 180;
    const h = rect.height || Math.min(lvl.items.length * 30 + 8, 360);
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const pad = 8;

    let desiredX = lvl.anchorX;
    let desiredY = lvl.anchorY;

    // Flip submenu to left side of parent item when insufficient room on right
    if (lvl.parentRect && desiredX + w + pad > vw) {
      const flippedX = lvl.parentRect.left - w - 2;
      if (flippedX >= pad) desiredX = flippedX;
    }

    const clamped = clampToViewport(desiredX, desiredY, w, h, vw, vh, pad);
    lvl.left = clamped.x;
    lvl.top = clamped.y;
  }

  function dismissAll(): void {
    clearTimers();
    if (singleton) {
      closeContextMenu();
    } else if (open) {
      open = false;
      onClose?.();
    }
    const restore = openerToRestore;
    openerToRestore = null;
    if (restore && restore.isConnected) {
      try {
        restore.focus({ preventScroll: true });
      } catch {
        /* ignore */
      }
    }
  }

  function closeSubmenusFrom(levelIdx: number): void {
    if (levels.length <= levelIdx + 1) return;
    levels = levels.slice(0, levelIdx + 1);
    panelEls = panelEls.slice(0, levelIdx + 1);
  }

  function openSubmenuAt(levelIdx: number, itemIndex: number, focusFirst = false): void {
    const lvl = levels[levelIdx];
    if (!lvl) return;
    const item = lvl.items[itemIndex];
    if (!item || !hasSubmenu(item)) return;
    const subItems = resolveSubmenuItems(item);
    if (subItems.length === 0) return;

    const parentPanel = panelEls[levelIdx];
    const itemEl = parentPanel?.querySelector<HTMLElement>(`[data-idx="${itemIndex}"]`);
    const itemRect: RectLike = itemEl
      ? itemEl.getBoundingClientRect()
      : { left: lvl.left, top: lvl.top + 4, right: lvl.left + 180, bottom: lvl.top + 32 };

    const nextLevel: MenuLevel = {
      level: levelIdx + 1,
      items: subItems,
      anchorX: itemRect.right - 2,
      anchorY: itemRect.top - 4,
      parentRect: itemRect,
      left: itemRect.right - 2,
      top: itemRect.top - 4,
      activeIndex: focusFirst ? firstEnabledIndex(subItems) : -1,
      parentItemIndex: itemIndex,
    };

    const nextLevels = levels.slice(0, levelIdx + 1);
    nextLevels.push(nextLevel);
    levels = nextLevels;

    queueMicrotask(() => {
      clampLevel(levelIdx + 1);
      if (focusFirst) {
        panelEls[levelIdx + 1]?.focus({ preventScroll: true });
      }
    });
  }

  function scheduleOpenSubmenu(levelIdx: number, itemIndex: number): void {
    if (closeTimer) {
      clearTimeout(closeTimer);
      closeTimer = null;
    }
    if (pendingSub && pendingSub.level === levelIdx && pendingSub.itemIndex === itemIndex) return;
    if (openTimer) {
      clearTimeout(openTimer);
      openTimer = null;
    }
    pendingSub = { level: levelIdx, itemIndex };
    const existingChild = levels[levelIdx + 1];
    if (existingChild && existingChild.parentItemIndex === itemIndex) {
      pendingSub = null;
      return;
    }
    openTimer = setTimeout(() => {
      openTimer = null;
      const p = pendingSub;
      pendingSub = null;
      if (p && p.level === levelIdx && p.itemIndex === itemIndex) {
        openSubmenuAt(levelIdx, itemIndex, false);
      }
    }, openDelayMs);
  }

  function scheduleCloseSubmenuFrom(levelIdx: number): void {
    if (levels.length <= levelIdx + 1) return;
    if (closeTimer) clearTimeout(closeTimer);
    closeTimer = setTimeout(() => {
      closeTimer = null;
      closeSubmenusFrom(levelIdx);
    }, closeDelayMs);
  }

  function onItemPointerEnter(levelIdx: number, itemIndex: number): void {
    const lvl = levels[levelIdx];
    if (!lvl) return;
    const item = lvl.items[itemIndex];
    if (!item || !isContextMenuActionItem(item) || item.disabled) return;
    lvl.activeIndex = itemIndex;
    if (hasSubmenu(item)) {
      scheduleOpenSubmenu(levelIdx, itemIndex);
    } else {
      if (openTimer) {
        clearTimeout(openTimer);
        openTimer = null;
        pendingSub = null;
      }
      scheduleCloseSubmenuFrom(levelIdx);
    }
  }

  function onMenuPointerMove(ev: PointerEvent): void {
    if (ev.pointerType && ev.pointerType !== 'mouse') return;
    if (levels.length < 2) return;
    // If pointer is within the safe corridor between parent item and submenu, cancel pending close
    for (let i = 0; i < levels.length - 1; i++) {
      const child = levels[i + 1];
      const childEl = panelEls[i + 1];
      if (!child.parentRect || !childEl) continue;
      const subRect = childEl.getBoundingClientRect();
      if (isInSafeTriangle(child.parentRect, subRect, ev.clientX, ev.clientY)) {
        if (closeTimer) {
          clearTimeout(closeTimer);
          closeTimer = null;
        }
        return;
      }
    }
  }

  function activateItem(levelIdx: number, itemIndex: number): void {
    const lvl = levels[levelIdx];
    if (!lvl) return;
    const item = lvl.items[itemIndex];
    if (!item || !isContextMenuActionItem(item) || item.disabled) return;
    if (hasSubmenu(item)) {
      openSubmenuAt(levelIdx, itemIndex, true);
      return;
    }
    const keepOpen = item.keepOpen === true;
    const action = item.action;
    if (!keepOpen) dismissAll();
    if (action) {
      try {
        void action();
      } catch {
        /* caller handles errors */
      }
    }
  }

  function onPanelKeyDown(ev: KeyboardEvent, levelIdx: number): void {
    const lvl = levels[levelIdx];
    if (!lvl) return;

    switch (ev.key) {
      case 'ArrowDown': {
        ev.preventDefault();
        ev.stopPropagation();
        const next = nextEnabledIndex(lvl.items, lvl.activeIndex, 1);
        if (next >= 0) lvl.activeIndex = next;
        break;
      }
      case 'ArrowUp': {
        ev.preventDefault();
        ev.stopPropagation();
        const start = lvl.activeIndex < 0 ? 0 : lvl.activeIndex;
        const prev = nextEnabledIndex(lvl.items, start, -1);
        if (prev >= 0) lvl.activeIndex = prev;
        break;
      }
      case 'Home': {
        ev.preventDefault();
        ev.stopPropagation();
        const first = firstEnabledIndex(lvl.items);
        if (first >= 0) lvl.activeIndex = first;
        break;
      }
      case 'End': {
        ev.preventDefault();
        ev.stopPropagation();
        const last = lastEnabledIndex(lvl.items);
        if (last >= 0) lvl.activeIndex = last;
        break;
      }
      case 'ArrowRight': {
        if (lvl.activeIndex >= 0) {
          const item = lvl.items[lvl.activeIndex];
          if (item && hasSubmenu(item)) {
            ev.preventDefault();
            ev.stopPropagation();
            openSubmenuAt(levelIdx, lvl.activeIndex, true);
          }
        }
        break;
      }
      case 'ArrowLeft': {
        if (levelIdx > 0) {
          ev.preventDefault();
          ev.stopPropagation();
          closeSubmenusFrom(levelIdx - 1);
          panelEls[levelIdx - 1]?.focus({ preventScroll: true });
        }
        break;
      }
      case 'Enter':
      case ' ': {
        if (lvl.activeIndex >= 0) {
          ev.preventDefault();
          ev.stopPropagation();
          activateItem(levelIdx, lvl.activeIndex);
        }
        break;
      }
      case 'Tab': {
        ev.preventDefault();
        dismissAll();
        break;
      }
      default:
        break;
    }
  }

  $effect(() => {
    void activeSeq;
    if (activeOpen) {
      clearLeaveTimer();
      clearTimers();
      leaving = false;
      rendered = true;
      openerToRestore =
        activeOpts.restoreFocusTo ??
        (document.activeElement instanceof HTMLElement ? document.activeElement : null);

      levels = [
        {
          level: 0,
          items: activeItems,
          anchorX: activeX,
          anchorY: activeY,
          parentRect: null,
          left: activeX,
          top: activeY,
          activeIndex: -1,
          parentItemIndex: -1,
        },
      ];

      const handle = registerOverlay({
        id: overlayId,
        kind: 'menu',
        getElements: () => panelEls.filter(Boolean),
        triggerCloses: activeOpts.triggerCloses !== false,
        closeOnOutside: true,
        closeOnScroll: true,
        closeOnResize: true,
        swallowOutsideClick: true,
        onEscape: () => {
          // LIFO: close deepest submenu first before root menu
          if (levels.length > 1) {
            const parentIdx = levels.length - 2;
            closeSubmenusFrom(parentIdx);
            panelEls[parentIdx]?.focus({ preventScroll: true });
            return true;
          }
          dismissAll();
          return true;
        },
        close: () => {
          dismissAll();
        },
      });
      zIndex = handle.zIndex;

      queueMicrotask(() => {
        clampLevel(0);
        panelEls[0]?.focus({ preventScroll: true });
      });

      return () => {
        unregisterOverlay(overlayId);
      };
    }

    if (rendered) {
      unregisterOverlay(overlayId);
      clearTimers();
      if (qmBooting()) {
        rendered = false;
        leaving = false;
        levels = [];
        return;
      }
      const ms = qmDur('--m-exit-menu', 120);
      if (ms <= 0) {
        rendered = false;
        leaving = false;
        levels = [];
        return;
      }
      leaving = true;
      clearLeaveTimer();
      leaveTimer = setTimeout(() => {
        leaveTimer = null;
        leaving = false;
        rendered = false;
        levels = [];
      }, ms + 40);
    }
  });

  $effect(() => {
    return () => {
      clearTimers();
      clearLeaveTimer();
      unregisterOverlay(overlayId);
    };
  });

  function panelStyle(lvl: MenuLevel): string {
    return [
      `left:${lvl.left}px`,
      `top:${lvl.top}px`,
      `z-index:${zIndex + lvl.level}`,
      activeOpts.minWidth ? `min-width:${activeOpts.minWidth}px` : '',
      activeOpts.maxWidth ? `max-width:${activeOpts.maxWidth}px` : '',
    ]
      .filter(Boolean)
      .join(';');
  }
</script>

{#if rendered}
  {#each levels as lvl (lvl.level)}
    <div
      bind:this={panelEls[lvl.level]}
      class="qm-ctx-menu"
      class:qm-leaving={leaving}
      style={panelStyle(lvl)}
      role="menu"
      aria-label={lvl.level === 0 ? activeOpts.ariaLabel : undefined}
      tabindex="-1"
      data-level={lvl.level}
      data-testid={lvl.level === 0 ? (activeOpts.testId ?? 'context-menu') : `context-menu-sub-${lvl.level}`}
      onkeydown={(ev) => onPanelKeyDown(ev, lvl.level)}
      onpointermove={onMenuPointerMove}
      oncontextmenu={(ev) => ev.preventDefault()}
    >
      {#each lvl.items as item, idx (idx)}
        {#if item.kind === 'separator'}
          <div class="qm-ctx-sep" role="separator"></div>
        {:else if item.kind === 'header'}
          <div class="qm-ctx-hdr" role="presentation">{item.label}</div>
        {:else}
          {@const itemHasSub = hasSubmenu(item)}
          {@const subOpen = levels[lvl.level + 1]?.parentItemIndex === idx}
          {@const roleType =
            item.radio !== undefined
              ? 'menuitemradio'
              : item.checked !== undefined
                ? 'menuitemcheckbox'
                : 'menuitem'}
          <button
            type="button"
            class="qm-ctx-item"
            class:is-active={lvl.activeIndex === idx || subOpen}
            class:is-danger={item.danger}
            class:is-dis={item.disabled}
            role={roleType}
            aria-disabled={item.disabled ? 'true' : undefined}
            aria-checked={
              roleType === 'menuitemradio'
                ? Boolean(item.radio)
                : roleType === 'menuitemcheckbox'
                  ? Boolean(item.checked)
                  : undefined
            }
            aria-haspopup={itemHasSub ? 'menu' : undefined}
            aria-expanded={itemHasSub ? subOpen : undefined}
            disabled={item.disabled}
            data-idx={idx}
            data-tip={item.tip}
            data-testid={item.testId}
            onpointerenter={() => onItemPointerEnter(lvl.level, idx)}
            onclick={() => activateItem(lvl.level, idx)}
          >
            <span class="qm-ctx-lead" aria-hidden="true">
              {#if item.radio !== undefined}
                <span class="qm-ctx-radio" class:is-on={item.radio}></span>
              {:else if item.checked !== undefined}
                {#if item.checked}
                  <Icon name="ui_check" size={13} />
                {/if}
              {:else if item.icon}
                <Icon name={item.icon} size={14} />
              {/if}
            </span>
            <span class="qm-ctx-label">{item.label ?? ''}</span>
            {#if item.shortcut}
              <span class="qm-ctx-shortcut">{item.shortcut}</span>
            {/if}
            {#if itemHasSub}
              <span class="qm-ctx-chev" aria-hidden="true">▸</span>
            {/if}
          </button>
        {/if}
      {/each}
    </div>
  {/each}
{/if}
