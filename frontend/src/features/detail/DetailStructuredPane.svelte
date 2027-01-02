<script lang="ts">
  // Structured Form-Data (UTF-8 / GBK / GB18030 / Latin-1) & Multipart Attachment Pane
  import { tick, type Snippet } from 'svelte';
  import { sanitizeDownloadFilename } from '../../lib/flow-detail';
  import { t } from '../../lib/i18n.svelte';
  import { downloadFile } from '../../lib/save';
  import { copyText } from '../../lib/ui/clipboard';
  import Icon from '../../lib/ui/Icon.svelte';
  import { formatBytes } from '../workbench/format';
  import {
    base64ToBytes,
    extractMultipartBoundary,
    parseMultipartBytes,
    parseQueryString,
    parseUrlEncodedForm,
    type FormCharset,
    type MultipartPart,
  } from './form-multipart';
  import { detectSmartDecode } from './qjson-core';

  interface Props {
    kind: 'query' | 'form' | 'multipart';
    text?: string;
    rawBase64?: string;
    contentType?: string;
    url?: string;
    leftSlot?: Snippet;
    onInspectKv?: (title: string, value: string, isKey?: boolean) => void;
  }

  let {
    kind,
    text = '',
    rawBase64 = '',
    contentType = '',
    url = '',
    leftSlot,
    onInspectKv,
  }: Props = $props();

  let charset = $state<FormCharset>('utf-8');
  let filter = $state('');
  let findOpen = $state(false);
  let searchInputEl: HTMLInputElement | null = $state(null);

  let showFindDrawer = $derived(kind !== 'multipart' && (findOpen || filter.length > 0));

  let formRows = $derived.by(() => {
    const entries =
      kind === 'query'
        ? parseQueryString(url || text, charset)
        : kind === 'form'
          ? parseUrlEncodedForm(text, charset)
          : [];
    const q = filter.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter((e) => e.name.toLowerCase().includes(q) || e.value.toLowerCase().includes(q));
  });

  let multipartParts = $derived.by<MultipartPart[]>(() => {
    if (kind !== 'multipart') return [];
    const boundary = extractMultipartBoundary(contentType);
    if (!boundary) return [];
    const bytes = rawBase64 ? base64ToBytes(rawBase64) : new TextEncoder().encode(text || '');
    return parseMultipartBytes(bytes, boundary, charset);
  });

  let previewUrls = $state<Record<number, string>>({});

  $effect(() => {
    const urls: Record<number, string> = {};
    for (const part of multipartParts) {
      if (part.isImage && part.bytes.byteLength > 0) {
        urls[part.index] = URL.createObjectURL(
          new Blob([new Uint8Array(part.bytes)], { type: part.contentType }),
        );
      }
    }
    previewUrls = urls;
    return () => {
      for (const u of Object.values(urls)) URL.revokeObjectURL(u);
    };
  });

  async function savePart(part: MultipartPart): Promise<void> {
    const name = sanitizeDownloadFilename(part.filename || `${part.name}.bin`, 'bin', false);
    const blob = new Blob([new Uint8Array(part.bytes)], { type: part.contentType || 'application/octet-stream' });
    await downloadFile(name, blob);
  }

  function openFindDrawer(): void {
    if (kind === 'multipart') return;
    findOpen = true;
    void tick().then(() => searchInputEl?.focus());
  }

  function closeFindDrawer(): void {
    filter = '';
    findOpen = false;
  }

  function toggleFindDrawer(): void {
    if (showFindDrawer) closeFindDrawer();
    else openFindDrawer();
  }

  function onContainerKeydown(e: KeyboardEvent): void {
    if (kind === 'multipart') return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      openFindDrawer();
    } else if (e.key === 'Escape' && findOpen && filter.length === 0) {
      findOpen = false;
    }
  }

  function copyAsJson(): void {
    if (kind === 'multipart') {
      const summary = multipartParts.map((p) => ({
        name: p.name,
        filename: p.filename || undefined,
        contentType: p.contentType,
        size: p.size,
      }));
      copyText(JSON.stringify(summary, null, 2));
      return;
    }
    const obj: Record<string, string | string[]> = {};
    for (const r of formRows) {
      if (r.name in obj) {
        const cur = obj[r.name];
        obj[r.name] = Array.isArray(cur) ? [...cur, r.value] : [cur, r.value];
      } else {
        obj[r.name] = r.value;
      }
    }
    copyText(JSON.stringify(obj, null, 2));
  }

  function copyAsText(): void {
    if (kind === 'multipart') {
      copyText(
        multipartParts
          .map((p) => `[${p.name}${p.filename ? ` (${p.filename})` : ''}] ${p.contentType} ${formatBytes(p.size)}`)
          .join('\n'),
      );
      return;
    }
    copyText(formRows.map((r) => `${r.name}=${r.value}`).join('\n'));
  }

  function shouldSkipRowClick(e: MouseEvent): boolean {
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, a, input, select, .dsp-smart')) return true;
    const sel = typeof window !== 'undefined' ? window.getSelection()?.toString() : '';
    return Boolean(sel && sel.trim().length > 0);
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="dsp" data-testid={`detail-structured-${kind}`} onkeydown={onContainerKeydown}>
  <div class="dsp-bar">
    <div class="dsp-left">
      {#if leftSlot}
        {@render leftSlot()}
      {/if}
    </div>

    <div class="dsp-tools">
      <select class="dsp-charset-sel" bind:value={charset} aria-label={t('codec.charset')} data-testid={`detail-charset-${kind}`}>
        <option value="utf-8">UTF-8</option>
        <option value="gbk">GBK</option>
        <option value="gb18030">GB18030</option>
        <option value="iso-8859-1">Latin-1</option>
      </select>

      {#if kind !== 'multipart'}
        <button
          type="button"
          class="dsp-tbtn"
          class:dsp-tbtn-on={showFindDrawer}
          data-testid="dsp-find-toggle"
          data-tip={t('detail.find_tip')}
          aria-label={t('detail.find_tip')}
          aria-pressed={showFindDrawer}
          onclick={toggleFindDrawer}
        >
          <Icon name="ui_search" />
        </button>
      {/if}

      <button
        type="button"
        class="dsp-tbtn"
        data-tip={t('df.copy_as_json')}
        aria-label={t('df.copy_as_json')}
        onclick={copyAsJson}
      >
        <Icon name="ic_code_json" />
      </button>

      <button
        type="button"
        class="dsp-tbtn"
        data-tip={t('df.kv_copy_view')}
        aria-label={t('df.kv_copy_view')}
        onclick={copyAsText}
      >
        <Icon name="ic_action_copy" />
      </button>
    </div>
  </div>

  {#if showFindDrawer}
    <div class="dsp-find-drawer">
      <label class="dsp-search">
        <Icon name="ui_search" />
        <input
          type="text"
          bind:this={searchInputEl}
          placeholder={t('df.filter_kv_ph')}
          aria-label={t('df.filter_kv_ph')}
          bind:value={filter}
          onkeydown={(e) => {
            if (e.key === 'Escape' && !filter) {
              e.stopPropagation();
              findOpen = false;
            }
          }}
        />
        {#if filter}
          <button type="button" class="dsp-mini" data-tip={t('common.clear_search')} aria-label={t('common.clear_search')} onclick={() => (filter = '')}>
            <Icon name="ic_close" />
          </button>
        {/if}
      </label>
      <button type="button" class="dsp-tbtn" data-tip={t('common.close_esc')} aria-label={t('common.close_esc')} onclick={closeFindDrawer}>
        <Icon name="ic_close" />
      </button>
    </div>
  {/if}

  <div class="dsp-body">
    {#if kind === 'multipart'}
      {#if multipartParts.length === 0}
        <div class="dsp-empty">{t('df.kv_empty')}</div>
      {:else}
        <div class="dsp-parts">
          {#each multipartParts as part (part.index)}
            <div class="dsp-part" data-testid={`multipart-part-${part.index}`}>
              <div class="dsp-part-head">
                <span class="dsp-part-name wb-mono">{part.name}</span>
                {#if part.filename}
                  <span class="dsp-chip wb-mono">{part.filename}</span>
                {/if}
                <span class="dsp-chip wb-mono">{part.contentType}</span>
                <span class="dsp-size wb-mono wb-tabular">{formatBytes(part.size)}</span>
                <button
                  type="button"
                  class="dsp-mini"
                  data-tip={t('be.download')}
                  aria-label={t('be.download')}
                  onclick={() => void savePart(part)}
                >
                  <Icon name="ic_action_download" />
                </button>
              </div>
              {#if part.isImage && previewUrls[part.index]}
                <div class="dsp-img-wrap">
                  <img src={previewUrls[part.index]} alt={part.filename || part.name} class="dsp-img" />
                </div>
              {:else if part.textPreview}
                <pre
                  class="dsp-text wb-mono"
                  ondblclick={() => onInspectKv?.(part.name, part.textPreview, false)}
                >{part.textPreview}</pre>
              {/if}
            </div>
          {/each}
        </div>
      {/if}
    {:else if formRows.length === 0}
      <div class="dsp-empty">{kind === 'query' ? t('dbt.no_query_params') : t('df.kv_empty')}</div>
    {:else}
      <table class="dsp-table">
        <thead>
          <tr>
            <th>{t('col.name')}</th>
            <th>{t('bi.val_ph')}</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {#each formRows as row, i (`f-${i}-${row.name}`)}
            {@const smart = detectSmartDecode(row.value)}
            <tr
              class="dsp-row"
              class:dsp-row-clickable={Boolean(onInspectKv)}
              onclick={(e) => {
                if (!onInspectKv || shouldSkipRowClick(e)) return;
                onInspectKv(row.name, row.value, false);
              }}
            >
              <th class="wb-mono">{row.name}</th>
              <td class="dsp-val-cell wb-mono">
                <div class="dsp-val-inner">
                  <span class="dsp-val-text">{row.value}</span>
                  {#if smart}
                    <button
                      type="button"
                      class="dsp-smart"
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
                </div>
              </td>
              <td class="dsp-act">
                <button
                  type="button"
                  class="dsp-mini dsp-copy-hover"
                  data-tip={t('common.copy')}
                  aria-label={t('common.copy')}
                  onclick={(e) => {
                    e.stopPropagation();
                    copyText(row.value);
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
  .dsp {
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }

  .dsp-bar {
    flex-shrink: 0;
    height: 36px;
    padding: 0 10px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    border-bottom: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container-lowest);
  }

  .dsp-left {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }

  .dsp-tools {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    flex-shrink: 0;
  }

  .dsp-charset-sel {
    height: 24px;
    padding: 0 6px;
    border-radius: var(--wb-r-xs);
    border: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container-low);
    color: var(--wb-on-surface);
    font-size: 11px;
  }

  .dsp-tbtn {
    width: 26px;
    height: 26px;
    padding: 0;
    border-radius: var(--wb-r-xs);
    border: 1px solid transparent;
    background: transparent;
    color: var(--wb-on-surface-variant);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
  }

  .dsp-tbtn :global(svg) {
    width: 14px;
    height: 14px;
  }

  .dsp-tbtn:hover {
    background: var(--wb-surface-container);
    color: var(--wb-on-surface);
  }

  .dsp-tbtn-on {
    background: var(--wb-primary-container);
    color: var(--wb-on-primary-container);
  }

  .dsp-find-drawer {
    flex-shrink: 0;
    padding: 4px 10px;
    display: flex;
    align-items: center;
    gap: 4px;
    background: var(--wb-surface-container-lowest);
    border-bottom: 1px solid var(--wb-outline-variant);
  }

  .dsp-search {
    flex: 1 1 auto;
    min-width: 0;
    height: 24px;
    padding: 0 6px;
    display: flex;
    align-items: center;
    gap: 4px;
    border-radius: var(--wb-r-xs);
    border: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container-low);
  }

  .dsp-search :global(svg) {
    width: 12px;
    height: 12px;
    color: var(--wb-on-surface-variant);
  }

  .dsp-search input {
    flex: 1 1 auto;
    min-width: 0;
    border: 0;
    background: transparent;
    color: var(--wb-on-surface);
    font-size: var(--wb-fs-xs);
    outline: none;
  }

  .dsp-body {
    flex: 1 1 auto;
    min-height: 0;
    overflow: auto;
  }

  .dsp-table {
    width: 100%;
    table-layout: fixed;
    border-collapse: collapse;
    font-size: var(--wb-fs-sm);
  }

  .dsp-table th,
  .dsp-table td {
    padding: 5px 10px;
    text-align: left;
    vertical-align: middle;
    border-bottom: 1px solid var(--wb-divider-subtle, var(--wb-outline-variant));
  }

  .dsp-table thead th {
    background: var(--wb-surface-container-low);
    color: var(--wb-on-surface-variant);
    font-size: var(--wb-fs-xs);
    font-weight: 600;
  }

  .dsp-table tbody th {
    width: 32%;
    color: var(--wb-on-surface-variant);
    font-weight: 500;
    user-select: text;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .dsp-table tbody td {
    user-select: text;
  }

  .dsp-row-clickable {
    cursor: pointer;
  }

  .dsp-row:hover {
    background: var(--wb-surface-container-low);
  }

  .dsp-val-cell {
    overflow: hidden;
  }

  .dsp-val-inner {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }

  .dsp-val-text {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .dsp-smart {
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
    line-height: 1;
  }

  .dsp-act {
    width: 36px;
    text-align: right;
  }

  .dsp-copy-hover {
    opacity: 0;
    transition: opacity var(--wb-dur-state) var(--wb-ease-state);
  }

  .dsp-row:hover .dsp-copy-hover,
  .dsp-row:focus-within .dsp-copy-hover {
    opacity: 1;
  }

  .dsp-mini {
    width: 22px;
    height: 22px;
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

  .dsp-mini :global(svg) {
    width: 13px;
    height: 13px;
  }

  .dsp-mini:hover {
    background: var(--wb-surface-container-high);
    color: var(--wb-on-surface);
  }

  .dsp-parts {
    padding: 8px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .dsp-part {
    border: 1px solid var(--wb-outline-variant);
    border-radius: var(--wb-r-sm);
    overflow: hidden;
    background: var(--wb-surface-container-low);
  }

  .dsp-part-head {
    padding: 5px 8px;
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
    background: var(--wb-surface-container);
    border-bottom: 1px solid var(--wb-outline-variant);
    font-size: var(--wb-fs-xs);
  }

  .dsp-part-name {
    font-weight: 600;
    color: var(--wb-on-surface);
  }

  .dsp-chip {
    padding: 0 5px;
    border-radius: var(--wb-r-xs);
    background: var(--wb-surface-container-high);
    color: var(--wb-on-surface-variant);
  }

  .dsp-size {
    margin-left: auto;
    color: var(--wb-on-surface-variant);
  }

  .dsp-img-wrap {
    padding: 8px;
    display: flex;
    justify-content: center;
    background: var(--wb-surface-container-lowest);
  }

  .dsp-img {
    max-width: 100%;
    max-height: 240px;
    object-fit: contain;
    border-radius: var(--wb-r-xs);
  }

  .dsp-text {
    margin: 0;
    padding: 8px;
    font-size: var(--wb-fs-xs);
    white-space: pre-wrap;
    word-break: break-all;
    user-select: text;
    color: var(--wb-on-surface);
  }

  .dsp-empty {
    padding: 20px;
    text-align: center;
    font-size: var(--wb-fs-sm);
    color: var(--wb-on-surface-variant);
  }
</style>
