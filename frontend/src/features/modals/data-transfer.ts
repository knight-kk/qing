// ============================================================
// Data Transfer Pure Logic & State Reducers (M1-Parity #18 Part 2)
// - 5-group config tree matching Go dataTransferItemSpecs (24 items)
// - Selection / indeterminate computation with secret gating
// - Import availability mapping & batch filtering (incremental vs replace)
// - Conflict resolution reducer (single / applyAll / cancel)
// ============================================================
import type {
  DataTransferBatchMeta,
  DataTransferConflictItem,
  DataTransferGroupKey,
  DataTransferImportPayload,
  DataTransferItemStatus,
  DataTransferManifest,
  DataTransferModules,
} from './data-transfer-api';

export interface DataTransferItemDef {
  id: string;
  labelKey: string;
  showCount?: boolean;
  secret?: boolean;
}

export interface DataTransferGroupDef {
  key: DataTransferGroupKey;
  labelKey: string;
  items: DataTransferItemDef[];
}

export const CONFIG_GROUPS: DataTransferGroupDef[] = [
  {
    key: 'coreConfig',
    labelKey: 'datatransfer.grp_core',
    items: [
      { id: 'core.config', labelKey: 'datatransfer.item_core_config' },
      { id: 'core.listui', labelKey: 'datatransfer.item_core_listui' },
      { id: 'core.sslproxying', labelKey: 'datatransfer.item_core_sslproxying' },
      { id: 'core.tun', labelKey: 'datatransfer.item_core_tun' },
      { id: 'core.proto', labelKey: 'datatransfer.item_core_proto' },
      { id: 'core.grpc_presets', labelKey: 'datatransfer.item_core_grpc_presets' },
    ],
  },
  {
    key: 'rules',
    labelKey: 'datatransfer.grp_rules',
    items: [
      { id: 'rules.rules', labelKey: 'datatransfer.item_rules_rules' },
      { id: 'rules.rewrite', labelKey: 'datatransfer.item_rules_rewrite' },
      { id: 'rules.breakpoints', labelKey: 'datatransfer.item_rules_breakpoints' },
      { id: 'rules.gateway', labelKey: 'datatransfer.item_rules_gateway' },
      { id: 'rules.hosts', labelKey: 'datatransfer.item_rules_hosts' },
      { id: 'rules.throttle', labelKey: 'datatransfer.item_rules_throttle' },
      { id: 'rules.interceptors', labelKey: 'datatransfer.item_rules_interceptors' },
      { id: 'rules.reverse_proxy', labelKey: 'datatransfer.item_rules_reverse_proxy' },
      { id: 'rules.autohighlight', labelKey: 'datatransfer.item_rules_autohighlight' },
      { id: 'rules.ai_rules', labelKey: 'datatransfer.item_rules_ai_rules' },
    ],
  },
  {
    key: 'scripts',
    labelKey: 'datatransfer.grp_scripts',
    items: [
      { id: 'scripts.files', labelKey: 'datatransfer.item_scripts_files', showCount: true },
      { id: 'scripts.templates', labelKey: 'datatransfer.item_scripts_templates' },
    ],
  },
  {
    key: 'rest',
    labelKey: 'datatransfer.grp_rest',
    items: [
      { id: 'rest.collections', labelKey: 'datatransfer.item_rest_collections' },
      { id: 'rest.environments', labelKey: 'datatransfer.item_rest_environments' },
      { id: 'rest.workspace', labelKey: 'datatransfer.item_rest_workspace' },
      { id: 'rest.cookies', labelKey: 'datatransfer.item_rest_cookies', secret: true },
    ],
  },
  {
    key: 'ai',
    labelKey: 'datatransfer.grp_ai',
    items: [
      { id: 'ai.config', labelKey: 'datatransfer.item_ai_config' },
      { id: 'ai.skills', labelKey: 'datatransfer.item_ai_skills', showCount: true },
    ],
  },
];

export const LARGE_HISTORY_WARN_BYTES = 500 * 1024 * 1024;

export function getItemStatus(
  availMap: Record<string, DataTransferItemStatus> | null | undefined,
  id: string,
): DataTransferItemStatus {
  const st = availMap?.[id];
  if (!st) return { available: false, count: 0 };
  return { available: Boolean(st.available), count: st.count || 0 };
}

export function isItemExcludedBySecret(
  item: DataTransferItemDef,
  secretGate: boolean,
  includeSecrets: boolean,
): boolean {
  return Boolean(secretGate && item.secret && !includeSecrets);
}

export function isItemSelectable(
  availMap: Record<string, DataTransferItemStatus> | null | undefined,
  item: DataTransferItemDef,
  secretGate: boolean,
  includeSecrets: boolean,
): boolean {
  return (
    getItemStatus(availMap, item.id).available &&
    !isItemExcludedBySecret(item, secretGate, includeSecrets)
  );
}

export interface GroupCheckState {
  disabled: boolean;
  checked: boolean;
  indeterminate: boolean;
  selectedCount: number;
  selectableCount: number;
}

export function getGroupCheckState(
  group: DataTransferGroupDef,
  availMap: Record<string, DataTransferItemStatus> | null | undefined,
  selected: ReadonlySet<string>,
  secretGate: boolean,
  includeSecrets: boolean,
): GroupCheckState {
  let selectableCount = 0;
  let selectedCount = 0;
  for (const item of group.items) {
    if (!isItemSelectable(availMap, item, secretGate, includeSecrets)) continue;
    selectableCount += 1;
    if (selected.has(item.id)) selectedCount += 1;
  }
  return {
    disabled: selectableCount === 0,
    checked: selectableCount > 0 && selectedCount === selectableCount,
    indeterminate: selectedCount > 0 && selectedCount < selectableCount,
    selectedCount,
    selectableCount,
  };
}

export function toggleGroupSelection(
  group: DataTransferGroupDef,
  availMap: Record<string, DataTransferItemStatus> | null | undefined,
  selected: ReadonlySet<string>,
  checked: boolean,
  secretGate: boolean,
  includeSecrets: boolean,
): Set<string> {
  const next = new Set(selected);
  for (const item of group.items) {
    if (!isItemSelectable(availMap, item, secretGate, includeSecrets)) continue;
    if (checked) next.add(item.id);
    else next.delete(item.id);
  }
  return next;
}

export function toggleItemSelection(
  selected: ReadonlySet<string>,
  itemId: string,
  checked: boolean,
): Set<string> {
  const next = new Set(selected);
  if (checked) next.add(itemId);
  else next.delete(itemId);
  return next;
}

export function selectAllItems(
  availMap: Record<string, DataTransferItemStatus> | null | undefined,
  secretGate: boolean,
  includeSecrets: boolean,
): Set<string> {
  const next = new Set<string>();
  for (const grp of CONFIG_GROUPS) {
    for (const item of grp.items) {
      if (isItemSelectable(availMap, item, secretGate, includeSecrets)) {
        next.add(item.id);
      }
    }
  }
  return next;
}

export function getEffectiveSelectedItems(
  availMap: Record<string, DataTransferItemStatus> | null | undefined,
  selected: ReadonlySet<string>,
  secretGate: boolean,
  includeSecrets: boolean,
): string[] {
  const out: string[] = [];
  for (const grp of CONFIG_GROUPS) {
    for (const item of grp.items) {
      if (selected.has(item.id) && isItemSelectable(availMap, item, secretGate, includeSecrets)) {
        out.push(item.id);
      }
    }
  }
  return out;
}

export function countEffectiveAvailableItems(
  availMap: Record<string, DataTransferItemStatus> | null | undefined,
  secretGate: boolean,
  includeSecrets: boolean,
): number {
  let total = 0;
  for (const grp of CONFIG_GROUPS) {
    for (const item of grp.items) {
      if (isItemSelectable(availMap, item, secretGate, includeSecrets)) total += 1;
    }
  }
  return total;
}

export function buildImportAvailMap(
  manifest: DataTransferManifest | null | undefined,
): Record<string, DataTransferItemStatus> {
  const map: Record<string, DataTransferItemStatus> = {};
  const set = new Set(manifest?.items ?? []);
  const counts = manifest?.counts;
  for (const grp of CONFIG_GROUPS) {
    for (const item of grp.items) {
      const available = set.has(item.id);
      let count = available ? 1 : 0;
      if (item.id === 'scripts.files') count = counts?.scriptFiles ?? 0;
      else if (item.id === 'ai.skills') count = counts?.skillFiles ?? 0;
      map[item.id] = { available, count };
    }
  }
  return map;
}

export function getImportSelectableBatches(
  manifest: DataTransferManifest | null | undefined,
  mode: 'incremental' | 'replace',
): DataTransferBatchMeta[] {
  const all = manifest?.historyBatches ?? [];
  if (mode === 'replace') return [...all];
  return all.filter((b) => !b.alreadyExists);
}

export function buildImportPayload(params: {
  path: string;
  mode: 'incremental' | 'replace';
  manifest: DataTransferManifest;
  selectedItems: ReadonlySet<string>;
  selectedBatches: ReadonlySet<string>;
  otherHist: { restHistory: boolean; grpcHistory: boolean; aiHistory: boolean };
  conflictDecisions?: Record<string, 'incoming' | 'local'>;
  defaultConflictPolicy?: 'incoming' | 'local';
}): DataTransferImportPayload {
  const modules: DataTransferModules = {
    coreConfig: false,
    rules: false,
    scripts: false,
    rest: false,
    ai: false,
    captureHistory: params.selectedBatches.size > 0,
    restHistory: Boolean(params.manifest.modules?.restHistory && params.otherHist.restHistory),
    grpcHistory: Boolean(params.manifest.modules?.grpcHistory && params.otherHist.grpcHistory),
    aiHistory: Boolean(params.manifest.modules?.aiHistory && params.otherHist.aiHistory),
  };
  for (const grp of CONFIG_GROUPS) {
    modules[grp.key] = grp.items.some((it) => params.selectedItems.has(it.id));
  }
  const payload: DataTransferImportPayload = {
    path: params.path,
    mode: params.mode,
    modules,
    items: Array.from(params.selectedItems),
    historyBatchIds: modules.captureHistory ? Array.from(params.selectedBatches) : [],
  };
  if (params.conflictDecisions && Object.keys(params.conflictDecisions).length > 0) {
    payload.conflictDecisions = { ...params.conflictDecisions };
  }
  if (params.defaultConflictPolicy) {
    payload.defaultConflictPolicy = params.defaultConflictPolicy;
  }
  return payload;
}

// ---- Conflict Resolution Reducer ----

export type ConflictAction = 'local' | 'incoming' | 'cancel';

export interface ConflictState {
  conflicts: DataTransferConflictItem[];
  index: number;
  decisions: Record<string, 'local' | 'incoming'>;
  defaultPolicy: '' | 'local' | 'incoming';
  overwriteCount: number;
  skipCount: number;
  status: 'active' | 'resolved' | 'canceled';
}

export function createConflictState(conflicts: DataTransferConflictItem[]): ConflictState {
  return {
    conflicts: [...conflicts],
    index: 0,
    decisions: {},
    defaultPolicy: '',
    overwriteCount: 0,
    skipCount: 0,
    status: conflicts.length > 0 ? 'active' : 'resolved',
  };
}

export function applyConflictDecision(
  state: ConflictState,
  action: ConflictAction,
  applyAll = false,
): ConflictState {
  if (state.status !== 'active' || state.index >= state.conflicts.length) {
    return state;
  }
  if (action === 'cancel') {
    return { ...state, status: 'canceled' };
  }

  const decisions = { ...state.decisions };
  let overwriteCount = state.overwriteCount;
  let skipCount = state.skipCount;
  let defaultPolicy = state.defaultPolicy;

  const record = (item: DataTransferConflictItem, choice: 'local' | 'incoming') => {
    decisions[item.key] = choice;
    if (choice === 'incoming') overwriteCount += 1;
    else skipCount += 1;
  };

  record(state.conflicts[state.index], action);

  if (applyAll && state.index + 1 < state.conflicts.length) {
    defaultPolicy = action;
    for (let i = state.index + 1; i < state.conflicts.length; i += 1) {
      record(state.conflicts[i], action);
    }
    return {
      ...state,
      decisions,
      defaultPolicy,
      overwriteCount,
      skipCount,
      index: state.conflicts.length,
      status: 'resolved',
    };
  }

  const nextIndex = state.index + 1;
  return {
    ...state,
    decisions,
    defaultPolicy,
    overwriteCount,
    skipCount,
    index: nextIndex,
    status: nextIndex >= state.conflicts.length ? 'resolved' : 'active',
  };
}

export function currentConflictItem(state: ConflictState): DataTransferConflictItem | null {
  if (state.status !== 'active') return null;
  return state.conflicts[state.index] ?? null;
}

// ---- Formatting helpers ----

export function formatBytes(bytes: number): string {
  const n = Number(bytes || 0);
  if (!(n > 0)) return '0 B';
  if (n >= 1024 * 1024 * 1024) return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${Math.round(n)} B`;
}

export function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor((ms || 0) / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return m > 0 ? `${m}m ${String(s).padStart(2, '0')}s` : `${s}s`;
}

export function formatTimestamp(ts?: number): string {
  if (!ts) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function batchDisplayName(b: DataTransferBatchMeta): string {
  const custom = String(b.name || '').trim();
  if (custom) return custom;
  if (b.startedAt) {
    const d = new Date(b.startedAt);
    if (!Number.isNaN(d.getTime())) {
      const pad = (n: number) => String(n).padStart(2, '0');
      return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    }
  }
  return String(b.id || '');
}
