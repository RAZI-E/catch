import { Clip, ClipType } from "./types";

interface RGB {
  r: number;
  g: number;
  b: number;
}

const DARK_HEAT_LOW: RGB = { r: 0x5b, g: 0x6c, b: 0xff }; // #5B6CFF
const DARK_HEAT_MID: RGB = { r: 0xe0, g: 0x48, b: 0x9b }; // #E0489B
const DARK_HEAT_HIGH: RGB = { r: 0xff, g: 0xb0, b: 0x20 }; // #FFB020

// Heat ramp for light mode (more legible than the dark one): #5B6CFF to #D6338A to #E08600
const LIGHT_HEAT_LOW: RGB = { r: 0x5b, g: 0x6c, b: 0xff }; // #5B6CFF
const LIGHT_HEAT_MID: RGB = { r: 0xd6, g: 0x33, b: 0x8a }; // #D6338A
const LIGHT_HEAT_HIGH: RGB = { r: 0xe0, g: 0x86, b: 0x00 }; // #E08600

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * Math.max(0, Math.min(1, t));
}

function interpolateRGB(c1: RGB, c2: RGB, t: number): string {
  const r = Math.round(lerp(c1.r, c2.r, t));
  const g = Math.round(lerp(c1.g, c2.g, t));
  const b = Math.round(lerp(c1.b, c2.b, t));
  return `rgb(${r}, ${g}, ${b})`;
}

/**
 * Returns a smooth heat ramp color string between Low, Mid, and High
 * Light mode: #5B6CFF to #D6338A to #E08600
 * Dark mode: #5B6CFF to #E0489B to #FFB020
 * t is normalized 0.0 to 1.0
 */
export function getHeatColor(t: number, isLight?: boolean): string {
  if (isLight === undefined && typeof document !== "undefined") {
    isLight = !document.documentElement.classList.contains("dark");
  }
  const low = isLight ? LIGHT_HEAT_LOW : DARK_HEAT_LOW;
  const mid = isLight ? LIGHT_HEAT_MID : DARK_HEAT_MID;
  const high = isLight ? LIGHT_HEAT_HIGH : DARK_HEAT_HIGH;

  const clamped = Math.max(0, Math.min(1, t));
  if (clamped <= 0.5) {
    return interpolateRGB(low, mid, clamped * 2);
  }
  return interpolateRGB(mid, high, (clamped - 0.5) * 2);
}

/**
 * Computes rank percentile from 0 (lowest ranked) to 1 (highest ranked)
 */
export function getRankPercentile(rank: number, total: number): number {
  if (total <= 1) return 1;
  return Math.max(0, Math.min(1, 1 - rank / (total - 1)));
}

/**
 * Computes min and max virality scores across all clips to normalize scores
 */
export function getScoreBounds(clips: Clip[]): { min: number; max: number } {
  if (!clips.length) return { min: 7, max: 10 };
  let min = Infinity;
  let max = -Infinity;
  for (const c of clips) {
    if (c.virality_score < min) min = c.virality_score;
    if (c.virality_score > max) max = c.virality_score;
  }
  if (min === max) {
    min = Math.max(0, min - 1);
  }
  return { min, max };
}

/**
 * Normalizes a score between 0 and 1 relative to the video's clip distribution
 */
export function normalizeScore(score: number, min: number, max: number): number {
  if (max <= min) return 1;
  return Math.max(0, Math.min(1, (score - min) / (max - min)));
}
