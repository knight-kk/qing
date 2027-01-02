// ============================================================
// System Modals Bus (M1-Parity #18 Part 2)
// Lightweight, dependency-free reactive bus so first-screen callers
// never pull modal Svelte components into the initial bundle.
// SystemModalsHost.svelte subscribes and dynamically imports each modal on demand.
// ============================================================

export type CertModalTab = 'local' | 'mobile' | 'detail';
export type CertModalFocus = 'ios' | 'firefox' | 'java';

export interface CertModalOptions {
  tab?: CertModalTab;
  focus?: CertModalFocus;
  reason?: 'enable-ssl' | 'manual';
}

export type DataTransferTab = 'export' | 'import';

export interface OpenUpdateModalOptions {
  preloadData?: UpdateCheckResult | null;
  autoDownloadRecommended?: boolean;
}

export interface UpdateAssetInfo {
  name: string;
  size: number;
  sha256?: string;
  downloadUrl: string;
  githubUrl?: string;
  cnUrls?: string[];
  browserUrl?: string;
  recommended?: boolean;
  kind?: string;
  platform?: string;
}

export interface UpdateCheckResult {
  ok: boolean;
  error?: string;
  rateLimited?: boolean;
  currentVersion: string;
  currentIsDev?: boolean;
  latestVersion?: string;
  hasUpdate?: boolean;
  releaseName?: string;
  publishedAt?: string;
  notes?: string;
  htmlUrl?: string;
  releasesUrl?: string;
  cnReleasesUrl?: string;
  os?: string;
  arch?: string;
  hostArch?: string;
  translated?: boolean;
  deviceLabel?: string;
  usedUpstreamProxy?: boolean;
  proxyMode?: string;
  sourceMode?: string;
  customMirror?: string;
  hitSource?: string;
  mirrors?: string[];
  nativeReveal?: boolean;
  assets?: UpdateAssetInfo[];
}

export interface UpdateBannerState {
  hasUpdate: boolean;
  latestVersion: string;
  currentVersion: string;
  releaseName: string;
  htmlUrl: string;
  checking: boolean;
  lastCheckedAt: number;
}

export interface ModalBusSnapshot {
  cert: { open: boolean; options: CertModalOptions; seq: number };
  androidCert: { open: boolean; seq: number };
  dataTransfer: { open: boolean; tab: DataTransferTab; seq: number };
  update: { open: boolean; options: OpenUpdateModalOptions; seq: number };
  updateRemind: { open: boolean; data: UpdateCheckResult | null; seq: number };
  updateBanner: UpdateBannerState;
}

type ModalBusListener = (snap: ModalBusSnapshot) => void;
type StartupCheckHandler = () => void;

const initialBanner: UpdateBannerState = {
  hasUpdate: false,
  latestVersion: '',
  currentVersion: '',
  releaseName: '',
  htmlUrl: '',
  checking: false,
  lastCheckedAt: 0,
};

let state: ModalBusSnapshot = {
  cert: { open: false, options: { tab: 'local' }, seq: 0 },
  androidCert: { open: false, seq: 0 },
  dataTransfer: { open: false, tab: 'export', seq: 0 },
  update: { open: false, options: {}, seq: 0 },
  updateRemind: { open: false, data: null, seq: 0 },
  updateBanner: { ...initialBanner },
};

const listeners = new Set<ModalBusListener>();
const startupHandlers = new Set<StartupCheckHandler>();
let pendingStartupCheck = false;

function emit(): void {
  const snap = state;
  for (const fn of [...listeners]) {
    fn(snap);
  }
}

export function getModalBusSnapshot(): ModalBusSnapshot {
  return state;
}

export function subscribeModalBus(listener: ModalBusListener): () => void {
  listeners.add(listener);
  listener(state);
  return () => {
    listeners.delete(listener);
  };
}

export function openCertModal(opts: CertModalOptions = {}): void {
  state = {
    ...state,
    cert: {
      open: true,
      options: {
        tab: opts.tab ?? 'local',
        focus: opts.focus,
        reason: opts.reason,
      },
      seq: state.cert.seq + 1,
    },
  };
  emit();
}

export function closeCertModal(): void {
  if (!state.cert.open) return;
  state = { ...state, cert: { ...state.cert, open: false } };
  emit();
}

export function openAndroidCertModal(): void {
  state = {
    ...state,
    androidCert: {
      open: true,
      seq: state.androidCert.seq + 1,
    },
  };
  emit();
}

export function closeAndroidCertModal(): void {
  if (!state.androidCert.open) return;
  state = { ...state, androidCert: { ...state.androidCert, open: false } };
  emit();
}

export function openDataTransferModal(tab: DataTransferTab = 'export'): void {
  state = {
    ...state,
    dataTransfer: {
      open: true,
      tab: tab === 'import' ? 'import' : 'export',
      seq: state.dataTransfer.seq + 1,
    },
  };
  emit();
}

export function closeDataTransferModal(): void {
  if (!state.dataTransfer.open) return;
  state = { ...state, dataTransfer: { ...state.dataTransfer, open: false } };
  emit();
}

export function openUpdateModal(opts: OpenUpdateModalOptions = {}): void {
  state = {
    ...state,
    update: {
      open: true,
      options: {
        preloadData: opts.preloadData ?? null,
        autoDownloadRecommended: Boolean(opts.autoDownloadRecommended),
      },
      seq: state.update.seq + 1,
    },
  };
  emit();
}

export function closeUpdateModal(): void {
  if (!state.update.open) return;
  state = { ...state, update: { ...state.update, open: false } };
  emit();
}

export function openUpdateRemindModal(data: UpdateCheckResult): void {
  state = {
    ...state,
    updateRemind: {
      open: true,
      data,
      seq: state.updateRemind.seq + 1,
    },
  };
  emit();
}

export function closeUpdateRemindModal(): void {
  if (!state.updateRemind.open) return;
  state = { ...state, updateRemind: { ...state.updateRemind, open: false, data: null } };
  emit();
}

export function getUpdateBannerState(): UpdateBannerState {
  return state.updateBanner;
}

export function setUpdateBannerState(patch: Partial<UpdateBannerState>): void {
  state = {
    ...state,
    updateBanner: { ...state.updateBanner, ...patch },
  };
  emit();
}

export function registerStartupUpdateHandler(handler: StartupCheckHandler): () => void {
  startupHandlers.add(handler);
  if (pendingStartupCheck) {
    pendingStartupCheck = false;
    handler();
  }
  return () => {
    startupHandlers.delete(handler);
  };
}

export function triggerStartupUpdateCheck(): void {
  if (startupHandlers.size === 0) {
    pendingStartupCheck = true;
    return;
  }
  for (const fn of [...startupHandlers]) {
    fn();
  }
}

export function resetModalBusForTest(): void {
  state = {
    cert: { open: false, options: { tab: 'local' }, seq: 0 },
    androidCert: { open: false, seq: 0 },
    dataTransfer: { open: false, tab: 'export', seq: 0 },
    update: { open: false, options: {}, seq: 0 },
    updateRemind: { open: false, data: null, seq: 0 },
    updateBanner: { ...initialBanner },
  };
  pendingStartupCheck = false;
  listeners.clear();
  startupHandlers.clear();
}
