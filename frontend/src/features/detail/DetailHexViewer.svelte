<script lang="ts">
  // Interactive Virtualized 16-byte Aligned Hex Viewer (M1-Parity #21 — Lazy-Loaded)
  // - Virtualized row scrolling for up to 256KB Range chunks
  // - Click / drag byte selection
  // - Offset jump
  // - Live Data Inspector bar (u8, i8, u16/i16/u32/i32/u64/f32/f64 LE+BE, ASCII/UTF-8)
  // - Hex / Text / Regex search & copy
  // - Supports loading Range header chunk from /api/flow/{id}/body
  import { tick, type Snippet } from 'svelte';
  import { t } from '../../lib/i18n.svelte';
  import { copyText } from '../../lib/ui/clipboard';
  import Icon from '../../lib/ui/Icon.svelte';
  import { fetchBodyBytes, HEX_RANGE_BYTES } from '../workbench/detail-api';
  import { formatBytes } from '../workbench/format';
  import { bytesToHex, hexToUint8 } from './protocol-decoders';

  interface Props {
    flowId: string;
    side: 'req' | 'resp';
    bytes?: Uint8Array | null;
    fallbackText?: string;
    totalBytes?: number;
    truncated?: boolean;
    loadRemote?: boolean;
    leftSlot?: Snippet;
  }

  let {
    flowId,
    side,
    bytes = null,
    fallbackText = '',
    totalBytes = 0,
    truncated = false,
    loadRemote = false,
    leftSlot,
  }: Props = $props();

  const ROW_H = 22;
  const OVERSCAN = 12;

  let remoteBytes = $state<Uint8Array | null>(null);
  let remoteTotal = $state(0);
  let loading = $state(false);
  let errorMsg = $state('');
  let offsetStart = $state(0);

  let endian = $state<'le' | 'be'>('le');
  let selStart = $state<number>(0);
  let selEnd = $state<number>(0);
  let dragging = $state(false);
  let findOpen = $state(false);
  let searchInputEl: HTMLInputElement | null = $state(null);
  let jumpInput = $state('');
  let searchMode = $state<'hex' | 'text' | 'regex'>('hex');
  let searchQuery = $state('');
  let searchError = $state('');
  let hitOffsets = $state<number[]>([]);
  let activeHit = $state(0);

  let showFindDrawer = $derived(findOpen || searchQuery.length > 0 || jumpInput.length > 0);

  let scrollEl: HTMLDivElement | null = $state(null);
  let scrollTop = $state(0);
  let viewH = $state(300);

  $effect(() => {
    if (!loadRemote || !flowId) {
      remoteBytes = null;
      remoteTotal = 0;
      loading = false;
      errorMsg = '';
      return;
    }
    const ctrl = new AbortController();
    loading = true;
    errorMsg = '';
    void fetchBodyBytes(flowId, side, {
      start: offsetStart,
      end: offsetStart + HEX_RANGE_BYTES - 1,
      signal: ctrl.signal,
    })
      .then((res) => {
        if (ctrl.signal.aborted) return;
        remoteBytes = res.bytes;
        remoteTotal = res.totalBytes;
        loading = false;
      })
      .catch((err) => {
        if (ctrl.signal.aborted) return;
        remoteBytes = null;
        remoteTotal = 0;
        const status = (err as { status?: number })?.status;
        if (status !== 404 || !fallbackText) {
          errorMsg = err instanceof Error ? err.message : String(err);
        }
        loading = false;
      });
    return () => ctrl.abort();
  });

  let activeBytes = $derived.by<Uint8Array>(() => {
    if (remoteBytes) return remoteBytes;
    if (bytes) return bytes;
    if (fallbackText) return new TextEncoder().encode(fallbackText);
    return new Uint8Array(0);
  });

  let effectiveTotal = $derived(
    remoteBytes
      ? remoteTotal || activeBytes.byteLength
      : truncated && totalBytes > activeBytes.byteLength
        ? totalBytes
        : activeBytes.byteLength,
  );
  let isTruncated = $derived(
    remoteBytes
      ? effectiveTotal > activeBytes.byteLength || offsetStart > 0
      : Boolean(truncated),
  );
  let rowCount = $derived(Math.ceil(activeBytes.byteLength / 16));
  let startRow = $derived(Math.max(0, Math.floor(scrollTop / ROW_H) - OVERSCAN));
  let endRow = $derived(Math.min(rowCount, Math.ceil((scrollTop + viewH) / ROW_H) + OVERSCAN));
  let visibleRows = $derived.by(() => {
    const out: Array<{ rowIdx: number; off: number; slice: Uint8Array }> = [];
    for (let r = startRow; r < endRow; r++) {
      const off = r * 16;
      out.push({ rowIdx: r, off, slice: activeBytes.subarray(off, Math.min(off + 16, activeBytes.length)) });
    }
    return out;
  });

  let minSel = $derived(Math.min(selStart, selEnd));
  let maxSel = $derived(Math.max(selStart, selEnd));

  $effect(() => {
    const el = scrollEl;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const sync = (): void => {
      if (el.clientHeight > 0) viewH = el.clientHeight;
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  });

  let inspector = $derived.by(() => {
    const idx = minSel;
    if (activeBytes.length === 0 || idx < 0 || idx >= activeBytes.length) return null;
    const rem = activeBytes.subarray(idx);
    const dv = new DataView(rem.buffer, rem.byteOffset, rem.byteLength);
    const le = endian === 'le';
    return {
      offset: offsetStart + idx,
      u8: rem[0],
      i8: dv.getInt8(0),
      u16: rem.length >= 2 ? dv.getUint16(0, le) : null,
      i16: rem.length >= 2 ? dv.getInt16(0, le) : null,
      u32: rem.length >= 4 ? dv.getUint32(0, le) : null,
      i32: rem.length >= 4 ? dv.getInt32(0, le) : null,
      u64: rem.length >= 8 ? dv.getBigUint64(0, le).toString() : null,
      f32: rem.length >= 4 ? dv.getFloat32(0, le).toPrecision(6) : null,
      f64: rem.length >= 8 ? dv.getFloat64(0, le).toPrecision(8) : null,
    };
  });

  function isSelected(byteIdx: number): boolean {
    return byteIdx >= minSel && byteIdx <= maxSel;
  }

  function asciiChar(b: number): string {
    return b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : '.';
  }

  function runSearch(): void {
    searchError = '';
    const q = searchQuery.trim();
    if (!q) {
      hitOffsets = [];
      return;
    }
    const found: number[] = [];
    if (searchMode === 'hex') {
      const clean = q.replace(/^0x/i, '').replace(/\s+/g, '');
      if (!/^[0-9a-fA-F]{2,}$/.test(clean) || clean.length % 2 !== 0) {
        searchError = t('detail.find_hex_invalid');
        hitOffsets = [];
        return;
      }
      const needle = hexToUint8(clean);
      for (let i = 0; i <= activeBytes.length - needle.length; i++) {
        let ok = true;
        for (let j = 0; j < needle.length; j++) {
          if (activeBytes[i + j] !== needle[j]) {
            ok = false;
            break;
          }
        }
        if (ok) {
          found.push(i);
          if (found.length >= 500) break;
        }
      }
    } else if (searchMode === 'text') {
      const needle = new TextEncoder().encode(q);
      for (let i = 0; i <= activeBytes.length - needle.length; i++) {
        let ok = true;
        for (let j = 0; j < needle.length; j++) {
          if (activeBytes[i + j] !== needle[j]) {
            ok = false;
            break;
          }
        }
        if (ok) {
          found.push(i);
          if (found.length >= 500) break;
        }
      }
    } else {
      try {
        const re = new RegExp(q, 'gi');
        const latin = new TextDecoder('latin1').decode(activeBytes);
        let m: RegExpExecArray | null;
        while ((m = re.exec(latin)) !== null) {
          found.push(m.index);
          if (m[0].length === 0) re.lastIndex++;
          if (found.length >= 500) break;
        }
      } catch (err) {
        searchError = err instanceof Error ? err.message : t('common.regex_error');
        hitOffsets = [];
        return;
      }
    }
    hitOffsets = found;
    activeHit = 0;
    if (found.length > 0) jumpToOffset(found[0]);
  }

  function jumpToOffset(localOff: number): void {
    const safe = Math.max(0, Math.min(activeBytes.length - 1, localOff));
    selStart = safe;
    selEnd = safe;
    if (scrollEl) {
      const y = Math.floor(safe / 16) * ROW_H;
      scrollEl.scrollTop = Math.max(0, y - viewH / 3);
      scrollTop = scrollEl.scrollTop;
    }
  }

  function handleJump(): void {
    const raw = jumpInput.trim();
    if (!raw) return;
    const n = raw.startsWith('0x') || raw.startsWith('0X') ? parseInt(raw, 16) : parseInt(raw, 10);
    if (!Number.isFinite(n) || n < 0) return;
    jumpToOffset(n - offsetStart);
  }

  function copySelectedHex(): void {
    const slice = activeBytes.subarray(minSel, maxSel + 1);
    copyText(bytesToHex(slice));
  }

  function stepHit(delta: number): void {
    if (hitOffsets.length === 0) return;
    activeHit = (activeHit + delta + hitOffsets.length) % hitOffsets.length;
    jumpToOffset(hitOffsets[activeHit]);
  }

  function openFindDrawer(): void {
    findOpen = true;
    void tick().then(() => searchInputEl?.focus());
  }

  function closeFindDrawer(): void {
    searchQuery = '';
    jumpInput = '';
    hitOffsets = [];
    searchError = '';
    activeHit = 0;
    findOpen = false;
  }

  function toggleFindDrawer(): void {
    if (showFindDrawer) closeFindDrawer();
    else openFindDrawer();
  }

  function onContainerKeydown(e: KeyboardEvent): void {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      openFindDrawer();
    } else if (e.key === 'Escape' && findOpen && searchQuery.length === 0 && jumpInput.length === 0) {
      findOpen = false;
    }
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
  class="dhx"
  data-testid={`detail-hex-viewer-${side}`}
  role="region"
  aria-label="Hex viewer"
  onpointerup={() => (dragging = false)}
  onkeydown={onContainerKeydown}
>
  <div class="dhx-bar">
    <div class="dhx-left">
      {#if leftSlot}
        {@render leftSlot()}
      {/if}
    </div>

    <div class="dhx-tools">
      {#if loadRemote && effectiveTotal > HEX_RANGE_BYTES}
        <div class="dhx-range-nav">
          <button
            type="button"
            class="dhx-btn"
            aria-label="Previous chunk"
            disabled={offsetStart <= 0}
            onclick={() => (offsetStart = Math.max(0, offsetStart - HEX_RANGE_BYTES))}
          >←</button>
          <span class="dhx-range-lbl wb-mono wb-tabular">{formatBytes(offsetStart)}</span>
          <button
            type="button"
            class="dhx-btn"
            aria-label="Next chunk"
            disabled={offsetStart + HEX_RANGE_BYTES >= effectiveTotal}
            onclick={() => (offsetStart = offsetStart + HEX_RANGE_BYTES)}
          >→</button>
        </div>
      {/if}
      <button
        type="button"
        class="dhx-btn wb-mono"
        onclick={() => (endian = endian === 'le' ? 'be' : 'le')}
      >
        {endian.toUpperCase()}
      </button>
      <button
        type="button"
        class="dhx-tbtn"
        class:dhx-tbtn-on={showFindDrawer}
        data-testid="dhx-find-toggle"
        data-tip={t('detail.find_tip')}
        aria-label={t('detail.find_tip')}
        aria-pressed={showFindDrawer}
        onclick={toggleFindDrawer}
      >
        <Icon name="ui_search" />
      </button>
      <button
        type="button"
        class="dhx-tbtn"
        data-tip={t('common.copy')}
        aria-label={t('common.copy')}
        onclick={copySelectedHex}
      >
        <Icon name="ic_action_copy" />
      </button>
    </div>
  </div>

  {#if showFindDrawer}
    <div class="dhx-find-drawer">
      <select bind:value={searchMode} aria-label="Search mode">
        <option value="hex">HEX</option>
        <option value="text">TXT</option>
        <option value="regex">RE</option>
      </select>
      <input
        type="text"
        class="dhx-inp wb-mono"
        bind:this={searchInputEl}
        placeholder={t('detail.find_hex_tip')}
        bind:value={searchQuery}
        onkeydown={(e) => {
          if (e.key === 'Enter') {
            if (hitOffsets.length > 0) stepHit(e.shiftKey ? -1 : 1);
            else runSearch();
          } else if (e.key === 'Escape' && !searchQuery && !jumpInput) {
            e.stopPropagation();
            findOpen = false;
          }
        }}
      />
      <button type="button" class="dhx-btn" aria-label={t('detail.find_tip')} onclick={runSearch}>
        <Icon name="ui_search" />
      </button>
      {#if hitOffsets.length > 0}
        <span class="dhx-cnt wb-mono wb-tabular">{activeHit + 1}/{hitOffsets.length}</span>
        <button type="button" class="dhx-btn" aria-label={t('common.prev_match')} onclick={() => stepHit(-1)}>
          <Icon name="ui_arrow_up" />
        </button>
        <button type="button" class="dhx-btn" aria-label={t('common.next_match')} onclick={() => stepHit(1)}>
          <Icon name="ui_arrow_down" />
        </button>
      {/if}
      <input
        type="text"
        class="dhx-jump wb-mono"
        placeholder="0x00"
        aria-label="Jump offset"
        bind:value={jumpInput}
        onkeydown={(e) => {
          if (e.key === 'Enter') handleJump();
          else if (e.key === 'Escape' && !searchQuery && !jumpInput) {
            e.stopPropagation();
            findOpen = false;
          }
        }}
      />
      <button type="button" class="dhx-btn" onclick={handleJump}>Go</button>
      <button type="button" class="dhx-tbtn" data-tip={t('common.close_esc')} aria-label={t('common.close_esc')} onclick={closeFindDrawer}>
        <Icon name="ic_close" />
      </button>
    </div>
  {/if}

  {#if searchError}
    <div class="dhx-err">{searchError}</div>
  {/if}
  {#if errorMsg}
    <div class="dhx-err">{t('ds.load_fail', { msg: errorMsg })}</div>
  {/if}

  {#if isTruncated}
    <div class="dhx-range">
      <span>{t('detail.hex_truncated', { shown: Math.max(1, Math.round(activeBytes.byteLength / 1024)), total: Math.max(1, Math.round(effectiveTotal / 1024)) })}</span>
    </div>
  {/if}

  {#if loading}
    <div class="dhx-empty">{t('fl.loading')}</div>
  {:else if activeBytes.length === 0}
    <div class="dhx-empty">{t('df.kv_empty')}</div>
  {:else}
    <div
      class="dhx-viewport wb-mono"
      bind:this={scrollEl}
      onscroll={(e) => (scrollTop = (e.currentTarget as HTMLDivElement).scrollTop)}
    >
      <div class="dhx-spacer" style:height={`${rowCount * ROW_H}px`}>
        <div class="dhx-slice" style:transform={`translateY(${startRow * ROW_H}px)`}>
          {#each visibleRows as row (row.rowIdx)}
            <div class="dhx-row" style:height={`${ROW_H}px`}>
              <span class="dhx-off wb-tabular">
                {(offsetStart + row.off).toString(16).padStart(8, '0')}
              </span>
              <span class="dhx-bytes">
                {#each Array.from({ length: 16 }, (_, j) => j) as j (`${row.off}-${j}`)}
                  {#if j < row.slice.length}
                    {@const byteIdx = row.off + j}
                    <!-- svelte-ignore a11y_no_static_element_interactions -->
                    <span
                      class="dhx-b"
                      class:dhx-b-sel={isSelected(byteIdx)}
                      class:dhx-b-gap={j === 8}
                      onpointerdown={() => {
                        selStart = byteIdx;
                        selEnd = byteIdx;
                        dragging = true;
                      }}
                      onpointerenter={() => {
                        if (dragging) selEnd = byteIdx;
                      }}
                    >{row.slice[j].toString(16).padStart(2, '0')}</span>
                  {:else}
                    <span class="dhx-b dhx-b-pad" class:dhx-b-gap={j === 8}>  </span>
                  {/if}
                {/each}
              </span>
              <span class="dhx-asc">
                {#each Array.from(row.slice) as b, j (`a-${row.off}-${j}`)}
                  <span class:dhx-b-sel={isSelected(row.off + j)}>{asciiChar(b)}</span>
                {/each}
              </span>
            </div>
          {/each}
        </div>
      </div>
    </div>

    {#if inspector}
      <div class="dhx-insp wb-mono wb-tabular" data-testid={`hex-inspector-${side}`}>
        <span>@{inspector.offset.toString(16).padStart(6, '0')}</span>
        <span>u8:{inspector.u8}</span>
        <span>i8:{inspector.i8}</span>
        {#if inspector.u16 !== null}<span>u16:{inspector.u16}</span>{/if}
        {#if inspector.i16 !== null}<span>i16:{inspector.i16}</span>{/if}
        {#if inspector.u32 !== null}<span>u32:{inspector.u32}</span>{/if}
        {#if inspector.f32 !== null}<span>f32:{inspector.f32}</span>{/if}
        {#if inspector.u64 !== null}<span>u64:{inspector.u64}</span>{/if}
        {#if inspector.f64 !== null}<span>f64:{inspector.f64}</span>{/if}
      </div>
    {/if}
  {/if}
</div>

<style>
  .dhx {
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    background: var(--wb-surface-container-low);
  }

  .dhx-bar {
    flex-shrink: 0;
    height: 36px;
    padding: 0 10px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    background: var(--wb-surface-container-lowest);
    border-bottom: 1px solid var(--wb-outline-variant);
  }

  .dhx-left {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }

  .dhx-tools {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    flex-shrink: 0;
  }

  .dhx-find-drawer {
    flex-shrink: 0;
    padding: 4px 10px;
    display: flex;
    align-items: center;
    gap: 4px;
    background: var(--wb-surface-container-lowest);
    border-bottom: 1px solid var(--wb-outline-variant);
  }

  .dhx-find-drawer select,
  .dhx-inp,
  .dhx-jump {
    height: 24px;
    padding: 0 6px;
    border: 1px solid var(--wb-outline-variant);
    border-radius: var(--wb-r-xs);
    background: var(--wb-surface-container-low);
    color: var(--wb-on-surface);
    font-size: 11px;
    outline: none;
  }

  .dhx-inp {
    flex: 1 1 auto;
    min-width: 60px;
  }

  .dhx-jump {
    width: 68px;
  }

  .dhx-range-lbl {
    font-size: 11px;
    color: var(--wb-on-surface-variant);
  }

  .dhx-tbtn {
    width: 26px;
    height: 26px;
    padding: 0;
    border: 1px solid transparent;
    border-radius: var(--wb-r-xs);
    background: transparent;
    color: var(--wb-on-surface-variant);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
  }

  .dhx-tbtn :global(svg) {
    width: 14px;
    height: 14px;
  }

  .dhx-tbtn:hover {
    background: var(--wb-surface-container);
    color: var(--wb-on-surface);
  }

  .dhx-tbtn-on {
    background: var(--wb-primary-container);
    color: var(--wb-on-primary-container);
  }

  .dhx-btn {
    height: 24px;
    min-width: 24px;
    padding: 0 6px;
    border: 1px solid var(--wb-outline-variant);
    border-radius: var(--wb-r-xs);
    background: var(--wb-surface-container);
    color: var(--wb-on-surface);
    font-size: 11px;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .dhx-btn :global(svg) {
    width: 12px;
    height: 12px;
  }

  .dhx-cnt {
    font-size: 11px;
    color: var(--wb-primary);
  }

  .dhx-range {
    flex-shrink: 0;
    padding: 4px 8px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    font-size: 11px;
    background: var(--wb-warning-container);
    color: var(--wb-on-warning-container);
    border-bottom: 1px solid var(--wb-outline-variant);
  }

  .dhx-range-nav {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }

  .dhx-err {
    padding: 4px 8px;
    font-size: 11px;
    color: var(--wb-error);
    background: var(--wb-error-container);
  }

  .dhx-viewport {
    flex: 1 1 auto;
    min-height: 0;
    overflow: auto;
    position: relative;
    font-size: 12px;
    user-select: none;
  }

  .dhx-spacer {
    position: relative;
  }

  .dhx-slice {
    position: absolute;
    left: 0;
    right: 0;
    top: 0;
  }

  .dhx-row {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 0 10px;
    white-space: pre;
  }

  .dhx-off {
    color: var(--wb-on-surface-variant);
    flex-shrink: 0;
  }

  .dhx-bytes {
    display: inline-flex;
    gap: 4px;
    flex-shrink: 0;
  }

  .dhx-b {
    cursor: pointer;
    border-radius: 2px;
    padding: 0 1px;
  }

  .dhx-b-gap {
    margin-left: 6px;
  }

  .dhx-b-pad {
    opacity: 0.25;
    cursor: default;
  }

  .dhx-b-sel {
    background: var(--wb-primary-container);
    color: var(--wb-on-primary-container);
  }

  .dhx-asc {
    color: var(--wb-on-surface);
    letter-spacing: 0.5px;
    padding-left: 8px;
    border-left: 1px solid var(--wb-outline-variant);
  }

  .dhx-insp {
    flex-shrink: 0;
    padding: 5px 10px;
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    font-size: 11px;
    background: var(--wb-surface-container);
    border-top: 1px solid var(--wb-outline-variant);
    color: var(--wb-on-surface);
  }

  .dhx-empty {
    padding: 20px;
    text-align: center;
    font-size: var(--wb-fs-sm);
    color: var(--wb-on-surface-variant);
  }
</style>
