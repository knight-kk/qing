// ============================================================
// 32+ column specification, sorting, reordering, resizing, header
// context menu builder, and /api/listui persistence (M1-Parity #20).
// Ported from legacy `flow_columns.js` + `flow_columns_ui.js`.
// Zero hardcoded CJK literals.
// ============================================================
import {
  flowURL,
  getFlowDeviceKey,
  getFlowHost,
  getFlowSourceKey,
  getHeaderValue,
  type FlowSummary,
  type StorageLike,
} from '../../lib/flow-filter';
import { parseFlowNumId } from '../../lib/flow-store';
import type { I18nKey } from '../../lib/i18n.svelte';
import type { ContextMenuItem } from '../../lib/ui/context-menu-types';
import type { IconName } from '../../lib/ui/icon-names';

export { flowURL, getHeaderValue };

export type ColumnTranslator = (key: I18nKey, params?: Record<string, string | number>) => string;
const fallbackTranslate: ColumnTranslator = (key) => key;

export const COL_STORE_KEY = 'qing.columns';

export type ColumnGroupKey = 'addr' | 'time' | 'size' | 'header' | 'unsupported';

export interface FlowColumnSpec {
  key: string;
  labelKey?: string;
  staticLabel?: string;
  width: number;
  minWidth?: number;
  /** Legacy default visibility flag (kept for reference). */
  legacyDef: boolean;
  /** New Precision Workbench default visibility for fresh users. */
  precisionDef: boolean;
  group?: ColumnGroupKey;
  pinned?: boolean;
  disabled?: boolean;
  noteKey?: string;
  align?: 'left' | 'right' | 'center';
  mono?: boolean;
  sortable?: boolean;
  sortValue?: (flow: FlowSummary) => number | string;
  textValue?: (flow: FlowSummary) => string;
}

export interface ColumnSortState {
  key: string;
  dir: 'asc' | 'desc';
}

export interface ColumnPrefsDoc {
  visible: string[];
  widths: Record<string, number>;
  order: string[];
  sort: ColumnSortState;
}

export interface ColumnState {
  visible: Set<string>;
  widths: Record<string, number>;
  order: string[];
  sort: ColumnSortState;
}

export function flowPath(f: FlowSummary): string {
  if (f.path) return f.path;
  const u = flowURL(f);
  if (!u) return '/';
  try {
    const parsed = new URL(u);
    return parsed.pathname + parsed.search;
  } catch {
    return '/';
  }
}

export function flowName(f: FlowSummary): string {
  const p = flowPath(f).split('?')[0];
  const segs = p.split('/').filter(Boolean);
  return segs.length > 0 ? segs[segs.length - 1] : '';
}

export function flowTotalSize(f: FlowSummary): number {
  if (f.totalSize != null && f.totalSize > 0) return f.totalSize;
  const reqH = f.reqHeadersSize || 0;
  const respH = f.respHeadersSize || 0;
  const reqB = f.reqBodySize != null ? f.reqBodySize : f.reqSize || 0;
  const respB = f.respBodySize != null ? f.respBodySize : f.respSize || 0;
  const sum = reqH + respH + reqB + respB;
  return sum || f.respSize || 0;
}

export function fmtTimeMs(ms: number | undefined): string {
  if (!ms || ms <= 0) return '';
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number, l = 2) => String(n).padStart(l, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

export function fmtDurationCell(ms: number | undefined, pending?: boolean): string {
  if (pending) return '—';
  if (ms === null || ms === undefined) return '—';
  const n = Number(ms);
  if (!Number.isFinite(n) || n < 0) return '—';
  const msRounded = Math.round(n);
  if (msRounded < 1000) return `${msRounded}ms`;
  const secTenths = Math.round(n / 100);
  if (secTenths < 600) return `${(secTenths / 10).toFixed(1)}s`;
  const totalSec = Math.round(n / 1000);
  if (totalSec < 3600) {
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return s > 0 ? `${m}m ${s}s` : `${m}m`;
  }
  const totalMin = Math.round(n / 60000);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

export function fmtSizeCell(n: number | undefined): string {
  if (n == null || !Number.isFinite(n)) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export function flowContentIconName(f: FlowSummary): IconName {
  const ct = (f.respContentType || '').toLowerCase();
  if (f.method === 'CONNECT' || f.tunnel || f.scheme === 'socks5') return 'ic_editor_locked';
  if (f.pending || (!f.statusCode && !f.error)) return 'ic_state_link_on';
  if (
    ct.includes('application/x-x509') ||
    ct.includes('application/pkix') ||
    ct.includes('application/pkcs')
  ) {
    return 'ic_editor_certificate';
  }
  if (f.isWebSocket || getHeaderValue(f.reqHeaders, 'upgrade').toLowerCase().includes('websocket') || ct.includes('websocket')) {
    return 'ic_editor_chat';
  }
  if (f.isSSE || ct.includes('text/event-stream')) return 'ic_editor_event';
  if (ct.includes('json')) return 'ic_editor_json';
  if (ct.includes('xml')) return 'ic_editor_xml';
  if (ct.includes('html') || ct.includes('xhtml')) return 'ic_editor_web';
  if (ct.includes('javascript') || ct.includes('ecmascript')) return 'ic_editor_js';
  if (ct.includes('css')) return 'ic_editor_css';
  if (ct.includes('image') || ct.includes('svg')) return 'ic_editor_image';
  if (ct.includes('audio')) return 'ic_editor_music';
  if (ct.includes('video')) return 'ic_editor_video';
  if (ct.includes('zip') || ct.includes('gzip') || ct.includes('compressed') || ct.includes('tar')) {
    return 'ic_editor_zip';
  }
  if (ct.includes('protobuf') || ct.includes('x-protobuf')) return 'ic_file_protobuf';
  if (ct.includes('octet-stream') || ct.includes('binary')) return 'ic_editor_binary';
  if (ct.startsWith('text/') || ct.includes('plain')) return 'ic_editor_raw';
  const hasBody = Boolean(f.respSize || f.respBodySize || f.respBody?.length);
  return hasBody ? 'ic_editor_unknown' : 'ic_editor_zero';
}

export const FLOW_COLUMNS: readonly FlowColumnSpec[] = [
  // Pinned result dot + favorite star column
  { key: 'result', staticLabel: '', width: 32, minWidth: 32, legacyDef: true, precisionDef: true, pinned: true, align: 'center' },
  {
    key: 'id',
    staticLabel: 'ID',
    width: 60,
    minWidth: 44,
    legacyDef: true,
    precisionDef: true,
    align: 'right',
    mono: true,
    sortable: true,
    sortValue: (f) => parseFlowNumId(f.id),
    textValue: (f) => String(parseFlowNumId(f.id) || f.id),
  },
  { key: 'icon', labelKey: 'fc.icon', width: 34, minWidth: 34, legacyDef: true, precisionDef: true, align: 'center' },
  {
    key: 'name',
    labelKey: 'col.name',
    width: 150,
    legacyDef: false,
    precisionDef: false,
    mono: true,
    sortable: true,
    sortValue: (f) => flowName(f),
    textValue: (f) => flowName(f),
  },
  {
    key: 'path',
    labelKey: 'fc.path',
    width: 240,
    legacyDef: false,
    precisionDef: true,
    mono: true,
    sortable: true,
    sortValue: (f) => flowPath(f),
    textValue: (f) => flowPath(f),
  },
  {
    key: 'url',
    staticLabel: 'URL',
    width: 360,
    legacyDef: true,
    precisionDef: false,
    mono: true,
    sortable: true,
    sortValue: (f) => flowURL(f),
    textValue: (f) => flowURL(f),
  },
  {
    key: 'method',
    labelKey: 'fl.find_method',
    width: 72,
    legacyDef: true,
    precisionDef: true,
    mono: true,
    sortable: true,
    sortValue: (f) => f.method || '',
    textValue: (f) => f.method || '',
  },
  {
    key: 'status',
    labelKey: 'fl.find_status',
    width: 72,
    legacyDef: true,
    precisionDef: true,
    align: 'right',
    mono: true,
    sortable: true,
    sortValue: (f) => f.statusCode || 0,
    textValue: (f) => (f.pending || !f.statusCode ? '—' : String(f.statusCode)),
  },
  {
    key: 'protocol',
    labelKey: 'col.proto',
    width: 76,
    legacyDef: false,
    precisionDef: true,
    mono: true,
    sortable: true,
    sortValue: (f) => f.protocol || '',
    textValue: (f) => f.protocol || '',
  },
  {
    key: 'host',
    labelKey: 'col.host',
    width: 190,
    legacyDef: false,
    precisionDef: true,
    mono: true,
    sortable: true,
    sortValue: (f) => getFlowHost(f),
    textValue: (f) => getFlowHost(f) || '-',
  },
  {
    key: 'duration',
    labelKey: 'fc.duration',
    width: 74,
    legacyDef: true,
    precisionDef: true,
    align: 'right',
    mono: true,
    sortable: true,
    sortValue: (f) => f.durationMs || 0,
    textValue: (f) => fmtDurationCell(f.durationMs, f.pending),
  },
  {
    key: 'streamId',
    labelKey: 'fc.stream_id',
    width: 68,
    legacyDef: false,
    precisionDef: false,
    align: 'right',
    mono: true,
    sortable: true,
    sortValue: (f) => f.streamId || 0,
    textValue: (f) => (f.streamId ? String(f.streamId) : ''),
  },
  {
    key: 'connId',
    labelKey: 'fc.conn_id',
    width: 72,
    legacyDef: false,
    precisionDef: false,
    align: 'right',
    mono: true,
    sortable: true,
    sortValue: (f) => f.connId || 0,
    textValue: (f) => (f.connId ? String(f.connId) : ''),
  },
  {
    key: 'source',
    labelKey: 'fc.source',
    width: 100,
    legacyDef: false,
    precisionDef: false,
    sortable: true,
    sortValue: (f) => f.source || '',
    textValue: (f) => f.source || '',
  },
  {
    key: 'origin',
    labelKey: 'fc.origin',
    width: 104,
    legacyDef: false,
    precisionDef: false,
    sortable: true,
    sortValue: (f) => getFlowSourceKey(f),
    textValue: (f) => getFlowSourceKey(f),
  },
  {
    key: 'proxy',
    labelKey: 'fc.proxy',
    width: 80,
    legacyDef: false,
    precisionDef: false,
    mono: true,
    sortable: true,
    sortValue: (f) => f.proxyProto || '',
    textValue: (f) => f.proxyProto || '',
  },
  {
    key: 'interceptor',
    labelKey: 'fl.find_interceptor',
    width: 96,
    legacyDef: false,
    precisionDef: false,
    sortable: true,
    sortValue: (f) => (f.interceptors || []).join(','),
    textValue: (f) => (f.interceptors || []).join(', '),
  },
  {
    key: 'devLabel',
    labelKey: 'col.device',
    width: 120,
    legacyDef: false,
    precisionDef: false,
    sortable: true,
    sortValue: (f) => getFlowDeviceKey(f),
    textValue: (f) => getFlowDeviceKey(f),
  },
  {
    key: 'remark',
    labelKey: 'fl.find_note',
    width: 160,
    legacyDef: false,
    precisionDef: false,
    sortable: true,
    sortValue: (f) => f.remark || '',
    textValue: (f) => f.remark || '',
  },
  {
    key: 'device',
    labelKey: 'fc.device_model',
    width: 110,
    legacyDef: false,
    precisionDef: false,
    sortable: true,
    sortValue: (f) => f.clientModel || '',
    textValue: (f) => f.clientModel || '',
  },
  // Group: addr
  {
    key: 'serverIP',
    labelKey: 'fc.server_ip',
    group: 'addr',
    width: 118,
    legacyDef: true,
    precisionDef: false,
    mono: true,
    sortable: true,
    sortValue: (f) => f.serverIP || '',
    textValue: (f) => f.serverIP || '-',
  },
  {
    key: 'serverPort',
    labelKey: 'fc.server_port',
    group: 'addr',
    width: 90,
    legacyDef: false,
    precisionDef: false,
    align: 'right',
    mono: true,
    sortable: true,
    sortValue: (f) => f.serverPort || 0,
    textValue: (f) => (f.serverPort ? String(f.serverPort) : ''),
  },
  {
    key: 'clientIP',
    labelKey: 'fc.client_ip',
    group: 'addr',
    width: 120,
    legacyDef: false,
    precisionDef: false,
    mono: true,
    sortable: true,
    sortValue: (f) => f.clientIP || '',
    textValue: (f) => f.clientIP || '',
  },
  {
    key: 'clientPort',
    labelKey: 'fc.client_port',
    group: 'addr',
    width: 90,
    legacyDef: false,
    precisionDef: false,
    align: 'right',
    mono: true,
    sortable: true,
    sortValue: (f) => f.clientPort || 0,
    textValue: (f) => (f.clientPort ? String(f.clientPort) : ''),
  },
  // Group: time
  {
    key: 'reqStart',
    labelKey: 'fc.req_start',
    group: 'time',
    width: 102,
    legacyDef: true,
    precisionDef: true,
    align: 'right',
    mono: true,
    sortable: true,
    sortValue: (f) => f.reqStartMs || 0,
    textValue: (f) => fmtTimeMs(f.reqStartMs) || '--:--:--',
  },
  {
    key: 'reqEnd',
    labelKey: 'fc.req_end',
    group: 'time',
    width: 102,
    legacyDef: false,
    precisionDef: false,
    align: 'right',
    mono: true,
    sortable: true,
    sortValue: (f) => f.reqEndMs || 0,
    textValue: (f) => fmtTimeMs(f.reqEndMs),
  },
  {
    key: 'respStart',
    labelKey: 'fc.resp_start',
    group: 'time',
    width: 102,
    legacyDef: false,
    precisionDef: false,
    align: 'right',
    mono: true,
    sortable: true,
    sortValue: (f) => f.respStartMs || 0,
    textValue: (f) => fmtTimeMs(f.respStartMs),
  },
  {
    key: 'respEnd',
    labelKey: 'fc.resp_end',
    group: 'time',
    width: 102,
    legacyDef: false,
    precisionDef: false,
    align: 'right',
    mono: true,
    sortable: true,
    sortValue: (f) => f.respEndMs || 0,
    textValue: (f) => fmtTimeMs(f.respEndMs),
  },
  // Group: size
  {
    key: 'size',
    labelKey: 'fc.size',
    group: 'size',
    width: 82,
    legacyDef: true,
    precisionDef: true,
    align: 'right',
    mono: true,
    sortable: true,
    sortValue: (f) => flowTotalSize(f),
    textValue: (f) => (f.pending ? '—' : fmtSizeCell(flowTotalSize(f))),
  },
  {
    key: 'reqBodySize',
    labelKey: 'fc.req_body_size',
    group: 'size',
    width: 104,
    legacyDef: false,
    precisionDef: false,
    align: 'right',
    mono: true,
    sortable: true,
    sortValue: (f) => f.reqBodySize || f.reqSize || 0,
    textValue: (f) => fmtSizeCell(f.reqBodySize || f.reqSize || 0),
  },
  {
    key: 'respBodySize',
    labelKey: 'fc.resp_body_size',
    group: 'size',
    width: 104,
    legacyDef: false,
    precisionDef: false,
    align: 'right',
    mono: true,
    sortable: true,
    sortValue: (f) => f.respBodySize || f.respSize || 0,
    textValue: (f) => fmtSizeCell(f.respBodySize || f.respSize || 0),
  },
  // Group: header
  {
    key: 'hdrContentType',
    staticLabel: 'Content-Type',
    group: 'header',
    width: 160,
    legacyDef: false,
    precisionDef: false,
    mono: true,
    sortable: true,
    sortValue: (f) =>
      getHeaderValue(f.respHeaders, 'content-type') ||
      getHeaderValue(f.reqHeaders, 'content-type') ||
      f.respContentType ||
      f.reqContentType ||
      '',
    textValue: (f) =>
      getHeaderValue(f.respHeaders, 'content-type') ||
      getHeaderValue(f.reqHeaders, 'content-type') ||
      f.respContentType ||
      f.reqContentType ||
      '',
  },
  {
    key: 'hdrHost',
    staticLabel: 'Host',
    group: 'header',
    width: 160,
    legacyDef: false,
    precisionDef: false,
    mono: true,
    sortable: true,
    sortValue: (f) => getHeaderValue(f.reqHeaders, 'host') || f.host || '',
    textValue: (f) => getHeaderValue(f.reqHeaders, 'host') || f.host || '',
  },
  {
    key: 'hdrCookie',
    staticLabel: 'Cookie',
    group: 'header',
    width: 200,
    legacyDef: false,
    precisionDef: false,
    mono: true,
    sortable: true,
    sortValue: (f) => getHeaderValue(f.reqHeaders, 'cookie') || f.reqCookie || '',
    textValue: (f) => getHeaderValue(f.reqHeaders, 'cookie') || f.reqCookie || '',
  },
  {
    key: 'hdrServer',
    staticLabel: 'Server',
    group: 'header',
    width: 140,
    legacyDef: false,
    precisionDef: false,
    mono: true,
    sortable: true,
    sortValue: (f) => getHeaderValue(f.respHeaders, 'server') || f.respServer || '',
    textValue: (f) => getHeaderValue(f.respHeaders, 'server') || f.respServer || '',
  },
  {
    key: 'app',
    labelKey: 'fc.app',
    width: 150,
    legacyDef: false,
    precisionDef: false,
    sortable: true,
    sortValue: (f) => f.appPackage || f.appName || '',
    textValue: (f) => f.appPackage || f.appName || '',
  },
  // Unsupported platform column (kept disabled for discoverability)
  {
    key: 'appId',
    labelKey: 'fc.app_id',
    group: 'unsupported',
    width: 110,
    legacyDef: false,
    precisionDef: false,
    disabled: true,
    noteKey: 'fc.app_id_win_note',
  },
] as const;

export const COL_GROUPS: Readonly<Record<Exclude<ColumnGroupKey, 'unsupported'>, { labelKey: string; items: readonly string[] }>> = {
  addr: { labelKey: 'fcu.grp_addr', items: ['serverIP', 'serverPort', 'clientIP', 'clientPort'] },
  time: { labelKey: 'fcu.grp_time', items: ['reqStart', 'reqEnd', 'respStart', 'respEnd'] },
  size: { labelKey: 'fc.size', items: ['size', 'reqBodySize', 'respBodySize'] },
  header: { labelKey: 'fcu.grp_headers', items: ['hdrContentType', 'hdrHost', 'hdrCookie', 'hdrServer'] },
};

export const COL_PRECISION_ORDER: readonly string[] = [
  'result',
  'id',
  'icon',
  'method',
  'status',
  'protocol',
  'host',
  'path',
  'reqStart',
  'duration',
  'size',
];

export const COL_MENU_ORDER: readonly string[] = [
  'id',
  'icon',
  'name',
  'path',
  'url',
  'method',
  'status',
  'protocol',
  'host',
  'duration',
  'streamId',
  'connId',
  'source',
  'origin',
  'proxy',
  'interceptor',
  'devLabel',
  'device',
  'app',
  'remark',
];

const COL_BY_KEY = new Map<string, FlowColumnSpec>();
for (const c of FLOW_COLUMNS) COL_BY_KEY.set(c.key, c);

export function getColumnByKey(key: string): FlowColumnSpec | undefined {
  return COL_BY_KEY.get(key);
}

export function getColumnLabel(col: FlowColumnSpec, tr: ColumnTranslator = fallbackTranslate): string {
  if (col.staticLabel !== undefined) return col.staticLabel;
  if (col.labelKey) {
    return tr(col.labelKey as I18nKey);
  }
  return col.key;
}

export function flowCellText(
  col: FlowColumnSpec,
  flow: FlowSummary,
  tr: ColumnTranslator = fallbackTranslate,
): string {
  if (col.key === 'origin') {
    const src = getFlowSourceKey(flow);
    if (src === 'ai-local') return tr('fc.origin_ai_local');
    if (src === 'ai-driven') return tr('fc.origin_ai_driven');
    if (src === 'replay') return tr('fc.replay');
    return tr('fc.origin_user');
  }
  return col.textValue ? col.textValue(flow) : '';
}

export function createDefaultColumnState(): ColumnState {
  const visible = new Set<string>();
  for (const c of FLOW_COLUMNS) {
    if (c.precisionDef && !c.disabled) visible.add(c.key);
  }
  visible.add('result');
  return {
    visible,
    widths: {},
    order: [],
    sort: { key: 'id', dir: 'desc' },
  };
}

export function colMinWidth(col: FlowColumnSpec | undefined): number {
  if (!col) return 44;
  if (col.pinned) return Math.max(1, col.width);
  return Math.max(44, col.minWidth ?? 52);
}

export function getColumnWidth(col: FlowColumnSpec, state: ColumnState): number {
  if (col.pinned) return col.width;
  const override = state.widths[col.key];
  const raw = typeof override === 'number' && Number.isFinite(override) ? override : col.width;
  return Math.max(colMinWidth(col), Math.min(2000, Math.round(raw)));
}

export function getVisibleColumns(state: ColumnState): FlowColumnSpec[] {
  const cols = FLOW_COLUMNS.filter((c) => !c.disabled && state.visible.has(c.key));
  const ord = state.order;
  const colIndex = new Map<string, number>();
  FLOW_COLUMNS.forEach((c, i) => colIndex.set(c.key, i));

  if (!ord.length) {
    return cols.slice().sort((a, b) => {
      const pa = a.pinned ? 1 : 0;
      const pb = b.pinned ? 1 : 0;
      if (pa !== pb) return pb - pa;
      const ia = COL_PRECISION_ORDER.indexOf(a.key);
      const ib = COL_PRECISION_ORDER.indexOf(b.key);
      const baseA = ia >= 0 ? ia : 1000 + (colIndex.get(a.key) ?? 0);
      const baseB = ib >= 0 ? ib : 1000 + (colIndex.get(b.key) ?? 0);
      return baseA - baseB;
    });
  }

  return cols.slice().sort((a, b) => {
    const pa = a.pinned ? 1 : 0;
    const pb = b.pinned ? 1 : 0;
    if (pa !== pb) return pb - pa;
    const ia = ord.indexOf(a.key);
    const ib = ord.indexOf(b.key);
    const posA = ia >= 0 ? ia : 10000 + (colIndex.get(a.key) ?? 0);
    const posB = ib >= 0 ? ib : 10000 + (colIndex.get(b.key) ?? 0);
    return posA - posB;
  });
}

export function toggleColumn(state: ColumnState, key: string): { state: ColumnState; rejected?: 'keep_one' } {
  const col = COL_BY_KEY.get(key);
  if (!col || col.disabled || col.pinned) return { state };
  const nextVisible = new Set(state.visible);
  if (nextVisible.has(key)) {
    const movableCount = Array.from(nextVisible).filter((k) => {
      const c = COL_BY_KEY.get(k);
      return c && !c.pinned && !c.disabled;
    }).length;
    if (movableCount <= 1) {
      return { state, rejected: 'keep_one' };
    }
    nextVisible.delete(key);
  } else {
    nextVisible.add(key);
  }
  nextVisible.add('result');
  return { state: { ...state, visible: nextVisible } };
}

export function resizeColumn(state: ColumnState, key: string, width: number): ColumnState {
  const col = COL_BY_KEY.get(key);
  if (!col || col.pinned || col.disabled) return state;
  const clamped = Math.max(colMinWidth(col), Math.min(2000, Math.round(width)));
  return {
    ...state,
    widths: { ...state.widths, [key]: clamped },
  };
}

export function resetColumnWidth(state: ColumnState, key: string): ColumnState {
  if (!(key in state.widths)) return state;
  const nextWidths = { ...state.widths };
  delete nextWidths[key];
  return { ...state, widths: nextWidths };
}

export function reorderColumns(
  state: ColumnState,
  srcKey: string,
  dstKey: string,
  placeAfter = false,
): ColumnState {
  if (srcKey === dstKey) return state;
  const srcCol = COL_BY_KEY.get(srcKey);
  const dstCol = COL_BY_KEY.get(dstKey);
  if (!srcCol || !dstCol || srcCol.pinned || dstCol.pinned) return state;

  const vis = getVisibleColumns(state);
  const movable = vis.filter((c) => !c.pinned).map((c) => c.key);
  const si = movable.indexOf(srcKey);
  if (si < 0 || !movable.includes(dstKey)) return state;
  movable.splice(si, 1);
  const nextDi = movable.indexOf(dstKey);
  movable.splice(placeAfter ? nextDi + 1 : nextDi, 0, srcKey);

  const pinned = FLOW_COLUMNS.filter((c) => c.pinned && state.visible.has(c.key)).map((c) => c.key);
  const hidden = FLOW_COLUMNS.filter((c) => !state.visible.has(c.key) && !c.disabled).map((c) => c.key);
  return {
    ...state,
    order: [...pinned, ...movable, ...hidden],
  };
}

export function resetColumns(): ColumnState {
  return createDefaultColumnState();
}

export function applyColumnSort(state: ColumnState, key: string): ColumnState {
  const col = COL_BY_KEY.get(key);
  if (!col || !col.sortable || !col.sortValue) return state;
  if (state.sort.key === key) {
    return {
      ...state,
      sort: { key, dir: state.sort.dir === 'asc' ? 'desc' : 'asc' },
    };
  }
  return {
    ...state,
    sort: { key, dir: 'desc' },
  };
}

export function sortFlowsByColumn(flows: readonly FlowSummary[], sort: ColumnSortState): FlowSummary[] {
  const col = COL_BY_KEY.get(sort.key);
  if (!col || !col.sortable || !col.sortValue) return flows.slice();
  const dir = sort.dir === 'asc' ? 1 : -1;
  const n = flows.length;
  if (sort.key === 'id' && n > 1) {
    let monoAsc = true;
    let prev = parseFlowNumId(flows[0].id);
    for (let i = 1; i < n; i++) {
      const cur = parseFlowNumId(flows[i].id);
      if (cur < prev) {
        monoAsc = false;
        break;
      }
      prev = cur;
    }
    if (monoAsc) {
      if (dir === 1) return flows.slice();
      const rev = new Array<FlowSummary>(n);
      for (let i = 0; i < n; i++) rev[i] = flows[n - 1 - i];
      return rev;
    }
  }
  const keyFn = col.sortValue;
  return flows.slice().sort((a, b) => {
    const va = keyFn(a);
    const vb = keyFn(b);
    if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * dir;
    return String(va).localeCompare(String(vb)) * dir;
  });
}

export function toColumnPrefsDoc(state: ColumnState): ColumnPrefsDoc {
  return {
    visible: Array.from(state.visible),
    widths: { ...state.widths },
    order: state.order.slice(),
    sort: { key: state.sort.key, dir: state.sort.dir },
  };
}

/** Lossless migration from legacy `/api/listui` or `localStorage['qing.columns']` docs. */
export function applyColumnPrefsDoc(doc: unknown): ColumnState {
  const base = createDefaultColumnState();
  if (!doc || typeof doc !== 'object') return base;
  const obj = doc as Partial<ColumnPrefsDoc>;
  const visible =
    Array.isArray(obj.visible) && obj.visible.length > 0
      ? new Set(
          obj.visible.filter((k) => {
            const c = COL_BY_KEY.get(k);
            return Boolean(c && !c.disabled);
          }),
        )
      : new Set(base.visible);
  // Always keep pinned result column visible
  visible.add('result');

  const widths: Record<string, number> = {};
  if (obj.widths && typeof obj.widths === 'object') {
    for (const [k, v] of Object.entries(obj.widths)) {
      if (COL_BY_KEY.has(k) && typeof v === 'number' && Number.isFinite(v)) {
        widths[k] = v;
      }
    }
  }

  const order = Array.isArray(obj.order) ? obj.order.filter((k) => COL_BY_KEY.has(k)) : [];

  let sort: ColumnSortState = base.sort;
  if (obj.sort && typeof obj.sort === 'object') {
    const sKey = obj.sort.key && COL_BY_KEY.has(obj.sort.key) ? obj.sort.key : base.sort.key;
    const sDir = obj.sort.dir === 'asc' || obj.sort.dir === 'desc' ? obj.sort.dir : base.sort.dir;
    sort = { key: sKey, dir: sDir };
  }

  return { visible, widths, order, sort };
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function loadColumnPrefs(storage: StorageLike | null = defaultStorage()): ColumnState {
  if (!storage) return createDefaultColumnState();
  try {
    const raw = storage.getItem(COL_STORE_KEY);
    if (!raw) return createDefaultColumnState();
    return applyColumnPrefsDoc(JSON.parse(raw));
  } catch {
    return createDefaultColumnState();
  }
}

export function saveColumnPrefs(
  state: ColumnState,
  storage: StorageLike | null = defaultStorage(),
  pushServer = true,
): void {
  const doc = toColumnPrefsDoc(state);
  if (storage) {
    try {
      storage.setItem(COL_STORE_KEY, JSON.stringify(doc));
    } catch {
      /* ignore quota errors */
    }
  }
  if (pushServer) {
    pushListUiPatch({ columns: doc });
  }
}

// ============================================================
// `/api/listui` server persistence (400ms debounced PUT)
// Never writes back until initial load completes (`listuiLoaded`).
// ============================================================
export interface ListUiDocument {
  columns?: ColumnPrefsDoc;
  filters?: unknown[];
  quickbar?: unknown;
  shortcuts?: unknown;
}

let listuiLoaded = false;
let listuiTimer: ReturnType<typeof setTimeout> | null = null;
let listuiPending: Partial<ListUiDocument> | null = null;

export function isListUiLoaded(): boolean {
  return listuiLoaded;
}

export function pushListUiPatch(patch: Partial<ListUiDocument>): void {
  if (!listuiLoaded || !patch) return;
  listuiPending = { ...(listuiPending ?? {}), ...patch };
  if (listuiTimer !== null) clearTimeout(listuiTimer);
  listuiTimer = setTimeout(() => {
    listuiTimer = null;
    const body = listuiPending;
    listuiPending = null;
    if (!body) return;
    void import('../../lib/api/http')
      .then(({ putJSON }) => putJSON('/api/listui', body))
      .catch(() => {
        /* best-effort persistence */
      });
  }, 400);
}

export async function loadListUiFromServer(): Promise<ListUiDocument | null> {
  try {
    const { getJSON } = await import('../../lib/api/http');
    const doc = await getJSON<ListUiDocument>('/api/listui', { cache: 'no-store' });
    if (!doc || typeof doc !== 'object') return null;
    listuiLoaded = true;
    return doc;
  } catch {
    return null;
  }
}

// Reset helper for unit tests
export function resetListUiStateForTest(): void {
  listuiLoaded = false;
  if (listuiTimer !== null) {
    clearTimeout(listuiTimer);
    listuiTimer = null;
  }
  listuiPending = null;
}

// ============================================================
// Header Context Menu Builder (returns ContextMenuItem[])
// ============================================================
export interface HeaderMenuCallbacks {
  onToggleColumn: (key: string) => void;
  onResetColumnWidth: (key: string) => void;
  onResetAll: () => void;
  onDisabledNote?: (note: string) => void;
}

export function buildColumnHeaderMenuItems(
  state: ColumnState,
  ctxKey: string,
  cb: HeaderMenuCallbacks,
  tr: ColumnTranslator = fallbackTranslate,
): ContextMenuItem[] {
  const ctxCol = ctxKey ? COL_BY_KEY.get(ctxKey) : undefined;
  const menuPos = (c: FlowColumnSpec): number => {
    const i = COL_MENU_ORDER.indexOf(c.key);
    return i >= 0 ? i : 1000 + FLOW_COLUMNS.indexOf(c);
  };
  const topCols = FLOW_COLUMNS.filter((c) => !c.group && !c.disabled && !c.pinned)
    .slice()
    .sort((a, b) => menuPos(a) - menuPos(b));

  const items: ContextMenuItem[] = [];
  for (const c of topCols) {
    items.push({
      id: `col:${c.key}`,
      testId: `ctx-col-${c.key}`,
      label: getColumnLabel(c, tr),
      checked: state.visible.has(c.key),
      keepOpen: true,
      action: () => cb.onToggleColumn(c.key),
    });
  }

  items.push({ kind: 'separator' });

  for (const [groupKey, def] of Object.entries(COL_GROUPS)) {
    const allOn = def.items.every((k) => state.visible.has(k));
    items.push({
      id: `colgrp:${groupKey}`,
      label: tr(def.labelKey as I18nKey),
      checked: allOn,
      submenu: def.items.map((k) => {
        const col = COL_BY_KEY.get(k)!;
        return {
          id: `col:${k}`,
          label: getColumnLabel(col, tr),
          checked: state.visible.has(k),
          keepOpen: true,
          action: () => cb.onToggleColumn(k),
        };
      }),
    });
  }

  const disabledCols = FLOW_COLUMNS.filter((c) => c.disabled);
  if (disabledCols.length > 0) {
    items.push({ kind: 'separator' });
    for (const c of disabledCols) {
      const note = c.noteKey ? tr(c.noteKey as I18nKey) : tr('fcu.unsupported');
      items.push({
        id: `col-dis:${c.key}`,
        label: getColumnLabel(c, tr),
        disabled: true,
        tip: note,
        action: () => cb.onDisabledNote?.(note),
      });
    }
  }

  items.push({ kind: 'separator' });
  items.push({
    id: 'col-reset-one',
    label: tr('fcu.reset_one'),
    disabled: !ctxCol || Boolean(ctxCol.pinned),
    tip: ctxCol?.pinned ? tr('fcu.pinned_no_resize') : tr('fcu.ctx_col_hint'),
    action: () => {
      if (ctxKey) cb.onResetColumnWidth(ctxKey);
    },
  });
  items.push({
    id: 'col-reset-all',
    testId: 'ctx-col-reset-all',
    label: tr('fcu.reset_all'),
    action: () => cb.onResetAll(),
  });

  return items;
}
