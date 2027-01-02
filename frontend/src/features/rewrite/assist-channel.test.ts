import { describe, expect, it, vi, afterEach } from 'vitest';
import {
  ASSIST_CHANNEL_NAME,
  ASSIST_STORAGE_KEYS,
  AssistChannel,
  isValidAssistMsg,
  type AssistChannelLike,
  type AssistMsg,
  type AssistStorageLike,
} from './assist-channel';
import {
  filterDynamicCatalog,
  formatSmartInsertExpr,
  planDynamicBodyReplace,
} from './dynamic-assist-api';
import {
  buildModifyPreviewDiffText,
  buildUnifiedDiff,
  djtPathToModPath,
  lookupQJsonByDjtPath,
  toWildcardPath,
} from './modify-assist-api';
import { parseQJson } from '../detail/qjson-core';

class MockBroadcastHub {
  channels = new Set<MockBroadcastChannel>();
  dispatch(sender: MockBroadcastChannel, data: unknown): void {
    for (const ch of this.channels) {
      if (ch === sender) continue;
      ch.emit(data);
    }
  }
}

class MockBroadcastChannel implements AssistChannelLike {
  private readonly listeners = new Set<(ev: { data: unknown }) => void>();
  closed = false;
  constructor(
    readonly name: string,
    private readonly hub: MockBroadcastHub,
  ) {
    hub.channels.add(this);
  }
  postMessage(message: unknown): void {
    if (this.closed) throw new Error('Channel closed');
    this.hub.dispatch(this, message);
  }
  addEventListener(_type: 'message', listener: (ev: { data: unknown }) => void): void {
    this.listeners.add(listener);
  }
  removeEventListener(_type: 'message', listener: (ev: { data: unknown }) => void): void {
    this.listeners.delete(listener);
  }
  emit(data: unknown): void {
    for (const fn of this.listeners) fn({ data });
  }
  close(): void {
    this.closed = true;
    this.hub.channels.delete(this);
    this.listeners.clear();
  }
}

function createMemoryStorage(): AssistStorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
  };
}

function createMockEventTarget() {
  const listeners = new Map<string, Set<EventListener>>();
  return {
    addEventListener: (type: string, fn: EventListenerOrEventListenerObject) => {
      const set = listeners.get(type) ?? new Set<EventListener>();
      set.add(fn as EventListener);
      listeners.set(type, set);
    },
    removeEventListener: (type: string, fn: EventListenerOrEventListenerObject) => {
      listeners.get(type)?.delete(fn as EventListener);
    },
    dispatchStorage: (key: string, newValue: string | null) => {
      const ev = { key, newValue } as unknown as Event;
      for (const fn of listeners.get('storage') ?? []) fn(ev);
    },
  };
}

describe('AssistChannel', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('syncs modify ctx and addOp cmd/ack roundtrip over BroadcastChannel', async () => {
    const hub = new MockBroadcastHub();
    let channelNameSeen = '';
    const factory = (name: string) => {
      channelNameSeen = name;
      return new MockBroadcastChannel(name, hub);
    };
    const hostStorage = createMemoryStorage();
    const childStorage = createMemoryStorage();

    const host = new AssistChannel({
      createBroadcastChannel: factory,
      storage: hostStorage,
      eventTarget: null,
    });
    const child = new AssistChannel({
      createBroadcastChannel: factory,
      storage: childStorage,
      eventTarget: null,
    });

    expect(channelNameSeen).toBe(ASSIST_CHANNEL_NAME);

    const receivedCtx: AssistMsg[] = [];
    child.subscribe((msg) => {
      if (msg.type === 'ctx') receivedCtx.push(msg);
    });

    host.subscribe((msg) => {
      if (msg.type === 'cmd' && msg.kind === 'modify' && msg.action === 'addOp' && msg.op) {
        host.postAck({
          kind: 'modify',
          sid: msg.sid,
          reqId: msg.reqId,
          ok: true,
          msg: 'Added',
          mods: [msg.op],
        });
      }
    });

    host.pushModifyCtx({
      sid: 'sid-1',
      reType: 'modifyResponse',
      ruleName: 'VIP Rule',
      mods: [],
    });

    expect(receivedCtx).toHaveLength(1);
    expect(receivedCtx[0].kind).toBe('modify');
    expect(hostStorage.map.has(ASSIST_STORAGE_KEYS.modify.ctx)).toBe(true);

    const ack = await child.sendModifyCmd('sid-1', 'addOp', {
      scope: 'body',
      action: 'jsonSet',
      key: 'data.vip',
      value: 'true',
      valueType: 'boolean',
      createMissing: true,
    });
    expect(ack?.ok).toBe(true);
    expect(ack?.mods).toHaveLength(1);
    expect(ack?.mods?.[0].key).toBe('data.vip');

    host.dispose();
    child.dispose();
  });

  it('falls back to localStorage storage events when BroadcastChannel is unavailable', async () => {
    const storage = createMemoryStorage();
    const hostTarget = createMockEventTarget();
    const childTarget = createMockEventTarget();

    const host = new AssistChannel({
      createBroadcastChannel: () => null,
      storage,
      eventTarget: hostTarget,
    });
    const child = new AssistChannel({
      createBroadcastChannel: () => null,
      storage,
      eventTarget: childTarget,
    });

    host.pushDynamicCtx({
      sid: 'dyn-1',
      reType: 'replaceResponse',
      body: '{"order":"ORD-1"}',
    });

    // Stored ctx can be read directly by newly opened standalone child window
    expect(child.readStoredCtx('dynamic')?.body).toBe('{"order":"ORD-1"}');

    const cmdSpy = vi.fn();
    host.subscribe((m) => {
      if (m.type === 'cmd' && m.kind === 'dynamic') {
        cmdSpy(m);
        host.postAck({
          kind: 'dynamic',
          sid: m.sid,
          reqId: m.reqId,
          ok: true,
          count: 1,
          body: '{"order":"{{req.data.order_no}}"}',
        });
        childTarget.dispatchStorage(
          ASSIST_STORAGE_KEYS.dynamic.ack,
          storage.getItem(ASSIST_STORAGE_KEYS.dynamic.ack),
        );
      }
    });

    const p = child.sendDynamicCmd('dyn-1', {
      action: 'replace',
      nextText: '{"order":"{{req.data.order_no}}"}',
      count: 1,
    });
    const rawCmd = storage.getItem(ASSIST_STORAGE_KEYS.dynamic.cmd);
    hostTarget.dispatchStorage(ASSIST_STORAGE_KEYS.dynamic.cmd, rawCmd);
    // Replaying the same command must be deduplicated
    hostTarget.dispatchStorage(ASSIST_STORAGE_KEYS.dynamic.cmd, rawCmd);

    const ack = await p;
    expect(cmdSpy).toHaveBeenCalledTimes(1);
    expect(ack?.ok).toBe(true);
    expect(ack?.body).toBe('{"order":"{{req.data.order_no}}"}');

    host.dispose();
    child.dispose();
  });

  it('resolves null when command ack times out', async () => {
    vi.useFakeTimers();
    const ch = new AssistChannel({
      createBroadcastChannel: () => null,
      storage: null,
      eventTarget: null,
    });
    const p = ch.sendModifyCmd('missing-sid', 'ping', undefined, 50);
    await vi.advanceTimersByTimeAsync(60);
    expect(await p).toBeNull();
    ch.dispose();
  });

  it('validates incoming messages strictly', () => {
    expect(isValidAssistMsg(null)).toBe(false);
    expect(isValidAssistMsg({ type: 'cmd', kind: 'modify', sid: 's', ts: 1 })).toBe(false);
    expect(
      isValidAssistMsg({ type: 'ctx', kind: 'modify', sid: 's', ts: 1, ctx: { sid: 's' } }),
    ).toBe(true);
  });
});

describe('modify-assist-api helpers', () => {
  it('converts DetailJsonTree paths to backend ModifyOp paths and wildcards', () => {
    expect(djtPathToModPath('$')).toBe('');
    expect(djtPathToModPath('$.data.list[0].id')).toBe('data.list[0].id');
    expect(djtPathToModPath('$["a.b"][2].name')).toBe('["a.b"][2].name');
    expect(toWildcardPath('data.list[0].items[3].id')).toBe('data.list[*].items[*].id');
    expect(toWildcardPath('data.user.name')).toBe('');
  });

  it('looks up lossless BigInt values from QJSONCore AST', () => {
    const parsed = parseQJson('{"id": 9007199254740993, "arr": [{"flag": true}]}');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const big = lookupQJsonByDjtPath(parsed.value, '$.id');
    expect(big?.valueType).toBe('number');
    expect(big?.rawValue).toBe('9007199254740993');
    const flag = lookupQJsonByDjtPath(parsed.value, '$.arr[0].flag');
    expect(flag?.valueType).toBe('boolean');
    expect(flag?.rawValue).toBe('true');
  });

  it('builds unified diff preserving 64-bit BigInts', () => {
    const diff = buildUnifiedDiff(
      '{"id": 9007199254740993, "vip": false}',
      '{"vip": true, "id": 9007199254740993}',
      { contextLines: 1, labelBefore: 'before', labelAfter: 'after' },
    );
    expect(diff).toContain('--- before');
    expect(diff).toContain('+++ after');
    expect(diff).toContain('@@');
    expect(diff).toContain('-  "vip": false');
    expect(diff).toContain('+  "vip": true');
    expect(diff).toContain('9007199254740993');
  });

  it('combines query, header, and body diffs', () => {
    const txt = buildModifyPreviewDiffText(
      {
        ok: true,
        side: 'request',
        beforeQuery: 'a=1',
        afterQuery: 'a=2',
        beforeQItems: [{ key: 'a', value: '1' }],
        afterQItems: [{ key: 'a', value: '2' }],
        beforeHeaders: [],
        afterHeaders: [{ key: 'X-Test', value: '1' }],
        beforeBody: '{"x":1}',
        afterBody: '{"x":2}',
        opHits: [],
        changedCount: 3,
        queryChanged: true,
        headerChanged: true,
        bodyChanged: true,
      },
      false,
    );
    expect(txt).toContain('query (before)');
    expect(txt).toContain('headers (before)');
    expect(txt).toContain('body (before)');
  });
});

describe('dynamic-assist-api helpers', () => {
  it('replaces JSON values lexically without touching keys, comments, or placeholders', () => {
    const body = [
      '{',
      '  // ORD123 in comment should stay',
      '  "ORD123": "ORD123",',
      '  "existing": "{{req.data.ORD123}}",',
      '  "wrapped": ["ORD123"],',
      '  "nested": "prefix_ORD123_ok"',
      '}',
    ].join('\n');

    const plainPlan = planDynamicBodyReplace(body, 'ORD123', {
      expr: '{{req.data.order_no}}',
      useList: false,
      valueType: 'string',
    });
    expect(plainPlan.count).toBe(3);
    expect(plainPlan.arrayWrappedHits).toBe(1);
    expect(plainPlan.nextText).toContain('"ORD123": "{{req.data.order_no}}"');
    expect(plainPlan.nextText).toContain('"wrapped": ["{{req.data.order_no}}"]');
    expect(plainPlan.nextText).toContain('"nested": "prefix_{{req.data.order_no}}_ok"');
    expect(plainPlan.nextText).toContain('// ORD123 in comment should stay');
    expect(plainPlan.nextText).toContain('"existing": "{{req.data.ORD123}}"');

    const listPlan = planDynamicBodyReplace(body, 'ORD123', {
      expr: '{{req.data.order_no | list}}',
      useList: true,
      valueType: 'string',
    });
    expect(listPlan.nextText).toContain('"wrapped": {{req.data.order_no | list}}');
    expect(listPlan.nextText).toContain('"ORD123": {{req.data.order_no | list}}');
  });

  it('auto-quotes string expressions inserted in JSON value positions', () => {
    expect(formatSmartInsertExpr('{"a": ', 6, '{{req.data.a}}', 'string', false)).toEqual({
      inserted: '"{{req.data.a}}"',
      autoQuoted: true,
    });
    expect(formatSmartInsertExpr('{"a": "', 7, '{{req.data.a}}', 'string', false)).toEqual({
      inserted: '{{req.data.a}}',
      autoQuoted: false,
    });
    expect(formatSmartInsertExpr('{"a": ', 6, '{{req.data.a | list}}', 'string', true)).toEqual({
      inserted: '{{req.data.a | list}}',
      autoQuoted: false,
    });
  });

  it('filters built-in dynamic syntax catalog', () => {
    expect(filterDynamicCatalog('').length).toBeGreaterThanOrEqual(10);
    expect(filterDynamicCatalog('| list').some((e) => e.id === 'filter-list')).toBe(true);
    expect(filterDynamicCatalog('headers').some((e) => e.id === 'req-headers')).toBe(true);
  });
});
