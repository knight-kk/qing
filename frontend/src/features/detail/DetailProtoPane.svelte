<script lang="ts">
  // Protocol Decoder Pane: Protobuf / gRPC / gRPC-Web / GraphQL / MessagePack / CBOR / DNS
  // Lazy-loaded via dynamic import().
  import type { Snippet } from 'svelte';
  import type { FlowDetail } from '../../lib/flow-detail';
  import { t } from '../../lib/i18n.svelte';
  import { copyText } from '../../lib/ui/clipboard';
  import Icon from '../../lib/ui/Icon.svelte';
  import { toast, toastError } from '../../lib/ui/toast';
  import { fetchBodyBytes, fetchFlowCBOR, fetchFlowDNS } from '../workbench/detail-api';
  import { base64ToBytes } from './form-multipart';
  import { protoDecode, protoMatch, protoReflectionFetch, protoTree } from './proto-api';
  import {
    decodeCBOR,
    decodeDnsPacket,
    decodeMessagePack,
    decodeProtobufWire,
    extractGraphQLPayload,
    stripGrpcFrame,
    type DnsPacket,
    type ProtoWireField,
  } from './protocol-decoders';
  import type { ProtoPaneMode } from './detail-tabs';

  interface Props {
    flow: FlowDetail;
    side: 'req' | 'resp';
    mode: ProtoPaneMode;
    text?: string;
    contentType?: string;
    leftSlot?: Snippet;
    onJumpTool?: (toolId: string, ctx?: Record<string, unknown>) => void;
  }

  let {
    flow,
    side,
    mode,
    text = '',
    contentType = '',
    leftSlot,
    onJumpTool,
  }: Props = $props();

  // ---- Protobuf / gRPC state ----
  let messages = $state<string[]>([]);
  let selectedMessage = $state('');
  let protoFormat = $state<'raw' | 'grpc' | 'grpc-web' | 'grpc-web-text'>('grpc');
  let decodedJson = $state('');
  let wireFields = $state<ProtoWireField[]>([]);
  let protoError = $state('');
  let protoLoading = $state(false);
  let reflTarget = $state('');

  // ---- MessagePack / CBOR / DNS state ----
  let binJson = $state('');
  let binError = $state('');
  let binLoading = $state(false);
  let dnsData = $state<DnsPacket | Record<string, unknown> | null>(null);

  let gql = $derived(mode === 'graphql' ? extractGraphQLPayload(text) : null);

  function inferProtoFormat(): 'raw' | 'grpc' | 'grpc-web' | 'grpc-web-text' {
    const low = contentType.toLowerCase();
    if (low.includes('grpc-web-text')) return 'grpc-web-text';
    if (low.includes('grpc-web')) return 'grpc-web';
    if (low.includes('grpc') || flow.isGrpc) return 'grpc';
    return 'raw';
  }

  $effect(() => {
    protoFormat = inferProtoFormat();
    reflTarget = flow.host || '';
  });

  let decodeSeq = 0;

  async function runProtoDecode(msgOverride?: string): Promise<void> {
    const seq = ++decodeSeq;
    protoLoading = true;
    protoError = '';
    decodedJson = '';
    wireFields = [];
    try {
      const targetMsg = msgOverride ?? selectedMessage;
      const res = await protoDecode({
        flowId: flow.id,
        side,
        message: targetMsg || undefined,
        format: protoFormat,
      });
      if (seq !== decodeSeq) return;
      if (res.error) {
        protoError = res.error;
      } else if (res.json) {
        decodedJson = res.json;
      } else if (res.data !== undefined) {
        decodedJson = JSON.stringify(res.data, null, 2);
      }
      if (res.message && !selectedMessage) selectedMessage = res.message;
    } catch (err) {
      if (seq !== decodeSeq) return;
      protoError = err instanceof Error ? err.message : String(err);
    }

    // Wire-format fallback when schema decode returns empty or fails
    if (!decodedJson) {
      try {
        const bytesRes = await fetchBodyBytes(flow.id, side, { start: 0, end: 131071 });
        if (seq !== decodeSeq) return;
        const raw = bytesRes.bytes;
        const unwrapped =
          protoFormat === 'grpc' || protoFormat === 'grpc-web' ? stripGrpcFrame(raw)?.payload ?? raw : raw;
        wireFields = decodeProtobufWire(unwrapped);
      } catch {
        /* ignore fallback error */
      }
    }
    if (seq === decodeSeq) protoLoading = false;
  }

  $effect(() => {
    if (mode !== 'proto') return;
    let cancelled = false;
    void Promise.all([
      protoTree().catch(() => ({ messages: [] as string[] })),
      protoMatch(flow.host || '', flow.path || '').catch(
        (): { message?: string; reqMessage?: string; respMessage?: string } => ({}),
      ),
    ]).then(([tree, match]) => {
      if (cancelled) return;
      messages = tree.messages ?? [];
      const autoMsg =
        (side === 'req' ? match.reqMessage : match.respMessage) || match.message || '';
      if (autoMsg) selectedMessage = autoMsg;
      void runProtoDecode(autoMsg);
    });
    return () => {
      cancelled = true;
    };
  });

  async function handleReflectionFetch(): Promise<void> {
    if (!reflTarget.trim()) return;
    protoLoading = true;
    try {
      await protoReflectionFetch(reflTarget.trim(), flow.scheme === 'https');
      const tree = await protoTree();
      messages = tree.messages ?? [];
      toast(t('pb.compiled_ok', { n: messages.length }));
      await runProtoDecode();
    } catch (err) {
      toastError(err);
    } finally {
      protoLoading = false;
    }
  }

  // ---- MessagePack / CBOR / DNS Loader ----
  $effect(() => {
    if (mode !== 'msgpack' && mode !== 'cbor' && mode !== 'dns') return;
    const ctrl = new AbortController();
    binLoading = true;
    binError = '';
    binJson = '';
    dnsData = null;

    if (mode === 'dns') {
      void fetchFlowDNS(flow.id, ctrl.signal)
        .then((res) => {
          if (ctrl.signal.aborted) return;
          dnsData = res;
          binLoading = false;
        })
        .catch(async () => {
          if (ctrl.signal.aborted) return;
          try {
            const b = await fetchBodyBytes(flow.id, side, { start: 0, end: 65535, signal: ctrl.signal });
            dnsData = decodeDnsPacket(b.bytes, flow.scheme === 'tcp');
          } catch (err) {
            binError = err instanceof Error ? err.message : String(err);
          } finally {
            binLoading = false;
          }
        });
    } else if (mode === 'cbor') {
      void fetchFlowCBOR(flow.id, side, ctrl.signal)
        .then((res) => {
          if (ctrl.signal.aborted) return;
          if (res.ok) binJson = JSON.stringify(res.value, null, 2);
          else binError = res.error || t('detail.decode_no_format');
          binLoading = false;
        })
        .catch(async () => {
          if (ctrl.signal.aborted) return;
          try {
            const b = await fetchBodyBytes(flow.id, side, { start: 0, end: 262143, signal: ctrl.signal });
            binJson = JSON.stringify(decodeCBOR(b.bytes), null, 2);
          } catch (err) {
            binError = err instanceof Error ? err.message : String(err);
          } finally {
            binLoading = false;
          }
        });
    } else {
      const b64 = side === 'req' ? flow.reqBodyBase64 : flow.respBodyBase64;
      const run = async (): Promise<void> => {
        try {
          const raw = b64
            ? base64ToBytes(b64)
            : (await fetchBodyBytes(flow.id, side, { start: 0, end: 262143, signal: ctrl.signal })).bytes;
          binJson = JSON.stringify(decodeMessagePack(raw), null, 2);
        } catch (err) {
          binError = err instanceof Error ? err.message : String(err);
        } finally {
          if (!ctrl.signal.aborted) binLoading = false;
        }
      };
      void run();
    }

    return () => ctrl.abort();
  });
</script>

<div class="dpt" data-testid={`detail-proto-${mode}-${side}`}>
  {#if mode === 'graphql'}
    <div class="dpt-bar">
      <div class="dpt-left">
        {#if leftSlot}
          {@render leftSlot()}
        {/if}
      </div>
      <div class="dpt-tools">
        <span class="dpt-chip wb-mono">GraphQL</span>
        {#if gql?.operationName}
          <span class="dpt-chip dpp-op wb-mono">{gql.operationName}</span>
        {/if}
        {#if gql}
          <button type="button" class="dpt-btn" onclick={() => copyText(gql.query)}>
            <Icon name="ic_action_copy" />
            <span>Query</span>
          </button>
        {/if}
      </div>
    </div>
    {#if !gql}
      <div class="dpt-empty">{t('detail.graphql_parse_fail')}</div>
    {:else}
      <div class="dpt-scroll">
        <div class="dpt-sec-lbl">Query</div>
        <pre class="dpt-pre wb-mono">{gql.query}</pre>
        {#if gql.variables}
          <div class="dpt-sec-lbl">Variables</div>
          <pre class="dpt-pre wb-mono">{typeof gql.variables === 'string' ? gql.variables : JSON.stringify(gql.variables, null, 2)}</pre>
        {/if}
      </div>
    {/if}

  {:else if mode === 'proto'}
    <div class="dpt-bar">
      <div class="dpt-left">
        {#if leftSlot}
          {@render leftSlot()}
        {/if}
      </div>
      <div class="dpt-tools">
        <select bind:value={protoFormat} onchange={() => void runProtoDecode()} aria-label="Format">
          <option value="grpc">{t('pb.lab_fmt_grpc')}</option>
          <option value="raw">{t('pb.lab_fmt_raw')}</option>
          <option value="grpc-web">{t('pb.lab_fmt_web')}</option>
          <option value="grpc-web-text">{t('pb.lab_fmt_web_text')}</option>
        </select>
        <select
          bind:value={selectedMessage}
          onchange={() => void runProtoDecode()}
          aria-label="Message"
        >
          <option value="">{t('pb.lab_auto_msg')}</option>
          {#each messages as m (m)}
            <option value={m}>{m}</option>
          {/each}
        </select>
        <input type="text" class="dpt-inp wb-mono" placeholder="host:port" bind:value={reflTarget} />
        <button type="button" class="dpt-btn" onclick={() => void handleReflectionFetch()}>
          {t('pb.refl_fetch')}
        </button>
        {#if onJumpTool}
          <button
            type="button"
            class="dpt-btn"
            onclick={() => onJumpTool?.('grpc', { flowId: flow.id, message: selectedMessage })}
          >
            {t('pb.open_in_grpc')}
          </button>
          <button
            type="button"
            class="dpt-btn"
            onclick={() => onJumpTool?.('protobuf', { flowId: flow.id, side, message: selectedMessage })}
          >
            {t('pb.open_in_lab')}
          </button>
        {/if}
      </div>
    </div>

    <div class="dpt-scroll">
      {#if protoLoading}
        <div class="dpt-empty">{t('fl.loading')}</div>
      {:else if decodedJson}
        <div class="dpt-subbar">
          <span class="wb-mono">{selectedMessage || 'Protobuf'}</span>
          <button type="button" class="dpt-btn" onclick={() => copyText(decodedJson)}>
            <Icon name="ic_action_copy" />
          </button>
        </div>
        <pre class="dpt-pre wb-mono">{decodedJson}</pre>
      {:else}
        {#if protoError}
          <div class="dpt-err">{protoError}</div>
        {/if}
        {#if wireFields.length > 0}
          <table class="dpt-table wb-mono">
            <thead>
              <tr><th>#</th><th>Wire</th><th>Value</th></tr>
            </thead>
            <tbody>
              {#each wireFields as wf, wi (`wf-${wi}-${wf.fieldNumber}`)}
                <tr>
                  <td>{wf.fieldNumber}</td>
                  <td>{wf.wireName}</td>
                  <td class="wb-break">{wf.value}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        {:else}
          <div class="dpt-empty">{t('pb.err_decode_failed')}</div>
        {/if}
      {/if}
    </div>

  {:else if mode === 'dns'}
    <div class="dpt-bar">
      <div class="dpt-left">
        {#if leftSlot}
          {@render leftSlot()}
        {/if}
      </div>
      <div class="dpt-tools">
        <span class="dpt-chip wb-mono">DNS</span>
        {#if dnsData}
          <button type="button" class="dpt-btn" onclick={() => copyText(JSON.stringify(dnsData, null, 2))}>
            <Icon name="ic_action_copy" />
          </button>
        {/if}
      </div>
    </div>
    <div class="dpt-scroll">
      {#if binLoading}
        <div class="dpt-empty">{t('fl.loading')}</div>
      {:else if binError}
        <div class="dpt-err">{binError}</div>
      {:else if dnsData}
        <pre class="dpt-pre wb-mono">{JSON.stringify(dnsData, null, 2)}</pre>
      {:else}
        <div class="dpt-empty">{t('df.kv_empty')}</div>
      {/if}
    </div>

  {:else}
    <!-- MessagePack / CBOR -->
    <div class="dpt-bar">
      <div class="dpt-left">
        {#if leftSlot}
          {@render leftSlot()}
        {/if}
      </div>
      <div class="dpt-tools">
        <span class="dpt-chip wb-mono">{mode === 'cbor' ? 'CBOR' : 'MessagePack'}</span>
        {#if binJson}
          <button type="button" class="dpt-btn" onclick={() => copyText(binJson)}>
            <Icon name="ic_action_copy" />
          </button>
        {/if}
      </div>
    </div>
    <div class="dpt-scroll">
      {#if binLoading}
        <div class="dpt-empty">{t('fl.loading')}</div>
      {:else if binError}
        <div class="dpt-err">{binError}</div>
      {:else if binJson}
        <pre class="dpt-pre wb-mono">{binJson}</pre>
      {:else}
        <div class="dpt-empty">{t('df.kv_empty')}</div>
      {/if}
    </div>
  {/if}
</div>

<style>
  .dpt {
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    background: var(--wb-surface-container-low);
  }

  .dpt-bar {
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

  .dpt-left {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    flex-shrink: 0;
  }

  .dpt-tools {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
  }

  .dpt-subbar {
    flex-shrink: 0;
    padding: 4px 10px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 5px;
    background: var(--wb-surface-container-lowest);
    border-bottom: 1px solid var(--wb-outline-variant);
  }

  .dpt-bar select,
  .dpt-inp {
    height: 24px;
    padding: 0 6px;
    border: 1px solid var(--wb-outline-variant);
    border-radius: var(--wb-r-xs);
    background: var(--wb-surface-container-low);
    color: var(--wb-on-surface);
    font-size: 11px;
    max-width: 180px;
  }

  .dpt-btn {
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

  .dpt-btn :global(svg) {
    width: 12px;
    height: 12px;
  }

  .dpt-chip {
    font-size: 11px;
    padding: 0 6px;
    line-height: 20px;
    border-radius: var(--wb-r-xs);
    background: var(--wb-primary-container);
    color: var(--wb-on-primary-container);
    font-weight: 600;
  }

  .dpt-scroll {
    flex: 1 1 auto;
    min-height: 0;
    overflow: auto;
  }

  .dpt-sec-lbl {
    padding: 6px 10px 2px;
    font-size: 11px;
    font-weight: 600;
    color: var(--wb-on-surface-variant);
  }

  .dpt-pre {
    margin: 0;
    padding: 8px 10px;
    font-size: 12px;
    line-height: 1.5;
    white-space: pre-wrap;
    word-break: break-all;
    user-select: text;
    color: var(--wb-on-surface);
  }

  .dpt-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 12px;
  }

  .dpt-table th,
  .dpt-table td {
    padding: 5px 10px;
    text-align: left;
    border-bottom: 1px solid var(--wb-divider-subtle, var(--wb-outline-variant));
  }

  .dpt-err {
    padding: 6px 10px;
    font-size: 11px;
    color: var(--wb-error);
    background: var(--wb-error-container);
  }

  .dpp-op {
    background: var(--wb-tertiary-container);
    color: var(--wb-on-tertiary-container);
  }

  .dpt-empty {
    padding: 20px;
    text-align: center;
    font-size: var(--wb-fs-sm);
    color: var(--wb-on-surface-variant);
  }

  .wb-break {
    word-break: break-all;
  }
</style>
