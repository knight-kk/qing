<script lang="ts">
  // ============================================================
  // QKVOverlay — Reusable Resizable Deep Cell/Value Inspector
  // (M1-Parity #18 Phase 1)
  //
  // Built on ModalShell inside frontend/src/lib/ui/ so #21 stays
  // compliant with qing/no-self-overlay. Lightweight: zero CodeMirror imports.
  // Supports:
  // - Read-only & editable modes (dirty close confirmation via ModalShell)
  // - Format views: auto | text | json | xml | hex
  // - Pretty print, deep recursive JSON unescape, single-layer unescape, reset raw
  // - Word wrap toggle (persisted reading preference)
  // - Inline find bar (Ctrl+F / F3 / Shift+F3 / Enter / Shift+Enter / match case)
  // - Drag-to-resize handles (right edge, bottom edge, SE corner; dblclick resets)
  // - Safe segmented find highlight rendering (zero {@html})
  // ============================================================
  import { onDestroy } from 'svelte';
  import { t } from '../i18n.svelte';
  import { copyText } from './clipboard';
  import Icon from './Icon.svelte';
  import ModalShell from './ModalShell.svelte';
  import { toast } from './toast';

  export type KvFormat = 'auto' | 'text' | 'json' | 'xml' | 'hex';
  type ResolvedFormat = Exclude<KvFormat, 'auto'>;

  interface Props {
    open?: boolean;
    /** Heading label (e.g. header/query/cookie key name) */
    title?: string;
    /** True when inspecting a key name rather than its value */
    isKey?: boolean;
    /** Raw string value to inspect or edit */
    value?: string;
    /** Editable mode (default false = read-only) */
    editable?: boolean;
    /** Initial format mode (default 'auto') */
    format?: KvFormat;
    /** Optional extra metadata badge text */
    meta?: string;
    /** Callback when editable value is saved/applied */
    onApply?: (nextValue: string) => void;
    /** Callback when overlay closes */
    onClose?: () => void;
    testId?: string;
  }

  let {
    open = $bindable(false),
    title = '',
    isKey = false,
    value = '',
    editable = false,
    format = 'auto',
    meta = '',
    onApply,
    onClose,
    testId = 'kv-overlay',
  }: Props = $props();

  const PREF_KEY = 'qing_kv_viewer_prefs';
  const HEX_PREVIEW_MAX = 64 * 1024;
  const DEEP_MAX_DEPTH = 6;
  const MIN_W = 360;
  const MIN_H = 220;

  let activeFormat = $state<KvFormat>('auto');
  let wrap = $state(true);
  let pretty = $state(true);
  let workingText = $state('');
  let draftText = $state('');
  let unescapeCount = $state(0);
  let deepExpanded = $state(false);
  let findOpen = $state(false);
  let findQuery = $state('');
  let findCaseSensitive = $state(false);
  let findIdx = $state(0);
  let findInputEl: HTMLInputElement | null = $state(null);

  // Resizable dimensions (per-session only; reading prefs stay in localStorage)
  let customW = $state<number | null>(null);
  let customH = $state<number | null>(null);
  let dragState: {
    axis: 'w' | 'h' | 'se';
    startX: number;
    startY: number;
    startW: number;
    startH: number;
  } | null = null;

  function loadWrapPref(): boolean {
    try {
      const raw = localStorage.getItem(PREF_KEY);
      if (!raw) return true;
      const parsed = JSON.parse(raw) as { wrap?: boolean };
      return parsed.wrap !== false;
    } catch {
      return true;
    }
  }

  function saveWrapPref(next: boolean): void {
    try {
      const raw = localStorage.getItem(PREF_KEY);
      const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      localStorage.setItem(PREF_KEY, JSON.stringify({ ...parsed, v: 4, wrap: next }));
    } catch {
      /* ignore */
    }
  }

  function parseJsonContainer(raw: string): unknown | null {
    const s = raw.trim();
    if (s.length < 2) return null;
    const c0 = s[0];
    const c1 = s[s.length - 1];
    if (!((c0 === '{' && c1 === '}') || (c0 === '[' && c1 === ']'))) return null;
    try {
      const parsed = JSON.parse(s);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      /* ignore */
    }
    return null;
  }

  function looksLikeXml(raw: string): boolean {
    const s = raw.trim();
    if (s.length < 3 || s[0] !== '<') return false;
    return (
      /^<\?xml\b/i.test(s) ||
      (/^<[A-Za-z_][\w:.-]*[\s>]/.test(s) && /<\/[A-Za-z_][\w:.-]*>\s*$/.test(s))
    );
  }

  function formatXmlPretty(raw: string): string {
    const s = raw.trim().replace(/>\s+</g, '><');
    const tokens = s.split(/(<[^>]+>)/g).filter(Boolean);
    let indent = 0;
    const lines: string[] = [];
    for (const tok of tokens) {
      if (tok.startsWith('</')) {
        indent = Math.max(0, indent - 1);
        lines.push(`${'  '.repeat(indent)}${tok}`);
      } else if (tok.startsWith('<?') || tok.startsWith('<!') || tok.endsWith('/>')) {
        lines.push(`${'  '.repeat(indent)}${tok}`);
      } else if (tok.startsWith('<')) {
        lines.push(`${'  '.repeat(indent)}${tok}`);
        indent++;
      } else {
        const trimmed = tok.trim();
        if (trimmed) lines.push(`${'  '.repeat(indent)}${trimmed}`);
      }
    }
    return lines.join('\n');
  }

  function unescapeOneLayer(raw: string): { text: string; changed: boolean } {
    const next = raw
      .replace(/\\u([0-9a-fA-F]{4})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
      .replace(/\\r\\n/g, '\r\n')
      .replace(/\\n/g, '\n')
      .replace(/\\r/g, '\r')
      .replace(/\\t/g, '\t')
      .replace(/\\"/g, '"')
      .replace(/\\'/g, "'")
      .replace(/\\\//g, '/')
      .replace(/\\\\/g, '\\');
    return { text: next, changed: next !== raw };
  }

  function deepExpandJson(node: unknown, depth: number, stats: { count: number; maxLayer: number }): unknown {
    if (depth >= DEEP_MAX_DEPTH) return node;
    if (typeof node === 'string') {
      const inner = parseJsonContainer(node);
      if (inner !== null) {
        stats.count++;
        stats.maxLayer = Math.max(stats.maxLayer, depth + 1);
        return deepExpandJson(inner, depth + 1, stats);
      }
      return node;
    }
    if (Array.isArray(node)) {
      return node.map((item) => deepExpandJson(item, depth, stats));
    }
    if (node && typeof node === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        out[k] = deepExpandJson(v, depth, stats);
      }
      return out;
    }
    return node;
  }

  function toHexDump(raw: string): { text: string; clipped: boolean } {
    const bytes = new TextEncoder().encode(raw);
    const clipped = bytes.length > HEX_PREVIEW_MAX;
    const view = clipped ? bytes.subarray(0, HEX_PREVIEW_MAX) : bytes;
    const lines: string[] = [];
    for (let off = 0; off < view.length; off += 16) {
      const end = Math.min(view.length, off + 16);
      let hex = '';
      let ascii = '';
      for (let i = 0; i < 16; i++) {
        const sep = i === 7 ? '  ' : i < 15 ? ' ' : '';
        if (off + i < end) {
          const b = view[off + i];
          hex += b.toString(16).padStart(2, '0').toUpperCase() + sep;
          ascii += b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : '.';
        } else {
          hex += '  ' + sep;
        }
      }
      lines.push(`${off.toString(16).padStart(8, '0').toUpperCase()}  ${hex} |${ascii}|`);
    }
    return { text: lines.join('\n'), clipped };
  }

  function fmtByteSize(n: number): string {
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  }

  $effect(() => {
    if (open) {
      workingText = value;
      draftText = value;
      activeFormat = format;
      wrap = loadWrapPref();
      pretty = true;
      unescapeCount = 0;
      deepExpanded = false;
      findOpen = false;
      findQuery = '';
      findIdx = 0;
      customW = null;
      customH = null;
    }
  });

  const detectedFormat = $derived<ResolvedFormat>(
    parseJsonContainer(workingText) !== null
      ? 'json'
      : looksLikeXml(workingText)
        ? 'xml'
        : 'text',
  );
  const resolvedFormat = $derived<ResolvedFormat>(
    activeFormat === 'auto' ? detectedFormat : activeFormat,
  );

  const hexDump = $derived(resolvedFormat === 'hex' ? toHexDump(workingText) : null);

  const displayText = $derived.by(() => {
    if (resolvedFormat === 'hex') return hexDump?.text ?? '';
    if (resolvedFormat === 'json' && pretty) {
      const parsed = parseJsonContainer(workingText);
      if (parsed !== null) {
        try {
          return JSON.stringify(parsed, null, 2);
        } catch {
          return workingText;
        }
      }
    }
    if (resolvedFormat === 'xml' && pretty && looksLikeXml(workingText)) {
      return formatXmlPretty(workingText);
    }
    return workingText;
  });

  const jsonValidState = $derived.by<'none' | 'valid' | 'invalid'>(() => {
    const src = editable ? draftText : workingText;
    const trimmed = src.trim();
    if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) return 'none';
    try {
      JSON.parse(trimmed);
      return 'valid';
    } catch {
      return 'invalid';
    }
  });

  const byteCount = $derived(new TextEncoder().encode(editable ? draftText : value).length);
  const isDirty = $derived(editable && draftText !== value);
  const headerTitle = $derived(isKey ? t('df.kv_key_prefix', { name: title }) : title || t('df.kv_viewer_aria'));

  // Inline find segmentation (XSS-safe, zero {@html})
  interface TextSeg {
    text: string;
    match: boolean;
    matchIndex: number;
  }

  const findResult = $derived.by<{ segs: TextSeg[]; total: number }>(() => {
    const src = displayText;
    const q = findQuery;
    if (!findOpen || !q) return { segs: [{ text: src, match: false, matchIndex: -1 }], total: 0 };
    const hay = findCaseSensitive ? src : src.toLowerCase();
    const needle = findCaseSensitive ? q : q.toLowerCase();
    const segs: TextSeg[] = [];
    let pos = 0;
    let total = 0;
    while (pos < hay.length && total < 2000) {
      const hit = hay.indexOf(needle, pos);
      if (hit < 0) break;
      if (hit > pos) segs.push({ text: src.slice(pos, hit), match: false, matchIndex: -1 });
      segs.push({ text: src.slice(hit, hit + q.length), match: true, matchIndex: total });
      total++;
      pos = hit + q.length;
    }
    if (pos < src.length) segs.push({ text: src.slice(pos), match: false, matchIndex: -1 });
    return { segs, total };
  });

  const clampedFindIdx = $derived(
    findResult.total > 0 ? ((findIdx % findResult.total) + findResult.total) % findResult.total : 0,
  );

  function stepFind(delta: number): void {
    if (findResult.total <= 0) return;
    findIdx = (clampedFindIdx + delta + findResult.total) % findResult.total;
  }

  function handleUnescape(): void {
    const res = unescapeOneLayer(workingText);
    if (!res.changed) {
      toast(t('df.kv_no_escape'));
      return;
    }
    workingText = res.text;
    unescapeCount++;
    toast(t('df.kv_unesc_count', { n: unescapeCount }));
  }

  function handleDeepExpand(): void {
    const parsed = parseJsonContainer(workingText);
    if (parsed === null) {
      toast(t('df.kv_json_deep_none'));
      return;
    }
    const stats = { count: 0, maxLayer: 0 };
    const expanded = deepExpandJson(parsed, 0, stats);
    if (stats.count === 0) {
      toast(t('df.kv_json_deep_none'));
      return;
    }
    workingText = JSON.stringify(expanded, null, 2);
    activeFormat = 'json';
    pretty = true;
    deepExpanded = true;
    toast(t('df.kv_json_deep_ok', { count: stats.count, layers: stats.maxLayer }));
  }

  function handleResetRaw(): void {
    workingText = value;
    unescapeCount = 0;
    deepExpanded = false;
    activeFormat = format;
  }

  function toggleWrap(): void {
    wrap = !wrap;
    saveWrapPref(wrap);
  }

  function handleApply(): void {
    if (!editable) return;
    onApply?.(draftText);
    open = false;
    onClose?.();
  }

  function onOverlayKeyDown(ev: KeyboardEvent): void {
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'f' && !editable) {
      ev.preventDefault();
      ev.stopPropagation();
      findOpen = true;
      queueMicrotask(() => findInputEl?.focus());
      return;
    }
    if (ev.key === 'F3' && findOpen && findQuery) {
      ev.preventDefault();
      ev.stopPropagation();
      stepFind(ev.shiftKey ? -1 : 1);
    }
  }

  let cleanupResize: (() => void) | null = null;

  onDestroy(() => {
    cleanupResize?.();
  });

  function startResize(axis: 'w' | 'h' | 'se', ev: PointerEvent): void {
    ev.preventDefault();
    cleanupResize?.();
    const target = ev.currentTarget as HTMLElement | null;
    const shell = target?.closest<HTMLElement>('.qm-modal-shell');
    const rect = shell?.getBoundingClientRect();
    dragState = {
      axis,
      startX: ev.clientX,
      startY: ev.clientY,
      startW: rect?.width ?? 760,
      startH: rect?.height ?? 520,
    };
    const onMove = (me: PointerEvent): void => {
      if (!dragState) return;
      const dx = me.clientX - dragState.startX;
      const dy = me.clientY - dragState.startY;
      const maxW = Math.max(MIN_W, window.innerWidth - 32);
      const maxH = Math.max(MIN_H, window.innerHeight - 32);
      if (dragState.axis === 'w' || dragState.axis === 'se') {
        customW = Math.max(MIN_W, Math.min(maxW, Math.round(dragState.startW + dx)));
      }
      if (dragState.axis === 'h' || dragState.axis === 'se') {
        customH = Math.max(MIN_H, Math.min(maxH, Math.round(dragState.startH + dy)));
      }
    };
    const onUp = (): void => {
      dragState = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      cleanupResize = null;
    };
    cleanupResize = onUp;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  function resetSize(): void {
    customW = null;
    customH = null;
  }

  const formatTabs: Array<{ id: KvFormat; label: string }> = [
    { id: 'auto', label: 'Auto' },
    { id: 'text', label: 'Text' },
    { id: 'json', label: 'JSON' },
    { id: 'xml', label: 'XML' },
    { id: 'hex', label: 'Hex' },
  ];
</script>

<ModalShell
  bind:open
  tier="rich"
  id="qkvOverlay"
  class="qm-kv-modal"
  {testId}
  title={headerTitle}
  ariaLabel={t('df.kv_viewer_aria')}
  dirty={isDirty}
  width={customW ? `${customW}px` : 'min(820px, calc(100vw - 40px))'}
  height={customH ? `${customH}px` : 'min(560px, calc(100vh - 56px))'}
  onClose={() => onClose?.()}
>
  {#snippet headerExtra()}
    {#if !editable}
      <button
        type="button"
        class="qm-modal-icon-btn"
        data-tip={t('common.find_placeholder')}
        aria-label={t('common.find_placeholder')}
        data-testid={`${testId}-find-toggle`}
        onclick={() => {
          findOpen = !findOpen;
          if (findOpen) queueMicrotask(() => findInputEl?.focus());
        }}
      >
        <Icon name="ui_search" size={14} />
      </button>
    {/if}
    <button
      type="button"
      class="qm-modal-icon-btn"
      data-tip={t('df.kv_copy_view')}
      aria-label={t('df.kv_copy_view')}
      data-testid={`${testId}-copy`}
      onclick={() => copyText(editable ? draftText : displayText)}
    >
      <Icon name="ic_action_copy" size={14} />
    </button>
  {/snippet}

  <div class="qm-kv-toolbar" role="toolbar" aria-label={t('df.kv_fmt_tip')}>
    {#if !editable}
      <div class="qm-kv-seg" role="tablist">
        {#each formatTabs as tab (tab.id)}
          <button
            type="button"
            role="tab"
            class="qm-kv-tab"
            class:is-on={activeFormat === tab.id}
            aria-selected={activeFormat === tab.id}
            data-testid={`${testId}-fmt-${tab.id}`}
            onclick={() => (activeFormat = tab.id)}
          >
            {tab.label}
          </button>
        {/each}
      </div>
      {#if resolvedFormat === 'json' || resolvedFormat === 'xml'}
        <button
          type="button"
          class="qm-kv-tool-btn"
          class:is-on={pretty}
          data-tip={t('df.kv_fmt_toggle')}
          onclick={() => (pretty = !pretty)}
        >
          {t('df.kv_fmt_toggle')}
        </button>
      {/if}
      <button
        type="button"
        class="qm-kv-tool-btn"
        data-tip={t('df.kv_unesc_tip')}
        onclick={handleUnescape}
      >
        {t('df.kv_unesc_short')}
      </button>
      <button
        type="button"
        class="qm-kv-tool-btn"
        data-tip={t('df.kv_deep_fmt_tip')}
        onclick={handleDeepExpand}
      >
        {t('df.kv_deep_short')}
      </button>
      {#if unescapeCount > 0 || deepExpanded}
        <button
          type="button"
          class="qm-kv-tool-btn"
          onclick={handleResetRaw}
        >
          {t('df.kv_reset_raw')}
        </button>
      {/if}
    {/if}
    <span class="qm-kv-tb-spacer"></span>
    <button
      type="button"
      class="qm-kv-tool-btn"
      class:is-on={wrap}
      data-tip={t('df.kv_auto_wrap')}
      aria-pressed={wrap}
      onclick={toggleWrap}
    >
      <Icon name="ic_action_word_wrap" size={13} />
      {t('df.kv_auto_wrap')}
    </button>
  </div>

  {#if findOpen && !editable}
    <div class="qm-kv-find" data-testid={`${testId}-find-bar`}>
      <input
        bind:this={findInputEl}
        bind:value={findQuery}
        type="text"
        class="qm-kv-find-inp"
        placeholder={t('common.find_placeholder')}
        onkeydown={(ev) => {
          if (ev.key === 'Enter') {
            ev.preventDefault();
            stepFind(ev.shiftKey ? -1 : 1);
          } else if (ev.key === 'Escape') {
            ev.preventDefault();
            ev.stopPropagation();
            findOpen = false;
          }
        }}
      />
      <span class="qm-kv-find-cnt">
        {#if findQuery}
          {findResult.total > 0 ? `${clampedFindIdx + 1}/${findResult.total}` : t('common.no_results')}
        {/if}
      </span>
      <button
        type="button"
        class="qm-kv-tool-btn"
        class:is-on={findCaseSensitive}
        data-tip={t('common.case_sensitive')}
        aria-label={t('common.case_sensitive')}
        onclick={() => (findCaseSensitive = !findCaseSensitive)}
      >
        Aa
      </button>
      <button
        type="button"
        class="qm-kv-tool-btn"
        data-tip={t('common.prev_match')}
        aria-label={t('common.prev_match')}
        disabled={findResult.total === 0}
        onclick={() => stepFind(-1)}
      >
        ↑
      </button>
      <button
        type="button"
        class="qm-kv-tool-btn"
        data-tip={t('common.next_match')}
        aria-label={t('common.next_match')}
        disabled={findResult.total === 0}
        onclick={() => stepFind(1)}
      >
        ↓
      </button>
    </div>
  {/if}

  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="qm-kv-content" onkeydown={onOverlayKeyDown}>
    {#if editable}
      <textarea
        bind:value={draftText}
        class="qm-kv-textarea"
        class:is-wrap={wrap}
        spellcheck="false"
        data-testid={`${testId}-textarea`}
      ></textarea>
    {:else if !displayText}
      <div class="qm-kv-empty">{t('df.kv_empty')}</div>
    {:else}
      <pre class="qm-kv-pre" class:is-wrap={wrap} data-testid={`${testId}-content`}>{#each findResult.segs as seg, i (i)}{#if seg.match}<mark class="qm-kv-mark" class:is-cur={seg.matchIndex === clampedFindIdx}>{seg.text}</mark>{:else}{seg.text}{/if}{/each}</pre>
    {/if}
  </div>

  <div class="qm-kv-meta">
    <span>{fmtByteSize(byteCount)}</span>
    {#if hexDump?.clipped}
      <span class="qm-kv-badge-warn">{t('df.kv_large_clip', { shown: Math.floor(HEX_PREVIEW_MAX / 1024) })}</span>
    {/if}
    {#if jsonValidState === 'valid'}
      <span class="qm-kv-badge-ok">{t('df.kv_json_valid')}</span>
    {:else if jsonValidState === 'invalid' && resolvedFormat === 'json'}
      <span class="qm-kv-badge-err">JSON</span>
    {/if}
    {#if meta}
      <span>{meta}</span>
    {/if}
  </div>

  {#snippet footer()}
    {#if editable}
      <button type="button" class="qm-btn" onclick={() => { open = false; onClose?.(); }}>
        {t('common.cancel')}
      </button>
      <button
        type="button"
        class="qm-btn qm-btn-primary"
        data-testid={`${testId}-apply`}
        onclick={handleApply}
      >
        {t('common.apply')}
      </button>
    {:else}
      <button type="button" class="qm-btn" onclick={() => { open = false; onClose?.(); }}>
        {t('common.close')}
      </button>
    {/if}
  {/snippet}

  <div
    class="qm-kv-resize-w"
    role="separator"
    aria-orientation="vertical"
    data-tip={t('df.kv_resize_w_tip')}
    onpointerdown={(ev) => startResize('w', ev)}
    ondblclick={resetSize}
  ></div>
  <div
    class="qm-kv-resize-h"
    role="separator"
    aria-orientation="horizontal"
    data-tip={t('df.kv_resize_h_tip')}
    onpointerdown={(ev) => startResize('h', ev)}
    ondblclick={resetSize}
  ></div>
  <div
    class="qm-kv-resize-se"
    role="presentation"
    data-tip={t('df.kv_resize_se_tip')}
    onpointerdown={(ev) => startResize('se', ev)}
    ondblclick={resetSize}
  ></div>
</ModalShell>
