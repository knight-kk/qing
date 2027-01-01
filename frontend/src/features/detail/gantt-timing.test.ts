import { describe, expect, it } from 'vitest';
import { computeGanttWaterfall } from './gantt-timing';

describe('computeGanttWaterfall', () => {
  it('computes staggered offsets across send, ttfb, and download phases', () => {
    const wf = computeGanttWaterfall({
      reqStartMs: 1000,
      reqEndMs: 1020,
      respStartMs: 1120,
      respEndMs: 1200,
      durationMs: 200,
      pending: false,
    });
    expect(wf.hasDetailedPhases).toBe(true);
    expect(wf.totalMs).toBe(200);
    expect(wf.sendMs).toBe(20);
    expect(wf.ttfbMs).toBe(100);
    expect(wf.downloadMs).toBe(80);
    expect(wf.phases[0].startPct).toBeCloseTo(0);
    expect(wf.phases[0].widthPct).toBeCloseTo(10);
    expect(wf.phases[1].startPct).toBeCloseTo(10);
    expect(wf.phases[1].widthPct).toBeCloseTo(50);
    expect(wf.phases[2].startPct).toBeCloseTo(60);
    expect(wf.phases[2].widthPct).toBeCloseTo(40);
    expect(wf.ticksMs).toEqual([0, 50, 100, 150, 200]);
  });

  it('clamps non-monotonic timestamps safely and keeps fallback mode for missing phases', () => {
    const fallback = computeGanttWaterfall({
      reqStartMs: 1000,
      reqEndMs: 0,
      respStartMs: 0,
      respEndMs: 0,
      durationMs: 85,
      pending: true,
    });
    expect(fallback.hasDetailedPhases).toBe(false);
    expect(fallback.pending).toBe(true);
    expect(fallback.totalMs).toBe(85);
    expect(fallback.phases[1].widthPct).toBe(100);
  });
});
