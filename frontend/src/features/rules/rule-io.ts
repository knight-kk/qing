// ============================================================
// Generic JSON Import / Export Helpers & Keyboard Bindings
// Shared across all M2 rule manager windows (Ctrl+I / Ctrl+Shift+E).
// ============================================================
import { downloadFile } from '../../lib/save';

export interface ParseRulesJsonResult<T = unknown> {
  ok: boolean;
  data: T | null;
  errKey: string;
}

export interface ImportedRulesPayload<T = unknown> {
  ok: boolean;
  rules: T[];
  folders: string[];
  mutexFolders: string[];
  meta: Record<string, unknown>;
}

export interface ShortcutKeyEventLike {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

export interface RuleIoShortcutHandlers {
  onImport?: () => void;
  onExport?: () => void;
}

export function serializeRulesJson(payload: unknown): string {
  return JSON.stringify(payload, null, 2);
}

export function parseRulesJson<T = unknown>(raw: string): ParseRulesJsonResult<T> {
  try {
    const data = JSON.parse(raw) as T;
    return { ok: true, data, errKey: '' };
  } catch {
    return { ok: false, data: null, errKey: 'rl.invalid_json_file' };
  }
}

export function extractImportedPayload<T = unknown>(
  data: unknown,
  rulesKey = 'rules',
): ImportedRulesPayload<T> {
  if (Array.isArray(data)) {
    return {
      ok: true,
      rules: data as T[],
      folders: [],
      mutexFolders: [],
      meta: {},
    };
  }
  if (!data || typeof data !== 'object') {
    return { ok: false, rules: [], folders: [], mutexFolders: [], meta: {} };
  }
  const obj = data as Record<string, unknown>;
  const rawRules = obj[rulesKey];
  if (!Array.isArray(rawRules)) {
    return { ok: false, rules: [], folders: [], mutexFolders: [], meta: {} };
  }
  const folders = Array.isArray(obj.folders)
    ? obj.folders.filter((f): f is string => typeof f === 'string')
    : [];
  const mutexFolders = Array.isArray(obj.mutexFolders)
    ? obj.mutexFolders.filter((f): f is string => typeof f === 'string')
    : [];
  const meta: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k === rulesKey || k === 'folders' || k === 'mutexFolders') continue;
    meta[k] = v;
  }
  return {
    ok: true,
    rules: rawRules as T[],
    folders,
    mutexFolders,
    meta,
  };
}

export function sanitizeExportFilename(name: string, fallback = 'rules-export'): string {
  const cleaned = String(name ?? '')
    .trim()
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ');
  const baseName = cleaned || fallback;
  return baseName.toLowerCase().endsWith('.json') ? baseName : `${baseName}.json`;
}

export async function downloadRulesJson(filename: string, payload: unknown): Promise<void> {
  const safeName = sanitizeExportFilename(filename);
  const blob = new Blob([serializeRulesJson(payload)], { type: 'application/json;charset=utf-8' });
  await downloadFile(safeName, blob);
}

export function readJsonFile<T = unknown>(file: File): Promise<ParseRulesJsonResult<T>> {
  return file.text().then((text) => parseRulesJson<T>(text));
}

export function pickJsonFile(accept = '.json,application/json'): Promise<File | null> {
  if (typeof document === 'undefined') return Promise.resolve(null);
  return new Promise<File | null>((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.style.display = 'none';
    let settled = false;
    const finish = (file: File | null): void => {
      if (settled) return;
      settled = true;
      resolve(file);
    };
    input.addEventListener('change', () => {
      finish(input.files && input.files.length > 0 ? input.files[0] : null);
    });
    input.addEventListener('cancel', () => finish(null));
    input.click();
  });
}

export function isImportShortcut(e: ShortcutKeyEventLike): boolean {
  const mod = e.ctrlKey || e.metaKey;
  return mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'i';
}

export function isExportShortcut(e: ShortcutKeyEventLike): boolean {
  const mod = e.ctrlKey || e.metaKey;
  return mod && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'e';
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as { tagName?: string; isContentEditable?: boolean };
  if (el.isContentEditable) return true;
  const tag = String(el.tagName ?? '').toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

export function bindRuleIoShortcuts(
  target: EventTarget,
  handlers: RuleIoShortcutHandlers,
): () => void {
  const onKeyDown = (ev: Event): void => {
    const e = ev as KeyboardEvent;
    if (isEditableTarget(e.target)) return;
    if (handlers.onImport && isImportShortcut(e)) {
      e.preventDefault();
      handlers.onImport();
      return;
    }
    if (handlers.onExport && isExportShortcut(e)) {
      e.preventDefault();
      handlers.onExport();
    }
  };
  target.addEventListener('keydown', onKeyDown);
  return () => {
    target.removeEventListener('keydown', onKeyDown);
  };
}
