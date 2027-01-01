// ============================================================
// Data Transfer API helpers (via centralized http.ts)
// All Go data_transfer_import.go / data_transfer_export.go endpoints
// accept application/json (matching csrfGuard).
// ============================================================
import { apiUrl, getJSON, postJSON } from '../../lib/api/http';

export type DataTransferGroupKey = 'coreConfig' | 'rules' | 'scripts' | 'rest' | 'ai';

export interface DataTransferItemStatus {
  available: boolean;
  count: number;
}

export interface DataTransferBatchMeta {
  id: string;
  name?: string;
  startedAt?: number;
  endedAt?: number;
  count: number;
  sizeBytes: number;
  star?: boolean;
  alreadyExists?: boolean;
}

export interface DataTransferCounts {
  rulesFiles: number;
  scriptFiles: number;
  restFiles: number;
  skillFiles: number;
  historyBatches: number;
  restHistory: number;
  grpcHistory: number;
  aiHistory: number;
}

export interface DataTransferModules {
  coreConfig: boolean;
  rules: boolean;
  scripts: boolean;
  rest: boolean;
  ai: boolean;
  captureHistory: boolean;
  restHistory: boolean;
  grpcHistory: boolean;
  aiHistory: boolean;
}

export interface DataTransferManifest {
  format: string;
  version: number;
  appVersion?: string;
  exportedAt: string;
  platform: string;
  includeSecrets: boolean;
  excluded: string[];
  modules: DataTransferModules;
  items?: string[];
  counts: DataTransferCounts;
  historyBatches?: DataTransferBatchMeta[];
}

export interface DataTransferOverview {
  counts: DataTransferCounts;
  items: Record<string, DataTransferItemStatus>;
  historyBatches: DataTransferBatchMeta[];
  hasSecrets: boolean;
  excluded: string[];
  warmingSizes?: boolean;
  targetDirValid?: boolean;
}

export interface DataTransferExportStartPayload {
  targetDir: string;
  includeSecrets: boolean;
  items: string[];
  includeCaptureHistory: boolean;
  historyBatchIds: string[];
  includeRestHistory: boolean;
  includeGrpcHistory: boolean;
  includeAiHistory: boolean;
}

export interface DataTransferExportProgress {
  taskId: string;
  status: 'scanning' | 'packing' | 'finalizing' | 'done' | 'canceled' | 'error';
  module?: string;
  doneFiles: number;
  totalFiles: number;
  doneBytes: number;
  totalBytes: number;
  percent: number;
  bytesPerSec?: number;
  elapsedMs?: number;
  path?: string;
  dir?: string;
  filename?: string;
  size?: number;
  error?: string;
}

export interface DataTransferInspectResponse {
  manifest: DataTransferManifest;
  zipSize: number;
  path: string;
  filename: string;
}

export interface DataTransferConflictItem {
  key: string;
  module: string;
  itemId: string;
  name: string;
  localSummary: string;
  incomingSummary: string;
}

export interface DataTransferImportPayload {
  path: string;
  mode: 'incremental' | 'replace';
  modules: DataTransferModules;
  items: string[];
  historyBatchIds: string[];
  conflictDecisions?: Record<string, 'incoming' | 'local'>;
  defaultConflictPolicy?: 'incoming' | 'local';
}

export interface DataTransferImportResult {
  ok: boolean;
  mode?: string;
  backupDir?: string;
  appliedModules: string[];
  importedBatches: number;
  skippedBatches: number;
  clearedBatches?: number;
  overwrittenConflicts?: number;
  skippedConflicts?: number;
  warnings?: string[];
}

export interface DataTransferImportProgress {
  taskId: string;
  status: 'preparing' | 'backing_up' | 'applying' | 'reloading' | 'done' | 'canceled' | 'error';
  module?: string;
  doneFiles: number;
  totalFiles: number;
  doneBytes: number;
  totalBytes: number;
  percent: number;
  bytesPerSec?: number;
  elapsedMs?: number;
  result?: DataTransferImportResult;
  error?: string;
}

export interface NativePickResponse {
  ok?: boolean;
  path?: string;
  canceled?: boolean;
  error?: string;
}

export function fetchDataTransferOverview(targetDir?: string): Promise<DataTransferOverview> {
  const qs = targetDir ? `?targetDir=${encodeURIComponent(targetDir)}` : '';
  return getJSON<DataTransferOverview>(`/api/data-transfer/overview${qs}`, { cache: 'no-store' });
}

export function startDataTransferExport(
  payload: DataTransferExportStartPayload,
): Promise<{ ok: boolean; taskId: string; code?: string; error?: string }> {
  return postJSON('/api/data-transfer/export/start', payload);
}

export function cancelDataTransferExport(taskId: string): Promise<{ ok: boolean; canceled?: boolean }> {
  return postJSON('/api/data-transfer/export/cancel', { taskId });
}

export function exportProgressEventUrl(taskId: string): string {
  return apiUrl(`/api/data-transfer/export/progress?id=${encodeURIComponent(taskId)}`);
}

export function inspectImportArchive(path: string): Promise<DataTransferInspectResponse> {
  return postJSON<DataTransferInspectResponse>('/api/data-transfer/import/inspect', { path });
}

export function checkImportConflicts(
  payload: DataTransferImportPayload,
): Promise<{ ok: boolean; conflicts: DataTransferConflictItem[]; error?: string }> {
  return postJSON('/api/data-transfer/import/conflicts', payload);
}

export function startDataTransferImport(
  payload: DataTransferImportPayload,
): Promise<{ ok: boolean; taskId: string; code?: string; error?: string }> {
  return postJSON('/api/data-transfer/import/start', payload);
}

export function cancelDataTransferImport(taskId: string): Promise<{ ok: boolean; canceled?: boolean }> {
  return postJSON('/api/data-transfer/import/cancel', { taskId });
}

export function importProgressEventUrl(taskId: string): string {
  return apiUrl(`/api/data-transfer/import/progress?id=${encodeURIComponent(taskId)}`);
}

export function pickNativeDirectory(title: string, initial?: string): Promise<NativePickResponse> {
  return postJSON<NativePickResponse>('/api/pickdir', { title, initial: initial ?? '' });
}

export function pickNativeZipFile(title: string, initial?: string): Promise<NativePickResponse> {
  return postJSON<NativePickResponse>('/api/pickfile', { title, initial: initial ?? '', exts: ['zip'] });
}

export function openExternalUrl(url: string): Promise<{ ok?: boolean }> {
  return postJSON<{ ok?: boolean }>('/api/open-url', { url });
}

export function revealLocalPath(path: string): Promise<{ ok?: boolean; error?: string }> {
  return postJSON<{ ok?: boolean; error?: string }>('/api/reveal', { path });
}
