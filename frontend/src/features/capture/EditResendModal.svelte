<script lang="ts">
  import { getJSON, postJSON } from '../../lib/api/http';
  import { flowURL, type FlowSummary } from '../../lib/flow-filter';
  import { t } from '../../lib/i18n.svelte';
  import Icon from '../../lib/ui/Icon.svelte';
  import ModalShell from '../../lib/ui/ModalShell.svelte';
  import Qsel, { type QselOption } from '../../lib/ui/Qsel.svelte';
  import { toast, toastError } from '../../lib/ui/toast';

  function decodeUtf8Strict(bytes: Uint8Array): string | null {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      return null;
    }
  }

  interface Props {
    open?: boolean;
    flow: FlowSummary | null;
    blank?: boolean;
    onSent?: (newFlowId?: string) => void;
  }

  let { open = $bindable(false), flow, blank = false, onSent }: Props = $props();

  const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] as const;
  const methodOptions: QselOption[] = METHODS.map((m) => ({ value: m, text: m }));

  let method = $state('GET');
  let url = $state('https://');
  let headersText = $state('');
  let bodyText = $state('');
  let rawB64 = $state('');
  let binary = $state(false);
  let bodyEdited = $state(false);
  let truncated = $state(false);
  let baseSnapshot = $state('');
  let busy = $state(false);
  let loading = $state(false);

  function headersToText(headers: FlowSummary['reqHeaders']): string {
    if (!headers || headers.length === 0) return '';
    return headers
      .filter((h) => h && h.length >= 2)
      .map((h) => `${h[0]}: ${h[1]}`)
      .join('\n');
  }

  function textToHeaders(txt: string): Array<[string, string]> {
    const out: Array<[string, string]> = [];
    for (const raw of txt.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) continue;
      const idx = line.indexOf(':');
      if (idx <= 0) continue;
      const k = line.slice(0, idx).trim();
      const v = line.slice(idx + 1).trim();
      if (k) out.push([k, v]);
    }
    return out;
  }

  function b64ToBytes(b64: string): Uint8Array {
    try {
      const bin = atob(b64);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    } catch {
      return new Uint8Array(0);
    }
  }

  function snapshot(): string {
    return JSON.stringify({ method, url, headersText, bodyText });
  }

  let isDirty = $derived(Boolean(open && baseSnapshot && snapshot() !== baseSnapshot));

  function populateFromFlow(f: FlowSummary): void {
    const b64 = f.reqBodyRaw || f.reqBodyBase64 || '';
    let bTxt = f.reqBody || '';
    let isBin = false;
    if (b64) {
      const txt = decodeUtf8Strict(b64ToBytes(b64));
      if (txt === null) {
        isBin = true;
        bTxt = '';
      } else {
        bTxt = txt;
      }
    }
    rawB64 = b64;
    binary = isBin;
    bodyEdited = false;
    truncated = Boolean(f.reqTruncated);
    method = (f.method || 'GET').toUpperCase();
    url = flowURL(f) || f.url || '';
    headersText = headersToText(f.reqHeaders);
    bodyText = bTxt;
    baseSnapshot = snapshot();
  }

  $effect(() => {
    if (!open) {
      baseSnapshot = '';
      return;
    }
    if (blank || !flow) {
      rawB64 = '';
      binary = false;
      bodyEdited = false;
      truncated = false;
      method = 'GET';
      url = 'https://';
      headersText = '';
      bodyText = '';
      baseSnapshot = snapshot();
      return;
    }
    populateFromFlow(flow);
    if (!flow.reqHeaders && flow.id && !flow.id.startsWith('url:')) {
      loading = true;
      void getJSON<FlowSummary>(`/api/flow/${encodeURIComponent(flow.id)}`, { cache: 'no-store' })
        .then((full) => {
          if (open && full) populateFromFlow(full);
        })
        .catch(() => {
          /* keep summary fallback */
        })
        .finally(() => {
          loading = false;
        });
    }
  });

  async function handleSend(): Promise<void> {
    if (busy) return;
    const cleanUrl = url.trim();
    if (!/^https?:\/\//i.test(cleanUrl)) {
      toast(t('fa.url_scheme_invalid'));
      return;
    }
    const spec: {
      method: string;
      url: string;
      headers: Array<[string, string]>;
      body?: string;
      bodyBase64?: string;
    } = {
      method: method.trim() || 'GET',
      url: cleanUrl,
      headers: textToHeaders(headersText),
    };
    if (binary) {
      spec.bodyBase64 = rawB64;
    } else if (rawB64 && !bodyEdited) {
      spec.bodyBase64 = rawB64;
    } else if (bodyText) {
      spec.body = bodyText;
    }

    busy = true;
    try {
      const res = await postJSON<{ ok?: boolean; error?: string; flow?: { id?: string } }>(
        '/api/replay',
        { spec },
      );
      if (res?.ok === false) {
        toast(t('fa.resend_failed_msg', { msg: res.error || t('fa.unknown_error') }));
        return;
      }
      baseSnapshot = snapshot();
      open = false;
      toast(t('fa.resent_one_id', { idPart: '' }));
      onSent?.(res?.flow?.id ? String(res.flow.id) : undefined);
    } catch (err) {
      toastError(
        t('fa.resend_failed_msg', { msg: err instanceof Error ? err.message : String(err) }),
        err,
      );
    } finally {
      busy = false;
    }
  }

  function handleKeyDown(ev: KeyboardEvent): void {
    if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) {
      ev.preventDefault();
      void handleSend();
    }
  }
</script>

<ModalShell
  bind:open
  id="rpdDlg"
  testId="edit-resend-modal"
  tier="rich"
  title={t('htmlui.edit_replay')}
  width="min(740px, calc(100vw - 36px))"
  maxHeight="min(86vh, 760px)"
  dirty={isDirty}
  initialFocus="[data-testid='rpd-url-input']"
>
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="rpd-form" onkeydown={handleKeyDown}>
    <div class="rpd-top-row">
      <div class="rpd-method-sel">
        <Qsel
          options={methodOptions}
          value={method}
          selectTestid="rpd-method-select"
          ariaLabel={t('fl.find_method')}
          onchange={(v) => (method = v)}
        />
      </div>
      <input
        type="text"
        class="rpd-url-input wb-mono"
        data-testid="rpd-url-input"
        placeholder={t('re2.url_ph')}
        aria-label={t('htmlui.full_url')}
        bind:value={url}
      />
    </div>

    <div class="rpd-section">
      <div class="rpd-lbl">{t('htmlui.html_rpd_hdr_hint').replace(/<[^>]+>/g, '')}</div>
      <textarea
        class="rpd-ta rpd-ta-hdr wb-mono"
        data-testid="rpd-headers-input"
        rows="5"
        bind:value={headersText}
        aria-label={t('re2.tab_headers')}
      ></textarea>
    </div>

    <div class="rpd-section">
      <div class="rpd-lbl-row">
        <span class="rpd-lbl">
          {binary
            ? t('fa.req_body_bin_lbl', { n: b64ToBytes(rawB64).length })
            : t('fa.req_body_text_lbl')}
        </span>
        {#if loading}
          <span class="rpd-loading">{t('fl.loading')}</span>
        {/if}
      </div>
      <textarea
        class="rpd-ta rpd-ta-body wb-mono"
        data-testid="rpd-body-input"
        rows="7"
        disabled={binary}
        placeholder={binary ? t('fa.bin_body_ph') : t('fa.no_req_body')}
        bind:value={bodyText}
        oninput={() => (bodyEdited = true)}
        aria-label={t('re2.tab_body')}
      ></textarea>
    </div>

    {#if truncated}
      <div class="rpd-warn" role="alert">
        <Icon name="ic_warning" size={14} />
        <span>{t('fa.req_body_truncated_warn')}</span>
      </div>
    {/if}
  </div>

  {#snippet footer()}
    <button
      type="button"
      class="rpd-btn"
      data-testid="rpd-cancel"
      onclick={() => (open = false)}
    >
      {t('common.cancel')}
    </button>
    <button
      type="button"
      class="rpd-btn rpd-btn-primary"
      data-testid="rpd-send"
      disabled={busy}
      onclick={() => void handleSend()}
    >
      {busy ? t('fa.sending') : t('fa.send')}
    </button>
  {/snippet}
</ModalShell>

<style>
  .rpd-form {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .rpd-top-row {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .rpd-method-sel {
    width: 112px;
    flex-shrink: 0;
  }

  .rpd-url-input {
    flex: 1 1 auto;
    min-width: 0;
    height: 30px;
    padding: 0 10px;
    border-radius: var(--wb-r-sm);
    border: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container-lowest);
    color: var(--wb-on-surface);
    font-size: var(--wb-fs-xs);
    outline: none;
  }

  .rpd-url-input:focus {
    border-color: var(--wb-primary);
    box-shadow: 0 0 0 2px var(--wb-focus-ring);
  }

  .rpd-section {
    display: flex;
    flex-direction: column;
    gap: 5px;
  }

  .rpd-lbl-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .rpd-lbl {
    font-size: var(--wb-fs-xs);
    color: var(--wb-on-surface-variant);
  }

  .rpd-loading {
    font-size: var(--wb-fs-xs);
    color: var(--wb-primary);
  }

  .rpd-ta {
    width: 100%;
    padding: 8px 10px;
    border-radius: var(--wb-r-sm);
    border: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container-lowest);
    color: var(--wb-on-surface);
    font-size: var(--wb-fs-xs);
    line-height: 1.5;
    resize: vertical;
    box-sizing: border-box;
    outline: none;
  }

  .rpd-ta:focus {
    border-color: var(--wb-primary);
    box-shadow: 0 0 0 2px var(--wb-focus-ring);
  }

  .rpd-ta:disabled {
    background: var(--wb-surface-container);
    color: var(--wb-on-surface-variant);
    cursor: not-allowed;
  }

  .rpd-warn {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 6px 10px;
    border-radius: var(--wb-r-sm);
    background: var(--wb-warning-container);
    color: var(--wb-warning);
    font-size: var(--wb-fs-xs);
  }

  .rpd-btn {
    height: 30px;
    padding: 0 12px;
    border-radius: var(--wb-r-sm);
    border: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container);
    color: var(--wb-on-surface);
    font-size: var(--wb-fs-xs);
    font-weight: 500;
    cursor: pointer;
  }

  .rpd-btn:hover:not(:disabled) {
    background: var(--wb-surface-container-high);
  }

  .rpd-btn-primary {
    background: var(--wb-primary);
    color: var(--wb-on-primary);
    border-color: var(--wb-primary);
  }

  .rpd-btn-primary:hover:not(:disabled) {
    background: var(--wb-accent-hover, var(--wb-primary));
    border-color: var(--wb-accent-hover, var(--wb-primary));
  }
</style>
