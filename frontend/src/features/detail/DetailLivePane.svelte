<script lang="ts">
  // Real-time streaming protocol pane for WebSocket, SSE, and TCP (M1-Parity #21).
  // Connects via detail-live.ts (`/api/flow/{id}/live` WS with GET polling fallback).
  import { t } from '../../lib/i18n.svelte';
  import { copyText } from '../../lib/ui/clipboard';
  import Icon from '../../lib/ui/Icon.svelte';
  import { toast, toastError } from '../../lib/ui/toast';
  import { formatBytes } from '../workbench/format';
  import {
    actWsHold,
    describeWsCloseCode,
    fetchWsMessageFull,
    isHeartbeatMessage,
    sendWsFrame,
    subscribeFlowLive,
    updateWsHoldRule,
    type LiveStreamKind,
    type SseEvent,
    type SseSnapshot,
    type TcpChunk,
    type TcpSnapshot,
    type WsHoldView,
    type WsMessage,
    type WsSnapshot,
    type WsState,
  } from './detail-live';

  interface Props {
    flowId: string;
    kind: LiveStreamKind;
  }

  let { flowId, kind }: Props = $props();

  let wsMessages = $state<WsMessage[]>([]);
  let wsHolds = $state<WsHoldView[]>([]);
  let wsState = $state<WsState | null>(null);
  let wsOpen = $state(true);
  let wsViewMode = $state<'table' | 'chat'>('table');
  let wsDirFilter = $state<'all' | 'up' | 'down'>('all');
  let wsTypeFilter = $state<'all' | 'text' | 'binary' | 'close'>('all');
  let wsShowHeartbeat = $state(false);
  let wsQuery = $state('');
  let selectedWsSeq = $state<number | null>(null);
  let wsFullTextMap = $state<Record<number, string>>({});
  let wsSendOpen = $state(false);
  let wsSendDir = $state<'up' | 'down'>('up');
  let wsSendKind = $state<'text' | 'binary'>('text');
  let wsSendBody = $state('');
  let wsSending = $state(false);
  let wsHoldMenuOpen = $state(false);
  let wsModifyHoldId = $state<string | null>(null);
  let wsModifyDraft = $state('');

  let sseEvents = $state<SseEvent[]>([]);
  let sseOpen = $state(true);
  let sseDropped = $state(0);
  let sseRawMode = $state(false);
  let sseQuery = $state('');

  let tcpChunks = $state<TcpChunk[]>([]);
  let tcpOpen = $state(true);
  let tcpProto = $state('');
  let tcpDropped = $state(0);
  let tcpHexMode = $state(false);

  $effect(() => {
    const id = flowId;
    const k = kind;
    wsMessages = [];
    wsHolds = [];
    wsState = null;
    wsOpen = true;
    selectedWsSeq = null;
    wsFullTextMap = {};
    sseEvents = [];
    sseOpen = true;
    sseDropped = 0;
    tcpChunks = [];
    tcpOpen = true;
    tcpProto = '';
    tcpDropped = 0;

    const sub = subscribeFlowLive(id, k, {
      onData: (snap) => {
        if (snap.kind === 'ws') {
          const ws = snap as WsSnapshot;
          wsMessages = Array.isArray(ws.messages) ? ws.messages : [];
          wsHolds = Array.isArray(ws.holds) ? ws.holds : [];
          wsState = ws.state ?? null;
          wsOpen = Boolean(ws.open);
        } else if (snap.kind === 'sse') {
          const sse = snap as SseSnapshot;
          sseEvents = Array.isArray(sse.events) ? sse.events : [];
          sseOpen = Boolean(sse.open);
          sseDropped = sse.dropped ?? 0;
        } else {
          const tcp = snap as TcpSnapshot;
          tcpChunks = Array.isArray(tcp.chunks) ? tcp.chunks : [];
          tcpOpen = Boolean(tcp.open);
          tcpProto = tcp.appProto || '';
          tcpDropped = tcp.dropped ?? 0;
        }
      },
    });
    return () => sub.close();
  });

  function isUpDir(dir: string): boolean {
    return dir === 'up' || dir === 'send';
  }

  const filteredWs = $derived.by(() => {
    const q = wsQuery.trim().toLowerCase();
    return wsMessages.filter((m) => {
      if (!wsShowHeartbeat && isHeartbeatMessage(m)) return false;
      if (wsDirFilter === 'up' && !isUpDir(m.dir)) return false;
      if (wsDirFilter === 'down' && isUpDir(m.dir)) return false;
      if (wsTypeFilter !== 'all' && (m.type || 'text') !== wsTypeFilter) return false;
      if (q) {
        const txt = (wsFullTextMap[m.seq] ?? m.text ?? '').toLowerCase();
        if (!txt.includes(q) && !String(m.seq).includes(q)) return false;
      }
      return true;
    });
  });

  const selectedWs = $derived(
    selectedWsSeq != null ? (wsMessages.find((m) => m.seq === selectedWsSeq) ?? null) : null,
  );

  const filteredSse = $derived.by(() => {
    const q = sseQuery.trim().toLowerCase();
    if (!q) return sseEvents;
    return sseEvents.filter(
      (ev) =>
        (ev.event || '').toLowerCase().includes(q) ||
        (ev.data || '').toLowerCase().includes(q) ||
        (ev.id || '').toLowerCase().includes(q),
    );
  });

  const sseRawText = $derived(
    filteredSse
      .map((ev) => {
        if (ev.raw) return ev.raw;
        const lines: string[] = [];
        if (ev.id) lines.push(`id: ${ev.id}`);
        if (ev.event) lines.push(`event: ${ev.event}`);
        if (ev.retry) lines.push(`retry: ${ev.retry}`);
        for (const l of (ev.data || '').split('\n')) lines.push(`data: ${l}`);
        return lines.join('\n');
      })
      .join('\n\n'),
  );

  function fmtTime(time?: string, ts?: number): string {
    if (time) return time;
    if (!ts) return '';
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  function chunkText(c: TcpChunk): string {
    if (tcpHexMode) {
      if (c.hex) return c.hex;
      const s = c.text || '';
      const out: string[] = [];
      for (let i = 0; i < Math.min(s.length, 512); i++) {
        out.push(s.charCodeAt(i).toString(16).padStart(2, '0'));
      }
      return out.join(' ') + (s.length > 512 ? ' ...' : '');
    }
    return c.text || c.rawB64 || '';
  }

  async function loadFullFrame(m: WsMessage): Promise<void> {
    try {
      const full = await fetchWsMessageFull(flowId, m.seq);
      wsFullTextMap = { ...wsFullTextMap, [m.seq]: full };
    } catch (err) {
      toastError(t('cap.op_failed'), err);
    }
  }

  async function handleSendWs(): Promise<void> {
    if (wsSending || !wsSendBody.length) return;
    wsSending = true;
    try {
      await sendWsFrame(flowId, {
        dir: wsSendDir,
        type: wsSendKind,
        text: wsSendKind === 'text' ? wsSendBody : undefined,
        rawB64: wsSendKind === 'binary' ? wsSendBody : undefined,
      });
      wsSendBody = '';
      toast(t('di.ws_dir_up_short'));
    } catch (err) {
      toastError(t('cap.op_failed'), err);
    } finally {
      wsSending = false;
    }
  }

  async function handleHoldAction(id: string, action: 'release' | 'drop' | 'modify', text?: string): Promise<void> {
    try {
      await actWsHold(flowId, { id, action, text });
      if (wsModifyHoldId === id) {
        wsModifyHoldId = null;
        wsModifyDraft = '';
      }
      if (action === 'drop') toast(t('dw.dropped_msg'));
    } catch (err) {
      toastError(t('cap.op_failed'), err);
    }
  }

  async function setHoldDir(dir: 'off' | 'up' | 'down' | 'both'): Promise<void> {
    try {
      await updateWsHoldRule(flowId, { enabled: dir !== 'off', dir: dir === 'off' ? undefined : dir });
      if (dir !== 'off') toast(t('dw.hold_on'));
    } catch (err) {
      toastError(t('cap.op_failed'), err);
    }
  }

  function startEditResend(m: WsMessage): void {
    wsSendOpen = true;
    wsSendDir = isUpDir(m.dir) ? 'up' : 'down';
    wsSendKind = m.type === 'binary' ? 'binary' : 'text';
    wsSendBody = wsFullTextMap[m.seq] ?? m.text ?? m.rawB64 ?? '';
  }
</script>

<div class="dlp" data-testid={`detail-live-${kind}`}>
  {#if kind === 'ws'}
    <div class="dlp-bar">
      <input
        type="search"
        class="dlp-search"
        bind:value={wsQuery}
        placeholder={t('di.ws_filter_ph')}
        aria-label={t('di.ws_filter_ph')}
      />
      <select class="dlp-sel" bind:value={wsDirFilter} aria-label={t('di.ws_filter_pop_title')}>
        <option value="all">{t('di.ws_dir_all')}</option>
        <option value="up">{t('di.ws_dir_up_short')}</option>
        <option value="down">{t('di.ws_dir_down_short')}</option>
      </select>
      <select class="dlp-sel" bind:value={wsTypeFilter} aria-label={t('di.ws_filter_kind_lbl')}>
        <option value="all">{t('di.ws_dir_all')}</option>
        <option value="text">Text</option>
        <option value="binary">Binary</option>
        <option value="close">Close</option>
      </select>
      <label class="dlp-chk" data-tip={t('di.ws_filter_hb_lbl')}>
        <input type="checkbox" bind:checked={wsShowHeartbeat} />
        <span>Ping/Pong</span>
      </label>
      <span class="dlp-spacer"></span>
      <button
        type="button"
        class="dlp-btn"
        data-tip={wsViewMode === 'table' ? t('di.ws_view_table') : t('di.ws_view_chat')}
        onclick={() => (wsViewMode = wsViewMode === 'table' ? 'chat' : 'table')}
      >
        <Icon name={wsViewMode === 'table' ? 'ic_editor_chat' : 'ic_action_table'} />
      </button>
      <button
        type="button"
        class="dlp-btn"
        class:dlp-btn-on={wsHoldMenuOpen || Boolean(wsState?.holdEnabled)}
        data-tip={t('di.ws_hold_tip')}
        onclick={() => (wsHoldMenuOpen = !wsHoldMenuOpen)}
      >
        {t('di.ws_hold_pop_title')}
      </button>
      <button
        type="button"
        class="dlp-btn"
        class:dlp-btn-on={wsSendOpen}
        data-tip={t('di.ws_send_tip')}
        aria-label={t('di.ws_send_aria')}
        onclick={() => (wsSendOpen = !wsSendOpen)}
      >
        <Icon name="ic_action_send" />
      </button>
    </div>

    {#if wsHoldMenuOpen}
      <div class="dlp-subbar">
        <span class="dlp-lbl">{t('di.ws_hold_pop_title')}:</span>
        {#each (['off', 'up', 'down', 'both'] as const) as d (d)}
          <button
            type="button"
            class="dlp-pill"
            class:dlp-pill-on={(wsState?.holdEnabled ? (wsState.holdDir || 'both') : 'off') === d}
            onclick={() => void setHoldDir(d)}
          >
            {d === 'off' ? t('di.tcp_closed') : d === 'up' ? t('di.ws_dir_up_short') : d === 'down' ? t('di.ws_dir_down_short') : t('di.ws_dir_all')}
          </button>
        {/each}
      </div>
    {/if}

    {#if wsHolds.length > 0}
      <div class="dlp-banner-warn">
        <div>{t('di.ws_held_banner', { n: wsHolds.length })}</div>
        {#each wsHolds as h (h.id)}
          <div class="dlp-hold-row">
            <span class="wb-mono">{h.dir || ''} · {(h.text || h.rawB64 || '').slice(0, 80)}</span>
            <span class="dlp-spacer"></span>
            <button type="button" class="dlp-pill dlp-pill-primary" data-tip={t('di.ws_act_allow_tip')} onclick={() => void handleHoldAction(h.id, 'release')}>
              {t('di.ws_act_allow')}
            </button>
            <button type="button" class="dlp-pill" data-tip={t('di.ws_act_modify_tip')} onclick={() => {
              wsModifyHoldId = h.id;
              wsModifyDraft = h.text || '';
            }}>
              {t('di.ws_act_edit')}
            </button>
            <button type="button" class="dlp-pill dlp-pill-danger" data-tip={t('di.ws_act_drop_tip')} onclick={() => void handleHoldAction(h.id, 'drop')}>
              {t('di.ws_act_drop')}
            </button>
          </div>
          {#if wsModifyHoldId === h.id}
            <div class="dlp-sendbox">
              <textarea class="dlp-textarea wb-mono" rows="2" bind:value={wsModifyDraft}></textarea>
              <div class="dlp-sendrow">
                <button type="button" class="dlp-pill dlp-pill-primary" onclick={() => void handleHoldAction(h.id, 'modify', wsModifyDraft)}>
                  {t('di.ws_act_allow')}
                </button>
                <button type="button" class="dlp-pill" onclick={() => (wsModifyHoldId = null)}>
                  {t('common.cancel')}
                </button>
              </div>
            </div>
          {/if}
        {/each}
      </div>
    {/if}

    {#if wsSendOpen}
      <div class="dlp-sendbox">
        <div class="dlp-sendrow">
          <select class="dlp-sel" bind:value={wsSendDir}>
            <option value="up">{t('di.ws_sender_up')}</option>
            <option value="down">{t('di.ws_sender_down')}</option>
          </select>
          <select class="dlp-sel" bind:value={wsSendKind}>
            <option value="text">Text</option>
            <option value="binary">Binary (base64)</option>
          </select>
          <button type="button" class="dlp-pill dlp-pill-primary" disabled={wsSending} onclick={() => void handleSendWs()}>
            {t('di.ws_dir_up_short')}
          </button>
        </div>
        <textarea class="dlp-textarea wb-mono" rows="3" bind:value={wsSendBody}></textarea>
      </div>
    {/if}

    <div class="dlp-body">
      {#if filteredWs.length === 0}
        <div class="dlp-empty">{wsOpen ? t('di.sse_waiting') : t('di.tcp_closed')}</div>
      {:else if wsViewMode === 'chat'}
        <div class="dlp-chat">
          {#each filteredWs as m (m.seq)}
            <div class="dlp-bubble-row" class:dlp-up={isUpDir(m.dir)}>
              <button
                type="button"
                class="dlp-bubble"
                class:dlp-bubble-sel={selectedWsSeq === m.seq}
                onclick={() => (selectedWsSeq = m.seq)}
              >
                <div class="dlp-meta">
                  <span>#{m.seq} · {isUpDir(m.dir) ? '↑' : '↓'} · {m.type || 'text'}</span>
                  <span>{formatBytes(m.size ?? (m.text || '').length)} · {fmtTime(m.time, m.ts)}</span>
                </div>
                <pre class="dlp-pre wb-mono">{(wsFullTextMap[m.seq] ?? m.text ?? m.rawB64 ?? '').slice(0, 600)}</pre>
              </button>
            </div>
          {/each}
        </div>
      {:else}
        <table class="dlp-table">
          <thead>
            <tr>
              <th>#</th>
              <th>Dir</th>
              <th>Type</th>
              <th>Data</th>
              <th>Size</th>
              <th>Time</th>
            </tr>
          </thead>
          <tbody>
            {#each filteredWs as m (m.seq)}
              <tr
                class:dlp-row-sel={selectedWsSeq === m.seq}
                onclick={() => (selectedWsSeq = m.seq)}
              >
                <td class="wb-mono">{m.seq}</td>
                <td>{isUpDir(m.dir) ? '↑' : '↓'}</td>
                <td>{m.type || 'text'}</td>
                <td class="dlp-data-cell wb-mono">
                  {m.type === 'close' ? describeWsCloseCode(m.closeCode) : (wsFullTextMap[m.seq] ?? m.text ?? m.rawB64 ?? '').slice(0, 160)}
                </td>
                <td class="wb-mono">{formatBytes(m.size ?? (m.text || '').length)}</td>
                <td class="wb-mono">{fmtTime(m.time, m.ts)}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      {/if}
    </div>

    {#if selectedWs}
      <div class="dlp-inspector">
        <div class="dlp-subbar">
          <span class="wb-mono">#{selectedWs.seq} · {isUpDir(selectedWs.dir) ? t('di.ws_dir_up_short') : t('di.ws_dir_down_short')}</span>
          <span class="dlp-spacer"></span>
          <button type="button" class="dlp-pill" onclick={() => copyText(wsFullTextMap[selectedWs.seq] ?? selectedWs.text ?? selectedWs.rawB64 ?? '')}>
            <Icon name="ic_action_copy" />
          </button>
          <button type="button" class="dlp-pill" data-tip={t('di.ws_act_edit_tip')} onclick={() => startEditResend(selectedWs)}>
            {t('di.ws_act_edit')}
          </button>
          {#if selectedWs.truncated}
            <button type="button" class="dlp-pill" data-tip={t('di.ws_act_full_tip')} onclick={() => void loadFullFrame(selectedWs)}>
              {t('di.ws_act_full')}
            </button>
          {/if}
        </div>
        <pre class="dlp-full-pre wb-mono">{wsFullTextMap[selectedWs.seq] ?? selectedWs.text ?? selectedWs.rawB64 ?? ''}</pre>
      </div>
    {/if}
  {:else if kind === 'sse'}
    <div class="dlp-bar">
      <input type="search" class="dlp-search" bind:value={sseQuery} placeholder={t('di.ws_filter_ph')} />
      <span class="dlp-lbl">
        {t('di.sse_badge_txt', {
          st: sseOpen ? t('di.sse_live') : t('di.sse_ended'),
          total: sseEvents.length,
          drop: sseDropped > 0 ? t('di.dropped_oldest_n', { n: sseDropped }) : '',
        })}
      </span>
      <span class="dlp-spacer"></span>
      <button type="button" class="dlp-btn" class:dlp-btn-on={sseRawMode} onclick={() => (sseRawMode = !sseRawMode)}>
        <Icon name={sseRawMode ? 'ic_action_table' : 'ic_action_raw'} />
      </button>
    </div>
    <div class="dlp-body">
      {#if filteredSse.length === 0}
        <div class="dlp-empty">{sseOpen ? t('di.sse_waiting') : t('di.sse_empty')}</div>
      {:else if sseRawMode}
        <pre class="dlp-full-pre wb-mono">{sseRawText}</pre>
      {:else}
        <table class="dlp-table">
          <thead>
            <tr>
              <th>ID</th>
              <th>Event</th>
              <th>Data</th>
              <th>Time</th>
            </tr>
          </thead>
          <tbody>
            {#each filteredSse as ev (ev.seq)}
              <tr>
                <td class="wb-mono">{ev.id || '-'}</td>
                <td class="wb-mono">{ev.event || 'message'}</td>
                <td class="dlp-data-cell wb-mono">{ev.data || ''}</td>
                <td class="wb-mono">{fmtTime(ev.time, ev.ts)}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      {/if}
    </div>
  {:else}
    <div class="dlp-bar">
      <span class="dlp-lbl">
        {t('di.tcp_badge_txt', {
          st: tcpOpen ? t('di.tcp_open') : t('di.tcp_closed'),
          proto: tcpProto ? ` · ${tcpProto}` : '',
          total: tcpChunks.length,
          drop: tcpDropped > 0 ? t('di.tcp_dropped', { n: tcpDropped }) : '',
        })}
      </span>
      <span class="dlp-spacer"></span>
      <button type="button" class="dlp-btn" class:dlp-btn-on={tcpHexMode} onclick={() => (tcpHexMode = !tcpHexMode)}>
        Hex
      </button>
    </div>
    <div class="dlp-body">
      {#if tcpChunks.length === 0}
        <div class="dlp-empty">{tcpOpen ? t('di.tcp_waiting') : t('di.tcp_empty')}</div>
      {:else}
        <div class="dlp-chat">
          {#each tcpChunks as c (c.seq)}
            <div class="dlp-bubble-row" class:dlp-up={isUpDir(c.dir)}>
              <div class="dlp-bubble">
                <div class="dlp-meta">
                  <span>{isUpDir(c.dir) ? '↑' : '↓'} · {formatBytes(c.size ?? (c.text || '').length)}</span>
                  <span>{fmtTime(c.time, c.ts)}</span>
                </div>
                <pre class="dlp-pre wb-mono">{chunkText(c)}</pre>
              </div>
            </div>
          {/each}
        </div>
      {/if}
    </div>
  {/if}
</div>

<style>
  .dlp { display: flex; flex-direction: column; height: 100%; min-height: 0; font-size: var(--wb-fs-sm); }
  .dlp-bar, .dlp-subbar {
    display: flex; align-items: center; gap: 6px; padding: 4px 8px;
    border-bottom: 1px solid var(--wb-outline-variant); background: var(--wb-surface-container-low); flex-wrap: wrap;
  }
  .dlp-search, .dlp-sel {
    height: 24px; padding: 0 6px; border: 1px solid var(--wb-outline-variant);
    border-radius: var(--wb-r-xs); background: var(--wb-surface-container-lowest);
    color: var(--wb-on-surface); font-size: var(--wb-fs-xs);
  }
  .dlp-search { width: 150px; }
  .dlp-chk { display: inline-flex; align-items: center; gap: 4px; font-size: var(--wb-fs-xs); color: var(--wb-on-surface-variant); }
  .dlp-lbl { font-size: var(--wb-fs-xs); color: var(--wb-on-surface-variant); }
  .dlp-spacer { flex: 1 1 auto; }
  .dlp-btn, .dlp-pill {
    display: inline-flex; align-items: center; gap: 4px; height: 22px; padding: 0 7px;
    border: 1px solid var(--wb-outline-variant); border-radius: var(--wb-r-xs);
    background: var(--wb-surface-container-lowest); color: var(--wb-on-surface-variant);
    font-size: var(--wb-fs-xs); cursor: pointer;
  }
  .dlp-btn-on, .dlp-pill-on { background: var(--wb-primary-container); color: var(--wb-on-primary-container); border-color: var(--wb-primary); }
  .dlp-pill-primary { background: var(--wb-primary); color: #fff; border-color: var(--wb-primary); }
  .dlp-pill-danger { color: var(--wb-error); border-color: var(--wb-error); }
  .dlp-btn :global(svg), .dlp-pill :global(svg) { width: 12px; height: 12px; }
  .dlp-banner-warn { padding: 4px 8px; font-size: var(--wb-fs-xs); background: color-mix(in srgb, var(--wb-warning) 16%, transparent); color: var(--wb-warning); display: flex; flex-direction: column; gap: 4px; }
  .dlp-hold-row { display: flex; align-items: center; gap: 6px; }
  .dlp-sendbox { padding: 6px 8px; display: flex; flex-direction: column; gap: 4px; border-bottom: 1px solid var(--wb-outline-variant); }
  .dlp-sendrow { display: flex; align-items: center; gap: 6px; }
  .dlp-textarea {
    width: 100%; padding: 6px; border: 1px solid var(--wb-outline-variant); border-radius: var(--wb-r-xs);
    background: var(--wb-surface-container-lowest); color: var(--wb-on-surface); font-size: var(--wb-fs-xs); resize: vertical;
  }
  .dlp-body { flex: 1 1 auto; min-height: 0; overflow: auto; }
  .dlp-empty { padding: 20px; text-align: center; color: var(--wb-on-surface-variant); font-size: var(--wb-fs-xs); }
  .dlp-table { width: 100%; border-collapse: collapse; font-size: var(--wb-fs-xs); }
  .dlp-table th { position: sticky; top: 0; background: var(--wb-surface-container-low); text-align: left; padding: 4px 6px; border-bottom: 1px solid var(--wb-outline-variant); color: var(--wb-on-surface-variant); }
  .dlp-table td { padding: 3px 6px; border-bottom: 1px solid color-mix(in srgb, var(--wb-outline-variant) 45%, transparent); }
  .dlp-table tbody tr { cursor: pointer; }
  .dlp-table tbody tr:hover { background: var(--wb-surface-container-high); }
  .dlp-row-sel { background: var(--wb-primary-container) !important; }
  .dlp-data-cell { max-width: 340px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .dlp-chat { padding: 8px; display: flex; flex-direction: column; gap: 6px; }
  .dlp-bubble-row { display: flex; justify-content: flex-start; }
  .dlp-bubble-row.dlp-up { justify-content: flex-end; }
  .dlp-bubble {
    max-width: 82%; padding: 6px 8px; border-radius: var(--wb-r-md); text-align: left;
    border: 1px solid var(--wb-outline-variant); background: var(--wb-surface-container-lowest); color: var(--wb-on-surface); cursor: pointer;
  }
  .dlp-bubble-sel { border-color: var(--wb-primary); }
  .dlp-meta { display: flex; justify-content: space-between; gap: 10px; font-size: 10px; color: var(--wb-on-surface-variant); margin-bottom: 2px; }
  .dlp-pre, .dlp-full-pre { margin: 0; white-space: pre-wrap; word-break: break-all; font-size: var(--wb-fs-xs); }
  .dlp-inspector { border-top: 1px solid var(--wb-outline-variant); max-height: 45%; display: flex; flex-direction: column; min-height: 0; }
  .dlp-full-pre { padding: 8px; overflow: auto; }
</style>
