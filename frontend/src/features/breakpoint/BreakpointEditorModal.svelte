<script lang="ts">
  import { untrack } from 'svelte';
  import { t } from '../../lib/i18n.svelte';
  import { registerSaveHandler } from '../../lib/save';
  import { shellOpen } from '../../lib/shell';
  import { confirmDialog } from '../../lib/ui/dialog-service';
  import ModalShell from '../../lib/ui/ModalShell.svelte';
  import Qsel, { type QselOption } from '../../lib/ui/Qsel.svelte';
  import { toast, toastError } from '../../lib/ui/toast';
  import { MatchConditionField, PhaseCheckboxes, RuleStatusPill } from '../rules';
  import { isBreakpointGoneError, loadBreakpoints, upsertBreakpoint } from './breakpoint-api';
  import {
    BP_METHODS,
    newBreakpointId,
    normalizeBreakpointItem,
    normalizeBreakpointMethod,
    parseBreakpointPrefill,
    type BreakpointItem,
  } from './breakpoint-utils';

  const BP_PRESET_FOLDER_KEY = 'qing.bp.presetFolder';
  const PREFILL_KEY = 'qing.prefill';

  interface Props {
    open?: boolean;
    mode?: 'modal' | 'window';
    ruleId?: string;
    initialItem?: BreakpointItem | null;
    presetFolder?: string;
    onSaved?: (item: BreakpointItem, wasEdit: boolean) => void;
    onClose?: () => void;
    onPopout?: (id: string) => void;
  }

  let {
    open = $bindable(false),
    mode = 'modal',
    ruleId = '',
    initialItem = null,
    presetFolder = '',
    onSaved,
    onClose,
    onPopout,
  }: Props = $props();

  let currentId = $state('');
  let name = $state('');
  let method = $state('');
  let urlPattern = $state('');
  let legacyFilter = $state('');
  let onRequest = $state(true);
  let onResponse = $state(false);
  let enabled = $state(true);
  let folder = $state('');
  let matchType = $state('');
  let baseline = $state('');
  let saving = $state(false);
  let loading = $state(false);

  const methodOptions = $derived<QselOption[]>(
    BP_METHODS.map((m) => ({
      value: m,
      text: m || t('bp.any'),
    })),
  );

  function snapshot(): string {
    return JSON.stringify({
      name: name.trim(),
      method: normalizeBreakpointMethod(method),
      urlPattern: urlPattern.trim(),
      onRequest,
      onResponse,
    });
  }

  const isEdit = $derived(Boolean(currentId));
  const isDirty = $derived(baseline !== '' && snapshot() !== baseline);
  const modalTitle = $derived(isEdit ? t('bp.edit_bp') : t('bp.new_bp'));

  function applyItem(item: BreakpointItem | null, fallbackFolder = ''): void {
    if (item) {
      currentId = item.id;
      name = item.name || t('rl.unnamed');
      method = normalizeBreakpointMethod(item.method);
      urlPattern = item.urlPattern || '';
      legacyFilter = item.filter || '';
      onRequest = Boolean(item.onRequest);
      onResponse = Boolean(item.onResponse);
      enabled = item.enabled !== false;
      folder = item.folder || '';
      matchType = item.matchType || '';
    } else {
      currentId = '';
      name = t('rl.unnamed');
      method = '';
      urlPattern = '';
      legacyFilter = '';
      onRequest = true;
      onResponse = false;
      enabled = true;
      folder = fallbackFolder;
      matchType = '';
    }
    baseline = snapshot();
  }

  function consumePrefillSignal(onlyWhenEmpty: boolean): void {
    if (currentId) return;
    if (onlyWhenEmpty && urlPattern.trim()) return;
    try {
      const raw = localStorage.getItem(PREFILL_KEY);
      const val = parseBreakpointPrefill(raw);
      if (val) {
        localStorage.removeItem(PREFILL_KEY);
        urlPattern = val;
        toast(t('bp.prefilled_url'));
      }
    } catch {
      /* ignore storage errors */
    }
  }

  function consumePresetFolderSignal(): string {
    try {
      const raw = localStorage.getItem(BP_PRESET_FOLDER_KEY);
      if (!raw) return '';
      localStorage.removeItem(BP_PRESET_FOLDER_KEY);
      const obj = JSON.parse(raw) as { folder?: unknown; ts?: unknown };
      if (obj && typeof obj.folder === 'string' && Date.now() - Number(obj.ts || 0) < 5000) {
        return obj.folder;
      }
    } catch {
      /* ignore storage errors */
    }
    return '';
  }

  async function initFromStore(targetId: string, fallbackFolder: string): Promise<void> {
    loading = true;
    try {
      const store = await loadBreakpoints();
      const found = targetId ? store.items.find((it) => it.id === targetId) ?? null : null;
      if (targetId && !found) {
        toast(t('bi.bp_missing'));
        applyItem(null, fallbackFolder);
      } else {
        applyItem(found, fallbackFolder);
      }
    } catch (err) {
      toastError(t('bp.save_fail_msg', { msg: err instanceof Error ? err.message : String(err) }), err);
      applyItem(null, fallbackFolder);
    } finally {
      loading = false;
    }
    if (!targetId) {
      consumePrefillSignal(false);
    }
  }

  let wasBpEditorActive = false;
  let lastBpTargetId: string | undefined = undefined;
  let lastBpInitObj: BreakpointItem | null | undefined = undefined;
  let lastBpInitFolder: string | undefined = undefined;

  $effect(() => {
    const active = mode === 'window' || open;
    const targetId = ruleId;
    const initObj = initialItem;
    const initFolder = presetFolder;
    if (!active) {
      wasBpEditorActive = false;
      lastBpTargetId = undefined;
      lastBpInitObj = undefined;
      lastBpInitFolder = undefined;
      return;
    }

    const sameTarget =
      wasBpEditorActive &&
      targetId === lastBpTargetId &&
      initObj === lastBpInitObj &&
      initFolder === lastBpInitFolder;
    if (sameTarget) return;

    wasBpEditorActive = true;
    lastBpTargetId = targetId;
    lastBpInitObj = initObj;
    lastBpInitFolder = initFolder;

    untrack(() => {
      if (initObj && initObj.id === targetId) {
        applyItem(initObj, initFolder);
        return;
      }
      if (!targetId && !initObj) {
        const pf = initFolder || (mode === 'window' ? consumePresetFolderSignal() : '');
        applyItem(null, pf);
        consumePrefillSignal(false);
        return;
      }
      void initFromStore(targetId, initFolder);
    });
  });

  $effect(() => {
    if (mode !== 'window') return;
    const onFocus = (): void => {
      if (!currentId) {
        const pf = consumePresetFolderSignal();
        if (pf) folder = pf;
        consumePrefillSignal(true);
      }
    };
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
    };
  });

  async function handleSave(closeAfter: boolean): Promise<boolean> {
    if (saving) return false;
    const trimmedUrl = urlPattern.trim();
    if (!trimmedUrl && !legacyFilter.trim()) {
      toast(t('bp.fill_url'));
      return false;
    }
    if (!onRequest && !onResponse) {
      toast(t('bp.pick_req_or_resp'));
      return false;
    }
    const wasEdit = Boolean(currentId);
    const payload = normalizeBreakpointItem(
      {
        id: currentId || newBreakpointId(),
        name: name.trim() || t('rl.unnamed'),
        enabled,
        method,
        urlPattern: trimmedUrl,
        filter: legacyFilter || undefined,
        onRequest,
        onResponse,
        folder,
        matchType: matchType || undefined,
      },
      t('rl.unnamed'),
    );

    saving = true;
    try {
      const res = await upsertBreakpoint(payload, wasEdit ? currentId : '');
      const savedItem = res.item ? normalizeBreakpointItem(res.item, t('rl.unnamed')) : payload;
      currentId = savedItem.id;
      enabled = savedItem.enabled;
      folder = savedItem.folder || '';
      baseline = snapshot();
      toast(wasEdit ? t('bp.saved') : t('bp.added'));
      onSaved?.(savedItem, wasEdit);
      if (closeAfter) {
        if (mode === 'modal') open = false;
        onClose?.();
      }
      return true;
    } catch (err) {
      if (isBreakpointGoneError(err)) {
        toast(t('bi.bp_missing'));
      } else {
        toastError(
          t('bp.save_fail_msg', { msg: err instanceof Error ? err.message : String(err) }),
          err,
        );
      }
      return false;
    } finally {
      saving = false;
    }
  }

  async function handleCancel(): Promise<void> {
    if (isDirty) {
      const ok = await confirmDialog({
        text: t('common.unsaved_confirm'),
        okText: t('common.discard_and_close'),
        cancelText: t('common.cancel'),
        okVariant: 'danger',
      });
      if (!ok) return;
    }
    if (mode === 'modal') open = false;
    onClose?.();
  }

  function handlePopout(): void {
    if (onPopout) {
      onPopout(currentId);
      return;
    }
    void shellOpen.breakpointEdit(currentId || undefined, {
      onUnavailable: () => toast(t('bi.no_bp_win')),
    });
  }

  $effect(() => {
    const active = mode === 'window' || open;
    if (!active) return;
    const unregister = registerSaveHandler({
      id: 'bp-editor-modal',
      priority: 40,
      canHandle: () => mode === 'window' || open,
      save: () => handleSave(false),
    });
    const onKeyDown = (e: KeyboardEvent): void => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      if (e.key.toLowerCase() !== 's') return;
      e.preventDefault();
      void handleSave(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      unregister();
      window.removeEventListener('keydown', onKeyDown);
    };
  });
</script>

{#snippet editorBody()}
  <div class="bp-editor-form" data-testid="bp-editor-form" aria-busy={loading}>
    <div class="bp-field">
      <label class="bp-field-label" for="bpEditorName">{t('wp.name_label')}</label>
      <input
        id="bpEditorName"
        type="text"
        class="bp-field-input"
        value={name}
        placeholder={t('rl.unnamed')}
        data-testid="bp-editor-name"
        oninput={(e) => {
          name = (e.currentTarget as HTMLInputElement).value;
        }}
      />
    </div>

    <div class="bp-field">
      <span class="bp-field-label">{t('col.cond')}</span>
      <div class="bp-match-row">
        <Qsel
          id="bpEditorMethod"
          selectTestid="bp-editor-method"
          options={methodOptions}
          bind:value={method}
          ariaLabel={t('fl.find_method')}
        />
        <MatchConditionField
          variant="url-wildcard"
          bind:value={urlPattern}
          placeholder="https://api.example.com/*"
          hint={t('htmlui.bp_url_hint')}
          testId="bp-editor-url"
        />
      </div>
    </div>

    {#if legacyFilter.trim()}
      <div class="bp-legacy-filter-note" data-testid="bp-editor-legacy-filter">
        <RuleStatusPill label={t('htmlui.perm_readonly')} tone="tertiary" />
        <code class="bp-legacy-filter-expr" data-tip={legacyFilter}>{legacyFilter}</code>
      </div>
    {/if}

    <div class="bp-field">
      <span class="bp-field-label">{t('bi.stage_lbl')}</span>
      <PhaseCheckboxes
        bind:req={onRequest}
        bind:resp={onResponse}
        reqLabel={t('col.req')}
        respLabel={t('col.resp')}
        requireOne={true}
        testId="bp-editor-phases"
      />
      <span class="bp-field-hint">{t('htmlui.bp_phase_hint')}</span>
    </div>
  </div>
{/snippet}

{#snippet editorFooter()}
  <button
    type="button"
    class="rm-btn"
    data-testid="bp-editor-cancel"
    onclick={() => void handleCancel()}
  >
    {t('common.cancel')}
  </button>
  <button
    type="button"
    class="rm-btn rm-btn-primary"
    disabled={saving || loading}
    data-testid="bp-editor-save"
    onclick={() => void handleSave(true)}
  >
    {isEdit ? t('common.save') : t('fx.add')}
  </button>
{/snippet}

{#if mode === 'window'}
  <section class="bp-editor-shell" data-testid="bp-editor-window">
    <header class="bp-editor-win-head">
      <h1 class="bp-editor-win-title">
        {modalTitle}{isDirty ? ' *' : ''}
      </h1>
    </header>
    {@render editorBody()}
    <footer class="bp-editor-foot">
      {@render editorFooter()}
    </footer>
  </section>
{:else}
  <ModalShell
    bind:open
    tier="compact"
    width="640px"
    title={modalTitle}
    dirty={isDirty}
    testId="bp-editor-modal"
    onPopout={handlePopout}
    onClose={() => onClose?.()}
  >
    {@render editorBody()}
    {#snippet footer()}
      {@render editorFooter()}
    {/snippet}
  </ModalShell>
{/if}
