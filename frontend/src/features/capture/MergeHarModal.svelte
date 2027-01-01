<script lang="ts">
  import type { FlowSummary } from '../../lib/flow-filter';
  import { t } from '../../lib/i18n.svelte';
  import ModalShell from '../../lib/ui/ModalShell.svelte';
  import { toast } from '../../lib/ui/toast';
  import { mergeHarFileTabs } from './flow-import-export';

  export interface MergeHarTabCandidate {
    key: string;
    batchId: string;
    name: string;
    path?: string;
    count: number;
    loaded: boolean;
    loading?: boolean;
    error?: string;
    flows?: FlowSummary[];
  }

  interface Props {
    open?: boolean;
    tabs: readonly MergeHarTabCandidate[];
    initialTabKey?: string;
    onEnsureLoaded?: (batchId: string) => Promise<{ flows?: FlowSummary[]; error?: string }>;
  }

  let {
    open = $bindable(false),
    tabs,
    initialTabKey = '',
    onEnsureLoaded,
  }: Props = $props();

  let checkedMap = $state<Record<string, boolean>>({});
  let busy = $state(false);

  $effect(() => {
    if (!open) return;
    const initialId = initialTabKey.startsWith('batch:') ? initialTabKey.slice(6) : '';
    const next: Record<string, boolean> = {};
    for (const tab of tabs) {
      next[tab.batchId] = Boolean(initialId && tab.batchId === initialId);
    }
    checkedMap = next;
    busy = false;
  });

  let selectedTabs = $derived(tabs.filter((x) => checkedMap[x.batchId]));
  let allChecked = $derived(tabs.length > 0 && selectedTabs.length === tabs.length);
  let loadingCount = $derived(selectedTabs.filter((x) => x.loading || !x.loaded).length);
  let totalCount = $derived(
    selectedTabs.reduce((sum, x) => sum + (x.loaded && !x.error ? x.count : 0), 0),
  );

  function toggleAll(on: boolean): void {
    const next: Record<string, boolean> = {};
    for (const tab of tabs) next[tab.batchId] = on;
    checkedMap = next;
  }

  async function handleMerge(): Promise<void> {
    if (busy) return;
    if (selectedTabs.length === 0) {
      toast(t('tse.merge_pick_one'));
      return;
    }
    busy = true;
    try {
      const prepared: Array<{ batchId: string; name: string; count: number }> = [];
      for (const tab of selectedTabs) {
        if (!tab.loaded && onEnsureLoaded) {
          const res = await onEnsureLoaded(tab.batchId);
          if (res?.error) {
            toast(`${tab.name}: ${res.error}`);
            return;
          }
          prepared.push({
            batchId: tab.batchId,
            name: tab.name,
            count: res?.flows?.length ?? tab.count,
          });
        } else {
          prepared.push({ batchId: tab.batchId, name: tab.name, count: tab.count });
        }
      }
      const res = await mergeHarFileTabs(prepared.map((p) => p.batchId));
      if (res.ok) {
        toast(
          t('tse.merged_ok', {
            n: res.entriesCount ?? totalCount,
            files: prepared.length,
          }),
        );
        open = false;
      } else if (res.error) {
        toast(res.error);
      }
    } finally {
      busy = false;
    }
  }
</script>

<ModalShell
  bind:open
  id="mergeHarDlg"
  testId="merge-har-modal"
  tier="compact"
  title={t('htmlui.merge_har')}
  width="min(520px, calc(100vw - 40px))"
>
  <div class="mh-wrap">
    <p class="mh-desc">{t('htmlui.merge_har_desc')}</p>

    <label class="mh-all">
      <input
        type="checkbox"
        data-testid="merge-har-select-all"
        checked={allChecked}
        onchange={(e) => toggleAll((e.currentTarget as HTMLInputElement).checked)}
      />
      <span>{t('fx.select_all')}</span>
    </label>

    <div class="mh-list" data-testid="merge-har-list">
      {#each tabs as tab (tab.batchId)}
        <label class="mh-row">
          <input
            type="checkbox"
            checked={Boolean(checkedMap[tab.batchId])}
            onchange={(e) => {
              checkedMap = {
                ...checkedMap,
                [tab.batchId]: (e.currentTarget as HTMLInputElement).checked,
              };
            }}
          />
          <span class="mh-name" data-tip={tab.path || undefined}>{tab.name}</span>
          <span class="mh-cnt wb-mono">
            {#if tab.error}
              {t('tse.read_fail')}
            {:else if tab.loaded}
              {t('tm.n_items', { n: tab.count })}
            {:else}
              {t('tse.loading')}
            {/if}
          </span>
        </label>
      {/each}
    </div>

    <div class="mh-hint">
      {#if selectedTabs.length === 0}
        {t('tse.merge_pick_one')}
      {:else if loadingCount > 0}
        {t('tse.merge_sel_loading', { n: selectedTabs.length })}
      {:else}
        {t('tse.merge_sel_total', { n: selectedTabs.length, total: totalCount })}
      {/if}
    </div>
  </div>

  {#snippet footer()}
    <button
      type="button"
      class="mh-btn"
      data-testid="merge-har-cancel"
      disabled={busy}
      onclick={() => (open = false)}
    >
      {t('common.cancel')}
    </button>
    <button
      type="button"
      class="mh-btn mh-btn-primary"
      data-testid="merge-har-ok"
      disabled={busy || selectedTabs.length === 0}
      onclick={() => void handleMerge()}
    >
      {busy ? t('tse.merging') : t('tse.merge_btn')}
    </button>
  {/snippet}
</ModalShell>

<style>
  .mh-wrap {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .mh-desc {
    margin: 0;
    font-size: var(--wb-fs-xs);
    color: var(--wb-on-surface-variant);
  }

  .mh-all {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--wb-fs-xs);
    font-weight: 600;
    cursor: pointer;
  }

  .mh-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
    max-height: 240px;
    overflow: auto;
    padding: 6px;
    border-radius: var(--wb-r-sm);
    border: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container-low);
  }

  .mh-row {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 5px 8px;
    border-radius: var(--wb-r-xs);
    cursor: pointer;
    font-size: var(--wb-fs-xs);
  }

  .mh-row:hover {
    background: var(--wb-surface-container);
  }

  .mh-name {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .mh-cnt {
    flex-shrink: 0;
    color: var(--wb-on-surface-variant);
  }

  .mh-hint {
    font-size: var(--wb-fs-xs);
    color: var(--wb-on-surface-variant);
  }

  .mh-btn {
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

  .mh-btn-primary {
    background: var(--wb-primary);
    color: var(--wb-on-primary);
    border-color: var(--wb-primary);
  }

  .mh-btn:disabled {
    opacity: 0.5;
    cursor: default;
  }
</style>
