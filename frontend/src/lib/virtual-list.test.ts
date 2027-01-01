import { describe, expect, it } from 'vitest';
import { computeScrollTopForIndex, computeVirtualWindow } from './virtual-list';

describe('computeVirtualWindow', () => {
  it('returns an empty window when totalItems is 0', () => {
    expect(
      computeVirtualWindow({
        totalItems: 0,
        rowHeight: 30,
        viewportHeight: 300,
        scrollTop: 0,
      }),
    ).toEqual({
      startIndex: 0,
      endIndex: 0,
      topSpacerPx: 0,
      bottomSpacerPx: 0,
      totalHeight: 0,
      visibleCount: 0,
    });
  });

  it('computes visible slice with default overscan at scrollTop 0', () => {
    const win = computeVirtualWindow({
      totalItems: 1000,
      rowHeight: 30,
      viewportHeight: 300,
      scrollTop: 0,
      overscan: 4,
    });
    // 300 / 30 = 10 visible rows (0..10), plus 4 overscan below -> [0, 14)
    expect(win.startIndex).toBe(0);
    expect(win.endIndex).toBe(14);
    expect(win.topSpacerPx).toBe(0);
    expect(win.bottomSpacerPx).toBe((1000 - 14) * 30);
    expect(win.totalHeight).toBe(30_000);
    expect(win.visibleCount).toBe(14);
  });

  it('computes middle window with balanced overscan and exact spacer sum', () => {
    const win = computeVirtualWindow({
      totalItems: 5000,
      rowHeight: 28,
      viewportHeight: 280,
      scrollTop: 100 * 28 + 10,
      overscan: 3,
    });
    // first visible index = floor(2810 / 28) = 100
    // last visible index exclusive = ceil((2810 + 280) / 28) = 111
    // with overscan 3 -> [97, 114)
    expect(win.startIndex).toBe(97);
    expect(win.endIndex).toBe(114);
    expect(win.topSpacerPx).toBe(97 * 28);
    expect(win.bottomSpacerPx).toBe((5000 - 114) * 28);
    expect(win.topSpacerPx + win.visibleCount * 28 + win.bottomSpacerPx).toBe(win.totalHeight);
  });

  it('clamps endIndex and scrollTop when scrolled past the bottom', () => {
    const win = computeVirtualWindow({
      totalItems: 20,
      rowHeight: 30,
      viewportHeight: 150,
      scrollTop: 9999,
      overscan: 2,
    });
    expect(win.endIndex).toBe(20);
    expect(win.bottomSpacerPx).toBe(0);
    expect(win.topSpacerPx).toBe(win.startIndex * 30);
    expect(win.topSpacerPx + win.visibleCount * 30).toBe(win.totalHeight);
  });

  it('handles negative scrollTop and invalid rowHeight safely', () => {
    const win = computeVirtualWindow({
      totalItems: 10,
      rowHeight: 0,
      viewportHeight: 200,
      scrollTop: -50,
    });
    expect(win.startIndex).toBe(0);
    expect(win.endIndex).toBe(0);
    expect(win.totalHeight).toBe(0);
  });

  it('never exceeds totalItems when list is shorter than viewport', () => {
    const win = computeVirtualWindow({
      totalItems: 3,
      rowHeight: 30,
      viewportHeight: 400,
      scrollTop: 0,
      overscan: 5,
    });
    expect(win).toEqual({
      startIndex: 0,
      endIndex: 3,
      topSpacerPx: 0,
      bottomSpacerPx: 0,
      totalHeight: 90,
      visibleCount: 3,
    });
  });
});

describe('computeScrollTopForIndex', () => {
  it('supports start, center, end, and nearest alignment clamped to scroll range', () => {
    const base = { totalItems: 100, rowHeight: 30, viewportHeight: 300, currentScrollTop: 300 };
    expect(computeScrollTopForIndex({ ...base, index: 50, align: 'start' })).toBe(1500);
    expect(computeScrollTopForIndex({ ...base, index: 50, align: 'end' })).toBe(1230);
    expect(computeScrollTopForIndex({ ...base, index: 50, align: 'center' })).toBe(1365);
    // Already visible at scrollTop=300 (rows 10..19)
    expect(computeScrollTopForIndex({ ...base, index: 12, align: 'nearest' })).toBe(300);
    // Above viewport
    expect(computeScrollTopForIndex({ ...base, index: 4, align: 'nearest' })).toBe(120);
    // Below viewport
    expect(computeScrollTopForIndex({ ...base, index: 25, align: 'nearest' })).toBe(480);
    // Clamped to bottom
    expect(computeScrollTopForIndex({ ...base, index: 99, align: 'start' })).toBe(2700);
    // Clamped to top
    expect(computeScrollTopForIndex({ ...base, index: -5, align: 'start' })).toBe(0);
  });
});
