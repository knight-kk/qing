// ============================================================
// Gateway Rules API Client & Pure Helpers (Issue #8)
// Matches Go backend `/api/gateway`, `/api/gateway/import`, `/api/gateway/export`,
// and `/api/apps` (`src/core/internal/uisrv/gateway.go`, `src/core/internal/proxy/gateway.go`).
// ============================================================
import { getBlob, getJSON, postRaw, putJSON } from '../../lib/api/http';
import {
  ensureAncestors,
  norm,
  normalizeMutexFolders,
} from '../rules/rule-folder-tree';

export type GatewayLayer = 'l7' | 'l4';
export type GatewayAction = 'allow' | 'bypass' | 'block' | 'blockIn' | 'suspend' | 'suspendIn';
export type GatewayRuleType = 'domain' | 'ip' | 'app' | 'http' | 'ws';

export interface GatewayMatcher {
  method: string;
  url: string;
  wildcard: boolean;
  enabled: boolean;
}

export interface GatewayEntry {
  id: string;
  name: string;
  layer: GatewayLayer;
  action: GatewayAction;
  ruleType: GatewayRuleType;
  showInList: boolean;
  rules: GatewayMatcher[];
  enabled: boolean;
  folder: string;
  migratedFrom?: string;
}

export interface GatewayConfig {
  enabled: boolean;
  folders: string[];
  mutexFolders: string[];
  collapsed: Record<string, boolean>;
  gateways: GatewayEntry[];
  suspendSec?: number;
  migratedLegacy?: boolean;
}

export interface KnownAppItem {
  value: string;
  label: string;
  kind: string;
  inFlows?: boolean;
}

export interface GatewayPrefillPayload {
  ruleType: GatewayRuleType | '';
  action: GatewayAction | '';
  name: string;
  values: string[];
  reuseExisting: boolean;
}

export type GatewayPrefillResolution =
  | { mode: 'none' }
  | { mode: 'hit-existing'; entryId: string; matcherIdx: number; active: boolean }
  | { mode: 'append-single'; entryId: string }
  | { mode: 'pick-target'; candidates: GatewayEntry[]; targetLabel: string }
  | { mode: 'create-new' };

export const GW_MUTEX_LAST_KEY = 'qing.gw.mutexLast';

/** L4 / L7 Action Matrix (strictly aligned with Go `proxy/gateway.go`) */
export const GATEWAY_ACTIONS_BY_LAYER: Record<GatewayLayer, readonly GatewayAction[]> = {
  l7: ['allow', 'bypass', 'block', 'blockIn', 'suspend', 'suspendIn'],
  l4: ['allow', 'bypass', 'block'],
};

/** L4 / L7 Rule Type Matrix (strictly aligned with Go `proxy/gateway.go`) */
export const GATEWAY_RULE_TYPES_BY_LAYER: Record<GatewayLayer, readonly GatewayRuleType[]> = {
  l7: ['domain', 'ip', 'app', 'http', 'ws'],
  l4: ['domain', 'ip', 'app'],
};

/** Priority order: smaller number = higher precedence */
export const GATEWAY_ACTION_PRIORITY: Record<GatewayAction, number> = {
  allow: 0,
  bypass: 1,
  block: 2,
  blockIn: 2,
  suspend: 3,
  suspendIn: 3,
};

export function newGatewayId(): string {
  return `gw${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export function shouldShowInListOption(action: GatewayAction): boolean {
  return action === 'block' || action === 'blockIn';
}

export function gatewayActionPriority(action: GatewayAction): number {
  return GATEWAY_ACTION_PRIORITY[action] ?? 99;
}

export function normalizeGatewayLayer(raw: unknown): GatewayLayer {
  return String(raw ?? '').trim().toLowerCase() === 'l4' ? 'l4' : 'l7';
}

export function normalizeGatewayAction(raw: unknown, layer: GatewayLayer): GatewayAction {
  const v = String(raw ?? '').trim() as GatewayAction;
  const allowed = GATEWAY_ACTIONS_BY_LAYER[layer];
  return allowed.includes(v) ? v : allowed[0];
}

export function normalizeGatewayRuleType(raw: unknown, layer: GatewayLayer): GatewayRuleType {
  const v = String(raw ?? '').trim() as GatewayRuleType;
  const allowed = GATEWAY_RULE_TYPES_BY_LAYER[layer];
  return allowed.includes(v) ? v : allowed[0];
}

export function normalizeGatewayMatcher(raw: Partial<GatewayMatcher> | null | undefined): GatewayMatcher {
  return {
    method: String(raw?.method ?? ''),
    url: String(raw?.url ?? ''),
    wildcard: raw?.wildcard !== false,
    enabled: raw?.enabled !== false,
  };
}

export function normalizeGatewayEntry(raw: Partial<GatewayEntry> | null | undefined): GatewayEntry {
  const layer = normalizeGatewayLayer(raw?.layer);
  const action = normalizeGatewayAction(raw?.action ?? 'bypass', layer);
  const ruleType = normalizeGatewayRuleType(raw?.ruleType ?? 'domain', layer);
  const rules = Array.isArray(raw?.rules) ? raw.rules.map(normalizeGatewayMatcher) : [];
  const entry: GatewayEntry = {
    id: String(raw?.id ?? '').trim() || newGatewayId(),
    name: String(raw?.name ?? '').trim(),
    layer,
    action,
    ruleType,
    showInList: shouldShowInListOption(action) ? Boolean(raw?.showInList) : false,
    rules,
    enabled: raw?.enabled !== false,
    folder: norm(raw?.folder ?? ''),
  };
  if (raw?.migratedFrom) {
    entry.migratedFrom = String(raw.migratedFrom);
  }
  return entry;
}

export function createBlankGatewayEntry(extra?: Partial<GatewayEntry>): GatewayEntry {
  return normalizeGatewayEntry({
    id: newGatewayId(),
    name: '',
    layer: 'l7',
    action: 'bypass',
    ruleType: 'domain',
    showInList: false,
    rules: [{ method: '', url: '', wildcard: true, enabled: true }],
    enabled: true,
    folder: '',
    ...extra,
  });
}

export function coerceGatewayEntryForLayer(entry: GatewayEntry, nextLayer: GatewayLayer): GatewayEntry {
  const action = normalizeGatewayAction(entry.action, nextLayer);
  const ruleType = normalizeGatewayRuleType(entry.ruleType, nextLayer);
  return {
    ...entry,
    layer: nextLayer,
    action,
    ruleType,
    showInList: shouldShowInListOption(action) ? entry.showInList : false,
  };
}

export function normalizeGatewayConfig(raw: Partial<GatewayConfig> | null | undefined): GatewayConfig {
  const folders = ensureAncestors(Array.isArray(raw?.folders) ? raw.folders : []);
  const mutexFolders = normalizeMutexFolders(
    Array.isArray(raw?.mutexFolders) ? raw.mutexFolders : [],
    folders,
  );
  const collapsed: Record<string, boolean> = {};
  if (raw?.collapsed && typeof raw.collapsed === 'object') {
    for (const [k, v] of Object.entries(raw.collapsed)) {
      if (v) collapsed[norm(k)] = true;
    }
  }
  const gateways = Array.isArray(raw?.gateways)
    ? raw.gateways.map(normalizeGatewayEntry)
    : [];
  const out: GatewayConfig = {
    enabled: raw?.enabled === true,
    folders,
    mutexFolders,
    collapsed,
    gateways,
  };
  if (typeof raw?.suspendSec === 'number' && Number.isFinite(raw.suspendSec) && raw.suspendSec > 0) {
    out.suspendSec = Math.round(raw.suspendSec);
  }
  if (raw?.migratedLegacy === true) {
    out.migratedLegacy = true;
  }
  return out;
}

export function gatewayFolderOf(entry: GatewayEntry, folders: readonly string[]): string {
  const fp = norm(entry.folder);
  return fp && folders.includes(fp) ? fp : '';
}

/**
 * Flattens entries into match/storage order: root entries first, then each folder's
 * entries in folder order (independent of expand/collapse state).
 */
export function flattenGatewayEntriesForSave(cfg: GatewayConfig): GatewayEntry[] {
  const byFolder = new Map<string, GatewayEntry[]>();
  for (const f of cfg.folders) {
    if (!byFolder.has(f)) byFolder.set(f, []);
  }
  const root: GatewayEntry[] = [];
  for (const entry of cfg.gateways) {
    const f = gatewayFolderOf(entry, cfg.folders);
    if (!f) {
      root.push(entry);
    } else {
      const bucket = byFolder.get(f);
      if (bucket) bucket.push(entry);
      else byFolder.set(f, [entry]);
    }
  }
  const out = [...root];
  for (const f of cfg.folders) {
    const bucket = byFolder.get(f);
    if (bucket) out.push(...bucket);
  }
  return out;
}

export function gatewayMatchEntry(
  entry: GatewayEntry,
  queryLower: string,
  actionLabel = '',
): boolean {
  if (!queryLower) return true;
  const hay = [
    entry.name,
    entry.layer,
    entry.ruleType,
    entry.action,
    actionLabel,
    ...entry.rules.map((r) => r.url),
  ]
    .join(' ')
    .toLowerCase();
  return hay.includes(queryLower);
}

/**
 * App value normalization aligned with Go `gwAppCandidateMatches` and legacy JS:
 * case-insensitive and strips trailing `.exe` when no wildcard (`*` / `?`) is present.
 */
export function gatewayAppValueKey(v: string): string {
  const s = String(v ?? '').trim().toLowerCase();
  if (!s) return '';
  if (s.includes('*') || s.includes('?')) return s;
  if (s.endsWith('.exe') && s.length > 4) return s.slice(0, -4);
  return s;
}

export function findGatewayAppRuleIndex(entry: GatewayEntry, val: string): number {
  const targetKey = gatewayAppValueKey(val);
  if (!targetKey) return -1;
  for (let i = 0; i < entry.rules.length; i += 1) {
    const raw = String(entry.rules[i]?.url ?? '').trim();
    if (!raw) continue;
    if (gatewayAppValueKey(raw) === targetKey) return i;
  }
  return -1;
}

export function appendGatewayValuesToEntry(
  entry: GatewayEntry,
  values: readonly string[],
): { entry: GatewayEntry; added: number; firstIdx: number } {
  const rows = entry.rules.map((r) => ({ ...r }));
  const isApp = entry.ruleType === 'app';
  const keyOf = (s: string) => (isApp ? gatewayAppValueKey(s) : String(s ?? '').trim().toLowerCase());
  const existing = new Set(rows.map((r) => keyOf(r.url)).filter(Boolean));
  let added = 0;
  let firstIdx = -1;

  for (const val of values) {
    const k = keyOf(val);
    if (!k || existing.has(k)) continue;
    existing.add(k);
    if (rows.length === 1 && !rows[0].url.trim()) {
      rows[0] = { method: '', url: val, wildcard: true, enabled: true };
      if (firstIdx < 0) firstIdx = 0;
    } else {
      rows.push({ method: '', url: val, wildcard: true, enabled: true });
      if (firstIdx < 0) firstIdx = rows.length - 1;
    }
    added += 1;
  }

  return {
    entry: { ...entry, rules: rows },
    added,
    firstIdx,
  };
}

export function parseGatewayPrefill(raw: unknown): GatewayPrefillPayload | null {
  if (!raw) return null;
  if (typeof raw === 'string') {
    const v = raw.trim();
    if (!v) return null;
    return { ruleType: '', action: '', name: '', values: [v], reuseExisting: false };
  }
  if (typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (obj.kind !== undefined && obj.kind !== 'gateway') return null;
  const rawList = Array.isArray(obj.values)
    ? obj.values
    : obj.value !== undefined && obj.value !== null
      ? [obj.value]
      : [];
  const seen = new Set<string>();
  const values: string[] = [];
  for (const item of rawList) {
    const v = String(item ?? '').trim();
    if (!v) continue;
    const key = v.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    values.push(v);
  }
  const rtRaw = String(obj.ruleType ?? '').trim();
  const actRaw = String(obj.action ?? '').trim();
  const ruleType: GatewayRuleType | '' =
    rtRaw === 'domain' || rtRaw === 'ip' || rtRaw === 'app' || rtRaw === 'http' || rtRaw === 'ws'
      ? rtRaw
      : '';
  const action: GatewayAction | '' =
    actRaw === 'allow' ||
    actRaw === 'bypass' ||
    actRaw === 'block' ||
    actRaw === 'blockIn' ||
    actRaw === 'suspend' ||
    actRaw === 'suspendIn'
      ? actRaw
      : '';
  const name = String(obj.name ?? '').trim();
  const reuseExisting = Boolean(obj.reuseExisting);
  if (!values.length && !ruleType && !action && !name) return null;
  return { ruleType, action, name, values, reuseExisting };
}

/**
 * Pure resolver for `qing.prefill` targeting Gateway:
 * - When `reuseExisting && ruleType === 'app' && action === 'bypass'`:
 *   - Exact match in an existing rule -> `hit-existing`
 *   - Exactly 1 candidate -> `append-single`
 *   - >= 2 candidates -> `pick-target` (opens `GatewayTargetPickModal`)
 *   - 0 candidates -> `create-new`
 */
export function resolveGatewayPrefillAction(
  entries: readonly GatewayEntry[],
  prefill: GatewayPrefillPayload | null,
): GatewayPrefillResolution {
  if (!prefill) return { mode: 'none' };
  if (
    prefill.reuseExisting &&
    prefill.ruleType === 'app' &&
    prefill.action === 'bypass' &&
    prefill.values.length > 0
  ) {
    const appVal = prefill.values[0];
    const candidates = entries.filter((e) => e.ruleType === 'app' && e.action === 'bypass');
    let hit: { entryId: string; matcherIdx: number; active: boolean } | null = null;
    for (const entry of candidates) {
      const idx = findGatewayAppRuleIndex(entry, appVal);
      if (idx < 0) continue;
      const matcher = entry.rules[idx];
      const active = Boolean(entry.enabled && matcher && matcher.enabled !== false);
      if (!hit || (active && !hit.active)) {
        hit = { entryId: entry.id, matcherIdx: idx, active };
        if (active) break;
      }
    }
    if (hit) return { mode: 'hit-existing', ...hit };
    if (candidates.length === 1) return { mode: 'append-single', entryId: candidates[0].id };
    if (candidates.length >= 2) {
      return { mode: 'pick-target', candidates, targetLabel: appVal };
    }
  }
  return { mode: 'create-new' };
}

export function gatewayEntrySnapshot(entry: GatewayEntry): string {
  return JSON.stringify({
    name: entry.name.trim(),
    layer: entry.layer,
    action: entry.action,
    ruleType: entry.ruleType,
    enabled: entry.enabled,
    showInList: shouldShowInListOption(entry.action) ? entry.showInList : false,
    folder: norm(entry.folder),
    rules: entry.rules.map((r) => ({
      method: r.method || '',
      url: r.url || '',
      wildcard: r.wildcard !== false,
      enabled: r.enabled !== false,
    })),
  });
}

export async function loadGatewayConfig(): Promise<GatewayConfig> {
  const res = await getJSON<Partial<GatewayConfig>>('/api/gateway', { cache: 'no-store' });
  return normalizeGatewayConfig(res);
}

export async function saveGatewayConfig(cfg: GatewayConfig): Promise<{ enabled: boolean; gateways: number }> {
  const payload: GatewayConfig = {
    ...cfg,
    folders: ensureAncestors(cfg.folders),
    mutexFolders: normalizeMutexFolders(cfg.mutexFolders, ensureAncestors(cfg.folders)),
    gateways: flattenGatewayEntriesForSave(cfg),
    ...(typeof cfg.suspendSec === 'number' && cfg.suspendSec > 0
      ? { suspendSec: Math.round(cfg.suspendSec) }
      : {}),
    ...(cfg.migratedLegacy ? { migratedLegacy: true } : {}),
  };
  return putJSON<{ enabled: boolean; gateways: number }>('/api/gateway', payload);
}

export async function importGatewayRaw(rawText: string): Promise<{ added: number; gateways: number }> {
  const res = await postRaw('/api/gateway/import', rawText, 'application/json; charset=utf-8');
  const data = (await res.json()) as { status?: string; added?: number; gateways?: number; message?: string };
  if (data.status === 'error') {
    throw new Error(data.message || 'Import failed');
  }
  return {
    added: Number(data.added ?? 0),
    gateways: Number(data.gateways ?? 0),
  };
}

export async function exportGatewayBlob(native = true): Promise<Blob> {
  return getBlob(native ? '/api/gateway/export?native=1' : '/api/gateway/export', {
    cache: 'no-store',
  });
}

export async function loadKnownApps(): Promise<KnownAppItem[]> {
  try {
    const res = await getJSON<{ apps?: KnownAppItem[] }>('/api/apps', { cache: 'no-store' });
    return Array.isArray(res?.apps) ? res.apps.filter((it) => it && it.value) : [];
  } catch {
    return [];
  }
}
