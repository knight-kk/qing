// ============================================================
// Rule Modals Reactive Bus (M2 Integration / Step 3A)
//
// Centralizes open/close state and handoff context for all 5
// migrated M2 rule families (17 modal surfaces):
//   - Rewrite: List, TypePicker, Editor, ModifyAssist, DynamicAssist
//   - Mirror:  List, Editor
//   - Gateway: List, Editor, TargetPick
//   - Breakpoint: List, Editor, Exec (request | response)
//   - Script:  List, Editor, Templates, Env
//
// Kept free of heavy modal component imports so main.html stays lean;
// RulesModalsHost.svelte dynamically imports each modal on first open.
// ============================================================
import type { BreakpointItem, BreakpointPhase } from '../breakpoint/breakpoint-utils';
import type { GatewayEntry } from '../gateway/gateway-api';
import type { MirrorRule } from '../mirror/mirror-api';
import type {
  DynamicAssistContext,
  ModifyAssistContext,
  ModifyOp,
  RewritePrefill,
  RewriteRule,
  RewriteType,
} from '../rewrite/rewrite-types';

export type TargetPickChoice =
  | { mode: 'existing'; id: string }
  | { mode: 'new' }
  | { mode: 'cancel' };

export interface RewriteListState {
  open: boolean;
  prefill: RewritePrefill | null;
  refreshKey: number;
}

export interface RewritePickerState {
  open: boolean;
  folder: string;
  prefill: RewritePrefill | null;
}

export interface RewriteEditorState {
  open: boolean;
  ruleId: string | null;
  initialType: RewriteType;
  initialRule: RewriteRule | null;
  prefill: RewritePrefill | null;
  folders: string[];
}

export interface ModifyAssistState {
  open: boolean;
  target: 'req' | 'resp';
  sessionId: string;
  ruleName: string;
  ruleUrl: string;
  ruleMethod: string;
  wildcard: boolean;
  initialOps: ModifyOp[];
}

export interface DynamicAssistState {
  open: boolean;
  sessionId: string;
  reType: 'replaceRequest' | 'replaceResponse';
  ruleName: string;
  ruleUrl: string;
  ruleMethod: string;
  wildcard: boolean;
  bodyText: string;
}

export interface MirrorListState {
  open: boolean;
  prefill: Record<string, unknown> | null;
}

export interface MirrorEditorState {
  open: boolean;
  rule: MirrorRule | null;
  folders: string[];
  defaultFolder: string;
  initialFilter: string;
}

export interface GatewayListState {
  open: boolean;
  prefill: Record<string, unknown> | null;
}

export interface GatewayEditorState {
  open: boolean;
  entry: GatewayEntry | null;
  isNew: boolean;
  folders: string[];
  defaultFolder: string;
  onSave?: (entry: GatewayEntry, wasNew: boolean) => Promise<boolean>;
  onDelete?: (entry: GatewayEntry) => void;
}

export interface GatewayTargetPickState {
  open: boolean;
  candidates: GatewayEntry[];
  folders: string[];
  targetLabel: string;
  onSelect?: (choice: TargetPickChoice) => void;
}

export interface BreakpointListState {
  open: boolean;
  prefill: Record<string, unknown> | null;
}

export interface BreakpointEditorState {
  open: boolean;
  ruleId: string;
  initialItem: BreakpointItem | null;
  presetFolder: string;
}

export interface BreakpointExecState {
  open: boolean;
  phase: BreakpointPhase;
}

export interface ScriptListState {
  open: boolean;
  refreshKey: number;
  prefill: Record<string, unknown> | null;
}

export interface ScriptEditorState {
  open: boolean;
  ruleId: string;
  initialCode: string;
}

export interface ScriptTemplatesState {
  open: boolean;
}

export interface ScriptEnvState {
  open: boolean;
}

export interface RulesModalBusSnapshot {
  rewriteList: RewriteListState;
  rewritePicker: RewritePickerState;
  rewriteEditor: RewriteEditorState;
  modifyAssist: ModifyAssistState;
  dynamicAssist: DynamicAssistState;
  mirrorList: MirrorListState;
  mirrorEditor: MirrorEditorState;
  gatewayList: GatewayListState;
  gatewayEditor: GatewayEditorState;
  gatewayTargetPick: GatewayTargetPickState;
  breakpointList: BreakpointListState;
  breakpointEditor: BreakpointEditorState;
  breakpointExec: BreakpointExecState;
  scriptList: ScriptListState;
  scriptEditor: ScriptEditorState;
  scriptTemplates: ScriptTemplatesState;
  scriptEnv: ScriptEnvState;
}

const PREFILL_STORAGE_KEY = 'qing.prefill';

const state: RulesModalBusSnapshot = {
  rewriteList: { open: false, prefill: null, refreshKey: 0 },
  rewritePicker: { open: false, folder: '', prefill: null },
  rewriteEditor: {
    open: false,
    ruleId: null,
    initialType: 'replace-resp',
    initialRule: null,
    prefill: null,
    folders: [],
  },
  modifyAssist: {
    open: false,
    target: 'resp',
    sessionId: '',
    ruleName: '',
    ruleUrl: '',
    ruleMethod: '',
    wildcard: true,
    initialOps: [],
  },
  dynamicAssist: {
    open: false,
    sessionId: '',
    reType: 'replaceResponse',
    ruleName: '',
    ruleUrl: '',
    ruleMethod: '',
    wildcard: true,
    bodyText: '',
  },
  mirrorList: { open: false, prefill: null },
  mirrorEditor: {
    open: false,
    rule: null,
    folders: [],
    defaultFolder: '',
    initialFilter: '',
  },
  gatewayList: { open: false, prefill: null },
  gatewayEditor: {
    open: false,
    entry: null,
    isNew: true,
    folders: [],
    defaultFolder: '',
  },
  gatewayTargetPick: {
    open: false,
    candidates: [],
    folders: [],
    targetLabel: '',
  },
  breakpointList: { open: false, prefill: null },
  breakpointEditor: {
    open: false,
    ruleId: '',
    initialItem: null,
    presetFolder: '',
  },
  breakpointExec: {
    open: false,
    phase: 'request',
  },
  scriptList: { open: false, refreshKey: 0, prefill: null },
  scriptEditor: { open: false, ruleId: '', initialCode: '' },
  scriptTemplates: { open: false },
  scriptEnv: { open: false },
};

type Listener = (snap: RulesModalBusSnapshot) => void;
const listeners = new Set<Listener>();

function snapshot(): RulesModalBusSnapshot {
  // Each mutator replaces its own slice object; shallow-copying only the top-level
  // container preserves exact identity on unchanged slices so sibling modal updates
  // never re-trigger unrelated editor init effects.
  return { ...state };
}

function emit(): void {
  const snap = snapshot();
  for (const fn of listeners) fn(snap);
}

export function getRulesModalBusSnapshot(): RulesModalBusSnapshot {
  return snapshot();
}

export function subscribeRulesModalBus(fn: Listener): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

// ---- Rewrite ----

export function openRewriteList(prefill?: RewritePrefill | null): void {
  state.rewriteList = {
    open: true,
    prefill: prefill ?? null,
    refreshKey: state.rewriteList.refreshKey + 1,
  };
  emit();
}

export function closeRewriteList(): void {
  state.rewriteList = { ...state.rewriteList, open: false };
  emit();
}

export function bumpRewriteList(): void {
  state.rewriteList = {
    ...state.rewriteList,
    refreshKey: state.rewriteList.refreshKey + 1,
  };
  emit();
}

export function openRewritePicker(opts?: {
  folder?: string;
  prefill?: RewritePrefill | null;
}): void {
  state.rewritePicker = {
    open: true,
    folder: opts?.folder ?? '',
    prefill: opts?.prefill ?? null,
  };
  emit();
}

export function closeRewritePicker(): void {
  state.rewritePicker = { ...state.rewritePicker, open: false };
  emit();
}

export function openRewriteEditor(opts?: {
  ruleId?: string | null;
  initialType?: RewriteType;
  initialRule?: RewriteRule | null;
  prefill?: RewritePrefill | null;
  folders?: string[];
}): void {
  state.rewriteEditor = {
    open: true,
    ruleId: opts?.ruleId ?? opts?.initialRule?.id ?? null,
    initialType: opts?.initialType ?? 'replace-resp',
    initialRule: opts?.initialRule ?? null,
    prefill: opts?.prefill ?? null,
    folders: opts?.folders ? [...opts.folders] : [],
  };
  emit();
}

export function closeRewriteEditor(): void {
  state.rewriteEditor = { ...state.rewriteEditor, open: false };
  emit();
}

export function openModifyAssist(
  ctx: Partial<ModifyAssistContext> & {
    sessionId?: string;
    ruleName?: string;
    ruleUrl?: string;
    ruleMethod?: string;
    wildcard?: boolean;
  },
): void {
  state.modifyAssist = {
    open: true,
    target: ctx.target ?? 'resp',
    sessionId: ctx.sessionId ?? '',
    ruleName: ctx.ruleName ?? '',
    ruleUrl: ctx.ruleUrl ?? '',
    ruleMethod: ctx.ruleMethod ?? '',
    wildcard: ctx.wildcard !== false,
    initialOps: Array.isArray(ctx.ops) ? [...ctx.ops] : [],
  };
  emit();
}

export function closeModifyAssist(): void {
  state.modifyAssist = { ...state.modifyAssist, open: false };
  emit();
}

export function openDynamicAssist(
  ctx: Partial<DynamicAssistContext> & {
    sessionId?: string;
    ruleName?: string;
    ruleUrl?: string;
    ruleMethod?: string;
    wildcard?: boolean;
  },
): void {
  state.dynamicAssist = {
    open: true,
    sessionId: ctx.sessionId ?? '',
    reType: ctx.target === 'req' ? 'replaceRequest' : 'replaceResponse',
    ruleName: ctx.ruleName ?? '',
    ruleUrl: ctx.ruleUrl ?? '',
    ruleMethod: ctx.ruleMethod ?? '',
    wildcard: ctx.wildcard !== false,
    bodyText: ctx.bodyText ?? '',
  };
  emit();
}

export function closeDynamicAssist(): void {
  state.dynamicAssist = { ...state.dynamicAssist, open: false };
  emit();
}

// ---- Mirror ----

export function openMirrorList(prefill?: Record<string, unknown> | null): void {
  state.mirrorList = { open: true, prefill: prefill ?? null };
  emit();
}

export function closeMirrorList(): void {
  state.mirrorList = { ...state.mirrorList, open: false };
  emit();
}

export function openMirrorEditor(opts?: {
  rule?: MirrorRule | null;
  folders?: string[];
  defaultFolder?: string;
  initialFilter?: string;
}): void {
  state.mirrorEditor = {
    open: true,
    rule: opts?.rule ?? null,
    folders: opts?.folders ? [...opts.folders] : [],
    defaultFolder: opts?.defaultFolder ?? '',
    initialFilter: opts?.initialFilter ?? '',
  };
  emit();
}

export function closeMirrorEditor(): void {
  state.mirrorEditor = { ...state.mirrorEditor, open: false };
  emit();
}

// ---- Gateway ----

export function openGatewayList(prefill?: Record<string, unknown> | null): void {
  state.gatewayList = { open: true, prefill: prefill ?? null };
  emit();
}

export function closeGatewayList(): void {
  state.gatewayList = { ...state.gatewayList, open: false };
  emit();
}

export function openGatewayEditor(opts?: {
  entry?: GatewayEntry | null;
  isNew?: boolean;
  folders?: string[];
  defaultFolder?: string;
  onSave?: (entry: GatewayEntry, wasNew: boolean) => Promise<boolean>;
  onDelete?: (entry: GatewayEntry) => void;
}): void {
  state.gatewayEditor = {
    open: true,
    entry: opts?.entry ?? null,
    isNew: opts?.isNew ?? !opts?.entry,
    folders: opts?.folders ? [...opts.folders] : [],
    defaultFolder: opts?.defaultFolder ?? '',
    onSave: opts?.onSave,
    onDelete: opts?.onDelete,
  };
  emit();
}

export function closeGatewayEditor(): void {
  state.gatewayEditor = { ...state.gatewayEditor, open: false };
  emit();
}

export function openGatewayTargetPick(opts: {
  candidates: GatewayEntry[];
  folders: string[];
  targetLabel: string;
  onSelect: (choice: TargetPickChoice) => void;
}): void {
  state.gatewayTargetPick = {
    open: true,
    candidates: [...opts.candidates],
    folders: [...opts.folders],
    targetLabel: opts.targetLabel,
    onSelect: opts.onSelect,
  };
  emit();
}

export function closeGatewayTargetPick(): void {
  state.gatewayTargetPick = { ...state.gatewayTargetPick, open: false };
  emit();
}

// ---- Breakpoint ----

export function openBreakpointList(prefill?: Record<string, unknown> | null): void {
  state.breakpointList = { open: true, prefill: prefill ?? null };
  emit();
}

export function closeBreakpointList(): void {
  state.breakpointList = { ...state.breakpointList, open: false };
  emit();
}

export function openBreakpointEditor(opts?: {
  ruleId?: string;
  initialItem?: BreakpointItem | null;
  presetFolder?: string;
}): void {
  state.breakpointEditor = {
    open: true,
    ruleId: opts?.ruleId ?? opts?.initialItem?.id ?? '',
    initialItem: opts?.initialItem ?? null,
    presetFolder: opts?.presetFolder ?? '',
  };
  emit();
}

export function closeBreakpointEditor(): void {
  state.breakpointEditor = { ...state.breakpointEditor, open: false };
  emit();
}

export function openBreakpointExec(phase: BreakpointPhase = 'request'): void {
  state.breakpointExec = { open: true, phase };
  emit();
}

export function closeBreakpointExec(): void {
  state.breakpointExec = { ...state.breakpointExec, open: false };
  emit();
}

// ---- Script ----

export function openScriptList(prefill?: Record<string, unknown> | null): void {
  state.scriptList = {
    open: true,
    refreshKey: state.scriptList.refreshKey + 1,
    prefill: prefill ?? null,
  };
  emit();
}

export function closeScriptList(): void {
  state.scriptList = { ...state.scriptList, open: false };
  emit();
}

export function bumpScriptList(): void {
  state.scriptList = {
    ...state.scriptList,
    refreshKey: state.scriptList.refreshKey + 1,
  };
  emit();
}

export function openScriptEditor(ruleId = '', initialCode = ''): void {
  state.scriptEditor = { open: true, ruleId, initialCode };
  emit();
}

export function closeScriptEditor(): void {
  state.scriptEditor = { ...state.scriptEditor, open: false };
  emit();
}

export function openScriptTemplates(): void {
  state.scriptTemplates = { open: true };
  emit();
}

export function closeScriptTemplates(): void {
  state.scriptTemplates = { open: false };
  emit();
}

export function openScriptEnv(): void {
  state.scriptEnv = { open: true };
  emit();
}

export function closeScriptEnv(): void {
  state.scriptEnv = { open: false };
  emit();
}

// ---- Prefill routing ----

const REWRITE_PREFILL_TYPE_MAP: Record<string, RewriteType> = {
  redirect: 'redirect',
  maplocal: 'replace-resp',
  'map-local': 'replace-resp',
  replacereq: 'replace-req',
  replacerequest: 'replace-req',
  'replace-req': 'replace-req',
  replaceresp: 'replace-resp',
  replaceresponse: 'replace-resp',
  'replace-resp': 'replace-resp',
  modifyreq: 'modify-req',
  modifyrequest: 'modify-req',
  'modify-req': 'modify-req',
  modifyresp: 'modify-resp',
  modifyresponse: 'modify-resp',
  'modify-resp': 'modify-resp',
};

export function normalizeRewritePrefill(raw: Record<string, unknown>): RewritePrefill {
  const rawType = typeof raw.type === 'string' ? raw.type.trim().toLowerCase() : '';
  const mappedType = REWRITE_PREFILL_TYPE_MAP[rawType];
  const url =
    typeof raw.urlPattern === 'string'
      ? raw.urlPattern
      : typeof raw.url === 'string'
        ? raw.url
        : typeof raw.value === 'string'
          ? raw.value
          : undefined;
  return {
    action: typeof raw.action === 'string' ? raw.action : 'new',
    id: typeof raw.id === 'string' ? raw.id : undefined,
    ruleId: typeof raw.ruleId === 'string' ? raw.ruleId : undefined,
    name: typeof raw.name === 'string' ? raw.name : undefined,
    remark: typeof raw.remark === 'string' ? raw.remark : undefined,
    type: mappedType ?? (typeof raw.type === 'string' ? raw.type : undefined),
    folder: typeof raw.folder === 'string' ? raw.folder : undefined,
    method: typeof raw.method === 'string' ? raw.method : undefined,
    urlPattern: url,
    filter: typeof raw.filter === 'string' ? raw.filter : undefined,
    statusValue: typeof raw.statusValue === 'string' ? raw.statusValue : undefined,
    headersValue: typeof raw.headersValue === 'string' ? raw.headersValue : undefined,
    bodyValue: typeof raw.bodyValue === 'string' ? raw.bodyValue : undefined,
    bodyType: typeof raw.bodyType === 'string' ? raw.bodyType : undefined,
    redirectTo: typeof raw.redirectTo === 'string' ? raw.redirectTo : undefined,
    redirectExclude: typeof raw.redirectExclude === 'string' ? raw.redirectExclude : undefined,
    preserveHost: typeof raw.preserveHost === 'boolean' ? raw.preserveHost : undefined,
    ts: typeof raw.ts === 'number' ? raw.ts : undefined,
  };
}

export function isMigratedRulePrefillKind(kind: string): boolean {
  const k = kind.toLowerCase();
  return k === 'rewrite' || k === 'mirror' || k === 'gateway' || k === 'breakpoint' || k === 'script';
}

function writePrefillStorage(payload: Record<string, unknown>): void {
  try {
    localStorage.setItem(PREFILL_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    /* ignore unavailable storage */
  }
}

/**
 * Handles a `qing.prefill` payload (from either same-window capture context menu
 * or cross-window `xwinSignals.prefill`). Returns true if routed to an M2 modal.
 */
export function handleRulePrefill(raw: Record<string, unknown> | null | undefined): boolean {
  if (!raw || typeof raw !== 'object') return false;
  const kind = String(raw.kind ?? '').toLowerCase();
  if (!isMigratedRulePrefillKind(kind)) return false;

  const ts = typeof raw.ts === 'number' ? raw.ts : Date.now();
  if (Date.now() - ts > 15_000) return false;

  const withTs: Record<string, unknown> = { ...raw, kind, ts };
  writePrefillStorage(withTs);

  if (kind === 'rewrite') {
    const pf = normalizeRewritePrefill(withTs);
    if (pf.action === 'edit' && (pf.ruleId || pf.id)) {
      openRewriteEditor({ ruleId: pf.ruleId || pf.id, prefill: pf });
    } else if (pf.type && REWRITE_PREFILL_TYPE_MAP[String(pf.type).toLowerCase()]) {
      openRewriteEditor({
        initialType: REWRITE_PREFILL_TYPE_MAP[String(pf.type).toLowerCase()],
        prefill: pf,
      });
    } else {
      openRewriteList(pf);
    }
    return true;
  }

  if (kind === 'mirror') {
    openMirrorList(withTs);
    return true;
  }

  if (kind === 'gateway') {
    openGatewayList(withTs);
    return true;
  }

  if (kind === 'breakpoint') {
    openBreakpointList(withTs);
    return true;
  }

  if (kind === 'script') {
    const ruleId =
      typeof withTs.ruleId === 'string'
        ? withTs.ruleId
        : typeof withTs.scriptId === 'string'
          ? withTs.scriptId
          : '';
    if (ruleId) openScriptEditor(ruleId);
    else openScriptList(withTs);
    return true;
  }

  return false;
}

/**
 * Dispatches a migrated rule prefill from same-window callers (e.g. capture context menu)
 * and persists `qing.prefill` for any listening child window.
 */
export function dispatchRulePrefill(payload: Record<string, unknown>): boolean {
  return handleRulePrefill(payload);
}
