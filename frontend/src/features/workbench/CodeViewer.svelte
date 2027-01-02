<script lang="ts">
  // Read-only lazy-loaded CodeMirror 6 viewer (Spec #1 / Ticket #5).
  // All @codemirror/* modules are dynamically imported inside code-viewer-loader.ts
  // so main.html's first-screen bundle excludes CM6 and every language mode.
  import { untrack, type Snippet } from 'svelte';
  import {
    languageExtension,
    sanitizeDownloadFilename,
    type CodeLanguage,
  } from '../../lib/flow-detail';
  import { parseQJson, stringifyQJson } from '../detail/qjson-core';
  import { t } from '../../lib/i18n.svelte';
  import { downloadFile } from '../../lib/save';
  import { copyText } from '../../lib/ui/clipboard';
  import Icon from '../../lib/ui/Icon.svelte';
  import { toast } from '../../lib/ui/toast';
  import {
    createCodeViewer,
    hasGiantLine,
    type CodeViewerController,
  } from './code-viewer-loader';
  import { openBodyContextMenu } from '../detail/detail-ctx-menu';
  import { formatBytes } from './format';

  interface Props {
    side: 'req' | 'resp';
    content: string;
    lang: CodeLanguage;
    filename?: string;
    emptyText?: string;
    loading?: boolean;
    truncated?: boolean;
    totalBytes?: number;
    fullBodyLoading?: boolean;
    hasRawBinary?: boolean;
    onLoadFullBody?: () => void;
    onSaveRawBinary?: () => void;
    onOpenKv?: (val: string) => void;
    onSwitchHex?: () => void;
    leftSlot?: Snippet;
    autoFormatJson?: boolean;
    hideJsonFormatControls?: boolean;
  }

  let {
    side,
    content,
    lang,
    filename = 'payload',
    emptyText = '',
    loading = false,
    truncated = false,
    totalBytes = 0,
    fullBodyLoading = false,
    hasRawBinary = false,
    onLoadFullBody,
    onSaveRawBinary,
    onOpenKv,
    onSwitchHex,
    leftSlot,
    autoFormatJson = false,
    hideJsonFormatControls = false,
  }: Props = $props();

  let hostEl = $state<HTMLDivElement | null>(null);
  // Keep controller non-reactive so mount/update $effect never feeds back on itself.
  let controller: CodeViewerController | null = null;
  let hasController = $state(false);
  let cmLoading = $state(false);
  let cmError = $state('');
  let wordWrap = $state(true);
  let transform = $state<{ source: string; text: string; mode: 'raw' | 'pretty' | 'minified' } | null>(null);

  let isJson = $derived(lang === 'json');
  let activeTransform = $derived(transform && transform.source === content ? transform : null);
  let autoFormatted = $derived.by(() => {
    if (!autoFormatJson || !isJson || !content) return null;
    const res = parseQJson(content, { tolerant: false });
    return res.ok ? stringifyQJson(res.value, 2) : null;
  });
  let displayText = $derived(activeTransform ? activeTransform.text : autoFormatted ?? content);
  let transformMode = $derived<'raw' | 'pretty' | 'minified'>(
    activeTransform ? activeTransform.mode : autoFormatted !== null ? 'pretty' : 'raw',
  );
  let giantLine = $derived(hasGiantLine(displayText));
  let showTruncated = $derived(Boolean(truncated && !loading));
  let shownKb = $derived.by(() => {
    if (!showTruncated) return 1;
    const byteLen =
      typeof TextEncoder !== 'undefined'
        ? new TextEncoder().encode(content).byteLength
        : content.length;
    return Math.max(1, Math.round(byteLen / 1024));
  });

  function destroyController(): void {
    if (controller) {
      controller.destroy();
      controller = null;
      hasController = false;
    }
  }

  $effect(() => {
    const el = hostEl;
    const doc = displayText;
    const curLang = lang;
    const isBusy = loading;
    if (!el || !doc || isBusy) {
      destroyController();
      return;
    }

    if (controller) {
      controller.setDoc(doc);
      void controller.setLanguage(curLang, doc);
      return;
    }

    let cancelled = false;
    cmLoading = true;
    cmError = '';
    const initialWrap = untrack(() => wordWrap);
    void createCodeViewer({
      parent: el,
      doc,
      lang: curLang,
      wordWrap: initialWrap,
    })
      .then((ctrl) => {
        if (cancelled) {
          ctrl.destroy();
          return;
        }
        controller = ctrl;
        hasController = true;
        cmLoading = false;
      })
      .catch((err) => {
        if (cancelled) return;
        cmError = err instanceof Error ? err.message : String(err);
        cmLoading = false;
      });

    return () => {
      cancelled = true;
    };
  });

  $effect(() => {
    return () => {
      destroyController();
    };
  });

  function toggleWrap(): void {
    wordWrap = !wordWrap;
    controller?.setWordWrap(wordWrap);
  }

  function handleFormat(): void {
    const res = parseQJson(content, { tolerant: false });
    if (!res.ok) {
      toast(t('be.json_err_no_fmt'));
      return;
    }
    transform = { source: content, text: stringifyQJson(res.value, 2), mode: 'pretty' };
  }

  function handleMinify(): void {
    const res = parseQJson(content, { tolerant: false });
    if (!res.ok) {
      toast(t('be.json_err_no_min'));
      return;
    }
    transform = { source: content, text: stringifyQJson(res.value, 0), mode: 'minified' };
  }

  function handleReset(): void {
    transform = autoFormatJson ? { source: content, text: content, mode: 'raw' } : null;
  }

  function handleFind(): void {
    controller?.openFind();
  }

  function handleCopy(): void {
    copyText(displayText);
  }

  async function handleSave(): Promise<void> {
    if (!displayText) {
      toast(t('common.nothing_to_copy'));
      return;
    }
    const safeName = sanitizeDownloadFilename(filename, languageExtension(lang), true);
    const blob = new Blob([displayText], { type: 'text/plain;charset=utf-8' });
    await downloadFile(safeName, blob);
  }

  function handleContextMenu(e: MouseEvent): void {
    e.preventDefault();
    const cmSel = controller?.getSelectionText() || '';
    const domSel = typeof window !== 'undefined' ? window.getSelection()?.toString() || '' : '';
    openBodyContextMenu({
      x: e.clientX,
      y: e.clientY,
      text: displayText,
      selection: cmSel || domSel,
      side,
      wordWrap,
      isJson,
      hasRawBinary,
      onFind: handleFind,
      onToggleWrap: toggleWrap,
      onFormatJson: isJson ? handleFormat : undefined,
      onMinifyJson: isJson ? handleMinify : undefined,
      onResetRaw: isJson ? handleReset : undefined,
      onSave: () => void handleSave(),
      onSaveRawBinary,
      onOpenKv,
      onSwitchTab: onSwitchHex ? () => onSwitchHex?.() : undefined,
      restoreFocusTo: e.currentTarget as HTMLElement | null,
    });
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class="wb-cv"
  data-testid={`wb-code-viewer-${side}`}
  data-lang={lang}
  data-wrap={wordWrap ? '1' : '0'}
  oncontextmenu={handleContextMenu}
>
  <div class="wb-cv-bar">
    <div class="wb-cv-meta">
      {#if leftSlot}
        {@render leftSlot()}
      {/if}
      {#if !hideJsonFormatControls && isJson && displayText}
        <div class="wb-cv-seg" role="group" aria-label={lang.toUpperCase()}>
          <button
            type="button"
            class="wb-cv-seg-btn"
            class:wb-cv-seg-active={transformMode === 'pretty'}
            data-testid={`wb-cv-format-${side}`}
            data-tip={t('df.kv_fmt_toggle')}
            aria-label={t('df.kv_fmt_toggle')}
            aria-pressed={transformMode === 'pretty'}
            onclick={handleFormat}
          >
            <span>{t('df.kv_fmt_toggle')}</span>
          </button>
          <button
            type="button"
            class="wb-cv-seg-btn"
            class:wb-cv-seg-active={transformMode === 'minified'}
            data-testid={`wb-cv-minify-${side}`}
            data-tip={t('tp.minify')}
            aria-label={t('tp.minify')}
            aria-pressed={transformMode === 'minified'}
            onclick={handleMinify}
          >
            <span>{t('tp.minify')}</span>
          </button>
          <button
            type="button"
            class="wb-cv-seg-btn"
            class:wb-cv-seg-active={transformMode === 'raw'}
            data-testid={`wb-cv-reset-${side}`}
            data-tip={t('df.kv_reset_raw')}
            aria-label={t('df.kv_reset_raw')}
            aria-pressed={transformMode === 'raw'}
            onclick={handleReset}
          >
            <span>{t('diff.fmt_raw')}</span>
          </button>
        </div>
      {/if}
      {#if showTruncated}
        <span class="wb-cv-badge" data-testid={`wb-cv-truncated-${side}`}>
          {t('di.truncated_tag')}
        </span>
      {/if}
    </div>

    <div class="wb-cv-actions">
      <button
        type="button"
        class="wb-cv-btn"
        data-testid={`wb-cv-find-${side}`}
        data-tip={t('detail.find_tip')}
        aria-label={t('detail.find_tip')}
        disabled={!displayText || loading}
        onclick={handleFind}
      >
        <Icon name="ui_search" />
      </button>

      <button
        type="button"
        class="wb-cv-btn"
        class:wb-cv-btn-active={wordWrap}
        data-testid={`wb-cv-wrap-${side}`}
        data-tip={t('df.kv_auto_wrap')}
        aria-label={t('df.kv_auto_wrap')}
        aria-pressed={wordWrap}
        onclick={toggleWrap}
      >
        <Icon name="ic_action_word_wrap" />
      </button>

      <button
        type="button"
        class="wb-cv-btn"
        data-testid={`wb-cv-copy-${side}`}
        data-tip={t('common.copy')}
        aria-label={t('common.copy')}
        disabled={!displayText}
        onclick={handleCopy}
      >
        <Icon name="ic_action_copy" />
      </button>

      <button
        type="button"
        class="wb-cv-btn"
        data-testid={`wb-cv-save-${side}`}
        data-tip={t('be.download')}
        aria-label={t('be.download')}
        disabled={!displayText}
        onclick={() => void handleSave()}
      >
        <Icon name="ic_action_download" />
      </button>
    </div>
  </div>

  {#if showTruncated}
    <div class="wb-cv-banner wb-cv-banner-row" data-testid={`wb-cv-banner-${side}`}>
      <span>{t('df.kv_large_clip', { shown: shownKb })}</span>
      <div class="wb-cv-banner-acts">
        {#if onLoadFullBody}
          <button
            type="button"
            class="wb-cv-banner-btn"
            data-testid={`wb-cv-load-full-${side}`}
            disabled={fullBodyLoading}
            onclick={onLoadFullBody}
          >
            {fullBodyLoading
              ? t('fl.loading')
              : totalBytes > 0
                ? t('dr.load_full_size_btn', { size: formatBytes(totalBytes) })
                : t('dr.load_full_btn')}
          </button>
        {/if}
        {#if onSwitchHex}
          <button
            type="button"
            class="wb-cv-banner-btn"
            data-testid={`wb-cv-hex-${side}`}
            onclick={onSwitchHex}
          >
            {t('di.view_hex')}
          </button>
        {/if}
        {#if onSaveRawBinary}
          <button
            type="button"
            class="wb-cv-banner-btn"
            data-testid={`wb-cv-save-bin-${side}`}
            onclick={onSaveRawBinary}
          >
            {t('be.download')}
          </button>
        {/if}
      </div>
    </div>
  {/if}

  {#if giantLine}
    <div class="wb-cv-banner wb-cv-banner-muted">
      <span>{t('diff.large_line_only')}</span>
    </div>
  {/if}

  <div class="wb-cv-stage">
    {#if loading || (cmLoading && !hasController)}
      <div class="wb-cv-empty" data-testid={`wb-cv-loading-${side}`}>{t('fl.loading')}</div>
    {:else if cmError}
      <pre class="wb-cv-fallback wb-mono">{displayText}</pre>
    {:else if !displayText}
      <div class="wb-cv-empty" data-testid={`wb-cv-empty-${side}`}>
        {emptyText || t('df.kv_empty')}
      </div>
    {/if}

    <div
      class="wb-cv-host"
      class:wb-cv-host-hidden={!displayText || loading || !!cmError}
      bind:this={hostEl}
    ></div>
  </div>
</div>

<style>
  .wb-cv {
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    background: var(--wb-surface-container-lowest);
  }

  .wb-cv-bar {
    flex-shrink: 0;
    height: 36px;
    padding: 0 10px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--wb-space-xs);
    background: var(--wb-surface-container-lowest);
    border-bottom: 1px solid var(--wb-outline-variant);
  }

  .wb-cv-meta {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }

  .wb-cv-seg {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    padding: 2px;
    border-radius: var(--wb-r-sm);
    background: var(--wb-surface-container);
    border: 1px solid var(--wb-outline-variant);
    flex-shrink: 0;
  }

  .wb-cv-seg-btn {
    height: 22px;
    padding: 0 9px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 0;
    border-radius: var(--wb-r-xs);
    background: transparent;
    color: var(--wb-on-surface-variant);
    font-size: var(--wb-fs-xs);
    font-weight: 500;
    line-height: 1;
    white-space: nowrap;
    cursor: pointer;
    transition:
      background-color var(--wb-dur-state) var(--wb-ease-state),
      color var(--wb-dur-state) var(--wb-ease-state),
      box-shadow var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-cv-seg-btn:hover {
    color: var(--wb-on-surface);
  }

  .wb-cv-seg-btn:focus-visible {
    outline: none;
    box-shadow: 0 0 0 2px var(--wb-focus-ring);
  }

  .wb-cv-seg-active {
    background: var(--wb-surface-container-lowest);
    color: var(--wb-on-surface);
    font-weight: 600;
    box-shadow: var(--wb-shadow-pill, 0 1px 2px rgba(0, 0, 0, 0.2));
  }

  .wb-cv-badge {
    font-size: var(--wb-fs-xs);
    color: var(--wb-warning);
    white-space: nowrap;
  }

  .wb-cv-actions {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    flex-shrink: 0;
  }

  .wb-cv-btn {
    width: 26px;
    height: 26px;
    padding: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 1px solid transparent;
    border-radius: var(--wb-r-xs);
    background: transparent;
    color: var(--wb-on-surface-variant);
    cursor: pointer;
    transition:
      background-color var(--wb-dur-state) var(--wb-ease-state),
      color var(--wb-dur-state) var(--wb-ease-state),
      border-color var(--wb-dur-state) var(--wb-ease-state);
  }

  .wb-cv-btn :global(svg) {
    width: 14px;
    height: 14px;
  }

  .wb-cv-btn:hover:not(:disabled) {
    background: var(--wb-surface-container);
    color: var(--wb-on-surface);
  }

  .wb-cv-btn:disabled {
    opacity: 0.4;
    cursor: default;
  }

  .wb-cv-btn:focus-visible {
    outline: none;
    box-shadow: 0 0 0 2px var(--wb-focus-ring);
  }

  .wb-cv-btn-active {
    background: var(--wb-primary-container);
    color: var(--wb-on-primary-container);
    border-color: color-mix(in srgb, var(--wb-primary) 24%, transparent);
  }

  .wb-cv-banner {
    flex-shrink: 0;
    padding: 4px var(--wb-space-xs);
    font-size: var(--wb-fs-xs);
    color: var(--wb-warning);
    background: var(--wb-warning-container);
    border-bottom: 1px solid var(--wb-outline-variant);
  }

  .wb-cv-banner-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 6px;
  }

  .wb-cv-banner-acts {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }

  .wb-cv-banner-btn {
    height: 20px;
    padding: 0 7px;
    border-radius: var(--wb-r-xs);
    border: 1px solid color-mix(in srgb, var(--wb-warning) 45%, transparent);
    background: var(--wb-surface-container-lowest);
    color: var(--wb-on-surface);
    font-size: 11px;
    font-weight: 500;
    cursor: pointer;
  }

  .wb-cv-banner-btn:hover:not(:disabled) {
    background: var(--wb-surface-container);
  }

  .wb-cv-banner-muted {
    color: var(--wb-on-surface-variant);
    background: var(--wb-surface-container);
  }

  .wb-cv-stage {
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    position: relative;
    display: flex;
    flex-direction: column;
    background: var(--wb-surface-container-low);
    overflow: hidden;
  }

  .wb-cv-host {
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
  }

  .wb-cv-host-hidden {
    display: none;
  }

  .wb-cv-empty {
    flex: 1 1 auto;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: var(--wb-space-md);
    font-size: var(--wb-fs-sm);
    color: var(--wb-on-surface-variant);
  }

  .wb-cv-fallback {
    flex: 1 1 auto;
    min-height: 0;
    margin: 0;
    padding: 10px 12px;
    overflow: auto;
    font-size: var(--wb-fs-sm);
    background: var(--wb-surface-container-low);
    color: var(--wb-on-surface);
    white-space: pre-wrap;
    word-break: break-all;
  }
</style>
