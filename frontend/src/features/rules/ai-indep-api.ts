// ============================================================
// AI Independent Config API client (shared across rule windows).
// Calls GET /api/mcp/ai-independent and GET /api/mcp/ai-touched via http.ts.
// ============================================================
import { getJSON } from '../../lib/api/http';

export type AiIndepFeatureKey = 'rewrite' | 'mirror' | 'gateway' | 'breakpoint' | 'script';

export interface AiFeatureView {
  key: string;
  nameCn: string;
  tool: string;
  checked: boolean;
  count: number;
}

export interface AiDeviceView {
  id: string;
  name?: string;
  ip?: string;
  mac?: string;
  vendor?: string;
  pinned?: boolean;
  lastSeen: string;
  rules: number;
}

export interface AiIndependentStatus {
  enabled: boolean;
  features: AiFeatureView[];
  devices: AiDeviceView[];
  aiProxy?: string;
  sessions?: unknown[];
  changes: number;
}

export interface AiTouchedResponse {
  touched: Record<string, string[]>;
  changes?: unknown[];
}

export interface AiIndepFeatureSnapshot {
  enabled: boolean;
  count: number;
  deviceNames: string[];
  touchedIds: string[];
  touchedCount: number;
}

export async function fetchAiIndependentStatus(): Promise<AiIndependentStatus> {
  return getJSON<AiIndependentStatus>('/api/mcp/ai-independent', { cache: 'no-store' });
}

export async function fetchAiTouched(): Promise<AiTouchedResponse> {
  return getJSON<AiTouchedResponse>('/api/mcp/ai-touched', { cache: 'no-store' });
}

export function formatAiDeviceName(device: AiDeviceView): string {
  return (device.name || device.ip || device.mac || device.id || '').trim();
}

export async function loadAiIndepFeatureSnapshot(
  feature: AiIndepFeatureKey,
): Promise<AiIndepFeatureSnapshot> {
  const status = await fetchAiIndependentStatus();
  const feat = (status.features ?? []).find((f) => f.key === feature);
  const count = feat?.count ?? 0;
  const enabled = Boolean(status.enabled && feat && count > 0);
  const deviceNames = (status.devices ?? [])
    .filter((d) => d.rules > 0)
    .map(formatAiDeviceName)
    .filter(Boolean);

  let touchedIds: string[] = [];
  if (enabled) {
    try {
      const touched = await fetchAiTouched();
      touchedIds = touched?.touched?.[feature] ?? [];
    } catch {
      touchedIds = [];
    }
  }

  return {
    enabled,
    count,
    deviceNames,
    touchedIds,
    touchedCount: touchedIds.length,
  };
}
