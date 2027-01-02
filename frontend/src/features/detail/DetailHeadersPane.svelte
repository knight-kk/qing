<script lang="ts">
  // Dual-Mode KV / Headers / Query / Trailers / 1xx Early Hints Pane (M1-Parity #21)
  // - Table / Text dual mode
  // - Sort: default / A->Z / Z->A
  // - Search with Regex + Case-Sensitive toggles & match stepping
  // - Copy row, Copy all text, Copy as JSON
  // - Single-click or expand button opens KvOverlay; inline smart decode chips
  import type { EarlyHint, HeaderPair } from '../../lib/flow-detail';
  import { t } from '../../lib/i18n.svelte';
  import { copyText } from '../../lib/ui/clipboard';
  import Icon from '../../lib/ui/Icon.svelte';
  import { detectSmartDecode } from './qjson-core';

  interface Props {
    rows: readonly HeaderPair[];
    earlyHints?: readonly EarlyHint[];
    side: 'req' | 'resp';
    testId?: string;
    filterTestId?: string;
    emptyText?: string;
    onInspectKv?: (title: string, value: string, isKey?: boolean) => void;
  }

  let {
    rows,
    earlyHints = [],
    side,
    testId,
    filterTestId,
    emptyText,
    onInspectKv,
  }: Props = $props();

  let mode = $state<'table' | 'text'>('table');
  let sortMode = $state<'default' | 'asc' | 'desc'>('default');
  let query = $state('');
  let useRegex = $state(false);
  let caseSensitive = $state(false);
  let activeMatchIdx = $state(0);

  let matcher = $derived.by<{ test: (s: string) => boolean; error: string }>(() => {
    const q = query.trim();
    if (!q) return { test: () => true, error: '' };
    if (useRegex) {
      try {
        const re = new RegExp(q, caseSensitive ? '' : 'i');
        return { test: (s: string) => re.test(s), error: '' };
      } catch (err) {
        return { test: () => false, error: err instanceof Error ? err.message : t('common.regex_error') };
      }
    }
    const needle = caseSensitive ? q : q.toLowerCase();
    return {
      test: (s: string) => (caseSensitive ? s : s.toLowerCase()).includes(needle),
      error: '',
    };
  });

  let sortedRows = $derived.by<HeaderPair[]>(() => {
    const base = [...rows];
    if (sortMode === 'asc') base.sort((a, b) => a[0].localeCompare(b[0]));
    else if (sortMode === 'desc') base.sort((a, b) => b[0].localeCompare(a[0]));
    return base;
  });

  let filteredRows = $derived.by<HeaderPair[]>(() => {
    if (!query.trim()) return sortedRows;
    if (matcher.error) return [];
    return sortedRows.filter(([k, v]) => matcher.test(k) || matcher.test(v));
  });

  let matchCount = $derived(query.trim() ? filteredRows.length : 0);
  let safeMatchIdx = $derived(matchCount > 0 ? activeMatchIdx % matchCount : 0);
  let rawText = $derived(filteredRows.map(([k, v]) => `${k}: ${v}`).join('\n'));

  function cycleSort(): void {
    sortMode = sortMode === 'default' ? 'asc' : sortMode === 'asc' ? 'desc' : 'default';
  }

  function stepMatch(delta: number): void {
    if (matchCount <= 0) return;
    activeMatchIdx = (safeMatchIdx + delta + matchCount) % matchCount;
  }

  function copyJson(): void {
    const obj: Record<string, string | string[]> = {};
    for (const [k, v] of filteredRows) {
      if (k in obj) {
        const cur = obj[k];
        obj[k] = Array.isArray(cur) ? [...cur, v] : [cur, v];
      } else {
        obj[k] = v;
      }
    }
    copyText(JSON.stringify(obj, null, 2));
  }

  let sortTip = $derived(
    sortMode === 'asc' ? t('df.sort_asc') : sortMode === 'desc' ? t('df.sort_desc') : t('df.sort_default'),
  );
  let sortIcon = $derived<'ic_action_sort_up' | 'ic_action_sort_down' | 'ic_action_sort'>(
    sortMode === 'asc' ? 'ic_action_sort_up' : sortMode === 'desc' ? 'ic_action_sort_down' : 'ic_action_sort',
  );

  function shouldSkipRowClick(e: MouseEvent): boolean {
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, a, input, select, .dhp-smart')) return true;
    const sel = typeof window !== 'undefined' ? window.getSelection()?.toString() : '';
    return Boolean(sel && sel.trim().length > 0);
  }
</script>

<div class="dhp" data-testid={testId || `detail-headers-${side}`}>
  {#if rows.length > 0}
    <div class="dhp-bar">
      <label class="dhp-search" class:dhp-search-err={Boolean(matcher.error)}>
        <Icon name="ui_search" />
        <input
          type="text"
          class="dhp-input"
          data-testid={filterTestId || `wb-detail-headers-filter-${side}`}
          placeholder={t('df.filter_kv_ph')}
          aria-label={t('df.filter_kv_ph')}
          bind:value={query}
          onkeydown={(e) => {
            if (e.key === 'Enter') stepMatch(e.shiftKey ? -1 : 1);
          }}
        />
        {#if matchCount > 0}
          <span class="dhp-cnt wb-mono wb-tabular">{safeMatchIdx + 1}/{matchCount}</span>
          <button type="button" class="dhp-mini" aria-label={t('common.prev_match')} data-tip={t('common.prev_match')} onclick={() => stepMatch(-1)}>
            <Icon name="ui_arrow_up" />
          </button>
          <button type="button" class="dhp-mini" aria-label={t('common.next_match')} data-tip={t('common.next_match')} onclick={() => stepMatch(1)}>
            <Icon name="ui_arrow_down" />
          </button>
        {/if}
        {#if query}
          <button type="button" class="dhp-mini" aria-label={t('common.clear_search')} data-tip={t('common.clear_search')} onclick={() => (query = '')}>
            <Icon name="ic_close" />
          </button>
        {/if}
      </label>

      <div class="dhp-tools">
        <button
          type="button"
          class="dhp-tbtn"
          class:dhp-tbtn-on={caseSensitive}
          aria-pressed={caseSensitive}
          data-tip={t('common.case_sensitive')}
          aria-label={t('common.case_sensitive')}
          onclick={() => (caseSensitive = !caseSensitive)}
        >Aa</button>
        <button
          type="button"
          class="dhp-tbtn"
          class:dhp-tbtn-on={useRegex}
          aria-pressed={useRegex}
          data-tip={t('common.regex')}
          aria-label={t('common.regex')}
          onclick={() => (useRegex = !useRegex)}
        >.*</button>
        <button
          type="button"
          class="dhp-tbtn"
          data-tip={sortTip}
          aria-label={sortTip}
          onclick={cycleSort}
        >
          <Icon name={sortIcon} />
        </button>
        <button
          type="button"
          class="dhp-tbtn"
          class:dhp-tbtn-on={mode === 'text'}
          data-tip={mode === 'table' ? t('diff.fmt_raw') : t('di.ws_view_table')}
          aria-label={mode === 'table' ? t('diff.fmt_raw') : t('di.ws_view_table')}
          onclick={() => (mode = mode === 'table' ? 'text' : 'table')}
        >
          <Icon name={mode === 'table' ? 'ic_action_raw' : 'ic_action_table'} />
        </button>
        <button
          type="button"
          class="dhp-tbtn"
          data-tip={t('df.copy_as_json')}
          aria-label={t('df.copy_as_json')}
          onclick={copyJson}
        >
          <Icon name="ic_code_json" />
        </button>
        <button
          type="button"
          class="dhp-tbtn"
          data-tip={t('df.kv_copy_view')}
          aria-label={t('df.kv_copy_view')}
          onclick={() => copyText(rawText)}
        >
          <Icon name="ic_action_copy" />
        </button>
      </div>
    </div>
  {/if}

  {#if matcher.error}
    <div class="dhp-err">{t('common.regex_error')}: {matcher.error}</div>
  {/if}

  <div class="dhp-body">
    {#if earlyHints.length > 0 && rows.length === 0}
      <div class="dhp-hints">
        {#each earlyHints as eh, hi (`eh-${hi}-${eh.code}`)}
          <div class="dhp-hint-card">
            <div class="dhp-hint-head wb-mono">
              {t('dbt.item_seq_prefix', { i: hi + 1 })} {t('dbt.status_code_n', { code: eh.code })} {eh.status || ''}
            </div>
            {#if !eh.headers || eh.headers.length === 0}
              <div class="dhp-empty-sm">{t('dbt.early_hint_empty')}</div>
            {:else}
              <table class="dhp-table">
                <tbody>
                  {#each eh.headers as [k, v], i (`eh-${hi}-${i}-${k}`)}
                    <tr>
                      <th class="wb-mono">{k}</th>
                      <td class="wb-mono wb-break">{v}</td>
                    </tr>
                  {/each}
                </tbody>
              </table>
            {/if}
          </div>
        {/each}
      </div>
    {:else if filteredRows.length === 0}
      <div class="dhp-empty">{emptyText || (side === 'resp' ? t('dbt.no_resp_headers') : t('df.kv_empty'))}</div>
    {:else if mode === 'text'}
      <pre class="dhp-raw wb-mono">{rawText}</pre>
    {:else}
      <table class="dhp-table">
        <tbody>
          {#each filteredRows as [k, v], i (`${side}-h-${i}-${k}`)}
            {@const isActive = matchCount > 0 && i === safeMatchIdx}
            {@const smart = detectSmartDecode(v)}
            <tr
              class:dhp-row-active={isActive}
              class:dhp-row-clickable={Boolean(onInspectKv)}
              onclick={(e) => {
                if (!onInspectKv || shouldSkipRowClick(e)) return;
                onInspectKv(k, v, false);
              }}
            >
              <th class="wb-mono">{k}</th>
              <td class="wb-mono wb-break">
                <span>{v}</span>
                {#if smart}
                  <button
                    type="button"
                    class="dhp-smart"
                    data-tip={smart.decoded.slice(0, 160)}
                    onclick={(e) => {
                      e.stopPropagation();
                      if (onInspectKv) {
                        onInspectKv(`${k} (${smart.label})`, smart.decoded, false);
                      } else {
                        copyText(smart.decoded);
                      }
                    }}
                  >
                    {smart.label}
                  </button>
                {/if}
              </td>
              <td class="dhp-act">
                {#if onInspectKv}
                  <button
                    type="button"
                    class="dhp-mini"
                    aria-label={t('df.kv_expand')}
                    data-tip={t('df.kv_expand')}
                    onclick={(e) => {
                      e.stopPropagation();
                      onInspectKv?.(k, v, false);
                    }}
                  >
                    <Icon name="ic_action_expand" />
                  </button>
                {/if}
                <button
                  type="button"
                  class="dhp-mini"
                  aria-label={t('common.copy')}
                  data-tip={t('common.copy')}
                  onclick={(e) => {
                    e.stopPropagation();
                    copyText(`${k}: ${v}`);
                  }}
                >
                  <Icon name="ic_action_copy" />
                </button>
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    {/if}
  </div>
</div>

<style>
  .dhp {
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }

  .dhp-bar {
    flex-shrink: 0;
    padding: 5px 8px;
    display: flex;
    align-items: center;
    gap: 6px;
    border-bottom: 1px solid var(--wb-divider-subtle, var(--wb-outline-variant));
    background: var(--wb-surface-container-lowest);
  }

  .dhp-search {
    flex: 1 1 auto;
    min-width: 0;
    height: 26px;
    padding: 0 4px 0 8px;
    display: flex;
    align-items: center;
    gap: 4px;
    border-radius: var(--wb-r-sm);
    background: var(--wb-surface-container-low);
    border: 1px solid var(--wb-outline-variant);
  }

  .dhp-search-err {
    border-color: var(--wb-error);
  }

  .dhp-search :global(svg) {
    width: 13px;
    height: 13px;
    flex-shrink: 0;
    color: var(--wb-on-surface-variant);
  }

  .dhp-input {
    flex: 1 1 auto;
    min-width: 0;
    border: 0;
    background: transparent;
    color: var(--wb-on-surface);
    font-size: var(--wb-fs-xs);
    outline: none;
  }

  .dhp-cnt {
    font-size: var(--wb-fs-xs);
    color: var(--wb-primary);
    white-space: nowrap;
  }

  .dhp-tools {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    flex-shrink: 0;
  }

  .dhp-tbtn {
    min-width: 24px;
    height: 24px;
    padding: 0 4px;
    border: 1px solid transparent;
    border-radius: var(--wb-r-xs);
    background: transparent;
    color: var(--wb-on-surface-variant);
    font-size: 11px;
    font-weight: 600;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
  }

  .dhp-tbtn :global(svg) {
    width: 13px;
    height: 13px;
  }

  .dhp-tbtn:hover {
    background: var(--wb-surface-container);
    color: var(--wb-on-surface);
  }

  .dhp-tbtn-on {
    background: var(--wb-primary-container);
    color: var(--wb-on-primary-container);
  }

  .dhp-err {
    flex-shrink: 0;
    padding: 3px 10px;
    font-size: var(--wb-fs-xs);
    color: var(--wb-error);
    background: var(--wb-error-container);
  }

  .dhp-body {
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    overflow: auto;
  }

  .dhp-table {
    width: 100%;
    border-collapse: collapse;
    font-size: var(--wb-fs-sm);
  }

  .dhp-table th,
  .dhp-table td {
    padding: 5px 10px;
    text-align: left;
    vertical-align: top;
    border-bottom: 1px solid var(--wb-divider-subtle, var(--wb-outline-variant));
  }

  .dhp-table tbody tr:hover {
    background: var(--wb-surface-container-low);
  }

  .dhp-row-clickable {
    cursor: pointer;
  }

  .dhp-row-active {
    background: var(--wb-primary-container) !important;
  }

  .dhp-smart {
    margin-left: 6px;
    height: 16px;
    padding: 0 5px;
    border: 1px solid color-mix(in srgb, var(--wb-primary) 35%, transparent);
    border-radius: var(--wb-r-full);
    background: var(--wb-primary-container);
    color: var(--wb-on-primary-container);
    font-size: 10px;
    font-weight: 600;
    cursor: pointer;
    vertical-align: middle;
    line-height: 1;
  }

  .dhp-table th {
    width: 34%;
    color: var(--wb-on-surface-variant);
    font-weight: 500;
    user-select: text;
  }

  .dhp-table td {
    user-select: text;
  }

  .dhp-act {
    width: 52px;
    text-align: right;
    white-space: nowrap;
    padding-left: 2px;
    padding-right: 6px;
  }

  .dhp-mini {
    width: 20px;
    height: 20px;
    padding: 0;
    border: 0;
    border-radius: var(--wb-r-xs);
    background: transparent;
    color: var(--wb-on-surface-variant);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
  }

  .dhp-mini :global(svg) {
    width: 12px;
    height: 12px;
  }

  .dhp-mini:hover {
    background: var(--wb-surface-container-high);
    color: var(--wb-on-surface);
  }

  .dhp-raw {
    margin: 0;
    padding: 10px 12px;
    font-size: var(--wb-fs-sm);
    line-height: 1.5;
    white-space: pre-wrap;
    word-break: break-all;
    color: var(--wb-on-surface);
    user-select: text;
  }

  .dhp-hints {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 8px;
  }

  .dhp-hint-card {
    border: 1px solid var(--wb-outline-variant);
    border-radius: var(--wb-r-sm);
    overflow: hidden;
  }

  .dhp-hint-head {
    padding: 5px 10px;
    font-size: var(--wb-fs-xs);
    font-weight: 600;
    background: var(--wb-surface-container);
    border-bottom: 1px solid var(--wb-outline-variant);
  }

  .dhp-empty,
  .dhp-empty-sm {
    padding: 20px;
    text-align: center;
    font-size: var(--wb-fs-sm);
    color: var(--wb-on-surface-variant);
  }

  .wb-break {
    word-break: break-all;
  }
</style>
