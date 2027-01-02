<script lang="ts">
  import { t } from '../../lib/i18n.svelte';
  import Icon from '../../lib/ui/Icon.svelte';
  import ModalShell from '../../lib/ui/ModalShell.svelte';
  import { toast, toastError } from '../../lib/ui/toast';
  import {
    MatchConditionField,
    SegmentedControl,
    formatFolderOptions,
    type SegmentedOption,
  } from '../rules';
  import '../rules/rules.css';
  import {
    createBlankMirrorRule,
    isTargetRelatedErrorMessage,
    mirrorRuleSnapshot,
    normalizeMirrorRule,
    normalizeMirrorStrategy,
    upsertMirrorRule,
    validateMirrorDraft,
    type MirrorRule,
    type MirrorStrategy,
  } from './mirror-api';

  interface Props {
    open?: boolean;
    rule?: MirrorRule | null;
    folders: readonly string[];
    defaultFolder?: string;
    initialFilter?: string;
    onSaved?: (saved: MirrorRule, wasNew: boolean) => void;
    onDelete?: (rule: MirrorRule) => void;
    onClose?: () => void;
  }

  let {
    open = $bindable(false),
    rule = null,
    folders = [],
    defaultFolder = '',
    initialFilter = '',
    onSaved,
    onDelete,
    onClose,
  }: Props = $props();

  let editingId = $state<string | null>(null);
  let name = $state('');
  let filter = $state('');
  let target = $state('');
  let folder = $state('');
  let headerHost = $state<MirrorStrategy>('mirror');
  let sni = $state<MirrorStrategy>('mirror');
  let enabled = $state(true);
  let baseline = $state('');

  let saving = $state(false);
  let filterValid = $state(true);
  let filterError = $state('');
  let targetError = $state('');

  const isEdit = $derived(editingId !== null);

  const currentSnapshot = $derived(
    mirrorRuleSnapshot({ name, filter, target, folder, headerHost, sni }),
  );
  const dirty = $derived(open && baseline !== '' && currentSnapshot !== baseline);

  const folderOptions = $derived(formatFolderOptions(folders, t('mr.uncategorized')));

  const hostOptions = $derived<SegmentedOption[]>([
    { value: 'mirror', label: t('htmlui.itc_host_mirror'), testId: 'mirror-host-mirror' },
    { value: 'connect', label: t('htmlui.itc_host_orig'), testId: 'mirror-host-connect' },
    { value: 'preserve', label: t('htmlui.itc_host_keep'), testId: 'mirror-host-preserve' },
  ]);

  const sniOptions = $derived<SegmentedOption[]>([
    { value: 'mirror', label: t('htmlui.itc_sni_mirror'), testId: 'mirror-sni-mirror' },
    { value: 'connect', label: t('htmlui.itc_sni_orig'), testId: 'mirror-sni-connect' },
    { value: 'preserve', label: t('htmlui.itc_host_keep'), testId: 'mirror-sni-preserve' },
  ]);

  let wasOpen = false;
  let lastRuleId: string | null | undefined = undefined;

  $effect(() => {
    const incomingId = rule ? rule.id : null;
    if (open && (!wasOpen || incomingId !== lastRuleId)) {
      wasOpen = true;
      lastRuleId = incomingId;
      const base = rule
        ? normalizeMirrorRule(rule)
        : createBlankMirrorRule(defaultFolder, initialFilter);
      editingId = rule ? base.id : null;
      name = base.name;
      filter = base.filter;
      target = base.target;
      folder = base.folder;
      headerHost = base.headerHost;
      sni = base.sni;
      enabled = base.enabled;
      filterValid = true;
      filterError = '';
      targetError = '';
      baseline = mirrorRuleSnapshot({ name, filter, target, folder, headerHost, sni });
    } else if (!open && wasOpen) {
      wasOpen = false;
      lastRuleId = undefined;
      baseline = '';
      filterError = '';
      targetError = '';
    }
  });

  function clearTargetError(): void {
    if (targetError) targetError = '';
  }

  function handleFilterValidation(valid: boolean, err: string): void {
    filterValid = valid;
    if (!valid && err) {
      filterError = err;
    } else if (valid) {
      filterError = '';
    }
  }

  async function submit(closeAfter: boolean): Promise<void> {
    if (saving) return;
    if (filterValid) {
      filterError = '';
    }
    targetError = '';

    const check = validateMirrorDraft({ filter, target });
    if (!check.ok) {
      if (check.filterErrKey) {
        filterError = t(check.filterErrKey as 'mr.fill_filter');
      }
      if (check.targetErrKey) {
        targetError = t(check.targetErrKey as 'mr.fill_target' | 'mr.target_http');
      }
      toast(filterError || targetError);
      return;
    }
    if (!filterValid && filterError) {
      toast(filterError);
      return;
    }

    const wasNew = editingId === null;
    const prevId = editingId ?? '';
    const draft = normalizeMirrorRule({
      id: editingId ?? undefined,
      kind: 'mirror',
      enabled,
      name: name.trim(),
      folder,
      filter: filter.trim(),
      target: target.trim(),
      headerHost,
      sni,
      certCN: 'preserve',
    });

    saving = true;
    try {
      const saved = await upsertMirrorRule(draft, prevId);
      editingId = saved.id;
      name = saved.name;
      filter = saved.filter;
      target = saved.target;
      folder = saved.folder;
      headerHost = saved.headerHost;
      sni = saved.sni;
      enabled = saved.enabled;
      baseline = mirrorRuleSnapshot({ name, filter, target, folder, headerHost, sni });
      onSaved?.(saved, wasNew);
      toast(wasNew ? t('mr.created_rule') : t('mr.saved_changes'));
      if (closeAfter) {
        open = false;
        onClose?.();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (isTargetRelatedErrorMessage(msg)) {
        targetError = msg;
      } else {
        filterError = msg;
      }
      toastError(t('common.save_failed', { msg }), err);
    } finally {
      saving = false;
    }
  }

  function handleKeydown(e: KeyboardEvent): void {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 's') {
      e.preventDefault();
      e.stopPropagation();
      void submit(false);
    }
  }

  function handleDeleteClick(): void {
    if (!rule) return;
    open = false;
    onDelete?.(rule);
  }
</script>

<ModalShell
  bind:open
  tier="compact"
  width="660px"
  id="itcDlg"
  testId="mirror-editor-modal"
  title={isEdit ? t('mr.edit_mirror') : t('mr.new_mirror')}
  {dirty}
  initialFocus="#mirrorDlgFilter input"
  onClose={() => onClose?.()}
>
  <div class="mr-dlg-body" onkeydown={handleKeydown} role="presentation">
    <div class="mr-dlg-note" data-testid="mirror-editor-note">
      <Icon name="ic_state_info" size={14} />
      <span>{t('mr.desc_mirror')}</span>
    </div>

    <label class="mr-field">
      <span class="mr-label">{t('col.name')}</span>
      <input
        id="itcDlgName"
        type="text"
        class="rm-input mr-input-ui"
        bind:value={name}
        placeholder={t('rewrite.name_ph')}
        data-testid="mirror-name-input"
      />
    </label>

    <div class="mr-field" id="mirrorDlgFilter">
      <div class="mr-label-row">
        <span class="mr-label">{t('col.cond')} <span class="mr-req">*</span></span>
        <span class="mr-label-hint">{t('htmlui.itc_match_req_hint')}</span>
      </div>
      <MatchConditionField
        variant="filter-expr"
        bind:value={filter}
        placeholder={t('htmlui.itc_match_ph')}
        testId="mirror-filter-field"
        hideErrorText={true}
        onValueChange={() => {
          if (filterError) filterError = '';
        }}
        onValidationChange={handleFilterValidation}
      />
      <div
        id="itcDlgFilterErr"
        class="mr-err-slot"
        data-testid="mirror-filter-error"
        aria-live="polite"
      >
        {#if filterError}
          <Icon name="ic_warning" size={13} />
          <span>{filterError}</span>
        {/if}
      </div>
    </div>

    <div class="mr-field" id="itcDlgTargetField">
      <div class="mr-label-row">
        <label class="mr-label" for="itcDlgTarget">
          {t('mr.col_target')} <span class="mr-req">*</span>
        </label>
        <span class="mr-label-hint">http(s)://host[:port][/prefix]</span>
      </div>
      <input
        id="itcDlgTarget"
        type="text"
        class="rm-input"
        class:has-error={Boolean(targetError)}
        bind:value={target}
        placeholder="https://staging.example.com"
        autocomplete="off"
        data-testid="mirror-target-input"
        oninput={clearTargetError}
      />
      <div
        id="itcDlgTargetErr"
        class="mr-err-slot"
        data-testid="mirror-target-error"
        aria-live="polite"
      >
        {#if targetError}
          <Icon name="ic_warning" size={13} />
          <span>{targetError}</span>
        {/if}
      </div>
    </div>

    <div class="mr-policy-grid" id="itcDlgPolicyField">
      <div class="mr-field">
        <span class="mr-label">{t('htmlui.itc_host_hdr')}</span>
        <SegmentedControl
          options={hostOptions}
          value={headerHost}
          ariaLabel={t('htmlui.itc_host_hdr')}
          testId="mirror-host-seg"
          onChange={(next) => {
            headerHost = normalizeMirrorStrategy(next);
          }}
        />
      </div>

      <div class="mr-field">
        <span class="mr-label">{t('htmlui.itc_sni_lbl')}</span>
        <SegmentedControl
          options={sniOptions}
          value={sni}
          ariaLabel={t('htmlui.itc_sni_lbl')}
          testId="mirror-sni-seg"
          onChange={(next) => {
            sni = normalizeMirrorStrategy(next);
          }}
        />
      </div>

      <div class="mr-field">
        <span class="mr-label">{t('ds.tls_cn')}</span>
        <div
          class="mr-locked-field"
          id="itcDlgCertCN"
          data-value="preserve"
          aria-readonly="true"
          data-testid="mirror-cert-cn-locked"
        >
          <Icon name="ic_editor_locked" size={13} />
          <span>{t('htmlui.itc_cn_keep')}</span>
          <span class="mr-locked-chip">preserve</span>
        </div>
        <span class="mr-hint-line" data-testid="mirror-cert-cn-hint">
          {t('mirror.cert_cn_locked')}
        </span>
      </div>
    </div>

    <label class="mr-field" id="itcDlgFolderField">
      <span class="mr-label">{t('htmlui.itc_folder')}</span>
      <select
        id="itcDlgFolder"
        class="rm-input mr-input-ui mr-select"
        bind:value={folder}
        data-testid="mirror-folder-select"
      >
        {#each folderOptions as opt (opt.value)}
          <option value={opt.value}>{opt.label}</option>
        {/each}
      </select>
    </label>

    <div class="mr-tls-note">
      {t('htmlui.itc_cn_hint')}
    </div>
  </div>

  {#snippet footer()}
    <div class="mr-dlg-foot">
      <div>
        {#if isEdit && onDelete}
          <button
            type="button"
            id="itcDlgDel"
            class="rm-btn mr-btn-danger"
            disabled={saving}
            data-testid="mirror-delete-btn"
            onclick={handleDeleteClick}
          >
            <Icon name="ic_action_delete" size={13} />
            <span>{t('common.delete')}</span>
          </button>
        {/if}
      </div>
      <div class="mr-dlg-foot-right">
        <button
          type="button"
          id="itcDlgCancel"
          class="rm-btn"
          disabled={saving}
          data-testid="mirror-cancel-btn"
          onclick={() => {
            open = false;
            onClose?.();
          }}
        >
          {t('common.cancel')}
        </button>
        <button
          type="button"
          id="itcDlgOk"
          class="rm-btn rm-btn-primary"
          disabled={saving}
          data-testid="mirror-save-btn"
          onclick={() => void submit(true)}
        >
          {isEdit ? t('common.save') : t('fx.add')}
        </button>
      </div>
    </div>
  {/snippet}
</ModalShell>

<style>
  .mr-dlg-body {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 4px 2px;
  }

  .mr-dlg-note {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 10px;
    border-radius: var(--wb-r-sm);
    background: var(--wb-surface-container-low);
    border: 1px solid var(--wb-outline-variant);
    color: var(--wb-on-surface-variant);
    font-size: var(--wb-fs-sm);
    line-height: 1.45;
  }

  .mr-field {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }

  .mr-label-row {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 8px;
  }

  .mr-label {
    font-size: var(--wb-fs-sm);
    font-weight: 600;
    color: var(--wb-on-surface);
  }

  .mr-label-hint {
    font-size: var(--wb-fs-xs);
    color: var(--wb-on-surface-variant);
  }

  .mr-req {
    color: var(--wb-error);
  }

  .mr-input-ui {
    font-family: var(--wb-font-ui);
  }

  .mr-select {
    cursor: pointer;
  }

  .mr-err-slot {
    min-height: 16px;
    display: flex;
    align-items: center;
    gap: 5px;
    font-size: var(--wb-fs-xs);
    line-height: 16px;
    color: var(--wb-error);
  }

  .mr-policy-grid {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 10px 12px;
    border-radius: var(--wb-r-sm);
    background: var(--wb-surface-container-lowest);
    border: 1px solid var(--wb-outline-variant);
  }

  .mr-locked-field {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    height: 30px;
    padding: 0 10px;
    border-radius: var(--wb-r-sm);
    background: var(--wb-surface-container-high);
    border: 1px dashed var(--wb-outline);
    color: var(--wb-on-surface-variant);
    font-size: var(--wb-fs-sm);
    cursor: not-allowed;
    user-select: none;
  }

  .mr-locked-chip {
    margin-left: auto;
    padding: 1px 6px;
    border-radius: var(--wb-r-xs);
    background: var(--wb-surface-container);
    color: var(--wb-on-surface-variant);
    font-family: var(--wb-font-mono);
    font-size: 11px;
  }

  .mr-hint-line {
    font-size: var(--wb-fs-xs);
    color: var(--wb-on-surface-variant);
    line-height: 1.4;
  }

  .mr-tls-note {
    padding: 7px 10px;
    border-radius: var(--wb-r-sm);
    background: var(--wb-warning-container);
    color: var(--wb-on-warning-container);
    font-size: var(--wb-fs-xs);
    line-height: 1.45;
  }

  .mr-dlg-foot {
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .mr-dlg-foot-right {
    display: inline-flex;
    align-items: center;
    gap: 8px;
  }

  .mr-btn-danger {
    color: var(--wb-error);
    border-color: color-mix(in srgb, var(--wb-error) 35%, var(--wb-outline-variant));
  }

  .mr-btn-danger:hover:not(:disabled) {
    background: var(--wb-error-container);
    color: var(--wb-on-error-container);
  }
</style>
