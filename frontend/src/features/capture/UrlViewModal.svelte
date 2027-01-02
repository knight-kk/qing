<script lang="ts">
  import { flowURL, type FlowSummary } from '../../lib/flow-filter';
  import { t } from '../../lib/i18n.svelte';
  import { copyText } from '../../lib/ui/clipboard';
  import Icon from '../../lib/ui/Icon.svelte';
  import ModalShell from '../../lib/ui/ModalShell.svelte';

  interface Props {
    open?: boolean;
    flow: FlowSummary | null;
  }

  let { open = $bindable(false), flow }: Props = $props();

  let urlText = $derived(flow ? flowURL(flow) : '');

  interface QueryEntry {
    index: number;
    key: string;
    value: string;
  }

  let queryParams = $derived.by<QueryEntry[]>(() => {
    if (!urlText) return [];
    const qIdx = urlText.indexOf('?');
    if (qIdx < 0) return [];
    const search = urlText.slice(qIdx + 1).split('#')[0];
    if (!search) return [];
    const params = new URLSearchParams(search);
    const out: QueryEntry[] = [];
    let idx = 1;
    for (const [k, v] of params.entries()) {
      out.push({ index: idx++, key: k, value: v });
    }
    return out;
  });

  function handleCopyUrl(): void {
    copyText(urlText, t('qsc.copied_full_url'));
  }
</script>

<ModalShell
  bind:open
  id="urlViewDlg"
  testId="url-view-modal"
  tier="compact"
  title={t('qsc.e.flow_url_l')}
  width="min(580px, calc(100vw - 36px))"
  maxHeight="min(78vh, 640px)"
>
  <div class="uv-body">
    <div class="uv-section">
      <div class="uv-lbl-row">
        <span class="uv-lbl">{t('htmlui.full_url')}</span>
        {#if flow?.method}
          <span class="uv-method wb-mono">{flow.method}</span>
        {/if}
      </div>
      <textarea
        class="uv-textarea wb-mono"
        readonly
        rows="4"
        value={urlText}
        data-testid="url-view-text"
        aria-label={t('htmlui.full_url')}
      ></textarea>
    </div>

    {#if queryParams.length > 0}
      <div class="uv-section">
        <div class="uv-lbl-row">
          <span class="uv-lbl">{t('re.url_query')}</span>
          <span class="uv-cnt wb-mono">{t('ms.n_items', { n: queryParams.length })}</span>
        </div>
        <div class="uv-table-wrap" data-testid="url-view-query-table">
          <table class="uv-table">
            <thead>
              <tr>
                <th class="uv-th-idx">#</th>
                <th>{t('col.name')}</th>
                <th>{t('dbt.query_params')}</th>
              </tr>
            </thead>
            <tbody>
              {#each queryParams as entry (entry.index)}
                <tr>
                  <td class="uv-td-idx wb-mono">{entry.index}</td>
                  <td class="uv-td-key wb-mono">{entry.key}</td>
                  <td class="uv-td-val wb-mono">{entry.value}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      </div>
    {/if}
  </div>

  {#snippet footer()}
    <button
      type="button"
      class="uv-btn"
      data-testid="url-view-close"
      onclick={() => (open = false)}
    >
      {t('common.close')}
    </button>
    <button
      type="button"
      class="uv-btn uv-btn-primary"
      data-testid="url-view-copy"
      disabled={!urlText}
      onclick={handleCopyUrl}
    >
      <Icon name="ic_action_copy" size={14} />
      <span>{t('fa.copy_url')}</span>
    </button>
  {/snippet}
</ModalShell>

<style>
  .uv-body {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .uv-section {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .uv-lbl-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .uv-lbl {
    font-size: var(--wb-fs-xs);
    font-weight: 600;
    color: var(--wb-on-surface-variant);
  }

  .uv-method,
  .uv-cnt {
    font-size: var(--wb-fs-xs);
    padding: 1px 6px;
    border-radius: var(--wb-r-full);
    background: var(--wb-surface-container);
    color: var(--wb-on-surface-variant);
  }

  .uv-textarea {
    width: 100%;
    min-height: 76px;
    padding: 8px 10px;
    border-radius: var(--wb-r-sm);
    border: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container-low);
    color: var(--wb-on-surface);
    font-size: var(--wb-fs-xs);
    line-height: 1.5;
    resize: vertical;
    word-break: break-all;
    box-sizing: border-box;
    outline: none;
  }

  .uv-textarea:focus {
    border-color: var(--wb-primary);
  }

  .uv-table-wrap {
    max-height: 220px;
    overflow: auto;
    border-radius: var(--wb-r-sm);
    border: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container-lowest);
  }

  .uv-table {
    width: 100%;
    border-collapse: collapse;
    font-size: var(--wb-fs-xs);
  }

  .uv-table th {
    position: sticky;
    top: 0;
    text-align: left;
    padding: 6px 8px;
    background: var(--wb-surface-container-low);
    border-bottom: 1px solid var(--wb-outline-variant);
    color: var(--wb-on-surface-variant);
    font-weight: 600;
  }

  .uv-table td {
    padding: 5px 8px;
    border-bottom: 1px solid var(--wb-divider-subtle, var(--wb-outline-variant));
    vertical-align: top;
    word-break: break-all;
  }

  .uv-th-idx,
  .uv-td-idx {
    width: 32px;
    color: var(--wb-on-surface-variant);
    text-align: right;
  }

  .uv-td-key {
    width: 34%;
    color: var(--wb-primary);
    font-weight: 500;
  }

  .uv-btn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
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

  .uv-btn:hover:not(:disabled) {
    background: var(--wb-surface-container-high);
  }

  .uv-btn:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .uv-btn-primary {
    background: var(--wb-primary);
    color: var(--wb-on-primary);
    border-color: var(--wb-primary);
  }

  .uv-btn-primary:hover:not(:disabled) {
    background: var(--wb-accent-hover, var(--wb-primary));
    border-color: var(--wb-accent-hover, var(--wb-primary));
  }
</style>
