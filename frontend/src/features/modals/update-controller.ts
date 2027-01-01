// ============================================================
// Auto-Update Controller & Pure Logic (M1-Parity #18 Part 2)
// - Startup delay (15s) + periodic polling (15m tick)
// - Respects autoCheck, checkIntervalHours, skippedVersion, snoozedVersion
// - Suppresses reminder while user is typing or a blocking modal is open
// - Supports mirror modes: 'auto' | 'cn' | 'github' | 'custom'
// ============================================================
import type { UpdateAssetInfo, UpdateCheckResult } from './modal-bus';

export type UpdateSourceMode = 'auto' | 'cn' | 'github' | 'custom';

export interface UpdateConfigPayload {
  ok: boolean;
  error?: string;
  source: UpdateSourceMode;
  customMirror: string;
  autoCheck: boolean;
  checkIntervalHours: number;
  lastCheckMs: number;
  skippedVersion: string;
  snoozedVersion: string;
  snoozedAtMs: number;
}

export interface UpdateDownloadStatus {
  ok?: boolean;
  state: 'idle' | 'starting' | 'downloading' | 'verifying' | 'done' | 'cancelled' | 'error';
  assetName?: string;
  bytesDone?: number;
  bytesTotal?: number;
  speedBps?: number;
  verified?: boolean;
  reused?: boolean;
  filePath?: string;
  error?: string;
  officialUrl?: string;
  attempt?: number;
  totalAttempts?: number;
  currentSource?: string;
}

export const ALLOWED_UPDATE_INTERVALS = [1, 6, 12, 24, 72, 168] as const;
export const UPDATE_STARTUP_DELAY_MS = 15_000;
export const UPDATE_POLL_TICK_MS = 15 * 60 * 1000;
export const UPDATE_IDLE_COOLDOWN_MS = 2_000;
export const UPDATE_REMIND_RETRY_MS = 1_500;
export const UPDATE_SYNC_CHANNEL = 'qing.update.sync';
export const QING_GITHUB_RELEASES_URL = 'https://github.com/qover12/qing/releases';

export function normalizeVersion(v: string | null | undefined): string {
  return String(v || '')
    .trim()
    .replace(/^v/i, '')
    .toLowerCase();
}

export function formatVersionTag(v: string | null | undefined): string {
  const s = String(v || '').trim();
  if (!s) return '';
  return /^v/i.test(s) ? `v${s.slice(1)}` : `v${s}`;
}

export function formatUpdateSize(bytes: number | undefined): string {
  const n = Number(bytes || 0);
  if (!(n > 0)) return '';
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

export function formatUpdateSpeed(bps: number | undefined): string {
  const n = Number(bps || 0);
  if (!(n > 0)) return '0 B/s';
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB/s`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB/s`;
  return `${n} B/s`;
}

export function classifyUpdateAsset(asset: UpdateAssetInfo | null | undefined): 'package' | 'checksum' | 'meta' {
  if (asset?.kind === 'package' || asset?.kind === 'checksum' || asset?.kind === 'meta') {
    return asset.kind;
  }
  const low = String(asset?.name || '').toLowerCase();
  if (/sha256|sha512|checksum|\.md5$/.test(low)) return 'checksum';
  if (/\.(txt|md|asc|sig|json)$/.test(low) || /^(license|copying|notice|readme)/.test(low)) return 'meta';
  return 'package';
}

export function sourceDisplayKey(id: string | undefined): string | null {
  switch (String(id || '').toLowerCase()) {
    case 'jsdelivr_fastly':
      return 'upd.src_name_jsdelivr_fastly';
    case 'jsdelivr_gcore':
      return 'upd.src_name_jsdelivr_gcore';
    case 'jsdelivr_cdn':
      return 'upd.src_name_jsdelivr_cdn';
    case 'cnb':
      return 'upd.src_name_cnb';
    case 'pages':
      return 'upd.src_name_pages';
    case 'github_raw':
      return 'upd.src_name_github_raw';
    case 'github_api':
      return 'upd.src_name_github_api';
    case 'custom':
      return 'upd.src_name_custom';
    case 'mirror':
      return 'upd.src_name_mirror';
    case 'github':
      return 'upd.src_name_github';
    default:
      return null;
  }
}

export function normalizeSourceMode(raw: string | undefined): UpdateSourceMode {
  const s = String(raw || '').toLowerCase().trim();
  if (s === 'cn' || s === 'github' || s === 'custom') return s;
  return 'auto';
}

export function shouldPromptUpdate(
  data: UpdateCheckResult | null | undefined,
  cfg: {
    autoCheck: boolean;
    checkIntervalHours: number;
    skippedVersion: string;
    snoozedVersion: string;
    snoozedAtMs: number;
  },
  sessionDismissed: ReadonlySet<string>,
  nowMs: number,
): boolean {
  if (!cfg.autoCheck || !data || !data.ok || !data.hasUpdate || data.currentIsDev) return false;
  const nv = normalizeVersion(data.latestVersion);
  if (!nv) return false;
  if (sessionDismissed.has(nv)) return false;
  if (cfg.skippedVersion && normalizeVersion(cfg.skippedVersion) === nv) return false;
  const hours = ALLOWED_UPDATE_INTERVALS.includes(cfg.checkIntervalHours as (typeof ALLOWED_UPDATE_INTERVALS)[number])
    ? cfg.checkIntervalHours
    : 24;
  const intervalMs = hours * 3600 * 1000;
  // Clock rollback safety: do not freeze reminders forever if system clock jumps backwards.
  if (cfg.snoozedVersion && normalizeVersion(cfg.snoozedVersion) === nv && cfg.snoozedAtMs > 0) {
    if (nowMs >= cfg.snoozedAtMs && nowMs - cfg.snoozedAtMs < intervalMs) return false;
  }
  return true;
}

// ---- Controller (pure & injectable for deterministic unit tests) ----

export interface UpdateControllerState {
  sourceMode: UpdateSourceMode;
  customMirror: string;
  autoCheck: boolean;
  checkIntervalHours: number;
  lastCheckMs: number;
  skippedVersion: string;
  snoozedVersion: string;
  snoozedAtMs: number;
  checking: boolean;
}

export interface UpdateControllerDeps {
  now?: () => number;
  setTimeoutFn?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeoutFn?: (id: ReturnType<typeof setTimeout>) => void;
  setIntervalFn?: (fn: () => void, ms: number) => ReturnType<typeof setInterval>;
  clearIntervalFn?: (id: ReturnType<typeof setInterval>) => void;
  loadConfig: () => Promise<UpdateConfigPayload | null>;
  patchConfig: (patch: Record<string, unknown>) => Promise<UpdateConfigPayload | null>;
  checkUpdate: () => Promise<UpdateCheckResult | null>;
  isHidden: () => boolean;
  isSuppressed: () => boolean;
  onRemind: (data: UpdateCheckResult) => void;
  onBannerUpdate?: (data: UpdateCheckResult) => void;
  onConfigSync?: (state: UpdateControllerState) => void;
}

export interface UpdateController {
  start(): void;
  stop(): void;
  runAutoCheck(): Promise<void>;
  applyConfig(cfg: Partial<UpdateConfigPayload>): void;
  markSessionSeen(version: string): void;
  snoozeVersion(version: string): Promise<UpdateConfigPayload | null>;
  skipVersion(version: string): Promise<UpdateConfigPayload | null>;
  flushPending(): void;
  getState(): UpdateControllerState;
}

export function createUpdateController(deps: UpdateControllerDeps): UpdateController {
  const now = deps.now ?? (() => Date.now());
  const setT = deps.setTimeoutFn ?? ((fn, ms) => setTimeout(fn, ms));
  const clearT = deps.clearTimeoutFn ?? ((id) => clearTimeout(id));
  const setI = deps.setIntervalFn ?? ((fn, ms) => setInterval(fn, ms));
  const clearI = deps.clearIntervalFn ?? ((id) => clearInterval(id));

  let started = false;
  let checking = false;
  let startTimer: ReturnType<typeof setTimeout> | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let pending: UpdateCheckResult | null = null;
  let lastBusyAt = 0;
  const sessionDismissed = new Set<string>();

  const st: UpdateControllerState = {
    sourceMode: 'auto',
    customMirror: '',
    autoCheck: true,
    checkIntervalHours: 24,
    lastCheckMs: 0,
    skippedVersion: '',
    snoozedVersion: '',
    snoozedAtMs: 0,
    checking: false,
  };

  function clearRetry(): void {
    if (retryTimer !== null) {
      clearT(retryTimer);
      retryTimer = null;
    }
  }

  function applyConfig(cfg: Partial<UpdateConfigPayload> | null | undefined): void {
    if (!cfg) return;
    if (cfg.source) st.sourceMode = normalizeSourceMode(cfg.source);
    if (typeof cfg.customMirror === 'string') st.customMirror = cfg.customMirror;
    if (typeof cfg.autoCheck === 'boolean') st.autoCheck = cfg.autoCheck;
    if (
      typeof cfg.checkIntervalHours === 'number' &&
      ALLOWED_UPDATE_INTERVALS.includes(cfg.checkIntervalHours as (typeof ALLOWED_UPDATE_INTERVALS)[number])
    ) {
      st.checkIntervalHours = cfg.checkIntervalHours;
    }
    if (typeof cfg.lastCheckMs === 'number' && cfg.lastCheckMs >= 0) {
      st.lastCheckMs = Math.max(st.lastCheckMs, cfg.lastCheckMs);
    }
    if (typeof cfg.skippedVersion === 'string') st.skippedVersion = cfg.skippedVersion.trim();
    if (typeof cfg.snoozedVersion === 'string') st.snoozedVersion = cfg.snoozedVersion.trim();
    if (typeof cfg.snoozedAtMs === 'number' && cfg.snoozedAtMs >= 0) st.snoozedAtMs = cfg.snoozedAtMs;

    if (!st.autoCheck) {
      pending = null;
      clearRetry();
    } else if (pending && !shouldPromptUpdate(pending, st, sessionDismissed, now())) {
      pending = null;
      clearRetry();
    }
    deps.onConfigSync?.({ ...st, checking });
  }

  function markSessionSeen(version: string): void {
    const nv = normalizeVersion(version);
    if (!nv) return;
    sessionDismissed.add(nv);
    if (pending && normalizeVersion(pending.latestVersion) === nv) {
      pending = null;
      clearRetry();
    }
  }

  function scheduleRetry(delayMs: number): void {
    if (retryTimer !== null) return;
    retryTimer = setT(() => {
      retryTimer = null;
      flushPending();
    }, Math.max(250, delayMs));
  }

  function flushPending(): void {
    if (!pending) return;
    if (!shouldPromptUpdate(pending, st, sessionDismissed, now())) {
      pending = null;
      clearRetry();
      return;
    }
    if (deps.isHidden() || deps.isSuppressed()) {
      lastBusyAt = now();
      scheduleRetry(UPDATE_REMIND_RETRY_MS);
      return;
    }
    if (lastBusyAt > 0) {
      const remain = UPDATE_IDLE_COOLDOWN_MS - (now() - lastBusyAt);
      if (remain > 0) {
        scheduleRetry(remain);
        return;
      }
    }
    const data = pending;
    pending = null;
    clearRetry();
    deps.onRemind(data);
  }

  async function runAutoCheck(): Promise<void> {
    if (checking || deps.isHidden()) return;
    checking = true;
    st.checking = true;
    try {
      const cfg = await deps.loadConfig();
      if (!cfg) return;
      applyConfig(cfg);
      if (!st.autoCheck) return;

      const intervalMs = st.checkIntervalHours * 3600 * 1000;
      const cur = now();
      // Clock rollback safety: do not skip forever if clock moved backwards.
      if (st.lastCheckMs > 0 && cur >= st.lastCheckMs && cur - st.lastCheckMs < intervalMs) {
        return;
      }
      const res = await deps.checkUpdate();
      if (!res || !res.ok) return;
      st.lastCheckMs = now();
      deps.onBannerUpdate?.(res);
      if (shouldPromptUpdate(res, st, sessionDismissed, now())) {
        pending = res;
        flushPending();
      }
    } catch {
      // Auto-check failures stay silent.
    } finally {
      checking = false;
      st.checking = false;
    }
  }

  async function snoozeVersion(version: string): Promise<UpdateConfigPayload | null> {
    const trimmed = String(version || '').trim();
    markSessionSeen(trimmed);
    const res = await deps.patchConfig({ snoozedVersion: trimmed });
    if (res) applyConfig(res);
    return res;
  }

  async function skipVersion(version: string): Promise<UpdateConfigPayload | null> {
    const trimmed = String(version || '').trim();
    markSessionSeen(trimmed);
    const res = await deps.patchConfig({ skippedVersion: trimmed });
    if (res) applyConfig(res);
    return res;
  }

  function start(): void {
    if (started) return;
    started = true;
    startTimer = setT(() => {
      startTimer = null;
      void runAutoCheck();
    }, UPDATE_STARTUP_DELAY_MS);
    pollTimer = setI(() => {
      void runAutoCheck();
    }, UPDATE_POLL_TICK_MS);
  }

  function stop(): void {
    started = false;
    if (startTimer !== null) {
      clearT(startTimer);
      startTimer = null;
    }
    if (pollTimer !== null) {
      clearI(pollTimer);
      pollTimer = null;
    }
    clearRetry();
    pending = null;
  }

  return {
    start,
    stop,
    runAutoCheck,
    applyConfig,
    markSessionSeen,
    snoozeVersion,
    skipVersion,
    flushPending,
    getState: () => ({ ...st, checking }),
  };
}
