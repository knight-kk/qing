// ============================================================
// Flow Highlights (6-color + strike + reset), Auto-Highlight rule
// evaluator, Read/Unread state, and Diff baseline signal (M1-Parity #20).
// Ported from `flow_list.js` + `flow_columns_ui.js` + `flow_context.js`.
// Zero hardcoded CJK literals.
// ============================================================
import { getFlowHost, type FlowSummary } from '../../lib/flow-filter';
import { defineSignal, jsonCodec, type SignalCause, type XSignal } from '../../lib/xwin';

export const HIGHLIGHT_ORDER = ['', 'red', 'yellow', 'green', 'blue', 'teal', 'strike'] as const;
export type HighlightColor = (typeof HIGHLIGHT_ORDER)[number];

export const HIGHLIGHT_HEX: Readonly<Record<HighlightColor, string>> = {
  '': 'transparent',
  red: '#f44336',
  yellow: '#ffeb3b',
  green: '#4caf50',
  blue: '#2196f3',
  teal: '#009688',
  strike: '#878689',
};

export const HIGHLIGHT_HOTKEYS: Readonly<Record<string, HighlightColor>> = {
  '1': 'red',
  '2': 'yellow',
  '3': 'green',
  '4': 'blue',
  '5': 'teal',
  '-': 'strike',
  '0': '',
};

/** Label i18n keys matching legacy `HL_LABELS`. */
export const HIGHLIGHT_LABEL_KEYS: Readonly<Record<HighlightColor, string>> = {
  '': 'fl.hl_none',
  red: 'fl.hl_red',
  yellow: 'fl.hl_yellow',
  green: 'fl.hl_green',
  blue: 'fl.hl_blue',
  teal: 'fl.hl_teal',
  strike: 'fl.hl_strike',
};

/** Parse Alt+1..5/-/0 hotkey into a HighlightColor (or undefined if not a highlight key). */
export function parseHighlightHotkey(ev: {
  key: string;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
}): HighlightColor | undefined {
  if (!ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return undefined;
  if (ev.key in HIGHLIGHT_HOTKEYS) return HIGHLIGHT_HOTKEYS[ev.key];
  return undefined;
}

// ============================================================
// Auto-Highlight config & pure rule evaluator
// Matches backend `internal/proxy/autohl.go` priority & logic:
//   - Priority order: red > yellow > green > blue > teal > strike (first hit wins)
//   - Within each color: AND across non-empty categories, OR within each category
// ============================================================
export type AutoHighlightCategory = 'method' | 'status' | 'type' | 'interceptor';

export interface AutoHighlightRule {
  method: string[];
  status: string[];
  type: string[];
  interceptor: string[];
}

export interface AutoHighlightConfig {
  enabled: boolean;
  colors: Record<Exclude<HighlightColor, ''>, AutoHighlightRule>;
}

export interface AutoHighlightResponse {
  config: AutoHighlightConfig;
  typeLabels: string[];
  itcLabels: string[];
}

export const AUTO_HIGHLIGHT_COLORS: ReadonlyArray<Exclude<HighlightColor, ''>> = [
  'red',
  'yellow',
  'green',
  'blue',
  'teal',
  'strike',
];

export function createEmptyAutoHighlightRule(): AutoHighlightRule {
  return { method: [], status: [], type: [], interceptor: [] };
}

export function createEmptyAutoHighlightConfig(): AutoHighlightConfig {
  return {
    enabled: false,
    colors: {
      red: createEmptyAutoHighlightRule(),
      yellow: createEmptyAutoHighlightRule(),
      green: createEmptyAutoHighlightRule(),
      blue: createEmptyAutoHighlightRule(),
      teal: createEmptyAutoHighlightRule(),
      strike: createEmptyAutoHighlightRule(),
    },
  };
}

export function countAutoHighlightConditions(cfg: AutoHighlightConfig): number {
  let n = 0;
  for (const c of AUTO_HIGHLIGHT_COLORS) {
    const r = cfg.colors[c];
    if (!r) continue;
    n += r.method.length + r.status.length + r.type.length + r.interceptor.length;
  }
  return n;
}

function matchStatusPattern(code: number, pattern: string): boolean {
  if (!pattern) return true;
  if (/^\dxx$/i.test(pattern)) return Math.floor(code / 100) === Number(pattern[0]);
  return String(code) === pattern;
}

function matchContentTypeLabel(flow: FlowSummary, label: string): boolean {
  const ct = (flow.respContentType || '').toLowerCase();
  const l = label.toLowerCase();
  if (l === 'json') return ct.includes('json');
  if (l === 'xml') return ct.includes('xml');
  if (l === 'html') return ct.includes('html') || ct.includes('xhtml');
  if (l === 'js' || l === 'javascript') return ct.includes('javascript') || ct.includes('ecmascript');
  if (l === 'css') return ct.includes('css');
  if (l === 'image' || l === 'img') return ct.startsWith('image/');
  if (l === 'text') return ct.startsWith('text/');
  if (l === 'ws' || l === 'websocket') return Boolean(flow.isWebSocket || ct.includes('websocket'));
  if (l === 'sse') return Boolean(flow.isSSE || ct.includes('event-stream'));
  if (l === 'grpc') return Boolean(flow.isGrpc || ct.includes('grpc'));
  if (l === 'protobuf' || l === 'pb') return ct.includes('protobuf');
  if (l === 'binary') return ct.includes('octet-stream');
  return ct.includes(l);
}

function matchInterceptorLabel(flow: FlowSummary, label: string): boolean {
  const list = flow.interceptors || [];
  if (list.length === 0) return false;
  const target = label.toLowerCase();
  return list.some((k) => {
    const lk = k.toLowerCase();
    if (lk === target) return true;
    // mapLocal groups under rewrite in legacy UI
    if ((target === 'rewrite' || target === 'maplocal') && (lk === 'rewrite' || lk === 'maplocal')) {
      return true;
    }
    return false;
  });
}

export function evaluateAutoHighlight(
  flow: FlowSummary,
  cfg: AutoHighlightConfig | null | undefined,
): HighlightColor {
  if (!cfg || !cfg.enabled) return '';
  const method = (flow.method || '').toUpperCase();
  const status = flow.statusCode || 0;

  for (const color of AUTO_HIGHLIGHT_COLORS) {
    const rule = cfg.colors[color];
    if (!rule) continue;
    const hasMethod = rule.method.length > 0;
    const hasStatus = rule.status.length > 0;
    const hasType = rule.type.length > 0;
    const hasItc = rule.interceptor.length > 0;
    if (!hasMethod && !hasStatus && !hasType && !hasItc) continue;

    if (hasMethod && !rule.method.some((m) => m.toUpperCase() === method)) continue;
    if (hasStatus && !rule.status.some((s) => matchStatusPattern(status, s))) continue;
    if (hasType && !rule.type.some((ty) => matchContentTypeLabel(flow, ty))) continue;
    if (hasItc && !rule.interceptor.some((it) => matchInterceptorLabel(flow, it))) continue;

    return color;
  }
  return '';
}

export async function fetchAutoHighlightConfig(): Promise<AutoHighlightResponse | null> {
  try {
    const { getJSON } = await import('../../lib/api/http');
    const data = await getJSON<Partial<AutoHighlightResponse>>('/api/autohighlight', {
      cache: 'no-store',
    });
    if (!data) return null;
    const rawCfg = data.config ?? createEmptyAutoHighlightConfig();
    const colors = createEmptyAutoHighlightConfig().colors;
    for (const c of AUTO_HIGHLIGHT_COLORS) {
      const src = rawCfg.colors?.[c];
      if (!src) continue;
      colors[c] = {
        method: Array.isArray(src.method) ? src.method.slice() : [],
        status: Array.isArray(src.status) ? src.status.slice() : [],
        type: Array.isArray(src.type) ? src.type.slice() : [],
        interceptor: Array.isArray(src.interceptor) ? src.interceptor.slice() : [],
      };
    }
    return {
      config: { enabled: Boolean(rawCfg.enabled), colors },
      typeLabels: Array.isArray(data.typeLabels) ? data.typeLabels : [],
      itcLabels: Array.isArray(data.itcLabels) ? data.itcLabels : [],
    };
  } catch {
    return null;
  }
}

export async function saveAutoHighlightConfig(
  config: AutoHighlightConfig,
): Promise<{ ok: boolean; error?: string }> {
  try {
    const { putJSON } = await import('../../lib/api/http');
    const res = await putJSON<{ ok?: boolean; error?: string }>('/api/autohighlight', { config });
    if (res?.ok === false) return { ok: false, error: res.error || 'save_failed' };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

// ============================================================
// Manual Highlight / Remark / Read API helpers
// ============================================================
export async function setFlowsHighlight(ids: readonly string[], value: HighlightColor): Promise<boolean> {
  if (ids.length === 0) return true;
  const { postJSON } = await import('../../lib/api/http');
  await postJSON('/api/flows/highlight', { ids: Array.from(ids), value });
  return true;
}

export async function setFlowsRemark(ids: readonly string[], value: string): Promise<boolean> {
  if (ids.length === 0) return true;
  const { postJSON } = await import('../../lib/api/http');
  await postJSON('/api/flows/remark', { ids: Array.from(ids), value });
  return true;
}

export async function setFlowsRead(ids: readonly string[], value: boolean): Promise<boolean> {
  if (ids.length === 0) return true;
  const { postJSON } = await import('../../lib/api/http');
  await postJSON('/api/flows/read', { ids: Array.from(ids), value });
  return true;
}

/** 200ms coalesced writer for auto-read marks so rapid clicking sends one POST. */
export function createReadBatchWriter(
  send: (ids: string[], value: boolean) => Promise<boolean> = setFlowsRead,
  delayMs = 200,
): { enqueue(id: string): void; flush(): Promise<void>; cancel(): void } {
  const pending = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | null = null;

  async function flush(): Promise<void> {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (pending.size === 0) return;
    const ids = Array.from(pending);
    pending.clear();
    try {
      await send(ids, true);
    } catch {
      /* silent retry next interaction */
    }
  }

  return {
    enqueue(id: string): void {
      if (!id) return;
      pending.add(String(id));
      if (timer !== null) return;
      timer = setTimeout(() => {
        void flush();
      }, delayMs);
    },
    flush,
    cancel(): void {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      pending.clear();
    },
  };
}

// ============================================================
// Diff Baseline Signal (uses xwin.ts defineSignal)
// ============================================================
export interface DiffFlowRef {
  id: string;
  batch: string;
  method: string;
  url: string;
  host: string;
  path: string;
  reqStartMs: number;
}

let _diffBaseSignal: XSignal<DiffFlowRef | null> | null = null;
function getDiffBaseSignal(): XSignal<DiffFlowRef | null> {
  if (!_diffBaseSignal) {
    _diffBaseSignal = defineSignal<DiffFlowRef | null>('qing.diff.base', jsonCodec<DiffFlowRef | null>(null));
  }
  return _diffBaseSignal;
}

export const diffBaseSignal: XSignal<DiffFlowRef | null> = {
  key: 'qing.diff.base',
  get: () => getDiffBaseSignal().get(),
  set: (value) => getDiffBaseSignal().set(value),
  subscribe: (fn: (value: DiffFlowRef | null, cause: SignalCause) => void) =>
    getDiffBaseSignal().subscribe(fn),
};

export function buildDiffFlowRef(flow: FlowSummary, batch = ''): DiffFlowRef {
  return {
    id: String(flow.id),
    batch,
    method: flow.method || '',
    url: flow.url || '',
    host: getFlowHost(flow),
    path: flow.path || '',
    reqStartMs: flow.reqStartMs || 0,
  };
}

export function isDiffBaseFlow(flow: FlowSummary, base: DiffFlowRef | null, batch = ''): boolean {
  if (!base || !flow?.id) return false;
  return base.id === String(flow.id) && (base.batch || '') === (batch || '');
}

export function normalizeDiffPath(path: string, relax = false): string {
  const p = path || '/';
  if (!relax) return p;
  return p
    .split('/')
    .map((seg) => {
      if (!seg) return seg;
      if (/^\d+$/.test(seg)) return ':id';
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(seg)) return ':uuid';
      if (/^[0-9a-f]{24,}$/i.test(seg)) return ':hash';
      return seg;
    })
    .join('/');
}

export function diffEndpointKey(flow: FlowSummary, relax = false): string {
  const m = (flow.method || '').toUpperCase();
  let host = getFlowHost(flow);
  let path = flow.path || '';
  if (flow.url) {
    try {
      const u = new URL(flow.url);
      host = u.host.toLowerCase();
      path = u.pathname || '/';
    } catch {
      const qi = path.indexOf('?');
      if (qi >= 0) path = path.slice(0, qi);
    }
  } else {
    const qi = path.indexOf('?');
    if (qi >= 0) path = path.slice(0, qi);
  }
  if (!host && !path) return '';
  return `${m}|${host}|${normalizeDiffPath(path || '/', relax)}`;
}

export function findPrevSameEndpoint(
  target: FlowSummary,
  flows: readonly FlowSummary[],
  relax = false,
): FlowSummary | null {
  const key = diffEndpointKey(target, relax);
  if (!key) return null;
  const tTs = Number(target.reqStartMs) || 0;
  let best: FlowSummary | null = null;
  let bestTs = -1;
  for (const cand of flows) {
    if (!cand || cand.id === target.id) continue;
    if (diffEndpointKey(cand, relax) !== key) continue;
    const cTs = Number(cand.reqStartMs) || 0;
    if (tTs > 0 && cTs > 0 && cTs >= tTs) continue;
    if (!best || cTs > bestTs) {
      best = cand;
      bestTs = cTs;
    }
  }
  return best;
}

export function findSameEndpointFlows(
  target: FlowSummary,
  flows: readonly FlowSummary[],
  relax = false,
): FlowSummary[] {
  const key = diffEndpointKey(target, relax);
  if (!key) return [];
  return flows
    .filter((cand) => cand && cand.id !== target.id && diffEndpointKey(cand, relax) === key)
    .sort((a, b) => (Number(b.reqStartMs) || 0) - (Number(a.reqStartMs) || 0));
}
