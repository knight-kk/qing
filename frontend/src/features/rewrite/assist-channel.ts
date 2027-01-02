// ============================================================
// Cross-window synchronization channel for Rewrite Assists
// (/modassist & /dynassist child windows <-> main RewriteEditor).
//
// Primary transport: BroadcastChannel('qing-mod-assist').
// Fallback transport: localStorage 'storage' events so environments
// where BroadcastChannel is absent or blocked stay in sync.
// ============================================================

export const ASSIST_CHANNEL_NAME = 'qing-mod-assist';

export const ASSIST_STORAGE_KEYS = {
  modify: {
    ctx: 'qing.modassist.ctx',
    cmd: 'qing.modassist.cmd',
    ack: 'qing.modassist.ack',
  },
  dynamic: {
    ctx: 'qing.dynassist.ctx',
    cmd: 'qing.dynassist.cmd',
    ack: 'qing.dynassist.ack',
  },
} as const;

export type AssistKind = 'modify' | 'dynamic';

export interface AssistModifyOpPayload {
  scope: 'query' | 'header' | 'body';
  action:
    | 'set'
    | 'replace'
    | 'remove'
    | 'jsonSet'
    | 'jsonRemove'
    | 'textReplace'
    | 'formSet'
    | 'formReplace'
    | 'formRemove'
    | 'formJsonSet'
    | 'formJsonRemove';
  field?: string;
  key?: string;
  value?: string;
  valueType?: 'string' | 'number' | 'boolean' | 'null' | 'json';
  createMissing?: boolean;
  pattern?: string;
  replace?: string;
  regex?: boolean;
  caseSensitive?: boolean;
  enabled?: boolean;
  remark?: string;
}

export interface ModifyAssistCtx {
  sid: string;
  reType: 'modifyRequest' | 'modifyResponse';
  ruleName?: string;
  ruleUrl?: string;
  ruleMethod?: string;
  wildcard?: boolean;
  preferredFlowId?: string;
  mods: AssistModifyOpPayload[];
}

export interface DynamicAssistCtx {
  sid: string;
  reType: 'replaceRequest' | 'replaceResponse';
  ruleName?: string;
  ruleUrl?: string;
  ruleMethod?: string;
  wildcard?: boolean;
  preferredFlowId?: string;
  body: string;
}

export type AssistMsg =
  | {
      type: 'ctx';
      kind: 'modify';
      ts: number;
      sid: string;
      ctx: ModifyAssistCtx;
    }
  | {
      type: 'ctx';
      kind: 'dynamic';
      ts: number;
      sid: string;
      ctx: DynamicAssistCtx;
    }
  | {
      type: 'cmd';
      kind: 'modify';
      ts: number;
      sid: string;
      reqId: string;
      action: 'ping' | 'addOp';
      op?: AssistModifyOpPayload;
    }
  | {
      type: 'cmd';
      kind: 'dynamic';
      ts: number;
      sid: string;
      reqId: string;
      action: 'ping' | 'insert' | 'replace';
      expr?: string;
      valueType?: string;
      useList?: boolean;
      nextText?: string;
      count?: number;
    }
  | {
      type: 'ack';
      kind: 'modify';
      ts: number;
      sid: string;
      reqId: string;
      ok: boolean;
      msg?: string;
      mods?: AssistModifyOpPayload[];
    }
  | {
      type: 'ack';
      kind: 'dynamic';
      ts: number;
      sid: string;
      reqId: string;
      ok: boolean;
      msg?: string;
      count?: number;
      body?: string;
    };

export type AssistAckMsg = Extract<AssistMsg, { type: 'ack' }>;
export type AssistAckInput =
  | Omit<Extract<AssistAckMsg, { kind: 'modify' }>, 'type' | 'ts'>
  | Omit<Extract<AssistAckMsg, { kind: 'dynamic' }>, 'type' | 'ts'>;
export type AssistCmdMsg = Extract<AssistMsg, { type: 'cmd' }>;
export type AssistCtxMsg = Extract<AssistMsg, { type: 'ctx' }>;

export interface AssistChannelLike {
  postMessage(message: unknown): void;
  addEventListener(type: 'message', listener: (ev: { data: unknown }) => void): void;
  removeEventListener(type: 'message', listener: (ev: { data: unknown }) => void): void;
  close(): void;
}

export interface AssistStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface AssistChannelOptions {
  channelName?: string;
  createBroadcastChannel?: (name: string) => AssistChannelLike | null;
  storage?: AssistStorageLike | null;
  eventTarget?: Pick<Window, 'addEventListener' | 'removeEventListener'> | null;
  now?: () => number;
  maxHandledCmds?: number;
}

export interface PendingAckEntry {
  timer: ReturnType<typeof setTimeout>;
  onAck: (ack: AssistAckMsg) => void;
  onTimeout: () => void;
}

export function generateAssistSessionId(prefix = 'as'): string {
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${ts}-${rand}`;
}

export function isValidAssistMsg(raw: unknown): raw is AssistMsg {
  if (!raw || typeof raw !== 'object') return false;
  const m = raw as Record<string, unknown>;
  if (m.type !== 'ctx' && m.type !== 'cmd' && m.type !== 'ack') return false;
  if (m.kind !== 'modify' && m.kind !== 'dynamic') return false;
  if (typeof m.sid !== 'string' || !m.sid) return false;
  if (typeof m.ts !== 'number') return false;
  if ((m.type === 'cmd' || m.type === 'ack') && (typeof m.reqId !== 'string' || !m.reqId)) {
    return false;
  }
  return true;
}

function defaultCreateBC(name: string): AssistChannelLike | null {
  try {
    if (typeof BroadcastChannel === 'function') {
      return new BroadcastChannel(name);
    }
  } catch {
    /* ignore unavailable BroadcastChannel */
  }
  return null;
}

function defaultStorage(): AssistStorageLike | null {
  try {
    if (typeof localStorage !== 'undefined' && localStorage) {
      return localStorage;
    }
  } catch {
    /* ignore restricted storage */
  }
  return null;
}

function defaultEventTarget(): Pick<Window, 'addEventListener' | 'removeEventListener'> | null {
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    return window;
  }
  return null;
}

function storageKeyFor(msg: AssistMsg): string {
  const bucket = ASSIST_STORAGE_KEYS[msg.kind];
  if (msg.type === 'ctx') return bucket.ctx;
  if (msg.type === 'cmd') return bucket.cmd;
  return bucket.ack;
}

function allStorageKeys(): Set<string> {
  return new Set<string>([
    ASSIST_STORAGE_KEYS.modify.ctx,
    ASSIST_STORAGE_KEYS.modify.cmd,
    ASSIST_STORAGE_KEYS.modify.ack,
    ASSIST_STORAGE_KEYS.dynamic.ctx,
    ASSIST_STORAGE_KEYS.dynamic.cmd,
    ASSIST_STORAGE_KEYS.dynamic.ack,
  ]);
}

export class AssistChannel {
  private readonly bc: AssistChannelLike | null;
  private readonly storage: AssistStorageLike | null;
  private readonly target: Pick<Window, 'addEventListener' | 'removeEventListener'> | null;
  private readonly now: () => number;
  private readonly maxHandledCmds: number;
  private readonly listeners = new Set<(msg: AssistMsg) => void>();
  private readonly pendingAcks = new Map<string, PendingAckEntry>();
  private readonly handledCmdIds: string[] = [];
  private readonly handledCmdSet = new Set<string>();
  private readonly watchKeys = allStorageKeys();
  private disposed = false;

  private readonly onBcMessage = (ev: { data: unknown }): void => {
    this.handleIncoming(ev?.data);
  };

  private readonly onStorageEvent = (ev: Event): void => {
    const se = ev as StorageEvent;
    if (!se || !se.key || !se.newValue || !this.watchKeys.has(se.key)) return;
    try {
      const parsed: unknown = JSON.parse(se.newValue);
      this.handleIncoming(parsed);
    } catch {
      /* ignore corrupt storage payload */
    }
  };

  constructor(opts: AssistChannelOptions = {}) {
    const name = opts.channelName ?? ASSIST_CHANNEL_NAME;
    this.bc = (opts.createBroadcastChannel ?? defaultCreateBC)(name);
    this.storage = opts.storage === undefined ? defaultStorage() : opts.storage;
    this.target = opts.eventTarget === undefined ? defaultEventTarget() : opts.eventTarget;
    this.now = opts.now ?? (() => Date.now());
    this.maxHandledCmds = opts.maxHandledCmds ?? 500;

    try {
      this.bc?.addEventListener('message', this.onBcMessage);
    } catch {
      /* ignore */
    }
    try {
      this.target?.addEventListener('storage', this.onStorageEvent);
    } catch {
      /* ignore */
    }
  }

  private rememberCmd(reqId: string): boolean {
    if (this.handledCmdSet.has(reqId)) return false;
    this.handledCmdSet.add(reqId);
    this.handledCmdIds.push(reqId);
    if (this.handledCmdIds.length > this.maxHandledCmds) {
      const dropped = this.handledCmdIds.shift();
      if (dropped) this.handledCmdSet.delete(dropped);
    }
    return true;
  }

  private handleIncoming(raw: unknown): void {
    if (this.disposed || !isValidAssistMsg(raw)) return;
    if (raw.type === 'cmd') {
      if (!this.rememberCmd(raw.reqId)) return;
    }
    if (raw.type === 'ack') {
      const entry = this.pendingAcks.get(raw.reqId);
      if (entry) {
        clearTimeout(entry.timer);
        this.pendingAcks.delete(raw.reqId);
        entry.onAck(raw);
      }
    }
    for (const fn of this.listeners) {
      fn(raw);
    }
  }

  subscribe(listener: (msg: AssistMsg) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  post(msg: AssistMsg): void {
    if (this.disposed) return;
    try {
      this.bc?.postMessage(msg);
    } catch {
      /* BroadcastChannel may fail in restricted contexts; rely on localStorage fallback */
    }
    try {
      if (this.storage) {
        this.storage.setItem(storageKeyFor(msg), JSON.stringify(msg));
      }
    } catch {
      /* ignore storage quota/privacy errors */
    }
  }

  pushModifyCtx(ctx: ModifyAssistCtx): void {
    this.post({
      type: 'ctx',
      kind: 'modify',
      ts: this.now(),
      sid: ctx.sid,
      ctx,
    });
  }

  pushDynamicCtx(ctx: DynamicAssistCtx): void {
    this.post({
      type: 'ctx',
      kind: 'dynamic',
      ts: this.now(),
      sid: ctx.sid,
      ctx,
    });
  }

  readStoredCtx(kind: 'modify'): ModifyAssistCtx | null;
  readStoredCtx(kind: 'dynamic'): DynamicAssistCtx | null;
  readStoredCtx(kind: AssistKind): ModifyAssistCtx | DynamicAssistCtx | null {
    if (!this.storage) return null;
    try {
      const raw = this.storage.getItem(ASSIST_STORAGE_KEYS[kind].ctx);
      if (!raw) return null;
      const parsed: unknown = JSON.parse(raw);
      if (!isValidAssistMsg(parsed) || parsed.type !== 'ctx' || parsed.kind !== kind) {
        return null;
      }
      return parsed.ctx;
    } catch {
      return null;
    }
  }

  sendModifyCmd(
    sid: string,
    action: 'ping' | 'addOp',
    op?: AssistModifyOpPayload,
    timeoutMs = 700,
  ): Promise<Extract<AssistAckMsg, { kind: 'modify' }> | null> {
    const reqId = generateAssistSessionId('ma-cmd');
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pendingAcks.delete(reqId);
        resolve(null);
      }, timeoutMs);
      this.pendingAcks.set(reqId, {
        timer,
        onAck: (ack) => {
          resolve(ack.kind === 'modify' ? ack : null);
        },
        onTimeout: () => resolve(null),
      });
      this.post({
        type: 'cmd',
        kind: 'modify',
        ts: this.now(),
        sid,
        reqId,
        action,
        ...(op ? { op } : {}),
      });
    });
  }

  sendDynamicCmd(
    sid: string,
    payload: {
      action: 'ping' | 'insert' | 'replace';
      expr?: string;
      valueType?: string;
      useList?: boolean;
      nextText?: string;
      count?: number;
    },
    timeoutMs = 700,
  ): Promise<Extract<AssistAckMsg, { kind: 'dynamic' }> | null> {
    const reqId = generateAssistSessionId('da-cmd');
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pendingAcks.delete(reqId);
        resolve(null);
      }, timeoutMs);
      this.pendingAcks.set(reqId, {
        timer,
        onAck: (ack) => {
          resolve(ack.kind === 'dynamic' ? ack : null);
        },
        onTimeout: () => resolve(null),
      });
      this.post({
        type: 'cmd',
        kind: 'dynamic',
        ts: this.now(),
        sid,
        reqId,
        ...payload,
      });
    });
  }

  postAck(ack: AssistAckInput): void {
    this.post({
      ...ack,
      type: 'ack',
      ts: this.now(),
    } as AssistAckMsg);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const entry of this.pendingAcks.values()) {
      clearTimeout(entry.timer);
      entry.onTimeout();
    }
    this.pendingAcks.clear();
    this.listeners.clear();
    try {
      this.bc?.removeEventListener('message', this.onBcMessage);
      this.bc?.close();
    } catch {
      /* ignore */
    }
    try {
      this.target?.removeEventListener('storage', this.onStorageEvent);
    } catch {
      /* ignore */
    }
  }
}

let sharedChannel: AssistChannel | null = null;

export function getSharedAssistChannel(): AssistChannel {
  if (!sharedChannel) {
    sharedChannel = new AssistChannel();
  }
  return sharedChannel;
}
