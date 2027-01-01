// ============================================================
// 统一「保存文件」出口（工单 #30；旧前端 settings_hotkeys.js 的
// qingSavedir / qingSetSavedir / qingBlobB64 / qingSaveFile / qingDownload /
// qingReveal 逐条移植，请求改走工单 #26 的请求封装——fetch 只允许出现在封装层）。
//
// 行为：桌面壳里弹系统「另存为」（默认系统「下载」文件夹，记住上次目录）；
// 没有桌面壳（无窗口内核 + 普通浏览器）→ /api/savefile 回 501 ⇒ 统一提示
// 「仅桌面版支持导出」。不再回退 <a download>（旧前端已废除：WebView2 里下载
// 不可控、会冒浏览器下载条）。保存成功后 toast 带「打开文件夹」（3 秒，单条）。
// ============================================================
import { ApiError, postJSON } from './api/http';
import { t } from './i18n.svelte';
import { probeNativeDialogs } from './native';
import { toast, toastError } from './ui/toast';

interface SavefileResp {
  ok?: boolean;
  path?: string;
  dir?: string;
  canceled?: boolean;
}

let savedirCache: string | null = null;

/** 上次保存目录（localStorage['qing.savedir']；进程内缓存，旧 qingSavedir 同款） */
function savedir(): string {
  if (savedirCache === null) {
    try {
      savedirCache = localStorage.getItem('qing.savedir') || '';
    } catch {
      savedirCache = '';
    }
  }
  return savedirCache;
}

function setSavedir(dir: string): void {
  if (!dir) return;
  savedirCache = dir;
  try {
    localStorage.setItem('qing.savedir', dir);
  } catch {
    /* 无 localStorage（隐私模式等）不影响保存本身 */
  }
}

/** Blob → base64：分块拼，别用 String.fromCharCode(...arr)（大文件会爆栈） */
async function blobB64(blob: Blob): Promise<string> {
  const buf = new Uint8Array(await blob.arrayBuffer());
  let s = '';
  const CH = 0x8000;
  for (let i = 0; i < buf.length; i += CH) {
    s += String.fromCharCode.apply(null, buf.subarray(i, i + CH) as unknown as number[]);
  }
  return btoa(s);
}

/** 在资源管理器中定位刚保存的文件（桌面壳钩子；旧 qingReveal 同款） */
export async function revealPath(path: string): Promise<void> {
  if (!path) return;
  try {
    await postJSON('/api/reveal', { path });
  } catch (e) {
    toastError(t('common.open_folder_failed', { msg: (e instanceof Error && e.message) || String(e) }), e);
  }
}

export type QSaveStatus = 'ok' | 'cancel' | 'unsupported' | 'error';

let lastSaved = '';

/** 返回：'ok' | 'cancel' | 'unsupported' | 'error'（旧 qingSaveFile 同签名同语义） */
export async function saveFile(name: string, blob: Blob): Promise<QSaveStatus> {
  let j: SavefileResp;
  try {
    j = await postJSON<SavefileResp>('/api/savefile', {
      name,
      dir: savedir(),
      b64: await blobB64(blob),
    });
  } catch (e) {
    if (e instanceof ApiError) {
      if (e.status === 501) return 'unsupported'; // 无桌面壳
      toastError(t('common.save_failed', { msg: e.message || `HTTP ${e.status}` }), e);
    } else {
      toastError(e);
    }
    return 'error';
  }
  if (j && j.canceled) return 'cancel'; // 用户取消：静默
  if (j && j.dir) setSavedir(j.dir);
  lastSaved = (j && j.path) || '';
  if (lastSaved) {
    const canReveal = await probeNativeDialogs();
    toast(
      t('common.saved_to', { path: lastSaved }),
      canReveal
        ? {
            act: {
              label: t('common.show_in_folder'),
              onClick: () => {
                void revealPath(lastSaved);
              },
            },
          }
        : undefined,
    );
  }
  return 'ok';
}

/** 统一入口：导出 / 另存为都走它（旧 qingDownload 同款：无壳回退统一提示） */
export async function downloadFile(name: string, blob: Blob): Promise<QSaveStatus> {
  if (!(blob instanceof Blob)) blob = new Blob([blob]);
  const st = await saveFile(name, blob);
  if (st === 'unsupported') toast(t('common.desktop_only_export'));
  return st;
}

// ============================================================
// QSAVE: Unified Ctrl/Cmd+S Region Save Dispatcher (M1-Parity #19)
// ============================================================
export interface SaveRegionHandler {
  id: string;
  priority?: number;
  canHandle: () => boolean;
  save: () => void | boolean | Promise<void | boolean>;
}

const saveHandlers: SaveRegionHandler[] = [];

export function registerSaveHandler(handler: SaveRegionHandler): () => void {
  saveHandlers.push(handler);
  saveHandlers.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
  return () => {
    const idx = saveHandlers.indexOf(handler);
    if (idx >= 0) saveHandlers.splice(idx, 1);
  };
}

export async function dispatchRegionSave(): Promise<boolean> {
  for (const h of [...saveHandlers]) {
    if (!h.canHandle()) continue;
    const res = await Promise.resolve(h.save());
    if (res !== false) return true;
  }
  return false;
}

export function bindGlobalSaveShortcut(onFallback?: () => void | Promise<void>): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = (e: KeyboardEvent): void => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
    if (String(e.key || '').toLowerCase() !== 's') return;
    e.preventDefault();
    void dispatchRegionSave().then((handled) => {
      if (!handled && onFallback) void onFallback();
    });
  };
  window.addEventListener('keydown', handler);
  return () => {
    window.removeEventListener('keydown', handler);
  };
}

export const QSAVE = {
  register: registerSaveHandler,
  dispatch: dispatchRegionSave,
  bindShortcut: bindGlobalSaveShortcut,
  saveFile,
  downloadFile,
  revealPath,
};
