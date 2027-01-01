<script lang="ts">
  // Structured Form-Data (UTF-8 / GBK / GB18030 / Latin-1) & Multipart Attachment Pane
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

  interface Props {
    kind: 'query' | 'form' | 'multipart';
    text?: string;
    rawBase64?: string;
    contentType?: string;
    url?: string;
    onInspectKv?: (title: string, value: string, isKey?: boolean) => void;
  }

  let {
    kind,
    text = '',
    rawBase64 = '',
    contentType = '',
    url = '',
    onInspectKv,
  }: Props = $props();

  let charset = $state<FormCharset>('utf-8');
  let filter = $state('');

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
          new Blob([part.bytes as unknown as BlobPart], { type: part.contentType }),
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
    const blob = new Blob([part.bytes as unknown as BlobPart], { type: part.contentType || 'application/octet-stream' });
    await downloadFile(name, blob);
  }
</script>

<div class="dsp" data-testid={`detail-structured-${kind}`}>
  <div class="dsp-bar">
    <label class="dsp-charset">
      <span>{t('codec.charset')}</span>
      <select bind:value={charset} data-testid={`detail-charset-${kind}`}>
        <option value="utf-8">UTF-8</option>
        <option value="gbk">GBK</option>
        <option value="gb18030">GB18030</option>
        <option value="iso-8859-1">Latin-1</option>
      </select>
    </label>

    {#if kind !== 'multipart'}
      <label class="dsp-search">
        <Icon name="ui_search" />
        <input
          type="text"
          placeholder={t('df.filter_kv_ph')}
          aria-label={t('df.filter_kv_ph')}
          bind:value={filter}
        />
      </label>
    {/if}
  </div>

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
            <tr ondblclick={() => onInspectKv?.(row.name, row.value, false)}>
              <th class="wb-mono">{row.name}</th>
              <td class="wb-mono wb-break">{row.value}</td>
              <td class="dsp-act">
                <button
                  type="button"
                  class="dsp-mini"
                  data-tip={t('common.copy')}
                  aria-label={t('common.copy')}
                  onclick={() => copyText(row.value)}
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
    padding: 5px 8px;
    display: flex;
    align-items: center;
    gap: 8px;
    border-bottom: 1px solid var(--wb-divider-subtle, var(--wb-outline-variant));
    background: var(--wb-surface-container-lowest);
  }

  .dsp-charset {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: var(--wb-fs-xs);
    color: var(--wb-on-surface-variant);
    flex-shrink: 0;
  }

  .dsp-charset select {
    height: 24px;
    padding: 0 6px;
    border-radius: var(--wb-r-xs);
    border: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container-low);
    color: var(--wb-on-surface);
    font-size: var(--wb-fs-xs);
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
    border-collapse: collapse;
    font-size: var(--wb-fs-sm);
  }

  .dsp-table th,
  .dsp-table td {
    padding: 5px 10px;
    text-align: left;
    vertical-align: top;
    border-bottom: 1px solid var(--wb-divider-subtle, var(--wb-outline-variant));
  }

  .dsp-table thead th {
    background: var(--wb-surface-container-low);
    color: var(--wb-on-surface-variant);
    font-size: var(--wb-fs-xs);
    font-weight: 600;
  }

  .dsp-table tbody th {
    width: 34%;
    color: var(--wb-on-surface-variant);
    font-weight: 500;
    user-select: text;
  }

  .dsp-table tbody td {
    user-select: text;
  }

  .dsp-act {
    width: 32px;
    text-align: right;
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

  .wb-break {
    word-break: break-all;
  }
</style>
