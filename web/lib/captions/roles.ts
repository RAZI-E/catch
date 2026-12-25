/**
 * Mirrored Smart Word-Role Tagger & Shared Caption Event Planner.
 * Shares exact logic and schema with backend/services/caption_roles.py so live
 * preview in /captions matches burned-in FFmpeg libass exports 1:1.
 */

import type { BrollPlacement, EditSegment, ExportLayout, Segment, Word, ZoomBeat } from "../types.ts";
import { isTimeInFlatPosterWindow } from "./flatPoster.ts";

export type WordRole = "base" | "accent" | "hero" | "serif" | "script";
export type WordOverrideRole = "base" | "accent" | "hero";

export interface WordPositionOverride {
  xPct: number;
  yPct: number;
  groupId?: string;
}
export type ViralTemplateId =
  | "kinetic_lime"
  | "cinematic_depth"
  | "editorial_minimal"
  | "swiss_impact"
  | "metal_slam_script"
  | "soft_glow"
  | "neon_caps_script"
  | "italic_ice_caps"
  | "jumping_box"
  | "bouncy_word"
  | "yellow_highlighter"
  | "underline_sweep"
  | "chat_bubble"
  | "tri_color_pop"
  | "gold_serif_halo"
  | "ghost_stack";

export interface RawCaptionWord {
  word: string;
  start: number;
  end: number;
  sourceStart?: number;
  key?: string;
}

export interface WordToken {
  key: string;
  text: string;
  rawText: string;
  start: number;
  end: number;
  sourceStart: number;
  role: WordRole;
  lineIndex: number;
  fontFamily: string;
  italic: boolean;
  weight: number;
  fontSizeMult: number;
  color: string;
}

export interface CaptionMotion {
  fadeInMs: number;
  fadeOutMs: number;
  moveYOffsetPx?: number;
  blurStart?: number;
  blurMs?: number;
  popScaleStartPct?: number;
  popMs?: number;
  progressiveReveal?: boolean;
}

export interface CaptionEvent {
  id: string;
  start: number;
  end: number;
  templateId: ViralTemplateId;
  variant:
    | "kinetic_cluster"
    | "cinematic_hero"
    | "cinematic_lower"
    | "editorial_stack"
    | "swiss_hero"
    | "swiss_staggered";
  zone: "center" | "upper_left" | "middle_right" | "lower_center" | "lower_third";
  align: "center" | "left" | "right";
  xPct: number;
  yPct: number;
  leading: number;
  plainBgTone?: "light" | "dark" | null;
  heroScaleBoost?: number;
  activeWordMode?: "none" | "box" | "underline" | "highlight" | "dim_until_spoken";
  activeWordBgColor?: string;
  activeWordTextColor?: string;
  containerBgColor?: string;
  strokeWidthPx?: number;
  strokeColor?: string;
  shadowOffsetY?: number;
  tiltDeg?: number;
  defaultGlowColor?: string;
  lines: WordToken[][];
  words: WordToken[];
  motion: CaptionMotion;
}

export interface CaptionPlan {
  playResX: number;
  playResY: number;
  baseFontPx: number;
  templateId: ViralTemplateId;
  events: CaptionEvent[];
}

export const CAPTION_LEAD_SEC = 0.06;

export const SUPPORTED_VIRAL_TEMPLATES = new Set<ViralTemplateId>([
  "kinetic_lime",
  "cinematic_depth",
  "editorial_minimal",
  "swiss_impact",
  "metal_slam_script",
  "soft_glow",
  "neon_caps_script",
  "italic_ice_caps",
  "jumping_box",
  "bouncy_word",
  "yellow_highlighter",
  "underline_sweep",
  "chat_bubble",
  "tri_color_pop",
  "gold_serif_halo",
  "ghost_stack",
]);

export const TEMPLATE_DEFAULT_ACCENTS: Record<ViralTemplateId, string> = {
  kinetic_lime: "#CCFF00",
  cinematic_depth: "#FFFFFF",
  editorial_minimal: "#FFFFFF",
  swiss_impact: "#FFFFFF",
  metal_slam_script: "#22C55E",
  soft_glow: "#FFFFFF",
  neon_caps_script: "#FF2E54",
  italic_ice_caps: "#38BDF8",
  jumping_box: "#2BF82A",
  bouncy_word: "#FDE047",
  yellow_highlighter: "#FACC15",
  underline_sweep: "#38BDF8",
  chat_bubble: "#007AFF",
  tri_color_pop: "#2BF82A",
  gold_serif_halo: "#F6D365",
  ghost_stack: "#FFFFFF",
};

const TRI_COLOR_CYCLE = ["#2BF82A", "#FDFA14", "#FF3B30"] as const;

const BASE_STOPWORDS = new Set([
  "a", "an", "the", "and", "or", "but", "if", "of", "in", "on", "at", "to",
  "for", "with", "by", "from", "into", "onto", "as", "is", "am", "are", "was",
  "were", "be", "been", "being", "have", "has", "had", "do", "does", "did",
  "will", "would", "could", "should", "can", "may", "might", "shall",
  "it", "its", "this", "that", "these", "those", "i", "me", "my", "you",
  "your", "we", "our", "they", "their", "them", "he", "she", "his", "her",
  "so", "than", "then", "very", "really", "about", "which", "what", "when",
  "where", "who", "why", "how", "there", "also", "even", "much", "more",
  "some", "any", "get", "got", "going", "like", "know", "think",
]);

const HERO_WORDS = new Set([
  "no", "not", "never", "stop", "wait", "just", "next", "here", "now",
  "only", "zero", "truth", "secret", "mistake", "free", "wrong", "right",
  "always", "first", "well", "boom", "done", "real", "exact", "why",
]);

const SCRIPT_BIGRAMS = new Set([
  "how do", "you can", "what if", "why does", "if you", "it is", "this is",
  "do not", "we can", "they can", "to make", "you get", "right now", "you need",
]);

export function makeWordKey(wordText: string, sourceStart: number): string {
  const clean = String(wordText || "")
    .toLowerCase()
    .replace(/[^a-z0-9%$#]/g, "");
  return `${Number(sourceStart).toFixed(2)}:${clean}`;
}

export function cycleWordOverrideRole(currentRole: WordRole): WordOverrideRole {
  if (currentRole === "base") return "accent";
  if (currentRole === "accent" || currentRole === "serif" || currentRole === "script") return "hero";
  return "base";
}

function cleanAlpha(wordText: string): string {
  return String(wordText || "")
    .toLowerCase()
    .replace(/[^a-z0-9%$#']/g, "");
}

function scoreWordImportance(wordText: string): number {
  const raw = String(wordText || "").trim();
  const clean = cleanAlpha(raw).replace(/'/g, "");
  if (!clean) return -10;
  let score = 0;
  if (/\d/.test(clean) || raw.includes("$") || raw.includes("%")) score += 4.5;
  if (HERO_WORDS.has(clean)) score += 3.2;
  if (!BASE_STOPWORDS.has(clean)) {
    score += 2.0;
    if (clean.length >= 6) score += 1.4;
    else if (clean.length >= 4) score += 0.6;
  } else {
    score -= 3.0;
  }
  if (raw.length >= 2 && raw[0] >= "A" && raw[0] <= "Z") score += 0.4;
  return score;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function resolveCanvas(layout: ExportLayout | string): [number, number, number] {
  if (layout === "crop" || layout === "blur" || layout === "card_white" || layout === "card_dark") {
    return [1080, 1920, 58];
  }
  if (layout === "square") {
    return [1080, 1080, 52];
  }
  return [1920, 1080, 56];
}

function assignRolesForChunk(
  chunkWords: { word: string; key: string }[],
  templateId: ViralTemplateId,
  wordOverrides: Record<string, WordOverrideRole>,
  lastHeroGlobalIdx: number,
  globalOffset: number
): { roles: WordRole[]; lastHeroGlobalIdx: number } {
  const n = chunkWords.length;
  const roles: WordRole[] = Array(n).fill("base");
  const overridden: boolean[] = Array(n).fill(false);

  for (let i = 0; i < n; i++) {
    const ov = wordOverrides[chunkWords[i].key];
    if (ov === "base" || ov === "accent" || ov === "hero") {
      roles[i] = ov === "accent" && templateId === "editorial_minimal" ? "serif" : ov;
      overridden[i] = true;
      if (ov === "hero") lastHeroGlobalIdx = globalOffset + i;
    }
  }

  if (templateId === "swiss_impact" && n >= 2 && n <= 5) {
    for (let i = 0; i < n - 1; i++) {
      if (overridden[i] || overridden[i + 1]) continue;
      const pair = `${cleanAlpha(chunkWords[i].word)} ${cleanAlpha(chunkWords[i + 1].word)}`;
      if (SCRIPT_BIGRAMS.has(pair)) {
        roles[i] = "script";
        roles[i + 1] = "script";
        break;
      }
    }
  }

  if (n === 1 && !overridden[0]) {
    const c = cleanAlpha(chunkWords[0].word).replace(/'/g, "");
    if (templateId === "cinematic_depth" || templateId === "swiss_impact" || HERO_WORDS.has(c)) {
      roles[0] = templateId === "editorial_minimal" ? "serif" : "hero";
      if (roles[0] === "hero") lastHeroGlobalIdx = globalOffset;
      return { roles, lastHeroGlobalIdx };
    }
  }

  if (templateId === "cinematic_depth" || templateId === "swiss_impact" || templateId === "kinetic_lime") {
    for (let i = 0; i < n; i++) {
      if (overridden[i] || roles[i] !== "base") continue;
      const c = cleanAlpha(chunkWords[i].word).replace(/'/g, "");
      if (HERO_WORDS.has(c) && globalOffset + i - lastHeroGlobalIdx >= 10) {
        const stripped = chunkWords[i].word.replace(/[.!?,]+$/, "");
        if (i === 0 || (stripped.length > 0 && stripped === stripped.toUpperCase()) || n <= 2) {
          roles[i] = "hero";
          lastHeroGlobalIdx = globalOffset + i;
          break;
        }
      }
    }
  }

  let existingEmphasis = roles.filter((r) => r !== "base").length;
  const targetEmphasis = n <= 3 ? 1 : Math.min(2, Math.max(1, Math.floor(n / 3)));
  const scored: { score: number; idx: number }[] = [];
  for (let i = 0; i < n; i++) {
    if (overridden[i] || roles[i] !== "base") continue;
    const sc = scoreWordImportance(chunkWords[i].word);
    if (sc > 0.5) scored.push({ score: sc, idx: i });
  }
  scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx));

  for (const item of scored) {
    if (existingEmphasis >= targetEmphasis) break;
    roles[item.idx] =
      templateId === "editorial_minimal" || templateId === "cinematic_depth" ? "serif" : "accent";
    existingEmphasis++;
  }

  if (existingEmphasis === 0 && (templateId === "kinetic_lime" || templateId === "editorial_minimal") && n > 0) {
    let bestIdx = 0;
    for (let i = 1; i < n; i++) {
      if (cleanAlpha(chunkWords[i].word).length > cleanAlpha(chunkWords[bestIdx].word).length) {
        bestIdx = i;
      }
    }
    if (!overridden[bestIdx]) {
      roles[bestIdx] = templateId === "editorial_minimal" ? "serif" : "accent";
    }
  }

  return { roles, lastHeroGlobalIdx };
}

function wrapChunkLines<T extends { word: string }>(words: T[], maxCharsPerLine: number, maxLines: number): T[][] {
  if (!words.length) return [];
  if (maxLines <= 1) return [words];
  const lines: T[][] = [];
  let cur: T[] = [];
  let curLen = 0;

  for (const w of words) {
    const wLen = w.word.length + (cur.length ? 1 : 0);
    if (cur.length && curLen + wLen > maxCharsPerLine && lines.length + 1 < maxLines) {
      lines.push(cur);
      cur = [w];
      curLen = w.word.length;
    } else {
      cur.push(w);
      curLen += wLen;
    }
  }
  if (cur.length) lines.push(cur);

  if (
    lines.length === 2 &&
    lines[0].length >= 3 &&
    lines[1].length === 1 &&
    lines[0][lines[0].length - 1].word.length + 1 + lines[1][0].word.length <= maxCharsPerLine
  ) {
    const moved = lines[0].pop()!;
    lines[1].unshift(moved);
  }
  return lines;
}

export function extractWordsFromRawWords(
  words: Word[] | undefined | null,
  rangeStart: number,
  rangeEnd: number
): RawCaptionWord[] {
  const out: RawCaptionWord[] = [];
  for (const w of words || []) {
    const text = String(w.word || "").trim();
    if (!text) continue;
    const ws = Number(w.start ?? 0);
    const we = Math.max(ws + 0.02, Number(w.end ?? ws + 0.1));
    if (we >= rangeStart && ws <= rangeEnd) {
      out.push({
        word: text,
        start: ws,
        end: we,
        sourceStart: ws,
        key: makeWordKey(text, ws),
      });
    }
  }
  return out;
}

/**
 * Parses imported captions cleanly as either:
 * 1) Raw JSON array `[{ word, start, end }]` or `{ words: [...] }`
 * 2) Raw JSON lines (`{ word, start, end }` or `{ text, start, end }`)
 * 3) Plain text (mapped proportionally over [rangeStart, rangeEnd] without SRT quantization)
 */
export function parseImportedRawCaptions(
  rawInput: string,
  rangeStart: number,
  rangeEnd: number
): Word[] {
  const trimmed = String(rawInput || "").trim();
  if (!trimmed) return [];

  const dur = Math.max(0.5, rangeEnd - rangeStart);
  try {
    const parsed = JSON.parse(trimmed);
    const arr = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.words) ? parsed.words : null;
    if (arr && arr.length > 0) {
      const wordsOut: Word[] = [];
      let curIdx = 0;
      for (const item of arr) {
        if (!item) continue;
        if (typeof item.word === "string" && typeof item.start === "number") {
          const wTxt = item.word.trim();
          if (!wTxt) continue;
          const ws = Math.round(item.start * 1000) / 1000;
          const we = Math.round(Math.max(ws + 0.04, Number(item.end ?? ws + 0.2)) * 1000) / 1000;
          wordsOut.push({ id: curIdx++, word: wTxt, start: ws, end: we });
        } else if (typeof item.text === "string" && typeof item.start === "number") {
          const toks = item.text.trim().split(/\s+/).filter(Boolean);
          const ls = Number(item.start);
          const le = Math.max(ls + 0.2, Number(item.end ?? ls + 1.5));
          const totalC = Math.max(1, toks.reduce((a: number, b: string) => a + b.length, 0));
          let cur = ls;
          for (const tok of toks) {
            const wd = (le - ls) * (tok.length / totalC);
            wordsOut.push({
              id: curIdx++,
              word: tok,
              start: Math.round(cur * 1000) / 1000,
              end: Math.round((cur + wd) * 1000) / 1000,
            });
            cur += wd;
          }
        }
      }
      if (wordsOut.length > 0) return wordsOut;
    }
  } catch {
    // Plain text fallback
  }

  const tokens = trimmed.split(/\s+/).filter(Boolean);
  if (!tokens.length) return [];
  const totalChars = Math.max(1, tokens.reduce((a, b) => a + b.length, 0));
  let cur = rangeStart;
  return tokens.map((tok, idx) => {
    const wd = dur * (tok.length / totalChars);
    const w: Word = {
      id: idx,
      word: tok,
      start: Math.round(cur * 1000) / 1000,
      end: Math.round((cur + wd) * 1000) / 1000,
    };
    cur += wd;
    return w;
  });
}

export function extractWordsFromSegments(
  segments: Segment[],
  rangeStart: number,
  rangeEnd: number
): RawCaptionWord[] {
  const out: RawCaptionWord[] = [];
  for (const seg of segments || []) {
    if (seg.end < rangeStart - 0.5 || seg.start > rangeEnd + 0.5) continue;
    if (seg.words && seg.words.length > 0) {
      for (const w of seg.words) {
        const text = String(w.word || "").trim();
        if (!text) continue;
        if (w.end >= rangeStart && w.start <= rangeEnd) {
          out.push({
            word: text,
            start: w.start,
            end: Math.max(w.start + 0.05, w.end),
            sourceStart: w.start,
            key: makeWordKey(text, w.start),
          });
        }
      }
    } else {
      const toks = String(seg.text || "")
        .trim()
        .split(/\s+/)
        .filter(Boolean);
      if (!toks.length) continue;
      const totalChars = Math.max(1, toks.reduce((a, b) => a + b.length, 0));
      const dur = Math.max(0.1, seg.end - seg.start);
      let cur = seg.start;
      for (const tok of toks) {
        const wd = dur * (tok.length / totalChars);
        const ws = cur;
        const we = cur + wd;
        cur = we;
        if (we >= rangeStart && ws <= rangeEnd) {
          out.push({
            word: tok,
            start: ws,
            end: Math.max(ws + 0.05, we),
            sourceStart: ws,
            key: makeWordKey(tok, ws),
          });
        }
      }
    }
  }
  return out;
}

function hexLuminance(hexStr: string): number {
  const cleaned = String(hexStr || "#FFFFFF").trim().replace(/^#/, "");
  if (cleaned.length !== 6) return 1.0;
  const r = parseInt(cleaned.slice(0, 2), 16) / 255.0;
  const g = parseInt(cleaned.slice(2, 4), 16) / 255.0;
  const b = parseInt(cleaned.slice(4, 6), 16) / 255.0;
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return 1.0;
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

function adaptColorForPlainBg(hexStr: string, tone: "light" | "dark" | null | undefined, isEmphasis: boolean): string {
  const up = String(hexStr || "#FFFFFF").trim().toUpperCase();
  if (tone === "light") {
    if (!isEmphasis) return "#111111";
    const map: Record<string, string> = {
      "#FFFFFF": "#111111",
      "#E2E8F0": "#111111",
      "#CCFF00": "#15803D",
      "#FF9F1C": "#C2410C",
      "#38BDF8": "#0369A1",
    };
    if (map[up]) return map[up];
    const clean = up.replace(/^#/, "");
    if (hexLuminance(up) > 0.45 && clean.length === 6) {
      const r = Math.max(12, Math.min(145, Math.floor(parseInt(clean.slice(0, 2), 16) * 0.48)));
      const g = Math.max(12, Math.min(145, Math.floor(parseInt(clean.slice(2, 4), 16) * 0.48)));
      const b = Math.max(12, Math.min(145, Math.floor(parseInt(clean.slice(4, 6), 16) * 0.48)));
      return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`.toUpperCase();
    }
    return up;
  }
  if (tone === "dark") {
    if (!isEmphasis) return "#FFFFFF";
    if (hexLuminance(up) < 0.22) return "#CCFF00";
  }
  return up;
}

function resolvePlainBgTone(timeSec: number, placements?: BrollPlacement[]): "light" | "dark" | null {
  if (!placements || !placements.length) return null;
  for (const br of placements) {
    if (!br?.is_plain_background) continue;
    if (br.media_type === "image" && br.flat_poster?.enabled) continue;
    if (timeSec >= br.timeline_start - 0.03 && timeSec <= br.timeline_end + 0.03) {
      return br.background_tone === "light" ? "light" : "dark";
    }
  }
  return null;
}

export function buildCaptionPlan(params: {
  words: RawCaptionWord[];
  duration: number;
  templateId?: string;
  layout?: ExportLayout | string;
  scale?: number;
  offsetXPct?: number;
  offsetYPct?: number;
  accentColor?: string | null;
  wordOverrides?: Record<string, WordOverrideRole>;
  wordPositionOverrides?: Record<string, WordPositionOverride>;
  syncOffsetMs?: number;
  brollPlacements?: BrollPlacement[];
}): CaptionPlan {
  const tid: ViralTemplateId = SUPPORTED_VIRAL_TEMPLATES.has(params.templateId as ViralTemplateId)
    ? (params.templateId as ViralTemplateId)
    : "kinetic_lime";
  const layout = params.layout || "crop";
  const [playResX, playResY, rawBasePx] = resolveCanvas(layout);
  const effScale = clamp(Number(params.scale ?? 1.0), 0.8, 1.3);
  const effOffsetX = clamp(Number(params.offsetXPct ?? 0.0), -35, 35);
  const effOffsetY = clamp(Number(params.offsetYPct ?? 0.0), -15, 15);
  const syncSec = clamp(Number(params.syncOffsetMs ?? 0), -200, 200) / 1000;
  const baseFontPx = Math.round(rawBasePx * effScale * 100) / 100;
  const overrides = params.wordOverrides || {};
  const posOverrides = params.wordPositionOverrides || {};
  const getPosSig = (key: string): string => {
    const ov = posOverrides[key];
    if (!ov || !Number.isFinite(ov.xPct) || !Number.isFinite(ov.yPct)) return "";
    return `${ov.groupId || ""}|${Math.round(ov.xPct * 10)}|${Math.round(ov.yPct * 10)}`;
  };

  const customHex =
    params.accentColor && /^#[0-9A-Fa-f]{6}$/.test(params.accentColor.trim())
      ? params.accentColor.trim().toUpperCase()
      : null;
  const resolvedAccent =
    customHex ?? (tid === "swiss_impact" && layout === "card_white" ? "#0B0B0B" : TEMPLATE_DEFAULT_ACCENTS[tid]);
  const isCustomAccent = Boolean(customHex && customHex !== TEMPLATE_DEFAULT_ACCENTS[tid]);

  const normWords = (params.words || [])
    .filter((w) => {
      const txt = String(w.word || "").trim();
      if (!txt) return false;
      const rS = Math.max(0, Number(w.start));
      const rE = Math.max(rS + 0.05, Number(w.end));
      return !isTimeInFlatPosterWindow((rS + rE) * 0.5, params.brollPlacements);
    })
    .map((w) => {
      const text = String(w.word).trim();
      const rawS = Math.max(0, Number(w.start));
      const rawE = Math.max(rawS + 0.05, Number(w.end));
      const s = Math.max(0, rawS - CAPTION_LEAD_SEC + syncSec);
      const e = Math.max(s + 0.05, rawE - CAPTION_LEAD_SEC + syncSec);
      const srcS = Number(w.sourceStart ?? rawS);
      return {
        word: text,
        start: s,
        end: e,
        sourceStart: srcS,
        plainBgTone: resolvePlainBgTone((rawS + rawE) * 0.5, params.brollPlacements),
        key: w.key || makeWordKey(text, srcS),
      };
    });

  if (!normWords.length) {
    return { playResX, playResY, baseFontPx, templateId: tid, events: [] };
  }

  type NormW = (typeof normWords)[number];
  const chunks: NormW[][] = [];
  let curGroup: NormW[] = [];
  let curChars = 0;

  for (const w of normWords) {
    const wLen = w.word.length + (curGroup.length ? 1 : 0);
    const prev = curGroup[curGroup.length - 1];
    const prevPunct = Boolean(prev && /[.!?,;:]$/.test(prev.word));
    const pauseGap = prev ? w.start - prev.end : 0;
    const wClean = cleanAlpha(w.word).replace(/'/g, "");
    const prevClean = prev ? cleanAlpha(prev.word).replace(/'/g, "") : "";
    const hasUserHero = overrides[w.key] === "hero" || Boolean(prev && overrides[prev.key] === "hero");

    let shouldSplit = false;
    if (curGroup.length) {
      if (prev && prev.plainBgTone !== w.plainBgTone) {
        shouldSplit = true;
      } else if (prev && getPosSig(prev.key) !== getPosSig(w.key)) {
        shouldSplit = true;
      } else if (tid === "bouncy_word") {
        shouldSplit = true;
      } else if (tid === "kinetic_lime" || tid === "metal_slam_script" || tid === "tri_color_pop") {
        shouldSplit =
          prevPunct ||
          pauseGap >= 0.25 ||
          curGroup.length >= 4 ||
          curChars + wLen > 22 ||
          w.end - curGroup[0].start > 1.9;
      } else if (tid === "jumping_box" || tid === "neon_caps_script" || tid === "italic_ice_caps") {
        shouldSplit =
          prevPunct ||
          pauseGap >= 0.26 ||
          curGroup.length >= 4 ||
          curChars + wLen > 20 ||
          w.end - curGroup[0].start > 2.0;
      } else if (
        tid === "editorial_minimal" ||
        tid === "ghost_stack"
      ) {
        shouldSplit =
          Boolean(prev && /[.!?]$/.test(prev.word)) ||
          pauseGap >= 0.34 ||
          curGroup.length >= 8 ||
          curChars + wLen > 52 ||
          w.end - curGroup[0].start > 2.8;
      } else if (
        tid === "soft_glow" ||
        tid === "yellow_highlighter" ||
        tid === "underline_sweep" ||
        tid === "chat_bubble" ||
        tid === "gold_serif_halo"
      ) {
        shouldSplit =
          prevPunct ||
          pauseGap >= 0.30 ||
          curGroup.length >= 5 ||
          curChars + wLen > 30 ||
          w.end - curGroup[0].start > 2.3;
      } else if (tid === "cinematic_depth") {
        const prevSoloHero =
          curGroup.length === 1 && (HERO_WORDS.has(prevClean) || (prev && overrides[prev.key] === "hero"));
        const curHero = hasUserHero || (HERO_WORDS.has(wClean) && pauseGap >= 0.14);
        shouldSplit =
          prevSoloHero || curHero || prevPunct || pauseGap >= 0.28 || curGroup.length >= 6 || curChars + wLen > 34;
      } else {
        const prevSoloHero =
          curGroup.length === 1 && (HERO_WORDS.has(prevClean) || (prev && overrides[prev.key] === "hero"));
        const curHero = hasUserHero || (HERO_WORDS.has(wClean) && pauseGap >= 0.14);
        shouldSplit =
          prevSoloHero || curHero || prevPunct || pauseGap >= 0.26 || curGroup.length >= 4 || curChars + wLen > 24;
      }
    }

    if (shouldSplit) {
      chunks.push(curGroup);
      curGroup = [w];
      curChars = w.word.length;
    } else {
      curGroup.push(w);
      curChars += wLen;
    }
  }
  if (curGroup.length) chunks.push(curGroup);

  const events: CaptionEvent[] = [];
  let lastHeroIdx = -99;
  let globalIdx = 0;
  const centerXPct = clamp(50 + effOffsetX, 15, 85);
  const centerYPct = clamp(50 + effOffsetY, 20, 80);
  const maxDur = Math.max(normWords[normWords.length - 1].end + 0.2, params.duration);

  for (let cIdx = 0; cIdx < chunks.length; cIdx++) {
    const group = chunks[cIdx];
    const gStart = Math.max(0, group[0].start);
    const nextStart = cIdx + 1 < chunks.length ? chunks[cIdx + 1][0].start : maxDur;
    const gEnd = Math.min(maxDur, Math.max(gStart + 0.25, Math.min(nextStart, group[group.length - 1].end + 0.14)));
    if (gEnd <= gStart) {
      globalIdx += group.length;
      continue;
    }

    const roleRes = assignRolesForChunk(group, tid, overrides, lastHeroIdx, globalIdx);
    const roles = roleRes.roles;
    lastHeroIdx = roleRes.lastHeroGlobalIdx;
    globalIdx += group.length;

    const baseInk = tid === "swiss_impact" && layout === "card_white" ? "#0B0B0B" : "#FFFFFF";
    const plainBgTone = group[0]?.plainBgTone ?? null;
    const heroBoost = plainBgTone ? 1.48 : 1.0;

    // Lock ALL templates to middle-center (50% + user horizontal offset, 50% + user vertical offset) with zero fade lag
    // If this bundled chunk has a per-selection custom position override, apply it exclusively to this chunk
    const customPos = posOverrides[group[0].key];
    const hasCustomPos = Boolean(
      customPos && Number.isFinite(customPos.xPct) && Number.isFinite(customPos.yPct)
    );
    let variant: CaptionEvent["variant"] = "kinetic_cluster";
    const zone: CaptionEvent["zone"] = "center";
    const align: CaptionEvent["align"] = "center";
    const xPct = hasCustomPos ? clamp(customPos.xPct, 10, 90) : centerXPct;
    const yPct = hasCustomPos ? clamp(customPos.yPct, 10, 90) : centerYPct;
    let motion: CaptionMotion = { fadeInMs: 30, fadeOutMs: 25 };
    let leading = 1.0;
    let wrapped: NormW[][];
    let activeWordMode: CaptionEvent["activeWordMode"] = "none";
    let activeWordBgColor: string | undefined;
    let activeWordTextColor: string | undefined;
    let containerBgColor: string | undefined;
    let strokeWidthPx: number | undefined;
    let strokeColor: string | undefined;
    let shadowOffsetY: number | undefined;
    let tiltDeg: number | undefined;
    let defaultGlowColor: string | undefined;

    if (tid === "kinetic_lime") {
      variant = "kinetic_cluster";
      const maxChars = Math.max(11, Math.round((layout !== "native" ? 16 : 24) * (plainBgTone ? 0.75 : 1)));
      wrapped = wrapChunkLines(group, maxChars, 2);
      motion = { fadeInMs: 30, fadeOutMs: 25 };
      leading = 0.96;
    } else if (tid === "metal_slam_script") {
      variant = "kinetic_cluster";
      const maxChars = Math.max(11, Math.round((layout !== "native" ? 16 : 24) * (plainBgTone ? 0.75 : 1)));
      wrapped = wrapChunkLines(group, maxChars, 2);
      motion = { fadeInMs: 20, fadeOutMs: 20, popScaleStartPct: 118, popMs: 80 };
      leading = 0.95;
      strokeWidthPx = 2;
      strokeColor = "#0B0B0B";
    } else if (tid === "soft_glow") {
      variant = "cinematic_hero";
      const maxChars = Math.max(14, Math.round((layout !== "native" ? 22 : 32) * (plainBgTone ? 0.75 : 1)));
      wrapped = wrapChunkLines(group, maxChars, 2);
      motion = { fadeInMs: 45, fadeOutMs: 30, progressiveReveal: true };
      leading = 1.04;
      defaultGlowColor = "#FFFFFF";
    } else if (tid === "neon_caps_script") {
      variant = "cinematic_hero";
      const maxChars = Math.max(12, Math.round((layout !== "native" ? 18 : 26) * (plainBgTone ? 0.75 : 1)));
      wrapped = wrapChunkLines(group, maxChars, 2);
      motion = { fadeInMs: 25, fadeOutMs: 25, popScaleStartPct: 95, popMs: 65 };
      leading = 0.96;
      defaultGlowColor = isCustomAccent ? resolvedAccent : "#FF2E54";
    } else if (tid === "italic_ice_caps") {
      variant = "cinematic_hero";
      const maxChars = Math.max(12, Math.round((layout !== "native" ? 18 : 26) * (plainBgTone ? 0.75 : 1)));
      wrapped = wrapChunkLines(group, maxChars, 2);
      motion = { fadeInMs: 30, fadeOutMs: 25 };
      leading = 0.96;
      defaultGlowColor = isCustomAccent ? resolvedAccent : "#38BDF8";
    } else if (tid === "jumping_box") {
      variant = "kinetic_cluster";
      const maxChars = Math.max(12, Math.round((layout !== "native" ? 18 : 26) * (plainBgTone ? 0.75 : 1)));
      wrapped = wrapChunkLines(group, maxChars, 2);
      motion = { fadeInMs: 15, fadeOutMs: 15 };
      leading = 1.12;
      activeWordMode = "box";
      activeWordBgColor = resolvedAccent;
      activeWordTextColor = "#0B0B0B";
      strokeWidthPx = 2;
      strokeColor = "#0B0B0B";
    } else if (tid === "bouncy_word") {
      variant = "swiss_hero";
      wrapped = [group];
      motion = { fadeInMs: 10, fadeOutMs: 15, popScaleStartPct: 120, popMs: 75 };
      leading = 1.0;
      strokeWidthPx = 3.5;
      strokeColor = "#0B0B0B";
      shadowOffsetY = 5;
      tiltDeg = cIdx % 2 === 0 ? -3 : 3;
    } else if (tid === "yellow_highlighter") {
      variant = "editorial_stack";
      const maxChars = Math.max(14, Math.round((layout !== "native" ? 22 : 32) * (plainBgTone ? 0.75 : 1)));
      wrapped = wrapChunkLines(group, maxChars, 2);
      motion = { fadeInMs: 20, fadeOutMs: 20 };
      leading = 1.16;
      activeWordMode = "highlight";
      activeWordBgColor = resolvedAccent;
      activeWordTextColor = "#111827";
      containerBgColor = "rgba(255, 253, 245, 0.94)";
    } else if (tid === "underline_sweep") {
      variant = "editorial_stack";
      const maxChars = Math.max(14, Math.round((layout !== "native" ? 22 : 32) * (plainBgTone ? 0.75 : 1)));
      wrapped = wrapChunkLines(group, maxChars, 2);
      motion = { fadeInMs: 25, fadeOutMs: 20 };
      leading = 1.12;
      activeWordMode = "underline";
      activeWordTextColor = resolvedAccent;
    } else if (tid === "chat_bubble") {
      variant = "kinetic_cluster";
      const maxChars = Math.max(14, Math.round((layout !== "native" ? 24 : 34) * (plainBgTone ? 0.75 : 1)));
      wrapped = wrapChunkLines(group, maxChars, 2);
      motion = { fadeInMs: 20, fadeOutMs: 20, popScaleStartPct: 92, popMs: 70 };
      leading = 1.14;
      containerBgColor = resolvedAccent;
    } else if (tid === "tri_color_pop") {
      variant = "kinetic_cluster";
      const maxChars = Math.max(12, Math.round((layout !== "native" ? 18 : 26) * (plainBgTone ? 0.75 : 1)));
      wrapped = wrapChunkLines(group, maxChars, 2);
      motion = { fadeInMs: 15, fadeOutMs: 20, popScaleStartPct: 95, popMs: 65 };
      leading = 0.98;
      strokeWidthPx = 2.5;
      strokeColor = "#0B0B0B";
    } else if (tid === "gold_serif_halo") {
      variant = "cinematic_hero";
      const maxChars = Math.max(14, Math.round((layout !== "native" ? 22 : 32) * (plainBgTone ? 0.75 : 1)));
      wrapped = wrapChunkLines(group, maxChars, 2);
      motion = { fadeInMs: 35, fadeOutMs: 25 };
      leading = 1.02;
      defaultGlowColor = isCustomAccent ? resolvedAccent : "#F6D365";
    } else if (tid === "ghost_stack") {
      variant = "editorial_stack";
      const maxChars = Math.max(14, Math.round((layout !== "native" ? 22 : 32) * (plainBgTone ? 0.75 : 1)));
      wrapped = wrapChunkLines(group, maxChars, 3);
      motion = { fadeInMs: 25, fadeOutMs: 20 };
      leading = 1.04;
      activeWordMode = "dim_until_spoken";
    } else if (tid === "cinematic_depth") {
      const hasHero = roles.includes("hero");
      const hasSerif = roles.includes("serif") || roles.includes("accent");
      variant = hasHero || (group.length <= 3 && hasSerif) || plainBgTone ? "cinematic_hero" : "cinematic_lower";
      const cChars = Math.max(12, Math.round((layout !== "native" ? 18 : 28) * (plainBgTone ? 0.75 : 1)));
      wrapped =
        variant === "cinematic_hero"
          ? wrapChunkLines(group, cChars, 2)
          : wrapChunkLines(group, layout !== "native" ? 24 : 34, 2);
      motion = { fadeInMs: 30, fadeOutMs: 25 };
      leading = 0.98;
    } else if (tid === "editorial_minimal") {
      variant = "editorial_stack";
      const eChars = Math.max(14, Math.round((layout !== "native" ? 24 : 34) * (plainBgTone ? 0.72 : 1)));
      wrapped = wrapChunkLines(group, eChars, 3);
      motion = { fadeInMs: 30, fadeOutMs: 25 };
      leading = 0.95;
    } else {
      const isHeroBeat = group.length === 1 && roles[0] === "hero";
      variant = isHeroBeat ? "swiss_hero" : "swiss_staggered";
      const sChars = Math.max(11, Math.round((layout !== "native" ? 16 : 24) * (plainBgTone ? 0.75 : 1)));
      wrapped = isHeroBeat ? [group] : wrapChunkLines(group, sChars, 2);
      motion = isHeroBeat
        ? { fadeInMs: 25, fadeOutMs: 25, popScaleStartPct: 94, popMs: 65 }
        : { fadeInMs: 30, fadeOutMs: 25 };
      leading = 0.94;
    }

    if (plainBgTone) {
      leading = 0.92;
      motion = {
        ...motion,
        fadeInMs: 0,
        fadeOutMs: 20,
        popScaleStartPct: 94,
        popMs: 70,
        progressiveReveal: true,
      };
    }

    const indexMap = new Map<NormW, number>();
    group.forEach((gw, idx) => indexMap.set(gw, idx));

    const styledLines: WordToken[][] = [];
    const flatTokens: WordToken[] = [];

    wrapped.forEach((lineWords, lineIdx) => {
      const lineTokens: WordToken[] = [];
      for (const lw of lineWords) {
        const origIdx = indexMap.get(lw) ?? 0;
        const r = roles[origIdx];
        let dispText = lw.word;
        let fontFamily = "Inter";
        let weight = 700;
        let italic = false;
        let mult = 1.0;
        let color = baseInk;

        if (tid === "kinetic_lime") {
          if (r === "accent" || r === "hero") {
            fontFamily = "Inter ExtraBold";
            weight = 800;
            mult = 1.55;
            color = resolvedAccent;
          } else {
            fontFamily = "Inter";
            weight = 700;
            mult = 1.0;
            color = "#FFFFFF";
          }
        } else if (tid === "metal_slam_script") {
          if (r === "accent" || r === "hero" || r === "script") {
            fontFamily = "Caveat SemiBold";
            weight = 600;
            mult = 1.48;
            color = resolvedAccent;
          } else {
            fontFamily = "Inter Black";
            weight = 900;
            mult = 1.12;
            dispText = dispText.toUpperCase();
            color = "#F1F5F9";
          }
        } else if (tid === "soft_glow") {
          fontFamily = "Inter";
          weight = 700;
          mult = r === "hero" ? 1.12 : 0.96;
          dispText = dispText.toLowerCase();
          color = isCustomAccent && (r === "accent" || r === "hero") ? resolvedAccent : "#FFFFFF";
        } else if (tid === "neon_caps_script") {
          if (r === "accent" || r === "hero" || r === "serif") {
            fontFamily = "Playfair Display";
            weight = 700;
            italic = true;
            mult = 1.24;
            color = "#FFFFFF";
          } else {
            fontFamily = "Inter Black";
            weight = 900;
            mult = 1.08;
            dispText = dispText.toUpperCase();
            color = isCustomAccent ? resolvedAccent : "#FF2E54";
          }
        } else if (tid === "italic_ice_caps") {
          if (r === "accent" || r === "hero" || r === "serif") {
            fontFamily = "Playfair Display";
            weight = 700;
            italic = true;
            mult = 1.22;
            color = "#FFFFFF";
          } else {
            fontFamily = "Inter Black";
            weight = 900;
            mult = 1.06;
            dispText = dispText.toUpperCase();
            color = isCustomAccent ? resolvedAccent : "#38BDF8";
          }
        } else if (tid === "jumping_box") {
          fontFamily = "Inter Black";
          weight = 900;
          mult = 1.04;
          dispText = dispText.toUpperCase();
          color = "#FFFFFF";
        } else if (tid === "bouncy_word") {
          fontFamily = "Inter Black";
          weight = 900;
          mult = 1.65;
          dispText = dispText.toUpperCase();
          color = resolvedAccent;
        } else if (tid === "yellow_highlighter") {
          fontFamily = "Inter";
          weight = 700;
          mult = 0.94;
          color = "#111827";
        } else if (tid === "underline_sweep") {
          fontFamily = "Inter";
          weight = 700;
          mult = 1.0;
          color = "#FFFFFF";
        } else if (tid === "chat_bubble") {
          fontFamily = "Inter";
          weight = 700;
          mult = 0.92;
          color = "#FFFFFF";
        } else if (tid === "tri_color_pop") {
          fontFamily = "Inter Black";
          weight = 900;
          dispText = dispText.toUpperCase();
          if (r === "accent" || r === "hero") {
            mult = 1.22;
            color = isCustomAccent ? resolvedAccent : TRI_COLOR_CYCLE[(cIdx + origIdx) % TRI_COLOR_CYCLE.length];
          } else {
            mult = 1.02;
            color = "#FFFFFF";
          }
        } else if (tid === "gold_serif_halo") {
          if (r === "accent" || r === "hero" || r === "serif") {
            fontFamily = "Playfair Display";
            weight = 700;
            italic = true;
            mult = 1.24;
            color = resolvedAccent;
          } else {
            fontFamily = "Inter";
            weight = 700;
            mult = 0.96;
            color = "#FFFFFF";
          }
        } else if (tid === "ghost_stack") {
          fontFamily = "Inter";
          weight = 700;
          mult = 0.98;
          color = isCustomAccent && (r === "accent" || r === "hero") ? resolvedAccent : "#FFFFFF";
        } else if (tid === "cinematic_depth") {
          if (r === "hero") {
            fontFamily = "Inter ExtraBold";
            weight = 800;
            mult = 2.4;
            dispText = dispText.toUpperCase();
            color = "#FFFFFF";
          } else if (r === "serif" || r === "accent") {
            fontFamily = "Playfair Display";
            weight = 400;
            italic = true;
            mult = variant === "cinematic_hero" ? 1.35 : 0.95;
            color = isCustomAccent ? resolvedAccent : "#FFFFFF";
          } else {
            fontFamily = "Inter";
            weight = 700;
            mult = variant === "cinematic_lower" ? 0.75 : 1.0;
            color = "#FFFFFF";
          }
        } else if (tid === "editorial_minimal") {
          if (r === "serif" || r === "accent" || r === "hero") {
            fontFamily = "Playfair Display";
            weight = 400;
            italic = cleanAlpha(dispText).length <= 7 || r === "serif";
            mult = 1.12;
            color = isCustomAccent ? resolvedAccent : "#FFFFFF";
          } else {
            fontFamily = "Inter";
            weight = 700;
            mult = 1.0;
            color = "#FFFFFF";
          }
        } else {
          if (r === "hero") {
            fontFamily = "Inter ExtraBold";
            weight = 800;
            mult = variant === "swiss_hero" ? 2.1 : 1.35;
            color = isCustomAccent ? resolvedAccent : baseInk;
          } else if (r === "script") {
            fontFamily = "Caveat SemiBold";
            weight = 600;
            mult = 1.25;
            color = isCustomAccent ? resolvedAccent : baseInk;
          } else if (r === "accent") {
            fontFamily = "Inter ExtraBold";
            weight = 800;
            mult = 1.08;
            color = isCustomAccent ? resolvedAccent : baseInk;
          } else {
            fontFamily = "Inter ExtraBold";
            weight = 800;
            mult = 1.0;
            color = baseInk;
          }
        }

        if (plainBgTone) {
          const isEmph = r === "accent" || r === "hero" || r === "serif" || r === "script";
          mult =
            Math.round(
              Math.min(2.6, mult * (isEmph && mult < 1.5 ? 1.28 : isEmph ? 1.15 : heroBoost)) * 1000
            ) / 1000;
          color = adaptColorForPlainBg(color, plainBgTone, isEmph);
        }

        const tok: WordToken = {
          key: lw.key,
          text: dispText,
          rawText: lw.word,
          start: Math.round(lw.start * 1000) / 1000,
          end: Math.round(lw.end * 1000) / 1000,
          sourceStart: Math.round(lw.sourceStart * 1000) / 1000,
          role: r,
          lineIndex: lineIdx,
          fontFamily,
          italic,
          weight,
          fontSizeMult: mult,
          color,
        };
        lineTokens.push(tok);
        flatTokens.push(tok);
      }
      styledLines.push(lineTokens);
    });

    events.push({
      id: `evt_${cIdx}`,
      start: Math.round(gStart * 1000) / 1000,
      end: Math.round(gEnd * 1000) / 1000,
      templateId: tid,
      variant,
      zone,
      align,
      xPct: Math.round(xPct * 100) / 100,
      yPct: Math.round(yPct * 100) / 100,
      leading,
      plainBgTone,
      ...(activeWordMode !== "none" ? { activeWordMode } : {}),
      ...(activeWordBgColor ? { activeWordBgColor } : {}),
      ...(activeWordTextColor ? { activeWordTextColor } : {}),
      ...(containerBgColor ? { containerBgColor } : {}),
      ...(strokeWidthPx ? { strokeWidthPx } : {}),
      ...(strokeColor ? { strokeColor } : {}),
      ...(shadowOffsetY ? { shadowOffsetY } : {}),
      ...(tiltDeg ? { tiltDeg } : {}),
      ...(defaultGlowColor ? { defaultGlowColor } : {}),
      heroScaleBoost: heroBoost,
      lines: styledLines,
      words: flatTokens,
      motion,
    });
  }

  return {
    playResX,
    playResY,
    baseFontPx,
    templateId: tid,
    events,
  };
}

export interface EdlSlice {
  srcStart: number;
  srcEnd: number;
  dstOffset: number;
  duration: number;
  role: "hook" | "body";
}

export function computeEdlTimeline(
  inSec: number,
  outSec: number,
  editSegments?: EditSegment[] | null,
  crossfadeSec = 0.0
): { slices: EdlSlice[]; totalDuration: number } {
  if (editSegments && editSegments.length > 0) {
    const slices: EdlSlice[] = [];
    let offset = 0;
    const n = editSegments.length;
    for (let idx = 0; idx < n; idx++) {
      const seg = editSegments[idx];
      const s = Number(seg.start ?? inSec);
      const e = Number(seg.end ?? outSec);
      const dur = Math.max(0.15, e - s);
      slices.push({
        srcStart: s,
        srcEnd: s + dur,
        dstOffset: offset,
        duration: dur,
        role: seg.role === "hook" ? "hook" : "body",
      });
      const fade = n > 1 && idx < n - 1 && dur > crossfadeSec * 2 ? crossfadeSec : 0;
      offset += Math.max(0, dur - fade);
    }
    return { slices, totalDuration: Math.max(0.2, offset) };
  }
  const dur = Math.max(0.2, outSec - inSec);
  return {
    slices: [{ srcStart: inSec, srcEnd: inSec + dur, dstOffset: 0, duration: dur, role: "body" }],
    totalDuration: dur,
  };
}

export function mapSourceTimeToEdl(
  sourceTime: number,
  activeSliceIdx: number,
  slices: EdlSlice[]
): number {
  if (!slices.length) return Math.max(0, sourceTime);
  const idx = clamp(activeSliceIdx, 0, slices.length - 1);
  const sl = slices[idx];
  if (sourceTime >= sl.srcStart - 0.3 && sourceTime <= sl.srcEnd + 0.3) {
    return sl.dstOffset + clamp(sourceTime - sl.srcStart, 0, sl.duration);
  }
  for (const cand of slices) {
    if (sourceTime >= cand.srcStart - 0.15 && sourceTime <= cand.srcEnd + 0.15) {
      return cand.dstOffset + clamp(sourceTime - cand.srcStart, 0, cand.duration);
    }
  }
  return sl.dstOffset;
}

export function extractEdlMappedWords(
  segments: Segment[],
  slices: EdlSlice[],
  canonicalWords?: Word[] | null
): RawCaptionWord[] {
  const mapped: RawCaptionWord[] = [];
  const useCanonical = Boolean(canonicalWords && canonicalWords.length > 0);
  for (const sl of slices) {
    const spanDur = Math.max(0.1, sl.duration);
    const spanWords = useCanonical
      ? extractWordsFromRawWords(canonicalWords, sl.srcStart, sl.srcEnd)
      : extractWordsFromSegments(segments, sl.srcStart, sl.srcEnd);
    for (const w of spanWords) {
      const relS = Math.max(0, w.start - sl.srcStart);
      const relE = Math.max(relS + 0.02, Math.min(spanDur, w.end - sl.srcStart));
      mapped.push({
        word: w.word,
        start: Math.round((sl.dstOffset + relS) * 1000) / 1000,
        end: Math.round((sl.dstOffset + relE) * 1000) / 1000,
        sourceStart: w.sourceStart ?? w.start,
        key: w.key,
      });
    }
  }
  return mapped;
}

export function mapZoomBeatsToEdl(
  zoomBeats: ZoomBeat[] | undefined | null,
  slices: EdlSlice[],
  totalDuration: number
): ZoomBeat[] {
  if (!zoomBeats || !zoomBeats.length || !slices.length) return [];
  const mapped: ZoomBeat[] = [];
  for (const b of zoomBeats) {
    const bs = Number(b.start);
    const be = Number(b.end);
    const pk = clamp(Number(b.peak_scale ?? 1.12), 1.06, 1.16);
    if (!Number.isFinite(bs) || !Number.isFinite(be) || be <= bs) continue;
    const mode = b.mode === "hook_lock" || b.mode === "slow_push" || b.mode === "punch_in" ? b.mode : "punch_in";
    const relMode = b.release_mode === "cut" ? "cut" : "smooth";
    for (const sl of slices) {
      const ovS = Math.max(bs, sl.srcStart);
      const ovE = Math.min(be, sl.srcEnd);
      if (ovE - ovS >= 0.8) {
        const relS = sl.dstOffset + (ovS - sl.srcStart);
        const relE = Math.min(totalDuration, sl.dstOffset + (ovE - sl.srcStart));
        if (relE - relS >= 0.8) {
          mapped.push({
            start: Math.round(relS * 1000) / 1000,
            end: Math.round(relE * 1000) / 1000,
            peak_scale: Math.round(pk * 1000) / 1000,
            mode,
            release_mode: relMode,
            ...(b.reason ? { reason: b.reason } : {}),
          });
          break;
        }
      }
    }
  }
  return mapped.sort((a, b) => a.start - b.start);
}

function easeOutCubic(u: number): number {
  const x = clamp(u, 0, 1);
  return 1.0 - Math.pow(1.0 - x, 3);
}

function easeInOutSine(u: number): number {
  const x = clamp(u, 0, 1);
  return 0.5 * (1.0 - Math.cos(Math.PI * x));
}

/**
 * Cinema-grade zoom curve mirrored 1:1 with backend `camera_tracker.evaluate_zoom_at_time`:
 * - `punch_in`: 0.28s cubic ease-out (`1 - (1-u)^3`) -> hold >= 3.0s -> 0.40s smooth ease-out or clean cut
 * - `slow_push` / `hook_lock`: 2.5-4.0s sine ease-in-out -> hold -> smooth ease-out or clean cut
 */
export function computeZoomScaleAtTime(
  beats: ZoomBeat[] | undefined | null,
  timeSec: number
): number {
  if (!beats || !beats.length) return 1.0;
  for (const b of beats) {
    const s = Number(b.start);
    const e = Number(b.end);
    if (timeSec < s || timeSec > e || e <= s) continue;
    const pk = clamp(Number(b.peak_scale ?? 1.12), 1.0, 1.16);
    const mode = b.mode === "slow_push" || b.mode === "hook_lock" ? b.mode : "punch_in";
    const relMode = b.release_mode === "cut" ? "cut" : "smooth";
    const span = e - s;
    const easeOut = relMode === "cut" ? 0.0 : Math.min(0.40, span * 0.22);
    let easeIn: number;
    if (mode === "slow_push" || mode === "hook_lock") {
      const availIn = Math.max(0.28, span - 3.0 - easeOut);
      easeIn = Math.min(4.0, Math.max(Math.min(2.5, availIn), Math.min(2.8, availIn)));
    } else {
      easeIn = Math.min(0.28, span * 0.25);
    }

    const holdStart = s + easeIn;
    const holdEnd = e - easeOut;
    let w = 1.0;
    if (timeSec < holdStart && easeIn > 1e-6) {
      const u = (timeSec - s) / easeIn;
      w = mode === "slow_push" || mode === "hook_lock" ? easeInOutSine(u) : easeOutCubic(u);
    } else if (easeOut > 1e-6 && timeSec > holdEnd) {
      const u = (timeSec - holdEnd) / easeOut;
      w = 1.0 - easeInOutSine(u);
    }
    return 1.0 + (pk - 1.0) * w;
  }
  return 1.0;
}

