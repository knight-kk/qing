<script lang="ts">
  // 32-column customizable virtualized flow list (Spec #1 / Ticket #4 + M1-Parity #20).
  // Supports header right-click menu, pointer-capture column resize, drag reorder,
  // click-to-sort, scroll-top anti-jump anchor, deferred flush while scrolling,
  // multi-select (Ctrl/Shift/Ctrl+A/Shift+A/soft unfocused), keyboard nav,
  // single-click select + double-click open detail, hover prefetch, 6-color highlights,
  // unread dimming, note & rule hit icons, diff baseline marker, and Load Older footer.
  import { SvelteSet } from 'svelte/reactivity';
  import type { FlowSummary } from '../../lib/flow-filter';
  import { t } from '../../lib/i18n.svelte';
  import { showContextMenu } from '../../lib/ui/context-menu-types';
  import { toast } from '../../lib/ui/toast';
  import Icon from '../../lib/ui/Icon.svelte';
  import { computeVirtualWindow, DEFAULT_FLOW_ROW_HEIGHT } from '../../lib/virtual-list';
  import { getAppIconUrl } from '../../lib/workbench-tree';
  import {
    applyColumnSort,
    buildColumnHeaderMenuItems,
    createDefaultColumnState,
    flowCellText,
    flowContentIconName,
    getColumnLabel,
    getColumnWidth,
    getVisibleColumns,
    reorderColumns,
    resetColumns,
    resetColumnWidth,
    resizeColumn,
    sortFlowsByColumn,
    toggleColumn,
    type ColumnState,
    type FlowColumnSpec,
  } from '../capture/flow-columns';
  import {
    HIGHLIGHT_HEX,
    parseHighlightHotkey,
    type HighlightColor,
  } from '../capture/flow-highlights';
  import { flowProtocolLabel, methodTone, protocolTone, statusTone } from './format';

  interface Props {
    flows: FlowSummary[];
    selectedId: string;
    selectedIds?: Set<string>;
    favoriteIds: Set<string>;
    rowHeight?: number;
    columnState?: ColumnState;
    diffBaseId?: string;
    hasOlder?: boolean;
    olderBusy?: boolean;
    olderDone?: boolean;
    appMeta?: Record<string, string>;
    appMetaRev?: number;
    emptyText?: string;
    onSelect: (flow: FlowSummary) => void;
    onSelectIdsChange?: (ids: Set<string>, primary: FlowSummary | null) => void;
    onOpenDetail?: (flow: FlowSummary) => void;
    onHoverPrefetchFlow?: (flow: FlowSummary) => void;
    onToggleFavorite: (flowId: string) => void;
    onColumnStateChange?: (next: ColumnState) => void;
    onRowContextMenu?: (ev: MouseEvent, flow: FlowSummary) => void;
    onHighlightShortcut?: (color: HighlightColor) => void;
    onDeleteSelected?: () => void;
    onLoadOlder?: () => void;
  }

  let {
    flows,
    selectedId,
    selectedIds,
    rowHeight = DEFAULT_FLOW_ROW_HEIGHT,
    columnState = createDefaultColumnState(),
    diffBaseId = '',
    hasOlder = false,
    olderBusy = false,
    olderDone = false,
    appMeta = {},
    appMetaRev = 0,
    emptyText,
    onSelect,
    onSelectIdsChange,
    onOpenDetail,
    onHoverPrefetchFlow,
    onColumnStateChange,
    onRowContextMenu,
    onHighlightShortcut,
    onDeleteSelected,
    onLoadOlder,
  }: Props = $props();

  let headEl: HTMLDivElement | null = $state(null);
  let viewportEl: HTMLDivElement | null = $state(null);
  let viewportHeight = $state(420);
  let scrollTop = $state(0);
  let hasFocus = $state(true);
  let anchorId = $state('');
  let dragColKey = $state<string | null>(null);
  let resizingColKey = $state<string | null>(null);
  let resizeStartX = 0;
  let resizeStartWidth = 0;
  let prefetchTimer: ReturnType<typeof setTimeout> | null = null;

  // Anti-jump scroll anchor tracking
  let scrollIdleTimer: ReturnType<typeof setTimeout> | null = null;
  let userScrolling = $state(false);
  let lastAnchorInfo: { id: string; index: number } | null = null;
  let sortedCache = $state<FlowSummary[]>([]);

  let visibleCols = $derived(getVisibleColumns(columnState));
  const failedAppIcons = new SvelteSet<string>();

  $effect(() => {
    void appMetaRev;
    failedAppIcons.clear();
  });

  function resolveFlowApp(
    flow: FlowSummary,
  ): { value: string; isPkg: boolean; label: string } | null {
    if (flow.appPackage) {
      return {
        value: flow.appPackage,
        isPkg: true,
        label: appMeta[flow.appPackage] || flow.appName || flow.appPackage,
      };
    }
    if (flow.appName) {
      return {
        value: flow.appName,
        isPkg: false,
        label: /\.exe$/i.test(flow.appName) ? flow.appName.slice(0, -4) : flow.appName,
      };
    }
    return null;
  }

  $effect(() => {
    const nextSorted = sortFlowsByColumn(flows, columnState.sort);
    if (!userScrolling) {
      sortedCache = nextSorted;
    } else {
      // Deferred flush after active scroll finishes unless list shrank dramatically
      if (nextSorted.length === 0 || sortedCache.length === 0) {
        sortedCache = nextSorted;
      }
    }
  });

  // Anti-jump compensation when items prepend while scrolled down
  $effect(() => {
    const el = viewportEl;
    const list = sortedCache;
    if (!el || scrollTop <= 4) {
      lastAnchorInfo = list.length > 0 ? { id: list[0].id, index: 0 } : null;
      return;
    }
    const prev = lastAnchorInfo;
    if (prev) {
      const idx = list.findIndex((f) => f.id === prev.id);
      if (idx > 0 && idx !== prev.index) {
        const delta = (idx - prev.index) * rowHeight;
        el.scrollTop = Math.max(0, el.scrollTop + delta);
        scrollTop = el.scrollTop;
      }
    }
    const curFirstIdx = Math.min(list.length - 1, Math.max(0, Math.floor(scrollTop / rowHeight)));
    lastAnchorInfo = curFirstIdx >= 0 && list[curFirstIdx]
      ? { id: list[curFirstIdx].id, index: curFirstIdx }
      : null;
  });

  $effect(() => {
    const el = viewportEl;
    if (!el) return;
    viewportHeight = el.clientHeight || 420;
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const h = entries[0]?.contentRect.height;
      if (typeof h === 'number' && h > 0) viewportHeight = h;
    });
    ro.observe(el);
    return () => ro.disconnect();
  });

  function onScroll(ev: Event): void {
    const target = ev.currentTarget as HTMLDivElement;
    scrollTop = target.scrollTop;
    if (headEl) headEl.scrollLeft = target.scrollLeft;

    userScrolling = true;
    if (scrollIdleTimer !== null) clearTimeout(scrollIdleTimer);
    scrollIdleTimer = setTimeout(() => {
      scrollIdleTimer = null;
      userScrolling = false;
      sortedCache = sortFlowsByColumn(flows, columnState.sort);
    }, 100);

    const curFirstIdx = Math.min(
      sortedCache.length - 1,
      Math.max(0, Math.floor(scrollTop / rowHeight)),
    );
    lastAnchorInfo =
      curFirstIdx >= 0 && sortedCache[curFirstIdx]
        ? { id: sortedCache[curFirstIdx].id, index: curFirstIdx }
        : null;
  }

  let win = $derived(
    computeVirtualWindow({
      totalItems: sortedCache.length,
      rowHeight,
      viewportHeight,
      scrollTop,
      overscan: 6,
    }),
  );

  let visibleFlows = $derived(sortedCache.slice(win.startIndex, win.endIndex));

  function isRowSelected(id: string): boolean {
    if (selectedIds && selectedIds.size > 0) return selectedIds.has(id);
    return id === selectedId;
  }

  function handleRowClick(ev: MouseEvent, flow: FlowSummary, idx: number): void {
    if (ev.ctrlKey || ev.metaKey) {
      const next = new SvelteSet(selectedIds ?? (selectedId ? [selectedId] : []));
      if (next.has(flow.id)) next.delete(flow.id);
      else next.add(flow.id);
      anchorId = flow.id;
      const primary = next.has(flow.id)
        ? flow
        : sortedCache.find((f) => next.has(f.id)) ?? null;
      onSelectIdsChange?.(next, primary);
      if (primary) onSelect(primary);
      return;
    }
    if (ev.shiftKey && anchorId) {
      const aIdx = sortedCache.findIndex((f) => f.id === anchorId);
      if (aIdx >= 0) {
        const lo = Math.min(aIdx, idx);
        const hi = Math.max(aIdx, idx);
        const next = new SvelteSet<string>();
        for (let i = lo; i <= hi; i++) next.add(sortedCache[i].id);
        onSelectIdsChange?.(next, flow);
        onSelect(flow);
        return;
      }
    }
    anchorId = flow.id;
    onSelectIdsChange?.(new SvelteSet([flow.id]), flow);
    onSelect(flow);
  }

  function scrollIndexIntoView(idx: number): void {
    if (!viewportEl) return;
    const top = idx * rowHeight;
    const bot = top + rowHeight;
    if (top < viewportEl.scrollTop) viewportEl.scrollTop = top;
    else if (bot > viewportEl.scrollTop + viewportHeight) {
      viewportEl.scrollTop = Math.max(0, bot - viewportHeight);
    }
  }

  function handleViewportKeyDown(ev: KeyboardEvent): void {
    const target = ev.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;

    const hl = parseHighlightHotkey(ev);
    if (hl !== undefined) {
      ev.preventDefault();
      onHighlightShortcut?.(hl);
      return;
    }

    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'a') {
      ev.preventDefault();
      const all = new SvelteSet(sortedCache.map((f) => f.id));
      const primary = sortedCache.find((f) => f.id === selectedId) ?? sortedCache[0] ?? null;
      onSelectIdsChange?.(all, primary);
      return;
    }

    if (ev.shiftKey && !ev.ctrlKey && !ev.metaKey && ev.key.toLowerCase() === 'a') {
      ev.preventDefault();
      if (sortedCache.length === 0) return;
      const anchorIdx = Math.max(0, sortedCache.findIndex((f) => f.id === (anchorId || selectedId)));
      const curIdx = Math.max(0, sortedCache.findIndex((f) => f.id === selectedId));
      const lo = Math.min(anchorIdx, curIdx);
      const hi = Math.max(anchorIdx, curIdx);
      const range = new SvelteSet<string>();
      for (let i = lo; i <= hi; i++) range.add(sortedCache[i].id);
      const primary = sortedCache[curIdx] ?? null;
      onSelectIdsChange?.(range, primary);
      if (primary) onSelect(primary);
      return;
    }

    if (ev.key === 'Escape' && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey && !ev.altKey) {
      if ((selectedIds?.size ?? 0) > 0 || selectedId) {
        ev.preventDefault();
        anchorId = '';
        onSelectIdsChange?.(new Set(), null);
      }
      return;
    }

    if (ev.key === 'Delete' || ev.key === 'Backspace') {
      if ((selectedIds?.size ?? 0) > 0 || selectedId) {
        ev.preventDefault();
        onDeleteSelected?.();
      }
      return;
    }

    if (
      ev.key === 'Enter' &&
      !ev.ctrlKey &&
      !ev.metaKey &&
      !ev.shiftKey &&
      !ev.altKey &&
      selectedId
    ) {
      const targetFlow = sortedCache.find((f) => f.id === selectedId);
      if (targetFlow) {
        ev.preventDefault();
        onOpenDetail?.(targetFlow);
        return;
      }
    }

    if (sortedCache.length === 0) return;
    const curIdx = Math.max(0, sortedCache.findIndex((f) => f.id === selectedId));
    let nextIdx = -1;
    const pageStep = Math.max(1, Math.floor(viewportHeight / rowHeight) - 1);

    if (ev.key === 'ArrowDown') nextIdx = ev.altKey ? sortedCache.length - 1 : Math.min(sortedCache.length - 1, curIdx + 1);
    else if (ev.key === 'ArrowUp') nextIdx = ev.altKey ? 0 : Math.max(0, curIdx - 1);
    else if (ev.key === 'Home') nextIdx = 0;
    else if (ev.key === 'End') nextIdx = sortedCache.length - 1;
    else if (ev.key === 'PageDown') nextIdx = Math.min(sortedCache.length - 1, curIdx + pageStep);
    else if (ev.key === 'PageUp') nextIdx = Math.max(0, curIdx - pageStep);

    if (nextIdx >= 0) {
      ev.preventDefault();
      const targetFlow = sortedCache[nextIdx];
      if (ev.shiftKey && (ev.key === 'ArrowDown' || ev.key === 'ArrowUp' || ev.key === 'Home' || ev.key === 'End' || ev.key === 'PageDown' || ev.key === 'PageUp')) {
        const effAnchor = anchorId || selectedId || targetFlow.id;
        anchorId = effAnchor;
        const aIdx = Math.max(0, sortedCache.findIndex((f) => f.id === effAnchor));
        const lo = Math.min(aIdx, nextIdx);
        const hi = Math.max(aIdx, nextIdx);
        const range = new SvelteSet<string>();
        for (let i = lo; i <= hi; i++) range.add(sortedCache[i].id);
        onSelectIdsChange?.(range, targetFlow);
      } else {
        anchorId = targetFlow.id;
        onSelectIdsChange?.(new Set([targetFlow.id]), targetFlow);
      }
      onSelect(targetFlow);
      scrollIndexIntoView(nextIdx);
    }
  }

  function openHeaderMenu(ev: MouseEvent, colKey: string): void {
    ev.preventDefault();
    const items = buildColumnHeaderMenuItems(
      columnState,
      colKey,
      {
        onToggleColumn: (key) => {
          const res = toggleColumn(columnState, key);
          if (res.rejected === 'keep_one') {
            toast(t('fcu.keep_one'));
            return;
          }
          onColumnStateChange?.(res.state);
        },
        onResetColumnWidth: (key) => onColumnStateChange?.(resetColumnWidth(columnState, key)),
        onResetAll: () => onColumnStateChange?.(resetColumns()),
      },
      t,
    );
    showContextMenu(ev.clientX, ev.clientY, items, { minWidth: 210 });
  }

  function onResizeDown(ev: PointerEvent, col: FlowColumnSpec): void {
    if (col.pinned) return;
    ev.preventDefault();
    ev.stopPropagation();
    const el = ev.currentTarget as HTMLElement;
    resizingColKey = col.key;
    resizeStartX = ev.clientX;
    resizeStartWidth = getColumnWidth(col, columnState);
    try {
      el.setPointerCapture(ev.pointerId);
    } catch {
      /* ignore */
    }
  }

  function onResizeMove(ev: PointerEvent, col: FlowColumnSpec): void {
    if (resizingColKey !== col.key) return;
    const dx = ev.clientX - resizeStartX;
    onColumnStateChange?.(resizeColumn(columnState, col.key, resizeStartWidth + dx));
  }

  function onResizeUp(ev: PointerEvent): void {
    if (!resizingColKey) return;
    resizingColKey = null;
    try {
      (ev.currentTarget as HTMLElement).releasePointerCapture(ev.pointerId);
    } catch {
      /* ignore */
    }
  }

  function schedulePrefetch(flow: FlowSummary): void {
    if (!onHoverPrefetchFlow) return;
    if (prefetchTimer !== null) clearTimeout(prefetchTimer);
    prefetchTimer = setTimeout(() => {
      prefetchTimer = null;
      onHoverPrefetchFlow(flow);
    }, 80);
  }

  function colTestId(key: string): string | undefined {
    if (key === 'id') return 'wb-flow-cell-id';
    return undefined;
  }

  function rowHasNotesOrItc(flow: FlowSummary): boolean {
    return Boolean(
      (flow.interceptors && flow.interceptors.length > 0) ||
        (flow.interceptorHits && flow.interceptorHits.length > 0) ||
        flow.remark ||
        flow.replay,
    );
  }

  type ResultDotKind = 'tunnel' | 'err' | 'warn' | 'ok' | 'redir' | 'wait';

  function resolveResultDot(flow: FlowSummary): { kind: ResultDotKind; tip: string } {
    const f = flow as FlowSummary & { tunnel?: boolean; scheme?: string; error?: string; certWarning?: string };
    let kind: ResultDotKind = 'wait';
    let tip = t('flow.status_pending');
    if (f.method === 'CONNECT' || f.tunnel || f.scheme === 'socks5') {
      kind = 'tunnel';
      tip = t('flow.status_tunnel');
    } else if (f.error) {
      kind = 'err';
      tip = f.error || t('flow.status_failed');
    } else {
      const c = Number(f.statusCode) || 0;
      if (c >= 200 && c < 300) {
        kind = 'ok';
        tip = t('flow.status_ok', { code: c });
      } else if (c >= 300 && c < 400) {
        kind = 'redir';
        tip = t('flow.status_redir', { code: c });
      } else if (c >= 400) {
        kind = 'err';
        tip = t('flow.status_err', { code: c });
      } else {
        tip = c ? t('flow.status_code', { code: c }) : t('flow.status_pending');
      }
    }
    if (kind !== 'err' && f.certWarning) {
      kind = 'warn';
      tip = f.certWarning;
    }
    return { kind, tip };
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
  class="wb-fl"
  class:wb-fl-unfocused={!hasFocus}
  data-testid="wb-flow-list"
  role="region"
  aria-label={t('tool.workbench')}
  onfocusin={() => (hasFocus = true)}
  onfocusout={() => (hasFocus = false)}
  onkeydown={handleViewportKeyDown}
>
  <div
    class="wb-fl-head"
    role="row"
    tabindex="-1"
    bind:this={headEl}
    oncontextmenu={(e) => openHeaderMenu(e, '')}
  >
    {#each visibleCols as col (col.key)}
      {@const w = getColumnWidth(col, columnState)}
      {@const sorted = columnState.sort.key === col.key}
      {@const isFlex = col.key === 'path' || col.key === 'url'}
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <div
        class={`wb-hcell wb-col-${col.key}`}
        class:wb-hcell-flex={isFlex}
        class:wb-hcell-sorted={sorted}
        class:wb-col-right={col.align === 'right'}
        style:width={isFlex ? undefined : `${w}px`}
        style:min-width={isFlex ? `${Math.max(120, w)}px` : undefined}
        data-col-key={col.key}
        role="columnheader"
        tabindex="-1"
        draggable={!col.pinned}
        onclick={() => {
          if (col.sortable) onColumnStateChange?.(applyColumnSort(columnState, col.key));
        }}
        oncontextmenu={(e) => openHeaderMenu(e, col.key)}
        ondragstart={(e) => {
          if (col.pinned) return;
          dragColKey = col.key;
          if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
        }}
        ondragover={(e) => {
          if (dragColKey && !col.pinned && dragColKey !== col.key) e.preventDefault();
        }}
        ondrop={(e) => {
          if (dragColKey && !col.pinned && dragColKey !== col.key) {
            e.preventDefault();
            onColumnStateChange?.(reorderColumns(columnState, dragColKey, col.key, true));
          }
          dragColKey = null;
        }}
        ondragend={() => (dragColKey = null)}
      >
        <span class="wb-hlabel">{col.key === 'result' ? '' : getColumnLabel(col, t)}</span>
        {#if sorted}
          <span class="wb-sort-arrow" aria-hidden="true">
            {columnState.sort.dir === 'asc' ? '▲' : '▼'}
          </span>
        {/if}
        {#if !col.pinned}
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <!-- svelte-ignore a11y_click_events_have_key_events -->
          <span
            class="wb-col-resizer"
            onpointerdown={(e) => onResizeDown(e, col)}
            onpointermove={(e) => onResizeMove(e, col)}
            onpointerup={onResizeUp}
            onpointercancel={onResizeUp}
            onclick={(e) => e.stopPropagation()}
          ></span>
        {/if}
      </div>
    {/each}
  </div>

  <div
    class="wb-fl-viewport"
    data-testid="wb-flow-viewport"
    tabindex="0"
    role="grid"
    aria-label={t('tool.workbench')}
    bind:this={viewportEl}
    onscroll={onScroll}
  >
    {#if sortedCache.length === 0}
      <div class="wb-fl-empty" data-testid="wb-flow-empty">
        <Icon name="ic_page_empty" />
        <span>{emptyText || t('fl.list_empty')}</span>
      </div>
    {:else}
      <div class="wb-fl-spacer" style:height={`${win.topSpacerPx}px`} aria-hidden="true"></div>

      {#each visibleFlows as flow, vIdx (flow.id)}
        {@const absIdx = win.startIndex + vIdx}
        {@const selected = isRowSelected(flow.id)}
        {@const dot = resolveResultDot(flow)}
        {@const proto = flowProtocolLabel(flow)}
        {@const stTone = statusTone(flow.statusCode, flow.pending)}
        {@const mTone = methodTone(flow.method)}
        {@const pTone = protocolTone(proto)}
        {@const hl = (flow.highlight || '') as HighlightColor}
        {@const isDiffBase = Boolean(diffBaseId && diffBaseId === String(flow.id))}
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <div
          class="wb-row"
          class:wb-row-selected={selected}
          class:wb-row-error={!hl && stTone === 'error'}
          class:wb-row-warn={!hl && stTone === 'warn'}
          class:wb-row-read={Boolean(flow.read)}
          class:wb-row-strike={hl === 'strike'}
          class:wb-row-diff-base={isDiffBase}
          style:height={`${rowHeight}px`}
          style:--wb-hl-color={hl && hl !== 'strike' ? HIGHLIGHT_HEX[hl] : undefined}
          data-testid="wb-flow-row"
          data-flow-id={flow.id}
          data-selected={selected ? '1' : '0'}
          data-highlight={hl || undefined}
          data-read={flow.read ? '1' : '0'}
          data-diff-base={isDiffBase ? '1' : undefined}
          role="row"
          tabindex="-1"
          aria-selected={selected}
          onclick={(e) => handleRowClick(e, flow, absIdx)}
          ondblclick={() => onOpenDetail?.(flow)}
          onmouseenter={() => schedulePrefetch(flow)}
          oncontextmenu={(e) => {
            if (!isRowSelected(flow.id)) {
              anchorId = flow.id;
              onSelectIdsChange?.(new Set([flow.id]), flow);
              onSelect(flow);
            }
            onRowContextMenu?.(e, flow);
          }}
        >
          {#each visibleCols as col (col.key)}
            {@const w = getColumnWidth(col, columnState)}
            {@const isFlex = col.key === 'path' || col.key === 'url'}
            <span
              class={`wb-col wb-col-${col.key}`}
              class:wb-col-flex={isFlex}
              class:wb-col-right={col.align === 'right'}
              class:wb-mono={col.mono}
              style:width={isFlex ? undefined : `${w}px`}
              style:min-width={isFlex ? `${Math.max(120, w)}px` : undefined}
              data-testid={colTestId(col.key)}
            >
              {#if col.key === 'result'}
                <span
                  class={`wb-rdot wb-rdot-${dot.kind}`}
                  data-testid="wb-flow-result-dot"
                  data-dot-kind={dot.kind}
                  data-tip={dot.tip}
                  aria-label={dot.tip}
                ></span>
              {:else if col.key === 'icon'}
                <Icon name={flowContentIconName(flow)} size={13} />
              {:else if col.key === 'method'}
                <span class={`wb-badge-method wb-m-${mTone} wb-mono`}>{flow.method}</span>
              {:else if col.key === 'status'}
                <span class={`wb-badge-status wb-st-${stTone} wb-mono`}>
                  {flow.pending || !flow.statusCode ? '…' : flow.statusCode}
                </span>
              {:else if col.key === 'protocol'}
                <span class={`wb-badge-proto wb-p-${pTone} wb-mono`}>{proto}</span>
              {:else if col.key === 'name' || col.key === 'path'}
                <span class="wb-trunc wb-cell-with-marks">
                  <span class="wb-trunc">{flowCellText(col, flow, t)}</span>
                  {#if col.key === 'path' && rowHasNotesOrItc(flow)}
                    {#if flow.replay}
                      <span class="wb-mark wb-mark-rep" data-tip={t('fc.replay')}>R</span>
                    {/if}
                    {#if flow.remark}
                      <span class="wb-mark wb-mark-note" data-tip={flow.remark}>
                        <Icon name="ui_edit" size={10} />
                      </span>
                    {/if}
                    {#if flow.interceptors && flow.interceptors.length > 0}
                      <span class="wb-mark wb-mark-itc" data-tip={flow.interceptors.join(', ')}>
                        <Icon name="ic_capture_rewrite" size={10} />
                      </span>
                    {/if}
                  {/if}
                </span>
              {:else if col.key === 'app'}
                {@const appInfo = resolveFlowApp(flow)}
                {#if appInfo}
                  <span
                    class="wb-app-cell"
                    data-tip={appInfo.isPkg && appInfo.label !== appInfo.value
                      ? `${appInfo.label} (${appInfo.value})`
                      : appInfo.label}
                  >
                    {#if !failedAppIcons.has(appInfo.value)}
                      <img
                        class="wb-app-cell-ico"
                        src={getAppIconUrl(appInfo.value, appInfo.isPkg, appMetaRev)}
                        alt=""
                        onerror={() => failedAppIcons.add(appInfo.value)}
                      />
                    {:else}
                      <span class="wb-app-cell-fallback" aria-hidden="true">
                        <Icon name={appInfo.isPkg ? 'ic_device_iphone' : 'ic_device_desktop'} size={14} />
                      </span>
                    {/if}
                    <span class="wb-trunc">{appInfo.label}</span>
                  </span>
                {/if}
              {:else}
                <span class="wb-trunc wb-muted">{flowCellText(col, flow, t)}</span>
              {/if}
            </span>
          {/each}
        </div>
      {/each}

      <div class="wb-fl-spacer" style:height={`${win.bottomSpacerPx}px`} aria-hidden="true"></div>

      {#if hasOlder && !olderDone && onLoadOlder}
        <div class="wb-older-row">
          <button
            type="button"
            class="wb-older-btn"
            data-testid="wb-load-older"
            disabled={olderBusy}
            onclick={onLoadOlder}
          >
            {olderBusy ? t('fl.loading') : t('fl.load_older', { n: 800 })}
          </button>
        </div>
      {/if}
    {/if}
  </div>
</div>

<style>
  .wb-fl {
    flex: 1 1 auto;
    min-height: 0;
    min-width: 0;
    display: flex;
    flex-direction: column;
    background: var(--wb-surface-container-lowest);
  }

  .wb-fl-head {
    display: flex;
    align-items: center;
    height: 30px;
    padding: 0 8px 0 4px;
    background: var(--wb-surface-container-low);
    border-bottom: 1px solid var(--wb-outline-variant);
    font-size: var(--wb-fs-xs);
    font-weight: 500;
    color: var(--wb-on-surface-variant);
    flex-shrink: 0;
    overflow: hidden;
    user-select: none;
  }

  .wb-hcell {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 100%;
    padding: 0 6px;
    flex-shrink: 0;
    box-sizing: border-box;
    cursor: pointer;
    overflow: hidden;
  }

  .wb-hcell:hover {
    color: var(--wb-on-surface);
    background: var(--wb-surface-container);
  }

  .wb-hcell-flex,
  .wb-col-flex {
    flex: 1 1 200px;
  }

  .wb-col-right {
    justify-content: flex-end;
    text-align: right;
  }

  .wb-hcell-sorted {
    color: var(--wb-primary);
    font-weight: 600;
  }

  .wb-hlabel {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .wb-sort-arrow {
    font-size: 9px;
    flex-shrink: 0;
  }

  .wb-col-resizer {
    position: absolute;
    right: 0;
    top: 4px;
    bottom: 4px;
    width: 6px;
    cursor: col-resize;
    border-right: 1px solid transparent;
  }

  .wb-hcell:hover .wb-col-resizer {
    border-right-color: var(--wb-outline-variant);
  }

  .wb-col-resizer:hover {
    border-right-color: var(--wb-primary);
  }

  .wb-fl-viewport {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    overflow-x: auto;
    position: relative;
    outline: none;
  }

  .wb-fl-spacer {
    width: 100%;
    flex-shrink: 0;
  }

  .wb-fl-empty {
    height: 100%;
    min-height: 140px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    color: var(--wb-on-surface-variant);
    font-size: var(--wb-fs-sm);
    opacity: 0.78;
  }

  .wb-fl-empty :global(svg) {
    width: 28px;
    height: 28px;
  }

  .wb-row {
    display: flex;
    align-items: center;
    padding: 0 8px 0 4px;
    border-left: 2px solid transparent;
    border-bottom: 1px solid var(--wb-divider-subtle, var(--wb-outline-variant));
    color: var(--wb-on-surface);
    font-size: var(--wb-fs-xs);
    cursor: pointer;
    outline: none;
    transition: background-color var(--wb-dur-state) var(--wb-ease-state);
    box-sizing: border-box;
  }

  .wb-row[data-highlight]:not([data-highlight='strike']):not(.wb-row-selected) {
    background: color-mix(in srgb, var(--wb-hl-color) 15%, transparent);
    border-left-color: var(--wb-hl-color);
  }

  .wb-row-strike {
    text-decoration: line-through;
    opacity: 0.65;
  }

  .wb-row-read:not(.wb-row-selected) {
    opacity: 0.62;
  }

  .wb-row-diff-base {
    box-shadow: inset 3px 0 0 var(--wb-tertiary);
  }

  .wb-row:not(.wb-row-selected):not(.wb-row-error):not(.wb-row-warn):not([data-highlight]):hover {
    background: var(--wb-surface-container-low);
  }

  .wb-row-error:not(.wb-row-selected) {
    background: var(--wb-row-err-bg, rgba(248, 113, 113, 0.10));
  }

  .wb-row-warn:not(.wb-row-selected) {
    background: var(--wb-row-warn-bg, rgba(251, 191, 36, 0.09));
  }

  .wb-row-selected,
  .wb-row-selected:hover {
    background: var(--wb-row-sel-bg);
    border-left-color: var(--wb-row-sel-indicator);
    color: var(--wb-on-primary-container);
    border-bottom-color: color-mix(in srgb, var(--wb-primary) 18%, var(--wb-divider-subtle, var(--wb-outline-variant)));
  }

  .wb-fl-unfocused .wb-row-selected,
  .wb-fl-unfocused .wb-row-selected:hover {
    background: color-mix(in srgb, var(--wb-row-sel-bg) 55%, var(--wb-surface-container));
  }

  .wb-row-selected .wb-col-id {
    color: var(--wb-primary);
    font-weight: 600;
  }

  .wb-row-selected .wb-muted:not(.wb-col-id) {
    color: color-mix(in srgb, var(--wb-on-primary-container) 78%, transparent);
  }

  .wb-col {
    display: inline-flex;
    align-items: center;
    padding: 0 6px;
    flex-shrink: 0;
    min-width: 0;
    box-sizing: border-box;
  }

  .wb-col-result {
    justify-content: center;
    padding: 0;
  }

  .wb-muted {
    color: var(--wb-on-surface-variant);
  }

  .wb-trunc {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .wb-cell-with-marks {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
    width: 100%;
  }

  .wb-mark {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    color: var(--wb-primary);
    opacity: 0.85;
  }

  .wb-mark-rep {
    font-family: var(--wb-font-mono);
    font-size: 9px;
    font-weight: 700;
    padding: 0 3px;
    border-radius: var(--wb-r-xs);
    background: var(--wb-tertiary-container);
    color: var(--wb-tertiary);
  }

  .wb-rdot {
    width: 8px;
    height: 8px;
    border-radius: var(--wb-r-full);
    display: inline-block;
    flex-shrink: 0;
    box-sizing: border-box;
  }

  .wb-rdot-ok {
    background: var(--wb-success);
  }

  .wb-rdot-redir {
    background: var(--wb-primary);
  }

  .wb-rdot-warn {
    background: var(--wb-warning);
  }

  .wb-rdot-err {
    background: var(--wb-error);
  }

  .wb-rdot-wait {
    background: var(--wb-outline);
    opacity: 0.6;
  }

  .wb-rdot-tunnel {
    background: transparent;
    border: 1.5px solid var(--wb-on-surface-variant);
  }

  .wb-row-selected .wb-rdot-tunnel {
    border-color: var(--wb-on-primary-container);
  }

  .wb-older-row {
    display: flex;
    justify-content: center;
    padding: 10px;
  }

  .wb-older-btn {
    height: 26px;
    padding: 0 14px;
    border-radius: var(--wb-r-full);
    border: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container);
    color: var(--wb-on-surface);
    font-size: var(--wb-fs-xs);
    cursor: pointer;
  }

  .wb-older-btn:hover:not(:disabled) {
    background: var(--wb-surface-container-high);
  }

  .wb-badge-method,
  .wb-badge-proto,
  .wb-badge-status {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 18px;
    padding: 0 6px;
    border-radius: var(--wb-r-xs);
    font-size: var(--wb-fs-xs);
    font-weight: 600;
    line-height: 1;
    letter-spacing: 0.02em;
    white-space: nowrap;
  }

  .wb-badge-status {
    min-width: 36px;
  }

  .wb-m-get { background: var(--wb-method-get-bg); color: var(--wb-method-get-fg); }
  .wb-m-post { background: var(--wb-method-post-bg); color: var(--wb-method-post-fg); }
  .wb-m-put { background: var(--wb-method-put-bg); color: var(--wb-method-put-fg); }
  .wb-m-patch { background: var(--wb-method-patch-bg); color: var(--wb-method-patch-fg); }
  .wb-m-delete { background: var(--wb-method-delete-bg); color: var(--wb-method-delete-fg); }
  .wb-m-head { background: var(--wb-method-head-bg); color: var(--wb-method-head-fg); }
  .wb-m-options { background: var(--wb-method-options-bg); color: var(--wb-method-options-fg); }

  .wb-st-ok { background: var(--wb-success-container); color: var(--wb-success); }
  .wb-st-redirect { background: var(--wb-tertiary-container); color: var(--wb-tertiary); }
  .wb-st-warn { background: var(--wb-warning-container); color: var(--wb-warning); }
  .wb-st-error { background: var(--wb-error-container); color: var(--wb-error); }
  .wb-st-pending,
  .wb-st-neutral { background: var(--wb-surface-container); color: var(--wb-on-surface-variant); }

  .wb-p-h1 { background: var(--wb-surface-container); color: var(--wb-on-surface-variant); }
  .wb-p-h2 { background: var(--wb-proto-h2-bg); color: var(--wb-proto-h2-fg); }
  .wb-p-ws { background: var(--wb-proto-ws-bg); color: var(--wb-proto-ws-fg); }
  .wb-p-sse { background: var(--wb-proto-sse-bg); color: var(--wb-proto-sse-fg); }
  .wb-p-grpc { background: var(--wb-proto-grpc-bg); color: var(--wb-proto-grpc-fg); }
  .wb-p-pb { background: var(--wb-proto-pb-bg); color: var(--wb-proto-pb-fg); }

  .wb-app-cell {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    width: 100%;
    color: var(--wb-on-surface);
  }

  .wb-app-cell-ico {
    width: 16px;
    height: 16px;
    flex-shrink: 0;
    border-radius: 3px;
    object-fit: contain;
  }

  .wb-app-cell-fallback {
    width: 16px;
    height: 16px;
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--wb-on-surface-variant);
  }
</style>
