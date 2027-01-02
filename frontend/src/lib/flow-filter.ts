// ============================================================
// Pure multi-dimensional flow filter engine (Spec #1 / Ticket #4).
// Covers tabs (debug | favorites), protocol pills, content-type pills,
// status-code pills (2xx/3xx/4xx/5xx/429), keyword search, saved presets
// (localStorage), and 7-group workbench tree selections.
// ============================================================

export interface FlowInterceptorHit {
  kind?: string;
  id?: string;
  name?: string;
  count?: number;
  reqCount?: number;
  respCount?: number;
  reqStatus?: string;
  respStatus?: string;
  reqStatusNote?: string;
  respStatusNote?: string;
}

export interface FlowScriptLogEntry {
  ruleId?: string;
  ruleName?: string;
  phase?: string;
  action?: string;
  durationMs?: number;
  timeMs?: number;
  logs?: string[];
  error?: string;
}

export interface FlowSummary {
  id: string;
  method: string;
  scheme?: string;
  host?: string;
  path?: string;
  url?: string;
  statusCode: number;
  statusText?: string;
  protocol?: string;
  durationMs?: number;
  reqSize?: number;
  respSize?: number;
  totalSize?: number;
  reqBodySize?: number;
  respBodySize?: number;
  reqHeadersSize?: number;
  respHeadersSize?: number;
  time?: string;
  reqStartMs?: number;
  reqEndMs?: number;
  respStartMs?: number;
  respEndMs?: number;
  reqContentType?: string;
  respContentType?: string;
  reqHeaders?: Array<readonly [string, string]>;
  respHeaders?: Array<readonly [string, string]>;
  reqBody?: string;
  respBody?: string;
  reqBodyRaw?: string;
  reqBodyBase64?: string;
  reqTruncated?: boolean;
  respTruncated?: boolean;
  reqCookie?: string;
  respServer?: string;
  clientAddr?: string;
  clientIP?: string;
  clientPort?: number;
  serverIP?: string;
  serverPort?: number;
  streamId?: number;
  connId?: number;
  proxyProto?: string;
  clientModel?: string;
  deviceName?: string;
  appName?: string;
  appPackage?: string;
  source?: string;
  origin?: string;
  aiSession?: string;
  aiRuleHit?: boolean;
  replay?: boolean;
  isWebSocket?: boolean;
  wsClosed?: boolean;
  isSSE?: boolean;
  sseCount?: number;
  isGrpc?: boolean;
  grpcStatus?: string;
  appProto?: string;
  tunnel?: boolean;
  pending?: boolean;
  respRev?: number;
  error?: string;
  remark?: string;
  highlight?: string;
  read?: boolean;
  interceptors?: string[];
  interceptorHits?: FlowInterceptorHit[];
  gatewayAction?: string;
  directResponse?: boolean;
  directUpstream?: string;
  directUpstreamStatus?: number;
  directUpstreamError?: string;
  notes?: string[];
  scriptLogs?: FlowScriptLogEntry[];
  bookmark?: boolean;
  bookmarkName?: string;
  _urlOnly?: boolean;
}

export type FlowTab = 'debug' | 'favorites';

export const PROTOCOL_FILTERS = ['HTTP', 'HTTPS', 'HTTP/1.1', 'HTTP/2', 'WS', 'SSE', 'gRPC', 'Protobuf'] as const;
export type ProtocolFilter = (typeof PROTOCOL_FILTERS)[number];

export const CONTENT_TYPE_FILTERS = [
  'JSON',
  'XML',
  'Text',
  'HTML',
  'JS',
  'CSS',
  'Image',
  'Media',
  'Binary',
  'Form',
  'Other',
] as const;
export type ContentTypeFilter = (typeof CONTENT_TYPE_FILTERS)[number];

export const STATUS_FILTERS = ['1xx', '2xx', '3xx', '4xx', '5xx', '429'] as const;
export type StatusFilter = (typeof STATUS_FILTERS)[number];

export type FlowSourceKey = 'user' | 'ai-local' | 'ai-driven' | 'replay';

export interface WorkbenchTreeSelection {
  favoriteIds?: string[];
  bookmarkDomains?: string[];
  devices?: string[];
  sources?: FlowSourceKey[];
  apps?: string[];
  domains?: string[];
  structPrefixes?: string[];
}

export interface FlowFilterState {
  tab: FlowTab;
  protocols: ProtocolFilter[];
  contentTypes: ContentTypeFilter[];
  statuses: StatusFilter[];
  keyword: string;
  tree: WorkbenchTreeSelection;
}

export type FilterChipDimension =
  | 'protocol'
  | 'contentType'
  | 'status'
  | 'keyword'
  | 'favorite'
  | 'bookmark'
  | 'device'
  | 'source'
  | 'app'
  | 'domain'
  | 'struct';

export interface FilterChip {
  id: string;
  dimension: FilterChipDimension;
  value: string;
  label: string;
}

export interface SavedFilterPreset {
  id: string;
  name: string;
  filter: Omit<FlowFilterState, 'tab'>;
}

export interface FilterContext {
  favoriteFlowIds: Set<string>;
  bookmarkedDomains: Set<string>;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const SAVED_FILTERS_STORAGE_KEY = 'qing.workbench.savedFilters';

export function createEmptyFilter(tab: FlowTab = 'debug'): FlowFilterState {
  return {
    tab,
    protocols: [],
    contentTypes: [],
    statuses: [],
    keyword: '',
    tree: {},
  };
}

export function classifyProtocol(flow: FlowSummary): ProtocolFilter {
  const ct = (flow.respContentType || '').toLowerCase();
  const reqCt = (flow.reqContentType || '').toLowerCase();
  const proto = (flow.protocol || '').toLowerCase();
  const appProto = (flow.appProto || '').toLowerCase();

  if (flow.isGrpc || ct.includes('application/grpc') || reqCt.includes('application/grpc')) {
    return 'gRPC';
  }
  if (flow.isWebSocket || proto.includes('websocket') || flow.scheme === 'ws' || flow.scheme === 'wss') {
    return 'WS';
  }
  if (flow.isSSE || ct.includes('text/event-stream')) {
    return 'SSE';
  }
  if (
    appProto.includes('protobuf') ||
    ct.includes('protobuf') ||
    reqCt.includes('protobuf') ||
    ct.includes('application/x-proto')
  ) {
    return 'Protobuf';
  }
  if (proto.includes('2') || proto === 'h2' || proto === 'h2c') {
    return 'HTTP/2';
  }
  return 'HTTP/1.1';
}

export function matchesProtocol(flow: FlowSummary, filter: ProtocolFilter): boolean {
  const scheme = (flow.scheme || '').toLowerCase();
  const proto = (flow.protocol || '').toLowerCase();
  const ct = (flow.respContentType || '').toLowerCase();
  const reqCt = (flow.reqContentType || '').toLowerCase();
  const appProto = (flow.appProto || '').toLowerCase();

  switch (filter) {
    case 'HTTP':
      return scheme === 'http' || (!scheme && Boolean(flow.url?.toLowerCase().startsWith('http://')));
    case 'HTTPS':
      return scheme === 'https' || (!scheme && Boolean(flow.url?.toLowerCase().startsWith('https://')));
    case 'gRPC':
      return Boolean(
        flow.isGrpc || ct.includes('application/grpc') || reqCt.includes('application/grpc'),
      );
    case 'WS':
      return Boolean(
        flow.isWebSocket || proto.includes('websocket') || scheme === 'ws' || scheme === 'wss',
      );
    case 'SSE':
      return Boolean(flow.isSSE || ct.includes('text/event-stream'));
    case 'Protobuf':
      return Boolean(
        appProto.includes('protobuf') ||
          ct.includes('protobuf') ||
          reqCt.includes('protobuf') ||
          ct.includes('application/x-proto'),
      );
    case 'HTTP/2':
      return proto.includes('2') || proto === 'h2' || proto === 'h2c';
    case 'HTTP/1.1':
      return classifyProtocol(flow) === 'HTTP/1.1';
  }
}

export function matchesContentType(flow: FlowSummary, filter: ContentTypeFilter): boolean {
  const respCt = (flow.respContentType || '').toLowerCase();
  const reqCt = (flow.reqContentType || '').toLowerCase();
  const ct = respCt || reqCt;
  switch (filter) {
    case 'JSON':
      return ct.includes('json');
    case 'XML':
      return ct.includes('xml');
    case 'HTML':
      return ct.includes('text/html') || ct.includes('xhtml');
    case 'JS':
      return ct.includes('javascript') || ct.includes('ecmascript');
    case 'CSS':
      return ct.includes('text/css');
    case 'Image':
      return ct.startsWith('image/');
    case 'Media':
      return ct.startsWith('video/') || ct.startsWith('audio/');
    case 'Binary':
      return /octet-stream|protobuf|zip|gzip|pdf/.test(ct);
    case 'Form':
      return ct.includes('x-www-form-urlencoded') || ct.includes('multipart/form-data');
    case 'Text':
      return ct.startsWith('text/') && !ct.includes('text/html') && !ct.includes('text/css') && !ct.includes('javascript');
    case 'Other':
      return classifyContentType(flow) === 'Other';
  }
}

export function classifyContentType(flow: FlowSummary): ContentTypeFilter {
  const respCt = (flow.respContentType || '').toLowerCase();
  const reqCt = (flow.reqContentType || '').toLowerCase();
  const ct = respCt || reqCt;
  if (!ct) return 'Other';
  if (ct.includes('json')) return 'JSON';
  if (ct.includes('text/html') || ct.includes('xhtml')) return 'HTML';
  if (ct.includes('javascript') || ct.includes('ecmascript')) return 'JS';
  if (ct.includes('text/css')) return 'CSS';
  if (ct.includes('xml')) return 'XML';
  if (ct.startsWith('image/')) return 'Image';
  if (ct.startsWith('video/') || ct.startsWith('audio/')) return 'Media';
  if (ct.includes('x-www-form-urlencoded') || ct.includes('multipart/form-data')) return 'Form';
  if (/octet-stream|protobuf|zip|gzip|pdf/.test(ct)) return 'Binary';
  if (ct.startsWith('text/')) return 'Text';
  return 'Other';
}

export function getHeaderValue(
  headers: ReadonlyArray<readonly [string, string]> | undefined,
  name: string,
): string {
  if (!headers || headers.length === 0) return '';
  const target = name.toLowerCase();
  for (let i = 0; i < headers.length; i++) {
    const h = headers[i];
    if (h && h.length >= 2 && String(h[0]).toLowerCase() === target) {
      return String(h[1] ?? '');
    }
  }
  return '';
}

export function flowURL(f: FlowSummary): string {
  if (f.url) return f.url;
  const scheme = f.scheme || 'https';
  const host = f.host || '';
  const path = f.path || '';
  if (!host && !path) return '';
  return `${scheme}://${host}${path}`;
}

export function matchesStatus(flow: FlowSummary, status: StatusFilter): boolean {
  const code = flow.statusCode || 0;
  switch (status) {
    case '1xx':
      return code >= 100 && code < 200;
    case '2xx':
      return code >= 200 && code < 300;
    case '3xx':
      return code >= 300 && code < 400;
    case '4xx':
      return code >= 400 && code < 500;
    case '5xx':
      return code >= 500 && code < 600;
    case '429':
      return code === 429;
  }
}

export function getFlowHost(flow: FlowSummary): string {
  if (flow.host && flow.host.trim()) return flow.host.trim().toLowerCase();
  if (flow.url) {
    try {
      return new URL(flow.url).host.toLowerCase();
    } catch {
      /* ignore invalid url */
    }
  }
  return '';
}

export function getFlowDeviceKey(flow: FlowSummary): string {
  if (flow.deviceName && flow.deviceName.trim()) return flow.deviceName.trim();
  if (flow.clientModel && flow.clientModel.trim()) return flow.clientModel.trim();
  if (flow.clientIP && flow.clientIP.trim()) return flow.clientIP.trim();
  if (flow.clientAddr && flow.clientAddr.trim()) return flow.clientAddr.trim();
  return 'local';
}

export function getFlowSourceKey(flow: FlowSummary): FlowSourceKey {
  if (flow.replay) return 'replay';
  if (flow.origin === 'ai-local') return 'ai-local';
  if (flow.origin === 'ai-driven') return 'ai-driven';
  return 'user';
}

export function getFlowAppKey(flow: FlowSummary): string {
  if (flow.appPackage && flow.appPackage.trim()) return flow.appPackage.trim();
  if (flow.appName && flow.appName.trim()) return flow.appName.trim();
  return '';
}

export function getFlowStructParts(flow: FlowSummary): { origin: string; segments: string[] } | null {
  let scheme = (flow.scheme || '').toLowerCase();
  let host = '';
  let pathname = '';

  const rawUrl = flow.url || '';
  if (rawUrl) {
    const schemeEnd = rawUrl.indexOf('://');
    if (schemeEnd >= 0) {
      scheme = rawUrl.slice(0, schemeEnd).toLowerCase() || scheme;
      let rest = rawUrl.slice(schemeEnd + 3);
      const qIdx = rest.search(/[?#]/);
      if (qIdx >= 0) rest = rest.slice(0, qIdx);
      const slashIdx = rest.indexOf('/');
      if (slashIdx >= 0) {
        host = rest.slice(0, slashIdx);
        pathname = rest.slice(slashIdx);
      } else {
        host = rest;
      }
    } else {
      const qIdx = rawUrl.search(/[?#]/);
      pathname = qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl;
    }
  }

  if (!host) host = getFlowHost(flow);
  if (!host) return null;
  const atIdx = host.lastIndexOf('@');
  if (atIdx >= 0) host = host.slice(atIdx + 1);
  host = host.toLowerCase();
  if (!scheme) scheme = 'http';
  if (!pathname && flow.path) {
    const qIdx = flow.path.search(/[?#]/);
    pathname = qIdx >= 0 ? flow.path.slice(0, qIdx) : flow.path;
  }

  const rawSegs = pathname.split('/').filter(Boolean);
  const segments = rawSegs.length > 12 ? rawSegs.slice(0, 12) : rawSegs;
  return { origin: `${scheme}://${host}`, segments };
}

export function getFlowStructPath(flow: FlowSummary): string {
  const parts = getFlowStructParts(flow);
  if (!parts) return '';
  if (parts.segments.length === 0) return parts.origin;
  return `${parts.origin}/${parts.segments.join('/')}`;
}

function matchesKeyword(flow: FlowSummary, needle: string): boolean {
  if (!needle) return true;
  const q = needle.toLowerCase();
  const fields = [
    flow.id,
    flow.method,
    String(flow.statusCode || ''),
    flow.url || '',
    flow.host || '',
    flow.path || '',
    flow.protocol || '',
    flow.respContentType || '',
    flow.reqContentType || '',
    flow.appName || '',
    flow.appPackage || '',
    flow.deviceName || '',
    flow.remark || '',
    flow.error || '',
  ];
  return fields.some((val) => val.toLowerCase().includes(q));
}

export function filterFlows(
  flows: readonly FlowSummary[],
  filter: FlowFilterState,
  ctx: FilterContext,
): FlowSummary[] {
  const needle = filter.keyword.trim();
  const { tree } = filter;
  const favSelected = tree.favoriteIds ?? [];
  const bmSelected = tree.bookmarkDomains ?? [];
  const devSelected = tree.devices ?? [];
  const srcSelected = tree.sources ?? [];
  const appSelected = tree.apps ?? [];
  const domSelected = tree.domains ?? [];
  const structSelected = tree.structPrefixes ?? [];

  const favAll = favSelected.includes('__all__');
  const favSet = new Set(favSelected);
  const bmSet = new Set(bmSelected.map((d) => d.toLowerCase()));
  const devSet = new Set(devSelected);
  const srcSet = new Set(srcSelected);
  const appSet = new Set(appSelected);
  const domSet = new Set(domSelected.map((d) => d.toLowerCase()));

  const result: FlowSummary[] = [];
  for (let i = 0; i < flows.length; i++) {
    const f = flows[i];

    // Tab gate
    if (filter.tab === 'favorites' && !ctx.favoriteFlowIds.has(f.id)) continue;

    // Pill filters (OR within dimension, AND across dimensions)
    if (filter.protocols.length > 0 && !filter.protocols.some((p) => matchesProtocol(f, p))) continue;
    if (filter.contentTypes.length > 0 && !filter.contentTypes.some((c) => matchesContentType(f, c))) continue;
    if (filter.statuses.length > 0 && !filter.statuses.some((s) => matchesStatus(f, s))) continue;

    // Keyword
    if (needle && !matchesKeyword(f, needle)) continue;

    // 7-group sidebar filters (OR within group, AND across groups)
    if (favSelected.length > 0) {
      if (favAll) {
        if (!ctx.favoriteFlowIds.has(f.id)) continue;
      } else if (!favSet.has(f.id)) {
        continue;
      }
    }

    const host = getFlowHost(f);
    if (bmSelected.length > 0) {
      if (!host || !bmSet.has(host) || !ctx.bookmarkedDomains.has(host)) continue;
    }

    if (devSelected.length > 0 && !devSet.has(getFlowDeviceKey(f))) continue;
    if (srcSelected.length > 0 && !srcSet.has(getFlowSourceKey(f))) continue;
    if (appSelected.length > 0 && !appSet.has(getFlowAppKey(f))) continue;
    if (domSelected.length > 0 && (!host || !domSet.has(host))) continue;

    if (structSelected.length > 0) {
      const structPath = getFlowStructPath(f);
      const matched = structSelected.some(
        (prefix) => structPath === prefix || structPath.startsWith(`${prefix}/`),
      );
      if (!matched) continue;
    }

    result.push(f);
  }
  return result;
}

export interface FilterChipLabels {
  favoritesAll?: string;
}

export function buildActiveFilterChips(
  filter: FlowFilterState,
  labels?: FilterChipLabels,
): FilterChip[] {
  const chips: FilterChip[] = [];
  for (const v of filter.protocols) {
    chips.push({ id: `protocol:${v}`, dimension: 'protocol', value: v, label: v });
  }
  for (const v of filter.contentTypes) {
    chips.push({ id: `contentType:${v}`, dimension: 'contentType', value: v, label: v });
  }
  for (const v of filter.statuses) {
    chips.push({ id: `status:${v}`, dimension: 'status', value: v, label: v });
  }
  const kw = filter.keyword.trim();
  if (kw) {
    chips.push({ id: `keyword:${kw}`, dimension: 'keyword', value: kw, label: kw });
  }
  const { tree } = filter;
  for (const v of tree.favoriteIds ?? []) {
    const label = v === '__all__' ? labels?.favoritesAll || 'Favorites' : v;
    chips.push({ id: `favorite:${v}`, dimension: 'favorite', value: v, label });
  }
  for (const v of tree.bookmarkDomains ?? []) {
    chips.push({ id: `bookmark:${v}`, dimension: 'bookmark', value: v, label: v });
  }
  for (const v of tree.devices ?? []) {
    chips.push({ id: `device:${v}`, dimension: 'device', value: v, label: v });
  }
  for (const v of tree.sources ?? []) {
    chips.push({ id: `source:${v}`, dimension: 'source', value: v, label: v });
  }
  for (const v of tree.apps ?? []) {
    chips.push({ id: `app:${v}`, dimension: 'app', value: v, label: v });
  }
  for (const v of tree.domains ?? []) {
    chips.push({ id: `domain:${v}`, dimension: 'domain', value: v, label: v });
  }
  for (const v of tree.structPrefixes ?? []) {
    chips.push({ id: `struct:${v}`, dimension: 'struct', value: v, label: v });
  }
  return chips;
}

function removeFromList<T extends string>(list: readonly T[] | undefined, value: string): T[] | undefined {
  if (!list) return undefined;
  const next = list.filter((item) => item !== value);
  return next.length > 0 ? next : undefined;
}

export function removeFilterChip(filter: FlowFilterState, chip: FilterChip): FlowFilterState {
  switch (chip.dimension) {
    case 'protocol':
      return { ...filter, protocols: filter.protocols.filter((v) => v !== chip.value) };
    case 'contentType':
      return { ...filter, contentTypes: filter.contentTypes.filter((v) => v !== chip.value) };
    case 'status':
      return { ...filter, statuses: filter.statuses.filter((v) => v !== chip.value) };
    case 'keyword':
      return { ...filter, keyword: '' };
    case 'favorite':
      return { ...filter, tree: { ...filter.tree, favoriteIds: removeFromList(filter.tree.favoriteIds, chip.value) } };
    case 'bookmark':
      return {
        ...filter,
        tree: { ...filter.tree, bookmarkDomains: removeFromList(filter.tree.bookmarkDomains, chip.value) },
      };
    case 'device':
      return { ...filter, tree: { ...filter.tree, devices: removeFromList(filter.tree.devices, chip.value) } };
    case 'source':
      return { ...filter, tree: { ...filter.tree, sources: removeFromList(filter.tree.sources, chip.value) } };
    case 'app':
      return { ...filter, tree: { ...filter.tree, apps: removeFromList(filter.tree.apps, chip.value) } };
    case 'domain':
      return { ...filter, tree: { ...filter.tree, domains: removeFromList(filter.tree.domains, chip.value) } };
    case 'struct':
      return {
        ...filter,
        tree: { ...filter.tree, structPrefixes: removeFromList(filter.tree.structPrefixes, chip.value) },
      };
  }
}

export function clearAllFilters(filter: FlowFilterState): FlowFilterState {
  return createEmptyFilter(filter.tab);
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function loadSavedPresets(storage: StorageLike | null = defaultStorage()): SavedFilterPreset[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(SAVED_FILTERS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is SavedFilterPreset =>
        Boolean(item && typeof item === 'object' && typeof (item as SavedFilterPreset).id === 'string' && typeof (item as SavedFilterPreset).name === 'string'),
    );
  } catch {
    return [];
  }
}

export function saveSavedPresets(
  presets: readonly SavedFilterPreset[],
  storage: StorageLike | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(SAVED_FILTERS_STORAGE_KEY, JSON.stringify(presets));
  } catch {
    /* ignore quota errors */
  }
}

export function deleteSavedPreset(
  presets: readonly SavedFilterPreset[],
  presetId: string,
  storage: StorageLike | null = defaultStorage(),
): SavedFilterPreset[] {
  const next = presets.filter((p) => p.id !== presetId);
  saveSavedPresets(next, storage);
  return next;
}

export function applySavedPreset(
  current: FlowFilterState,
  preset: SavedFilterPreset,
): FlowFilterState {
  return {
    tab: current.tab,
    protocols: [...preset.filter.protocols],
    contentTypes: [...preset.filter.contentTypes],
    statuses: [...preset.filter.statuses],
    keyword: preset.filter.keyword,
    tree: {
      favoriteIds: preset.filter.tree.favoriteIds ? [...preset.filter.tree.favoriteIds] : undefined,
      bookmarkDomains: preset.filter.tree.bookmarkDomains
        ? [...preset.filter.tree.bookmarkDomains]
        : undefined,
      devices: preset.filter.tree.devices ? [...preset.filter.tree.devices] : undefined,
      sources: preset.filter.tree.sources ? [...preset.filter.tree.sources] : undefined,
      apps: preset.filter.tree.apps ? [...preset.filter.tree.apps] : undefined,
      domains: preset.filter.tree.domains ? [...preset.filter.tree.domains] : undefined,
      structPrefixes: preset.filter.tree.structPrefixes
        ? [...preset.filter.tree.structPrefixes]
        : undefined,
    },
  };
}
