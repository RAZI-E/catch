/**
 * Premiere Pro Lumetri Basic Correction Engine (`frontend/lib/colorGrade.ts`).
 *
 * Exact 1:1 mirror of `backend/services/color_grade.py`:
 * - Generates GPU-accelerated SVG `<feColorMatrix>` + `<feComponentTransfer>` parameters
 *   for 60fps real-time `<video>` preview without affecting captions or title cards.
 * - Includes Auto Correction (canvas luminance/RGB histogram solver) and White Balance
 *   eyedropper solver (computes exact Temperature & Tint from a clicked video pixel).
 */

export type InputLutId =
  | "none"
  | "cine_teal_orange"
  | "kodak_2383"
  | "editorial_warm"
  | "clean_doc"
  | "moody_contrast"
  | "crisp_daylight"
  | "matte_vintage";

export interface ColorGradeSettings {
  enabled: boolean;
  input_lut: InputLutId;
  intensity: number; // 0..100 (default 50)
  temperature: number; // -100..100 (default 0)
  tint: number; // -100..100 (default 0)
  saturation: number; // 0..200 (default 100)
  exposure: number; // -4..4 (default 0)
  contrast: number; // -100..100 (default 0)
  highlights: number; // -100..100 (default 0)
  shadows: number; // -100..100 (default 0)
  whites: number; // -100..100 (default 0)
  blacks: number; // -100..100 (default 0)
}

export const DEFAULT_COLOR_GRADE: ColorGradeSettings = {
  enabled: true,
  input_lut: "none",
  intensity: 50.0,
  temperature: 0.0,
  tint: 0.0,
  saturation: 100.0,
  exposure: 0.0,
  contrast: 0.0,
  highlights: 0.0,
  shadows: 0.0,
  whites: 0.0,
  blacks: 0.0,
};

export const INPUT_LUT_OPTIONS: Array<{ id: InputLutId; label: string }> = [
  { id: "none", label: "None" },
  { id: "cine_teal_orange", label: "Cine Teal & Orange" },
  { id: "kodak_2383", label: "Kodak 2383 Film" },
  { id: "editorial_warm", label: "Editorial Warm" },
  { id: "clean_doc", label: "Clean Documentary" },
  { id: "moody_contrast", label: "Moody Contrast" },
  { id: "crisp_daylight", label: "Crisp Daylight" },
  { id: "matte_vintage", label: "Matte Vintage" },
];

interface LutProfile {
  r_gain?: number;
  g_gain?: number;
  b_gain?: number;
  r_lift?: number;
  g_lift?: number;
  b_lift?: number;
  exposure?: number;
  contrast?: number;
  highlights?: number;
  shadows?: number;
  whites?: number;
  blacks?: number;
  saturation?: number;
}

const INPUT_LUT_PROFILES: Record<InputLutId, LutProfile> = {
  none: {},
  cine_teal_orange: {
    r_gain: 1.07, g_gain: 1.0, b_gain: 0.91,
    r_lift: -0.025, g_lift: 0.008, b_lift: 0.045,
    contrast: 22, highlights: -10, shadows: 12, saturation: 114,
  },
  kodak_2383: {
    r_gain: 1.06, g_gain: 1.02, b_gain: 0.92,
    r_lift: 0.015, g_lift: 0.005, b_lift: -0.015,
    contrast: 26, highlights: -14, shadows: -8, blacks: 10, saturation: 112,
  },
  editorial_warm: {
    r_gain: 1.06, g_gain: 1.01, b_gain: 0.93,
    r_lift: 0.012, g_lift: 0.006, b_lift: -0.008,
    contrast: 14, highlights: -8, shadows: 14, saturation: 106,
  },
  clean_doc: {
    r_gain: 1.01, g_gain: 1.01, b_gain: 1.0,
    r_lift: 0, g_lift: 0, b_lift: 0,
    contrast: 12, highlights: -12, shadows: 18, whites: 8, saturation: 104,
  },
  moody_contrast: {
    r_gain: 0.97, g_gain: 0.99, b_gain: 1.04,
    r_lift: -0.01, g_lift: 0, b_lift: 0.02,
    contrast: 34, highlights: -18, shadows: -16, blacks: -12, saturation: 86,
  },
  crisp_daylight: {
    r_gain: 0.98, g_gain: 1.01, b_gain: 1.05,
    r_lift: 0, g_lift: 0, b_lift: 0.005,
    exposure: 0.15, contrast: 16, whites: 12, saturation: 110,
  },
  matte_vintage: {
    r_gain: 1.03, g_gain: 1.01, b_gain: 0.94,
    r_lift: 0.045, g_lift: 0.04, b_lift: 0.032,
    contrast: -8, highlights: -16, blacks: 24, saturation: 84,
  },
};

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function isNeutralColorGrade(g: ColorGradeSettings | null | undefined): boolean {
  if (!g || !g.enabled) return true;
  const hasLut = g.input_lut !== "none" && g.intensity > 0.1;
  return (
    !hasLut &&
    Math.abs(g.temperature) < 0.05 &&
    Math.abs(g.tint) < 0.05 &&
    Math.abs(g.saturation - 100) < 0.05 &&
    Math.abs(g.exposure) < 0.01 &&
    Math.abs(g.contrast) < 0.05 &&
    Math.abs(g.highlights) < 0.05 &&
    Math.abs(g.shadows) < 0.05 &&
    Math.abs(g.whites) < 0.05 &&
    Math.abs(g.blacks) < 0.05
  );
}

function evalToneCurve(
  x: number,
  exposure: number,
  contrast: number,
  highlights: number,
  shadows: number,
  whites: number,
  blacks: number
): number {
  let y = x;
  if (Math.abs(exposure) > 1e-4) {
    y = y * Math.pow(2.0, exposure * 0.55);
  }
  if (Math.abs(blacks) > 1e-4) {
    y += (blacks / 100.0) * 0.22 * Math.pow(1.0 - x, 3.0);
  }
  if (Math.abs(whites) > 1e-4) {
    y += (whites / 100.0) * 0.24 * Math.pow(x, 3.0);
  }
  if (Math.abs(shadows) > 1e-4) {
    y += (shadows / 100.0) * 0.34 * (4.0 * x * Math.pow(1.0 - x, 2.0));
  }
  if (Math.abs(highlights) > 1e-4) {
    y += (highlights / 100.0) * 0.34 * (4.0 * Math.pow(x, 2.0) * (1.0 - x));
  }
  y = clamp(y, 0.0, 1.0);
  if (Math.abs(contrast) > 1e-4) {
    const c = contrast / 100.0;
    const factor = c >= 0 ? 1.0 + c * 0.65 : 1.0 + c * 0.55;
    y = (y - 0.5) * factor + 0.5;
  }
  return clamp(y, 0.0, 1.0);
}

export interface SvgLumetriFilterParams {
  active: boolean;
  tableR: string;
  tableG: string;
  tableB: string;
  saturation: number;
}

export function computeSvgLumetriFilterParams(g: ColorGradeSettings): SvgLumetriFilterParams {
  if (isNeutralColorGrade(g)) {
    return { active: false, tableR: "0 1", tableG: "0 1", tableB: "0 1", saturation: 1 };
  }

  const lut = INPUT_LUT_PROFILES[g.input_lut] || {};
  const lutW = g.input_lut !== "none" ? clamp(g.intensity, 0, 100) / 100.0 : 0.0;

  const effExp = g.exposure + (lut.exposure ?? 0) * lutW;
  const effCon = clamp(g.contrast + (lut.contrast ?? 0) * lutW, -100, 100);
  const effHi = clamp(g.highlights + (lut.highlights ?? 0) * lutW, -100, 100);
  const effSh = clamp(g.shadows + (lut.shadows ?? 0) * lutW, -100, 100);
  const effWh = clamp(g.whites + (lut.whites ?? 0) * lutW, -100, 100);
  const effBl = clamp(g.blacks + (lut.blacks ?? 0) * lutW, -100, 100);

  const lutSat = lut.saturation ?? 100;
  const effSat = clamp((g.saturation / 100.0) * (1.0 + (lutSat / 100.0 - 1.0) * lutW), 0.0, 2.5);

  const temp = g.temperature / 100.0;
  const tint = g.tint / 100.0;
  const rWb = 1.0 + temp * 0.24 + tint * 0.10;
  const gWb = 1.0 - tint * 0.18;
  const bWb = 1.0 - temp * 0.24 + tint * 0.10;

  const rLutGain = 1.0 + ((lut.r_gain ?? 1.0) - 1.0) * lutW;
  const gLutGain = 1.0 + ((lut.g_gain ?? 1.0) - 1.0) * lutW;
  const bLutGain = 1.0 + ((lut.b_gain ?? 1.0) - 1.0) * lutW;

  const rLift = (lut.r_lift ?? 0.0) * lutW;
  const gLift = (lut.g_lift ?? 0.0) * lutW;
  const bLift = (lut.b_lift ?? 0.0) * lutW;

  const steps = 33;
  const rVals: string[] = [];
  const gVals: string[] = [];
  const bVals: string[] = [];

  for (let i = 0; i < steps; i++) {
    const x = i / (steps - 1);
    const baseY = evalToneCurve(x, effExp, effCon, effHi, effSh, effWh, effBl);
    const yr = clamp(baseY * rWb * rLutGain + rLift * (1.0 - baseY), 0, 1);
    const yg = clamp(baseY * gWb * gLutGain + gLift * (1.0 - baseY), 0, 1);
    const yb = clamp(baseY * bWb * bLutGain + bLift * (1.0 - baseY), 0, 1);
    rVals.push(yr.toFixed(4));
    gVals.push(yg.toFixed(4));
    bVals.push(yb.toFixed(4));
  }

  return {
    active: true,
    tableR: rVals.join(" "),
    tableG: gVals.join(" "),
    tableB: bVals.join(" "),
    saturation: effSat,
  };
}

/**
 * Computes Temperature & Tint to neutralize a sampled RGB pixel (White Balance eyedropper).
 */
export function computeWhiteBalanceFromRgb(
  r: number,
  g: number,
  b: number
): { temperature: number; tint: number } {
  const safeR = Math.max(12, r);
  const safeG = Math.max(12, g);
  const safeB = Math.max(12, b);
  const lum = (safeR + safeG + safeB) / 3.0;
  // Positive temp warms (+R/-B), so if sampled pixel is too blue (B > R), warm it up
  const rbDiff = (safeB - safeR) / lum;
  const temp = clamp(Math.round(rbDiff * 140 * 10) / 10, -100, 100);
  // Positive tint adds magenta (-G/+R/+B), so if sampled pixel is too green (G > avg(R,B)), push tint positive
  const gDiff = (safeG - (safeR + safeB) * 0.5) / lum;
  const tint = clamp(Math.round(gDiff * 180 * 10) / 10, -100, 100);
  return { temperature: temp, tint };
}

/**
 * Analyzes an RGBA ImageData frame from the live `<video>` to compute Premiere-style
 * Auto Basic Correction (Exposure, Contrast, Highlights, Shadows, Whites, Blacks, Saturation).
 */
export function computeAutoColorGradeFromImageData(
  data: Uint8ClampedArray,
  current: ColorGradeSettings
): ColorGradeSettings {
  const hist = new Uint32Array(256);
  let total = 0;
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;

  for (let i = 0; i < data.length; i += 16) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const lum = Math.min(255, Math.max(0, Math.round(0.299 * r + 0.587 * g + 0.114 * b)));
    hist[lum]++;
    sumR += r;
    sumG += g;
    sumB += b;
    total++;
  }
  if (total === 0) return current;

  const pct = (p: number) => {
    const target = total * p;
    let acc = 0;
    for (let i = 0; i < 256; i++) {
      acc += hist[i];
      if (acc >= target) return i / 255.0;
    }
    return 1.0;
  };

  const p02 = pct(0.02);
  const p20 = pct(0.2);
  const p50 = pct(0.5);
  const p85 = pct(0.85);
  const p98 = pct(0.98);

  const exposure = clamp(Math.round(((0.46 - p50) * 1.4) * 10) / 10, -1.5, 1.5);
  const dynamicRange = p98 - p02;
  const contrast = clamp(Math.round(((0.82 - dynamicRange) * 75) * 10) / 10, -25, 35);
  const blacks = clamp(Math.round(((0.05 - p02) * 160) * 10) / 10, -35, 25);
  const whites = clamp(Math.round(((0.94 - p98) * 140) * 10) / 10, -25, 35);
  const shadows = clamp(Math.round(((0.22 - p20) * 110) * 10) / 10, -20, 30);
  const highlights = clamp(Math.round(((0.82 - p85) * 110) * 10) / 10, -35, 20);

  const avgR = sumR / total;
  const avgG = sumG / total;
  const avgB = sumB / total;
  const wb = computeWhiteBalanceFromRgb(avgR, avgG, avgB);
  // Gentle 35% auto white balance so natural skin tones aren't over-shifted
  const temperature = clamp(Math.round(wb.temperature * 0.35 * 10) / 10, -25, 25);
  const tint = clamp(Math.round(wb.tint * 0.35 * 10) / 10, -15, 15);

  return {
    ...current,
    enabled: true,
    exposure,
    contrast,
    highlights,
    shadows,
    whites,
    blacks,
    temperature,
    tint,
    saturation: 108.0,
  };
}
