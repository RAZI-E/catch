/**
 * Shared Manual Camera 2D Pan + Scale Keyframe Evaluator & Lock Helpers.
 * Mirrored 1:1 by backend/services/camera_tracker.py (`evaluate_camera_at_time`) so
 * the /captions live preview matches FFmpeg cv2.warpAffine export frame-for-frame
 * across all aspect ratios (9:16, 1:1, 16:9, Blur, Dark/White Cards).
 */

import type { CameraTransform, KeyframeTransition, PanKeyframe } from "@/lib/types";

export const PAN_GLIDE_MAX_SEC = 0.65;
export const PAN_GLIDE_FRACTION = 0.45;
export const MIN_CAMERA_SCALE = 1.0;
export const MAX_CAMERA_SCALE = 4.0;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function smoothstep(u: number): number {
  const x = clamp(u, 0, 1);
  return x * x * (3 - 2 * x);
}

function normalizeTransition(raw: unknown): KeyframeTransition {
  const s = String(raw || "smooth").trim().toLowerCase();
  if (s === "cut") return "cut";
  if (s === "ease") return "ease";
  return "smooth";
}

/**
 * Normalizes, clamps, and sorts camera keyframes ascending by `time_sec`.
 */
export function normalizePanKeyframes(
  keyframes: readonly PanKeyframe[] | undefined | null,
  clipDuration?: number
): PanKeyframe[] {
  if (!keyframes || keyframes.length === 0) return [];
  const maxT = clipDuration !== undefined && Number.isFinite(clipDuration) ? Math.max(0, clipDuration) : Infinity;
  return keyframes
    .map((kf) => ({
      id: String(kf.id || ""),
      time_sec: Math.round(clamp(Number(kf.time_sec || 0), 0, maxT) * 1000) / 1000,
      crop_x_ratio: Math.round(clamp(Number(kf.crop_x_ratio ?? 0.5), 0, 1) * 10000) / 10000,
      crop_y_ratio: Math.round(clamp(Number(kf.crop_y_ratio ?? 0.5), 0, 1) * 10000) / 10000,
      scale: Math.round(clamp(Number(kf.scale ?? 1.0), MIN_CAMERA_SCALE, MAX_CAMERA_SCALE) * 1000) / 1000,
      transition: normalizeTransition(kf.transition),
    }))
    .sort((a, b) => a.time_sec - b.time_sec);
}

/**
 * Evaluates full camera transform `{ x, y, scale }` at clip-relative time `t`:
 * - Empty keyframes -> `fallback`
 * - Before first keyframe (`t <= kf[0].time_sec`) -> locked to `kf[0]`
 * - After last keyframe (`t >= kf[last].time_sec`) -> locked to `kf[last]`
 * - Between `kf[i]` (`t0`) and `kf[i+1]` (`t1`):
 *   - `"cut"`: hold `kf[i]` until `t1`, snap cleanly at `t1`.
 *   - `"ease"`: continuous cubic smoothstep interpolation across the entire `[t0, t1]` span
 *     (ideal for smooth cinematic zoom-ins and pans).
 *   - `"smooth"`: hold `kf[i]` during `[t0, t1 - T]`, then cubic smoothstep glide across
 *     `[t1 - T, t1]` where `T = min(0.65, (t1 - t0) * 0.45)`.
 */
export function evaluateCameraAtTime(
  t: number,
  keyframes: readonly PanKeyframe[] | undefined | null,
  fallback: Partial<CameraTransform> = {}
): CameraTransform {
  const fb: CameraTransform = {
    x: clamp(Number.isFinite(fallback.x) ? Number(fallback.x) : 0.5, 0, 1),
    y: clamp(Number.isFinite(fallback.y) ? Number(fallback.y) : 0.5, 0, 1),
    scale: clamp(Number.isFinite(fallback.scale) ? Number(fallback.scale) : 1.0, MIN_CAMERA_SCALE, MAX_CAMERA_SCALE),
  };
  const sorted = normalizePanKeyframes(keyframes);
  if (sorted.length === 0) return fb;

  const toTransform = (kf: PanKeyframe): CameraTransform => ({
    x: kf.crop_x_ratio,
    y: kf.crop_y_ratio ?? 0.5,
    scale: kf.scale ?? 1.0,
  });

  const curT = Number.isFinite(t) ? t : 0;
  if (curT <= sorted[0].time_sec) return toTransform(sorted[0]);
  const last = sorted[sorted.length - 1];
  if (curT >= last.time_sec) return toTransform(last);

  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i];
    const b = sorted[i + 1];
    if (curT >= a.time_sec && curT <= b.time_sec) {
      const ta = toTransform(a);
      const tb = toTransform(b);
      if (b.time_sec <= a.time_sec + 1e-6) {
        return tb;
      }
      if (b.transition === "cut") {
        return curT < b.time_sec ? ta : tb;
      }
      const span = b.time_sec - a.time_sec;
      let u = 0;
      if (b.transition === "ease") {
        u = (curT - a.time_sec) / span;
      } else {
        const transSec = Math.min(PAN_GLIDE_MAX_SEC, span * PAN_GLIDE_FRACTION);
        const glideStart = b.time_sec - transSec;
        if (curT <= glideStart || transSec <= 1e-6) {
          return ta;
        }
        u = (curT - glideStart) / transSec;
      }
      const w = smoothstep(u);
      return {
        x: ta.x + (tb.x - ta.x) * w,
        y: ta.y + (tb.y - ta.y) * w,
        scale: ta.scale + (tb.scale - ta.scale) * w,
      };
    }
  }
  return toTransform(last);
}

/**
 * Backwards-compatible horizontal pan evaluator [0.0 .. 1.0].
 */
export function evaluatePanAtTime(
  t: number,
  keyframes: readonly PanKeyframe[] | undefined | null,
  fallbackPan = 0.5
): number {
  return evaluateCameraAtTime(t, keyframes, { x: fallbackPan, y: 0.5, scale: 1.0 }).x;
}

export function findNearestPanKeyframe(
  t: number,
  keyframes: readonly PanKeyframe[] | undefined | null,
  toleranceSec = 0.15
): PanKeyframe | null {
  if (!keyframes || keyframes.length === 0) return null;
  let best: PanKeyframe | null = null;
  let bestDist = Infinity;
  for (const kf of keyframes) {
    const d = Math.abs(kf.time_sec - t);
    if (d <= toleranceSec && d < bestDist) {
      bestDist = d;
      best = kf;
    }
  }
  return best;
}

export function describePanPosition(ratio: number): "Left" | "Center" | "Right" {
  if (ratio < 0.38) return "Left";
  if (ratio > 0.62) return "Right";
  return "Center";
}
