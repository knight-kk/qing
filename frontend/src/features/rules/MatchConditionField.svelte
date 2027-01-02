<script module lang="ts">
  export type { RepeaterItem } from './rule-ui-types';
</script>

<script lang="ts">
  import { postJSON } from '../../lib/api/http';
  import type { RepeaterItem } from './rule-ui-types';
  import { t } from '../../lib/i18n.svelte';
  import Icon from '../../lib/ui/Icon.svelte';

  interface ValidateResponse {
    ok: boolean;
    error?: string;
  }

  interface Props {
    variant: 'url-wildcard' | 'filter-expr' | 'multi-repeater';
    value?: string;
    items?: RepeaterItem[];
    placeholder?: string;
    hint?: string;
    disabled?: boolean;
    suggestions?: readonly string[];
    debounceMs?: number;
    testId?: string;
    addLabel?: string;
    hideErrorText?: boolean;
    onValueChange?: (next: string) => void;
    onItemsChange?: (next: RepeaterItem[]) => void;
    onValidationChange?: (valid: boolean, error: string) => void;
  }

  let {
    variant,
    value = $bindable(''),
    items = $bindable<RepeaterItem[]>([]),
    placeholder,
    hint = '',
    disabled = false,
    suggestions = [],
    debounceMs = 280,
    testId = 'rm-match-field',
    addLabel,
    hideErrorText = false,
    onValueChange,
    onItemsChange,
    onValidationChange,
  }: Props = $props();

  const datalistId = `rm-dl-${Math.random().toString(36).slice(2, 9)}`;

  let validState = $state<'idle' | 'checking' | 'ok' | 'err'>('idle');
  let errorMsg = $state('');
  let validateTimer: ReturnType<typeof setTimeout> | null = null;
  let validateSeq = 0;

  function scheduleValidate(expr: string): void {
    if (variant !== 'filter-expr') return;
    if (validateTimer) {
      clearTimeout(validateTimer);
      validateTimer = null;
    }
    const trimmed = expr.trim();
    if (!trimmed) {
      validState = 'idle';
      errorMsg = '';
      onValidationChange?.(true, '');
      return;
    }
    validState = 'checking';
    const seq = ++validateSeq;
    validateTimer = setTimeout(() => {
      void postJSON<ValidateResponse>('/api/filter/validate', { filter: trimmed })
        .then((res) => {
          if (seq !== validateSeq) return;
          if (res && res.ok) {
            validState = 'ok';
            errorMsg = '';
            onValidationChange?.(true, '');
          } else {
            validState = 'err';
            errorMsg = res?.error || t('filter.expr_invalid');
            onValidationChange?.(false, errorMsg);
          }
        })
        .catch(() => {
          if (seq !== validateSeq) return;
          validState = 'idle';
          errorMsg = '';
        });
    }, debounceMs);
  }

  $effect(() => {
    if (variant === 'filter-expr') {
      scheduleValidate(value);
    }
    return () => {
      if (validateTimer) {
        clearTimeout(validateTimer);
        validateTimer = null;
      }
    };
  });

  function handleInput(next: string): void {
    value = next;
    onValueChange?.(next);
  }

  function addItem(): void {
    const next: RepeaterItem[] = [
      ...items,
      { id: `mi-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, enabled: true, value: '' },
    ];
    items = next;
    onItemsChange?.(next);
  }

  function updateItem(id: string, patch: Partial<RepeaterItem>): void {
    const next = items.map((it) => (it.id === id ? { ...it, ...patch } : it));
    items = next;
    onItemsChange?.(next);
  }

  function removeItem(id: string): void {
    const next = items.filter((it) => it.id !== id);
    items = next;
    onItemsChange?.(next);
  }
</script>

<div class="rm-match-field" data-testid={testId} data-variant={variant}>
  {#if variant === 'multi-repeater'}
    <div class="rm-repeater">
      {#each items as item, idx (item.id)}
        <div class="rm-repeater-row" data-testid={`${testId}-row-${idx}`}>
          <input
            type="checkbox"
            class="rm-chk-input"
            checked={item.enabled}
            {disabled}
            aria-label={t('rl.enable')}
            onchange={(e) =>
              updateItem(item.id, { enabled: (e.currentTarget as HTMLInputElement).checked })}
          />
          <input
            type="text"
            class="rm-input"
            value={item.value}
            {placeholder}
            {disabled}
            list={suggestions.length > 0 ? datalistId : undefined}
            oninput={(e) => updateItem(item.id, { value: (e.currentTarget as HTMLInputElement).value })}
          />
          <button
            type="button"
            class="rm-btn rm-btn-icon rm-btn-ghost"
            {disabled}
            aria-label={t('gw.del_item')}
            data-tip={t('gw.del_item')}
            onclick={() => removeItem(item.id)}
          >
            <Icon name="ic_action_remove" />
          </button>
        </div>
      {/each}

      {#if suggestions.length > 0}
        <datalist id={datalistId}>
          {#each suggestions as sug (sug)}
            <option value={sug}></option>
          {/each}
        </datalist>
      {/if}

      <button
        type="button"
        class="rm-btn rm-repeater-add"
        {disabled}
        data-testid={`${testId}-add`}
        onclick={addItem}
      >
        <Icon name="ic_action_add" />
        <span>{addLabel ?? t('rl.add_rule')}</span>
      </button>
    </div>
    {#if hint}
      <div class="rm-match-status-slot">
        <span class="rm-match-hint">{hint}</span>
      </div>
    {/if}
  {:else}
    <input
      type="text"
      class="rm-input"
      class:has-error={variant === 'filter-expr' && validState === 'err'}
      class:is-valid={variant === 'filter-expr' && validState === 'ok'}
      value={value}
      placeholder={placeholder ?? (variant === 'filter-expr' ? t('sc.filter_ph') : '')}
      {disabled}
      list={suggestions.length > 0 ? datalistId : undefined}
      data-testid={`${testId}-input`}
      oninput={(e) => handleInput((e.currentTarget as HTMLInputElement).value)}
    />
    {#if suggestions.length > 0}
      <datalist id={datalistId}>
        {#each suggestions as sug (sug)}
          <option value={sug}></option>
        {/each}
      </datalist>
    {/if}
    {#if variant === 'filter-expr' || hint}
      <div class="rm-match-status-slot" data-testid={`${testId}-status`} aria-live="polite">
        {#if variant === 'filter-expr' && validState === 'err'}
          {#if !hideErrorText}
            <span class="rm-match-error">{errorMsg}</span>
          {/if}
        {:else if variant === 'filter-expr' && validState === 'checking'}
          <span class="rm-match-hint">{t('fl.searching')}</span>
        {:else if variant === 'filter-expr' && validState === 'ok'}
          <span class="rm-match-ok">{t('common.done')}</span>
        {:else if hint}
          <span class="rm-match-hint">{hint}</span>
        {/if}
      </div>
    {/if}
  {/if}
</div>
