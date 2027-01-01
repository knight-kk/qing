import { afterEach, describe, expect, it, vi } from 'vitest';
import { hasShellFn, openNativeWindow, shellOpen } from './shell';

function mockWindow(props: Record<string, unknown>): void {
  Object.defineProperty(globalThis, 'window', {
    value: props,
    configurable: true,
    writable: true,
  });
}

afterEach(() => {
  // Remove stubbed window between tests
  delete (globalThis as Record<string, unknown>).window;
});

describe('call-time shell probing for open-window helpers', () => {
  it('probes window functions at call time rather than caching at module load', async () => {
    const win: Record<string, unknown> = {};
    mockWindow(win);

    expect(hasShellFn('openTerminalWindow')).toBe(false);
    const before = await openNativeWindow('openTerminalWindow');
    expect(before).toEqual({ opened: false, name: 'openTerminalWindow' });

    // Simulate macOS shell injecting window.* after module load / navigation complete.
    const spy = vi.fn(() => true);
    win.openTerminalWindow = spy;

    expect(hasShellFn('openTerminalWindow')).toBe(true);
    const after = await shellOpen.terminal();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(after).toEqual({ opened: true, name: 'openTerminalWindow' });
  });

  it('normalizes Promise and synchronous returns and passes optional id argument', async () => {
    const win: Record<string, unknown> = {
      openDiffWindow: vi.fn(() => Promise.resolve(undefined)),
      openToolPageWindow: vi.fn((id: string) => id === 'jwt'),
      openGrpcWindow: vi.fn(() => false),
      openCodecWindow: vi.fn(() => {
        throw new Error('bridge crash');
      }),
    };
    mockWindow(win);

    expect(await shellOpen.diff()).toEqual({ opened: true, name: 'openDiffWindow' });
    expect(await shellOpen.toolPage('jwt')).toEqual({ opened: true, name: 'openToolPageWindow' });
    expect(win.openToolPageWindow).toHaveBeenCalledWith('jwt');

    expect(await shellOpen.grpc()).toEqual({ opened: false, name: 'openGrpcWindow' });
    expect(await shellOpen.codec()).toEqual({ opened: false, name: 'openCodecWindow' });
  });

  it('invokes fallback callback when window function is unavailable (no-shell mode)', async () => {
    mockWindow({});
    const onUnavailable = vi.fn();

    const res = await openNativeWindow('openProtobufWindow', undefined, { onUnavailable });
    expect(res).toEqual({ opened: false, name: 'openProtobufWindow' });
    expect(onUnavailable).toHaveBeenCalledTimes(1);
    expect(onUnavailable).toHaveBeenCalledWith('openProtobufWindow');
  });
});
