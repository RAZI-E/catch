/**
 * Shared Reference-Locked Editorial Poster Layout Solver ("posterLayout").
 * Mirrors `backend/services/poster_layout.py` 1:1 so `/captions` live preview and
 * FFmpeg `libass` exports render identical Inter-Black staircase typography,
 * flush-left editorial rail (`x = 4.5% W`), vertical centering (`48% H` clamped
 * to `[10% H, 90% H]`), and collision-safe tight leading.
 */

import type { BrollPlacement, ExportLayout, FlatPosterConfig, PosterCard } from "@/lib/types";

export const POSTER_FONT_FAMILY = "Inter Black";
export const POSTER_TRACKING_EM = -0.04;
export const POSTER_FLUSH_LEFT_FRAC = 0.045;
export const POSTER_CENTER_Y_FRAC = 0.48;
export const POSTER_TOP_CLAMP_FRAC = 0.10;
export const POSTER_BOTTOM_CLAMP_FRAC = 0.90;

export const LIBASS_FONT_SCALE = 1.43017578125;
export const LIBASS_AN4_BASELINE_OFFSET = 0.39306640625;
export const INTER_BLACK_ASCENT_EM = 0.765;
export const INTER_BLACK_XHEIGHT_EM = 0.560;
export const INTER_BLACK_DESCENT_EM = 0.242;
export const INTER_BLACK_BASE_OVERSHOOT_EM = 0.018;

// Exact ASCII 32..126 hmtx advance widths / UPM from `Inter-Black.ttf`
export const INTER_BLACK_ADVANCES: Record<string, number> = {
  " ": 0.1992, "!": 0.3809, "\"": 0.6245, "#": 0.6621, "$": 0.6660, "%": 1.0439,
  "&": 0.6953, "'": 0.3721, "(": 0.3877, ")": 0.3877, "*": 0.6084, "+": 0.6934,
  ",": 0.3730, "-": 0.4746, ".": 0.3730, "/": 0.4121, "0": 0.7109, "1": 0.4521,
  "2": 0.6465, "3": 0.6689, "4": 0.7021, "5": 0.6465, "6": 0.6748, "7": 0.5947,
  "8": 0.6787, "9": 0.6748, ":": 0.3730, ";": 0.3779, "<": 0.6934, "=": 0.6934,
  ">": 0.6934, "?": 0.6006, "@": 1.0586, "A": 0.7949, "B": 0.6680, "C": 0.7476,
  "D": 0.7227, "E": 0.6128, "F": 0.5840, "G": 0.7544, "H": 0.7500, "I": 0.2910,
  "J": 0.5957, "K": 0.7593, "L": 0.5654, "M": 0.9561, "N": 0.7695, "O": 0.7754,
  "P": 0.6562, "Q": 0.7871, "R": 0.6680, "S": 0.6660, "T": 0.6865, "U": 0.7217,
  "V": 0.7949, "W": 1.0820, "X": 0.7861, "Y": 0.7754, "Z": 0.6943, "[": 0.3877,
  "\\": 0.4121, "]": 0.3877, "^": 0.5000, "_": 0.4932, "`": 0.4014, "a": 0.5967,
  "b": 0.6455, "c": 0.6030, "d": 0.6455, "e": 0.6064, "f": 0.4219, "g": 0.6475,
  "h": 0.6494, "i": 0.2959, "j": 0.2959, "k": 0.6064, "l": 0.2959, "m": 0.9434,
  "n": 0.6494, "o": 0.6250, "p": 0.6455, "q": 0.6455, "r": 0.4336, "s": 0.5879,
  "t": 0.3994, "u": 0.6494, "v": 0.6318, "w": 0.8770, "x": 0.6094, "y": 0.6357,
  "z": 0.5898, "{": 0.5054, "|": 0.4053, "}": 0.5054, "~": 0.6934,
};

const DESCENDER_RE = /[gjpqyQ,;()[\]]/;
const ASCENDER_RE = /[bdfhijklt!?"'()[\]A-Z0-9]/;

export interface PosterToken {
  id: number;
  seqIndex: number;
  text: string;
  rawText: string;
  start: number;
  end: number;
}

export interface PosterLine {
  lineIndex: number;
  text: string;
  x: number;
  baselineY: number;
  assPosY: number;
  widthPx: number;
  tokens: PosterToken[];
}

export interface PosterBBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface PosterCardLayout {
  id: string;
  brollId: string;
  start: number;
  end: number;
  playResX: number;
  playResY: number;
  fontFamily: string;
  cssFontSizePx: number;
  assFontSizePx: number;
  fspPx: number;
  leadingRatio: number;
  lineStepPx: number;
  maxLineWidthPx: number;
  blockLeftX: number;
  assAlign: 4 | 5 | 7;
  placement: "center_block_left" | "upper_left" | "center";
  reveal: "instant_block" | "word_accumulate";
  casing: "lowercase" | "as_spoken" | "upper";
  trackingEm: number;
  textColor: string;
  ascentEm: number;
  descentEm: number;
  bbox: PosterBBox;
  lines: PosterLine[];
  words: PosterToken[];
}

function roundTo(val: number, decimals: number): number {
  const f = 10 ** decimals;
  return Math.round(val * f) / f;
}

export function resolvePosterCanvas(layout: ExportLayout | string): { playResX: number; playResY: number } {
  if (layout === "crop" || layout === "blur" || layout === "card_white" || layout === "card_dark") {
    return { playResX: 1080, playResY: 1920 };
  }
  if (layout === "square") {
    return { playResX: 1080, playResY: 1080 };
  }
  return { playResX: 1920, playResY: 1080 };
}

export function applyPosterCasing(text: string, casing: "lowercase" | "as_spoken" | "upper"): string {
  const s = String(text || "").trim();
  if (casing === "lowercase") return s.toLowerCase();
  if (casing === "upper") return s.toUpperCase();
  return s;
}

export function normalizePosterConfig(
  raw?: Partial<FlatPosterConfig> | null,
  avgLuminance?: number | null
): FlatPosterConfig {
  const lum = typeof avgLuminance === "number" && Number.isFinite(avgLuminance) ? avgLuminance : 0.4;
  const defaultHex = lum > 0.58 ? "#111111" : "#FFFFFF";
  const rawHex = String(raw?.text_color || "").trim();
  const textColor = /^#[0-9A-Fa-f]{6}$/.test(rawHex) ? rawHex.toUpperCase() : defaultHex;

  const rawScale = Number(raw?.scale ?? 1.0);
  const scale = Number.isFinite(rawScale) ? roundTo(Math.max(0.75, Math.min(1.6, rawScale)), 3) : 1.0;

  const casingRaw = String(raw?.casing || "lowercase").toLowerCase();
  const casing = casingRaw === "as_spoken" || casingRaw === "upper" ? casingRaw : "lowercase";

  const placeRaw = String(raw?.placement || "center_block_left").toLowerCase();
  const placement = placeRaw === "upper_left" || placeRaw === "center" ? placeRaw : "center_block_left";

  const revRaw = String(raw?.reveal || "instant_block").toLowerCase();
  const reveal = revRaw === "word_accumulate" ? "word_accumulate" : "instant_block";

  const rawTrk = Number(raw?.tracking_em ?? POSTER_TRACKING_EM);
  const trackingEm = Number.isFinite(rawTrk)
    ? roundTo(Math.max(-0.08, Math.min(0.06, rawTrk)), 4)
    : POSTER_TRACKING_EM;

  return {
    enabled: Boolean(raw?.enabled),
    text_color: textColor,
    scale,
    casing,
    placement,
    reveal,
    tracking_em: trackingEm,
  };
}

function charAdvance(ch: string): number {
  if (ch in INTER_BLACK_ADVANCES) return INTER_BLACK_ADVANCES[ch];
  if (ch >= "A" && ch <= "Z") return 0.72;
  return 0.62;
}

export function measurePosterLineWidthPx(
  text: string,
  cssFontPx: number,
  trackingEm: number = POSTER_TRACKING_EM
): number {
  const s = String(text || "");
  if (!s) return 0;
  let advSum = 0;
  for (let i = 0; i < s.length; i += 1) {
    advSum += charAdvance(s[i]);
  }
  const track = Math.max(0, s.length - 1) * trackingEm;
  return Math.max(cssFontPx * 0.25, (advSum + track) * cssFontPx);
}

function lineGlyphXSpans(
  text: string,
  cssFontPx: number,
  trackingEm: number
): Array<{ ch: string; x0: number; x1: number }> {
  const spans: Array<{ ch: string; x0: number; x1: number }> = [];
  let curX = 0;
  const stepTrack = cssFontPx * trackingEm;
  for (let idx = 0; idx < text.length; idx += 1) {
    const ch = text[idx];
    const w = charAdvance(ch) * cssFontPx;
    spans.push({ ch, x0: curX, x1: curX + Math.max(0.1, w) });
    curX += w + (idx < text.length - 1 ? stepTrack : 0);
  }
  return spans;
}

export function computeCollisionSafeLeadingRatio(
  lines: string[],
  trackingEm: number = POSTER_TRACKING_EM
): { uniformRatio: number; gapRatios: number[] } {
  if (lines.length <= 1) {
    return { uniformRatio: 0.90, gapRatios: [] };
  }

  const baseRatio = 0.88;
  const minGapEm = 0.038;
  const gapRatios: number[] = [];

  for (let i = 0; i < lines.length - 1; i += 1) {
    const descPresent = DESCENDER_RE.test(lines[i]);
    const ascPresent = ASCENDER_RE.test(lines[i + 1]);

    let req: number;
    if (descPresent && ascPresent) {
      req = INTER_BLACK_DESCENT_EM + INTER_BLACK_ASCENT_EM + minGapEm;
    } else if (descPresent) {
      req = INTER_BLACK_DESCENT_EM + INTER_BLACK_XHEIGHT_EM + minGapEm;
    } else if (ascPresent) {
      req = INTER_BLACK_BASE_OVERSHOOT_EM + INTER_BLACK_ASCENT_EM + minGapEm;
    } else {
      req = INTER_BLACK_BASE_OVERSHOOT_EM + INTER_BLACK_XHEIGHT_EM + minGapEm;
    }

    gapRatios.push(roundTo(Math.max(baseRatio, req), 4));
  }

  const uniform = roundTo(gapRatios.length > 0 ? Math.max(...gapRatios) : baseRatio, 4);
  return { uniformRatio: uniform, gapRatios };
}

interface InternalToken {
  id: number;
  rawText: string;
  dispText: string;
  start: number;
  end: number;
}

export function splitWordsIntoStaircaseLines(
  tokens: InternalToken[],
  trackingEm: number = POSTER_TRACKING_EM
): InternalToken[][] {
  const n = tokens.length;
  if (n === 0) return [];
  if (n === 1) return [tokens];
  if (n === 2) {
    const w0 = measurePosterLineWidthPx(tokens[0].dispText, 100.0, trackingEm);
    const w1 = measurePosterLineWidthPx(tokens[1].dispText, 100.0, trackingEm);
    return w0 >= w1 * 0.72 ? [[tokens[0]], [tokens[1]]] : [tokens];
  }

  const lw = (a: number, b: number) =>
    measurePosterLineWidthPx(
      tokens.slice(a, b).map((t) => t.dispText).join(" "),
      100.0,
      trackingEm
    );

  let bestLines: InternalToken[][] | null = null;
  let bestScore = -1e9;

  for (let i = 1; i < n - 1; i += 1) {
    const w1 = lw(0, i);
    if (w1 > 820.0) continue;
    for (let j = i + 1; j < n; j += 1) {
      const w2 = lw(i, j);
      const w3 = lw(j, n);
      if (w2 > 820.0 || w3 > 820.0) continue;
      let stairBonus = 0;
      if (w1 >= w2 * 0.96 && w2 >= w3 * 1.05) stairBonus += 60.0;
      if (w1 > w2 && w2 > w3) stairBonus += 45.0;
      if (n - j <= 2) stairBonus += 25.0;
      if (i === 1 && tokens[0].dispText.length <= 2 && n >= 4) stairBonus -= 40.0;
      const maxW = Math.max(w1, w2, w3);
      const compactness = -0.05 * maxW - 0.1 * Math.abs(w1 - w2 * 1.25);
      const score = stairBonus + compactness;
      if (score > bestScore) {
        bestScore = score;
        bestLines = [tokens.slice(0, i), tokens.slice(i, j), tokens.slice(j, n)];
      }
    }
  }

  for (let i = 1; i < n; i += 1) {
    const w1 = lw(0, i);
    const w2 = lw(i, n);
    if (w1 > 860.0 || w2 > 860.0) continue;
    const score = 20.0 - 0.06 * Math.max(w1, w2) + (w1 >= w2 ? 22.0 : 0.0);
    if (n <= 4 && score > bestScore && w1 > 0 && w2 > 0 && bestLines === null) {
      bestScore = score;
      bestLines = [tokens.slice(0, i), tokens.slice(i, n)];
    }
  }

  return bestLines || [tokens];
}

export function buildDeterministicPosterCards(
  wordsInWindow: Array<{ id?: number; word?: string; text?: string; start: number; end: number }>,
  winStart: number,
  winEnd: number,
  casing: "lowercase" | "as_spoken" | "upper" = "lowercase",
  trackingEm: number = POSTER_TRACKING_EM,
  placementId: string = "br_poster"
): Array<PosterCard & { _tokensByLine?: InternalToken[][] }> {
  if (!wordsInWindow.length) return [];

  const tokens: InternalToken[] = [];
  wordsInWindow.forEach((w, idx) => {
    const rawTxt = String(w.word || w.text || "").trim();
    if (!rawTxt) return;
    const wid = typeof w.id === "number" ? w.id : idx;
    tokens.push({
      id: wid,
      rawText: rawTxt,
      dispText: applyPosterCasing(rawTxt, casing),
      start: Number(w.start ?? winStart),
      end: Number(w.end ?? winEnd),
    });
  });

  if (!tokens.length) return [];

  const totalSpan = Math.max(0.2, tokens[tokens.length - 1].end - tokens[0].start);
  const groups: InternalToken[][] = [];
  if (tokens.length <= 6 && totalSpan <= 3.0) {
    groups.push(tokens);
  } else {
    let cur: InternalToken[] = [];
    for (const tok of tokens) {
      const prev = cur.length ? cur[cur.length - 1] : null;
      const pause = prev ? tok.start - prev.end : 0;
      const span = cur.length ? tok.end - cur[0].start : 0;
      const prevPunct = Boolean(prev && /[.!?,;:]$/.test(prev.rawText));
      if (
        cur.length > 0 &&
        (pause > 0.35 || (prevPunct && cur.length >= 2) || cur.length >= 5 || span > 2.6)
      ) {
        groups.push(cur);
        cur = [tok];
      } else {
        cur.push(tok);
      }
    }
    if (cur.length) groups.push(cur);
    if (groups.length >= 2 && groups[groups.length - 1].length === 1 && groups[groups.length - 2].length <= 4) {
      groups[groups.length - 2].push(groups[groups.length - 1][0]);
      groups.pop();
    }
  }

  return groups.map((grp, gIdx) => {
    const cStart = Math.max(winStart, grp[0].start);
    const nextStart = gIdx + 1 < groups.length ? groups[gIdx + 1][0].start : winEnd;
    const cEnd = Math.min(winEnd, Math.max(cStart + 0.22, nextStart));
    const wrapped = splitWordsIntoStaircaseLines(grp, trackingEm);
    return {
      id: `pc_${placementId}_${gIdx + 1}`,
      start: roundTo(cStart, 3),
      end: roundTo(cEnd, 3),
      word_ids: grp.map((t) => t.id),
      lines: wrapped.map((ln) => ln.map((t) => t.dispText).join(" ")),
      line_word_ids: wrapped.map((ln) => ln.map((t) => t.id)),
      reason: "Deterministic staircase beat split",
      _tokensByLine: wrapped,
    };
  });
}

export function solvePosterCardLayout(
  card: PosterCard & { brollId?: string; _tokensByLine?: InternalToken[][] },
  wordsLookup: Map<number, { id: number; word: string; start: number; end: number }>,
  canvasW: number,
  canvasH: number,
  config: FlatPosterConfig
): PosterCardLayout | null {
  const trackingEm = Number(config.tracking_em ?? POSTER_TRACKING_EM);
  const userScale = Number(config.scale ?? 1.0);
  const casing = config.casing || "lowercase";
  const placement = config.placement || "center_block_left";
  const reveal = config.reveal || "instant_block";
  const textColor = config.text_color || "#FFFFFF";

  const rawLines: string[] = [];
  const lineTokens: InternalToken[][] = [];

  if (card._tokensByLine && card._tokensByLine.length > 0) {
    for (const ln of card._tokensByLine) {
      const toks: InternalToken[] = ln.map((t) => ({
        id: Number(t.id),
        rawText: String(t.rawText),
        dispText: applyPosterCasing(String(t.rawText), casing),
        start: Number(t.start),
        end: Number(t.end),
      }));
      if (toks.length) {
        lineTokens.push(toks);
        rawLines.push(toks.map((t) => t.dispText).join(" "));
      }
    }
  } else if (Array.isArray(card.line_word_ids) && card.line_word_ids.length > 0) {
    for (const idRow of card.line_word_ids) {
      const toks: InternalToken[] = [];
      for (const wid of idRow) {
        const w = wordsLookup.get(Number(wid));
        if (w) {
          toks.push({
            id: Number(wid),
            rawText: String(w.word),
            dispText: applyPosterCasing(String(w.word), casing),
            start: Number(w.start ?? card.start),
            end: Number(w.end ?? card.end),
          });
        }
      }
      if (toks.length) {
        lineTokens.push(toks);
        rawLines.push(toks.map((t) => t.dispText).join(" "));
      }
    }
  }
  if (!rawLines.length) {
    (card.lines || []).forEach((lineStr, lIdx) => {
      const disp = applyPosterCasing(String(lineStr), casing);
      if (disp) {
        rawLines.push(disp);
        lineTokens.push([
          {
            id: lIdx,
            rawText: String(lineStr),
            dispText: disp,
            start: Number(card.start),
            end: Number(card.end),
          },
        ]);
      }
    });
  }

  if (!rawLines.length) return null;

  const unitWidths = rawLines.map((ln) => measurePosterLineWidthPx(ln, 100.0, trackingEm));
  const unitMaxW = unitWidths.length ? Math.max(...unitWidths) : 100.0;
  const maxChars = Math.max(...rawLines.map((ln) => ln.length));

  const blockLeftX = Math.round(canvasW * POSTER_FLUSH_LEFT_FRAC);
  const rightMargin = Math.round(canvasW * 0.055);
  const maxAllowedW = Math.max(200.0, canvasW - blockLeftX - rightMargin);

  const targetFrac = maxChars <= 10 ? 0.78 : maxChars <= 16 ? 0.72 : 0.84;
  const rawCssFs = ((canvasW * targetFrac) / Math.max(1.0, unitMaxW)) * 100.0;
  const candCssFs = rawCssFs * userScale;

  const { uniformRatio: leadingRatio } = computeCollisionSafeLeadingRatio(rawLines, trackingEm);
  const maxFontByW = (maxAllowedW / Math.max(1.0, unitMaxW)) * 100.0;
  const maxBoxH = canvasH * (POSTER_BOTTOM_CLAMP_FRAC - POSTER_TOP_CLAMP_FRAC);
  const inkSpanEm =
    INTER_BLACK_ASCENT_EM + Math.max(0, rawLines.length - 1) * leadingRatio + INTER_BLACK_DESCENT_EM;
  const maxFontByH = maxBoxH / Math.max(1.0, inkSpanEm);
  const absMaxCssFs = canvasW * 0.215;

  const cssFontPx = roundTo(
    Math.max(32.0, Math.min(candCssFs, maxFontByW, maxFontByH, absMaxCssFs)),
    2
  );
  const assFontPx = Math.round(cssFontPx * LIBASS_FONT_SCALE);
  const fspPx = roundTo(cssFontPx * trackingEm, 2);
  const lineStepPx = roundTo(cssFontPx * leadingRatio, 2);

  const lineWidths = rawLines.map((ln) => measurePosterLineWidthPx(ln, cssFontPx, trackingEm));
  const maxLineW = lineWidths.length ? Math.max(...lineWidths) : 0.0;

  const topAboveB0 = INTER_BLACK_ASCENT_EM * cssFontPx;
  const botBelowLast =
    (DESCENDER_RE.test(rawLines[rawLines.length - 1])
      ? INTER_BLACK_DESCENT_EM
      : INTER_BLACK_BASE_OVERSHOOT_EM) * cssFontPx;
  const totalInkH = topAboveB0 + Math.max(0, rawLines.length - 1) * lineStepPx + botBelowLast;

  let assAlign: 4 | 5 | 7;
  let blockX: number;
  let blockTopInk: number;
  let b0: number;

  if (placement === "upper_left") {
    assAlign = 4;
    blockX = Math.round(canvasW * 0.055);
    blockTopInk = Math.max(canvasH * POSTER_TOP_CLAMP_FRAC, canvasH * 0.12);
    b0 = blockTopInk + topAboveB0;
  } else {
    if (placement === "center") {
      assAlign = 5;
      blockX = Math.round(canvasW * 0.50);
    } else {
      assAlign = 4;
      blockX = blockLeftX;
    }
    const targetMidY = canvasH * POSTER_CENTER_Y_FRAC;
    const rawTop = targetMidY - totalInkH / 2.0;
    const minTop = canvasH * POSTER_TOP_CLAMP_FRAC;
    const maxTop = canvasH * POSTER_BOTTOM_CLAMP_FRAC - totalInkH;
    blockTopInk = Math.max(minTop, Math.min(maxTop, rawTop));
    b0 = blockTopInk + topAboveB0;
  }

  const linesOut: PosterLine[] = [];
  const flatWords: PosterToken[] = [];

  for (let li = 0; li < rawLines.length; li += 1) {
    const baselineY = b0 + li * lineStepPx;
    const assPosY = Math.round(baselineY - LIBASS_AN4_BASELINE_OFFSET * cssFontPx);
    const tokensPayload: PosterToken[] = [];
    for (const tok of lineTokens[li]) {
      const seqIdx = flatWords.length;
      const item: PosterToken = {
        id: tok.id,
        seqIndex: seqIdx,
        text: tok.dispText,
        rawText: tok.rawText,
        start: roundTo(tok.start, 3),
        end: roundTo(tok.end, 3),
      };
      tokensPayload.push(item);
      flatWords.push(item);
    }

    linesOut.push({
      lineIndex: li,
      text: rawLines[li],
      x: blockX,
      baselineY: roundTo(baselineY, 2),
      assPosY,
      widthPx: roundTo(lineWidths[li], 2),
      tokens: tokensPayload,
    });
  }

  const bboxLeft = assAlign === 5 ? blockX - maxLineW / 2.0 : blockX;
  return {
    id: card.id || "pc_1",
    brollId: card.brollId || "",
    start: roundTo(card.start, 3),
    end: roundTo(card.end, 3),
    playResX: canvasW,
    playResY: canvasH,
    fontFamily: POSTER_FONT_FAMILY,
    cssFontSizePx: cssFontPx,
    assFontSizePx: assFontPx,
    fspPx,
    leadingRatio,
    lineStepPx,
    maxLineWidthPx: roundTo(maxLineW, 2),
    blockLeftX: blockX,
    assAlign,
    placement,
    reveal,
    casing,
    trackingEm,
    textColor,
    ascentEm: INTER_BLACK_ASCENT_EM,
    descentEm: INTER_BLACK_DESCENT_EM,
    bbox: {
      left: roundTo(bboxLeft, 2),
      top: roundTo(blockTopInk, 2),
      right: roundTo(bboxLeft + maxLineW, 2),
      bottom: roundTo(blockTopInk + totalInkH, 2),
      width: roundTo(maxLineW, 2),
      height: roundTo(totalInkH, 2),
    },
    lines: linesOut,
    words: flatWords,
  };
}

export function buildPosterCardsForBroll(params: {
  words: Array<{ id?: number; word?: string; text?: string; start: number; end: number }>;
  duration: number;
  layout: ExportLayout | string;
  brollPlacements?: BrollPlacement[];
  syncOffsetMs?: number;
}): PosterCardLayout[] {
  const { words, duration, layout, brollPlacements, syncOffsetMs = 0 } = params;
  if (!words?.length || !brollPlacements?.length) return [];

  const { playResX: canvasW, playResY: canvasH } = resolvePosterCanvas(layout);
  const syncShift = (syncOffsetMs || 0) / 1000.0;

  const normWords: Array<{ id: number; word: string; start: number; end: number }> = [];
  const wordsLookup = new Map<number, { id: number; word: string; start: number; end: number }>();

  words.forEach((w, idx) => {
    const txt = String(w.word || w.text || "").trim();
    if (!txt) return;
    const wid = typeof w.id === "number" ? w.id : idx;
    const item = {
      id: wid,
      word: txt,
      start: Math.max(0, Number(w.start ?? 0) + syncShift),
      end: Math.max(0.02, Number(w.end ?? 0) + syncShift),
    };
    normWords.push(item);
    wordsLookup.set(wid, item);
  });

  const out: PosterCardLayout[] = [];
  brollPlacements.forEach((br, brIdx) => {
    if (br.media_type !== "image" || !br.flat_poster?.enabled) return;
    const cfg = normalizePosterConfig(br.flat_poster, br.avg_luminance);
    const winStart = Math.max(0, Number(br.timeline_start ?? 0));
    const winEnd = Math.min(duration, Number(br.timeline_end ?? 0));
    if (winEnd <= winStart + 0.08) return;

    const winWords = normWords.filter((w) => {
      const mid = 0.5 * (w.start + w.end);
      return mid >= winStart - 0.03 && mid <= winEnd + 0.05;
    });
    if (!winWords.length) return;

    const rawCards = br.poster_plan?.cards;
    const cards: Array<PosterCard & { _tokensByLine?: InternalToken[][] }> =
      Array.isArray(rawCards) && rawCards.length > 0
        ? rawCards
        : buildDeterministicPosterCards(
            winWords,
            winStart,
            winEnd,
            cfg.casing,
            cfg.tracking_em,
            br.id || `br_${brIdx}`
          );

    for (const card of cards) {
      const solved = solvePosterCardLayout(
        { ...card, brollId: br.id || `br_${brIdx}` },
        wordsLookup,
        canvasW,
        canvasH,
        cfg
      );
      if (solved) out.push(solved);
    }
  });

  return out;
}
