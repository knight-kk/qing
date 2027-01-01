// ============================================================
// CA Certificate & Android ADB API helpers (via centralized http.ts)
// ============================================================
import { getJSON, getRawResponse, postJSON } from '../../lib/api/http';

export interface InstalledRootCert {
  subject: string;
  thumbprint: string;
  notAfter?: string;
  expired?: boolean;
  stale?: boolean;
}

export interface CertStatusResponse {
  path: string;
  pem: string;
  installed: boolean;
  verified: boolean;
  store: string;
  error?: string;
  subject: string;
  sha1: string;
  sha256: string;
  notBefore: string;
  notAfter: string;
  expired: boolean;
  source?: string;
  desktopName?: string;
  installedCerts: InstalledRootCert[];
  staleCerts: InstalledRootCert[];
  os: string;
}

export interface CertInstallResponse {
  ok: boolean;
  alreadyInstalled?: boolean;
  message?: string;
  error?: string;
  installed?: boolean;
  verified?: boolean;
  store?: string;
}

export interface CertCleanupResponse {
  ok: boolean;
  removed?: number;
  message?: string;
  error?: string;
}

export interface CertRegenerateResponse {
  ok: boolean;
  message?: string;
  error?: string;
  sha256?: string;
  sha1?: string;
}

export interface JavaCertInfoResponse {
  ok: boolean;
  status?: string;
  installed?: boolean;
  conflict?: boolean;
  cacerts?: string;
  message?: string;
  error?: string;
  stderr?: string;
}

export type CertExportFormat = 'mobileconfig' | 'crt' | 'pem' | 'zero' | 'p12';

export interface ProxyConfigHint {
  listenIP?: string;
  port?: number;
  proxyType?: string;
}

export interface AndroidDeviceItem {
  serial: string;
  model: string;
  transport: string;
  conn?: string;
}

export interface AndroidDevicesResponse {
  ok: boolean;
  devices?: AndroidDeviceItem[];
  usbNote?: string;
  error?: string;
}

export interface AndroidModuleCert {
  fileName: string;
  subjectCN: string;
  notAfter?: string;
  sha256?: string;
  isCurrentCA: boolean;
  expired: boolean;
  stale: boolean;
}

export interface AndroidCertStatus {
  ok: boolean;
  error?: string;
  status: string;
  root: string;
  hasRoot: boolean;
  rootMode: string;
  rootType: string;
  rootFramework: string;
  installReason: string;
  canInstall: boolean;
  directCanInstall: boolean;
  directAlreadyInstalled: boolean;
  directReason: string;
  directNeedsRemount: boolean;
  moduleInstalled: boolean;
  moduleState: string;
  moduleVersion: string;
  moduleVersionCode: number;
  moduleTargetVersion: string;
  moduleTargetVersionCode: number;
  moduleNeedsUpgrade: boolean;
  moduleCanInstall: boolean;
  moduleReason: string;
  moduleCerts: AndroidModuleCert[];
  currentCAInstalledInModule: boolean;
  currentCertFileName: string;
  serial: string;
  transport: string;
  fingerprint: string;
  deviceFingerprint: string;
  user: string;
  model: string;
  sdk: string;
  sdkInt: number;
  release: string;
}

export interface AndroidCertActionRequest {
  serial: string;
  transport: string;
  fingerprint?: string;
  deviceFingerprint?: string;
  user?: string;
  mode: 'module' | 'direct';
  action?: 'install' | 'add' | 'overwrite' | 'delete_certs' | 'reboot';
  deleteNames?: string[];
  forceReinstall?: boolean;
}

export interface AndroidCertActionResponse {
  ok: boolean;
  status?: string;
  error?: string;
  manualFallback?: boolean;
  needsReboot?: boolean;
  inspect?: AndroidCertStatus;
}

const EXPORT_MAP: Record<CertExportFormat, { url: string; fallbackName: string }> = {
  mobileconfig: { url: '/api/cert/download?format=mobileconfig', fallbackName: 'qing-ca.mobileconfig' },
  crt: { url: '/api/cert/download?format=crt', fallbackName: 'qing-ca.crt' },
  pem: { url: '/api/cert/download?format=pem', fallbackName: 'qing-ca.pem' },
  zero: { url: '/api/cert/system', fallbackName: 'qing-ca.0' },
  p12: { url: '/api/cert/p12', fallbackName: 'qing-ca.p12' },
};

export function fetchCertStatus(refresh = false): Promise<CertStatusResponse> {
  return getJSON<CertStatusResponse>(refresh ? '/api/cert?refresh=1' : '/api/cert', { cache: 'no-store' });
}

export function installLocalCert(force = false): Promise<CertInstallResponse> {
  return postJSON<CertInstallResponse>('/api/cert/install', force ? { force: true } : {});
}

export function cleanupStaleCerts(thumbprints?: string[]): Promise<CertCleanupResponse> {
  return postJSON<CertCleanupResponse>(
    '/api/cert/cleanup',
    thumbprints && thumbprints.length > 0 ? { thumbprints } : {},
  );
}

export function regenerateCA(): Promise<CertRegenerateResponse> {
  return postJSON<CertRegenerateResponse>('/api/cert/regenerate', {});
}

export function fetchJavaCertInfo(): Promise<JavaCertInfoResponse> {
  return getJSON<JavaCertInfoResponse>('/api/cert/install-java', { cache: 'no-store' });
}

export function installJavaCert(cacerts: string, replace: boolean): Promise<JavaCertInfoResponse> {
  return postJSON<JavaCertInfoResponse>('/api/cert/install-java', { cacerts, replace });
}

export async function exportCertBlob(kind: CertExportFormat): Promise<{ filename: string; blob: Blob }> {
  const entry = EXPORT_MAP[kind];
  const res = await getRawResponse(entry.url, { cache: 'no-store' });
  const cd = res.headers.get('Content-Disposition') || '';
  let filename = entry.fallbackName;
  if (kind === 'zero') {
    const match = /filename="([0-9a-fA-F]{8}\.0)"/i.exec(cd);
    if (!match) {
      throw new Error('Missing Android system certificate hash filename');
    }
    filename = match[1];
  }
  const blob = await res.blob();
  return { filename, blob };
}

export function fetchProxyConfigHint(): Promise<ProxyConfigHint> {
  return getJSON<ProxyConfigHint>('/api/proxy/config', { cache: 'no-store' });
}

export function fetchAutoDecryptState(): Promise<{ enabled?: boolean }> {
  return getJSON<{ enabled?: boolean }>('/api/autodecrypt', { cache: 'no-store' });
}

export function setAutoDecryptState(enabled: boolean): Promise<{ ok?: boolean; enabled?: boolean; error?: string }> {
  return postJSON<{ ok?: boolean; enabled?: boolean; error?: string }>('/api/autodecrypt', { enabled });
}

export function fetchAndroidDevices(): Promise<AndroidDevicesResponse> {
  return getJSON<AndroidDevicesResponse>('/api/cert/android-devices', { cache: 'no-store' });
}

export function inspectAndroidDevice(serial: string): Promise<AndroidCertStatus> {
  return getJSON<AndroidCertStatus>(
    `/api/cert/android-devices?serial=${encodeURIComponent(serial)}`,
    { cache: 'no-store' },
  );
}

export function runAndroidCertAction(payload: AndroidCertActionRequest): Promise<AndroidCertActionResponse> {
  return postJSON<AndroidCertActionResponse>('/api/cert/android-devices', payload);
}
