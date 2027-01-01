<script lang="ts">
  // Live Streaming Pane for WebSocket / SSE / TCP (M1-Parity #21 — Lazy-Loaded)
  // - Uses /api/flow/{id}/live WebSocket with seamless GET polling fallback
  // - WebSocket: Table & Chat bubble views, direction/type/hide-heartbeat filter,
  //   frame multi-format inspector (Text / JSON / Hex), Close Code decode,
  //   active send text/binary, edit/resend, Hold rules + release/modify/drop
  // - SSE: Event table & raw stream
  // - TCP: Text & Hex stream with protocol badge
  import type { FlowDetail } from '../../lib/flow-detail';
  import { t } from '../../lib/i18n.svelte';
  import { copyText } from '../../lib/ui/clipboard';
  import Icon from '../../lib/ui/Icon.svelte';
  import Popover from '../../lib/ui/Popover.svelte';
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
    type TcpChunk,
    type WsHoldView,
    type WsMessage,
    type WsState,
  } from './detail-live';
  import { base64ToBytes } from './form-multipart';
  import { bytesToHex, hexToUint8 } from './protocol-decoders';

  interface Props {
    flow: FlowDetail;
    kind: LiveStreamKind;
  }

  let { flow, kind }: Props = $props();

  let transportMode = $state<'ws' | 'poll'>('ws');
  let streamOpen = $state(true);
  let totalCount = $state(0);
  let droppedCount = $state(0);

  // WebSocket state
  let wsMessages = $state<WsMessage[]>([]);
  let wsHolds = $state<WsHoldView[]>([]);
  let wsState = $state<WsState>({});
  let wsViewMode = $state<'table' | 'chat'>('table');
  let wsDirFilter = $state<'all' | 'send' | 'recv'>('all');
  let wsTypeFilter = $state<'all' | 'text' | 'binary'>('all');
  let wsHideHeartbeat = $state(false);
  let wsSearch = $state('');
  let selectedWsSeq = $state<number | null>(null);
  let inspectorFmt = $state<'text' | 'json' | 'hex'>('text');
  let fullMsgCache = $state<Record<number, string>>({});

  // WS Active Send drawer
  let sendOpen = $state(false);
  let sendDir = $state<'send' | 'recv'>('send');
  let sendType = $state<'text' | 'binary'>('text');
  let sendPayload = $state('');
  let sending = $state(false);

  // WS Hold rule popover
  let holdPopOpen = $state(false);
  let holdAnchorEl: HTMLElement | null = $state(null);
  let holdPattern = $state('');
  let holdDir = $state('all');
  let holdEdits = $state<Record<string, string>>({});

  // SSE state
  let sseEvents = $state<SseEvent[]>([]);
  let sseFilter = $state('');
  let sseMode = $state<'table' | 'raw'>('table');

  // TCP state
  let tcpChunks = $state<TcpChunk[]>([]);
  let tcpAppProto = $state('');
  let tcpFilter = $state('');
  let tcpMode = $state<'text' | 'hex'>('text');

  let autoScroll = $state(true);
  let listEl: HTMLDivElement | null = $state(null);

  $effect(() => {
    const flowId = flow.id;
    const k = kind;
    wsMessages = [];
    wsHolds = [];
    sseEvents = [];
    tcpChunks = [];
    totalCount = 0;
    droppedCount = 0;
    selectedWsSeq = null;
    fullMsgCache = {};

    const sub = subscribeFlowLive(flowId, k, {
      onTransport: (m) => (transportMode = m),
      onData: (snap) => {
        streamOpen = snap.open;
        totalCount = snap.total;
        droppedCount = snap.dropped;
        if (snap.kind === 'ws') {
          if (snap.messages?.length) {
            const seen = new Set(wsMessages.map((m) => m.seq));
            const next = [...wsMessages];
            for (const m of snap.messages) {
              if (!seen.has(m.seq)) next.push(m);
            }
            wsMessages = next;
          }
          wsHolds = snap.holds ?? [];
          if (snap.state) wsState = snap.state;
        } else if (snap.kind === 'sse') {
          if (snap.events?.length) {
            const seen = new Set(sseEvents.map((e) => e.seq));
            const next = [...sseEvents];
            for (const e of snap.events) {
              if (!seen.has(e.seq)) next.push(e);
            }
            sseEvents = next;
          }
        } else if (snap.kind === 'tcp') {
          if (snap.chunks?.length) {
            const seen = new Set(tcpChunks.map((c) => c.seq));
            const next = [...tcpChunks];
            for (const c of snap.chunks) {
              if (!seen.has(c.seq)) next.push(c);
            }
            tcpChunks = next;
          }
          if (snap.appProto) tcpAppProto = snap.appProto;
        }
      },
    });
    return () => sub.close();
  });

  $effect(() => {
    void wsMessages.length;
    void sseEvents.length;
    void tcpChunks.length;
    if (autoScroll && listEl) {
      listEl.scrollTop = listEl.scrollHeight;
    }
  });

  let filteredWs = $derived.by(() => {
    const q = wsSearch.trim().toLowerCase();
    return wsMessages.filter((m) => {
      if (wsHideHeartbeat && isHeartbeatMessage(m)) return false;
      const isSend = m.dir === 'send' || m.dir === 'up';
      if (wsDirFilter === 'send' && !isSend) return false;
      if (wsDirFilter === 'recv' && isSend) return false;
      const isBin = m.opcode === 2 || m.type === 'binary';
      if (wsTypeFilter === 'text' && isBin) return false;
      if (wsTypeFilter === 'binary' && !isBin) return false;
      if (q && !(m.text || '').toLowerCase().includes(q)) return false;
      return true;
    });
  });

  let selectedWs = $derived(
    filteredWs.find((m) => m.seq === selectedWsSeq) ||
      wsMessages.find((m) => m.seq === selectedWsSeq) ||
      null,
  );

  let selectedWsText = $derived.by(() => {
    if (!selectedWs) return '';
    return fullMsgCache[selectedWs.seq] ?? selectedWs.text ?? '';
  });

  let formattedInspector = $derived.by(() => {
    if (!selectedWs) return '';
    const txt = selectedWsText;
    if (inspectorFmt === 'hex') {
      if (selectedWs.rawB64) return bytesToHex(base64ToBytes(selectedWs.rawB64)).replace(/(.{2})/g, '$1 ').trim();
      return bytesToHex(new TextEncoder().encode(txt)).replace(/(.{2})/g, '$1 ').trim();
    }
    if (inspectorFmt === 'json') {
      try {
        return JSON.stringify(JSON.parse(txt), null, 2);
      } catch {
        return txt;
      }
    }
    return txt;
  });

  let filteredSse = $derived.by(() => {
    const q = sseFilter.trim().toLowerCase();
    if (!q) return sseEvents;
    return sseEvents.filter(
      (e) =>
        (e.event || '').toLowerCase().includes(q) ||
        (e.data || '').toLowerCase().includes(q) ||
        (e.id || '').toLowerCase().includes(q),
    );
  });

  let filteredTcp = $derived.by(() => {
    const q = tcpFilter.trim().toLowerCase();
    if (!q) return tcpChunks;
    return tcpChunks.filter((c) => (c.text || '').toLowerCase().includes(q));
  });

  async function loadFullWs(seq: number): Promise<void> {
    try {
      const full = await fetchWsMessageFull(flow.id, seq);
      fullMsgCache = { ...fullMsgCache, [seq]: full };
    } catch (err) {
      toastError(err);
    }
  }

  async function handleSendWs(): Promise<void> {
    if (!sendPayload && sendType === 'text') return;
    sending = true;
    try {
      if (sendType === 'binary') {
        const bytes = hexToUint8(sendPayload);
        let bin = '';
        for (const b of bytes) bin += String.fromCharCode(b);
        await sendWsFrame(flow.id, { dir: sendDir, type: 'binary', rawB64: btoa(bin) });
      } else {
        await sendWsFrame(flow.id, { dir: sendDir, type: 'text', text: sendPayload });
      }
      sendPayload = '';
      toast(t('common.done'));
    } catch (err) {
      toastError(err);
    } finally {
      sending = false;
    }
  }

  async function toggleHold(enable: boolean): Promise<void> {
    try {
      await updateWsHoldRule(flow.id, {
        enabled: enable,
        dir: holdDir === 'all' ? '' : holdDir,
        pattern: holdPattern.trim(),
      });
      holdPopOpen = false;
    } catch (err) {
      toastError(err);
    }
  }

  async function handleHoldAction(hold: WsHoldView, action: 'release' | 'drop' | 'modify'): Promise<void> {
    try {
      await actWsHold(flow.id, {
        id: hold.id,
        action,
        text: action === 'modify' ? (holdEdits[hold.id] ?? hold.text ?? '') : undefined,
      });
    } catch (err) {
      toastError(err);
    }
  }

  let closeDesc = $derived(
    wsState.closeCode ? `${wsState.closeCode} (${describeWsCloseCode(wsState.closeCode)})` : '',
  );
</script>

<div class="dsl" data-testid={`detail-stream-${kind}`} data-transport={transportMode}>
  {#if kind === 'ws'}
    <div class="dsl-bar">
      <span class="dsl-status" class:dsl-live={streamOpen}>
        {streamOpen ? t('di.ws_connected') : closeDesc || t('di.tcp_closed')}
      </span>
      <span class="dsl-chip wb-mono wb-tabular">{filteredWs.length}/{totalCount}</span>
      {#if droppedCount > 0}
        <span class="dsl-chip dsl-warn">{droppedCount}</span>
      {/if}

      <input type="text" class="dsl-inp" placeholder={t('common.find_placeholder')} bind:value={wsSearch} />

      <select bind:value={wsDirFilter} aria-label="Direction">
        <option value="all">{t('di.ws_dir_all')}</option>
        <option value="send">{t('di.ws_dir_up_short')}</option>
        <option value="recv">{t('di.ws_dir_down_short')}</option>
      </select>

      <select bind:value={wsTypeFilter} aria-label="Type">
        <option value="all">{t('common.all')}</option>
        <option value="text">Text</option>
        <option value="binary">Binary</option>
      </select>

      <button
        type="button"
        class="dsl-btn"
        class:dsl-btn-on={wsHideHeartbeat}
        onclick={() => (wsHideHeartbeat = !wsHideHeartbeat)}
      >
        Ping/Pong
      </button>

      <button
        type="button"
        class="dsl-btn"
        data-tip={wsViewMode === 'table' ? t('di.ws_view_table') : t('di.ws_view_chat')}
        onclick={() => (wsViewMode = wsViewMode === 'table' ? 'chat' : 'table')}
      >
        <Icon name={wsViewMode === 'table' ? 'ic_editor_chat' : 'ic_state_list_table'} />
      </button>

      <button
        type="button"
        class="dsl-btn"
        class:dsl-btn-on={sendOpen}
        disabled={!streamOpen}
        onclick={() => (sendOpen = !sendOpen)}
      >
        {t('di.ws_btn_send')}
      </button>

      <button
        type="button"
        class="dsl-btn"
        class:dsl-btn-warn={Boolean(wsState.holdEnabled)}
        bind:this={holdAnchorEl}
        disabled={!streamOpen}
        data-tip={t('di.ws_hold_tip')}
        onclick={() => (holdPopOpen = !holdPopOpen)}
      >
        {t('di.ws_btn_hold')}{wsHolds.length > 0 ? ` (${wsHolds.length})` : ''}
      </button>

      <button
        type="button"
        class="dsl-btn"
        class:dsl-btn-on={autoScroll}
        data-tip={t('di.ws_auto_tip')}
        onclick={() => (autoScroll = !autoScroll)}
      >
        <Icon name="ui_auto_scroll" />
      </button>
    </div>

    {#if wsHolds.length > 0}
      <div class="dsl-holds" data-testid="ws-holds-bar">
        {#each wsHolds as h (h.id)}
          <div class="dsl-hold-card">
            <div class="dsl-hold-head wb-mono">
              <span>{h.dir === 'send' || h.dir === 'up' ? '↑' : '↓'} {h.type || 'text'} ({formatBytes(h.size)})</span>
              <div class="dsl-hold-acts">
                <button type="button" class="dsl-btn" onclick={() => void handleHoldAction(h, 'release')}>{t('di.ws_act_allow')}</button>
                <button type="button" class="dsl-btn" onclick={() => void handleHoldAction(h, 'modify')}>{t('be.release')}</button>
                <button type="button" class="dsl-btn dsl-btn-warn" onclick={() => void handleHoldAction(h, 'drop')}>{t('di.ws_act_drop')}</button>
              </div>
            </div>
            <textarea
              class="dsl-hold-edit wb-mono"
              rows="2"
              value={holdEdits[h.id] ?? h.text ?? ''}
              oninput={(e) => (holdEdits = { ...holdEdits, [h.id]: (e.currentTarget as HTMLTextAreaElement).value })}
            ></textarea>
          </div>
        {/each}
      </div>
    {/if}

    {#if sendOpen}
      <div class="dsl-send" data-testid="ws-send-drawer">
        <div class="dsl-send-row">
          <select bind:value={sendDir} aria-label="Send direction">
            <option value="send">{t('di.ws_dir_up_short')}</option>
            <option value="recv">{t('di.ws_dir_down_short')}</option>
          </select>
          <select bind:value={sendType} aria-label="Payload type">
            <option value="text">Text</option>
            <option value="binary">Hex Binary</option>
          </select>
          <span class="dsl-hint">{t('di.ws_drawer_hint')}</span>
          <button
            type="button"
            class="dsl-primary"
            disabled={sending}
            onclick={() => void handleSendWs()}
          >
            {t('di.ws_btn_send')}
          </button>
        </div>
        <textarea
          class="dsl-send-ta wb-mono"
          rows="3"
          bind:value={sendPayload}
          onkeydown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') void handleSendWs();
            if (e.key === 'Escape') sendOpen = false;
          }}
        ></textarea>
      </div>
    {/if}

    <div class="dsl-split">
      <div class="dsl-list" bind:this={listEl}>
        {#if filteredWs.length === 0}
          <div class="dsl-empty">{t('df.kv_empty')}</div>
        {:else if wsViewMode === 'chat'}
          <div class="dsl-chat">
            {#each filteredWs as msg (msg.seq)}
              {@const isSend = msg.dir === 'send' || msg.dir === 'up'}
              <button
                type="button"
                class="dsl-bubble"
                class:dsl-bubble-send={isSend}
                class:dsl-bubble-sel={selectedWs?.seq === msg.seq}
                onclick={() => (selectedWsSeq = msg.seq)}
              >
                <div class="dsl-b-meta wb-mono">
                  <span>#{msg.seq}</span>
                  <span>{isSend ? '↑' : '↓'}</span>
                  <span>{formatBytes(msg.size)}</span>
                </div>
                <div class="dsl-b-txt wb-mono wb-break">{msg.text || `[${msg.type || 'binary'}]`}</div>
              </button>
            {/each}
          </div>
        {:else}
          <table class="dsl-table wb-mono">
            <thead>
              <tr><th>#</th><th>Dir</th><th>Type</th><th>Size</th><th>Payload</th></tr>
            </thead>
            <tbody>
              {#each filteredWs as msg (msg.seq)}
                {@const isSend = msg.dir === 'send' || msg.dir === 'up'}
                <tr
                  class:dsl-row-sel={selectedWs?.seq === msg.seq}
                  onclick={() => (selectedWsSeq = msg.seq)}
                >
                  <td class="wb-tabular">{msg.seq}</td>
                  <td>{isSend ? '↑' : '↓'}</td>
                  <td>{msg.type || (msg.opcode === 2 ? 'bin' : 'txt')}</td>
                  <td class="wb-tabular">{formatBytes(msg.size)}</td>
                  <td class="dsl-cell-txt">{(msg.text || '').slice(0, 180)}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        {/if}
      </div>

      {#if selectedWs}
        <div class="dsl-insp" data-testid="ws-frame-inspector">
          <div class="dsl-insp-bar">
            <span class="wb-mono">#{selectedWs.seq}</span>
            <button type="button" class="dsl-btn" class:dsl-btn-on={inspectorFmt === 'text'} onclick={() => (inspectorFmt = 'text')}>Text</button>
            <button type="button" class="dsl-btn" class:dsl-btn-on={inspectorFmt === 'json'} onclick={() => (inspectorFmt = 'json')}>JSON</button>
            <button type="button" class="dsl-btn" class:dsl-btn-on={inspectorFmt === 'hex'} onclick={() => (inspectorFmt = 'hex')}>{t('di.ws_insp_hex')}</button>
            {#if selectedWs.truncated || (selectedWs.fileLen && selectedWs.fileLen > 0)}
              <button type="button" class="dsl-btn" onclick={() => void loadFullWs(selectedWs.seq)}>
                {t('di.ws_act_full')}
              </button>
            {/if}
            <button
              type="button"
              class="dsl-btn"
              onclick={() => {
                sendOpen = true;
                sendPayload = selectedWsText;
                sendDir = selectedWs.dir === 'send' || selectedWs.dir === 'up' ? 'send' : 'recv';
              }}
            >
              {t('di.ws_act_edit')}
            </button>
            <button type="button" class="dsl-btn dsl-right" onclick={() => copyText(formattedInspector)}>
              <Icon name="ic_action_copy" />
            </button>
          </div>
          <pre class="dsl-insp-pre wb-mono">{formattedInspector}</pre>
        </div>
      {/if}
    </div>

    <Popover
      bind:open={holdPopOpen}
      anchor={holdAnchorEl}
      placement="bottom-end"
      width="260px"
      testId="ws-hold-popover"
      ariaLabel={t('di.ws_hold_pop_title')}
    >
      <div class="dsl-pop">
        <div class="dsl-pop-title">{t('di.ws_hold_pop_title')}</div>
        <select bind:value={holdDir}>
          <option value="all">{t('di.ws_dir_all')}</option>
          <option value="send">{t('di.ws_dir_up_short')}</option>
          <option value="recv">{t('di.ws_dir_down_short')}</option>
        </select>
        <input type="text" class="dsl-inp" placeholder="Pattern (optional)" bind:value={holdPattern} />
        <div class="dsl-pop-acts">
          <button type="button" class="dsl-primary" onclick={() => void toggleHold(true)}>{t('di.ws_btn_hold')}</button>
          <button type="button" class="dsl-btn" onclick={() => void toggleHold(false)}>{t('common.close')}</button>
        </div>
      </div>
    </Popover>

  {:else if kind === 'sse'}
    <div class="dsl-bar">
      <span class="dsl-status" class:dsl-live={streamOpen}>
        {streamOpen ? t('di.sse_live') : t('di.sse_ended')}
      </span>
      <span class="dsl-chip wb-mono wb-tabular">{totalCount}</span>
      <input type="text" class="dsl-inp" placeholder={t('di.filter_sse_ph')} bind:value={sseFilter} />
      <button type="button" class="dsl-btn" class:dsl-btn-on={sseMode === 'raw'} onclick={() => (sseMode = sseMode === 'table' ? 'raw' : 'table')}>
        {t('di.raw_text')}
      </button>
    </div>
    <div class="dsl-list" bind:this={listEl}>
      {#if filteredSse.length === 0}
        <div class="dsl-empty">{streamOpen ? t('di.sse_waiting') : t('di.sse_empty')}</div>
      {:else if sseMode === 'raw'}
        <pre class="dsl-insp-pre wb-mono">{filteredSse.map((e) => e.raw || `id: ${e.id || ''}\nevent: ${e.event || 'message'}\ndata: ${e.data || ''}\n`).join('\n')}</pre>
      {:else}
        <table class="dsl-table wb-mono">
          <thead>
            <tr><th>#</th><th>Event</th><th>ID</th><th>Data</th></tr>
          </thead>
          <tbody>
            {#each filteredSse as ev (ev.seq)}
              <tr>
                <td class="wb-tabular">{ev.seq}</td>
                <td>{ev.event || 'message'}</td>
                <td>{ev.id || '-'}</td>
                <td class="wb-break">{ev.data || ''}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      {/if}
    </div>

  {:else}
    <!-- TCP -->
    <div class="dsl-bar">
      <span class="dsl-status" class:dsl-live={streamOpen}>
        {streamOpen ? t('di.tcp_open') : t('di.tcp_closed')}
      </span>
      {#if tcpAppProto}<span class="dsl-chip wb-mono">{tcpAppProto}</span>{/if}
      <span class="dsl-chip wb-mono wb-tabular">{totalCount}</span>
      <input type="text" class="dsl-inp" placeholder={t('di.filter_tcp_ph')} bind:value={tcpFilter} />
      <button type="button" class="dsl-btn" class:dsl-btn-on={tcpMode === 'hex'} onclick={() => (tcpMode = tcpMode === 'text' ? 'hex' : 'text')}>
        {tcpMode === 'text' ? 'Hex' : 'Text'}
      </button>
    </div>
    <div class="dsl-list" bind:this={listEl}>
      {#if filteredTcp.length === 0}
        <div class="dsl-empty">{streamOpen ? t('di.tcp_waiting') : t('di.tcp_empty')}</div>
      {:else}
        {#each filteredTcp as ch (ch.seq)}
          {@const isSend = ch.dir === 'send' || ch.dir === 'up'}
          <div class="dsl-tcp-chunk">
            <div class="dsl-tcp-head wb-mono">
              <span>#{ch.seq} {isSend ? '↑' : '↓'} {formatBytes(ch.size)}</span>
              <button type="button" class="dsl-btn" onclick={() => copyText(ch.text || ch.hex || '')}>
                <Icon name="ic_action_copy" />
              </button>
            </div>
            <pre class="dsl-tcp-pre wb-mono">{tcpMode === 'hex'
              ? ch.hex || (ch.rawB64 ? bytesToHex(base64ToBytes(ch.rawB64)).replace(/(.{2})/g, '$1 ').trim() : bytesToHex(new TextEncoder().encode(ch.text || '')).replace(/(.{2})/g, '$1 ').trim())
              : ch.text || ''}</pre>
          </div>
        {/each}
      {/if}
    </div>
  {/if}
</div>

<style>
  .dsl {
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    background: var(--wb-surface-container-low);
  }

  .dsl-bar,
  .dsl-insp-bar {
    flex-shrink: 0;
    padding: 5px 8px;
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 5px;
    background: var(--wb-surface-container-lowest);
    border-bottom: 1px solid var(--wb-outline-variant);
  }

  .dsl-status {
    font-size: 11px;
    font-weight: 600;
    color: var(--wb-on-surface-variant);
  }

  .dsl-live {
    color: var(--wb-success);
  }

  .dsl-chip {
    font-size: 11px;
    padding: 0 6px;
    line-height: 20px;
    border-radius: var(--wb-r-xs);
    background: var(--wb-surface-container-high);
    color: var(--wb-on-surface-variant);
  }

  .dsl-warn {
    background: var(--wb-warning-container);
    color: var(--wb-on-warning-container);
  }

  .dsl-inp,
  .dsl-bar select,
  .dsl-send-row select {
    height: 24px;
    padding: 0 6px;
    border: 1px solid var(--wb-outline-variant);
    border-radius: var(--wb-r-xs);
    background: var(--wb-surface-container-low);
    color: var(--wb-on-surface);
    font-size: 11px;
  }

  .dsl-inp {
    flex: 1 1 auto;
    min-width: 90px;
  }

  .dsl-btn,
  .dsl-primary {
    height: 24px;
    padding: 0 7px;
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

  .dsl-btn :global(svg) {
    width: 12px;
    height: 12px;
  }

  .dsl-btn-on {
    background: var(--wb-primary-container);
    color: var(--wb-on-primary-container);
  }

  .dsl-btn-warn {
    background: var(--wb-warning-container);
    color: var(--wb-on-warning-container);
  }

  .dsl-primary {
    background: var(--wb-primary);
    color: var(--wb-on-primary);
    border-color: var(--wb-primary);
    font-weight: 600;
  }

  .dsl-right {
    margin-left: auto;
  }

  .dsl-holds,
  .dsl-send {
    flex-shrink: 0;
    padding: 6px 8px;
    border-bottom: 1px solid var(--wb-outline-variant);
    background: var(--wb-surface-container);
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .dsl-hold-card {
    border: 1px solid var(--wb-warning);
    border-radius: var(--wb-r-xs);
    padding: 6px;
    background: var(--wb-surface-container-lowest);
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .dsl-hold-head,
  .dsl-send-row {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 11px;
  }

  .dsl-hold-acts {
    margin-left: auto;
    display: inline-flex;
    gap: 4px;
  }

  .dsl-hold-edit,
  .dsl-send-ta {
    width: 100%;
    padding: 6px;
    border: 1px solid var(--wb-outline-variant);
    border-radius: var(--wb-r-xs);
    background: var(--wb-surface-container-low);
    color: var(--wb-on-surface);
    font-size: 12px;
    resize: vertical;
  }

  .dsl-hint {
    font-size: 11px;
    color: var(--wb-on-surface-variant);
    margin-right: auto;
  }

  .dsl-split {
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }

  .dsl-list {
    flex: 1 1 auto;
    min-height: 0;
    overflow: auto;
  }

  .dsl-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 12px;
  }

  .dsl-table th,
  .dsl-table td {
    padding: 5px 8px;
    text-align: left;
    border-bottom: 1px solid var(--wb-divider-subtle, var(--wb-outline-variant));
  }

  .dsl-table tbody tr {
    cursor: pointer;
  }

  .dsl-table tbody tr:hover {
    background: var(--wb-surface-container);
  }

  .dsl-row-sel {
    background: var(--wb-primary-container) !important;
  }

  .dsl-cell-txt {
    max-width: 320px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .dsl-chat {
    padding: 8px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .dsl-bubble {
    align-self: flex-start;
    max-width: 82%;
    padding: 6px 10px;
    border: 1px solid var(--wb-outline-variant);
    border-radius: var(--wb-r-md);
    background: var(--wb-surface-container-lowest);
    color: var(--wb-on-surface);
    text-align: left;
    cursor: pointer;
  }

  .dsl-bubble-send {
    align-self: flex-end;
    background: var(--wb-primary-container);
    color: var(--wb-on-primary-container);
  }

  .dsl-bubble-sel {
    outline: 2px solid var(--wb-primary);
  }

  .dsl-b-meta {
    display: flex;
    gap: 6px;
    font-size: 10px;
    opacity: 0.75;
    margin-bottom: 2px;
  }

  .dsl-b-txt {
    font-size: 12px;
    white-space: pre-wrap;
  }

  .dsl-insp {
    flex: 0 0 42%;
    min-height: 110px;
    border-top: 1px solid var(--wb-outline-variant);
    display: flex;
    flex-direction: column;
    background: var(--wb-surface-container-lowest);
  }

  .dsl-insp-pre,
  .dsl-tcp-pre {
    flex: 1 1 auto;
    min-height: 0;
    overflow: auto;
    margin: 0;
    padding: 8px 10px;
    font-size: 12px;
    white-space: pre-wrap;
    word-break: break-all;
    user-select: text;
  }

  .dsl-tcp-chunk {
    margin: 6px 8px;
    border: 1px solid var(--wb-outline-variant);
    border-radius: var(--wb-r-xs);
    overflow: hidden;
    background: var(--wb-surface-container-lowest);
  }

  .dsl-tcp-head {
    padding: 4px 8px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    background: var(--wb-surface-container);
    font-size: 11px;
    border-bottom: 1px solid var(--wb-outline-variant);
  }

  .dsl-pop {
    padding: 10px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    font-size: var(--wb-fs-xs);
  }

  .dsl-pop-title { font-weight: 600; }
  .dsl-pop-acts { display: flex; justify-content: flex-end; gap: 6px; }
  .dsl-empty { padding: 20px; text-align: center; font-size: var(--wb-fs-sm); color: var(--wb-on-surface-variant); }
  .wb-break { word-break: break-all; }
</style>
