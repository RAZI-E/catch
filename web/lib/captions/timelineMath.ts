import type { BrollPlacement, SfxCue } from "../types.ts";

export interface TimelineWindow {
  windowStart: number;
  windowEnd: number;
  windowDuration: number;
}

/**
 * Resolves the interactive Mini Timeline ruler window:
 * - Full [0, totalDuration] for direct uploaded videos ("full") or <=3m sources.
 * - Focused [anchorStart - 20s, anchorEnd + 20s] window for clips inside long videos.
 */
export function resolveTimelineWindow(
  totalDuration: number,
  clipStart: number,
  clipEnd: number,
  isFullClip: boolean
): TimelineWindow {
  const safeTotal = Math.max(clipEnd, totalDuration, 1);
  if (isFullClip || safeTotal <= 180) {
    return {
      windowStart: 0,
      windowEnd: safeTotal,
      windowDuration: Math.max(1, safeTotal),
    };
  }
  const pad = 20;
  const ws = Math.max(0, Math.floor(clipStart - pad));
  const we = Math.min(safeTotal, Math.ceil(clipEnd + pad));
  return {
    windowStart: ws,
    windowEnd: we,
    windowDuration: Math.max(1, we - ws),
  };
}

/**
 * Shifts and clamps SFX cues whenever timeline In/Out trim bounds change so cues never
 * drop out of the exported duration window.
 */
export function reclampSfxCuesAfterTrim(
  cues: SfxCue[],
  prevInSec: number,
  newInSec: number,
  newNetDuration: number
): SfxCue[] {
  if (!cues || cues.length === 0) return [];
  const deltaIn = newInSec - prevInSec;
  const maxT = Math.max(0.05, newNetDuration - 0.1);
  const out: SfxCue[] = [];
  for (const cue of cues) {
    const shifted = Number((cue.time_sec - deltaIn).toFixed(3));
    if (shifted < -0.15 || shifted > newNetDuration + 0.15) continue;
    out.push({
      ...cue,
      time_sec: Math.round(Math.max(0.01, Math.min(maxT, shifted)) * 1000) / 1000,
    });
  }
  return out;
}

/**
 * Shifts and clamps B-Roll placements whenever timeline In/Out trim bounds change.
 */
export function reclampBrollAfterTrim(
  placements: BrollPlacement[],
  prevInSec: number,
  newInSec: number,
  newNetDuration: number
): BrollPlacement[] {
  if (!placements || placements.length === 0) return [];
  const deltaIn = newInSec - prevInSec;
  const out: BrollPlacement[] = [];
  for (const p of placements) {
    const ts = Math.max(0, p.timeline_start - deltaIn);
    const te = Math.min(newNetDuration, p.timeline_end - deltaIn);
    if (te - ts < 0.8) continue;
    out.push({
      ...p,
      timeline_start: Math.round(ts * 100) / 100,
      timeline_end: Math.round(te * 100) / 100,
    });
  }
  return out;
}

export interface TimelineViewport {
  viewStart: number;
  viewEnd: number;
  viewDuration: number;
}

/**
 * Computes zoomed timeline sub-window centered cleanly around `anchorSec` within `[windowStart, windowStart + windowDuration]`.
 */
export function computeZoomedViewportRange(
  windowStart: number,
  windowDuration: number,
  zoomFactor: number,
  anchorSec: number
): TimelineViewport {
  const safeDur = Math.max(1, windowDuration);
  const windowEnd = windowStart + safeDur;
  const z = Math.max(1, Math.min(4, zoomFactor));
  if (z <= 1.01) {
    return { viewStart: windowStart, viewEnd: windowEnd, viewDuration: safeDur };
  }
  const viewDur = Math.max(0.8, safeDur / z);
  const clampedAnchor = Math.max(windowStart, Math.min(windowEnd, anchorSec));
  let vs = clampedAnchor - viewDur * 0.5;
  if (vs < windowStart) vs = windowStart;
  if (vs + viewDur > windowEnd) vs = Math.max(windowStart, windowEnd - viewDur);
  return {
    viewStart: vs,
    viewEnd: vs + viewDur,
    viewDuration: viewDur,
  };
}

/**
 * Collects unique sorted clip-relative snap target seconds:
 * playhead, transcript word boundaries, pacing cut boundaries, and adjacent B-roll edges.
 */
export function collectSnapTargets(params: {
  clipStart: number;
  netDuration: number;
  playheadRelSec?: number;
  wordsEdl?: { word?: string; start: number; end: number }[];
  excisedSpans?: { start: number; end: number; disabled?: boolean }[];
  brollPlacements?: BrollPlacement[];
  ignoreBrollId?: string;
}): number[] {
  const maxD = Math.max(0.2, params.netDuration);
  const pts = new Set<number>([0, Number(maxD.toFixed(3))]);

  if (typeof params.playheadRelSec === "number" && Number.isFinite(params.playheadRelSec)) {
    const p = Math.max(0, Math.min(maxD, params.playheadRelSec));
    pts.add(Number(p.toFixed(3)));
  }

  for (const w of params.wordsEdl || []) {
    if (w.start >= 0 && w.start <= maxD) pts.add(Number(w.start.toFixed(3)));
    if (w.end >= 0 && w.end <= maxD) pts.add(Number(w.end.toFixed(3)));
  }

  for (const sp of params.excisedSpans || []) {
    if (sp.disabled) continue;
    const rel = sp.start - params.clipStart;
    if (rel >= 0 && rel <= maxD) pts.add(Number(rel.toFixed(3)));
  }

  for (const br of params.brollPlacements || []) {
    if (params.ignoreBrollId && br.id === params.ignoreBrollId) continue;
    if (br.timeline_start >= 0 && br.timeline_start <= maxD) pts.add(Number(br.timeline_start.toFixed(3)));
    if (br.timeline_end >= 0 && br.timeline_end <= maxD) pts.add(Number(br.timeline_end.toFixed(3)));
  }

  return Array.from(pts).sort((a, b) => a - b);
}

/**
 * Snaps `candidateSec` to the nearest target within `thresholdSec` (0.15s default) unless `bypassSnap` is true.
 */
export function snapTimelineValue(
  candidateSec: number,
  snapTargets: number[],
  thresholdSec = 0.15,
  bypassSnap = false
): { snappedSec: number; snapTargetSec: number | null } {
  if (bypassSnap || !snapTargets || snapTargets.length === 0) {
    return { snappedSec: candidateSec, snapTargetSec: null };
  }
  let bestT: number | null = null;
  let bestDist = thresholdSec + 1e-9;
  for (const t of snapTargets) {
    const d = Math.abs(t - candidateSec);
    if (d <= bestDist) {
      bestDist = d;
      bestT = t;
    }
  }
  if (bestT !== null && bestDist <= thresholdSec) {
    return { snappedSec: bestT, snapTargetSec: bestT };
  }
  return { snappedSec: candidateSec, snapTargetSec: null };
}

/**
 * Slides an entire B-roll placement horizontally while preserving exact duration `[origStart, origEnd]`,
 * clamped to `[0, netDuration]`, with optional magnetic snapping on either leading or trailing edge.
 */
export function computeBrollSlideRange(
  origStart: number,
  origEnd: number,
  deltaSec: number,
  netDuration: number,
  snapTargets: number[] = [],
  bypassSnap = false
): { start: number; end: number; snapTargetSec: number | null } {
  const maxD = Math.max(0.6, netDuration);
  const span = Math.max(0.6, Math.min(maxD, origEnd - origStart));
  let candStart = Math.max(0, Math.min(maxD - span, origStart + deltaSec));
  let snapGuide: number | null = null;

  if (!bypassSnap && snapTargets.length > 0) {
    const sSnap = snapTimelineValue(candStart, snapTargets, 0.15, false);
    const eSnap = snapTimelineValue(candStart + span, snapTargets, 0.15, false);
    const sDist = sSnap.snapTargetSec !== null ? Math.abs(sSnap.snapTargetSec - candStart) : 99;
    const eDist = eSnap.snapTargetSec !== null ? Math.abs(eSnap.snapTargetSec - (candStart + span)) : 99;
    if (sSnap.snapTargetSec !== null && sDist <= eDist) {
      const snappedS = Math.max(0, Math.min(maxD - span, sSnap.snapTargetSec));
      candStart = snappedS;
      snapGuide = snappedS;
    } else if (eSnap.snapTargetSec !== null) {
      const snappedS = Math.max(0, Math.min(maxD - span, eSnap.snapTargetSec - span));
      candStart = snappedS;
      snapGuide = eSnap.snapTargetSec;
    }
  }

  const finalS = Math.round(candStart * 100) / 100;
  const finalE = Math.round((finalS + span) * 100) / 100;
  return { start: finalS, end: finalE, snapTargetSec: snapGuide };
}

/**
 * Resizes left or right B-roll edge cleanly with magnetic snapping and minSpan clamping.
 */
export function computeBrollResizeRange(
  edge: "left" | "right",
  origStart: number,
  origEnd: number,
  candidateRelSec: number,
  netDuration: number,
  snapTargets: number[] = [],
  bypassSnap = false,
  minSpan = 0.6
): { start: number; end: number; snapTargetSec: number | null } {
  const maxD = Math.max(minSpan, netDuration);
  const { snappedSec, snapTargetSec } = snapTimelineValue(candidateRelSec, snapTargets, 0.15, bypassSnap);
  if (edge === "left") {
    const s = Math.max(0, Math.min(origEnd - minSpan, snappedSec));
    return {
      start: Math.round(s * 100) / 100,
      end: Math.round(origEnd * 100) / 100,
      snapTargetSec,
    };
  }
  const e = Math.min(maxD, Math.max(origStart + minSpan, snappedSec));
  return {
    start: Math.round(origStart * 100) / 100,
    end: Math.round(e * 100) / 100,
    snapTargetSec,
  };
}

/**
 * Computes dragged SFX marker position clamped cleanly within `[0.01, max(0.05, netDuration - 0.1)]`
 * with magnetic snapping.
 */
export function computeSfxSlideTime(
  candidateRelSec: number,
  netDuration: number,
  snapTargets: number[] = [],
  bypassSnap = false
): { timeSec: number; snapTargetSec: number | null } {
  const maxT = Math.max(0.05, netDuration - 0.1);
  const { snappedSec, snapTargetSec } = snapTimelineValue(candidateRelSec, snapTargets, 0.15, bypassSnap);
  const clamped = Math.max(0.01, Math.min(maxT, snappedSec));
  return {
    timeSec: Math.round(clamped * 1000) / 1000,
    snapTargetSec: snapTargetSec !== null ? Math.max(0.01, Math.min(maxT, snapTargetSec)) : null,
  };
}
