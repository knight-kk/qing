// ============================================================
// Import / Export manager (M1-Parity #20).
// Supports HAR / .flow / .saz / .chlsj / .json file picker, drag-drop,
// clipboard auto-detect, OS `open-file` queue, file tab API, and
// export HAR / .flow / single or batch full JSON / merge HAR.
// Uses lib/api/http.ts & lib/save.ts (ZERO raw fetch).
// Zero hardcoded CJK literals.
// ============================================================
import { deleteJSON, getJSON, postJSON, postRaw } from '../../lib/api/http';
import type { FlowSummary } from '../../lib/flow-filter';
import { t } from '../../lib/i18n.svelte';
import { downloadFile, saveFile } from '../../lib/save';
import { toast, toastError } from '../../lib/ui/toast';

export type ImportKind = 'har' | 'flow' | 'saz' | 'chlsj';

export interface FileTabEntry {
  id: string;
  path: string;
  name: string;
  kind: string;
  memoryOnly: boolean;
  flows: FlowSummary[] | null;
  count: number;
  loading: boolean;
  loadErr: string;
  missing: boolean;
}

export interface OpenFileTabResult {
  ok: boolean;
  tab?: FileTabEntry;
  missing?: boolean;
  warnings?: string[];
  error?: string;
}

interface RawImportTabResponse {
  ok?: boolean;
  id?: string;
  path?: string;
  name?: string;
  kind?: string;
  memoryOnly?: boolean;
  flows?: FlowSummary[];
  count?: number;
  missing?: boolean;
  warnings?: string[];
  error?: string;
}

function isNativeChlsjArray(arr: unknown): boolean {
  if (!Array.isArray(arr) || arr.length === 0) return false;
  for (let i = 0; i < arr.length && i < 5; i++) {
    const it = arr[i];
    if (!it || typeof it !== 'object') continue;
    const obj = it as Record<string, unknown>;
    if ('reqHeaders' in obj || 'respHeaders' in obj || 'statusCode' in obj) return false;
    let score = 0;
    for (const k of ['protocolVersion', 'actualPort', 'times', 'durations', 'request', 'response', 'remoteAddress']) {
      if (k in obj) score += 1;
    }
    if (score >= 2) return true;
  }
  return false;
}

export function sniffImportKind(text: string, fileName = ''): ImportKind {
  const lower = String(fileName || '').toLowerCase();
  if (lower.endsWith('.saz')) return 'saz';
  if (lower.endsWith('.chlsj')) return 'chlsj';
  try {
    const d = JSON.parse(text) as Record<string, unknown> | unknown[];
    if (d && !Array.isArray(d)) {
      const log = d.log as Record<string, unknown> | undefined;
      if (log && Array.isArray(log.entries)) return 'har';
      if (Array.isArray(d.sessions)) return 'chlsj';
      if (Array.isArray(d.flows)) return 'flow';
    }
    if (isNativeChlsjArray(d)) return 'chlsj';
  } catch {
    /* default to har */
  }
  return 'har';
}

export function isBinarySazFile(file: { name?: string }, explicitKind = ''): boolean {
  if (explicitKind === 'saz') return true;
  return String(file?.name || '').toLowerCase().endsWith('.saz');
}

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = '';
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CH) as unknown as number[]);
  }
  return btoa(binary);
}

export function isSupportedImportFileName(name: string): boolean {
  const lower = String(name || '').toLowerCase();
  return (
    lower.endsWith('.har') ||
    lower.endsWith('.flow') ||
    lower.endsWith('.saz') ||
    lower.endsWith('.chlsj') ||
    lower.endsWith('.json')
  );
}

export async function openFileTabByPath(
  path: string,
  opts?: { id?: string; name?: string },
): Promise<OpenFileTabResult> {
  const p = path.trim();
  if (!p) return { ok: false, error: t('io.no_open_path') };
  try {
    const d = await postJSON<RawImportTabResponse>('/api/import/tab/open', {
      path: p,
      id: opts?.id || '',
      name: opts?.name || '',
    });
    if (d?.missing) {
      const id = opts?.id || `file:missing-${Date.now()}`;
      const name = opts?.name || p.split(/[\\/]/).pop() || p;
      return {
        ok: false,
        missing: true,
        tab: {
          id,
          path: d.path || p,
          name,
          kind: '',
          memoryOnly: false,
          flows: null,
          count: 0,
          loading: false,
          loadErr: '',
          missing: true,
        },
      };
    }
    if (!d?.ok || !d.id) {
      return { ok: false, error: d?.error || t('io.import_failed') };
    }
    const flows = Array.isArray(d.flows) ? d.flows : [];
    return {
      ok: true,
      warnings: d.warnings,
      tab: {
        id: d.id,
        path: d.path || p,
        name: d.name || p.split(/[\\/]/).pop() || p,
        kind: d.kind || '',
        memoryOnly: Boolean(d.memoryOnly),
        flows,
        count: Number(d.count) || flows.length,
        loading: false,
        loadErr: '',
        missing: false,
      },
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function openMemoryFileTab(
  text: string,
  name: string,
  kind?: ImportKind,
): Promise<OpenFileTabResult> {
  if (!String(text || '').trim()) return { ok: false, error: t('io.nothing_to_import') };
  try {
    const d = await postJSON<RawImportTabResponse>('/api/import/tab/open', {
      text,
      name: name || t('io.import_default_name'),
      kind: kind || sniffImportKind(text, name),
    });
    if (!d?.ok || !d.id) return { ok: false, error: d?.error || t('io.import_failed') };
    const flows = Array.isArray(d.flows) ? d.flows : [];
    return {
      ok: true,
      warnings: d.warnings,
      tab: {
        id: d.id,
        path: '',
        name: d.name || name,
        kind: d.kind || kind || '',
        memoryOnly: true,
        flows,
        count: Number(d.count) || flows.length,
        loading: false,
        loadErr: '',
        missing: false,
      },
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function openMemoryBinaryFileTab(
  buf: ArrayBuffer,
  name: string,
  kind: ImportKind = 'saz',
): Promise<OpenFileTabResult> {
  if (!buf || buf.byteLength === 0) return { ok: false, error: t('io.nothing_to_import') };
  try {
    const b64 = arrayBufferToBase64(buf);
    const d = await postJSON<RawImportTabResponse>('/api/import/tab/open', {
      dataBase64: b64,
      name: name || t('io.import_default_name'),
      kind,
    });
    if (!d?.ok || !d.id) return { ok: false, error: d?.error || t('io.import_failed') };
    const flows = Array.isArray(d.flows) ? d.flows : [];
    return {
      ok: true,
      warnings: d.warnings,
      tab: {
        id: d.id,
        path: '',
        name: d.name || name,
        kind: d.kind || kind,
        memoryOnly: true,
        flows,
        count: Number(d.count) || flows.length,
        loading: false,
        loadErr: '',
        missing: false,
      },
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function closeImportTabOnServer(tabId: string): Promise<void> {
  if (!tabId) return;
  try {
    await deleteJSON(`/api/import/tab/${encodeURIComponent(tabId)}`);
  } catch {
    /* ignore */
  }
}

export async function importDroppedFiles(
  files: readonly File[],
  onOpened: (tab: FileTabEntry) => void,
): Promise<void> {
  const valid = files.filter((file) => {
    if (!isSupportedImportFileName(file.name)) {
      toast(t('io.drop_ext_only', { name: file.name }));
      return false;
    }
    return true;
  });
  for (const file of valid) {
    let res: OpenFileTabResult;
    if (isBinarySazFile(file)) {
      try {
        const buf = await file.arrayBuffer();
        res = await openMemoryBinaryFileTab(buf, file.name, 'saz');
      } catch {
        toast(t('io.read_failed_name', { name: file.name }));
        continue;
      }
    } else {
      try {
        const text = await file.text();
        res = await openMemoryFileTab(text, file.name, sniffImportKind(text, file.name));
      } catch {
        toast(t('io.read_failed_name', { name: file.name }));
        continue;
      }
    }
    if (res.ok && res.tab) {
      onOpened(res.tab);
      if (res.warnings?.length) {
        toast(t('io.degrade_warn', { n: res.warnings.length, msg: res.warnings[0] }));
      }
    } else if (res.error) {
      toast(t('io.import_failed_msg', { msg: res.error }));
    }
  }
}

export function openImportFilePicker(
  onOpened: (tab: FileTabEntry) => void,
  kind: ImportKind | 'auto' = 'auto',
): void {
  const inp = document.createElement('input');
  inp.type = 'file';
  inp.multiple = true;
  inp.accept =
    kind === 'auto'
      ? '.har,.flow,.saz,.chlsj,.json,application/json,application/zip'
      : kind === 'har'
        ? '.har,application/json'
        : kind === 'saz'
          ? '.saz,application/zip'
          : kind === 'chlsj'
            ? '.chlsj,application/json'
            : '.flow,application/json';
  inp.onchange = () => {
    const files = inp.files ? Array.from(inp.files) : [];
    if (files.length > 0) void importDroppedFiles(files, onOpened);
  };
  inp.click();
}

export async function importFromClipboard(onOpened: (tab: FileTabEntry) => void): Promise<boolean> {
  if (!navigator.clipboard?.readText) {
    toast(t('io.read_failed'));
    return false;
  }
  try {
    const text = await navigator.clipboard.readText();
    if (!text.trim()) {
      toast(t('io.nothing_to_import'));
      return false;
    }
    const kind = sniffImportKind(text);
    const res = await openMemoryFileTab(text, `clipboard.${kind === 'flow' ? 'flow' : kind}`, kind);
    if (res.ok && res.tab) {
      onOpened(res.tab);
      return true;
    }
    toast(t('io.import_failed_msg', { msg: res.error || t('io.unknown_error') }));
    return false;
  } catch (err) {
    toastError(t('io.import_failed'), err);
    return false;
  }
}

// OS `open-file` queue
let extOpenChain: Promise<void> = Promise.resolve();

export function enqueueExternalOpenPaths(
  paths: readonly string[],
  onOpened: (tab: FileTabEntry) => void,
): Promise<void> {
  const list = paths.map((p) => String(p || '').trim()).filter(Boolean);
  if (list.length === 0) return extOpenChain;
  extOpenChain = extOpenChain.then(async () => {
    for (const p of list) {
      const res = await openFileTabByPath(p);
      if (res.tab) onOpened(res.tab);
      else if (res.error) toast(t('io.open_failed', { msg: res.error }));
    }
  });
  return extOpenChain;
}

export async function consumePendingExternalOpenFiles(
  onOpened: (tab: FileTabEntry) => void,
): Promise<void> {
  try {
    const d = await getJSON<{ ok?: boolean; autoDebugSuppressed?: boolean; paths?: string[] }>(
      '/api/import/open-pending',
      { cache: 'no-store' },
    );
    if (!d?.ok) return;
    if (d.autoDebugSuppressed) toast(t('io.external_open_view_only'));
    if (Array.isArray(d.paths) && d.paths.length > 0) {
      await enqueueExternalOpenPaths(d.paths, onOpened);
    }
  } catch {
    /* ignore */
  }
}

// ============================================================
// Export Helpers (HAR, .flow, single/batch full JSON, merge HAR)
// ============================================================
export async function exportFlowsArchive(
  kind: 'har' | 'flow',
  ids: readonly string[],
  batchId = '',
): Promise<boolean> {
  const cleanIds = ids.map(String).filter((id) => id && !id.startsWith('url:'));
  if (cleanIds.length === 0) {
    toast(t('tse.sel_no_complete'));
    return false;
  }
  const payload = batchId && !batchId.startsWith('fav') ? { batchId, ids: cleanIds } : { ids: cleanIds };
  try {
    const res = await postRaw(`/api/export/${kind}`, JSON.stringify(payload), 'application/json');
    const text = await res.text();
    const blob = new Blob([text], { type: 'application/json' });
    await downloadFile(`qing-${Date.now()}.${kind}`, blob);
    return true;
  } catch (err) {
    toastError(t('fx.export'), err);
    return false;
  }
}

export async function exportFlowJson(flows: readonly FlowSummary[], batchId = ''): Promise<boolean> {
  if (flows.length === 0) return false;
  try {
    const fullList: unknown[] = [];
    for (const f of flows) {
      const apiPath =
        batchId && batchId.startsWith('file:')
          ? `/api/import/tab/${encodeURIComponent(batchId)}/flow/${encodeURIComponent(f.id)}`
          : batchId && !batchId.startsWith('fav')
            ? `/api/history/batch/${encodeURIComponent(batchId)}/flow/${encodeURIComponent(f.id)}`
            : `/api/flow/${encodeURIComponent(f.id)}`;
      try {
        fullList.push(await getJSON<unknown>(apiPath, { cache: 'no-store' }));
      } catch {
        fullList.push(f);
      }
    }
    const payload = fullList.length === 1 ? fullList[0] : fullList;
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const filename =
      fullList.length === 1
        ? `qing-flow-${flows[0].id}.json`
        : `qing-flows-${fullList.length}-${Date.now()}.json`;
    await downloadFile(filename, blob);
    return true;
  } catch (err) {
    toastError(t('fx.export'), err);
    return false;
  }
}

interface HarDoc {
  log?: {
    version?: string;
    creator?: { name: string; version: string };
    entries?: unknown[];
  };
}

export async function mergeHarFileTabs(tabIds: readonly string[]): Promise<{
  ok: boolean;
  entriesCount?: number;
  error?: string;
}> {
  if (tabIds.length === 0) return { ok: false, error: t('tse.pick_one_file') };
  try {
    const docs: HarDoc[] = [];
    for (const id of tabIds) {
      const res = await postRaw(
        '/api/export/har',
        JSON.stringify({ batchId: id, ids: [] }),
        'application/json',
      );
      const doc = (await res.json()) as HarDoc;
      if (doc?.log?.entries?.length) docs.push(doc);
    }
    const entries: unknown[] = [];
    for (const doc of docs) {
      for (const e of doc.log?.entries ?? []) entries.push(e);
    }
    const head = docs[0]?.log;
    const merged = {
      log: {
        version: head?.version || '1.2',
        creator: head?.creator || { name: 'qing', version: '1.0.0' },
        entries,
      },
    };
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    const blob = new Blob([JSON.stringify(merged)], { type: 'application/json' });
    const st = await saveFile(`qing-merge-${stamp}.har`, blob);
    if (st === 'ok') return { ok: true, entriesCount: entries.length };
    if (st === 'cancel') return { ok: false };
    return { ok: false, error: t('common.desktop_only_export') };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
