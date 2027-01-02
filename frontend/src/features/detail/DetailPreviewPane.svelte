<script lang="ts">
  // Multi-Format Media, Document, Sandbox HTML, Safe Markdown, XML/RSS, Font & Download Preview Pane
  // Lazy-loaded via dynamic import(). Zero {@html} for untrusted content.
  import type { Snippet } from 'svelte';
  import {
    getHeaderValue,
    sanitizeDownloadFilename,
    type FlowDetail,
    type HeaderPair,
  } from '../../lib/flow-detail';
  import { t } from '../../lib/i18n.svelte';
  import { copyText } from '../../lib/ui/clipboard';
  import Icon from '../../lib/ui/Icon.svelte';
  import { toast, toastError } from '../../lib/ui/toast';
  import {
    bodyDownloadUrl,
    fetchBodyBlob,
    openExternalUrl,
    streamSaveBody,
  } from '../workbench/detail-api';
  import { formatBytes } from '../workbench/format';
  import { base64ToBytes } from './form-multipart';
  import type { PreviewKind } from './detail-tabs';

  interface Props {
    flow: FlowDetail;
    side: 'req' | 'resp';
    kind: PreviewKind;
    text?: string;
    contentType?: string;
    headers?: readonly HeaderPair[];
    totalBytes?: number;
    leftSlot?: Snippet;
    onSwitchHex?: () => void;
    onSwitchRaw?: () => void;
  }

  let {
    flow,
    side,
    kind,
    text = '',
    contentType = '',
    headers = [],
    totalBytes = 0,
    leftSlot,
    onSwitchHex,
    onSwitchRaw,
  }: Props = $props();

  const LARGE_IMG_GATE_BYTES = 16 * 1024 * 1024;

  // ---- HTML Sandbox state ----
  let allowScripts = $state(false);
  let htmlLoadSeq = $state(0);
  let spaHint = $derived.by(() => {
    if (kind !== 'html' || !text) return false;
    return /<div[^>]+id=["'](?:app|root|__next)["']|<script[^>]+type=["']module["']/i.test(text);
  });
  let htmlBlobUrl = $state('');

  $effect(() => {
    if (kind !== 'html' || !text) {
      htmlBlobUrl = '';
      return;
    }
    void htmlLoadSeq;
    const blob = new Blob([text], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    htmlBlobUrl = url;
    return () => URL.revokeObjectURL(url);
  });

  // ---- Binary Media / Image / SVG / Audio / Video / PDF / Font Blob state ----
  let mediaBlobUrl = $state('');
  let mediaBlob = $state<Blob | null>(null);
  let mediaLoading = $state(false);
  let mediaError = $state('');
  let forceLoadLargeImage = $state(false);
  let isLargeImageGated = $derived(
    kind === 'image' && !forceLoadLargeImage && totalBytes > LARGE_IMG_GATE_BYTES,
  );

  // Image pan / zoom / rotate / bg
  let imgBg = $state<'check' | 'light' | 'dark'>('check');
  let imgZoom = $state(1);
  let imgFit = $state(true);
  let imgRotate = $state(0);
  let imgPanX = $state(0);
  let imgPanY = $state(0);
  let imgBorder = $state(false);
  let panning = $state(false);
  let panOrigin = { x: 0, y: 0, startX: 0, startY: 0 };
  let imgNatural = $state<{ w: number; h: number } | null>(null);

  // Media playback rate
  let playbackRate = $state(1);
  let audioEl: HTMLAudioElement | null = $state(null);
  let videoEl: HTMLVideoElement | null = $state(null);

  // Font specimen
  let fontLoadedName = $state('');
  let fontError = $state('');
  let fontSpecimen = $state('The quick brown fox jumps over the lazy dog · 0123456789 · AaBbCcDd');

  function inlineB64(): string {
    return side === 'req' ? flow.reqBodyBase64 || '' : flow.respBodyBase64 || '';
  }

  $effect(() => {
    const needsBlob =
      kind === 'image' ||
      kind === 'svg' ||
      kind === 'audio' ||
      kind === 'video' ||
      kind === 'pdf' ||
      kind === 'font';
    if (!needsBlob) {
      mediaBlobUrl = '';
      mediaBlob = null;
      return;
    }
    if (isLargeImageGated) {
      mediaBlobUrl = '';
      mediaBlob = null;
      return;
    }

    const b64 = inlineB64();
    if (kind === 'svg' && text) {
      const blob = new Blob([text], { type: 'image/svg+xml' });
      const url = URL.createObjectURL(blob);
      mediaBlob = blob;
      mediaBlobUrl = url;
      return () => URL.revokeObjectURL(url);
    }
    if (b64) {
      const bytes = base64ToBytes(b64);
      const mime = contentType.split(';')[0].trim() || (kind === 'svg' ? 'image/svg+xml' : 'application/octet-stream');
      const blob = new Blob([new Uint8Array(bytes)], { type: mime });
      const url = URL.createObjectURL(blob);
      mediaBlob = blob;
      mediaBlobUrl = url;
      return () => URL.revokeObjectURL(url);
    }

    const ctrl = new AbortController();
    let createdUrl = '';
    mediaBlob = null;
    mediaBlobUrl = '';
    mediaLoading = true;
    mediaError = '';
    void fetchBodyBlob(flow.id, side, { decoded: kind !== 'image' && kind !== 'font', signal: ctrl.signal })
      .then((blob) => {
        if (ctrl.signal.aborted) return;
        if (!blob || blob.size === 0) {
          mediaError = t('dp.no_bin_preview');
          mediaLoading = false;
          return;
        }
        const typedBlob = contentType ? new Blob([blob], { type: contentType.split(';')[0].trim() }) : blob;
        createdUrl = URL.createObjectURL(typedBlob);
        mediaBlob = typedBlob;
        mediaBlobUrl = createdUrl;
        mediaError = '';
        mediaLoading = false;
      })
      .catch((err) => {
        if (ctrl.signal.aborted) return;
        mediaError = err instanceof Error ? err.message : String(err);
        mediaLoading = false;
      });
    return () => {
      ctrl.abort();
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  });

  // Load FontFace when mediaBlobUrl resolves for font preview
  $effect(() => {
    if (kind !== 'font' || !mediaBlobUrl) {
      fontLoadedName = '';
      return;
    }
    let cancelled = false;
    let addedFace: FontFace | null = null;
    const family = `QingPreviewFont_${flow.id.replace(/[^a-zA-Z0-9]/g, '')}`;
    fontError = '';
    const face = new FontFace(family, `url(${mediaBlobUrl})`);
    void face
      .load()
      .then((loaded) => {
        if (cancelled) return;
        addedFace = loaded;
        document.fonts.add(loaded);
        fontLoadedName = family;
      })
      .catch(() => {
        if (cancelled) return;
        fontError = t('dp.font_bad_fmt');
      });
    return () => {
      cancelled = true;
      if (addedFace) {
        document.fonts.delete(addedFace);
      }
    };
  });

  function resetImageView(): void {
    imgZoom = 1;
    imgFit = true;
    imgRotate = 0;
    imgPanX = 0;
    imgPanY = 0;
  }

  function handleImgWheel(e: WheelEvent): void {
    e.preventDefault();
    imgFit = false;
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    imgZoom = Math.min(16, Math.max(0.1, imgZoom * factor));
  }

  async function copyImageToClipboard(): Promise<void> {
    if (!mediaBlobUrl) return;
    try {
      const blob = mediaBlob;
      const pngBlob =
        blob && blob.type === 'image/png'
          ? blob
          : await new Promise<Blob>((resolve, reject) => {
              const img = new Image();
              img.onload = () => {
                const canvas = document.createElement('canvas');
                canvas.width = img.naturalWidth || 1;
                canvas.height = img.naturalHeight || 1;
                const ctx = canvas.getContext('2d');
                if (!ctx) return reject(new Error('Canvas unavailable'));
                ctx.drawImage(img, 0, 0);
                canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Encode failed'))), 'image/png');
              };
              img.onerror = () => reject(new Error('Image decode failed'));
              img.src = mediaBlobUrl;
            });
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
      toast(t('di.copied_img'));
    } catch (err) {
      toast(t('di.copy_img_fail', { msg: err instanceof Error ? err.message : String(err) }));
    }
  }

  async function saveBinary(): Promise<void> {
    try {
      const ext =
        kind === 'pdf'
          ? 'pdf'
          : kind === 'svg'
            ? 'svg'
            : kind === 'html'
              ? 'html'
              : kind === 'markdown'
                ? 'md'
                : kind === 'xml'
                  ? 'xml'
                  : 'bin';
      const name = sanitizeDownloadFilename(`${flow.host || 'file'}-${flow.id}`, ext, false);
      await streamSaveBody(flow.id, side, name, { decoded: false });
    } catch (err) {
      toastError(err);
    }
  }

  // ---- Safe Markdown AST Renderer (Zero {@html}) ----
  type MdBlock =
    | { type: 'heading'; level: number; text: string }
    | { type: 'code'; lang: string; code: string }
    | { type: 'quote'; text: string }
    | { type: 'list'; items: string[] }
    | { type: 'hr' }
    | { type: 'para'; text: string };

  type MdSpan =
    | { kind: 'text'; text: string }
    | { kind: 'code'; text: string }
    | { kind: 'bold'; text: string }
    | { kind: 'italic'; text: string }
    | { kind: 'link'; text: string; href: string };

  function parseMarkdownBlocks(src: string): MdBlock[] {
    const lines = (src || '').replace(/\r\n/g, '\n').split('\n');
    const blocks: MdBlock[] = [];
    let i = 0;
    while (i < lines.length && blocks.length < 1000) {
      const line = lines[i];
      if (!line.trim()) {
        i++;
        continue;
      }
      const fence = /^```(\S*)/.exec(line);
      if (fence) {
        const lang = fence[1] || '';
        const buf: string[] = [];
        i++;
        while (i < lines.length && !lines[i].startsWith('```')) {
          buf.push(lines[i++]);
        }
        if (i < lines.length) i++;
        blocks.push({ type: 'code', lang, code: buf.join('\n') });
        continue;
      }
      const h = /^(#{1,6})\s+(.*)$/.exec(line);
      if (h) {
        blocks.push({ type: 'heading', level: h[1].length, text: h[2] });
        i++;
        continue;
      }
      if (/^---+$|^\*\*\*+$/.test(line.trim())) {
        blocks.push({ type: 'hr' });
        i++;
        continue;
      }
      if (line.startsWith('>')) {
        const qLines: string[] = [];
        while (i < lines.length && lines[i].startsWith('>')) {
          qLines.push(lines[i++].replace(/^>\s?/, ''));
        }
        blocks.push({ type: 'quote', text: qLines.join('\n') });
        continue;
      }
      if (/^\s*[-*+]\s+/.test(line) || /^\s*\d+\.\s+/.test(line)) {
        const items: string[] = [];
        while (i < lines.length && (/^\s*[-*+]\s+/.test(lines[i]) || /^\s*\d+\.\s+/.test(lines[i]))) {
          items.push(lines[i++].replace(/^\s*(?:[-*+]|\d+\.)\s+/, ''));
        }
        blocks.push({ type: 'list', items });
        continue;
      }
      const pLines: string[] = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !/^(#{1,6}\s|```|>|\s*[-*+]\s|\s*\d+\.\s)/.test(lines[i])
      ) {
        pLines.push(lines[i++]);
      }
      blocks.push({ type: 'para', text: pLines.join(' ') });
    }
    return blocks;
  }

  function parseInlineMd(text: string): MdSpan[] {
    const out: MdSpan[] = [];
    const re = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|\[([^\]]+)\]\((https?:\/\/[^)\s]+)\))/g;
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      if (m.index > last) out.push({ kind: 'text', text: text.slice(last, m.index) });
      const tok = m[0];
      if (tok.startsWith('`')) out.push({ kind: 'code', text: tok.slice(1, -1) });
      else if (tok.startsWith('**')) out.push({ kind: 'bold', text: tok.slice(2, -2) });
      else if (tok.startsWith('*')) out.push({ kind: 'italic', text: tok.slice(1, -1) });
      else if (m[2] && m[3]) out.push({ kind: 'link', text: m[2], href: m[3] });
      last = m.index + tok.length;
    }
    if (last < text.length) out.push({ kind: 'text', text: text.slice(last) });
    return out;
  }

  let mdBlocks = $derived(kind === 'markdown' ? parseMarkdownBlocks(text) : []);

  // ---- XML Tree & RSS/Atom Cards ----
  interface XmlTreeNode {
    id: string;
    tag: string;
    attrs: Array<[string, string]>;
    text: string;
    children: XmlTreeNode[];
  }
  interface FeedEntry {
    title: string;
    link: string;
    date: string;
    summary: string;
  }

  let xmlFilter = $state('');
  let xmlCollapsed = $state<Set<string>>(new Set());

  let xmlParsed = $derived.by<{
    root: XmlTreeNode | null;
    feed: FeedEntry[];
    error: string;
  }>(() => {
    if (kind !== 'xml' || !text.trim()) return { root: null, feed: [], error: '' };
    if (typeof DOMParser === 'undefined') return { root: null, feed: [], error: t('dp.xml_parse_unavail') };
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    const errNode = doc.querySelector('parsererror');
    if (errNode) {
      return { root: null, feed: [], error: errNode.textContent || t('dp.xml_fmt_err') };
    }
    let seq = 0;
    const buildNode = (el: Element): XmlTreeNode => {
      const id = `x-${seq++}`;
      const attrs: Array<[string, string]> = [];
      for (const a of Array.from(el.attributes)) attrs.push([a.name, a.value]);
      const children: XmlTreeNode[] = [];
      let directText = '';
      for (const child of Array.from(el.childNodes)) {
        if (child.nodeType === Node.ELEMENT_NODE) {
          children.push(buildNode(child as Element));
        } else if (child.nodeType === Node.TEXT_NODE || child.nodeType === Node.CDATA_SECTION_NODE) {
          const val = (child.textContent || '').trim();
          if (val) directText += (directText ? ' ' : '') + val;
        }
      }
      return { id, tag: el.tagName, attrs, text: directText, children };
    };
    const rootEl = doc.documentElement;
    const root = rootEl ? buildNode(rootEl) : null;

    // Detect RSS / Atom
    const feed: FeedEntry[] = [];
    const tagLow = rootEl?.tagName.toLowerCase() || '';
    if (tagLow === 'rss' || tagLow === 'feed' || tagLow.endsWith(':rss')) {
      const items = doc.querySelectorAll('item, entry');
      items.forEach((it) => {
        const title = it.querySelector('title')?.textContent?.trim() || '';
        const linkEl = it.querySelector('link');
        const link = linkEl?.getAttribute('href') || linkEl?.textContent?.trim() || '';
        const date =
          it.querySelector('pubDate, updated, published')?.textContent?.trim() || '';
        const summary =
          it.querySelector('description, summary, content')?.textContent?.trim().slice(0, 220) || '';
        feed.push({ title, link, date, summary });
      });
    }
    return { root, feed, error: '' };
  });

  function flattenXml(node: XmlTreeNode | null, q: string): Array<{ node: XmlTreeNode; depth: number }> {
    if (!node) return [];
    const needle = q.trim().toLowerCase();
    const out: Array<{ node: XmlTreeNode; depth: number }> = [];
    const walk = (n: XmlTreeNode, d: number): void => {
      if (out.length > 5000) return;
      const matches =
        !needle ||
        n.tag.toLowerCase().includes(needle) ||
        n.text.toLowerCase().includes(needle) ||
        n.attrs.some(([k, v]) => k.toLowerCase().includes(needle) || v.toLowerCase().includes(needle));
      if (matches) out.push({ node: n, depth: d });
      if (!xmlCollapsed.has(n.id)) {
        for (const c of n.children) walk(c, d + 1);
      }
    };
    walk(node, 0);
    return out;
  }

  let flatXmlRows = $derived(flattenXml(xmlParsed.root, xmlFilter));

  // ---- Download & 206 Range Card ----
  let isRange206 = $derived(flow.statusCode === 206);
  let contentRange = $derived(getHeaderValue(headers, 'content-range'));
  let fullUrl = $derived(flow.url || `http://${flow.host || 'localhost'}${flow.path || '/'}`);
  let curlCommand = $derived.by(() => {
    const cleanHeaders = (flow.reqHeaders || []).filter(([k]) => {
      const low = k.toLowerCase();
      return low !== 'range' && low !== 'if-range' && low !== 'host' && low !== 'content-length';
    });
    const parts = [`curl -L -o ${JSON.stringify(sanitizeDownloadFilename(flow.path || 'download', 'bin'))}`];
    for (const [k, v] of cleanHeaders.slice(0, 12)) {
      parts.push(`-H ${JSON.stringify(`${k}: ${v}`)}`);
    }
    parts.push(JSON.stringify(fullUrl));
    return parts.join(' ');
  });

  function copyCurlDownload(): void {
    copyText(curlCommand);
    toast(isRange206 ? t('dl.copied_curl_range') : t('dl.copied_curl'));
  }
</script>

<div class="dpp" data-testid={`detail-preview-${kind}-${side}`}>
  {#if kind === 'html'}
    <div class="dpp-bar">
      <div class="dpp-left">
        {#if leftSlot}
          {@render leftSlot()}
        {/if}
      </div>
      <div class="dpp-tools">
        <button
          type="button"
          class="dpp-btn"
          class:dpp-btn-warn={allowScripts}
          data-testid="preview-html-scripts-toggle"
          onclick={() => (allowScripts = !allowScripts)}
        >
          {allowScripts ? t('dp.disable_scripts') : t('dp.enable_script_pv')}
        </button>
        <span class="dpp-chip">{allowScripts ? t('dp.scripts_on') : t('dp.safe_mode')}</span>
        <button type="button" class="dpp-btn" onclick={() => htmlLoadSeq++}>
          {t('dp.refresh')}
        </button>
        {#if flow.url}
          <button
            type="button"
            class="dpp-btn"
            onclick={() => flow.url && void openExternalUrl(flow.url)}
          >
            {t('dp.open_browser')}
          </button>
        {/if}
      </div>
    </div>
    {#if spaHint && !allowScripts}
      <div class="dpp-banner">{t('dp.spa_banner')}</div>
    {/if}
    {#if !text}
      <div class="dpp-empty">{t('dp.body_empty_no_pv')}</div>
    {:else if htmlBlobUrl}
      <!-- svelte-ignore a11y_missing_attribute -->
      <iframe
        class="dpp-frame"
        aria-label="HTML Preview"
        sandbox={allowScripts ? 'allow-scripts' : ''}
        src={htmlBlobUrl}
        data-testid="preview-html-iframe"
      ></iframe>
    {/if}

  {:else if kind === 'image' || kind === 'svg'}
    <div class="dpp-bar">
      <div class="dpp-left">
        {#if leftSlot}
          {@render leftSlot()}
        {/if}
      </div>
      <div class="dpp-tools">
        <button type="button" class="dpp-btn" class:dpp-btn-on={imgBg === 'check'} onclick={() => (imgBg = 'check')}>{t('dp.bg_check')}</button>
        <button type="button" class="dpp-btn" class:dpp-btn-on={imgBg === 'light'} onclick={() => (imgBg = 'light')}>{t('dp.bg_light')}</button>
        <button type="button" class="dpp-btn" class:dpp-btn-on={imgBg === 'dark'} onclick={() => (imgBg = 'dark')}>{t('dp.bg_dark')}</button>
        <button type="button" class="dpp-btn" data-tip={t('dp.img_zoom_in')} onclick={() => { imgFit = false; imgZoom = Math.min(16, imgZoom * 1.25); }}>
          <Icon name="ic_action_zoom_in" />
        </button>
        <button type="button" class="dpp-btn" data-tip={t('dp.img_zoom_out')} onclick={() => { imgFit = false; imgZoom = Math.max(0.1, imgZoom / 1.25); }}>
          <Icon name="ic_action_zoom_out" />
        </button>
        <button type="button" class="dpp-btn" onclick={() => { imgFit = !imgFit; imgZoom = 1; imgPanX = 0; imgPanY = 0; }}>
          {imgFit ? '1:1' : t('dp.img_fit')}
        </button>
        <button type="button" class="dpp-btn" data-tip={t('dp.img_rot_l')} onclick={() => (imgRotate = (imgRotate - 90) % 360)}>↺</button>
        <button type="button" class="dpp-btn" data-tip={t('dp.img_rot_r')} onclick={() => (imgRotate = (imgRotate + 90) % 360)}>↻</button>
        <button type="button" class="dpp-btn" class:dpp-btn-on={imgBorder} onclick={() => (imgBorder = !imgBorder)}>{t('dp.img_bound')}</button>
        <button type="button" class="dpp-btn" onclick={resetImageView}><Icon name="ic_action_zoom_reset" /></button>
        {#if imgNatural}
          <span class="dpp-meta wb-mono wb-tabular">{imgNatural.w}×{imgNatural.h} · {Math.round(imgZoom * 100)}%</span>
        {/if}
        <button type="button" class="dpp-btn" data-tip={t('common.copy')} aria-label={t('common.copy')} onclick={() => void copyImageToClipboard()}><Icon name="ic_action_copy" /></button>
        <button type="button" class="dpp-btn" data-tip={t('be.download')} aria-label={t('be.download')} onclick={() => void saveBinary()}><Icon name="ic_action_download" /></button>
      </div>
    </div>

    {#if isLargeImageGated}
      <div class="dpp-gate">
        <p class="dpp-gate-title">{t('di.large_img_title', { size: formatBytes(totalBytes) })}</p>
        <p class="dpp-gate-desc">{t('di.large_img_desc')}</p>
        <button type="button" class="dpp-primary" onclick={() => (forceLoadLargeImage = true)}>
          {t('di.load_full_img')}
        </button>
      </div>
    {:else if mediaLoading}
      <div class="dpp-empty">{t('di.loading_img')}</div>
    {:else if mediaError}
      <div class="dpp-empty">{mediaError}</div>
    {:else if mediaBlobUrl}
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div
        class={`dpp-img-stage dpp-bg-${imgBg}`}
        onwheel={handleImgWheel}
        onpointerdown={(e) => {
          panning = true;
          panOrigin = { x: e.clientX, y: e.clientY, startX: imgPanX, startY: imgPanY };
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        }}
        onpointermove={(e) => {
          if (!panning) return;
          imgPanX = panOrigin.startX + (e.clientX - panOrigin.x);
          imgPanY = panOrigin.startY + (e.clientY - panOrigin.y);
        }}
        onpointerup={() => (panning = false)}
      >
        <img
          src={mediaBlobUrl}
          alt={side === 'req' ? t('di.req_img_alt') : t('di.resp_img_alt')}
          class="dpp-img"
          class:dpp-img-fit={imgFit}
          class:dpp-img-border={imgBorder}
          style:transform={`translate(${imgPanX}px, ${imgPanY}px) scale(${imgZoom}) rotate(${imgRotate}deg)`}
          onload={(e) => {
            const el = e.currentTarget as HTMLImageElement;
            imgNatural = { w: el.naturalWidth, h: el.naturalHeight };
          }}
          onerror={() => (mediaError = t('dp.img_decode_fail'))}
        />
      </div>
    {/if}

  {:else if kind === 'audio'}
    <div class="dpp-bar">
      <div class="dpp-left">
        {#if leftSlot}
          {@render leftSlot()}
        {/if}
      </div>
      <div class="dpp-tools">
        <span class="dpp-chip">{t('dp.audio')}</span>
        <select
          class="dpp-sel"
          value={playbackRate}
          aria-label={t('dp.rate_tip')}
          onchange={(e) => {
            playbackRate = Number((e.currentTarget as HTMLSelectElement).value);
            if (audioEl) audioEl.playbackRate = playbackRate;
          }}
        >
          <option value={0.5}>0.5x</option>
          <option value={1}>1x</option>
          <option value={1.5}>1.5x</option>
          <option value={2}>2x</option>
        </select>
        <button type="button" class="dpp-btn" onclick={() => void saveBinary()}>
          {t('dp.save_as_btn')}
        </button>
      </div>
    </div>
    <div class="dpp-media-wrap">
      {#if mediaLoading}
        <div class="dpp-empty">{t('dp.loading_ell')}</div>
      {:else if mediaError}
        <div class="dpp-empty">{mediaError}</div>
      {:else if mediaBlobUrl}
        <audio bind:this={audioEl} controls src={mediaBlobUrl} onerror={() => (mediaError = t('dp.media_fail'))}></audio>
      {/if}
    </div>

  {:else if kind === 'video'}
    <div class="dpp-bar">
      <div class="dpp-left">
        {#if leftSlot}
          {@render leftSlot()}
        {/if}
      </div>
      <div class="dpp-tools">
        <span class="dpp-chip">{t('dp.video')}</span>
        <select
          class="dpp-sel"
          value={playbackRate}
          aria-label={t('dp.rate_tip')}
          onchange={(e) => {
            playbackRate = Number((e.currentTarget as HTMLSelectElement).value);
            if (videoEl) videoEl.playbackRate = playbackRate;
          }}
        >
          <option value={0.5}>0.5x</option>
          <option value={1}>1x</option>
          <option value={1.5}>1.5x</option>
          <option value={2}>2x</option>
        </select>
        <button type="button" class="dpp-btn" onclick={() => void saveBinary()}>
          {t('dp.save_as_btn')}
        </button>
      </div>
    </div>
    <div class="dpp-media-wrap">
      {#if mediaLoading}
        <div class="dpp-empty">{t('dp.loading_ell')}</div>
      {:else if mediaError}
        <div class="dpp-empty">{mediaError}</div>
      {:else if mediaBlobUrl}
        <!-- svelte-ignore a11y_media_has_caption -->
        <video bind:this={videoEl} controls class="dpp-video" src={mediaBlobUrl} onerror={() => (mediaError = t('dp.media_fail'))}></video>
      {/if}
    </div>

  {:else if kind === 'pdf'}
    <div class="dpp-bar">
      <div class="dpp-left">
        {#if leftSlot}
          {@render leftSlot()}
        {/if}
      </div>
      <div class="dpp-tools">
        <span class="dpp-chip">{t('dp.pdf_badge')}</span>
        <button type="button" class="dpp-btn" onclick={() => void saveBinary()}>
          {t('dp.save_as_btn')}
        </button>
      </div>
    </div>
    {#if mediaLoading}
      <div class="dpp-empty">{t('dp.loading_ell')}</div>
    {:else if mediaError}
      <div class="dpp-empty">{mediaError}</div>
    {:else if mediaBlobUrl}
      <!-- svelte-ignore a11y_missing_attribute -->
      <iframe class="dpp-frame" aria-label="PDF Preview" src={mediaBlobUrl}></iframe>
    {/if}

  {:else if kind === 'markdown'}
    <div class="dpp-bar">
      <div class="dpp-left">
        {#if leftSlot}
          {@render leftSlot()}
        {/if}
      </div>
      <div class="dpp-tools">
        <span class="dpp-chip">Markdown</span>
      </div>
    </div>
    <div class="dpp-md" data-testid={`preview-markdown-${side}`}>
      {#if mdBlocks.length === 0}
        <div class="dpp-empty">{t('dp.body_empty_no_pv')}</div>
      {:else}
        {#each mdBlocks as blk, bi (bi)}
          {#if blk.type === 'heading'}
            <div class={`dpp-md-h dpp-md-h${blk.level}`}>{blk.text}</div>
          {:else if blk.type === 'code'}
            <pre class="dpp-md-code wb-mono"><code>{blk.code}</code></pre>
          {:else if blk.type === 'quote'}
            <blockquote class="dpp-md-quote">{blk.text}</blockquote>
          {:else if blk.type === 'hr'}
            <hr class="dpp-md-hr" />
          {:else if blk.type === 'list'}
            <ul class="dpp-md-list">
              {#each blk.items as li, lii (lii)}
                <li>
                  {#each parseInlineMd(li) as sp, si (si)}
                    {#if sp.kind === 'code'}<code class="wb-mono">{sp.text}</code>
                    {:else if sp.kind === 'bold'}<strong>{sp.text}</strong>
                    {:else if sp.kind === 'italic'}<em>{sp.text}</em>
                    {:else if sp.kind === 'link'}<span class="dpp-md-link">{sp.text} ({sp.href})</span>
                    {:else}{sp.text}{/if}
                  {/each}
                </li>
              {/each}
            </ul>
          {:else}
            <p class="dpp-md-p">
              {#each parseInlineMd(blk.text) as sp, si (si)}
                {#if sp.kind === 'code'}<code class="wb-mono">{sp.text}</code>
                {:else if sp.kind === 'bold'}<strong>{sp.text}</strong>
                {:else if sp.kind === 'italic'}<em>{sp.text}</em>
                {:else if sp.kind === 'link'}<span class="dpp-md-link">{sp.text} ({sp.href})</span>
                {:else}{sp.text}{/if}
              {/each}
            </p>
          {/if}
        {/each}
      {/if}
    </div>

  {:else if kind === 'xml'}
    <div class="dpp-bar">
      <div class="dpp-left">
        {#if leftSlot}
          {@render leftSlot()}
        {/if}
      </div>
      <div class="dpp-tools">
        <span class="dpp-chip">{t('dp.xml_tree')}</span>
        <input
          type="text"
          class="dpp-inp"
          placeholder={t('dp.xml_filter_ph')}
          bind:value={xmlFilter}
        />
        <button type="button" class="dpp-btn" onclick={() => (xmlCollapsed = new Set())}>{t('dp.expand_all')}</button>
      </div>
    </div>
    <div class="dpp-xml-scroll">
      {#if xmlParsed.error}
        <div class="dpp-err">{xmlParsed.error}</div>
      {:else}
        {#if xmlParsed.feed.length > 0}
          <div class="dpp-rss" data-testid="preview-rss-cards">
            <div class="dpp-rss-head">
              {t('dp.rss_title')} · {t('dp.rss_count', { n: xmlParsed.feed.length })}
            </div>
            {#each xmlParsed.feed.slice(0, 30) as item, fi (fi)}
              <div class="dpp-rss-card">
                <div class="dpp-rss-title">{item.title || item.link}</div>
                {#if item.date}<div class="dpp-rss-meta wb-mono">{item.date}</div>{/if}
                {#if item.summary}<div class="dpp-rss-sum">{item.summary}</div>{/if}
              </div>
            {/each}
          </div>
        {/if}

        <div class="dpp-xml-tree wb-mono">
          {#each flatXmlRows as row (row.node.id)}
            <div class="dpp-xml-row" style:padding-left={`${8 + row.depth * 14}px`}>
              {#if row.node.children.length > 0}
                <button
                  type="button"
                  class="dpp-twisty"
                  onclick={() => {
                    const next = new Set(xmlCollapsed);
                    if (next.has(row.node.id)) next.delete(row.node.id);
                    else next.add(row.node.id);
                    xmlCollapsed = next;
                  }}
                >
                  {xmlCollapsed.has(row.node.id) ? '▸' : '▾'}
                </button>
              {:else}
                <span class="dpp-twisty-ph"></span>
              {/if}
              <span class="dpp-xml-tag">&lt;{row.node.tag}</span>
              {#each row.node.attrs as [ak, av] (ak)}
                <span class="dpp-xml-attr"> {ak}="{av}"</span>
              {/each}
              <span class="dpp-xml-tag">&gt;</span>
              {#if row.node.text}
                <span class="dpp-xml-txt">{row.node.text}</span>
              {/if}
            </div>
          {/each}
        </div>
      {/if}
    </div>

  {:else if kind === 'font'}
    <div class="dpp-bar">
      <div class="dpp-left">
        {#if leftSlot}
          {@render leftSlot()}
        {/if}
      </div>
      <div class="dpp-tools">
        <span class="dpp-chip">{t('dp.font_badge')}</span>
        <input type="text" class="dpp-inp" placeholder={t('dp.font_txt_ph')} bind:value={fontSpecimen} />
        <button type="button" class="dpp-btn" onclick={() => void saveBinary()}>{t('dp.save_as_btn')}</button>
      </div>
    </div>
    <div class="dpp-font-stage">
      {#if mediaLoading}
        <div class="dpp-empty">{t('dp.font_loading')}</div>
      {:else if fontError || mediaError}
        <div class="dpp-empty">{fontError || mediaError}</div>
      {:else if fontLoadedName}
        {#each [14, 20, 28, 40] as sz (sz)}
          <div class="dpp-font-row" style:font-family={fontLoadedName} style:font-size={`${sz}px`}>
            {fontSpecimen}
          </div>
        {/each}
      {/if}
    </div>

  {:else}
    <div class="dpp-bar">
      <div class="dpp-left">
        {#if leftSlot}
          {@render leftSlot()}
        {/if}
      </div>
      <div class="dpp-tools">
        {#if totalBytes > 0}
          <span class="dpp-chip wb-mono wb-tabular">{formatBytes(totalBytes)}</span>
        {/if}
      </div>
    </div>
    <!-- Download & 206 Range Card -->
    <div class="dpp-dl" data-testid={`preview-download-${side}`}>
      <div class="dpp-dl-head">
        <Icon name="ic_editor_zip" />
        <span class="dpp-dl-title">{isRange206 ? t('dl.badge_range') : t('dp.save_as_btn')}</span>
        {#if totalBytes > 0}
          <span class="dpp-chip wb-mono wb-tabular">{formatBytes(totalBytes)}</span>
        {/if}
      </div>

      <dl class="dpp-dl-kv">
        <div><dt>{t('dl.field_type')}</dt><dd class="wb-mono">{contentType || 'application/octet-stream'}</dd></div>
        <div><dt>{t('dl.field_size')}</dt><dd class="wb-mono wb-tabular">{totalBytes > 0 ? formatBytes(totalBytes) : t('dl.size_unknown')}</dd></div>
        {#if contentRange}
          <div><dt>{t('dl.field_chunk')}</dt><dd class="wb-mono">{contentRange}</dd></div>
        {/if}
        <div><dt>{t('dl.field_url')}</dt><dd class="wb-mono wb-break">{fullUrl}</dd></div>
      </dl>

      {#if isRange206}
        <div class="dpp-banner">{t('dl.tip_range')}</div>
      {/if}

      <div class="dpp-dl-actions">
        <button type="button" class="dpp-primary" onclick={() => void saveBinary()}>
          {isRange206 ? t('dl.save_chunk_btn') : t('dl.save_btn')}
        </button>
        <button type="button" class="dpp-btn" onclick={copyCurlDownload}>
          {t('dl.copy_curl_btn')}
        </button>
        <button
          type="button"
          class="dpp-btn"
          onclick={() => {
            copyText(fullUrl);
            toast(t('dl.copied_url'));
          }}
        >
          {t('dl.copy_url_btn')}
        </button>
        {#if onSwitchHex}
          <button type="button" class="dpp-btn" onclick={onSwitchHex}>{t('dl.view_hex_btn')}</button>
        {/if}
        {#if onSwitchRaw}
          <button type="button" class="dpp-btn" onclick={onSwitchRaw}>{t('di.raw_text')}</button>
        {/if}
      </div>

      <pre class="dpp-curl wb-mono">{curlCommand}</pre>
      <div class="dpp-dl-note wb-mono">{bodyDownloadUrl(flow.id, side, false)}</div>
    </div>
  {/if}
</div>

<style>
  .dpp {
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    background: var(--wb-surface-container-low);
  }

  .dpp-bar {
    flex-shrink: 0;
    height: 36px;
    padding: 0 10px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: nowrap;
    gap: 8px;
    overflow-x: auto;
    background: var(--wb-surface-container-lowest);
    border-bottom: 1px solid var(--wb-outline-variant);
  }

  .dpp-left {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    flex-shrink: 0;
  }

  .dpp-tools {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
  }

  .dpp-sel {
    height: 24px;
    padding: 0 6px;
    border: 1px solid var(--wb-outline-variant);
    border-radius: var(--wb-r-xs);
    background: var(--wb-surface-container-low);
    color: var(--wb-on-surface);
    font-size: 11px;
  }

  .dpp-btn,
  .dpp-primary {
    height: 24px;
    padding: 0 8px;
    border: 1px solid var(--wb-outline-variant);
    border-radius: var(--wb-r-xs);
    background: var(--wb-surface-container);
    color: var(--wb-on-surface);
    font-size: 11px;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }

  .dpp-btn :global(svg) {
    width: 13px;
    height: 13px;
  }

  .dpp-btn-on {
    background: var(--wb-primary-container);
    color: var(--wb-on-primary-container);
  }

  .dpp-btn-warn {
    background: var(--wb-warning-container);
    color: var(--wb-on-warning-container);
  }

  .dpp-primary {
    background: var(--wb-primary);
    color: var(--wb-on-primary);
    border-color: var(--wb-primary);
    font-weight: 600;
  }

  .dpp-chip {
    font-size: 11px;
    padding: 0 6px;
    line-height: 20px;
    border-radius: var(--wb-r-xs);
    background: var(--wb-surface-container-high);
    color: var(--wb-on-surface-variant);
  }

  .dpp-meta {
    font-size: 11px;
    color: var(--wb-on-surface-variant);
  }

  .dpp-right {
    margin-left: auto;
    display: inline-flex;
    gap: 4px;
  }

  .dpp-inp {
    width: 140px;
    min-width: 90px;
    height: 24px;
    padding: 0 8px;
    border: 1px solid var(--wb-outline-variant);
    border-radius: var(--wb-r-xs);
    background: var(--wb-surface-container-low);
    color: var(--wb-on-surface);
    font-size: var(--wb-fs-xs);
    outline: none;
  }

  .dpp-banner {
    padding: 6px 10px;
    font-size: var(--wb-fs-xs);
    background: var(--wb-warning-container);
    color: var(--wb-on-warning-container);
    border-bottom: 1px solid var(--wb-outline-variant);
  }

  .dpp-frame {
    flex: 1 1 auto;
    width: 100%;
    min-height: 0;
    border: 0;
    background: #fff;
  }

  .dpp-img-stage {
    flex: 1 1 auto;
    min-height: 0;
    overflow: hidden;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: grab;
  }

  .dpp-bg-check {
    background-image:
      linear-gradient(45deg, rgba(128, 128, 128, 0.14) 25%, transparent 25%),
      linear-gradient(-45deg, rgba(128, 128, 128, 0.14) 25%, transparent 25%),
      linear-gradient(45deg, transparent 75%, rgba(128, 128, 128, 0.14) 75%),
      linear-gradient(-45deg, transparent 75%, rgba(128, 128, 128, 0.14) 75%);
    background-size: 16px 16px;
    background-position: 0 0, 0 8px, 8px -8px, -8px 0;
  }

  .dpp-bg-light { background: #f8fafc; }
  .dpp-bg-dark { background: #0f172a; }

  .dpp-img {
    max-width: none;
    user-select: none;
    pointer-events: none;
    transform-origin: center center;
  }

  .dpp-img-fit {
    max-width: 92%;
    max-height: 92%;
    object-fit: contain;
  }

  .dpp-img-border {
    outline: 1px dashed var(--wb-primary);
  }

  .dpp-gate,
  .dpp-media-wrap {
    flex: 1 1 auto;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 10px;
    padding: 20px;
  }

  .dpp-gate-title { margin: 0; font-weight: 600; font-size: var(--wb-fs-md); }
  .dpp-gate-desc { margin: 0; font-size: var(--wb-fs-xs); color: var(--wb-on-surface-variant); }

  .dpp-video {
    max-width: 100%;
    max-height: 100%;
    border-radius: var(--wb-r-sm);
  }

  .dpp-md {
    flex: 1 1 auto;
    min-height: 0;
    overflow: auto;
    padding: 12px 16px;
    font-size: var(--wb-fs-sm);
    line-height: 1.6;
    user-select: text;
  }

  .dpp-md-h { font-weight: 700; margin: 10px 0 4px; color: var(--wb-on-surface); }
  .dpp-md-h1 { font-size: 1.35em; border-bottom: 1px solid var(--wb-outline-variant); padding-bottom: 4px; }
  .dpp-md-h2 { font-size: 1.2em; }
  .dpp-md-h3 { font-size: 1.08em; }
  .dpp-md-code { padding: 8px 10px; border-radius: var(--wb-r-sm); background: var(--wb-surface-container); overflow: auto; font-size: 12px; }
  .dpp-md-quote { margin: 6px 0; padding: 4px 10px; border-left: 3px solid var(--wb-primary); color: var(--wb-on-surface-variant); }
  .dpp-md-list { margin: 4px 0; padding-left: 20px; }
  .dpp-md-p { margin: 6px 0; }
  .dpp-md-link { color: var(--wb-primary); text-decoration: underline; }
  .dpp-md-hr { border: 0; border-top: 1px solid var(--wb-outline-variant); margin: 10px 0; }

  .dpp-xml-scroll {
    flex: 1 1 auto;
    min-height: 0;
    overflow: auto;
    padding: 8px;
  }

  .dpp-rss {
    margin-bottom: 10px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .dpp-rss-head { font-size: var(--wb-fs-xs); font-weight: 600; color: var(--wb-primary); }
  .dpp-rss-card {
    padding: 8px 10px;
    border-radius: var(--wb-r-sm);
    border: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container-lowest);
  }
  .dpp-rss-title { font-weight: 600; font-size: var(--wb-fs-sm); }
  .dpp-rss-meta { font-size: 11px; color: var(--wb-on-surface-variant); margin-top: 2px; }
  .dpp-rss-sum { font-size: var(--wb-fs-xs); color: var(--wb-on-surface-variant); margin-top: 4px; }

  .dpp-xml-row {
    display: flex;
    align-items: baseline;
    gap: 2px;
    font-size: 12px;
    line-height: 1.5;
    user-select: text;
  }

  .dpp-twisty,
  .dpp-twisty-ph {
    width: 14px;
    flex-shrink: 0;
    border: 0;
    background: transparent;
    color: var(--wb-on-surface-variant);
    cursor: pointer;
    padding: 0;
  }

  .dpp-xml-tag { color: var(--hl-name, var(--wb-primary)); }
  .dpp-xml-attr { color: var(--hl-attr, var(--wb-tertiary)); }
  .dpp-xml-txt { color: var(--wb-on-surface); margin-left: 4px; word-break: break-all; }

  .dpp-font-stage {
    flex: 1 1 auto;
    min-height: 0;
    overflow: auto;
    padding: 16px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .dpp-font-row {
    padding-bottom: 8px;
    border-bottom: 1px solid var(--wb-divider-subtle, var(--wb-outline-variant));
    word-break: break-word;
  }

  .dpp-dl {
    padding: 14px;
    display: flex;
    flex-direction: column;
    gap: 10px;
    overflow: auto;
  }

  .dpp-dl-head {
    display: flex;
    align-items: center;
    gap: 8px;
    font-weight: 600;
  }

  .dpp-dl-head :global(svg) {
    width: 18px;
    height: 18px;
    color: var(--wb-primary);
  }

  .dpp-dl-kv {
    margin: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
    font-size: var(--wb-fs-xs);
  }

  .dpp-dl-kv > div {
    display: grid;
    grid-template-columns: 88px minmax(0, 1fr);
    gap: 8px;
  }

  .dpp-dl-kv dt { color: var(--wb-on-surface-variant); }
  .dpp-dl-kv dd { margin: 0; color: var(--wb-on-surface); }

  .dpp-dl-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }

  .dpp-curl {
    margin: 0;
    padding: 8px 10px;
    border-radius: var(--wb-r-sm);
    border: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container-lowest);
    font-size: 11px;
    white-space: pre-wrap;
    word-break: break-all;
    user-select: text;
  }

  .dpp-dl-note {
    font-size: 11px;
    color: var(--wb-on-surface-variant);
  }

  .dpp-empty,
  .dpp-err {
    padding: 20px;
    text-align: center;
    font-size: var(--wb-fs-sm);
    color: var(--wb-on-surface-variant);
  }

  .dpp-err { color: var(--wb-error); }
  .wb-break { word-break: break-all; }
</style>
