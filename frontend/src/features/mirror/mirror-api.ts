// ============================================================
// Mirror Rules API Client & Pure Helpers (Issue #8)
// Matches Go backend `/api/interceptors` & `/api/interceptors/upsert`
// (`src/core/internal/uisrv/ext.go`, `src/core/internal/proxy/ext.go`).
// ============================================================
import { getJSON, postJSON, putJSON } from '../../lib/api/http';
import { ensureAncestors, norm, planImportFolders } from '../rules/rule-folder-tree';

export type MirrorStrategy = 'mirror' | 'connect' | 'preserve';
export type MirrorCertCN = 'preserve';

export interface MirrorRule {
  id: string;
  kind: 'mirror';
  enabled: boolean;
  name: string;
  folder: string;
  filter: string;
  target: string;
  headerHost: MirrorStrategy;
  sni: MirrorStrategy;
  certCN: MirrorCertCN;
}

export interface RawExtRule {
  id?: string;
  kind?: string;
  enabled?: boolean;
  name?: string;
  folder?: string;
  filter?: string;
  method?: string;
  url?: string;
  target?: string;
  headerHost?: string;
  sni?: string;
  certCN?: string;
  script?: string;
  runtime?: string;
  phase?: string;
}

export interface ExtConfig {
  mirrorEnabled: boolean;
  scriptEnabled: boolean;
  mirrorFolders: string[];
  scriptFolders: string[];
  scriptEnv?: {
    python?: string;
    timeoutSec?: number;
  };
}

interface InterceptorsResponse {
  status?: string;
  config?: Partial<ExtConfig>;
  rules?: RawExtRule[];
}

interface UpsertResponse {
  ok?: boolean;
  status?: string;
  item?: RawExtRule;
}

export interface MirrorStateSnapshot {
  config: ExtConfig;
  rules: MirrorRule[];
}

export interface MirrorValidationResult {
  ok: boolean;
  filterErrKey: string;
  targetErrKey: string;
}

export interface MirrorExportPayload {
  _type: 'qing-interceptor';
  _version: 2;
  kind: 'mirror';
  folders: string[];
  rules: MirrorRule[];
}

export interface MirrorImportPlan {
  folders: string[];
  rulesToAdd: MirrorRule[];
  addedFolderNames: string[];
  skipped: number;
}

const TARGET_URL_RE = /^https?:\/\/[^/\s]+/i;

export function newMirrorId(): string {
  return `mirror-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function normalizeMirrorStrategy(raw: unknown): MirrorStrategy {
  const v = String(raw ?? '').trim().toLowerCase();
  if (v === 'preserve') return 'preserve';
  if (v === 'connect') return 'connect';
  return 'mirror';
}

export function normalizeExtConfig(raw?: Partial<ExtConfig> | null): ExtConfig {
  return {
    mirrorEnabled: Boolean(raw?.mirrorEnabled),
    scriptEnabled: Boolean(raw?.scriptEnabled),
    mirrorFolders: ensureAncestors(Array.isArray(raw?.mirrorFolders) ? raw.mirrorFolders : []),
    scriptFolders: ensureAncestors(Array.isArray(raw?.scriptFolders) ? raw.scriptFolders : []),
    scriptEnv: raw?.scriptEnv ? { ...raw.scriptEnv } : undefined,
  };
}

export function normalizeMirrorRule(raw: Partial<RawExtRule> | null | undefined): MirrorRule {
  return {
    id: String(raw?.id ?? '').trim() || newMirrorId(),
    kind: 'mirror',
    enabled: raw?.enabled !== false,
    name: String(raw?.name ?? '').trim(),
    folder: norm(raw?.folder ?? ''),
    filter: String(raw?.filter ?? '').trim(),
    target: String(raw?.target ?? '').trim(),
    headerHost: normalizeMirrorStrategy(raw?.headerHost),
    sni: normalizeMirrorStrategy(raw?.sni),
    // Core invariant: certificate CN is determined by the CONNECT host during MITM
    // and can only be `preserve`. Always lock it regardless of incoming data.
    certCN: 'preserve',
  };
}

export function createBlankMirrorRule(folder = '', filter = ''): MirrorRule {
  return {
    id: newMirrorId(),
    kind: 'mirror',
    enabled: true,
    name: '',
    folder: norm(folder),
    filter: String(filter).trim(),
    target: '',
    headerHost: 'mirror',
    sni: 'mirror',
    certCN: 'preserve',
  };
}

/**
 * Validates Mirror rule draft with strictly separated error slots:
 * - filter errors go into `filterErrKey`
 * - target address errors go into `targetErrKey`
 * Target validation errors MUST NEVER be routed into the filter error slot.
 */
export function validateMirrorDraft(draft: {
  filter: string;
  target: string;
}): MirrorValidationResult {
  const filter = String(draft.filter ?? '').trim();
  const target = String(draft.target ?? '').trim();
  const filterErrKey = filter ? '' : 'mr.fill_filter';
  let targetErrKey = '';
  if (!target) {
    targetErrKey = 'mr.fill_target';
  } else if (!TARGET_URL_RE.test(target)) {
    targetErrKey = 'mr.target_http';
  }
  return {
    ok: !filterErrKey && !targetErrKey,
    filterErrKey,
    targetErrKey,
  };
}

export function isTargetRelatedErrorMessage(msg: string): boolean {
  const lower = String(msg ?? '').toLowerCase();
  return (
    lower.includes('target') ||
    lower.includes('http://') ||
    lower.includes('https://') ||
    lower.includes('certcn') ||
    lower.includes('headerhost') ||
    lower.includes('sni')
  );
}

export function mirrorRuleFolderOf(rule: MirrorRule, folders: readonly string[]): string {
  const fp = norm(rule.folder);
  return fp && folders.includes(fp) ? fp : '';
}

export function mirrorMatchRule(rule: MirrorRule, queryLower: string): boolean {
  if (!queryLower) return true;
  return (
    rule.name.toLowerCase().includes(queryLower) ||
    rule.filter.toLowerCase().includes(queryLower) ||
    rule.target.toLowerCase().includes(queryLower)
  );
}

export function mirrorRuleSnapshot(rule: {
  name: string;
  filter: string;
  target: string;
  folder: string;
  headerHost: MirrorStrategy;
  sni: MirrorStrategy;
}): string {
  return JSON.stringify({
    name: String(rule.name ?? '').trim(),
    filter: String(rule.filter ?? '').trim(),
    target: String(rule.target ?? '').trim(),
    folder: norm(rule.folder),
    headerHost: normalizeMirrorStrategy(rule.headerHost),
    sni: normalizeMirrorStrategy(rule.sni),
    certCN: 'preserve',
  });
}

export function uniqueRuleName(baseName: string, exists: (candidate: string) => boolean): string {
  const base = String(baseName ?? '').trim();
  if (!base || !exists(base)) return base;
  let n = 1;
  while (exists(`${base} (${n})`)) {
    n += 1;
  }
  return `${base} (${n})`;
}

export function buildMirrorExportPayload(
  folders: readonly string[],
  rules: readonly MirrorRule[],
): MirrorExportPayload {
  return {
    _type: 'qing-interceptor',
    _version: 2,
    kind: 'mirror',
    folders: ensureAncestors(Array.from(folders)),
    rules: rules.map(normalizeMirrorRule),
  };
}

export function planMirrorImport(
  rawJson: unknown,
  currentFolders: readonly string[],
  currentRules: readonly MirrorRule[],
): MirrorImportPlan {
  const arr: unknown[] = Array.isArray(rawJson)
    ? rawJson
    : rawJson && typeof rawJson === 'object' && Array.isArray((rawJson as { rules?: unknown }).rules)
      ? ((rawJson as { rules: unknown[] }).rules)
      : [];
  const srcFolders: string[] =
    rawJson &&
    typeof rawJson === 'object' &&
    Array.isArray((rawJson as { folders?: unknown }).folders)
      ? (rawJson as { folders: unknown[] }).folders.filter((x): x is string => typeof x === 'string')
      : [];

  let nextFolders = ensureAncestors(Array.from(currentFolders));
  const folderPlan = planImportFolders(nextFolders, srcFolders, uniqueRuleName);
  for (const nm of folderPlan.addedFolders) {
    if (!nextFolders.includes(nm)) nextFolders.push(nm);
  }

  const existingIds = new Set(currentRules.map((r) => r.id));
  const existingNames = new Set(currentRules.map((r) => r.name).filter(Boolean));
  const rulesToAdd: MirrorRule[] = [];
  let skipped = 0;

  for (const entry of arr) {
    if (!entry || typeof entry !== 'object') {
      skipped += 1;
      continue;
    }
    const raw = entry as Partial<RawExtRule>;
    const filter = String(raw.filter ?? '').trim();
    if (!filter) {
      skipped += 1;
      continue;
    }
    const mappedFolder = folderPlan.mapFolder(String(raw.folder ?? ''));
    if (mappedFolder) {
      nextFolders = ensureAncestors([...nextFolders, mappedFolder]);
    }
    const rawId = String(raw.id ?? '').trim();
    const id = rawId && !existingIds.has(rawId) ? rawId : newMirrorId();
    existingIds.add(id);

    const baseName = String(raw.name ?? '').trim();
    const name = baseName ? uniqueRuleName(baseName, (c) => existingNames.has(c)) : '';
    if (name) existingNames.add(name);

    rulesToAdd.push(
      normalizeMirrorRule({
        ...raw,
        id,
        kind: 'mirror',
        name,
        filter,
        folder: mappedFolder,
        certCN: 'preserve',
      }),
    );
  }

  return {
    folders: ensureAncestors(nextFolders),
    rulesToAdd,
    addedFolderNames: folderPlan.addedFolders,
    skipped,
  };
}

export function parseMirrorPrefill(raw: unknown): string | null {
  if (!raw) return null;
  if (typeof raw === 'string') {
    const v = raw.trim();
    return v || null;
  }
  if (typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    if (obj.kind !== 'mirror') return null;
    const val = String(obj.value ?? obj.filter ?? '').trim();
    return val || null;
  }
  return null;
}

function toSnapshot(res: InterceptorsResponse): MirrorStateSnapshot {
  const config = normalizeExtConfig(res.config);
  const rules = Array.isArray(res.rules)
    ? res.rules.filter((r) => r && r.kind === 'mirror').map(normalizeMirrorRule)
    : [];
  return { config, rules };
}

export async function loadMirrorState(): Promise<MirrorStateSnapshot> {
  const res = await getJSON<InterceptorsResponse>('/api/interceptors', { cache: 'no-store' });
  return toSnapshot(res ?? {});
}

export interface MirrorPatchPayload {
  config?: Partial<Pick<ExtConfig, 'mirrorEnabled' | 'mirrorFolders'>>;
  rules?: readonly MirrorRule[];
}

export async function saveMirrorPatch(patch: MirrorPatchPayload): Promise<MirrorStateSnapshot> {
  const body: Record<string, unknown> = {};
  if (patch.config) {
    body.config = patch.config;
  }
  if (patch.rules) {
    body.rulesKind = 'mirror';
    body.rules = patch.rules.map(normalizeMirrorRule);
  }
  const res = await putJSON<InterceptorsResponse>('/api/interceptors', body);
  return toSnapshot(res ?? {});
}

export async function upsertMirrorRule(
  item: MirrorRule,
  prevId = '',
): Promise<MirrorRule> {
  const normalized = normalizeMirrorRule(item);
  const res = await postJSON<UpsertResponse>('/api/interceptors/upsert', {
    item: normalized,
    prevId,
  });
  return res?.item ? normalizeMirrorRule(res.item) : normalized;
}
