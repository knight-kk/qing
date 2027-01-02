<script lang="ts">
  // Dual-Mode Cookies / Set-Cookie Pane (parity with DetailHeadersPane)
  // - Table / Text dual mode
  // - Sort: default / A->Z / Z->A
  // - Search with Regex + Case-Sensitive toggles & match stepping
  // - Inline Set-Cookie attribute badges (.dcp-sc-badge) for resp side
  // - Inline smart decode chips (JWT / UTC / URL / Base64)
  // - Copy row, Copy all text, Copy as JSON
  // - Single-click row or expand button opens KvOverlay
  import type { ParsedCookie, ParsedSetCookie } from '../../lib/flow-detail';
  import { t } from '../../lib/i18n.svelte';
  import { copyText } from '../../lib/ui/clipboard';
  import Icon from '../../lib/ui/Icon.svelte';
  import { detectSmartDecode } from './qjson-core';

  interface Props {
    side: 'req' | 'resp';
    cookies?: readonly ParsedCookie[];
    setCookies?: readonly ParsedSetCookie[];
    testId?: string;
    onInspectKv?: (title: string, value: string, isKey?: boolean) => void;
  }

  let {
    side,
    cookies = [],
    setCookies = [],
    testId,
    onInspectKv,
  }: Props = $props();

  interface NormalizedCookieRow {
    name: string;
    value: string;
    badges: string[];
    rawLine: string;
  }

  let mode = $state<'table' | 'text'>('table');
  let sortMode = $state<'default' | 'asc' | 'desc'>('default');
  let query = $state('');
  let useRegex = $state(false);
  let caseSensitive = $state(false);
  let activeMatchIdx = $state(0);

  function buildSetCookieBadges(c: ParsedSetCookie): string[] {
    const out: string[] = [];
    if (c.httpOnly) out.push('HttpOnly');
    if (c.secure) out.push('Secure');
    if (c.sameSite) out.push(`SameSite=${c.sameSite}`);
    if (c.path) out.push(`Path=${c.path}`);
    if (c.domain) out.push(`Domain=${c.domain}`);
    if (c.maxAge) out.push(`Max-Age=${c.maxAge}`);
    if (c.expires) out.push(`Expires=${c.expires}`);
    return out;
  }

  let normalizedRows = $derived.by<NormalizedCookieRow[]>(() => {
    if (side === 'resp') {
      return setCookies.map((c) => {
        const badges = buildSetCookieBadges(c);
        const rawLine = [`${c.name}=${c.value}`, ...badges].join('; ');
        return { name: c.name, value: c.value, badges, rawLine };
      });
    }
    return cookies.map((c) => ({
      name: c.name,
      value: c.value,
      badges: [],
      rawLine: `${c.name}=${c.value}`,
    }));
  });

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

  let sortedRows = $derived.by<NormalizedCookieRow[]>(() => {
    const base = [...normalizedRows];
    if (sortMode === 'asc') base.sort((a, b) => a.name.localeCompare(b.name));
    else if (sortMode === 'desc') base.sort((a, b) => b.name.localeCompare(a.name));
    return base;
  });

  let filteredRows = $derived.by<NormalizedCookieRow[]>(() => {
    if (!query.trim()) return sortedRows;
    if (matcher.error) return [];
    return sortedRows.filter(
      (r) => matcher.test(r.name) || matcher.test(r.value) || r.badges.some((b) => matcher.test(b)),
    );
  });

  let matchCount = $derived(query.trim() ? filteredRows.length : 0);
  let safeMatchIdx = $derived(matchCount > 0 ? activeMatchIdx % matchCount : 0);
  let rawText = $derived(filteredRows.map((r) => r.rawLine).join('\n'));

  function cycleSort(): void {
    sortMode = sortMode === 'default' ? 'asc' : sortMode === 'asc' ? 'desc' : 'default';
  }

  function stepMatch(delta: number): void {
    if (matchCount <= 0) return;
    activeMatchIdx = (safeMatchIdx + delta + matchCount) % matchCount;
  }

  function copyJson(): void {
    if (side === 'resp') {
      const filteredSet = new Set(filteredRows.map((r) => r.rawLine));
      const items = setCookies
        .filter((c) => {
          const badges = buildSetCookieBadges(c);
          return filteredSet.has([`${c.name}=${c.value}`, ...badges].join('; '));
        })
        .map((c) => ({ ...c }));
      copyText(JSON.stringify(items, null, 2));
      return;
    }
    const obj: Record<string, string | string[]> = {};
    for (const r of filteredRows) {
      if (r.name in obj) {
        const cur = obj[r.name];
        obj[r.name] = Array.isArray(cur) ? [...cur, r.value] : [cur, r.value];
      } else {
        obj[r.name] = r.value;
      }
    }
    copyText(JSON.stringify(obj, null, 2));
  }

  function shouldSkipRowClick(e: MouseEvent): boolean {
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, a, input, select, .dcp-smart')) return true;
    const sel = typeof window !== 'undefined' ? window.getSelection()?.toString() : '';
    return Boolean(sel && sel.trim().length > 0);
  }

  let sortTip = $derived(
    sortMode === 'asc' ? t('df.sort_asc') : sortMode === 'desc' ? t('df.sort_desc') : t('df.sort_default'),
  );
  let sortIcon = $derived<'ic_action_sort_up' | 'ic_action_sort_down' | 'ic_action_sort'>(
    sortMode === 'asc' ? 'ic_action_sort_up' : sortMode === 'desc' ? 'ic_action_sort_down' : 'ic_action_sort',
  );
</script>

<div class="dcp" data-testid={testId || `detail-cookies-${side}`}>
  {#if normalizedRows.length > 0}
    <div class="dcp-bar">
      <label class="dcp-search" class:dcp-search-err={Boolean(matcher.error)}>
        <Icon name="ui_search" />
        <input
          type="text"
          class="dcp-input"
          data-testid={`wb-detail-cookies-filter-${side}`}
          placeholder={t('df.filter_kv_ph')}
          aria-label={t('df.filter_kv_ph')}
          bind:value={query}
          onkeydown={(e) => {
            if (e.key === 'Enter') stepMatch(e.shiftKey ? -1 : 1);
          }}
        />
        {#if matchCount > 0}
          <span class="dcp-cnt wb-mono wb-tabular">{safeMatchIdx + 1}/{matchCount}</span>
          <button type="button" class="dcp-mini" aria-label={t('common.prev_match')} data-tip={t('common.prev_match')} onclick={() => stepMatch(-1)}>
            <Icon name="ui_arrow_up" />
          </button>
          <button type="button" class="dcp-mini" aria-label={t('common.next_match')} data-tip={t('common.next_match')} onclick={() => stepMatch(1)}>
            <Icon name="ui_arrow_down" />
          </button>
        {/if}
        {#if query}
          <button type="button" class="dcp-mini" aria-label={t('common.clear_search')} data-tip={t('common.clear_search')} onclick={() => (query = '')}>
            <Icon name="ic_close" />
          </button>
        {/if}
      </label>

      <div class="dcp-tools">
        <button
          type="button"
          class="dcp-tbtn"
          class:dcp-tbtn-on={caseSensitive}
          aria-pressed={caseSensitive}
          data-tip={t('common.case_sensitive')}
          aria-label={t('common.case_sensitive')}
          onclick={() => (caseSensitive = !caseSensitive)}
        >Aa</button>
        <button
          type="button"
          class="dcp-tbtn"
          class:dcp-tbtn-on={useRegex}
          aria-pressed={useRegex}
          data-tip={t('common.regex')}
          aria-label={t('common.regex')}
          onclick={() => (useRegex = !useRegex)}
        >.*</button>
        <button
          type="button"
          class="dcp-tbtn"
          data-tip={sortTip}
          aria-label={sortTip}
          onclick={cycleSort}
        >
          <Icon name={sortIcon} />
        </button>
        <button
          type="button"
          class="dcp-tbtn"
          class:dcp-tbtn-on={mode === 'text'}
          data-tip={mode === 'table' ? t('diff.fmt_raw') : t('di.ws_view_table')}
          aria-label={mode === 'table' ? t('diff.fmt_raw') : t('di.ws_view_table')}
          onclick={() => (mode = mode === 'table' ? 'text' : 'table')}
        >
          <Icon name={mode === 'table' ? 'ic_action_raw' : 'ic_action_table'} />
        </button>
        <button
          type="button"
          class="dcp-tbtn"
          data-tip={t('df.copy_as_json')}
          aria-label={t('df.copy_as_json')}
          onclick={copyJson}
        >
          <Icon name="ic_code_json" />
        </button>
        <button
          type="button"
          class="dcp-tbtn"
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
    <div class="dcp-err">{t('common.regex_error')}: {matcher.error}</div>
  {/if}

  <div class="dcp-body">
    {#if filteredRows.length === 0}
      <div class="dcp-empty">{side === 'resp' ? t('dbt.no_set_cookie') : t('df.no_cookies')}</div>
    {:else if mode === 'text'}
      <pre class="dcp-raw wb-mono">{rawText}</pre>
    {:else}
      <table class="dcp-table">
        <tbody>
          {#each filteredRows as row, i (`${side}-c-${i}-${row.name}`)}
            {@const isActive = matchCount > 0 && i === safeMatchIdx}
            {@const smart = detectSmartDecode(row.value)}
            <tr
              class:dcp-row-active={isActive}
              class:dcp-row-clickable={Boolean(onInspectKv)}
              onclick={(e) => {
                if (!onInspectKv || shouldSkipRowClick(e)) return;
                onInspectKv(row.name, row.value, false);
              }}
            >
              <th class="wb-mono">{row.name}</th>
              <td class="wb-mono wb-break">
                <span class="dcp-val-text">{row.value}</span>
                {#if side === 'resp' && row.badges.length > 0}
                  <span class="dcp-sc-badges">
                    {#each row.badges as badge (badge)}
                      <span class="dcp-sc-badge wb-mono">{badge}</span>
                    {/each}
                  </span>
                {/if}
                {#if smart}
                  <button
                    type="button"
                    class="dcp-smart"
                    data-tip={smart.decoded.slice(0, 160)}
                    onclick={(e) => {
                      e.stopPropagation();
                      if (onInspectKv) {
                        onInspectKv(`${row.name} (${smart.label})`, smart.decoded, false);
                      } else {
                        copyText(smart.decoded);
                      }
                    }}
                  >
                    {smart.label}
                  </button>
                {/if}
              </td>
              <td class="dcp-act">
                {#if onInspectKv}
                  <button
                    type="button"
                    class="dcp-mini"
                    aria-label={t('df.kv_expand')}
                    data-tip={t('df.kv_expand')}
                    onclick={(e) => {
                      e.stopPropagation();
                      onInspectKv?.(row.name, row.value, false);
                    }}
                  >
                    <Icon name="ic_action_expand" />
                  </button>
                {/if}
                <button
                  type="button"
                  class="dcp-mini"
                  aria-label={t('common.copy')}
                  data-tip={t('common.copy')}
                  onclick={(e) => {
                    e.stopPropagation();
                    copyText(row.rawLine);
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
  .dcp {
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }

  .dcp-bar {
    flex-shrink: 0;
    padding: 5px 8px;
    display: flex;
    align-items: center;
    gap: 6px;
    border-bottom: 1px solid var(--wb-divider-subtle, var(--wb-outline-variant));
    background: var(--wb-surface-container-lowest);
  }

  .dcp-search {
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

  .dcp-search-err {
    border-color: var(--wb-error);
  }

  .dcp-search :global(svg) {
    width: 13px;
    height: 13px;
    flex-shrink: 0;
    color: var(--wb-on-surface-variant);
  }

  .dcp-input {
    flex: 1 1 auto;
    min-width: 0;
    border: 0;
    background: transparent;
    color: var(--wb-on-surface);
    font-size: var(--wb-fs-xs);
    outline: none;
  }

  .dcp-cnt {
    font-size: var(--wb-fs-xs);
    color: var(--wb-primary);
    white-space: nowrap;
  }

  .dcp-tools {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    flex-shrink: 0;
  }

  .dcp-tbtn {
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

  .dcp-tbtn :global(svg) {
    width: 13px;
    height: 13px;
  }

  .dcp-tbtn:hover {
    background: var(--wb-surface-container);
    color: var(--wb-on-surface);
  }

  .dcp-tbtn-on {
    background: var(--wb-primary-container);
    color: var(--wb-on-primary-container);
  }

  .dcp-err {
    flex-shrink: 0;
    padding: 3px 10px;
    font-size: var(--wb-fs-xs);
    color: var(--wb-error);
    background: var(--wb-error-container);
  }

  .dcp-body {
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    overflow: auto;
  }

  .dcp-table {
    width: 100%;
    border-collapse: collapse;
    font-size: var(--wb-fs-sm);
  }

  .dcp-table th,
  .dcp-table td {
    padding: 5px 10px;
    text-align: left;
    vertical-align: top;
    border-bottom: 1px solid var(--wb-divider-subtle, var(--wb-outline-variant));
  }

  .dcp-table tbody tr:hover {
    background: var(--wb-surface-container-low);
  }

  .dcp-row-clickable {
    cursor: pointer;
  }

  .dcp-row-active {
    background: var(--wb-primary-container) !important;
  }

  .dcp-table th {
    width: 30%;
    color: var(--wb-on-surface-variant);
    font-weight: 500;
    user-select: text;
  }

  .dcp-table td {
    user-select: text;
  }

  .dcp-sc-badges {
    display: inline-flex;
    flex-wrap: wrap;
    gap: 4px;
    margin-left: 6px;
    vertical-align: middle;
  }

  .dcp-sc-badge {
    display: inline-flex;
    align-items: center;
    height: 16px;
    padding: 0 5px;
    border-radius: var(--wb-r-xs);
    border: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container);
    color: var(--wb-on-surface-variant);
    font-size: 10px;
    line-height: 1;
    white-space: nowrap;
  }

  .dcp-smart {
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

  .dcp-act {
    width: 52px;
    text-align: right;
    white-space: nowrap;
    padding-left: 2px;
    padding-right: 6px;
  }

  .dcp-mini {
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

  .dcp-mini :global(svg) {
    width: 12px;
    height: 12px;
  }

  .dcp-mini:hover {
    background: var(--wb-surface-container-high);
    color: var(--wb-on-surface);
  }

  .dcp-raw {
    margin: 0;
    padding: 10px 12px;
    font-size: var(--wb-fs-sm);
    line-height: 1.5;
    white-space: pre-wrap;
    word-break: break-all;
    color: var(--wb-on-surface);
    user-select: text;
  }

  .dcp-empty {
    padding: 20px;
    text-align: center;
    font-size: var(--wb-fs-sm);
    color: var(--wb-on-surface-variant);
  }

  .wb-break {
    word-break: break-all;
  }
</style>
