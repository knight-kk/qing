<script lang="ts">
  // ============================================================
  // Anchored Popover Primitive (M1-Parity #18 Phase 1)
  //
  // Flip/clamp anchored dropdown layer registered in overlay-stack.
  // Supports outside-click, Escape, user-scroll, and resize dismissal.
  // ============================================================
  import type { Snippet } from 'svelte';
  import { qmBooting, qmCancelLeave, qmDur } from './motion';
  import {
    placeAnchored,
    registerOverlay,
    unregisterOverlay,
    type OverlayCloseReason,
    type PopoverPlacement,
    type RectLike,
  } from './overlay-stack';

  interface Props {
    open?: boolean;
    anchor?: HTMLElement | RectLike | null;
    placement?: PopoverPlacement;
    offset?: number;
    edgePadding?: number;
    width?: string;
    minWidth?: string;
    maxWidth?: string;
    maxHeight?: string;
    id?: string;
    testId?: string;
    ariaLabel?: string;
    role?: 'dialog' | 'listbox' | 'menu' | 'region';
    class?: string;
    closeOnOutside?: boolean;
    closeOnEscape?: boolean;
    closeOnScroll?: boolean;
    closeOnResize?: boolean;
    onClose?: (reason: OverlayCloseReason) => void;
    children?: Snippet;
  }

  let {
    open = $bindable(false),
    anchor = null,
    placement = 'bottom-start',
    offset = 6,
    edgePadding = 8,
    width,
    minWidth,
    maxWidth,
    maxHeight,
    id,
    testId,
    ariaLabel,
    role = 'dialog',
    class: className = '',
    closeOnOutside = true,
    closeOnEscape = true,
    closeOnScroll = true,
    closeOnResize = true,
    onClose,
    children,
  }: Props = $props();

  const uid = `popover-${Math.random().toString(36).slice(2, 9)}`;
  const overlayId = $derived(id || uid);

  let popEl: HTMLElement | null = $state(null);
  let rendered = $state(false);
  let leaving = $state(false);
  let zIndex = $state(8500);
  let left = $state(0);
  let top = $state(0);
  let actualPlacement = $state<PopoverPlacement>('bottom-start');
  let leaveTimer: ReturnType<typeof setTimeout> | null = null;

  function clearLeaveTimer(): void {
    if (leaveTimer) {
      clearTimeout(leaveTimer);
      leaveTimer = null;
    }
  }

  function getAnchorRect(): RectLike | null {
    if (!anchor) return null;
    if (typeof (anchor as HTMLElement).getBoundingClientRect === 'function') {
      return (anchor as HTMLElement).getBoundingClientRect();
    }
    return anchor as RectLike;
  }

  function reposition(): void {
    if (!popEl) return;
    const rect = getAnchorRect();
    if (!rect) return;
    const popRect = popEl.getBoundingClientRect();
    const popW = popRect.width || 220;
    const popH = popRect.height || 160;
    const placed = placeAnchored(rect, popW, popH, window.innerWidth, window.innerHeight, {
      placement,
      offset,
      pad: edgePadding,
    });
    left = placed.x;
    top = placed.y;
    actualPlacement = placed.placement;
  }

  function dismiss(reason: OverlayCloseReason): void {
    if (!open) return;
    open = false;
    onClose?.(reason);
  }

  $effect(() => {
    // Re-position whenever anchor or placement changes while open
    void anchor;
    void placement;
    void offset;
    if (open && popEl) {
      reposition();
      const raf = requestAnimationFrame(reposition);
      return () => cancelAnimationFrame(raf);
    }
  });

  $effect(() => {
    if (open) {
      clearLeaveTimer();
      leaving = false;
      rendered = true;
      if (popEl) qmCancelLeave(popEl);

      const handle = registerOverlay({
        id: overlayId,
        kind: 'popover',
        getElements: () => [popEl],
        getAnchors: () => [anchor instanceof Element ? anchor : null],
        closeOnOutside,
        closeOnScroll,
        closeOnResize,
        onResize: () => reposition(),
        onEscape: () => {
          if (!closeOnEscape) return true;
          dismiss('escape');
          return true;
        },
        close: (reason) => dismiss(reason),
      });
      zIndex = handle.zIndex;

      queueMicrotask(reposition);

      let ro: ResizeObserver | null = null;
      if (typeof ResizeObserver !== 'undefined' && popEl) {
        ro = new ResizeObserver(reposition);
        ro.observe(popEl);
      }

      return () => {
        ro?.disconnect();
        unregisterOverlay(overlayId);
      };
    }

    if (rendered) {
      unregisterOverlay(overlayId);
      if (qmBooting()) {
        rendered = false;
        leaving = false;
        return;
      }
      const ms = qmDur('--m-exit-menu', 120);
      if (ms <= 0) {
        rendered = false;
        leaving = false;
        return;
      }
      leaving = true;
      clearLeaveTimer();
      leaveTimer = setTimeout(() => {
        leaveTimer = null;
        leaving = false;
        rendered = false;
      }, ms + 40);
    }
  });

  $effect(() => {
    return () => {
      clearLeaveTimer();
      unregisterOverlay(overlayId);
    };
  });

  const popStyle = $derived(
    [
      `left:${left}px`,
      `top:${top}px`,
      `z-index:${zIndex}`,
      width ? `width:${width}` : '',
      minWidth ? `min-width:${minWidth}` : '',
      maxWidth ? `max-width:${maxWidth}` : '',
      maxHeight ? `max-height:${maxHeight}` : '',
    ]
      .filter(Boolean)
      .join(';'),
  );
</script>

{#if rendered}
  <div
    bind:this={popEl}
    {id}
    class={`qm-popover ${className}`.trim()}
    class:qm-leaving={leaving}
    style={popStyle}
    {role}
    aria-label={ariaLabel}
    data-placement={actualPlacement}
    data-testid={testId}
    tabindex="-1"
  >
    {#if children}
      {@render children()}
    {/if}
  </div>
{/if}
