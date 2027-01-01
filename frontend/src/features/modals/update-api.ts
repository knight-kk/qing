// ============================================================
// Auto-Update API helpers (via centralized http.ts)
// ============================================================
import { getJSON, postJSON } from '../../lib/api/http';
import type { UpdateCheckResult } from './modal-bus';
import type { UpdateConfigPayload, UpdateDownloadStatus, UpdateSourceMode } from './update-controller';

export function fetchUpdateConfig(): Promise<UpdateConfigPayload> {
  return getJSON<UpdateConfigPayload>('/api/update/config', { cache: 'no-store' });
}

export function patchUpdateConfig(
  patch: Partial<{
    source: UpdateSourceMode;
    customMirror: string;
    autoCheck: boolean;
    checkIntervalHours: number;
    skippedVersion: string;
    snoozedVersion: string;
    clearSnooze: boolean;
  }>,
): Promise<UpdateConfigPayload> {
  return postJSON<UpdateConfigPayload>('/api/update/config', patch);
}

export function checkForUpdate(): Promise<UpdateCheckResult> {
  return getJSON<UpdateCheckResult>('/api/update/check', { cache: 'no-store' });
}

export function startUpdateDownload(params: {
  name: string;
  source: UpdateSourceMode;
  customMirror?: string;
}): Promise<UpdateDownloadStatus> {
  return postJSON<UpdateDownloadStatus>('/api/update/download/start', {
    name: params.name,
    source: params.source,
    customMirror: params.customMirror ?? '',
  });
}

export function fetchUpdateDownloadStatus(): Promise<UpdateDownloadStatus> {
  return getJSON<UpdateDownloadStatus>('/api/update/download/status', { cache: 'no-store' });
}

export function cancelUpdateDownload(): Promise<UpdateDownloadStatus> {
  return postJSON<UpdateDownloadStatus>('/api/update/download/cancel', {});
}
