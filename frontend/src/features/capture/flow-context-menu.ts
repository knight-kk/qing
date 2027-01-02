// ============================================================
// Complete 22-item Flow Context Menu builder & action runner
// Built on Phase 1 `showContextMenu`, `confirmDialog`, `nameDialog`,
// and `xwin.ts` signals (`qing.prefill`, `qing.ai.flowIds`, `qing.qr.url`).
// Ported from legacy `flow_context.js` (M1-Parity #20).
// Zero hardcoded CJK literals.
// ============================================================
import { postJSON } from '../../lib/api/http';
import { getFlowHost, type FlowSummary } from '../../lib/flow-filter';
import { t } from '../../lib/i18n.svelte';
import { openNativeWindow, type OpenWindowName } from '../../lib/shell';
import { copyText } from '../../lib/ui/clipboard';
import { showContextMenu, type ContextMenuItem } from '../../lib/ui/context-menu-types';
import { nameDialog } from '../../lib/ui/dialog-service';
import { toast, toastError } from '../../lib/ui/toast';
import {
  FAV_ROOT_FOLDER_ID,
  type FavFolder,
} from '../../lib/workbench-tree';
import { defineSignal, jsonCodec, stringCodec } from '../../lib/xwin';
import { flowPath, flowURL } from './flow-columns';
import {
  buildCurlCommand,
  buildDownloadCurlCommand,
  isDownloadableFlow,
} from './flow-codegen';
import {
  buildDiffFlowRef,
  diffBaseSignal,
  findPrevSameEndpoint,
  HIGHLIGHT_LABEL_KEYS,
  HIGHLIGHT_ORDER,
  type HighlightColor,
} from './flow-highlights';
import { exportFlowJson, exportFlowsArchive } from './flow-import-export';

// Cross-window handoff signals matching exact legacy JSON formats
export const prefillSignal = defineSignal<Record<string, unknown> | null>(
  'qing.prefill',
  jsonCodec<Record<string, unknown> | null>(null),
);

export const aiFlowIdsSignal = defineSignal<{
  at: number;
  flows: Array<{
    id: string;
    batch: string;
    method: string;
    url: string;
    statusCode: number;
    statusText: string;
    protocol: string;
    reqSize?: number;
    respSize?: number;
    durationMs?: number;
  }>;
} | null>('qing.ai.flowIds', jsonCodec(null));

export const qrUrlSignal = defineSignal<string | null>('qing.qr.url', stringCodec());

function hasHostFn(name: string): boolean {
  try {
    return typeof (window as unknown as Record<string, unknown>)[name] === 'function';
  } catch {
    return false;
  }
}

export function replayBlockReason(f: FlowSummary | null | undefined): string {
  if (!f) return t('fa.no_flow_selected');
  if (f.isWebSocket) return t('fa.ws_no_resend');
  if (f.method === 'CONNECT' || f.tunnel || f.scheme === 'socks5') return t('fa.tunnel_no_resend');
  const url = flowURL(f);
  if (!/^https?:\/\//i.test(url)) return t('fg.no_http_url');
  return '';
}

function buildSmartApiSummary(flows: readonly FlowSummary[]): string {
  return flows
    .map((f) => {
      const url = flowURL(f);
      const st = f.statusCode || 0;
      const dur = f.durationMs != null ? `${Math.round(f.durationMs)}ms` : '—';
      const sz = f.totalSize || (f.respSize || 0) + (f.reqSize || 0);
      return `${f.method} ${url} -> ${st} (${dur}, ${sz}B)`;
    })
    .join('\n');
}

function copyFieldValues(flows: readonly FlowSummary[], getter: (f: FlowSummary) => string, okLabel?: string): void {
  const vals: string[] = [];
  const seen = new Set<string>();
  for (const f of flows) {
    const v = getter(f);
    if (v && !seen.has(v)) {
      seen.add(v);
      vals.push(v);
    }
  }
  if (vals.length === 0) {
    toast(t('common.nothing_to_copy'));
    return;
  }
  copyText(vals.join('\n'), okLabel || t('common.copied'));
}

export function flowBreakpointPattern(f: FlowSummary): string {
  const raw = flowURL(f);
  try {
    const u = new URL(raw);
    const defaultPort = u.protocol === 'https:' ? '443' : '80';
    const host = u.port && u.port !== defaultPort ? `${u.hostname}:${u.port}` : u.hostname;
    return `${u.protocol}//${host}${u.pathname}`;
  } catch {
    return raw;
  }
}

export interface FlowContextMenuDeps {
  flows: FlowSummary[];
  allVisibleFlows: FlowSummary[];
  batchId: string;
  favFolders: FavFolder[];
  bookmarkedDomains: Set<string>;
  onSelectAll: () => void;
  onInvertSelection: () => void;
  onSelectSameHost: (host: string) => void;
  onOpenUrlView: (flow: FlowSummary) => void;
  onOpenCodeGen: (flow: FlowSummary) => void;
  onOpenReplayModal: (flows: FlowSummary[]) => void;
  onOpenEditResend: (flow: FlowSummary) => void;
  onOpenAutoHighlight: () => void;
  onApplyHighlight: (flows: FlowSummary[], color: HighlightColor) => void;
  onToggleRead: (flows: FlowSummary[], read: boolean) => void;
  onApplyRemark: (flows: FlowSummary[], remark: string) => void;
  onToggleBookmark: (hosts: string[], add: boolean) => void;
  onAddToFavFolder: (flows: FlowSummary[], folderId: string) => void;
  onDeleteFlows: (flows: FlowSummary[]) => void;
  onDiffChanged?: () => void;
}

const REWRITE_TYPES: ReadonlyArray<{ id: string; labelKey: string }> = [
  { id: 'redirect', labelKey: 'rw.type_redirect' },
  { id: 'mapLocal', labelKey: 'rw.type_map_local' },
  { id: 'modifyReq', labelKey: 'rw.type_mod_req' },
  { id: 'modifyResp', labelKey: 'rw.type_mod_resp' },
];

export function replayFlowsQuick(flows: readonly FlowSummary[], count: number): void {
  const playable = flows.filter((f) => replayBlockReason(f) === '');
  if (playable.length === 0) {
    toast(t('fa.no_flow_selected'));
    return;
  }
  void (async () => {
    try {
      if (playable.length === 1 && count === 1) {
        const res = await postJSON<{ ok?: boolean; error?: string }>('/api/replay', { ids: [playable[0].id] });
        if (res?.ok === false) toast(res.error || t('fa.unknown_error'));
        else toast(t('fa.resent_one_id', { idPart: '' }));
        return;
      }
      const ids: string[] = [];
      for (let i = 0; i < count; i++) {
        for (const f of playable) ids.push(f.id);
      }
      const res = await postJSON<{ ok?: number; failed?: number }>('/api/replay-batch', {
        ids,
        concurrency: 4,
      });
      toast(t('fa.batch_resend_ok', { ok: res?.ok ?? ids.length }));
    } catch (err) {
      toastError(t('fa.resend_failed_msg', { msg: err instanceof Error ? err.message : String(err) }), err);
    }
  })();
}

function sendPrefill(kind: string, value: string | Record<string, unknown>, winFn: OpenWindowName, id?: string): void {
  const payload =
    typeof value === 'object'
      ? { kind, ts: Date.now(), ...value }
      : { kind, value: String(value), ts: Date.now() };
  prefillSignal.set(payload);
  void openNativeWindow(winFn, id, {
    onUnavailable: () => toast(t('qsc.no_standalone_win', { kind })),
  });
}

function openAiForFlows(flows: readonly FlowSummary[], batchId: string): void {
  aiFlowIdsSignal.set({
    at: Date.now(),
    flows: flows.map((f) => ({
      id: f.id,
      batch: batchId,
      method: f.method || '',
      url: flowURL(f),
      statusCode: f.statusCode || 0,
      statusText: f.statusText || '',
      protocol: f.protocol || '',
      reqSize: f.reqSize,
      respSize: f.respSize,
      durationMs: f.durationMs,
    })),
  });
  void openNativeWindow('openAIWindow', undefined, {
    onUnavailable: () => toast(t('fx.no_ai_win')),
  });
}

function openDiffPair(left: ReturnType<typeof buildDiffFlowRef>, right: ReturnType<typeof buildDiffFlowRef>): void {
  const openDiff = (window as unknown as Record<string, unknown>).openDiffWithIntent;
  if (typeof openDiff === 'function') {
    (openDiff as (intent: { left: typeof left; right: typeof right }) => void)({ left, right });
  } else {
    void openNativeWindow('openDiffWindow', undefined, {
      onUnavailable: () => toast(t('qsc.no_standalone_win', { kind: t('fx.diff') })),
    });
  }
}

export function buildFlowContextMenuItems(deps: FlowContextMenuDeps): ContextMenuItem[] {
  const { flows, allVisibleFlows, batchId } = deps;
  if (flows.length === 0) return [];
  const primary = flows[0];
  const isMulti = flows.length > 1;
  const singleWhy = t('fx.single_only');
  const httpFlows = flows.filter((f) => /^https?:\/\//i.test(flowURL(f)));
  const hosts = Array.from(new Set(flows.map((f) => getFlowHost(f)).filter(Boolean)));
  const replayable = flows.some((f) => replayBlockReason(f) === '');
  const isWs = Boolean(primary.isWebSocket);
  const reqCt = (primary.reqContentType || '').toLowerCase();
  const respCt = (primary.respContentType || '').toLowerCase();
  const isGrpc = Boolean(primary.isGrpc || reqCt.includes('grpc') || respCt.includes('grpc'));
  const isPb = Boolean(reqCt.includes('protobuf') || respCt.includes('protobuf'));
  const allBookmarked =
    hosts.length > 0 && hosts.every((h) => deps.bookmarkedDomains.has(h.toLowerCase()));
  const allRead = flows.every((f) => Boolean(f.read));
  const commonHl = flows.every((f) => (f.highlight || '') === (primary.highlight || ''))
    ? ((primary.highlight || '') as HighlightColor)
    : ('' as HighlightColor);
  const diffBase = diffBaseSignal.get();
  const primaryRef = buildDiffFlowRef(primary, batchId);
  const isBase = Boolean(diffBase && diffBase.id === primaryRef.id && diffBase.batch === primaryRef.batch);
  const prevSame = findPrevSameEndpoint(primary, allVisibleFlows);

  // 12-item Copy submenu
  const copySub: ContextMenuItem[] = [
    {
      label: 'URL',
      hidden: !flows.some((f) => Boolean(flowURL(f))),
      action: () => copyFieldValues(flows, (f) => flowURL(f)),
    },
    {
      label: t('dl.copy_url_btn'),
      hidden: !flows.some((f) => isDownloadableFlow(f)),
      action: () => copyFieldValues(flows.filter(isDownloadableFlow), (f) => flowURL(f)),
    },
    {
      label: t('dl.copy_curl_btn'),
      hidden: !flows.some((f) => isDownloadableFlow(f)),
      action: () => copyFieldValues(flows.filter(isDownloadableFlow), buildDownloadCurlCommand),
    },
    {
      label: t('fx.domain'),
      hidden: hosts.length === 0,
      action: () => copyFieldValues(flows, (f) => getFlowHost(f)),
    },
    {
      label: t('fc.path'),
      hidden: !flows.some((f) => Boolean(flowPath(f))),
      action: () => copyFieldValues(flows, (f) => flowPath(f)),
    },
    {
      label: t('fc.server_ip'),
      hidden: !flows.some((f) => Boolean(f.serverIP)),
      action: () => copyFieldValues(flows, (f) => f.serverIP || ''),
    },
    {
      label: t('fx.client_ip'),
      hidden: !flows.some((f) => Boolean(f.clientIP)),
      action: () => copyFieldValues(flows, (f) => f.clientIP || ''),
    },
    {
      label: t('fx.server_addr'),
      hidden: !flows.some((f) => Boolean(f.serverIP)),
      action: () =>
        copyFieldValues(flows, (f) =>
          f.serverIP ? `${f.serverIP}${f.serverPort ? `:${f.serverPort}` : ''}` : '',
        ),
    },
    {
      label: t('fx.client_addr'),
      hidden: !flows.some((f) => Boolean(f.clientAddr || f.clientIP)),
      action: () =>
        copyFieldValues(flows, (f) =>
          f.clientAddr || (f.clientIP ? `${f.clientIP}${f.clientPort ? `:${f.clientPort}` : ''}` : ''),
        ),
    },
    {
      label: t('fx.line'),
      action: () =>
        copyFieldValues(flows, (f) => `${f.id}\t${f.method}\t${f.statusCode}\t${flowURL(f)}`),
    },
    {
      label: t('fl.find_note'),
      hidden: !flows.some((f) => Boolean(f.remark)),
      action: () => copyFieldValues(flows, (f) => f.remark || ''),
    },
    {
      label: t('fx.summary'),
      action: () => copyText(buildSmartApiSummary(flows)),
    },
  ];

  // Select submenu
  const selectSub: ContextMenuItem[] = [
    { label: t('fx.select_all'), shortcut: 'Ctrl+A', action: () => deps.onSelectAll() },
    { label: t('fx.select_invert'), action: () => deps.onInvertSelection() },
    {
      label: t('fx.select_same_host'),
      disabled: !primary.host && !getFlowHost(primary),
      action: () => deps.onSelectSameHost(getFlowHost(primary)),
    },
  ];

  // View submenu
  const viewSub: ContextMenuItem[] = [
    {
      testId: 'ctx-view-url',
      label: 'URL',
      shortcut: 'Ctrl+U',
      disabled: !flowURL(primary),
      action: () => deps.onOpenUrlView(primary),
    },
    {
      testId: 'ctx-view-codegen',
      label: t('fx.codegen'),
      shortcut: 'Alt+S',
      action: () => deps.onOpenCodeGen(primary),
    },
    {
      label: t('fx.qr'),
      shortcut: 'Alt+U',
      disabled: !/^https?:\/\//i.test(flowURL(primary)) || !hasHostFn('openQRWindow'),
      action: () => {
        qrUrlSignal.set(flowURL(primary));
        void openNativeWindow('openQRWindow', undefined, {
          onUnavailable: () => toast(t('fx.no_qr_win')),
        });
      },
    },
  ];

  // Diff submenu
  const diffSub: ContextMenuItem[] = [
    {
      label: t('fx.diff_set_base'),
      checked: isBase,
      action: () => {
        diffBaseSignal.set(primaryRef);
        deps.onDiffChanged?.();
      },
    },
    {
      label: diffBase
        ? t('fx.diff_with_base_named', { target: `${diffBase.method} ${diffBase.path || diffBase.id}` })
        : t('fx.diff_with_base'),
      disabled: !diffBase || isBase,
      action: () => {
        if (diffBase) openDiffPair(diffBase, primaryRef);
      },
    },
    { kind: 'separator' },
    {
      label: t('fx.diff_with_prev'),
      disabled: !prevSame,
      action: () => {
        if (prevSame) openDiffPair(buildDiffFlowRef(prevSame, batchId), primaryRef);
      },
    },
    ...(diffBase
      ? [
          { kind: 'separator' as const },
          {
            label: t('fx.diff_clear_base'),
            action: () => {
              diffBaseSignal.set(null);
              deps.onDiffChanged?.();
            },
          },
        ]
      : []),
  ];

  // Export submenu
  const exportSub: ContextMenuItem[] = [
    {
      label: 'HAR',
      action: () => void exportFlowsArchive('har', flows.map((f) => f.id), batchId),
    },
    {
      label: t('fx.flow_archive'),
      action: () => void exportFlowsArchive('flow', flows.map((f) => f.id), batchId),
    },
    {
      label: isMulti ? t('fx.batch_json_body') : t('fx.single_json_body'),
      action: () => void exportFlowJson(flows, batchId),
    },
  ];

  // Highlight submenu
  const hlColors: HighlightColor[] = HIGHLIGHT_ORDER.filter((c) => c !== '');
  const highlightSub: ContextMenuItem[] = [
    ...hlColors.map((c, idx) => ({
      label: t(HIGHLIGHT_LABEL_KEYS[c] as Parameters<typeof t>[0]),
      checked: commonHl === c,
      shortcut: c === 'strike' ? 'Alt+-' : `Alt+${idx + 1}`,
      action: () => deps.onApplyHighlight(flows, c),
    })),
    { kind: 'separator' },
    {
      label: t('fx.mark_read'),
      checked: allRead,
      action: () => deps.onToggleRead(flows, !allRead),
    },
    { kind: 'separator' },
    {
      label: t('fx.reset'),
      shortcut: 'Alt+0',
      action: () => deps.onApplyHighlight(flows, ''),
    },
    {
      testId: 'ctx-highlight-auto',
      label: t('fx.auto'),
      action: () => deps.onOpenAutoHighlight(),
    },
  ];

  // Add to submenu (multi favorite folders + API Collection)
  const addToSub: ContextMenuItem[] = [
    ...deps.favFolders.map((fo) => {
      const folderName = fo.builtin ? t('fx.my_favorites') : fo.name;
      const inSet = new Set(fo.items.map((it) => it.id));
      const allIn = flows.every((f) => inSet.has(f.id));
      return {
        testId: fo.builtin ? 'ctx-addto-fav-root' : undefined,
        label: folderName,
        checked: allIn,
        disabled: allIn,
        action: () => deps.onAddToFavFolder(flows, fo.id || FAV_ROOT_FOLDER_ID),
      };
    }),
    { kind: 'separator' },
    {
      label: t('fx.api_collection'),
      action: () =>
        sendPrefill(
          'rest-coll',
          {
            method: primary.method,
            url: flowURL(primary),
            headers: primary.reqHeaders || [],
            body: primary.reqBody || '',
          },
          'openToolPageWindow',
          'rest',
        ),
    },
  ];

  const items: ContextMenuItem[] = [
    {
      id: 'ctx-curl',
      label: t('fx.copy_curl'),
      shortcut: 'Ctrl+Shift+C',
      hidden: httpFlows.length === 0,
      action: () => {
        const cmds = httpFlows.map(buildCurlCommand).filter(Boolean);
        if (cmds.length === 0) toast(t('fg.no_http_url'));
        else copyText(cmds.join('\n\n'), cmds.length > 1 ? t('fg.copied_curl_multi', { n: cmds.length, skipPart: '' }) : t('fg.copied_curl'));
      },
    },
    { id: 'ctx-copy', label: t('common.copy'), submenu: copySub },
    { id: 'ctx-select', label: t('fx.select'), submenu: selectSub },
    {
      id: 'ctx-view',
      testId: 'ctx-view',
      label: t('fx.view'),
      disabled: isMulti,
      tip: isMulti ? singleWhy : undefined,
      submenu: viewSub,
    },
    flows.length === 2
      ? {
          id: 'ctx-diff',
          label: t('fx.diff'),
          action: () => openDiffPair(buildDiffFlowRef(flows[0], batchId), buildDiffFlowRef(flows[1], batchId)),
        }
      : {
          id: 'ctx-diff',
          label: t('fx.diff'),
          disabled: flows.length > 2,
          tip: flows.length > 2 ? t('fx.diff_max_two') : undefined,
          submenu: diffSub,
        },
    { id: 'ctx-export', label: t('fx.export'), submenu: exportSub },
    { kind: 'separator' },
    {
      id: 'ctx-edit',
      testId: 'ctx-edit',
      label: isWs && !replayable ? t('rws.open_ws_in_wb') : t('fx.edit'),
      shortcut: 'Ctrl+Shift+Enter',
      hidden: !isMulti && !replayable && !isWs,
      disabled: isMulti,
      tip: isMulti ? singleWhy : undefined,
      action: () => deps.onOpenEditResend(primary),
    },
    {
      id: 'ctx-replay',
      testId: 'ctx-replay',
      label: t('fa.resend'),
      hidden: !replayable,
      submenu: [
        ...[1, 2, 3, 4, 5].map((n) => ({
          label: t('fx.times_n', { n }),
          action: () => replayFlowsQuick(flows, n),
        })),
        { kind: 'separator' as const },
        {
          testId: 'ctx-replay-custom',
          label: `${t('common.custom')}…`,
          action: () => deps.onOpenReplayModal(flows),
        },
      ],
    },
    {
      id: 'ctx-grpc',
      label: t('fx.replay_grpc'),
      hidden: isMulti || !isGrpc,
      action: () => sendPrefill('grpc', { id: primary.id, url: flowURL(primary) }, 'openProtobufWindow'),
    },
    {
      id: 'ctx-protolab',
      label: t('fx.send_proto_lab'),
      hidden: isMulti || (!isGrpc && !isPb),
      action: () => sendPrefill('protobuf', { id: primary.id, url: flowURL(primary) }, 'openProtobufWindow'),
    },
    {
      id: 'ctx-remark',
      label: t('fx.add_remark'),
      action: () => {
        void (async () => {
          const next = await nameDialog({
            title: t('fx.add_remark'),
            initialValue: primary.remark || '',
            allowEmpty: true,
          });
          if (next === null) return;
          deps.onApplyRemark(flows, next);
        })();
      },
    },
    { kind: 'separator' },
    {
      id: 'ctx-ssl',
      label: t('fx.ssl_proxy'),
      hidden: hosts.length === 0,
      submenu: [
        {
          label: isMulti ? t('fx.bypass_hosts') : t('fx.bypass_host'),
          action: () => sendPrefill('sslskip', { values: hosts }, 'openSSLWindow'),
        },
      ],
    },
    {
      id: 'ctx-mirror',
      label: t('fl.itc_mirror'),
      disabled: isMulti || !hasHostFn('openMirrorWindow'),
      tip: isMulti ? singleWhy : undefined,
      action: () => sendPrefill('mirror', getFlowHost(primary), 'openMirrorWindow'),
    },
    {
      id: 'ctx-gateway',
      label: t('fl.itc_gate'),
      submenu: [
        {
          label: t('fx.new_rule'),
          disabled: !hasHostFn('openGatewayWindow'),
          action: () => sendPrefill('gateway', getFlowHost(primary), 'openGatewayWindow'),
        },
        {
          label: t('fx.manage_rules'),
          disabled: !hasHostFn('openGatewayWindow'),
          action: () =>
            void openNativeWindow('openGatewayWindow', undefined, {
              onUnavailable: () => toast(t('fx.no_gw_win')),
            }),
        },
      ],
    },
    {
      id: 'ctx-script',
      label: t('fl.itc_script'),
      disabled: isMulti || !hasHostFn('openScriptWindow'),
      tip: isMulti ? singleWhy : undefined,
      action: () => sendPrefill('script', getFlowHost(primary), 'openScriptWindow'),
    },
    {
      id: 'ctx-rewrite',
      label: t('fl.itc_rewrite'),
      disabled: isMulti,
      tip: isMulti ? singleWhy : undefined,
      submenu: REWRITE_TYPES.map((rt) => ({
        label: t(rt.labelKey as Parameters<typeof t>[0]),
        action: () =>
          sendPrefill('rewrite', { type: rt.id, url: flowURL(primary) }, 'openRewriteWindow'),
      })),
    },
    {
      id: 'ctx-bp',
      label: t('fl.itc_breakpoint'),
      disabled: isMulti,
      tip: isMulti ? singleWhy : undefined,
      action: () => sendPrefill('breakpoint', flowBreakpointPattern(primary), 'openBreakpointWindow'),
    },
    {
      id: 'ctx-ai',
      label: t('fx.ai_action'),
      shortcut: 'Ctrl+Shift+I',
      disabled: !hasHostFn('openAIWindow'),
      tip: !hasHostFn('openAIWindow') ? t('fx.no_ai_win') : undefined,
      action: () => openAiForFlows(flows, batchId),
    },
    { kind: 'separator' },
    { id: 'ctx-highlight', testId: 'ctx-highlight', label: t('fl.find_highlight'), submenu: highlightSub },
    {
      id: 'ctx-bookmark',
      label: allBookmarked ? t('fx.remove_bookmark') : t('fx.add_bookmark'),
      disabled: hosts.length === 0,
      action: () => deps.onToggleBookmark(hosts, !allBookmarked),
    },
    { id: 'ctx-addto', testId: 'ctx-addto', label: t('fx.add_to'), submenu: addToSub },
    { kind: 'separator' },
    {
      id: 'ctx-del',
      label: t('common.delete'),
      shortcut: 'Delete',
      danger: true,
      action: () => deps.onDeleteFlows(flows),
    },
  ];

  return items;
}

export function openFlowContextMenu(x: number, y: number, deps: FlowContextMenuDeps): void {
  const items = buildFlowContextMenuItems(deps);
  if (items.length === 0) return;
  showContextMenu(x, y, items, {
    id: 'wb-flow-context-menu',
    testId: 'wb-flow-context-menu',
    ariaLabel: t('tool.workbench'),
    minWidth: 210,
  });
}
