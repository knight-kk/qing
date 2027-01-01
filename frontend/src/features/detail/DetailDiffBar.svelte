<script lang="ts">
  // Rewrite / Breakpoint Response Diff Bar (M1-Parity #21 — Lazy-Loaded)
  // Switches between Actual / Original / Draft / Line Diff with lazy snapshot
  // fetching and download fallback. Pure line diff renderer (zero {@html}).
  import { sanitizeDownloadFilename, type FlowDetail } from '../../lib/flow-detail';
  import { t } from '../../lib/i18n.svelte';
  import Icon from '../../lib/ui/Icon.svelte';
  import { toastError } from '../../lib/ui/toast';
  import { fetchDecodedBody, fetchFullFlowDetail, streamSaveBody } from '../workbench/detail-api';

  interface Props {
    flow: FlowDetail;
    actualText: string;
    activeMode?: 'actual' | 'orig' | 'draft' | 'diff';
    onModeChange?: (mode: 'actual' | 'orig' | 'draft' | 'diff', text?: string) => void;
  }

  let {
    flow,
    actualText,
    activeMode = $bindable('actual'),
    onModeChange,
  }: Props = $props();

  let origText = $state<string | null>(null);
  let draftText = $state<string | null>(null);
  let loading = $state(false);
  let errorMsg = $state('');

  let hasOrig = $derived(Boolean(flow.hasRespOrig || flow.respOrig));
  let hasDraft = $derived(Boolean(flow.hasRespDraft || flow.respDraft || flow.breakpointDraftDirty));

  async function ensureSnapshot(which: 'orig' | 'draft'): Promise<string> {
    if (which === 'orig' && origText !== null) return origText;
    if (which === 'draft' && draftText !== null) return draftText;
    loading = true;
    errorMsg = '';
    try {
      const snap = which === 'orig' ? flow.respOrig : flow.respDraft;
      if (snap?.body !== undefined) {
        if (which === 'orig') origText = snap.body;
        else draftText = snap.body;
        return snap.body;
      }
      try {
        const res = await fetchDecodedBody(flow.id, which, 512 * 1024);
        if (which === 'orig') origText = res.text;
        else draftText = res.text;
        return res.text;
      } catch {
        const full = await fetchFullFlowDetail(flow.id);
        const body = (which === 'orig' ? full.respOrig?.body : full.respDraft?.body) ?? '';
        if (which === 'orig') origText = body;
        else draftText = body;
        return body;
      }
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : String(err);
      return '';
    } finally {
      loading = false;
    }
  }

  async function selectMode(mode: 'actual' | 'orig' | 'draft' | 'diff'): Promise<void> {
    activeMode = mode;
    if (mode === 'orig') {
      const txt = await ensureSnapshot('orig');
      onModeChange?.(mode, txt);
    } else if (mode === 'draft') {
      const txt = await ensureSnapshot('draft');
      onModeChange?.(mode, txt);
    } else if (mode === 'diff') {
      if (hasOrig) await ensureSnapshot('orig');
      else if (hasDraft) await ensureSnapshot('draft');
      onModeChange?.(mode);
    } else {
      onModeChange?.(mode, actualText);
    }
  }

  interface DiffLine {
    kind: 'eq' | 'add' | 'del';
    text: string;
  }

  function computeLineDiff(before: string, after: string): DiffLine[] {
    const a = before.split('\n').slice(0, 600);
    const b = after.split('\n').slice(0, 600);
    const n = a.length;
    const m = b.length;
    // Compact LCS table bounded to 600x600 for responsiveness
    if (n * m > 180_000) {
      const out: DiffLine[] = [];
      const maxLen = Math.max(n, m);
      for (let i = 0; i < maxLen; i++) {
        if (a[i] === b[i]) {
          if (a[i] !== undefined) out.push({ kind: 'eq', text: a[i] });
        } else {
          if (a[i] !== undefined) out.push({ kind: 'del', text: a[i] });
          if (b[i] !== undefined) out.push({ kind: 'add', text: b[i] });
        }
      }
      return out;
    }
    const dp: Int32Array[] = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i][j] = a[i] === b[j] ? 1 + dp[i + 1][j + 1] : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    const out: DiffLine[] = [];
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (a[i] === b[j]) {
        out.push({ kind: 'eq', text: a[i] });
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        out.push({ kind: 'del', text: a[i++] });
      } else {
        out.push({ kind: 'add', text: b[j++] });
      }
    }
    while (i < n) out.push({ kind: 'del', text: a[i++] });
    while (j < m) out.push({ kind: 'add', text: b[j++] });
    return out;
  }

  let diffBase = $derived(hasOrig ? (origText ?? '') : (draftText ?? ''));
  let diffLines = $derived(activeMode === 'diff' ? computeLineDiff(diffBase, actualText) : []);

  async function downloadSnapshot(which: 'orig' | 'draft'): Promise<void> {
    try {
      const name = sanitizeDownloadFilename(`${flow.host || 'resp'}-${flow.id}-${which}.bin`, 'bin');
      await streamSaveBody(flow.id, which, name, { decoded: false });
    } catch (err) {
      toastError(err);
    }
  }
</script>

{#if hasOrig || hasDraft}
  <div class="ddb" data-testid="detail-diff-bar">
    <div class="ddb-bar">
      <button type="button" class="ddb-btn" class:ddb-on={activeMode === 'actual'} onclick={() => void selectMode('actual')}>
        Actual
      </button>
      {#if hasOrig}
        <button type="button" class="ddb-btn" class:ddb-on={activeMode === 'orig'} onclick={() => void selectMode('orig')}>
          {t('be.batch_orig')}
        </button>
      {/if}
      {#if hasDraft}
        <button type="button" class="ddb-btn" class:ddb-on={activeMode === 'draft'} onclick={() => void selectMode('draft')}>
          Draft
        </button>
      {/if}
      <button type="button" class="ddb-btn" class:ddb-on={activeMode === 'diff'} onclick={() => void selectMode('diff')}>
        Diff
      </button>

      <div class="ddb-right">
        {#if hasOrig}
          <button type="button" class="ddb-mini" data-tip={t('be.download_orig')} onclick={() => void downloadSnapshot('orig')}>
            <Icon name="ic_action_download" />
          </button>
        {/if}
      </div>
    </div>

    {#if loading}
      <div class="ddb-msg">{t('fl.loading')}</div>
    {:else if errorMsg}
      <div class="ddb-err">{errorMsg}</div>
    {:else if activeMode === 'diff'}
      <div class="ddb-diff wb-mono" data-testid="detail-diff-lines">
        {#each diffLines as line, idx (idx)}
          <div class={`ddb-line ddb-${line.kind}`}>
            <span class="ddb-sig">{line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '}</span>
            <span class="ddb-txt">{line.text}</span>
          </div>
        {/each}
      </div>
    {/if}
  </div>
{/if}

<style>
  .ddb {
    flex-shrink: 0;
    border-bottom: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container-low);
  }

  .ddb-bar {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 4px 8px;
  }

  .ddb-btn {
    height: 22px;
    padding: 0 8px;
    border: 1px solid var(--wb-outline-variant);
    border-radius: var(--wb-r-xs);
    background: var(--wb-surface-container-lowest);
    color: var(--wb-on-surface-variant);
    font-size: 11px;
    font-weight: 500;
    cursor: pointer;
  }

  .ddb-on {
    background: var(--wb-primary-container);
    color: var(--wb-on-primary-container);
    border-color: color-mix(in srgb, var(--wb-primary) 35%, transparent);
    font-weight: 600;
  }

  .ddb-right {
    margin-left: auto;
    display: inline-flex;
    gap: 4px;
  }

  .ddb-mini {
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

  .ddb-mini :global(svg) {
    width: 12px;
    height: 12px;
  }

  .ddb-msg,
  .ddb-err {
    padding: 4px 10px;
    font-size: 11px;
  }

  .ddb-err {
    color: var(--wb-error);
    background: var(--wb-error-container);
  }

  .ddb-diff {
    max-height: 220px;
    overflow: auto;
    border-top: 1px solid var(--wb-outline-variant);
    font-size: 11px;
    line-height: 1.45;
  }

  .ddb-line {
    display: flex;
    padding: 0 8px;
    white-space: pre-wrap;
    word-break: break-all;
  }

  .ddb-sig {
    width: 14px;
    flex-shrink: 0;
    opacity: 0.7;
  }

  .ddb-add {
    background: color-mix(in srgb, var(--wb-success) 14%, transparent);
    color: var(--wb-on-surface);
  }

  .ddb-del {
    background: color-mix(in srgb, var(--wb-error) 14%, transparent);
    color: var(--wb-on-surface);
  }
</style>
