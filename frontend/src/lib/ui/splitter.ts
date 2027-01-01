// ============================================================
// Shared pointer-capture resize-splitter helper (no document listeners —
// strictly respects qing/no-self-overlay). Supports horizontal & vertical axes,
// safe capture/release try/catch, and keyboard arrow nudging.
// ============================================================

export interface SplitterSessionOptions {
  axis: 'x' | 'y';
  /** +1 when growing in +X/+Y direction (left sidebar); -1 for right drawer / bottom inspector. */
  direction: 1 | -1;
  getSize: () => number;
  setSize: (next: number) => void;
  clamp: (raw: number) => number;
  onActiveChange?: (active: boolean) => void;
  onCommit?: (finalSize: number) => void;
  step?: number;
}

export interface SplitterHandlers {
  onpointerdown: (e: PointerEvent) => void;
  onpointermove: (e: PointerEvent) => void;
  onpointerup: (e: PointerEvent) => void;
  onpointercancel: (e: PointerEvent) => void;
  onkeydown: (e: KeyboardEvent) => void;
}

export function createSplitterHandlers(opts: SplitterSessionOptions): SplitterHandlers {
  const step = opts.step ?? 16;
  let dragging = false;
  let startPos = 0;
  let startSize = 0;

  function endDrag(e: PointerEvent): void {
    if (!dragging) return;
    dragging = false;
    opts.onActiveChange?.(false);
    const el = e.currentTarget as HTMLElement | null;
    if (el) {
      try {
        if (el.hasPointerCapture(e.pointerId)) {
          el.releasePointerCapture(e.pointerId);
        }
      } catch {
        /* ignore */
      }
    }
    opts.onCommit?.(opts.getSize());
  }

  return {
    onpointerdown(e: PointerEvent): void {
      const el = e.currentTarget as HTMLElement | null;
      dragging = true;
      startPos = opts.axis === 'x' ? e.clientX : e.clientY;
      startSize = opts.getSize();
      opts.onActiveChange?.(true);
      if (el) {
        try {
          el.setPointerCapture(e.pointerId);
        } catch {
          /* ignore */
        }
      }
      e.preventDefault();
    },
    onpointermove(e: PointerEvent): void {
      if (!dragging) return;
      const curPos = opts.axis === 'x' ? e.clientX : e.clientY;
      const delta = (curPos - startPos) * opts.direction;
      opts.setSize(opts.clamp(startSize + delta));
    },
    onpointerup: endDrag,
    onpointercancel: endDrag,
    onkeydown(e: KeyboardEvent): void {
      const growKey =
        opts.axis === 'x'
          ? opts.direction === 1
            ? 'ArrowRight'
            : 'ArrowLeft'
          : opts.direction === 1
            ? 'ArrowDown'
            : 'ArrowUp';
      const shrinkKey =
        opts.axis === 'x'
          ? opts.direction === 1
            ? 'ArrowLeft'
            : 'ArrowRight'
          : opts.direction === 1
            ? 'ArrowUp'
            : 'ArrowDown';
      if (e.key === growKey) {
        e.preventDefault();
        const next = opts.clamp(opts.getSize() + step);
        opts.setSize(next);
        opts.onCommit?.(next);
      } else if (e.key === shrinkKey) {
        e.preventDefault();
        const next = opts.clamp(opts.getSize() - step);
        opts.setSize(next);
        opts.onCommit?.(next);
      }
    },
  };
}
