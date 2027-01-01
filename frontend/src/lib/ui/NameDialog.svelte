<script lang="ts">
  // ============================================================
  // Global Name / Input Dialog (#nameDlg) (M1-Parity #18 Phase 1)
  //
  // Mounted once by <DialogHost />. Replaces native prompt() with
  // validation, auto-select, Enter submit, and Esc cancel.
  // Built on ModalShell (tier="compact", overlayKind="confirm").
  // ============================================================
  import { t } from '../i18n.svelte';
  import {
    settleNameDialog,
    subscribeNameDialog,
    type NameDialogState,
  } from './dialog-service';
  import ModalShell from './ModalShell.svelte';

  let current: NameDialogState | null = $state(null);
  let value = $state('');
  let errorMsg = $state('');
  let inputEl: HTMLInputElement | null = $state(null);

  $effect(() => {
    return subscribeNameDialog((next) => {
      current = next;
      if (next) {
        value = next.options.initialValue ?? '';
        errorMsg = '';
        queueMicrotask(() => {
          if (!inputEl) return;
          try {
            inputEl.focus({ preventScroll: true });
          } catch {
            inputEl.focus();
          }
          inputEl.select();
        });
      } else {
        errorMsg = '';
      }
    });
  });

  function handleCancel(): void {
    if (!current) return;
    settleNameDialog(null);
  }

  function handleSubmit(ev?: Event): void {
    ev?.preventDefault();
    if (!current) return;
    const opts = current.options;
    const shouldTrim = opts.trim !== false;
    const candidate = shouldTrim ? value.trim() : value;
    if (!opts.allowEmpty && candidate.length === 0) {
      errorMsg = t('common.empty');
      inputEl?.focus();
      return;
    }
    if (opts.validate) {
      const customErr = opts.validate(candidate);
      if (customErr) {
        errorMsg = customErr;
        inputEl?.focus();
        return;
      }
    }
    settleNameDialog(candidate);
  }

  function onInput(): void {
    if (errorMsg) errorMsg = '';
  }

  const isOpen = $derived(current !== null);
</script>

<ModalShell
  open={isOpen}
  tier="compact"
  overlayKind="confirm"
  id="nameDlg"
  class="qm-name-dlg"
  testId={current?.options.testId ?? 'name-dialog'}
  title={current?.options.title ?? ''}
  showClose={true}
  closeOnBackdrop={true}
  closeOnEscape={true}
  initialFocus="#nameDlgInput"
  onClose={() => handleCancel()}
>
  {#if current}
    <form class="qm-name-form" onsubmit={handleSubmit}>
      {#if current.options.description}
        <p class="qm-name-desc">{current.options.description}</p>
      {/if}
      {#if current.options.label}
        <label class="qm-name-label" for="nameDlgInput">{current.options.label}</label>
      {/if}
      <input
        bind:this={inputEl}
        bind:value
        id="nameDlgInput"
        type="text"
        class="qm-name-input"
        class:is-invalid={Boolean(errorMsg)}
        placeholder={current.options.placeholder ?? ''}
        maxlength={current.options.maxLength}
        aria-invalid={errorMsg ? 'true' : undefined}
        aria-describedby={errorMsg ? 'nameDlgErr' : undefined}
        data-testid="name-dlg-input"
        autocomplete="off"
        oninput={onInput}
      />
      {#if errorMsg}
        <p id="nameDlgErr" class="qm-name-err" role="alert" data-testid="name-dlg-err">
          {errorMsg}
        </p>
      {/if}
    </form>
  {/if}

  {#snippet footer()}
    <button
      id="nameDlgCancel"
      type="button"
      class="qm-btn"
      data-testid="name-dlg-cancel"
      onclick={handleCancel}
    >
      {current?.options.cancelText || t('common.cancel')}
    </button>
    <button
      id="nameDlgOk"
      type="button"
      class="qm-btn qm-btn-primary"
      data-testid="name-dlg-ok"
      onclick={() => handleSubmit()}
    >
      {current?.options.okText || t('common.confirm')}
    </button>
  {/snippet}
</ModalShell>
