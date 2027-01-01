<script lang="ts">
  import { t } from '../../lib/i18n.svelte';
  import Icon from '../../lib/ui/Icon.svelte';
  import ModalShell from '../../lib/ui/ModalShell.svelte';
  import Popover from '../../lib/ui/Popover.svelte';
  import { toast } from '../../lib/ui/toast';
  import {
    AUTO_HIGHLIGHT_COLORS,
    countAutoHighlightConditions,
    createEmptyAutoHighlightConfig,
    fetchAutoHighlightConfig,
    HIGHLIGHT_HEX,
    HIGHLIGHT_LABEL_KEYS,
    saveAutoHighlightConfig,
    type AutoHighlightCategory,
    type AutoHighlightConfig,
    type HighlightColor,
  } from './flow-highlights';

  type AutoHighlightColor = Exclude<HighlightColor, ''>;
  const AUTO_HL_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] as const;
  const AUTO_HL_STATUSES = ['2xx', '3xx', '4xx', '5xx', '400', '401', '403', '404', '429', '500', '502', '503'] as const;

  interface Props {
    open?: boolean;
    onSaved?: (config: AutoHighlightConfig) => void;
  }

  let { open = $bindable(false), onSaved }: Props = $props();

  let cfg = $state<AutoHighlightConfig>(createEmptyAutoHighlightConfig());
  let baseJson = $state('');
  let activeColor = $state<AutoHighlightColor>('red');
  let typeLabels = $state<string[]>([]);
  let itcLabels = $state<string[]>([]);
  let loading = $state(false);
  let saving = $state(false);
  let warnMsg = $state('');

  let pickerOpen = $state(false);
  let pickerCat = $state<AutoHighlightCategory>('method');
  let pickerAnchor = $state<HTMLElement | null>(null);

  const CATEGORIES: ReadonlyArray<{ key: AutoHighlightCategory; label: () => string }> = [
    { key: 'method', label: () => t('fl.find_method') },
    { key: 'status', label: () => t('fl.find_status') },
    { key: 'type', label: () => t('fx.ah_type') },
    { key: 'interceptor', label: () => t('fl.find_interceptor') },
  ];

  $effect(() => {
    if (!open) {
      pickerOpen = false;
      baseJson = '';
      return;
    }
    loading = true;
    warnMsg = '';
    void fetchAutoHighlightConfig()
      .then((res) => {
        if (!open) return;
        if (!res) {
          warnMsg = t('fx.ah_load_fail', { msg: t('fx.empty_resp') });
          cfg = createEmptyAutoHighlightConfig();
        } else {
          cfg = res.config;
          typeLabels = res.typeLabels;
          itcLabels = res.itcLabels;
        }
        activeColor = 'red';
        baseJson = JSON.stringify(cfg);
      })
      .finally(() => {
        loading = false;
      });
  });

  let isDirty = $derived(Boolean(open && baseJson && JSON.stringify(cfg) !== baseJson));

  function colorCondCount(c: AutoHighlightColor): number {
    const r = cfg.colors[c];
    return r.method.length + r.status.length + r.type.length + r.interceptor.length;
  }

  function allValuesForCat(cat: AutoHighlightCategory): readonly string[] {
    switch (cat) {
      case 'method':
        return AUTO_HL_METHODS;
      case 'status':
        return AUTO_HL_STATUSES;
      case 'type':
        return typeLabels;
      case 'interceptor':
        return itcLabels;
    }
  }

  function remainingValues(cat: AutoHighlightCategory): string[] {
    const sel = cfg.colors[activeColor][cat];
    return allValuesForCat(cat).filter((v) => !sel.includes(v));
  }

  function removeValue(cat: AutoHighlightCategory, val: string): void {
    const prev = cfg.colors[activeColor][cat];
    cfg = {
      ...cfg,
      colors: {
        ...cfg.colors,
        [activeColor]: {
          ...cfg.colors[activeColor],
          [cat]: prev.filter((x) => x !== val),
        },
      },
    };
  }

  function addValue(cat: AutoHighlightCategory, val: string): void {
    const prev = cfg.colors[activeColor][cat];
    if (prev.includes(val)) return;
    cfg = {
      ...cfg,
      colors: {
        ...cfg.colors,
        [activeColor]: {
          ...cfg.colors[activeColor],
          [cat]: [...prev, val],
        },
      },
    };
    pickerOpen = false;
  }

  function openPicker(cat: AutoHighlightCategory, el: HTMLElement): void {
    pickerCat = cat;
    pickerAnchor = el;
    pickerOpen = true;
  }

  async function handleSave(): Promise<void> {
    if (saving) return;
    if (cfg.enabled && countAutoHighlightConditions(cfg) === 0) {
      warnMsg = t('fx.no_cond_configured');
      return;
    }
    warnMsg = '';
    saving = true;
    try {
      const res = await saveAutoHighlightConfig(cfg);
      if (!res.ok) {
        warnMsg = t('common.save_failed', { msg: res.error || '' });
        return;
      }
      baseJson = JSON.stringify(cfg);
      toast(t('fx.saved'));
      onSaved?.(cfg);
      open = false;
    } finally {
      saving = false;
    }
  }

  let pickerItems = $derived(remainingValues(pickerCat));
</script>

<ModalShell
  bind:open
  id="ahDlg"
  testId="auto-highlight-modal"
  tier="rule-list"
  title={t('htmlui.ah_config_title')}
  width="min(580px, calc(100vw - 40px))"
  dirty={isDirty}
>
  <div class="ah-wrap">
    <label class="ah-enable-row">
      <input
        type="checkbox"
        data-testid="ah-enabled-checkbox"
        checked={cfg.enabled}
        onchange={(e) => {
          cfg = { ...cfg, enabled: (e.currentTarget as HTMLInputElement).checked };
        }}
      />
      <span>{t('common.switch_label')}</span>
      {#if loading}
        <span class="ah-loading">{t('fl.loading')}</span>
      {/if}
    </label>

    <div class="ah-tabs" role="tablist">
      {#each AUTO_HIGHLIGHT_COLORS as col (col)}
        {@const cnt = colorCondCount(col)}
        {@const lblKey = HIGHLIGHT_LABEL_KEYS[col]}
        <button
          type="button"
          role="tab"
          class="ah-tab"
          class:ah-tab-on={activeColor === col}
          aria-selected={activeColor === col}
          data-testid={`ah-color-tab-${col}`}
          onclick={() => (activeColor = col)}
        >
          <span class="ah-dot" style:background={HIGHLIGHT_HEX[col]}></span>
          <span>{t(lblKey as Parameters<typeof t>[0])}</span>
          {#if cnt > 0}
            <span class="ah-cnt wb-mono">({cnt})</span>
          {/if}
        </button>
      {/each}
    </div>

    <div class="ah-fields" data-testid="ah-fields">
      {#each CATEGORIES as cat (cat.key)}
        {@const selected = cfg.colors[activeColor][cat.key]}
        {@const remain = remainingValues(cat.key)}
        <div class="ah-row">
          <span class="ah-lbl">{cat.label()}</span>
          <div class="ah-chips">
            {#if selected.length === 0}
              <button
                type="button"
                class="ah-add"
                data-testid={`ah-add-${cat.key}`}
                aria-label={t('fx.add_label_aria', { label: cat.label() })}
                onclick={(e) => openPicker(cat.key, e.currentTarget as HTMLElement)}
              >
                {t('fx.click_add_val')}
              </button>
            {:else}
              {#each selected as val (val)}
                <button
                  type="button"
                  class="ah-chip wb-mono"
                  data-testid={`ah-chip-${cat.key}-${val}`}
                  onclick={() => removeValue(cat.key, val)}
                >
                  <span>{val}</span>
                  <span class="ah-chip-x" aria-hidden="true">×</span>
                </button>
              {/each}
              {#if remain.length > 0}
                <button
                  type="button"
                  class="ah-plus"
                  data-testid={`ah-add-${cat.key}`}
                  data-tip={t('fx.add')}
                  aria-label={t('fx.add_label_aria', { label: cat.label() })}
                  onclick={(e) => openPicker(cat.key, e.currentTarget as HTMLElement)}
                >
                  +
                </button>
              {/if}
            {/if}
          </div>
        </div>
      {/each}
    </div>

    {#if warnMsg}
      <div class="ah-warn" role="alert" data-testid="ah-warn">
        <Icon name="ic_warning" size={14} />
        <span>{warnMsg}</span>
      </div>
    {/if}
  </div>

  {#snippet footer()}
    <button
      type="button"
      class="ah-btn"
      data-testid="ah-cancel"
      onclick={() => (open = false)}
    >
      {t('common.cancel')}
    </button>
    <button
      type="button"
      class="ah-btn ah-btn-primary"
      data-testid="ah-save"
      disabled={saving}
      onclick={() => void handleSave()}
    >
      {t('common.save')}
    </button>
  {/snippet}
</ModalShell>

<Popover bind:open={pickerOpen} anchor={pickerAnchor} testId="ah-picker-popover" minWidth="150px" maxHeight="220px">
  <div class="ah-picker-list" role="listbox">
    {#if pickerItems.length === 0}
      <div class="ah-picker-empty">{t('fx.no_more_options')}</div>
    {:else}
      {#each pickerItems as val (val)}
        <button
          type="button"
          class="ah-picker-item wb-mono"
          role="option"
          aria-selected="false"
          onclick={() => addValue(pickerCat, val)}
        >
          {val}
        </button>
      {/each}
    {/if}
  </div>
</Popover>

<style>
  .ah-wrap {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .ah-enable-row {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: var(--wb-fs-xs);
    font-weight: 500;
    cursor: pointer;
  }

  .ah-loading {
    color: var(--wb-primary);
  }

  .ah-tabs {
    display: flex;
    align-items: center;
    gap: 4px;
    flex-wrap: wrap;
    border-bottom: 1px solid var(--wb-outline-variant);
    padding-bottom: 8px;
  }

  .ah-tab {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 26px;
    padding: 0 10px;
    border-radius: var(--wb-r-full);
    border: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container-low);
    color: var(--wb-on-surface-variant);
    font-size: var(--wb-fs-xs);
    cursor: pointer;
  }

  .ah-tab-on {
    background: var(--wb-primary-container);
    color: var(--wb-on-primary-container);
    border-color: var(--wb-primary);
    font-weight: 600;
  }

  .ah-dot {
    width: 9px;
    height: 9px;
    border-radius: var(--wb-r-full);
    flex-shrink: 0;
  }

  .ah-cnt {
    opacity: 0.72;
  }

  .ah-fields {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .ah-row {
    display: flex;
    align-items: flex-start;
    gap: 10px;
  }

  .ah-lbl {
    width: 72px;
    flex-shrink: 0;
    padding-top: 4px;
    font-size: var(--wb-fs-xs);
    font-weight: 600;
    color: var(--wb-on-surface-variant);
  }

  .ah-chips {
    flex: 1 1 auto;
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
  }

  .ah-add {
    height: 24px;
    padding: 0 8px;
    border-radius: var(--wb-r-xs);
    border: 1px dashed var(--wb-outline-variant);
    background: transparent;
    color: var(--wb-on-surface-variant);
    font-size: var(--wb-fs-xs);
    cursor: pointer;
  }

  .ah-add:hover {
    border-color: var(--wb-primary);
    color: var(--wb-primary);
  }

  .ah-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 24px;
    padding: 0 8px;
    border-radius: var(--wb-r-full);
    border: 1px solid color-mix(in srgb, var(--wb-primary) 30%, transparent);
    background: var(--wb-primary-container);
    color: var(--wb-on-primary-container);
    font-size: var(--wb-fs-xs);
    cursor: pointer;
  }

  .ah-chip-x {
    opacity: 0.7;
  }

  .ah-plus {
    width: 24px;
    height: 24px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: var(--wb-r-full);
    border: 1px dashed var(--wb-outline-variant);
    background: transparent;
    color: var(--wb-on-surface-variant);
    cursor: pointer;
  }

  .ah-warn {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 6px 10px;
    border-radius: var(--wb-r-sm);
    background: var(--wb-warning-container);
    color: var(--wb-warning);
    font-size: var(--wb-fs-xs);
  }

  .ah-picker-list {
    display: flex;
    flex-direction: column;
    padding: 4px;
    gap: 2px;
  }

  .ah-picker-empty {
    padding: 6px 8px;
    font-size: var(--wb-fs-xs);
    color: var(--wb-on-surface-variant);
  }

  .ah-picker-item {
    text-align: left;
    padding: 5px 8px;
    border: 0;
    border-radius: var(--wb-r-xs);
    background: transparent;
    color: var(--wb-on-surface);
    font-size: var(--wb-fs-xs);
    cursor: pointer;
  }

  .ah-picker-item:hover {
    background: var(--wb-surface-container-high);
  }

  .ah-btn {
    height: 30px;
    padding: 0 12px;
    border-radius: var(--wb-r-sm);
    border: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container);
    color: var(--wb-on-surface);
    font-size: var(--wb-fs-xs);
    font-weight: 500;
    cursor: pointer;
  }

  .ah-btn-primary {
    background: var(--wb-primary);
    color: var(--wb-on-primary);
    border-color: var(--wb-primary);
  }
</style>
