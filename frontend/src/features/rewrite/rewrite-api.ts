// ============================================================
// Rewrite API Adapter (Wave 2A / Issue #6)
// All HTTP calls go through frontend/src/lib/api/http.ts.
// ============================================================

import { getJSON, postJSON, putJSON } from '../../lib/api/http';
import type {
  RewriteConfig,
  RewriteRule,
  RewriteUploadResult,
  UpsertRuleResult,
} from './rewrite-types';

export async function fetchRules(): Promise<RewriteRule[]> {
  const res = await getJSON<RewriteRule[] | null>('/api/rules', { cache: 'no-store' });
  return Array.isArray(res) ? res : [];
}

export async function saveRules(rules: RewriteRule[]): Promise<void> {
  await putJSON<{ status?: string }>('/api/rules', rules);
}

export async function upsertRule(rule: RewriteRule, prevId?: string): Promise<UpsertRuleResult> {
  const payload: { rule: RewriteRule; prevId?: string } = { rule };
  if (prevId && prevId.trim()) payload.prevId = prevId.trim();
  return postJSON<UpsertRuleResult>('/api/rules/upsert', payload);
}

export async function fetchRewriteConfig(): Promise<RewriteConfig> {
  const res = await getJSON<Partial<RewriteConfig> | null>('/api/rewrite/config', {
    cache: 'no-store',
  });
  return {
    enabled: res?.enabled !== false,
    folders: Array.isArray(res?.folders) ? res.folders : [],
    mutexFolders: Array.isArray(res?.mutexFolders) ? res.mutexFolders : [],
  };
}

export async function saveRewriteConfig(patch: Partial<RewriteConfig>): Promise<RewriteConfig> {
  const res = await putJSON<Partial<RewriteConfig>>('/api/rewrite/config', patch);
  return {
    enabled: res?.enabled !== false,
    folders: Array.isArray(res?.folders) ? res.folders : (patch.folders ?? []),
    mutexFolders: Array.isArray(res?.mutexFolders) ? res.mutexFolders : (patch.mutexFolders ?? []),
  };
}

export async function uploadRewriteFile(
  filename: string,
  base64Data: string,
): Promise<RewriteUploadResult> {
  return postJSON<RewriteUploadResult>('/api/rewrite/upload', {
    filename,
    data: base64Data,
  });
}

export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const idx = result.indexOf(',');
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.onerror = () => reject(reader.error ?? new Error('read failed'));
    reader.readAsDataURL(file);
  });
}

export async function uploadRewriteBlob(file: File): Promise<RewriteUploadResult> {
  const base64Data = await fileToBase64(file);
  return uploadRewriteFile(file.name, base64Data);
}

interface PickFileResponse {
  ok: boolean;
  path?: string;
  canceled?: boolean;
  error?: string;
}

export async function pickNativeRewriteFile(title?: string): Promise<string | null> {
  const res = await postJSON<PickFileResponse>('/api/pickfile', {
    title: title ?? '',
    exts: [],
  });
  if (!res || res.canceled || !res.path) return null;
  return res.path;
}
