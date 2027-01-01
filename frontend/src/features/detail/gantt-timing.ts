// ============================================================
// True Staggered Gantt Timing Waterfall Calculator (M1-Parity #21)
// Zero DOM / fetch dependencies.
// ============================================================
import type { FlowDetail } from '../../lib/flow-detail';

export type GanttPhaseId = 'send' | 'ttfb' | 'download';

export interface GanttPhase {
  id: GanttPhaseId;
  ms: number;
  startMs: number;
  endMs: number;
  startPct: number;
  widthPct: number;
  pctOfTotal: number;
}

export interface GanttWaterfall {
  hasDetailedPhases: boolean;
  pending: boolean;
  originMs: number;
  totalMs: number;
  phases: GanttPhase[];
  sendMs: number;
  ttfbMs: number;
  downloadMs: number;
  ticksMs: number[];
}

type TimingInput = Pick<
  FlowDetail,
  'reqStartMs' | 'reqEndMs' | 'respStartMs' | 'respEndMs' | 'durationMs' | 'pending'
>;

function clampPct(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(100, v));
}

function buildTicks(totalMs: number, count = 4): number[] {
  if (totalMs <= 0) return [0];
  const out: number[] = [];
  for (let i = 0; i <= count; i++) {
    out.push(Math.round((totalMs * i) / count));
  }
  return out;
}

export function computeGanttWaterfall(flow: TimingInput): GanttWaterfall {
  const reqStart = Number(flow.reqStartMs) || 0;
  const reqEnd = Number(flow.reqEndMs) || 0;
  const respStart = Number(flow.respStartMs) || 0;
  const respEnd = Number(flow.respEndMs) || 0;
  const fallbackTotal = Math.max(0, Number(flow.durationMs) || 0);
  const pending = Boolean(flow.pending);

  if (reqStart > 0 && respEnd >= reqStart && respStart > 0) {
    const sendStart = 0;
    const sendEnd = Math.max(sendStart, reqEnd >= reqStart ? reqEnd - reqStart : 0);
    const ttfbStart = sendEnd;
    const ttfbEnd = Math.max(ttfbStart, respStart - reqStart);
    const dlStart = ttfbEnd;
    const dlEnd = Math.max(dlStart, respEnd - reqStart);

    const sendMs = sendEnd - sendStart;
    const ttfbMs = ttfbEnd - ttfbStart;
    const downloadMs = dlEnd - dlStart;
    const totalMs = Math.max(dlEnd, fallbackTotal);
    const denom = totalMs > 0 ? totalMs : 1;

    const mk = (id: GanttPhaseId, startMs: number, endMs: number): GanttPhase => {
      const ms = Math.max(0, endMs - startMs);
      return {
        id,
        ms,
        startMs,
        endMs,
        startPct: clampPct((startMs / denom) * 100),
        widthPct: clampPct((ms / denom) * 100),
        pctOfTotal: clampPct((ms / denom) * 100),
      };
    };

    return {
      hasDetailedPhases: true,
      pending,
      originMs: reqStart,
      totalMs,
      phases: [
        mk('send', sendStart, sendEnd),
        mk('ttfb', ttfbStart, ttfbEnd),
        mk('download', dlStart, dlEnd),
      ],
      sendMs,
      ttfbMs,
      downloadMs,
      ticksMs: buildTicks(totalMs),
    };
  }

  // Fallback when detailed phase timestamps are missing or request is still in-flight
  const totalMs =
    reqStart > 0 && respEnd >= reqStart ? Math.max(respEnd - reqStart, fallbackTotal) : fallbackTotal;
  const denom = totalMs > 0 ? totalMs : 1;
  return {
    hasDetailedPhases: false,
    pending,
    originMs: reqStart,
    totalMs,
    phases: [
      { id: 'send', ms: 0, startMs: 0, endMs: 0, startPct: 0, widthPct: 0, pctOfTotal: 0 },
      {
        id: 'ttfb',
        ms: totalMs,
        startMs: 0,
        endMs: totalMs,
        startPct: 0,
        widthPct: totalMs > 0 ? clampPct((totalMs / denom) * 100) : 0,
        pctOfTotal: totalMs > 0 ? 100 : 0,
      },
      { id: 'download', ms: 0, startMs: totalMs, endMs: totalMs, startPct: 100, widthPct: 0, pctOfTotal: 0 },
    ],
    sendMs: 0,
    ttfbMs: totalMs,
    downloadMs: 0,
    ticksMs: buildTicks(totalMs),
  };
}
