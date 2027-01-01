<script lang="ts">
  // Virtualized Lossless BigInt JSON Tree Viewer (M1-Parity #21 — Lazy-Loaded)
  // Uses qjson-core.ts (preserves 64-bit integers, strips BOM/XSSI, JSONC tolerant).
  // Supports: key/value/regex search with match stepping, expand depth (1/2/3/all/0),
  // copy JSONPath/value, inline smart decode badges (JWT/Unix ts/URL/Base64),
  // #qdJsonMenu right-click menu, and double-click opening KvOverlay.
  import { SvelteSet } from 'svelte/reactivity';
  import { t } from '../../lib/i18n.svelte';
  import { copyText } from '../../lib/ui/clipboard';
  import Icon from '../../lib/ui/Icon.svelte';
  import { openJsonNodeContextMenu } from './detail-ctx-menu';
  import {
    deepUnescapeQJson,
    detectSmartDecode,
    isQJsonNumber,
    parseQJson,
    previewQJsonValue,
    qjsonPath,
    sortQJsonKeys,
    stringifyQJson,
    type QJsonValue,
    type SmartDecodeHint,
  } from './qjson-core';

  interface Props {
    content: string;
    side?: 'req' | 'resp';
    onInspectKv?: (title: string, value: string, format?: 'auto' | 'json' | 'text') => void;
  }

  let { content, side = 'resp', onInspectKv }: Props = $props();

  const ROW_HEIGHT = 24;
  const OVERSCAN = 14;
  const MAX_PARSE_BYTES = 2 * 1024 * 1024;

  let deepMode = $state(false);
  let sortMode = $state<'none' | 'asc' | 'desc'>('none');
  let searchQuery = $state('');
  let useRegex = $state(false);
  let caseSensitive = $state(false);
  let activeMatchIdx = $state(0);
  let expandedPaths = $state<Set<string>>(new Set(['$']));
  let scrollEl: HTMLDivElement | null = $state(null);
  let scrollTop = $state(0);
  let viewportHeight = $state(320);

  let parsed = $derived.by(() => {
    if (!content) return null;
    if (content.length > MAX_PARSE_BYTES) {
      return { ok: false as const, message: t('df.kv_json_too_large'), line: 0, col: 0, offset: 0 };
    }
    return parseQJson(content, { tolerant: true });
  });

  let rootValue = $derived.by<QJsonValue | null>(() => {
    if (!parsed || !parsed.ok) return null;
    let v = parsed.value;
    if (deepMode) v = deepUnescapeQJson(v);
    if (sortMode !== 'none') v = sortQJsonKeys(v, sortMode);
    return v;
  });

  interface FlatNode {
    path: string;
    parentPath: string;
    key: string | number | null;
    value: QJsonValue;
    depth: number;
    isContainer: boolean;
    childCount: number;
    expanded: boolean;
    kind: 'object' | 'array' | 'string' | 'number' | 'bigint' | 'boolean' | 'null';
    preview: string;
    smart: SmartDecodeHint | null;
  }

  function isContainerVal(v: QJsonValue): v is QJsonValue[] | { [key: string]: QJsonValue } {
    return v !== null && typeof v === 'object' && !isQJsonNumber(v);
  }

  function valKind(v: QJsonValue): FlatNode['kind'] {
    if (v === null) return 'null';
    if (typeof v === 'boolean') return 'boolean';
    if (typeof v === 'string') return 'string';
    if (isQJsonNumber(v)) return 'bigint';
    if (typeof v === 'number') return 'number';
    if (Array.isArray(v)) return 'array';
    return 'object';
  }

  function flatten(root: QJsonValue, exp: Set<string>): FlatNode[] {
    const out: FlatNode[] = [];
    const visit = (
      val: QJsonValue,
      key: string | number | null,
      parentPath: string,
      path: string,
      depth: number,
    ): void => {
      if (out.length > 50_000) return;
      const isCont = isContainerVal(val);
      const childCount = isCont ? (Array.isArray(val) ? val.length : Object.keys(val).length) : 0;
      const expanded = isCont && childCount > 0 && exp.has(path);
      out.push({
        path,
        parentPath,
        key,
        value: val,
        depth,
        isContainer: isCont,
        childCount,
        expanded,
        kind: valKind(val),
        preview: previewQJsonValue(val),
        smart: isCont ? null : detectSmartDecode(val),
      });
      if (expanded && isCont) {
        if (Array.isArray(val)) {
          for (let i = 0; i < val.length; i++) {
            visit(val[i], i, path, qjsonPath(path, i), depth + 1);
          }
        } else {
          for (const k of Object.keys(val)) {
            visit(val[k], k, path, qjsonPath(path, k), depth + 1);
          }
        }
      }
    };
    visit(root, null, '', '$', 0);
    return out;
  }

  let flatNodes = $derived(rootValue !== null ? flatten(rootValue, expandedPaths) : []);

  let matchSet = $derived.by<{ indices: number[]; error: string }>(() => {
    const q = searchQuery.trim();
    if (!q) return { indices: [], error: '' };
    let test: (s: string) => boolean;
    if (useRegex) {
      try {
        const re = new RegExp(q, caseSensitive ? '' : 'i');
        test = (s) => re.test(s);
      } catch (err) {
        return { indices: [], error: err instanceof Error ? err.message : t('common.regex_error') };
      }
    } else {
      const needle = caseSensitive ? q : q.toLowerCase();
      test = (s) => (caseSensitive ? s : s.toLowerCase()).includes(needle);
    }
    const indices: number[] = [];
    for (let i = 0; i < flatNodes.length; i++) {
      const n = flatNodes[i];
      if (
        (n.key !== null && test(String(n.key))) ||
        (!n.isContainer && test(n.preview)) ||
        (n.smart && test(n.smart.decoded))
      ) {
        indices.push(i);
      }
    }
    return { indices, error: '' };
  });

  let safeMatchIdx = $derived(matchSet.indices.length > 0 ? activeMatchIdx % matchSet.indices.length : 0);
  let activeRowIndex = $derived(
    matchSet.indices.length > 0 ? matchSet.indices[safeMatchIdx] : -1,
  );
  let matchIndexLookup = $derived(new Set(matchSet.indices));

  // Virtual windowing
  let totalHeight = $derived(flatNodes.length * ROW_HEIGHT);
  let startIdx = $derived(Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN));
  let endIdx = $derived(
    Math.min(flatNodes.length, Math.ceil((scrollTop + viewportHeight) / ROW_HEIGHT) + OVERSCAN),
  );
  let visibleNodes = $derived(flatNodes.slice(startIdx, endIdx));

  $effect(() => {
    const el = scrollEl;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const sync = (): void => {
      if (el.clientHeight > 0) viewportHeight = el.clientHeight;
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  });

  // Reset initial expansion depth=2 whenever root content changes
  $effect(() => {
    void content;
    if (rootValue !== null) {
      const next = new SvelteSet<string>(['$']);
      const seed = (v: QJsonValue, path: string, depth: number): void => {
        if (depth >= 2 || !isContainerVal(v)) return;
        next.add(path);
        if (Array.isArray(v)) {
          for (let i = 0; i < Math.min(v.length, 30); i++) seed(v[i], qjsonPath(path, i), depth + 1);
        } else {
          for (const k of Object.keys(v).slice(0, 40)) seed(v[k], qjsonPath(path, k), depth + 1);
        }
      };
      seed(rootValue, '$', 0);
      expandedPaths = next;
    }
  });

  function togglePath(path: string): void {
    const next = new SvelteSet(expandedPaths);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    expandedPaths = next;
  }

  function expandToDepth(maxDepth: number): void {
    if (rootValue === null) return;
    const next = new SvelteSet<string>();
    const walk = (v: QJsonValue, path: string, d: number): void => {
      if (!isContainerVal(v) || d >= maxDepth || next.size > 10_000) return;
      next.add(path);
      if (Array.isArray(v)) {
        for (let i = 0; i < v.length; i++) walk(v[i], qjsonPath(path, i), d + 1);
      } else {
        for (const k of Object.keys(v)) walk(v[k], qjsonPath(path, k), d + 1);
      }
    };
    walk(rootValue, '$', 0);
    expandedPaths = next;
  }

  function expandBranch(node: FlatNode, expand: boolean): void {
    const next = new SvelteSet(expandedPaths);
    const walk = (v: QJsonValue, path: string, guard: { n: number }): void => {
      if (!isContainerVal(v) || guard.n++ > 4000) return;
      if (expand) next.add(path);
      else next.delete(path);
      if (Array.isArray(v)) {
        for (let i = 0; i < v.length; i++) walk(v[i], qjsonPath(path, i), guard);
      } else {
        for (const k of Object.keys(v)) walk(v[k], qjsonPath(path, k), guard);
      }
    };
    walk(node.value, node.path, { n: 0 });
    expandedPaths = next;
  }

  function stepMatch(delta: number): void {
    if (matchSet.indices.length === 0) return;
    activeMatchIdx = (safeMatchIdx + delta + matchSet.indices.length) % matchSet.indices.length;
    const rowIdx = matchSet.indices[activeMatchIdx];
    if (scrollEl) {
      const targetTop = Math.max(0, rowIdx * ROW_HEIGHT - viewportHeight / 2);
      scrollEl.scrollTop = targetTop;
      scrollTop = targetTop;
    }
  }

  function onRowContextMenu(e: MouseEvent, node: FlatNode): void {
    e.preventDefault();
    e.stopPropagation();
    openJsonNodeContextMenu({
      x: e.clientX,
      y: e.clientY,
      key: node.key,
      parentPath: node.parentPath || '$',
      value: node.value,
      onExpandBranch: node.isContainer ? () => expandBranch(node, true) : undefined,
      onCollapseBranch: node.isContainer ? () => expandBranch(node, false) : undefined,
      onInspectValue: onInspectKv,
      restoreFocusTo: e.currentTarget as HTMLElement | null,
    });
  }
</script>

<div class="djt" data-testid={`detail-json-tree-${side}`}>
  <div class="djt-bar">
    <label class="djt-search" class:djt-search-err={Boolean(matchSet.error)}>
      <Icon name="ui_search" />
      <input
        type="text"
        placeholder={t('common.find_placeholder')}
        aria-label={t('common.find_placeholder')}
        bind:value={searchQuery}
        onkeydown={(e) => {
          if (e.key === 'Enter') stepMatch(e.shiftKey ? -1 : 1);
        }}
      />
      {#if matchSet.indices.length > 0}
        <span class="djt-cnt wb-mono wb-tabular">{safeMatchIdx + 1}/{matchSet.indices.length}</span>
        <button type="button" class="djt-mini" aria-label={t('common.prev_match')} onclick={() => stepMatch(-1)}>
          <Icon name="ui_arrow_up" />
        </button>
        <button type="button" class="djt-mini" aria-label={t('common.next_match')} onclick={() => stepMatch(1)}>
          <Icon name="ui_arrow_down" />
        </button>
      {/if}
    </label>

    <div class="djt-tools">
      <button type="button" class="djt-btn" class:djt-btn-on={caseSensitive} data-tip={t('common.case_sensitive')} onclick={() => (caseSensitive = !caseSensitive)}>Aa</button>
      <button type="button" class="djt-btn" class:djt-btn-on={useRegex} data-tip={t('common.regex')} onclick={() => (useRegex = !useRegex)}>.*</button>
      <button type="button" class="djt-btn" class:djt-btn-on={deepMode} data-tip={t('df.kv_deep_fmt_tip')} onclick={() => (deepMode = !deepMode)}>
        {t('df.kv_deep_short')}
      </button>
      <button
        type="button"
        class="djt-btn"
        class:djt-btn-on={sortMode !== 'none'}
        data-tip={sortMode === 'asc' ? t('df.sort_asc') : sortMode === 'desc' ? t('df.sort_desc') : t('df.sort_default')}
        onclick={() => (sortMode = sortMode === 'none' ? 'asc' : sortMode === 'asc' ? 'desc' : 'none')}
      >
        <Icon name={sortMode === 'asc' ? 'ic_action_sort_up' : sortMode === 'desc' ? 'ic_action_sort_down' : 'ic_action_sort'} />
      </button>
      <select
        class="djt-depth"
        aria-label="Expand depth"
        onchange={(e) => {
          const val = Number((e.currentTarget as HTMLSelectElement).value);
          if (Number.isFinite(val)) expandToDepth(val);
        }}
      >
        <option value="2">L2</option>
        <option value="1">L1</option>
        <option value="3">L3</option>
        <option value="99">All</option>
        <option value="0">0</option>
      </select>
      <button
        type="button"
        class="djt-btn"
        data-tip={t('common.copy')}
        aria-label={t('common.copy')}
        onclick={() => rootValue !== null && copyText(stringifyQJson(rootValue, 2))}
      >
        <Icon name="ic_action_copy" />
      </button>
    </div>
  </div>

  {#if parsed && parsed.ok && (parsed.bigIntCount > 0 || parsed.strippedBom || parsed.strippedXssi || parsed.tolerantFixes > 0)}
    <div class="djt-meta">
      {#if parsed.bigIntCount > 0}
        <span class="djt-badge djt-badge-big" data-testid={`json-bigint-badge-${side}`}>{t('df.kv_json_bigint')} ({parsed.bigIntCount})</span>
      {/if}
      {#if parsed.strippedBom}<span class="djt-badge">BOM</span>{/if}
      {#if parsed.strippedXssi}<span class="djt-badge">XSSI</span>{/if}
      {#if parsed.tolerantFixes > 0}<span class="djt-badge">JSONC ({parsed.tolerantFixes})</span>{/if}
    </div>
  {/if}

  {#if matchSet.error}
    <div class="djt-err">{t('common.regex_error')}: {matchSet.error}</div>
  {/if}

  {#if !content}
    <div class="djt-empty">{t('df.kv_empty')}</div>
  {:else if parsed && !parsed.ok}
    <div class="djt-err" data-testid={`json-parse-err-${side}`}>
      {parsed.line > 0
        ? t('df.kv_json_err', { line: parsed.line, col: parsed.col, msg: parsed.message })
        : parsed.message}
    </div>
  {:else}
    <div
      class="djt-viewport"
      bind:this={scrollEl}
      onscroll={(e) => (scrollTop = (e.currentTarget as HTMLDivElement).scrollTop)}
    >
      <div class="djt-spacer" style:height={`${totalHeight}px`}>
        <div class="djt-slice" style:transform={`translateY(${startIdx * ROW_HEIGHT}px)`}>
          {#each visibleNodes as node, offset (`${startIdx + offset}-${node.path}`)}
            {@const idx = startIdx + offset}
            {@const isHit = matchIndexLookup.has(idx)}
            {@const isCur = idx === activeRowIndex}
            <!-- svelte-ignore a11y_no_static_element_interactions -->
            <div
              class="djt-row wb-mono"
              class:djt-row-hit={isHit}
              class:djt-row-cur={isCur}
              style:padding-left={`${8 + node.depth * 14}px`}
              style:height={`${ROW_HEIGHT}px`}
              data-path={node.path}
              oncontextmenu={(e) => onRowContextMenu(e, node)}
              ondblclick={() => {
                if (onInspectKv) {
                  const valText =
                    typeof node.value === 'string' ? node.value : stringifyQJson(node.value, 2);
                  onInspectKv(node.path, valText, node.isContainer ? 'json' : 'auto');
                }
              }}
            >
              {#if node.isContainer && node.childCount > 0}
                <button
                  type="button"
                  class="djt-twisty"
                  aria-label={node.expanded ? 'Collapse' : 'Expand'}
                  onclick={() => togglePath(node.path)}
                >
                  {node.expanded ? '▾' : '▸'}
                </button>
              {:else}
                <span class="djt-twisty-ph"></span>
              {/if}

              {#if node.key !== null}
                <span class="djt-key">{String(node.key)}</span><span class="djt-sep">: </span>
              {/if}

              <span class={`djt-val djt-${node.kind}`}>{node.preview}</span>

              {#if node.smart}
                <button
                  type="button"
                  class="djt-smart"
                  data-tip={node.smart.decoded.slice(0, 160)}
                  onclick={() =>
                    onInspectKv
                      ? onInspectKv(`${node.path} (${node.smart!.label})`, node.smart!.decoded, 'auto')
                      : copyText(node.smart!.decoded)}
                >
                  {node.smart.label}
                </button>
              {/if}
            </div>
          {/each}
        </div>
      </div>
    </div>
  {/if}
</div>

<style>
  .djt {
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    background: var(--wb-surface-container-low);
  }

  .djt-bar {
    flex-shrink: 0;
    padding: 5px 8px;
    display: flex;
    align-items: center;
    gap: 6px;
    background: var(--wb-surface-container-lowest);
    border-bottom: 1px solid var(--wb-outline-variant);
  }

  .djt-search {
    flex: 1 1 auto;
    min-width: 0;
    height: 24px;
    padding: 0 5px 0 7px;
    display: flex;
    align-items: center;
    gap: 4px;
    border-radius: var(--wb-r-xs);
    border: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container-low);
  }

  .djt-search-err {
    border-color: var(--wb-error);
  }

  .djt-search :global(svg) {
    width: 12px;
    height: 12px;
    color: var(--wb-on-surface-variant);
  }

  .djt-search input {
    flex: 1 1 auto;
    min-width: 0;
    border: 0;
    background: transparent;
    color: var(--wb-on-surface);
    font-size: var(--wb-fs-xs);
    outline: none;
  }

  .djt-cnt {
    font-size: 11px;
    color: var(--wb-primary);
  }

  .djt-tools {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    flex-shrink: 0;
  }

  .djt-btn,
  .djt-depth {
    height: 24px;
    padding: 0 6px;
    border-radius: var(--wb-r-xs);
    border: 1px solid transparent;
    background: transparent;
    color: var(--wb-on-surface-variant);
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .djt-depth {
    border-color: var(--wb-outline-variant);
    background: var(--wb-surface-container-low);
    padding: 0 4px;
  }

  .djt-btn :global(svg) {
    width: 13px;
    height: 13px;
  }

  .djt-btn:hover {
    background: var(--wb-surface-container);
    color: var(--wb-on-surface);
  }

  .djt-btn-on {
    background: var(--wb-primary-container);
    color: var(--wb-on-primary-container);
  }

  .djt-meta {
    flex-shrink: 0;
    padding: 4px 8px;
    display: flex;
    gap: 6px;
    background: var(--wb-surface-container);
    border-bottom: 1px solid var(--wb-outline-variant);
  }

  .djt-badge {
    font-size: 11px;
    padding: 0 6px;
    line-height: 18px;
    border-radius: var(--wb-r-xs);
    background: var(--wb-surface-container-high);
    color: var(--wb-on-surface-variant);
  }

  .djt-badge-big {
    background: var(--wb-tertiary-container);
    color: var(--wb-on-tertiary-container);
  }

  .djt-err {
    padding: 8px 12px;
    font-size: var(--wb-fs-xs);
    color: var(--wb-error);
    background: var(--wb-error-container);
  }

  .djt-viewport {
    flex: 1 1 auto;
    min-height: 0;
    overflow: auto;
    position: relative;
  }

  .djt-spacer {
    position: relative;
    width: 100%;
  }

  .djt-slice {
    position: absolute;
    left: 0;
    right: 0;
    top: 0;
  }

  .djt-row {
    display: flex;
    align-items: center;
    padding-right: 10px;
    font-size: var(--wb-fs-xs);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    user-select: text;
  }

  .djt-row:hover {
    background: var(--wb-surface-container);
  }

  .djt-row-hit {
    background: var(--wb-warning-container);
  }

  .djt-row-cur {
    background: var(--wb-primary-container);
  }

  .djt-twisty,
  .djt-twisty-ph {
    width: 16px;
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 0;
    background: transparent;
    color: var(--wb-on-surface-variant);
    padding: 0;
    cursor: pointer;
    font-size: 11px;
  }

  .djt-key { color: var(--hl-attr, var(--wb-primary)); }
  .djt-sep { color: var(--hl-punctuation, var(--wb-on-surface-variant)); }
  .djt-string { color: var(--hl-string, var(--wb-success)); overflow: hidden; text-overflow: ellipsis; }
  .djt-number, .djt-bigint { color: var(--hl-number, var(--wb-tertiary)); }
  .djt-boolean, .djt-null { color: var(--hl-literal, var(--wb-warning)); }
  .djt-object, .djt-array { color: var(--wb-on-surface-variant); }

  .djt-smart {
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
    flex-shrink: 0;
  }

  .djt-mini {
    width: 18px;
    height: 18px;
    border: 0;
    padding: 0;
    border-radius: var(--wb-r-xs);
    background: transparent;
    color: var(--wb-on-surface-variant);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
  }

  .djt-mini :global(svg) {
    width: 11px;
    height: 11px;
  }

  .djt-empty {
    padding: 20px;
    text-align: center;
    font-size: var(--wb-fs-sm);
    color: var(--wb-on-surface-variant);
  }
</style>
