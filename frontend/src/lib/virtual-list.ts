// ============================================================
// Pure virtual list window calculator (Spec #1 / Ticket #4).
// DOM-free O(1) slice & spacer math for fixed-height high-density rows.
// ============================================================

export const DEFAULT_FLOW_ROW_HEIGHT = 30;
export const DEFAULT_VIRTUAL_OVERSCAN = 6;

export interface VirtualWindowParams {
  totalItems: number;
  rowHeight: number;
  viewportHeight: number;
  scrollTop: number;
  overscan?: number;
}

export interface VirtualWindow {
  startIndex: number;
  endIndex: number;
  topSpacerPx: number;
  bottomSpacerPx: number;
  totalHeight: number;
  visibleCount: number;
}

export interface ScrollToIndexParams {
  totalItems: number;
  rowHeight: number;
  viewportHeight: number;
  currentScrollTop: number;
  index: number;
  align?: 'nearest' | 'start' | 'center' | 'end';
}

export function computeVirtualWindow(params: VirtualWindowParams): VirtualWindow {
  const totalItems = Math.max(0, Math.floor(params.totalItems));
  const rowHeight = params.rowHeight > 0 && Number.isFinite(params.rowHeight) ? params.rowHeight : 0;
  const viewportHeight =
    params.viewportHeight > 0 && Number.isFinite(params.viewportHeight) ? params.viewportHeight : 0;
  const overscan = Math.max(0, Math.floor(params.overscan ?? DEFAULT_VIRTUAL_OVERSCAN));

  if (totalItems === 0 || rowHeight === 0) {
    return {
      startIndex: 0,
      endIndex: 0,
      topSpacerPx: 0,
      bottomSpacerPx: 0,
      totalHeight: 0,
      visibleCount: 0,
    };
  }

  const totalHeight = totalItems * rowHeight;
  const maxScroll = Math.max(0, totalHeight - viewportHeight);
  const safeScrollTop = Number.isFinite(params.scrollTop)
    ? Math.max(0, Math.min(params.scrollTop, maxScroll))
    : 0;

  const firstVisible = Math.floor(safeScrollTop / rowHeight);
  const lastVisibleExclusive =
    viewportHeight > 0 ? Math.ceil((safeScrollTop + viewportHeight) / rowHeight) : firstVisible;

  const startIndex = Math.max(0, Math.min(totalItems, firstVisible - overscan));
  const endIndex = Math.max(startIndex, Math.min(totalItems, lastVisibleExclusive + overscan));
  const visibleCount = endIndex - startIndex;
  const topSpacerPx = startIndex * rowHeight;
  const bottomSpacerPx = Math.max(0, (totalItems - endIndex) * rowHeight);

  return {
    startIndex,
    endIndex,
    topSpacerPx,
    bottomSpacerPx,
    totalHeight,
    visibleCount,
  };
}

export function computeScrollTopForIndex(params: ScrollToIndexParams): number {
  const totalItems = Math.max(0, Math.floor(params.totalItems));
  const rowHeight = params.rowHeight > 0 && Number.isFinite(params.rowHeight) ? params.rowHeight : 0;
  const viewportHeight =
    params.viewportHeight > 0 && Number.isFinite(params.viewportHeight) ? params.viewportHeight : 0;

  if (totalItems === 0 || rowHeight === 0) return 0;

  const totalHeight = totalItems * rowHeight;
  const maxScroll = Math.max(0, totalHeight - viewportHeight);
  const index = Math.max(0, Math.min(totalItems - 1, Math.floor(params.index)));
  const itemTop = index * rowHeight;
  const itemBottom = itemTop + rowHeight;
  const align = params.align ?? 'nearest';

  let target: number;
  switch (align) {
    case 'start':
      target = itemTop;
      break;
    case 'end':
      target = itemBottom - viewportHeight;
      break;
    case 'center':
      target = itemTop - (viewportHeight - rowHeight) / 2;
      break;
    case 'nearest':
    default: {
      const current = Number.isFinite(params.currentScrollTop)
        ? Math.max(0, Math.min(params.currentScrollTop, maxScroll))
        : 0;
      const viewBottom = current + viewportHeight;
      if (itemTop < current) target = itemTop;
      else if (itemBottom > viewBottom) target = itemBottom - viewportHeight;
      else target = current;
      break;
    }
  }

  return Math.max(0, Math.min(maxScroll, target));
}
