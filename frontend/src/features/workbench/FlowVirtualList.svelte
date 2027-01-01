<script lang="ts">
  // High-density virtualized flow list (Spec #1 / Ticket #4).
  // Uses pure computeVirtualWindow math with calm tinted selection row +
  // 2px left indicator bar (no full-row solid fill), tabular-nums, and
  // semantic method/status/protocol badges.
  import type { FlowSummary } from '../../lib/flow-filter';
  import { getFlowHost } from '../../lib/flow-filter';
  import { t } from '../../lib/i18n.svelte';
  import Icon from '../../lib/ui/Icon.svelte';
  import {
    computeVirtualWindow,
    DEFAULT_FLOW_ROW_HEIGHT,
  } from '../../lib/virtual-list';
  import {
    displayFlowPath,
    flowProtocolLabel,
    formatBytes,
    formatDuration,
    formatTimeShort,
    methodTone,
    protocolTone,
    statusTone,
  } from './format';

  interface Props {
    flows: FlowSummary[];
    selectedId: string;
    favoriteIds: Set<string>;
    rowHeight?: number;
    onSelect: (flow: FlowSummary) => void;
    onToggleFavorite: (flowId: string) => void;
  }

  let {
    flows,
    selectedId,
    favoriteIds,
    rowHeight = DEFAULT_FLOW_ROW_HEIGHT,
    onSelect,
    onToggleFavorite,
  }: Props = $props();

  let headEl: HTMLDivElement | null = $state(null);
  let viewportEl: HTMLDivElement | null = $state(null);
  let viewportHeight = $state(420);
  let scrollTop = $state(0);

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
  }

  let win = $derived(
    computeVirtualWindow({
      totalItems: flows.length,
      rowHeight,
      viewportHeight,
      scrollTop,
      overscan: 6,
    }),
  );

  let visibleFlows = $derived(flows.slice(win.startIndex, win.endIndex));
</script>

<div class="wb-fl" data-testid="wb-flow-list">
  <div class="wb-fl-head" role="row" bind:this={headEl}>
    <span class="wb-col wb-col-fav" aria-hidden="true"></span>
    <span class="wb-col wb-col-id">#</span>
    <span class="wb-col wb-col-method">{t('fl.find_method')}</span>
    <span class="wb-col wb-col-status">{t('fl.find_status')}</span>
    <span class="wb-col wb-col-proto">{t('col.proto')}</span>
    <span class="wb-col wb-col-host">{t('col.host')}</span>
    <span class="wb-col wb-col-path">{t('fc.path')}</span>
    <span class="wb-col wb-col-time">{t('di.col_time')}</span>
    <span class="wb-col wb-col-dur">{t('diff.ov_duration')}</span>
    <span class="wb-col wb-col-size">{t('di.col_size')}</span>
  </div>

  <div
    class="wb-fl-viewport"
    data-testid="wb-flow-viewport"
    bind:this={viewportEl}
    onscroll={onScroll}
  >
    {#if flows.length === 0}
      <div class="wb-fl-empty" data-testid="wb-flow-empty">
        <Icon name="ic_page_empty" />
        <span>{t('fl.list_empty')}</span>
      </div>
    {:else}
      <div class="wb-fl-spacer" style:height={`${win.topSpacerPx}px`} aria-hidden="true"></div>

      {#each visibleFlows as flow (flow.id)}
        {@const selected = flow.id === selectedId}
        {@const fav = favoriteIds.has(flow.id)}
        {@const proto = flowProtocolLabel(flow)}
        {@const stTone = statusTone(flow.statusCode, flow.pending)}
        {@const mTone = methodTone(flow.method)}
        {@const pTone = protocolTone(proto)}
        {@const host = getFlowHost(flow)}
        {@const size = flow.totalSize || (flow.respSize || 0) + (flow.reqSize || 0)}
        <div
          class="wb-row"
          class:wb-row-selected={selected}
          class:wb-row-error={stTone === 'error'}
          class:wb-row-warn={stTone === 'warn'}
          style:height={`${rowHeight}px`}
          data-testid="wb-flow-row"
          data-flow-id={flow.id}
          data-selected={selected ? '1' : '0'}
          role="row"
          tabindex="0"
          aria-selected={selected}
          onclick={() => onSelect(flow)}
          onkeydown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onSelect(flow);
            }
          }}
        >
          <span class="wb-col wb-col-fav">
            <button
              type="button"
              class="wb-row-fav"
              class:wb-row-fav-on={fav}
              data-testid="wb-flow-fav-btn"
              aria-label={t('fx.my_favorites')}
              aria-pressed={fav}
              onclick={(e) => {
                e.stopPropagation();
                onToggleFavorite(flow.id);
              }}
            >
              <Icon name="ui_star_fill" />
            </button>
          </span>
          <span class="wb-col wb-col-id wb-mono wb-muted" data-testid="wb-flow-cell-id">{flow.id}</span>
          <span class="wb-col wb-col-method">
            <span class={`wb-badge-method wb-m-${mTone} wb-mono`}>{flow.method}</span>
          </span>
          <span class="wb-col wb-col-status">
            <span class={`wb-badge-status wb-st-${stTone} wb-mono`}>
              {flow.pending || !flow.statusCode ? '…' : flow.statusCode}
            </span>
          </span>
          <span class="wb-col wb-col-proto">
            <span class={`wb-badge-proto wb-p-${pTone} wb-mono`}>{proto}</span>
          </span>
          <span class="wb-col wb-col-host wb-mono wb-trunc">{host || '-'}</span>
          <span class="wb-col wb-col-path wb-mono wb-trunc">{displayFlowPath(flow)}</span>
          <span class="wb-col wb-col-time wb-mono wb-muted">
            {formatTimeShort(flow.time, flow.reqStartMs)}
          </span>
          <span class="wb-col wb-col-dur wb-mono">
            {formatDuration(flow.durationMs, flow.pending)}
          </span>
          <span class="wb-col wb-col-size wb-mono wb-muted">{formatBytes(size)}</span>
        </div>
      {/each}

      <div class="wb-fl-spacer" style:height={`${win.bottomSpacerPx}px`} aria-hidden="true"></div>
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
    padding: 0 8px 0 6px;
    background: var(--wb-surface-container-low);
    border-bottom: 1px solid var(--wb-outline-variant);
    font-size: var(--wb-fs-xs);
    font-weight: 500;
    color: var(--wb-on-surface-variant);
    flex-shrink: 0;
    overflow: hidden;
    user-select: none;
  }

  .wb-fl-head .wb-col {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .wb-fl-viewport {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    overflow-x: auto;
    position: relative;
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

  .wb-row:not(.wb-row-selected):not(.wb-row-error):not(.wb-row-warn):hover {
    background: var(--wb-surface-container-low);
  }

  .wb-row-error:not(.wb-row-selected) {
    background: var(--wb-row-err-bg, rgba(248, 113, 113, 0.10));
  }

  .wb-row-error:not(.wb-row-selected):hover {
    background: var(--wb-row-err-hover, rgba(248, 113, 113, 0.16));
  }

  .wb-row-warn:not(.wb-row-selected) {
    background: var(--wb-row-warn-bg, rgba(251, 191, 36, 0.09));
  }

  .wb-row-warn:not(.wb-row-selected):hover {
    background: var(--wb-row-warn-hover, rgba(251, 191, 36, 0.15));
  }

  .wb-row:focus-visible {
    box-shadow: inset 0 0 0 1px var(--wb-focus-ring);
  }

  .wb-row-selected,
  .wb-row-selected:hover {
    background: var(--wb-row-sel-bg);
    border-left-color: var(--wb-row-sel-indicator);
    color: var(--wb-on-primary-container);
    border-bottom-color: color-mix(in srgb, var(--wb-primary) 18%, var(--wb-divider-subtle, var(--wb-outline-variant)));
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
    padding: 0 5px;
    flex-shrink: 0;
    min-width: 0;
    box-sizing: border-box;
  }

  .wb-col-fav {
    width: 26px;
    justify-content: center;
    padding: 0;
  }

  .wb-col-id {
    width: 48px;
    justify-content: flex-end;
  }

  .wb-col-method {
    width: 66px;
  }

  .wb-col-status {
    width: 92px;
    justify-content: flex-end;
  }

  .wb-col-proto {
    width: 72px;
  }

  .wb-col-host {
    width: 190px;
  }

  .wb-col-path {
    flex: 1 1 200px;
    min-width: 140px;
  }

  .wb-col-time {
    width: 74px;
    justify-content: flex-end;
  }

  .wb-col-dur {
    width: 68px;
    justify-content: flex-end;
  }

  .wb-col-size {
    width: 74px;
    justify-content: flex-end;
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

  .wb-row-fav {
    width: 20px;
    height: 20px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 0;
    border-radius: var(--wb-r-xs);
    background: transparent;
    color: var(--wb-outline);
    opacity: 0.45;
    padding: 0;
    cursor: pointer;
  }

  .wb-row-fav :global(svg) {
    width: 12px;
    height: 12px;
  }

  .wb-row-fav:hover,
  .wb-row-fav-on {
    opacity: 1;
    color: var(--wb-warning);
  }

  /* Semantic method badges */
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

  /* Semantic status badges */
  .wb-st-ok { background: var(--wb-success-container); color: var(--wb-success); }
  .wb-st-redirect { background: var(--wb-tertiary-container); color: var(--wb-tertiary); }
  .wb-st-warn { background: var(--wb-warning-container); color: var(--wb-warning); }
  .wb-st-error { background: var(--wb-error-container); color: var(--wb-error); }
  .wb-st-pending,
  .wb-st-neutral { background: var(--wb-surface-container); color: var(--wb-on-surface-variant); }

  /* Semantic protocol badges */
  .wb-p-h1 { background: var(--wb-surface-container); color: var(--wb-on-surface-variant); }
  .wb-p-h2 { background: var(--wb-proto-h2-bg); color: var(--wb-proto-h2-fg); }
  .wb-p-ws { background: var(--wb-proto-ws-bg); color: var(--wb-proto-ws-fg); }
  .wb-p-sse { background: var(--wb-proto-sse-bg); color: var(--wb-proto-sse-fg); }
  .wb-p-grpc { background: var(--wb-proto-grpc-bg); color: var(--wb-proto-grpc-fg); }
  .wb-p-pb { background: var(--wb-proto-pb-bg); color: var(--wb-proto-pb-fg); }
</style>
