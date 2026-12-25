/**
 * Mirrored Editorial "Flat Poster Text" Layout Solver for Single Images.
 * Matches `backend/services/flat_poster.py` 1:1 so `/captions` preview and
 * FFmpeg `.ass` exports share identical scaling, wrapping, coordinates,
 * tracking, leading, zero shadow/outline/glow, and reveal timing.
 */

import type { BrollPlacement, ExportLayout, FlatPosterConfig } from "../types.ts";
import type { RawCaptionWord } from "./roles.ts";

export const DEFAULT_FLAT_POSTER_TRACKING_EM = -0.035;

export interface FlatPosterWordToken {
  seqIndex: number;
  text: string;
  rawText: string;
  start: number;
  end: number;
}

export interface FlatPosterLine {
  lineIndex: number;
  x: number;
  y: number;
  widthPx: number;
  tokens: FlatPosterWordToken[];
}

export interface FlatPosterBeat {
  id: string;
  brollId: string;
  start: number;
  end: number;
  playResX: number;
  playResY: number;
  fontSizePx: number;
  fspPx: number;
  lineHeight: number;
  lineStepPx: number;
  maxLineWidthPx: number;
  blockLeftX: number;
  assAlign: 4 | 5 | 7;
  placement: FlatPosterConfig["placement"];
  reveal: FlatPosterConfig["reveal"];
  casing: FlatPosterConfig["casing"];
  trackingEm: number;
  textColor: string;
  isShortPunch: boolean;
  lines: FlatPosterLine[];
  words: FlatPosterWordToken[];
}

const NARROW_CHARS = new Set(Array.from("ilI!.,:;'|`"));
const SLIM_CHARS = new Set(Array.from("jtfr-/()[]"));
const WIDE_CHARS = new Set(Array.from("mwMW%&@"));

export function resolveFlatPosterCanvas(layout: ExportLayout | string): [number, number] {
  if (layout === "crop" || layout === "blur" || layout === "card_white" || layout === "card_dark") {
    return [1080, 1920];
  }
  if (layout === "square") {
    return [1080, 1080];
  }
  return [1920, 1080];
}

export function normalizeFlatPosterConfig(
  raw?: Partial<FlatPosterConfig> | null,
  avgLuminance?: number | null
): FlatPosterConfig {
  const lum = typeof avgLuminance === "number" && Number.isFinite(avgLuminance) ? avgLuminance : 0.4;
  const defaultHex = lum > 0.58 ? "#111111" : "#FFFFFF";
  const rawHex = String(raw?.text_color || "").trim();
  const textColor = /^#[0-9A-Fa-f]{6}$/.test(rawHex) ? rawHex.toUpperCase() : defaultHex;

  const rawScale = Number(raw?.scale ?? 1.0);
  const scale = Number.isFinite(rawScale) ? Math.max(0.75, Math.min(1.6, rawScale)) : 1.0;

  const casing = raw?.casing === "as_spoken" || raw?.casing === "upper" ? raw.casing : "lowercase";
  const placement =
    raw?.placement === "upper_left" || raw?.placement === "center" ? raw.placement : "center_block_left";
  const reveal = raw?.reveal === "word_accumulate" ? "word_accumulate" : "instant_block";

  const rawTrack = Number(raw?.tracking_em ?? DEFAULT_FLAT_POSTER_TRACKING_EM);
  const trackingEm = Number.isFinite(rawTrack)
    ? Math.max(-0.1, Math.min(0.1, rawTrack))
    : DEFAULT_FLAT_POSTER_TRACKING_EM;

  return {
    enabled: Boolean(raw?.enabled),
    text_color: textColor,
    scale: Math.round(scale * 1000) / 1000,
    casing,
    placement,
    reveal,
    tracking_em: Math.round(trackingEm * 10000) / 10000,
  };
}

function charAdvanceRatio(ch: string): number {
  if (ch === " ") return 0.27;
  if (NARROW_CHARS.has(ch)) return 0.28;
  if (SLIM_CHARS.has(ch)) return 0.38;
  if (WIDE_CHARS.has(ch)) return 0.8;
  if (ch >= "A" && ch <= "Z") return 0.68;
  return 0.56;
}

export function measureTextWidthPx(
  text: string,
  fontSizePx: number,
  trackingEm: number = DEFAULT_FLAT_POSTER_TRACKING_EM
): number {
  const s = String(text || "");
  if (!s) return 0;
  let adv = 0;
  for (let i = 0; i < s.length; i++) {
    adv += charAdvanceRatio(s[i]);
  }
  const raw = adv * fontSizePx;
  const track = Math.max(0, s.length - 1) * (fontSizePx * trackingEm);
  return Math.max(fontSizePx * 0.25, raw + track);
}

export function applyPosterCasing(text: string, casing: FlatPosterConfig["casing"]): string {
  const s = String(text || "").trim();
  if (casing === "lowercase") return s.toLowerCase();
  if (casing === "upper") return s.toUpperCase();
  return s;
}

function wrapBalancedLines<T extends { dispText: string }>(words: T[], trackingEm: number): T[][] {
  const n = words.length;
  if (n === 0) return [];
  if (n === 1) return [words];

  const texts = words.map((w) => w.dispText);
  const joined = texts.join(" ");

  if (n === 2) {
    if (Math.min(texts[0].length, texts[1].length) <= 2 && joined.length <= 10) {
      return [words];
    }
    return [[words[0]], [words[1]]];
  }

  if (n === 3) {
    if (joined.length <= 14 && texts.every((t) => t.length >= 3)) {
      return [[words[0]], [words[1]], [words[2]]];
    }
    const w01 = measureTextWidthPx(`${texts[0]} ${texts[1]}`, 100, trackingEm);
    const w2 = measureTextWidthPx(texts[2], 100, trackingEm);
    const w0 = measureTextWidthPx(texts[0], 100, trackingEm);
    const w12 = measureTextWidthPx(`${texts[1]} ${texts[2]}`, 100, trackingEm);
    if (Math.abs(w01 - w2) <= Math.abs(w0 - w12) && texts[2].length >= 3) {
      return [[words[0], words[1]], [words[2]]];
    }
    return [[words[0]], [words[1], words[2]]];
  }

  const useThree = joined.length > 24 && n >= 5;
  if (!useThree) {
    let bestSplit = 1;
    let bestDiff = 1e9;
    for (let i = 1; i < n; i++) {
      if (i === n - 1 && texts[n - 1].length <= 2) continue;
      const lw = measureTextWidthPx(texts.slice(0, i).join(" "), 100, trackingEm);
      const rw = measureTextWidthPx(texts.slice(i).join(" "), 100, trackingEm);
      const diff = Math.abs(lw - rw);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestSplit = i;
      }
    }
    return [words.slice(0, bestSplit), words.slice(bestSplit)];
  }

  let bestI = 1;
  let bestJ = 2;
  let bestScore = 1e9;
  for (let i = 1; i < n - 1; i++) {
    for (let j = i + 1; j < n; j++) {
      if (j === n - 1 && texts[n - 1].length <= 2) continue;
      const w1 = measureTextWidthPx(texts.slice(0, i).join(" "), 100, trackingEm);
      const w2 = measureTextWidthPx(texts.slice(i, j).join(" "), 100, trackingEm);
      const w3 = measureTextWidthPx(texts.slice(j).join(" "), 100, trackingEm);
      const spread = Math.max(w1, w2, w3) - Math.min(w1, w2, w3);
      if (spread < bestScore) {
        bestScore = spread;
        bestI = i;
        bestJ = j;
      }
    }
  }
  return [words.slice(0, bestI), words.slice(bestI, bestJ), words.slice(bestJ)];
}

export function getFlatPosterWindows(
  placements?: BrollPlacement[]
): Array<{ start: number; end: number; placement: BrollPlacement }> {
  const out: Array<{ start: number; end: number; placement: BrollPlacement }> = [];
  for (const br of placements || []) {
    if (!br || br.media_type !== "image" || !br.flat_poster?.enabled) continue;
    const ts = Number(br.timeline_start ?? 0);
    const te = Number(br.timeline_end ?? ts);
    if (te - ts >= 0.2) {
      out.push({ start: ts, end: te, placement: br });
    }
  }
  return out;
}

export function isTimeInFlatPosterWindow(timeSec: number, placements?: BrollPlacement[]): boolean {
  return getFlatPosterWindows(placements).some((w) => timeSec >= w.start - 0.02 && timeSec <= w.end + 0.02);
}

export function buildFlatPosterBeats(params: {
  words: RawCaptionWord[];
  duration: number;
  layout: ExportLayout | string;
  brollPlacements?: BrollPlacement[];
}): FlatPosterBeat[] {
  const windows = getFlatPosterWindows(params.brollPlacements);
  if (!windows.length || !params.words?.length) return [];

  const [canvasW, canvasH] = resolveFlatPosterCanvas(params.layout);
  const beatsOut: FlatPosterBeat[] = [];

  windows.forEach((win, brIdx) => {
    const br = win.placement;
    const cfg = normalizeFlatPosterConfig(br.flat_poster, br.avg_luminance);

    interface WinWord {
      rawText: string;
      dispText: string;
      start: number;
      end: number;
    }

    const winWords: WinWord[] = [];
    for (const w of params.words) {
      const rawTxt = String(w.word || "").trim();
      if (!rawTxt) continue;
      const ws = Math.max(0, Number(w.start ?? 0));
      const we = Math.max(ws + 0.04, Number(w.end ?? ws + 0.2));
      const mid = (ws + we) * 0.5;
      if (mid >= win.start - 0.02 && mid <= win.end + 0.02) {
        winWords.push({
          rawText: rawTxt,
          dispText: applyPosterCasing(rawTxt, cfg.casing),
          start: Math.round(Math.max(win.start, ws) * 1000) / 1000,
          end: Math.round(Math.min(win.end, we) * 1000) / 1000,
        });
      }
    }
    if (!winWords.length) return;

    const groups: WinWord[][] = [];
    let cur: WinWord[] = [];
    let curChars = 0;

    for (const w of winWords) {
      const tLen = w.dispText.length + (cur.length ? 1 : 0);
      const prev = cur[cur.length - 1];
      const prevPunct = Boolean(prev && /[.!?,;:]$/.test(prev.rawText));
      const pauseGap = prev ? w.start - prev.end : 0;
      const span = cur.length ? w.end - cur[0].start : 0;

      if (
        cur.length &&
        ((prevPunct && cur.length >= 2) ||
          pauseGap >= 0.28 ||
          cur.length >= 7 ||
          span > 2.6 ||
          (curChars + tLen > 38 && cur.length >= 2))
      ) {
        groups.push(cur);
        cur = [w];
        curChars = w.dispText.length;
      } else {
        cur.push(w);
        curChars += tLen;
      }
    }
    if (cur.length) groups.push(cur);

    if (
      groups.length >= 2 &&
      groups[groups.length - 1].length === 1 &&
      groups[groups.length - 2].length <= 5 &&
      groups[groups.length - 1][0].dispText.length <= 4
    ) {
      const orphan = groups.pop()![0];
      groups[groups.length - 1].push(orphan);
    }

    groups.forEach((grp, gIdx) => {
      const bStart = Math.max(win.start, grp[0].start);
      const nextBStart = gIdx + 1 < groups.length ? groups[gIdx + 1][0].start : win.end;
      const bEnd = Math.min(win.end, params.duration, Math.max(bStart + 0.25, nextBStart));
      if (bEnd <= bStart) return;

      const wrapped = wrapBalancedLines(grp, cfg.tracking_em);
      if (!wrapped.length) return;

      const totalChars = grp.reduce((acc, w) => acc + w.dispText.length, 0) + Math.max(0, grp.length - 1);
      const isShortPunch = grp.length <= 3 && totalChars <= 16;
      const lineHeight = wrapped.length >= 3 || isShortPunch ? 0.96 : 1.04;
      const targetWidthFrac = isShortPunch ? 0.79 : 0.62;

      const unitWidths = wrapped.map((ln) =>
        measureTextWidthPx(ln.map((t) => t.dispText).join(" "), 100, cfg.tracking_em)
      );
      const unitMaxW = unitWidths.length ? Math.max(...unitWidths) : 100;

      const rawFontSize = ((canvasW * targetWidthFrac) / Math.max(1, unitMaxW)) * 100;
      const candFont = rawFontSize * cfg.scale;

      const maxBoxW = canvasW * 0.84;
      const maxBoxH = canvasH * 0.78;
      const maxFontByW = (maxBoxW / Math.max(1, unitMaxW)) * 100;
      const maxFontByH = maxBoxH / Math.max(1, wrapped.length * lineHeight);
      const absMaxFont = canvasW * 0.16;

      const fontSizePx = Math.round(Math.max(32, Math.min(candFont, maxFontByW, maxFontByH, absMaxFont)) * 10) / 10;
      const fspPx = Math.round(fontSizePx * cfg.tracking_em * 100) / 100;
      const lineStepPx = Math.round(fontSizePx * lineHeight);

      const lineWidths = wrapped.map((ln) =>
        measureTextWidthPx(ln.map((t) => t.dispText).join(" "), fontSizePx, cfg.tracking_em)
      );
      const maxLineW = lineWidths.length ? Math.max(...lineWidths) : 0;
      const totalBlockH = wrapped.length * lineStepPx;

      let assAlign: 4 | 5 | 7 = 4;
      let blockX = 0;
      let lineYs: number[] = [];

      if (cfg.placement === "upper_left") {
        assAlign = 7;
        blockX = Math.round(canvasW * 0.08);
        const topY = Math.round(canvasH * 0.11);
        lineYs = wrapped.map((_, i) => Math.round(topY + i * lineStepPx));
      } else if (cfg.placement === "center") {
        assAlign = 5;
        blockX = Math.round(canvasW * 0.5);
        const anchorY = canvasH * 0.49;
        lineYs = wrapped.map((_, i) => Math.round(anchorY - totalBlockH / 2 + (i + 0.5) * lineStepPx));
      } else {
        assAlign = 4;
        blockX = Math.round((canvasW - maxLineW) / 2);
        const anchorY = canvasH * 0.49;
        lineYs = wrapped.map((_, i) => Math.round(anchorY - totalBlockH / 2 + (i + 0.5) * lineStepPx));
      }

      const linesPayload: FlatPosterLine[] = [];
      const flatWords: FlatPosterWordToken[] = [];
      wrapped.forEach((ln, lineIdx) => {
        const tokensPayload: FlatPosterWordToken[] = ln.map((tok) => {
          const item: FlatPosterWordToken = {
            seqIndex: flatWords.length,
            text: tok.dispText,
            rawText: tok.rawText,
            start: tok.start,
            end: tok.end,
          };
          flatWords.push(item);
          return item;
        });
        linesPayload.push({
          lineIndex: lineIdx,
          x: blockX,
          y: lineYs[lineIdx],
          widthPx: Math.round(lineWidths[lineIdx] * 10) / 10,
          tokens: tokensPayload,
        });
      });

      beatsOut.push({
        id: `fp_${brIdx}_${gIdx}`,
        brollId: br.id || `br_${brIdx}`,
        start: Math.round(bStart * 1000) / 1000,
        end: Math.round(bEnd * 1000) / 1000,
        playResX: canvasW,
        playResY: canvasH,
        fontSizePx,
        fspPx,
        lineHeight,
        lineStepPx,
        maxLineWidthPx: Math.round(maxLineW * 10) / 10,
        blockLeftX: blockX,
        assAlign,
        placement: cfg.placement,
        reveal: cfg.reveal,
        casing: cfg.casing,
        trackingEm: cfg.tracking_em,
        textColor: cfg.text_color,
        isShortPunch,
        lines: linesPayload,
        words: flatWords,
      });
    });
  });

  return beatsOut;
}
