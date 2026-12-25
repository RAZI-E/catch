import type { BrollPlacement } from "../types.ts";

export interface EvaluatedBrollState {
  active: BrollPlacement;
  elapsedSec: number;
  translateXPct: number;
  zoomScale: number;
  flashOpacity: number;
  assetTimeSec: number;
}

/**
 * Evaluates which V2 B-Roll cutaway (if any) is active at post-EDL `timelineSec`
 * and computes exact transition transforms matching backend FFmpeg compositing 1:1.
 */
export function evaluateBrollAtTime(
  timelineSec: number,
  placements: BrollPlacement[],
  assetDurationsById?: Record<string, number>
): EvaluatedBrollState | null {
  if (!placements || placements.length === 0) return null;
  const active = placements.find(
    (p) => timelineSec >= p.timeline_start && timelineSec <= p.timeline_end
  );
  if (!active) return null;

  const elapsed = Math.max(0, timelineSec - active.timeline_start);
  let translateXPct = 0;
  let zoomScale = 1;
  let flashOpacity = 0;

  if (active.transition === "slide_left" && elapsed < 0.22) {
    const rem = 1 - elapsed / 0.22;
    translateXPct = 100 * rem * rem;
  } else if (active.transition === "slide_right" && elapsed < 0.22) {
    const rem = 1 - elapsed / 0.22;
    translateXPct = -100 * rem * rem;
  } else if (active.transition === "zoom_out" && elapsed < 0.45) {
    zoomScale = Math.max(1.0, 1.12 - 0.12 * (elapsed / 0.45));
  } else if (active.transition === "flash_cut" && elapsed <= 0.12) {
    flashOpacity = 0.75 * (1 - elapsed / 0.12);
  }

  const rawDur = assetDurationsById?.[active.asset_id];
  const rawTime = Math.max(0, active.source_start || 0) + elapsed;
  const assetTimeSec =
    rawDur && rawDur > 0.2 ? rawTime % rawDur : rawTime;

  return {
    active,
    elapsedSec: elapsed,
    translateXPct,
    zoomScale,
    flashOpacity,
    assetTimeSec,
  };
}
