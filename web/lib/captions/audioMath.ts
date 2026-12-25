import type { SfxCue } from "../types.ts";

/** Converts decibels to linear Web Audio GainNode gain, safely bounded. */
export function dbToLinearGain(db: number): number {
  if (!Number.isFinite(db)) return 0.125;
  return Math.max(0, Math.min(2.0, Math.pow(10, db / 20)));
}

/** Computes exact modulo loop offset into a music buffer for any clip-relative timestamp. */
export function computeLoopedMusicOffset(clipRelSec: number, trackDurationSec: number): number {
  if (!Number.isFinite(trackDurationSec) || trackDurationSec <= 0.05) return 0;
  const safeT = Math.max(0, clipRelSec);
  const rem = safeT % trackDurationSec;
  return Number.isFinite(rem) ? rem : 0;
}

export const ROLE_DEFAULT_SFX_DB: Record<string, number> = {
  impact: -8,
  hook_hit: -8,
  whoosh: -10,
  shutter: -10,
  riser: -11,
  tick: -13,
  typing: -14,
  ambient: -20,
};

/** Computes effective SFX gain matching backend FFmpeg loudness normalization + calibrated role dB (no double attenuation). */
export function computeNormalizedSfxGain(
  cue: Pick<SfxCue, "volume_db" | "mean_volume_db" | "max_volume_db" | "role">
): number {
  const defaultDb = cue.role ? ROLE_DEFAULT_SFX_DB[cue.role] ?? -10 : -10;
  const targetDb = Math.max(-22, Math.min(-6, Number(cue.volume_db ?? defaultDb)));
  let normAdj = 0;
  if (typeof cue.mean_volume_db === "number" && cue.mean_volume_db >= -60 && cue.mean_volume_db <= -1) {
    normAdj = Math.max(-14, Math.min(12, -14 - cue.mean_volume_db));
  }
  let effDb = targetDb + normAdj;
  if (typeof cue.max_volume_db === "number" && cue.max_volume_db + effDb > -1.5) {
    effDb = -1.5 - cue.max_volume_db;
  }
  effDb = Math.max(-26, Math.min(8, effDb));
  return dbToLinearGain(effDb);
}

/** Returns SFX cues that should fire on this playhead advance without double-triggering. */
export function findTriggeredSfxCues(
  cues: SfxCue[],
  prevTimeSec: number,
  currTimeSec: number,
  firedIds: Set<string>
): SfxCue[] {
  if (!cues || cues.length === 0) return [];
  if (currTimeSec < prevTimeSec - 0.35) {
    firedIds.clear();
  }
  const lowBound = prevTimeSec <= 0.05 ? -0.01 : prevTimeSec;
  const highBound = currTimeSec + 0.035;
  const due: SfxCue[] = [];
  for (const cue of cues) {
    if (cue.muted || firedIds.has(cue.id)) continue;
    if (cue.time_sec >= lowBound && cue.time_sec <= highBound) {
      due.push(cue);
    }
  }
  return due;
}
