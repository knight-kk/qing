<script lang="ts">
  // Safe Media & Document Preview Viewer (M1-Parity #21).
  // Supports: HTML (sandboxed / allow-scripts toggle), Image (zoom/pan/rotate/bg/copy, >16MB gate),
  // SVG, Audio, Video, PDF, Markdown (via SafeMarkdown), and Download / 206 Range card.
  import { t } from '../../lib/i18n.svelte';
  import { copyText } from '../../lib/ui/clipboard';
  import Icon from '../../lib/ui/Icon.svelte';
  import SafeMarkdown from '../modals/SafeMarkdown.svelte';
  import { bodyDownloadUrl, openExternalUrl, streamSaveBody } from '../workbench/detail-api';
  import { formatBytes } from '../workbench/format';

  const MAX_IMAGE_BYTES = 16 * 1024 * 1024;

  interface Props {
    flowId: string;
    side: 'req' | 'resp';
    contentType: string;
    bodyText: string;
    totalBytes: number;
    statusCode?: number;
    url?: string;
    filename?: string;
  }

  let { flowId, side, contentType, bodyText, totalBytes, statusCode = 0, url = '', filename = '' }: Props = $props();

  let allowScripts = $state(false);
  let imgBg = $state<'checker' | 'light' | 'dark'>('checker');
  let imgZoom = $state(1);
  let imgRotate = $state(0);

  const ct = $derived((contentType || '').toLowerCase());
  const rawUrl = $derived(bodyDownloadUrl(flowId, side, true));

  const kind = $derived.by<'html' | 'svg' | 'image' | 'audio' | 'video' | 'pdf' | 'markdown' | 'download'>(() => {
    if (ct.includes('image/svg')) return 'svg';
    if (ct.startsWith('image/')) return 'image';
    if (ct.startsWith('audio/')) return 'audio';
    if (ct.startsWith('video/')) return 'video';
    if (ct.includes('application/pdf')) return 'pdf';
    if (ct.includes('text/html') || ct.includes('xhtml')) return 'html';
    if (ct.includes('text/markdown') || /\.(md|markdown)(\?|$)/i.test(url)) return 'markdown';
    return 'download';
  });

  const downloadCurl = $derived(url ? `curl -L -o "${filename || 'download.bin'}" "${url}"` : '');
  const imgTooLarge = $derived(kind === 'image' && totalBytes > MAX_IMAGE_BYTES);
</script>

<div class="dmp" data-testid={`detail-preview-${side}`} data-kind={kind}>
  {#if kind === 'html'}
    <div class="dmp-bar">
      <label class="dmp-chk">
        <input type="checkbox" bind:checked={allowScripts} />
        <span>JS</span>
      </label>
      <span class="dmp-spacer"></span>
      {#if url}
        <button type="button" class="dmp-btn" onclick={() => void openExternalUrl(url)}>
          <Icon name="ic_action_expand" />
        </button>
      {/if}
    </div>
    <!-- svelte-ignore a11y_missing_attribute -->
    <iframe
      class="dmp-frame"
      aria-label={`html-preview-${side}`}
      sandbox={allowScripts ? 'allow-scripts' : ''}
      srcdoc={bodyText}
    ></iframe>
  {:else if kind === 'image' || kind === 'svg'}
    <div class="dmp-bar">
      <button type="button" class="dmp-btn" class:dmp-btn-on={imgBg === 'checker'} onclick={() => (imgBg = 'checker')}>#</button>
      <button type="button" class="dmp-btn" class:dmp-btn-on={imgBg === 'light'} onclick={() => (imgBg = 'light')}>L</button>
      <button type="button" class="dmp-btn" class:dmp-btn-on={imgBg === 'dark'} onclick={() => (imgBg = 'dark')}>D</button>
      <button type="button" class="dmp-btn" onclick={() => (imgZoom = Math.max(0.25, +(imgZoom - 0.25).toFixed(2)))}>-</button>
      <span class="wb-mono dmp-meta">{Math.round(imgZoom * 100)}%</span>
      <button type="button" class="dmp-btn" onclick={() => (imgZoom = Math.min(8, +(imgZoom + 0.25).toFixed(2)))}>+</button>
      <button type="button" class="dmp-btn" onclick={() => (imgRotate = (imgRotate + 90) % 360)}>90°</button>
      <button type="button" class="dmp-btn" onclick={() => { imgZoom = 1; imgRotate = 0; }}>1:1</button>
      <span class="dmp-spacer"></span>
      <button type="button" class="dmp-btn" onclick={() => void streamSaveBody(flowId, side, filename || 'image', { decoded: true })}>
        <Icon name="ic_action_download" />
      </button>
    </div>
    {#if imgTooLarge}
      <div class="dmp-card">
        <p>{t('di.img_trunc_no_file')}</p>
        <p class="wb-mono">{formatBytes(totalBytes)}</p>
      </div>
    {:else}
      <div class={`dmp-stage dmp-bg-${imgBg}`}>
        <img
          src={rawUrl}
          alt={filename || kind}
          style={`transform: scale(${imgZoom}) rotate(${imgRotate}deg);`}
        />
      </div>
    {/if}
  {:else if kind === 'audio'}
    <div class="dmp-card">
      <audio controls src={rawUrl}></audio>
    </div>
  {:else if kind === 'video'}
    <div class="dmp-stage dmp-bg-dark">
      <!-- svelte-ignore a11y_media_has_caption -->
      <video controls src={rawUrl} style="max-width: 100%; max-height: 100%;"></video>
    </div>
  {:else if kind === 'pdf'}
    <!-- svelte-ignore a11y_missing_attribute -->
    <iframe class="dmp-frame" aria-label={`pdf-preview-${side}`} src={rawUrl}></iframe>
  {:else if kind === 'markdown'}
    <div class="dmp-md">
      <SafeMarkdown source={bodyText} />
    </div>
  {:else}
    <div class="dmp-card">
      <div class="dmp-dl-title wb-mono">{filename || contentType || 'application/octet-stream'}</div>
      <div class="dmp-dl-meta wb-mono">
        {#if statusCode === 206}<span>HTTP 206 Range · </span>{/if}
        <span>{formatBytes(totalBytes)}</span>
      </div>
      <div class="dmp-dl-actions">
        <button type="button" class="dmp-btn" onclick={() => void streamSaveBody(flowId, side, filename || 'download.bin', { decoded: false })}>
          <Icon name="ic_action_download" />
          <span>{t('upd.download')}</span>
        </button>
        {#if downloadCurl}
          <button type="button" class="dmp-btn" onclick={() => copyText(downloadCurl)}>
            <Icon name="ic_action_copy" />
            <span>curl</span>
          </button>
        {/if}
      </div>
    </div>
  {/if}
</div>

<style>
  .dmp { display: flex; flex-direction: column; height: 100%; min-height: 0; }
  .dmp-bar {
    display: flex; align-items: center; gap: 6px; padding: 4px 8px;
    border-bottom: 1px solid var(--wb-outline-variant); background: var(--wb-surface-container-low);
  }
  .dmp-chk { display: inline-flex; align-items: center; gap: 4px; font-size: var(--wb-fs-xs); color: var(--wb-on-surface-variant); }
  .dmp-meta { font-size: var(--wb-fs-xs); color: var(--wb-on-surface-variant); }
  .dmp-spacer { flex: 1 1 auto; }
  .dmp-btn {
    display: inline-flex; align-items: center; gap: 4px; height: 22px; padding: 0 7px;
    border: 1px solid var(--wb-outline-variant); border-radius: var(--wb-r-xs);
    background: var(--wb-surface-container-lowest); color: var(--wb-on-surface-variant);
    font-size: var(--wb-fs-xs); cursor: pointer;
  }
  .dmp-btn-on { background: var(--wb-primary-container); color: var(--wb-on-primary-container); border-color: var(--wb-primary); }
  .dmp-btn :global(svg) { width: 12px; height: 12px; }
  .dmp-frame { flex: 1 1 auto; width: 100%; border: 0; background: #fff; min-height: 0; }
  .dmp-stage { flex: 1 1 auto; min-height: 0; overflow: auto; display: flex; align-items: center; justify-content: center; padding: 12px; }
  .dmp-stage img { max-width: 100%; max-height: 100%; transition: transform 120ms ease; }
  .dmp-bg-checker { background-image: linear-gradient(45deg, #ccc 25%, transparent 25%), linear-gradient(-45deg, #ccc 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #ccc 75%), linear-gradient(-45deg, transparent 75%, #ccc 75%); background-size: 16px 16px; background-position: 0 0, 0 8px, 8px -8px, -8px 0; }
  .dmp-bg-light { background: #ffffff; }
  .dmp-bg-dark { background: #0f131a; }
  .dmp-md { flex: 1 1 auto; overflow: auto; padding: 12px; }
  .dmp-card { margin: auto; padding: 20px; border: 1px solid var(--wb-outline-variant); border-radius: var(--wb-r-md); background: var(--wb-surface-container-lowest); text-align: center; display: flex; flex-direction: column; gap: 10px; align-items: center; }
  .dmp-dl-title { font-size: var(--wb-fs-sm); font-weight: 600; color: var(--wb-on-surface); word-break: break-all; }
  .dmp-dl-meta { font-size: var(--wb-fs-xs); color: var(--wb-on-surface-variant); }
  .dmp-dl-actions { display: flex; gap: 8px; }
</style>
