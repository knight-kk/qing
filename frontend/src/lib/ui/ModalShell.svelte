<script lang="ts">
  // ============================================================
  // 4-Tier Modal Shell (M1-Parity #18 Phase 1)
  //
  // Tiers: 'compact' | 'rule-list' | 'rich' | 'sub-modal'
  // - Soft blur backdrop, Tab focus trap, Esc LIFO close via overlay-stack
  // - Dirty/unsaved close confirmation via confirmDialog()
  // - Optional header "pop out to independent window" button (onPopout)
  // - Supports id, data-testid, data-modal-tier
  // ============================================================
  import type { Snippet } from 'svelte';
  import { t } from '../i18n.svelte';
  import { confirmDialog } from './dialog-service';
  import Icon from './Icon.svelte';
  import { qmCancelLeave, qmDur, qmBooting } from './motion';
  import {
    getFocusableElements,
    registerOverlay,
    unregisterOverlay,
    type OverlayCloseReason,
    type OverlayKind,
  } from './overlay-stack';

  export type ModalTier = 'compact' | 'rule-list' | 'rich' | 'sub-modal';

  interface Props {
    open?: boolean;
    tier?: ModalTier;
    title?: string;
    id?: string;
    testId?: string;
    'data-testid'?: string;
    ariaLabel?: string;
    class?: string;
    role?: 'dialog' | 'alertdialog';
    dirty?: boolean;
    dirtyMessage?: string;
    beforeClose?: (reason: OverlayCloseReason) => boolean | Promise<boolean>;
    showClose?: boolean;
    closeOnBackdrop?: boolean;
    closeOnEscape?: boolean;
    onPopout?: () => void;
    popoutLabel?: string;
    width?: string;
    height?: string;
    maxWidth?: string;
    maxHeight?: string;
    overlayKind?: OverlayKind;
    lockScroll?: boolean;
    restoreFocus?: boolean;
    initialFocus?: string | HTMLElement | null;
    headerExtra?: Snippet;
    header?: Snippet;
    footer?: Snippet;
    children?: Snippet;
    onClose?: (reason: OverlayCloseReason) => void;
  }

  let {
    open = $bindable(false),
    tier = 'compact',
    title = '',
    id,
    testId,
    'data-testid': dataTestId,
    ariaLabel,
    class: className = '',
    role = 'dialog',
    dirty = false,
    dirtyMessage,
    beforeClose,
    showClose = true,
    closeOnBackdrop = true,
    closeOnEscape = true,
    onPopout,
    popoutLabel,
    width,
    height,
    maxWidth,
    maxHeight,
    overlayKind,
    lockScroll = true,
    restoreFocus = true,
    initialFocus = null,
    headerExtra,
    header,
    footer,
    children,
    onClose,
  }: Props = $props();

  const uid = `modal-${Math.random().toString(36).slice(2, 9)}`;
  const overlayId = $derived(id || uid);
  const titleId = $derived(`${overlayId}-title`);
  const resolvedTestId = $derived(testId ?? dataTestId);
  const resolvedKind = $derived<OverlayKind>(
    overlayKind ?? (tier === 'sub-modal' ? 'sub-modal' : 'modal'),
  );

  let dialogEl: HTMLElement | null = $state(null);
  let backdropEl: HTMLElement | null = $state(null);
  let rendered = $state(false);
  let leaving = $state(false);
  let zIndex = $state(10050);
  let confirmingClose = false;
  let leaveTimer: ReturnType<typeof setTimeout> | null = null;

  function clearLeaveTimer(): void {
    if (leaveTimer) {
      clearTimeout(leaveTimer);
      leaveTimer = null;
    }
  }

  async function requestClose(reason: OverlayCloseReason): Promise<void> {
    if (!open || confirmingClose) return;
    if (dirty) {
      confirmingClose = true;
      try {
        const ok = await confirmDialog({
          text: dirtyMessage || t('common.unsaved_confirm'),
          okText: t('common.discard_and_close'),
          cancelText: t('common.cancel'),
          okVariant: 'danger',
        });
        if (!ok) return;
      } finally {
        confirmingClose = false;
      }
    }
    if (beforeClose) {
      const allowed = await beforeClose(reason);
      if (allowed === false) return;
    }
    open = false;
    onClose?.(reason);
  }

  function onBackdropClick(ev: MouseEvent): void {
    if (!closeOnBackdrop) return;
    if (ev.target !== backdropEl) return;
    void requestClose('backdrop');
  }

  function onKeyDown(ev: KeyboardEvent): void {
    if (ev.key !== 'Tab' || !dialogEl) return;
    const focusables = getFocusableElements(dialogEl);
    if (focusables.length === 0) {
      ev.preventDefault();
      dialogEl.focus();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;
    if (ev.shiftKey) {
      if (active === first || !dialogEl.contains(active)) {
        ev.preventDefault();
        last.focus();
      }
    } else if (active === last || !dialogEl.contains(active)) {
      ev.preventDefault();
      first.focus();
    }
  }

  $effect(() => {
    if (open) {
      clearLeaveTimer();
      leaving = false;
      rendered = true;
      if (dialogEl) qmCancelLeave(dialogEl);
      if (backdropEl) qmCancelLeave(backdropEl);

      const handle = registerOverlay({
        id: overlayId,
        kind: resolvedKind,
        getElements: () => [dialogEl, backdropEl],
        closeOnOutside: false,
        lockScroll,
        restoreFocus,
        onEscape: () => {
          if (!closeOnEscape) return true;
          void requestClose('escape');
          return true;
        },
        close: (reason) => {
          void requestClose(reason);
        },
      });
      zIndex = handle.zIndex;

      queueMicrotask(() => {
        if (!open || !dialogEl) return;
        let target: HTMLElement | null = null;
        if (typeof initialFocus === 'string') {
          target = dialogEl.querySelector<HTMLElement>(initialFocus);
        } else if (initialFocus) {
          target = initialFocus;
        }
        if (!target) {
          const focusables = getFocusableElements(dialogEl);
          target = focusables[0] ?? dialogEl;
        }
        try {
          target.focus({ preventScroll: true });
        } catch {
          try {
            target.focus();
          } catch {
            /* ignore */
          }
        }
      });

      return () => {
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
      const ms = qmDur('--m-exit-dlg', 155);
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

  const panelStyle = $derived(
    [
      `z-index:${zIndex}`,
      width ? `width:${width}` : '',
      height ? `height:${height}` : '',
      maxWidth ? `max-width:${maxWidth}` : '',
      maxHeight ? `max-height:${maxHeight}` : '',
    ]
      .filter(Boolean)
      .join(';'),
  );
</script>

{#if rendered}
  <div
    class="qm-modal-backdrop"
    class:qm-leaving={leaving}
    style={`z-index:${zIndex - 1}`}
    bind:this={backdropEl}
    onclick={onBackdropClick}
    role="presentation"
    data-testid={resolvedTestId ? `${resolvedTestId}-backdrop` : undefined}
  >
    <div
      bind:this={dialogEl}
      {id}
      class={`qm-modal-shell qm-modal-${tier} ${className}`.trim()}
      class:qm-leaving={leaving}
      style={panelStyle}
      {role}
      aria-modal="true"
      aria-labelledby={!ariaLabel && title ? titleId : undefined}
      aria-label={ariaLabel || (!title ? 'Dialog' : undefined)}
      tabindex="-1"
      data-modal-tier={tier}
      data-testid={resolvedTestId}
      data-dirty={dirty ? 'true' : undefined}
      onkeydown={onKeyDown}
    >
      {#if header}
        {@render header()}
      {:else if title || showClose || onPopout || headerExtra}
        <div class="qm-modal-head">
          <div class="qm-modal-title-wrap">
            {#if title}
              <h2 class="qm-modal-title" id={titleId}>{title}</h2>
            {/if}
            {#if dirty}
              <span class="qm-modal-dirty-dot" aria-label={t('fa.unsaved_label')} data-tip={t('fa.unsaved_label')}></span>
            {/if}
          </div>
          <div class="qm-modal-head-actions">
            {#if headerExtra}
              {@render headerExtra()}
            {/if}
            {#if onPopout}
              <button
                type="button"
                class="qm-modal-icon-btn"
                data-tip={popoutLabel || t('fa.open_new_win')}
                aria-label={popoutLabel || t('fa.open_new_win')}
                data-testid={resolvedTestId ? `${resolvedTestId}-popout` : 'modal-popout'}
                onclick={onPopout}
              >
                <Icon name="ic_action_expand" size={14} />
              </button>
            {/if}
            {#if showClose}
              <button
                type="button"
                class="qm-modal-icon-btn qm-modal-close"
                data-tip={t('common.close_esc')}
                aria-label={t('common.close')}
                data-testid={resolvedTestId ? `${resolvedTestId}-close` : 'modal-close'}
                onclick={() => void requestClose('api')}
              >
                <Icon name="ic_close" size={14} />
              </button>
            {/if}
          </div>
        </div>
      {/if}

      <div class="qm-modal-body">
        {#if children}
          {@render children()}
        {/if}
      </div>

      {#if footer}
        <div class="qm-modal-foot">
          {@render footer()}
        </div>
      {/if}
    </div>
  </div>
{/if}
