<script lang="ts">
  // ============================================================
  // Global Confirmation Dialog (#cfmDlg) (M1-Parity #18 Phase 1)
  //
  // Mounted once by <DialogHost />. Supports both binary (boolean)
  // and 3-way ('ok' | 'alt' | 'cancel') confirmations via dialog-service.ts.
  // Always sits at 'confirm' overlay tier (above modals/sub-modals, below #rcTip).
  // ============================================================
  import { t } from '../i18n.svelte';
  import {
    settleConfirmDialog,
    subscribeConfirmDialog,
    type ConfirmDialogState,
  } from './dialog-service';
  import {
    getFocusableElements,
    registerOverlay,
    unregisterOverlay,
  } from './overlay-stack';

  let box = $state<{ current: ConfirmDialogState | null }>({ current: null });
  const current = $derived(box.current);
  let dialogEl: HTMLElement | null = $state(null);
  let okBtnEl: HTMLButtonElement | null = $state(null);
  let zIndex = $state(10070);

  $effect(() => {
    return subscribeConfirmDialog((next) => {
      box.current = next;
    });
  });

  $effect(() => {
    const active = current;
    if (!active) {
      unregisterOverlay('cfmDlg');
      return;
    }
    const handle = registerOverlay({
      id: 'cfmDlg',
      kind: 'confirm',
      escPriority: 100,
      getElements: () => [dialogEl],
      closeOnOutside: false,
      restoreFocus: true,
      onEscape: () => {
        handleCancel();
        return true;
      },
      close: () => {
        handleCancel();
      },
    });
    zIndex = handle.zIndex;

    queueMicrotask(() => {
      try {
        okBtnEl?.focus({ preventScroll: true });
      } catch {
        okBtnEl?.focus();
      }
    });

    return () => {
      unregisterOverlay('cfmDlg');
    };
  });

  function handleOk(): void {
    if (!current) return;
    settleConfirmDialog(current.hasAlt ? 'ok' : true);
  }

  function handleAlt(): void {
    if (!current) return;
    settleConfirmDialog('alt');
  }

  function handleCancel(): void {
    if (!current) return;
    settleConfirmDialog(current.hasAlt ? 'cancel' : false);
  }

  function onOverlayClick(ev: MouseEvent): void {
    if (!current) return;
    if (current.options.closeOnBackdrop === false) return;
    if (ev.target === ev.currentTarget) handleCancel();
  }

  function onKeyDown(ev: KeyboardEvent): void {
    // Swallow Ctrl+S / Cmd+S so underlying editors do not save while confirm is open
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 's') {
      ev.preventDefault();
      ev.stopPropagation();
      return;
    }
    if (ev.key === 'Tab' && dialogEl) {
      const focusables = getFocusableElements(dialogEl);
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (ev.shiftKey) {
        if (document.activeElement === first || !dialogEl.contains(document.activeElement)) {
          ev.preventDefault();
          last.focus();
        }
      } else if (document.activeElement === last || !dialogEl.contains(document.activeElement)) {
        ev.preventDefault();
        first.focus();
      }
    }
  }

  const isPrimary = $derived(current?.options.okVariant === 'primary');
  const altIsDanger = $derived(current?.options.altVariant === 'danger');
</script>

{#if current}
  <div
    id="cfmOverlay"
    class="qm-cfm-overlay show"
    style={`z-index:${zIndex - 1}`}
    onclick={onOverlayClick}
    role="presentation"
  >
    <div
      bind:this={dialogEl}
      id="cfmDlg"
      class="qm-cfm-dlg show"
      class:has-alt={current.hasAlt}
      style={`z-index:${zIndex}`}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={current.options.title ? 'cfmTitle' : undefined}
      aria-describedby="cfmText"
      data-testid={current.options.testId ?? 'confirm-dialog'}
      tabindex="-1"
      onkeydown={onKeyDown}
    >
      {#if current.options.title}
        <div class="qm-modal-head">
          <h2 class="qm-modal-title" id="cfmTitle">{current.options.title}</h2>
        </div>
      {/if}
      <div class="qm-cfm-body">
        <p id="cfmText" class="qm-cfm-text">{current.options.text}</p>
      </div>
      <div class="qm-cfm-foot">
        <button
          id="cfmCancel"
          type="button"
          class="qm-btn"
          data-testid="confirm-cancel"
          onclick={handleCancel}
        >
          {current.options.cancelText || t('common.cancel')}
        </button>
        {#if current.hasAlt}
          <button
            id="cfmAlt"
            type="button"
            class="qm-btn"
            class:qm-btn-danger={altIsDanger}
            data-testid="confirm-alt"
            onclick={handleAlt}
          >
            {current.options.altText}
          </button>
        {/if}
        <button
          bind:this={okBtnEl}
          id="cfmOk"
          type="button"
          class="qm-btn"
          class:qm-btn-primary={isPrimary}
          class:qm-btn-danger={!isPrimary}
          data-testid="confirm-ok"
          onclick={handleOk}
        >
          {current.options.okText || (isPrimary ? t('common.confirm') : t('common.delete'))}
        </button>
      </div>
    </div>
  </div>
{/if}
