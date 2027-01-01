<script lang="ts">
  import { t, type I18nKey } from '../../lib/i18n.svelte';
  import Icon from '../../lib/ui/Icon.svelte';
  import Popover from '../../lib/ui/Popover.svelte';
  import Qsel, { type QselOption } from '../../lib/ui/Qsel.svelte';
  import { toast } from '../../lib/ui/toast';
  import {
    createSearchRule,
    FIND_BODY_FIELDS,
    FIND_FIELDS,
    FIND_MAX_RULES,
    FIND_OPS,
    FIND_OPS_TWO,
    FIND_PICK_FIELDS,
    getPickValues,
    isSearchRuleActive,
    type SearchField,
    type SearchOp,
    type SearchProgressStatus,
    type SearchRule,
  } from './structured-search';

  interface Props {
    rules: SearchRule[];
    orMode: boolean;
    progress?: SearchProgressStatus;
    onChange: (rules: SearchRule[], orMode: boolean) => void;
    onTriggerSearch?: () => void;
  }

  let {
    rules,
    orMode,
    progress,
    onChange,
    onTriggerSearch,
  }: Props = $props();

  let pickRowIdx = $state(-1);
  let pickAnchor = $state<HTMLElement | null>(null);
  let pickOpen = $state(false);

  const fieldOptions: QselOption[] = FIND_FIELDS.map((f) => ({
    value: f.value,
    text: 'staticLabel' in f && f.staticLabel ? f.staticLabel : t((f as { labelKey: I18nKey }).labelKey),
  }));

  function opsForField(field: SearchField): QselOption[] {
    const src = FIND_PICK_FIELDS.has(field) ? FIND_OPS_TWO : FIND_OPS;
    return src.map((o) => ({ value: o.value, text: t(o.labelKey as I18nKey) }));
  }

  function updateRow(idx: number, patch: Partial<SearchRule>): void {
    const next = rules.map((r, i) => (i === idx ? { ...r, ...patch } : r));
    onChange(next, orMode);
  }

  function changeField(idx: number, nextField: SearchField): void {
    const wasPick = FIND_PICK_FIELDS.has(rules[idx].field);
    const isPick = FIND_PICK_FIELDS.has(nextField);
    let op = rules[idx].op;
    let value = rules[idx].value;
    if (isPick) {
      if (op !== 'contains' && op !== 'ncontains') op = 'contains';
      if (!wasPick) value = [];
    } else if (wasPick) {
      value = '';
    }
    updateRow(idx, { field: nextField, op, value });
  }

  function addRow(): void {
    if (rules.length >= FIND_MAX_RULES) {
      toast(t('ms.max_rules_tip', { max: FIND_MAX_RULES }));
      return;
    }
    onChange([...rules, createSearchRule()], orMode);
  }

  function removeRow(idx: number): void {
    if (rules.length <= 1) {
      onChange([createSearchRule()], false);
      return;
    }
    const next = rules.filter((_, i) => i !== idx);
    onChange(next, orMode);
  }

  function togglePickValue(idx: number, val: string): void {
    const cur = Array.isArray(rules[idx]?.value) ? (rules[idx].value as string[]) : [];
    const next = cur.includes(val) ? cur.filter((x) => x !== val) : [...cur, val];
    updateRow(idx, { value: next });
  }

  function openPicker(idx: number, el: HTMLElement): void {
    pickRowIdx = idx;
    pickAnchor = el;
    pickOpen = true;
  }

  let activeRuleCount = $derived(rules.filter(isSearchRuleActive).length);
  let pickChoices = $derived(
    pickRowIdx >= 0 && rules[pickRowIdx]
      ? getPickValues(rules[pickRowIdx].field, t)
      : [],
  );
  let pickSelected = $derived(
    pickRowIdx >= 0 && rules[pickRowIdx] && Array.isArray(rules[pickRowIdx].value)
      ? (rules[pickRowIdx].value as string[])
      : [],
  );
</script>

<div class="ssb-wrap" data-testid="wb-structured-search">
  {#each rules as rule, idx (idx)}
    {@const isPick = FIND_PICK_FIELDS.has(rule.field)}
    {@const showDeep = FIND_BODY_FIELDS.has(rule.field)}
    {@const selectedArr = Array.isArray(rule.value) ? rule.value : []}
    <div class="ssb-row" data-testid="wb-ss-row" data-row-idx={idx}>
      <input
        type="checkbox"
        class="ssb-chk"
        checked={rule.enabled}
        data-testid={`wb-ss-enable-${idx}`}
        data-tip={t('ms.enable_cond_tip')}
        aria-label={t('ms.enable_cond_tip')}
        onchange={(e) => updateRow(idx, { enabled: (e.currentTarget as HTMLInputElement).checked })}
      />

      <div class="ssb-field-sel">
        <Qsel
          options={fieldOptions}
          value={rule.field}
          selectTestid={`wb-ss-field-${idx}`}
          ariaLabel={t('ms.filter_field_tip')}
          onchange={(v) => changeField(idx, v as SearchField)}
        />
      </div>

      <div class="ssb-op-sel">
        <Qsel
          options={opsForField(rule.field)}
          value={rule.op}
          selectTestid={`wb-ss-op-${idx}`}
          ariaLabel={t('ms.cond_op_tip')}
          onchange={(v) => updateRow(idx, { op: v as SearchOp })}
        />
      </div>

      {#if isPick}
        <div class="ssb-pick-box" data-testid={`wb-ss-pick-${idx}`}>
          {#each selectedArr as tag (tag)}
            <button
              type="button"
              class="ssb-tag wb-mono"
              onclick={() => togglePickValue(idx, tag)}
            >
              <span>{tag}</span>
              <span aria-hidden="true">×</span>
            </button>
          {/each}
          <button
            type="button"
            class="ssb-pick-btn"
            data-testid={`wb-ss-pick-open-${idx}`}
            onclick={(e) => openPicker(idx, e.currentTarget as HTMLElement)}
          >
            {selectedArr.length === 0 ? t('fx.click_add_val') : '+'}
          </button>
        </div>
      {:else}
        <input
          type="text"
          class="ssb-val-input wb-mono"
          data-testid={`wb-ss-val-${idx}`}
          placeholder={t('ms.search_content_ph')}
          aria-label={t('ms.search_content_ph')}
          value={String(rule.value ?? '')}
          oninput={(e) => updateRow(idx, { value: (e.currentTarget as HTMLInputElement).value })}
          onkeydown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              onTriggerSearch?.();
            }
          }}
        />

        <button
          type="button"
          class="ssb-mini-tog wb-mono"
          class:ssb-mini-tog-on={rule.cs}
          data-testid={`wb-ss-cs-${idx}`}
          data-tip={t('ms.match_case_tip')}
          aria-pressed={rule.cs}
          onclick={() => updateRow(idx, { cs: !rule.cs })}
        >
          Aa
        </button>

        {#if showDeep}
          <button
            type="button"
            class="ssb-mini-tog"
            class:ssb-mini-tog-on={rule.deep}
            data-testid={`wb-ss-deep-${idx}`}
            data-tip={t('ms.deep_search_tip')}
            aria-pressed={rule.deep}
            onclick={() => updateRow(idx, { deep: !rule.deep })}
          >
            <Icon name="ic_action_dig" size={12} />
          </button>
        {/if}
      {/if}

      {#if idx === 0 && activeRuleCount > 1}
        <button
          type="button"
          class="ssb-logic-btn"
          class:ssb-logic-or={orMode}
          data-testid="wb-ss-logic"
          data-tip={t('ms.or_mode_tip')}
          aria-pressed={orMode}
          onclick={() => onChange(rules, !orMode)}
        >
          {orMode ? 'OR' : 'AND'}
        </button>
      {/if}

      <div class="ssb-row-acts">
        {#if idx === rules.length - 1 && rules.length < FIND_MAX_RULES}
          <button
            type="button"
            class="ssb-act-btn"
            data-testid="wb-ss-add"
            data-tip={t('ms.add_cond_tip')}
            aria-label={t('ms.add_cond_tip')}
            onclick={addRow}
          >
            +
          </button>
        {/if}
        {#if rules.length > 1 || isSearchRuleActive(rule)}
          <button
            type="button"
            class="ssb-act-btn"
            data-testid={`wb-ss-remove-${idx}`}
            data-tip={t('ms.del_item_tip')}
            aria-label={t('ms.del_item_tip')}
            onclick={() => removeRow(idx)}
          >
            −
          </button>
        {/if}
      </div>
    </div>
  {/each}

  {#if progress?.visible}
    <div
      id="stFind"
      class="ssb-progress wb-mono"
      class:ssb-progress-err={Boolean(progress.error)}
      data-testid="wb-search-progress"
    >
      {progress.text}
    </div>
  {/if}
</div>

<Popover bind:open={pickOpen} anchor={pickAnchor} testId="wb-ss-pick-popover" minWidth="150px" maxHeight="220px">
  <div class="ssb-pop-list" role="listbox">
    {#each pickChoices as val (val)}
      {@const picked = pickSelected.includes(val)}
      <button
        type="button"
        class="ssb-pop-item wb-mono"
        class:ssb-pop-item-on={picked}
        role="option"
        aria-selected={picked}
        onclick={() => {
          if (pickRowIdx >= 0) togglePickValue(pickRowIdx, val);
        }}
      >
        <span class="ssb-pop-tick">{picked ? '✓' : ''}</span>
        <span>{val}</span>
      </button>
    {/each}
  </div>
</Popover>

<style>
  .ssb-wrap {
    display: flex;
    flex-direction: column;
    gap: 5px;
    padding: 6px 10px;
    background: var(--wb-surface-container-low);
    border-top: 1px solid var(--wb-divider-subtle, var(--wb-outline-variant));
  }

  .ssb-row {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }

  .ssb-chk {
    cursor: pointer;
    flex-shrink: 0;
  }

  .ssb-field-sel {
    width: 112px;
    flex-shrink: 0;
  }

  .ssb-op-sel {
    width: 112px;
    flex-shrink: 0;
  }

  .ssb-val-input {
    flex: 1 1 160px;
    min-width: 120px;
    height: 26px;
    padding: 0 8px;
    border-radius: var(--wb-r-sm);
    border: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container-lowest);
    color: var(--wb-on-surface);
    font-size: var(--wb-fs-xs);
    outline: none;
  }

  .ssb-val-input:focus {
    border-color: var(--wb-primary);
    box-shadow: 0 0 0 2px var(--wb-focus-ring);
  }

  .ssb-pick-box {
    flex: 1 1 180px;
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px;
    min-height: 26px;
    padding: 2px 6px;
    border-radius: var(--wb-r-sm);
    border: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container-lowest);
  }

  .ssb-tag {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    height: 20px;
    padding: 0 6px;
    border-radius: var(--wb-r-full);
    border: 0;
    background: var(--wb-primary-container);
    color: var(--wb-on-primary-container);
    font-size: var(--wb-fs-xs);
    cursor: pointer;
  }

  .ssb-pick-btn {
    height: 20px;
    padding: 0 6px;
    border-radius: var(--wb-r-xs);
    border: 1px dashed var(--wb-outline-variant);
    background: transparent;
    color: var(--wb-on-surface-variant);
    font-size: var(--wb-fs-xs);
    cursor: pointer;
  }

  .ssb-mini-tog,
  .ssb-logic-btn,
  .ssb-act-btn {
    height: 24px;
    min-width: 26px;
    padding: 0 6px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: var(--wb-r-xs);
    border: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container-lowest);
    color: var(--wb-on-surface-variant);
    font-size: var(--wb-fs-xs);
    cursor: pointer;
  }

  .ssb-mini-tog-on,
  .ssb-logic-or {
    background: var(--wb-primary-container);
    color: var(--wb-on-primary-container);
    border-color: var(--wb-primary);
    font-weight: 600;
  }

  .ssb-row-acts {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }

  .ssb-progress {
    font-size: var(--wb-fs-xs);
    color: var(--wb-on-surface-variant);
    padding-top: 2px;
  }

  .ssb-progress-err {
    color: var(--wb-error);
  }

  .ssb-pop-list {
    display: flex;
    flex-direction: column;
    padding: 4px;
    gap: 2px;
  }

  .ssb-pop-item {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 5px 8px;
    border: 0;
    border-radius: var(--wb-r-xs);
    background: transparent;
    color: var(--wb-on-surface);
    font-size: var(--wb-fs-xs);
    text-align: left;
    cursor: pointer;
  }

  .ssb-pop-item:hover {
    background: var(--wb-surface-container-high);
  }

  .ssb-pop-item-on {
    color: var(--wb-primary);
    font-weight: 600;
  }

  .ssb-pop-tick {
    width: 12px;
    flex-shrink: 0;
  }
</style>
