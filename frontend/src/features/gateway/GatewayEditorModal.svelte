<script lang="ts">
  import { t } from '../../lib/i18n.svelte';
  import Icon from '../../lib/ui/Icon.svelte';
  import ModalShell from '../../lib/ui/ModalShell.svelte';
  import { toast } from '../../lib/ui/toast';
  import {
    MatchConditionField,
    SegmentedControl,
    formatFolderOptions,
    type RepeaterItem,
    type SegmentedOption,
  } from '../rules';
  import '../rules/rules.css';
  import {
    GATEWAY_ACTIONS_BY_LAYER,
    GATEWAY_RULE_TYPES_BY_LAYER,
    coerceGatewayEntryForLayer,
    createBlankGatewayEntry,
    gatewayEntrySnapshot,
    loadKnownApps,
    normalizeGatewayAction,
    normalizeGatewayEntry,
    normalizeGatewayRuleType,
    shouldShowInListOption,
    type GatewayAction,
    type GatewayEntry,
    type GatewayLayer,
    type GatewayRuleType,
    type KnownAppItem,
  } from './gateway-api';

  interface Props {
    open?: boolean;
    entry?: GatewayEntry | null;
    isNew?: boolean;
    folders: readonly string[];
    defaultFolder?: string;
    onSave: (entry: GatewayEntry, wasNew: boolean) => Promise<boolean>;
    onDelete?: (entry: GatewayEntry) => void;
    onClose?: () => void;
  }

  let {
    open = $bindable(false),
    entry = null,
    isNew = false,
    folders = [],
    defaultFolder = '',
    onSave,
    onDelete,
    onClose,
  }: Props = $props();

  let draft = $state<GatewayEntry>(createBlankGatewayEntry());
  let repeaterItems = $state<RepeaterItem[]>([]);
  let knownApps = $state<KnownAppItem[]>([]);
  let saving = $state(false);
  let formError = $state('');
  let baseline = $state('');
  let editIsNew = $state(false);

  const actionLabelKey = (action: GatewayAction, layer: GatewayLayer): string => {
    if (action === 'allow') return 'gw.act_allow';
    if (action === 'bypass') return 'gw.act_bypass';
    if (action === 'block') return layer === 'l4' ? 'gw.act_block' : 'gw.act_block_out';
    if (action === 'blockIn') return 'gw.act_block_in';
    if (action === 'suspend') return 'gw.act_suspend';
    return 'gw.act_suspend_in';
  };

  const actionDescKey = (action: GatewayAction, layer: GatewayLayer): string => {
    if (action === 'allow') return 'gw.desc_allow';
    if (action === 'bypass') return 'gw.desc_bypass';
    if (action === 'block') return layer === 'l4' ? 'gw.desc_block' : 'gw.desc_block_out';
    if (action === 'blockIn') return 'gw.desc_block_in';
    if (action === 'suspend') return 'gw.desc_suspend';
    return 'gw.desc_suspend_in';
  };

  const ruleTypeLabel = (rt: GatewayRuleType): string => {
    if (rt === 'domain') return t('fx.domain');
    if (rt === 'ip') return 'IP/CIDR';
    if (rt === 'app') return t('fc.app');
    if (rt === 'http') return 'HTTP';
    return 'WebSocket';
  };

  const layerOptions = $derived<SegmentedOption[]>([
    { value: 'l7', label: 'L7', tip: t('htmlui.gw_layer_l7'), testId: 'gw-layer-l7' },
    { value: 'l4', label: 'L4', tip: t('htmlui.gw_layer_l4'), testId: 'gw-layer-l4' },
  ]);

  const actionOptions = $derived<SegmentedOption[]>(
    GATEWAY_ACTIONS_BY_LAYER[draft.layer].map((act) => ({
      value: act,
      label: t(actionLabelKey(act, draft.layer) as 'gw.act_allow'),
      testId: `gw-action-${act}`,
    })),
  );

  const ruleTypeOptions = $derived<SegmentedOption[]>(
    GATEWAY_RULE_TYPES_BY_LAYER[draft.layer].map((rt) => ({
      value: rt,
      label: ruleTypeLabel(rt),
      testId: `gw-rt-${rt}`,
    })),
  );

  const actionDescription = $derived(
    t(actionDescKey(draft.action, draft.layer) as 'gw.desc_allow'),
  );

  const showInListVisible = $derived(shouldShowInListOption(draft.action));

  const folderOptions = $derived(formatFolderOptions(folders, t('rl.root_dir')));

  const matcherPlaceholder = $derived.by(() => {
    if (draft.ruleType === 'app') return t('gw.ph_app');
    if (draft.ruleType === 'ip') return t('gw.ph_ip');
    if (draft.ruleType === 'domain') return t('gw.ph_domain');
    return '*example.com/*';
  });

  const appSuggestions = $derived(
    draft.ruleType === 'app' ? knownApps.map((it) => it.value) : [],
  );

  const dirty = $derived(open && baseline !== '' && gatewayEntrySnapshot(draft) !== baseline);

  function syncDraftRulesFromRepeater(items: RepeaterItem[]): void {
    draft = {
      ...draft,
      rules: items.map((it) => ({
        method: '',
        url: it.value,
        wildcard: true,
        enabled: it.enabled,
      })),
    };
    if (formError) formError = '';
  }

  function hydrateFromEntry(src: GatewayEntry | null, nextIsNew: boolean): void {
    const baseEntry = src
      ? normalizeGatewayEntry(src)
      : createBlankGatewayEntry({ folder: defaultFolder });
    if (baseEntry.rules.length === 0) {
      baseEntry.rules = [{ method: '', url: '', wildcard: true, enabled: true }];
    }
    draft = baseEntry;
    repeaterItems = baseEntry.rules.map((r, idx) => ({
      id: `gwm-${Date.now()}-${idx}`,
      enabled: r.enabled !== false,
      value: r.url || '',
    }));
    editIsNew = nextIsNew;
    formError = '';
    baseline = gatewayEntrySnapshot(baseEntry);
    if (baseEntry.ruleType === 'app') {
      void loadKnownApps().then((apps) => {
        knownApps = apps;
      });
    }
  }

  let wasOpen = false;
  let lastSig = '';

  $effect(() => {
    const sig = entry ? `${entry.id}:${entry.rules.length}:${isNew}` : `new:${defaultFolder}`;
    if (open && (!wasOpen || sig !== lastSig)) {
      wasOpen = true;
      lastSig = sig;
      hydrateFromEntry(entry, isNew || !entry);
    } else if (!open && wasOpen) {
      wasOpen = false;
      lastSig = '';
      baseline = '';
      formError = '';
    }
  });

  function handleLayerChange(nextRaw: string): void {
    const nextLayer: GatewayLayer = nextRaw === 'l4' ? 'l4' : 'l7';
    if (nextLayer === draft.layer) return;
    const prevRt = draft.ruleType;
    draft = coerceGatewayEntryForLayer(draft, nextLayer);
    if (draft.ruleType === 'app' && prevRt !== 'app') {
      void loadKnownApps().then((apps) => {
        knownApps = apps;
      });
    }
  }

  function handleActionChange(nextRaw: string): void {
    const action = normalizeGatewayAction(nextRaw, draft.layer);
    draft = {
      ...draft,
      action,
      showInList: shouldShowInListOption(action) ? draft.showInList : false,
    };
  }

  function handleRuleTypeChange(nextRaw: string): void {
    const rt = normalizeGatewayRuleType(nextRaw, draft.layer);
    draft = { ...draft, ruleType: rt };
    formError = '';
    if (rt === 'app') {
      void loadKnownApps().then((apps) => {
        knownApps = apps;
      });
    }
  }

  async function submit(closeAfter: boolean): Promise<void> {
    if (saving) return;
    formError = '';
    let nextRules = draft.rules.map((r) => ({ ...r, url: r.url.trim() }));
    if (draft.ruleType === 'app') {
      nextRules = nextRules.filter((r) => r.url.length > 0);
      if (nextRules.length === 0) {
        formError = t('gw.app_empty_err');
        toast(formError);
        return;
      }
    }
    const payload = normalizeGatewayEntry({
      ...draft,
      name: draft.name.trim(),
      rules: nextRules,
      showInList: shouldShowInListOption(draft.action) ? draft.showInList : false,
    });

    saving = true;
    try {
      const ok = await onSave(payload, editIsNew);
      if (!ok) return;
      draft = payload;
      repeaterItems = (payload.rules.length > 0
        ? payload.rules
        : [{ method: '', url: '', wildcard: true, enabled: true }]
      ).map((r, idx) => ({
        id: `gwm-${Date.now()}-${idx}`,
        enabled: r.enabled !== false,
        value: r.url || '',
      }));
      editIsNew = false;
      baseline = gatewayEntrySnapshot(payload);
      if (closeAfter) {
        open = false;
        onClose?.();
      }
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
</script>

<ModalShell
  bind:open
  tier="compact"
  width="700px"
  id="gwDlg"
  testId="gateway-editor-modal"
  title={editIsNew ? t('rl.new_rule') : t('htmlui.gw_rule_title')}
  {dirty}
  dirtyMessage={t('gw.discard_confirm')}
  initialFocus="#gwDlgName"
  onClose={() => onClose?.()}
>
  <div class="gw-dlg-body" onkeydown={handleKeydown} role="presentation">
    <label class="gw-field">
      <span class="gw-label">{t('col.name')}</span>
      <input
        id="gwDlgName"
        type="text"
        class="rm-input gw-input-ui"
        bind:value={draft.name}
        placeholder={t('rewrite.name_ph')}
        data-testid="gw-name-input"
      />
    </label>

    <div class="gw-row-inline">
      <div class="gw-field">
        <span class="gw-label">L7 / L4</span>
        <SegmentedControl
          options={layerOptions}
          value={draft.layer}
          ariaLabel="L7 / L4"
          testId="gw-layer-seg"
          onChange={handleLayerChange}
        />
      </div>

      <label class="gw-field gw-folder-field">
        <span class="gw-label">{t('htmlui.itc_folder')}</span>
        <select
          id="gwDlgFolder"
          class="rm-input gw-input-ui"
          bind:value={draft.folder}
          data-testid="gw-folder-select"
        >
          {#each folderOptions as opt (opt.value)}
            <option value={opt.value}>{opt.label}</option>
          {/each}
        </select>
      </label>
    </div>

    <div class="gw-field">
      <span class="gw-label">{t('col.act')}</span>
      <SegmentedControl
        options={actionOptions}
        value={draft.action}
        ariaLabel={t('col.act')}
        testId="gw-action-seg"
        onChange={handleActionChange}
      />
      <span id="gwDlgActionDesc" class="gw-action-desc" data-testid="gw-action-desc">
        {actionDescription}
      </span>
    </div>

    <div class="gw-field">
      <span class="gw-label">{t('htmlui.gw_rule_type')}</span>
      <SegmentedControl
        options={ruleTypeOptions}
        value={draft.ruleType}
        ariaLabel={t('htmlui.gw_rule_type')}
        testId="gw-rt-seg"
        onChange={handleRuleTypeChange}
      />
    </div>

    <div class="gw-field">
      <span class="gw-label">{t('col.cond')}</span>
      <MatchConditionField
        variant="multi-repeater"
        items={repeaterItems}
        placeholder={matcherPlaceholder}
        suggestions={appSuggestions}
        addLabel={t('htmlui.gw_add_matcher')}
        testId="gw-matchers"
        onItemsChange={(next) => {
          repeaterItems = next;
          syncDraftRulesFromRepeater(next);
        }}
      />
      {#if draft.ruleType === 'app' && knownApps.length === 0}
        <span class="gw-hint-line">{t('gw.app_pick_empty')}</span>
      {/if}
      {#if formError}
        <div class="gw-err-slot" data-testid="gw-form-error" aria-live="polite">
          <Icon name="ic_warning" size={13} />
          <span>{formError}</span>
        </div>
      {/if}
    </div>

    <div class="gw-checks">
      <label class="gw-check-item">
        <input
          id="gwDlgEnabled"
          type="checkbox"
          class="rm-chk-input"
          bind:checked={draft.enabled}
          data-testid="gw-enabled-chk"
        />
        <span>{t('htmlui.gw_enable_rule')}</span>
      </label>

      {#if showInListVisible}
        <label class="gw-check-item" id="gwDlgShowInListRow" data-testid="gw-show-in-list-row">
          <input
            id="gwDlgShowInList"
            type="checkbox"
            class="rm-chk-input"
            bind:checked={draft.showInList}
            data-testid="gw-show-in-list-chk"
          />
          <span>{t('htmlui.gw_show_in_list')}</span>
        </label>
      {/if}
    </div>
  </div>

  {#snippet footer()}
    <div class="gw-dlg-foot">
      <div>
        {#if !editIsNew && entry && onDelete}
          <button
            type="button"
            class="rm-btn gw-btn-danger"
            disabled={saving}
            data-testid="gw-delete-btn"
            onclick={() => {
              if (!entry) return;
              open = false;
              onDelete(entry);
            }}
          >
            <Icon name="ic_action_delete" size={13} />
            <span>{t('common.delete')}</span>
          </button>
        {/if}
      </div>
      <div class="gw-dlg-foot-right">
        <button
          type="button"
          id="gwDlgCancel"
          class="rm-btn"
          disabled={saving}
          data-testid="gw-cancel-btn"
          onclick={() => {
            open = false;
            onClose?.();
          }}
        >
          {t('common.cancel')}
        </button>
        <button
          type="button"
          id="gwDlgSave"
          class="rm-btn rm-btn-primary"
          disabled={saving}
          data-testid="gw-save-btn"
          onclick={() => void submit(true)}
        >
          {editIsNew ? t('fx.add') : t('common.save')}
        </button>
      </div>
    </div>
  {/snippet}
</ModalShell>

<style>
  .gw-dlg-body {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 4px 2px;
  }

  .gw-row-inline {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
  }

  .gw-folder-field {
    flex: 1 1 220px;
  }

  .gw-field {
    display: flex;
    flex-direction: column;
    gap: 5px;
    min-width: 0;
  }

  .gw-label {
    font-size: var(--wb-fs-sm);
    font-weight: 600;
    color: var(--wb-on-surface);
  }

  .gw-input-ui {
    font-family: var(--wb-font-ui);
  }

  .gw-action-desc,
  .gw-hint-line {
    font-size: var(--wb-fs-xs);
    color: var(--wb-on-surface-variant);
    line-height: 1.4;
  }

  .gw-err-slot {
    display: flex;
    align-items: center;
    gap: 5px;
    font-size: var(--wb-fs-xs);
    color: var(--wb-error);
  }

  .gw-checks {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 8px 10px;
    border-radius: var(--wb-r-sm);
    background: var(--wb-surface-container-low);
    border: 1px solid var(--wb-outline-variant);
  }

  .gw-check-item {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: var(--wb-fs-sm);
    color: var(--wb-on-surface);
    cursor: pointer;
    user-select: none;
  }

  .gw-dlg-foot {
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .gw-dlg-foot-right {
    display: inline-flex;
    align-items: center;
    gap: 8px;
  }

  .gw-btn-danger {
    color: var(--wb-error);
    border-color: color-mix(in srgb, var(--wb-error) 35%, var(--wb-outline-variant));
  }

  .gw-btn-danger:hover:not(:disabled) {
    background: var(--wb-error-container);
    color: var(--wb-on-error-container);
  }
</style>
