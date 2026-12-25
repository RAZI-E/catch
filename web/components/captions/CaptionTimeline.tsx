"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Play,
  Plus,
  SlidersHorizontal,
  Scissors,
  Merge,
  Star,
  EyeOff,
  Undo2,
  Redo2,
  Magnet,
  Link2,
  ZoomIn,
  ZoomOut,
  Maximize2,
  Film,
  Volume2,
  Music2,
  Type,
  X,
} from "lucide-react";
import type { BrollPlacement, ExcisedSpan, SfxCue } from "@/lib/types";
import type { EdlSlice, RawCaptionWord } from "@/lib/captions/roles";
import type { WordRole } from "@/lib/captions/roles";
import {
  collectSnapTargets,
  computeBrollResizeRange,
  computeBrollSlideRange,
  computeSfxSlideTime,
  snapTimelineValue,
} from "@/lib/captions/timelineMath";
import { formatClipDuration, formatTimestamp } from "@/lib/time";
import { cn } from "@/lib/utils";

interface CaptionTimelineProps {
  totalDuration: number;
  clipStart: number;
  clipEnd: number;
  isFullClip: boolean;
  playhead: number;
  clipRelSec?: number;
  netDuration: number;
  edlSlices: EdlSlice[];
  edlWords?: RawCaptionWord[];
  captionEvents?: { id: string; start: number; end: number; text: string }[];
  wordRoles?: Record<string, WordRole>;
  mediaUrl?: string;
  embedded?: boolean;
  excisedSpans: ExcisedSpan[];
  tightenCuts: boolean;
  brollPlacements: BrollPlacement[];
  sfxCues: SfxCue[];
  musicMasterEnabled: boolean;
  isPlaying: boolean;
  loop: boolean;
  isVertical: boolean;
  showSafeZone: boolean;
  isAlphaExportMode: boolean;
  showCheckerboard: boolean;
  hours: boolean;
  canUndoWords?: boolean;
  canRedoWords?: boolean;
  hasCustomWordEdits?: boolean;
  onTogglePlay: () => void;
  onSeekSource: (sec: number) => void;
  onSeekClipTime: (clipRelSec: number) => void;
  onUpdateBounds: (newStart: number, newEnd: number) => void;
  onUpdateBrollPlacement?: (placementId: string, nextStart: number, nextEnd: number) => void;
  onUpdateSfxCueTime?: (cueId: string, nextTimeSec: number) => void;
  onDeleteSfxCue?: (cueId: string) => void;
  onToggleLoop: () => void;
  onToggleSafeZone: () => void;
  onToggleCheckerboard: () => void;
  onCommitWords?: (nextWords: RawCaptionWord[], pushUndo?: boolean) => void;
  onPushWordUndo?: () => void;
  onUndoWords?: () => void;
  onRedoWords?: () => void;
  onResetWordEdits?: () => void;
  onToggleWordEmphasis?: (wordKey: string) => void;
}

type DragTarget =
  | { kind: "scrub" }
  | { kind: "trim_in"; origClipStart: number; downX: number }
  | { kind: "trim_out"; origClipEnd: number; downX: number }
  | {
      kind: "word_move";
      wordIdx: number;
      origStart: number;
      origEnd: number;
      downRelSec: number;
      origWords: RawCaptionWord[];
      moved: boolean;
    }
  | {
      kind: "word_left";
      wordIdx: number;
      origStart: number;
      origEnd: number;
      origWords: RawCaptionWord[];
      moved: boolean;
    }
  | {
      kind: "word_right";
      wordIdx: number;
      origStart: number;
      origEnd: number;
      origWords: RawCaptionWord[];
      moved: boolean;
    }
  | {
      kind: "line_move";
      wordIndices: number[];
      origStarts: number[];
      origEnds: number[];
      downRelSec: number;
      origWords: RawCaptionWord[];
      moved: boolean;
    }
  | { kind: "broll_left"; id: string; origStart: number; origEnd: number }
  | { kind: "broll_right"; id: string; origStart: number; origEnd: number }
  | { kind: "broll_move"; id: string; origStart: number; origEnd: number; downRelSec: number; moved: boolean }
  | { kind: "sfx_move"; id: string; origTimeSec: number; downRelSec: number; moved: boolean };

interface DragBadgeInfo {
  xPx: number;
  label: string;
}

const SFX_ROLE_COLORS: Record<string, string> = {
  impact: "#F43F5E",
  hook_hit: "#F43F5E",
  whoosh: "#38BDF8",
  shutter: "#A855F7",
  riser: "#F59E0B",
  typing: "#22D3EE",
  tick: "#10B981",
  ambient: "#64748B",
};

const MIN_PX_PER_SEC = 32;
const MAX_PX_PER_SEC = 280;
const DEFAULT_PX_PER_SEC = 108;
const MIN_WORD_DUR = 0.08;

function formatRulerTime(sec: number): string {
  const s = Math.max(0, sec);
  const mins = Math.floor(s / 60);
  const rem = s - mins * 60;
  const whole = Math.floor(rem);
  const tenths = Math.floor((rem - whole) * 10);
  return `${mins}:${String(whole).padStart(2, "0")}.${tenths}`;
}

/** Deterministic speech-envelope waveform peaks (0..1) synced to word timings so Audio track renders instantly. */
function buildSpeechWaveformPeaks(words: RawCaptionWord[], duration: number, bucketCount: number): number[] {
  const count = Math.max(48, Math.min(900, bucketCount));
  const dur = Math.max(0.5, duration);
  const peaks = new Array<number>(count).fill(0.06);
  if (words.length === 0) {
    for (let i = 0; i < count; i++) {
      const t = i / count;
      peaks[i] = 0.14 + 0.12 * Math.abs(Math.sin(t * 27.3) * Math.cos(t * 11.7));
    }
    return peaks;
  }

  for (let i = 0; i < count; i++) {
    const t = ((i + 0.5) / count) * dur;
    let energy = 0.04;
    for (let wIdx = 0; wIdx < words.length; wIdx++) {
      const w = words[wIdx];
      if (t >= w.start - 0.03 && t <= w.end + 0.03) {
        const wDur = Math.max(0.05, w.end - w.start);
        const rel = Math.max(0, Math.min(1, (t - w.start) / wDur));
        const arch = Math.sin(rel * Math.PI);
        const seed = (w.word.charCodeAt(0) || 65) * 0.37 + wIdx * 1.91;
        const syll = 0.52 + 0.48 * Math.abs(Math.sin(rel * Math.PI * (1.8 + (w.word.length % 3)) + seed));
        const amp = Math.min(0.96, 0.24 + arch * syll * 0.74);
        if (amp > energy) energy = amp;
        break;
      }
    }
    const jitter = 0.025 * Math.abs(Math.sin(i * 1.73 + 0.5));
    peaks[i] = Math.min(0.98, energy + jitter);
  }
  return peaks;
}

export const CaptionTimeline: React.FC<CaptionTimelineProps> = ({
  totalDuration,
  clipStart,
  clipEnd,
  playhead,
  clipRelSec,
  netDuration,
  edlWords = [],
  captionEvents = [],
  wordRoles = {},
  mediaUrl,
  embedded = false,
  excisedSpans,
  tightenCuts,
  brollPlacements,
  sfxCues,
  musicMasterEnabled,
  isPlaying,
  isAlphaExportMode,
  showCheckerboard,
  hours,
  canUndoWords = false,
  canRedoWords = false,
  hasCustomWordEdits = false,
  onSeekSource,
  onSeekClipTime,
  onUpdateBounds,
  onUpdateBrollPlacement,
  onUpdateSfxCueTime,
  onDeleteSfxCue,
  onToggleCheckerboard,
  onCommitWords,
  onPushWordUndo,
  onUndoWords,
  onRedoWords,
  onResetWordEdits,
  onToggleWordEmphasis,
}) => {
  const scrollRef = useRef<HTMLDivElement>(null);
  const trackCanvasRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragTarget | null>(null);
  const rafRef = useRef<number | null>(null);
  const pendingEventRef = useRef<{ clientX: number; altKey: boolean } | null>(null);

  const [captionLaneMode, setCaptionLaneMode] = useState<"word" | "line">("word");
  const [pxPerSec, setPxPerSec] = useState<number>(DEFAULT_PX_PER_SEC);
  const [viewportWidth, setViewportWidth] = useState<number>(420);
  const [snapEnabled, setSnapEnabled] = useState<boolean>(true);
  const [rippleLinked, setRippleLinked] = useState<boolean>(false);
  const [selectedWordIdx, setSelectedWordIdx] = useState<number | null>(null);
  const [selectedLineId, setSelectedLineId] = useState<string | null>(null);
  const [editingWordIdx, setEditingWordIdx] = useState<number | null>(null);
  const [editingWordDraft, setEditingWordDraft] = useState<string>("");
  const [showTimingPopover, setShowTimingPopover] = useState<boolean>(false);
  const [dragKind, setDragKind] = useState<DragTarget["kind"] | null>(null);
  const [activeDragId, setActiveDragId] = useState<string | null>(null);
  const [hoveredCueId, setHoveredCueId] = useState<string | null>(null);
  const [snapGuideRelSec, setSnapGuideRelSec] = useState<number | null>(null);
  const [dragBadge, setDragBadge] = useState<DragBadgeInfo | null>(null);
  const [filmstripFrames, setFilmstripFrames] = useState<string[]>([]);

  const safeNetDuration = Math.max(1, netDuration || Math.max(1, clipEnd - clipStart));
  const clampedPlayhead = Math.max(clipStart, Math.min(clipEnd, playhead));
  const currentRelSec = Math.max(0, Math.min(safeNetDuration, clipRelSec ?? Math.max(0, clampedPlayhead - clipStart)));

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const update = () => {
      const w = el.clientWidth;
      if (w > 0) setViewportWidth(w);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (selectedWordIdx !== null && selectedWordIdx >= edlWords.length) {
      setSelectedWordIdx(edlWords.length > 0 ? edlWords.length - 1 : null);
    }
  }, [edlWords.length, selectedWordIdx]);

  useEffect(() => {
    if (!mediaUrl || typeof document === "undefined") {
      setFilmstripFrames([]);
      return;
    }
    let cancelled = false;
    const frameCount = 14;
    const span = Math.max(0.5, clipEnd - clipStart);
    const video = document.createElement("video");
    video.muted = true;
    video.preload = "auto";
    video.crossOrigin = "anonymous";
    video.playsInline = true;
    video.src = mediaUrl;

    const canvas = document.createElement("canvas");
    canvas.width = 96;
    canvas.height = 54;
    const ctx = canvas.getContext("2d");

    const extract = async () => {
      try {
        await new Promise<void>((resolve, reject) => {
          const onLoaded = () => {
            cleanup();
            resolve();
          };
          const onErr = () => {
            cleanup();
            reject(new Error("video load failed"));
          };
          const timer = window.setTimeout(() => {
            cleanup();
            reject(new Error("timeout"));
          }, 6000);
          const cleanup = () => {
            window.clearTimeout(timer);
            video.removeEventListener("loadeddata", onLoaded);
            video.removeEventListener("error", onErr);
          };
          if (video.readyState >= 2) {
            cleanup();
            resolve();
          } else {
            video.addEventListener("loadeddata", onLoaded);
            video.addEventListener("error", onErr);
          }
        });

        if (cancelled || !ctx) return;
        const frames: string[] = [];
        for (let i = 0; i < frameCount; i++) {
          if (cancelled) return;
          const targetT = Math.min(
            Math.max(0, (video.duration || clipEnd) - 0.05),
            clipStart + ((i + 0.5) / frameCount) * span
          );
          await new Promise<void>((resolve) => {
            const onSeeked = () => {
              video.removeEventListener("seeked", onSeeked);
              resolve();
            };
            const tmr = window.setTimeout(() => {
              video.removeEventListener("seeked", onSeeked);
              resolve();
            }, 900);
            video.addEventListener("seeked", () => {
              window.clearTimeout(tmr);
              onSeeked();
            });
            try {
              video.currentTime = targetT;
            } catch {
              window.clearTimeout(tmr);
              resolve();
            }
          });
          if (cancelled) return;
          try {
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            frames.push(canvas.toDataURL("image/jpeg", 0.55));
          } catch {
            break;
          }
        }
        if (!cancelled && frames.length > 0) {
          setFilmstripFrames(frames);
        }
      } catch {
        // Fallback filmstrip pattern stays visible
      } finally {
        try {
          video.pause();
          video.removeAttribute("src");
          video.load();
        } catch {}
      }
    };

    void extract();
    return () => {
      cancelled = true;
    };
  }, [mediaUrl, clipStart, clipEnd]);

  const timelineWidthPx = useMemo(
    () => Math.max(viewportWidth, Math.ceil(safeNetDuration * pxPerSec) + 40),
    [viewportWidth, safeNetDuration, pxPerSec]
  );

  useEffect(() => {
    if (!isPlaying) return;
    const scroller = scrollRef.current;
    if (!scroller) return;
    const playX = currentRelSec * pxPerSec;
    const leftEdge = scroller.scrollLeft;
    const rightEdge = leftEdge + scroller.clientWidth;
    if (playX < leftEdge + 24 || playX > rightEdge - 48) {
      scroller.scrollLeft = Math.max(0, playX - scroller.clientWidth * 0.28);
    }
  }, [isPlaying, currentRelSec, pxPerSec]);

  const relSecToPx = useCallback((relSec: number) => Math.max(0, relSec) * pxPerSec, [pxPerSec]);

  const clientXToRelSec = useCallback(
    (clientX: number) => {
      const el = trackCanvasRef.current;
      if (!el) return 0;
      const rect = el.getBoundingClientRect();
      const x = Math.max(0, clientX - rect.left);
      const sec = x / Math.max(1, pxPerSec);
      return Math.max(0, Math.min(safeNetDuration, Math.round(sec * 100) / 100));
    },
    [pxPerSec, safeNetDuration]
  );

  const selectedWord = selectedWordIdx !== null ? edlWords[selectedWordIdx] ?? null : null;
  const selectedWordKey = selectedWord?.key || (selectedWord ? `${selectedWord.word}_${selectedWord.start.toFixed(2)}` : "");
  const selectedWordRole: WordRole = selectedWordKey ? wordRoles[selectedWordKey] || "base" : "base";
  const isSelectedWordStarred = selectedWordRole === "hero" || selectedWordRole === "accent" || selectedWordRole === "serif" || selectedWordRole === "script";

  const rulerStepSec = pxPerSec >= 180 ? 0.5 : pxPerSec >= 70 ? 1 : pxPerSec >= 40 ? 2 : 5;
  const rulerTicks = useMemo(() => {
    const out: number[] = [];
    for (let t = 0; t <= safeNetDuration + 0.001; t += rulerStepSec) {
      out.push(Math.round(t * 100) / 100);
    }
    return out;
  }, [safeNetDuration, rulerStepSec]);

  const waveformPeaks = useMemo(() => {
    const buckets = Math.max(80, Math.min(720, Math.round(timelineWidthPx / 3.5)));
    return buildSpeechWaveformPeaks(edlWords, safeNetDuration, buckets);
  }, [edlWords, safeNetDuration, timelineWidthPx]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  const handleAddWordAtPlayhead = useCallback(() => {
    if (!onCommitWords) return;
    const t = Math.max(0, Math.min(Math.max(0, safeNetDuration - 0.25), Number(currentRelSec.toFixed(2))));
    const endT = Math.min(safeNetDuration, Number((t + 0.45).toFixed(2)));
    const newWord: RawCaptionWord = {
      word: "new",
      start: t,
      end: Math.max(t + MIN_WORD_DUR, endT),
      sourceStart: clipStart + t,
    };
    const next = [...edlWords, newWord].sort((a, b) => a.start - b.start);
    const insertedIdx = next.indexOf(newWord);
    onCommitWords(next, true);
    setCaptionLaneMode("word");
    setSelectedWordIdx(insertedIdx >= 0 ? insertedIdx : 0);
    setEditingWordIdx(insertedIdx >= 0 ? insertedIdx : 0);
    setEditingWordDraft("new");
  }, [onCommitWords, edlWords, currentRelSec, safeNetDuration, clipStart]);

  const handleSplitSelectedWord = useCallback(() => {
    if (!onCommitWords || selectedWordIdx === null || !edlWords[selectedWordIdx]) return;
    const w = edlWords[selectedWordIdx];
    const dur = w.end - w.start;
    if (dur < MIN_WORD_DUR * 2) return;
    const splitAt =
      currentRelSec > w.start + MIN_WORD_DUR && currentRelSec < w.end - MIN_WORD_DUR
        ? Number(currentRelSec.toFixed(2))
        : Number((w.start + dur * 0.5).toFixed(2));
    const parts = w.word.trim().split(/\s+/);
    const leftText = parts.length > 1 ? parts.slice(0, Math.ceil(parts.length / 2)).join(" ") : w.word.slice(0, Math.max(1, Math.ceil(w.word.length / 2)));
    const rightText = parts.length > 1 ? parts.slice(Math.ceil(parts.length / 2)).join(" ") : w.word.slice(Math.max(1, Math.ceil(w.word.length / 2))) || w.word;
    const leftW: RawCaptionWord = {
      ...w,
      word: leftText,
      start: w.start,
      end: splitAt,
      sourceStart: clipStart + w.start,
    };
    const rightW: RawCaptionWord = {
      ...w,
      word: rightText,
      start: splitAt,
      end: w.end,
      sourceStart: clipStart + splitAt,
      key: undefined,
    };
    const next = [...edlWords.slice(0, selectedWordIdx), leftW, rightW, ...edlWords.slice(selectedWordIdx + 1)];
    onCommitWords(next, true);
    setSelectedWordIdx(selectedWordIdx + 1);
  }, [onCommitWords, selectedWordIdx, edlWords, currentRelSec, clipStart]);

  const handleMergeWithNextWord = useCallback(() => {
    if (!onCommitWords || selectedWordIdx === null || selectedWordIdx >= edlWords.length - 1) return;
    const a = edlWords[selectedWordIdx];
    const b = edlWords[selectedWordIdx + 1];
    const merged: RawCaptionWord = {
      ...a,
      word: `${a.word} ${b.word}`.trim(),
      start: Math.min(a.start, b.start),
      end: Math.max(a.end, b.end),
      sourceStart: clipStart + Math.min(a.start, b.start),
    };
    const next = [...edlWords.slice(0, selectedWordIdx), merged, ...edlWords.slice(selectedWordIdx + 2)];
    onCommitWords(next, true);
  }, [onCommitWords, selectedWordIdx, edlWords, clipStart]);

  const handleDeleteSelectedWord = useCallback(() => {
    if (!onCommitWords || selectedWordIdx === null || !edlWords[selectedWordIdx]) return;
    const next = edlWords.filter((_, idx) => idx !== selectedWordIdx);
    onCommitWords(next, true);
    setEditingWordIdx(null);
    setSelectedWordIdx(next.length > 0 ? Math.min(selectedWordIdx, next.length - 1) : null);
  }, [onCommitWords, selectedWordIdx, edlWords]);

  const handleCommitInlineWordText = useCallback(
    (idx: number, rawText: string) => {
      setEditingWordIdx(null);
      if (!onCommitWords || !edlWords[idx]) return;
      const trimmed = rawText.trim();
      if (!trimmed) {
        const next = edlWords.filter((_, i) => i !== idx);
        onCommitWords(next, true);
        setSelectedWordIdx(null);
        return;
      }
      if (trimmed === edlWords[idx].word) return;
      const next = edlWords.map((w, i) => (i === idx ? { ...w, word: trimmed } : w));
      onCommitWords(next, true);
    },
    [onCommitWords, edlWords]
  );

  const handleFitToView = useCallback(() => {
    const target = Math.max(MIN_PX_PER_SEC, Math.min(MAX_PX_PER_SEC, Math.floor((viewportWidth - 28) / safeNetDuration)));
    setPxPerSec(target);
    if (scrollRef.current) scrollRef.current.scrollLeft = 0;
  }, [viewportWidth, safeNetDuration]);

  const applyDragAt = useCallback(
    (clientX: number, altKey: boolean) => {
      const dt = dragRef.current;
      if (!dt) return;
      const relSec = clientXToRelSec(clientX);
      const bypassSnap = altKey || !snapEnabled;

      if (dt.kind === "scrub") {
        setSnapGuideRelSec(null);
        setDragBadge(null);
        onSeekClipTime(relSec);
        return;
      }

      if (dt.kind === "trim_in") {
        const deltaSec = (clientX - dt.downX) / Math.max(1, pxPerSec);
        const clamped = Math.round(Math.max(0, Math.min(clipEnd - 1.0, dt.origClipStart + deltaSec)) * 10) / 10;
        onUpdateBounds(clamped, clipEnd);
        onSeekSource(clamped);
        setDragBadge({
          xPx: 12,
          label: `In ${formatTimestamp(clamped, hours)} (${formatClipDuration(clipEnd - clamped, true)})`,
        });
        return;
      }

      if (dt.kind === "trim_out") {
        const deltaSec = (clientX - dt.downX) / Math.max(1, pxPerSec);
        const maxBound = Math.max(clipEnd, totalDuration || clipEnd);
        const clamped = Math.round(Math.min(maxBound, Math.max(clipStart + 1.0, dt.origClipEnd + deltaSec)) * 10) / 10;
        onUpdateBounds(clipStart, clamped);
        onSeekSource(Math.max(clipStart, clamped - 0.05));
        setDragBadge({
          xPx: relSecToPx(Math.max(0, clamped - clipStart)),
          label: `Out ${formatTimestamp(clamped, hours)} (${formatClipDuration(clamped - clipStart, true)})`,
        });
        return;
      }

      if (dt.kind === "word_move" && onCommitWords) {
        const delta = relSec - dt.downRelSec;
        if (Math.abs(delta) > 0.02) dt.moved = true;
        const dur = Math.max(MIN_WORD_DUR, dt.origEnd - dt.origStart);
        let nextStart = Math.max(0, Math.min(safeNetDuration - dur, dt.origStart + delta));
        const neighborTargets: number[] = [currentRelSec];
        if (dt.wordIdx > 0) neighborTargets.push(dt.origWords[dt.wordIdx - 1].end);
        if (dt.wordIdx < dt.origWords.length - 1) neighborTargets.push(dt.origWords[dt.wordIdx + 1].start - dur);
        const snapped = snapTimelineValue(nextStart, neighborTargets, 0.09, bypassSnap);
        nextStart = Math.max(0, Math.min(safeNetDuration - dur, Number(snapped.snappedSec.toFixed(2))));
        const nextEnd = Number((nextStart + dur).toFixed(2));
        setSnapGuideRelSec(snapped.snapTargetSec);
        const nextWords = dt.origWords.map((w, i) =>
          i === dt.wordIdx
            ? { ...w, start: nextStart, end: nextEnd, sourceStart: clipStart + nextStart }
            : w
        );
        onCommitWords(nextWords, false);
        setDragBadge({
          xPx: relSecToPx((nextStart + nextEnd) * 0.5),
          label: `${formatRulerTime(nextStart)} – ${formatRulerTime(nextEnd)}`,
        });
        return;
      }

      if (dt.kind === "word_left" && onCommitWords) {
        dt.moved = true;
        const prevWord = dt.wordIdx > 0 ? dt.origWords[dt.wordIdx - 1] : null;
        const targets: number[] = [currentRelSec];
        if (prevWord) targets.push(prevWord.end);
        const snapped = snapTimelineValue(relSec, targets, 0.08, bypassSnap);
        const minBound = !rippleLinked && prevWord ? prevWord.start + MIN_WORD_DUR : 0;
        const nextStart = Math.max(minBound, Math.min(dt.origEnd - MIN_WORD_DUR, Number(snapped.snappedSec.toFixed(2))));
        setSnapGuideRelSec(snapped.snapTargetSec);
        const nextWords = dt.origWords.map((w, i) => {
          if (i === dt.wordIdx) {
            return { ...w, start: nextStart, sourceStart: clipStart + nextStart };
          }
          if (rippleLinked && i === dt.wordIdx - 1) {
            const adjEnd = Math.max(w.start + MIN_WORD_DUR, nextStart);
            return { ...w, end: adjEnd };
          }
          return w;
        });
        onCommitWords(nextWords, false);
        setDragBadge({
          xPx: relSecToPx(nextStart),
          label: `Start ${formatRulerTime(nextStart)} (${(dt.origEnd - nextStart).toFixed(2)}s)`,
        });
        return;
      }

      if (dt.kind === "word_right" && onCommitWords) {
        dt.moved = true;
        const nextWord = dt.wordIdx < dt.origWords.length - 1 ? dt.origWords[dt.wordIdx + 1] : null;
        const targets: number[] = [currentRelSec];
        if (nextWord) targets.push(nextWord.start);
        const snapped = snapTimelineValue(relSec, targets, 0.08, bypassSnap);
        const maxBound = !rippleLinked && nextWord ? nextWord.end - MIN_WORD_DUR : safeNetDuration;
        const nextEnd = Math.min(maxBound, Math.max(dt.origStart + MIN_WORD_DUR, Number(snapped.snappedSec.toFixed(2))));
        setSnapGuideRelSec(snapped.snapTargetSec);
        const nextWords = dt.origWords.map((w, i) => {
          if (i === dt.wordIdx) {
            return { ...w, end: nextEnd };
          }
          if (rippleLinked && i === dt.wordIdx + 1) {
            const adjStart = Math.min(w.end - MIN_WORD_DUR, nextEnd);
            return { ...w, start: adjStart, sourceStart: clipStart + adjStart };
          }
          return w;
        });
        onCommitWords(nextWords, false);
        setDragBadge({
          xPx: relSecToPx(nextEnd),
          label: `End ${formatRulerTime(nextEnd)} (${(nextEnd - dt.origStart).toFixed(2)}s)`,
        });
        return;
      }

      if (dt.kind === "line_move" && onCommitWords) {
        const delta = relSec - dt.downRelSec;
        if (Math.abs(delta) > 0.02) dt.moved = true;
        const minOrig = Math.min(...dt.origStarts);
        const maxOrig = Math.max(...dt.origEnds);
        const clampedDelta = Math.max(-minOrig, Math.min(safeNetDuration - maxOrig, Number(delta.toFixed(2))));
        const idxSet = new Map<number, number>();
        dt.wordIndices.forEach((wi, pos) => idxSet.set(wi, pos));
        const nextWords = dt.origWords.map((w, i) => {
          const pos = idxSet.get(i);
          if (pos === undefined) return w;
          const ns = Number((dt.origStarts[pos] + clampedDelta).toFixed(2));
          const ne = Number((dt.origEnds[pos] + clampedDelta).toFixed(2));
          return { ...w, start: ns, end: ne, sourceStart: clipStart + ns };
        });
        onCommitWords(nextWords, false);
        setDragBadge({
          xPx: relSecToPx(minOrig + clampedDelta + (maxOrig - minOrig) * 0.5),
          label: `${formatRulerTime(minOrig + clampedDelta)} – ${formatRulerTime(maxOrig + clampedDelta)}`,
        });
        return;
      }

      if (dt.kind === "broll_left" && onUpdateBrollPlacement) {
        const targets = collectSnapTargets({
          clipStart,
          netDuration: safeNetDuration,
          playheadRelSec: currentRelSec,
          wordsEdl: edlWords,
          excisedSpans,
          brollPlacements,
          ignoreBrollId: dt.id,
        });
        const next = computeBrollResizeRange("left", dt.origStart, dt.origEnd, relSec, safeNetDuration, targets, bypassSnap, 0.5);
        setSnapGuideRelSec(next.snapTargetSec);
        onUpdateBrollPlacement(dt.id, next.start, next.end);
        setDragBadge({ xPx: relSecToPx(next.start), label: `${formatRulerTime(next.start)} – ${formatRulerTime(next.end)}` });
        return;
      }

      if (dt.kind === "broll_right" && onUpdateBrollPlacement) {
        const targets = collectSnapTargets({
          clipStart,
          netDuration: safeNetDuration,
          playheadRelSec: currentRelSec,
          wordsEdl: edlWords,
          excisedSpans,
          brollPlacements,
          ignoreBrollId: dt.id,
        });
        const next = computeBrollResizeRange("right", dt.origStart, dt.origEnd, relSec, safeNetDuration, targets, bypassSnap, 0.5);
        setSnapGuideRelSec(next.snapTargetSec);
        onUpdateBrollPlacement(dt.id, next.start, next.end);
        setDragBadge({ xPx: relSecToPx(next.end), label: `${formatRulerTime(next.start)} – ${formatRulerTime(next.end)}` });
        return;
      }

      if (dt.kind === "broll_move" && onUpdateBrollPlacement) {
        const delta = relSec - dt.downRelSec;
        if (Math.abs(delta) > 0.03) dt.moved = true;
        const targets = collectSnapTargets({
          clipStart,
          netDuration: safeNetDuration,
          playheadRelSec: currentRelSec,
          wordsEdl: edlWords,
          excisedSpans,
          brollPlacements,
          ignoreBrollId: dt.id,
        });
        const next = computeBrollSlideRange(dt.origStart, dt.origEnd, delta, safeNetDuration, targets, bypassSnap);
        setSnapGuideRelSec(next.snapTargetSec);
        onUpdateBrollPlacement(dt.id, next.start, next.end);
        setDragBadge({
          xPx: relSecToPx((next.start + next.end) * 0.5),
          label: `${formatRulerTime(next.start)} – ${formatRulerTime(next.end)}`,
        });
        return;
      }

      if (dt.kind === "sfx_move" && onUpdateSfxCueTime) {
        const delta = relSec - dt.downRelSec;
        if (Math.abs(delta) > 0.03) dt.moved = true;
        const targets = collectSnapTargets({
          clipStart,
          netDuration: safeNetDuration,
          playheadRelSec: currentRelSec,
          wordsEdl: edlWords,
          excisedSpans,
          brollPlacements,
        });
        const next = computeSfxSlideTime(dt.origTimeSec + delta, safeNetDuration, targets, bypassSnap);
        setSnapGuideRelSec(next.snapTargetSec);
        onUpdateSfxCueTime(dt.id, next.timeSec);
        setDragBadge({ xPx: relSecToPx(next.timeSec), label: `SFX @ ${formatRulerTime(next.timeSec)}` });
      }
    },
    [
      clientXToRelSec,
      snapEnabled,
      rippleLinked,
      pxPerSec,
      clipStart,
      clipEnd,
      totalDuration,
      safeNetDuration,
      currentRelSec,
      edlWords,
      excisedSpans,
      brollPlacements,
      hours,
      relSecToPx,
      onSeekClipTime,
      onSeekSource,
      onUpdateBounds,
      onCommitWords,
      onUpdateBrollPlacement,
      onUpdateSfxCueTime,
    ]
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!dragRef.current) return;
      pendingEventRef.current = { clientX: e.clientX, altKey: e.altKey };
      if (rafRef.current === null) {
        rafRef.current = requestAnimationFrame(() => {
          rafRef.current = null;
          if (pendingEventRef.current) {
            applyDragAt(pendingEventRef.current.clientX, pendingEventRef.current.altKey);
          }
        });
      }
    },
    [applyDragAt]
  );

  const beginDrag = useCallback(
    (e: React.PointerEvent, target: DragTarget, idForHighlight?: string) => {
      e.stopPropagation();
      if (
        target.kind === "word_move" ||
        target.kind === "word_left" ||
        target.kind === "word_right" ||
        target.kind === "line_move"
      ) {
        onPushWordUndo?.();
      }
      try {
        trackCanvasRef.current?.setPointerCapture(e.pointerId);
      } catch {}
      dragRef.current = target;
      setDragKind(target.kind);
      setActiveDragId(idForHighlight || null);
      setSnapGuideRelSec(null);
    },
    [onPushWordUndo]
  );

  const endDrag = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      if (pendingEventRef.current && dragRef.current) {
        applyDragAt(pendingEventRef.current.clientX, pendingEventRef.current.altKey);
      }
      const prevDrag = dragRef.current;
      dragRef.current = null;
      setDragKind(null);
      setActiveDragId(null);
      setSnapGuideRelSec(null);
      setDragBadge(null);
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {}

      if (prevDrag?.kind === "word_move" && !prevDrag.moved) {
        onSeekClipTime(prevDrag.origStart + 0.01);
      } else if (prevDrag?.kind === "broll_move" && !prevDrag.moved) {
        onSeekClipTime(prevDrag.origStart);
      } else if (prevDrag?.kind === "sfx_move" && !prevDrag.moved) {
        onSeekClipTime(prevDrag.origTimeSec);
      }
    },
    [applyDragAt, onSeekClipTime]
  );

  const playheadPx = relSecToPx(currentRelSec);
  const showBrollLane = brollPlacements.length > 0;
  const showSfxLane = musicMasterEnabled || sfxCues.length > 0;
  const canEditWords = Boolean(onCommitWords);

  return (
    <div
      data-testid="caption-mini-timeline"
      className={cn(
        "w-full bg-panel select-none flex flex-col min-h-0 overflow-hidden",
        embedded ? "h-full" : "mt-3 max-w-[660px] rounded-xl border border-white/10 shadow-card"
      )}
    >
      {/* TOOLBAR ROW 1 */}
      <div className="px-3.5 pt-2.5 pb-1.5 flex items-center justify-between gap-1.5 border-b border-white/[0.06] shrink-0 flex-wrap">
        <div className="flex items-center gap-1 flex-wrap">
          <div className="inline-flex items-center rounded-[9px] bg-black/35 border border-white/[0.06] p-0.5 mr-1">
            <button
              type="button"
              onClick={() => setCaptionLaneMode("word")}
              className={cn(
                "px-2.5 h-6 rounded-[7px] text-[10px] font-semibold tracking-wider uppercase cursor-pointer transition-all",
                captionLaneMode === "word"
                  ? "bg-white/[0.14] text-white shadow-[0_1px_2px_rgba(0,0,0,0.4),inset_0_0.5px_0_rgba(255,255,255,0.18)]"
                  : "text-text-muted hover:text-text"
              )}
            >
              Word
            </button>
            <button
              type="button"
              onClick={() => setCaptionLaneMode("line")}
              className={cn(
                "px-2.5 h-6 rounded-[7px] text-[10px] font-semibold tracking-wider uppercase cursor-pointer transition-all",
                captionLaneMode === "line"
                  ? "bg-white/[0.14] text-white shadow-[0_1px_2px_rgba(0,0,0,0.4),inset_0_0.5px_0_rgba(255,255,255,0.18)]"
                  : "text-text-muted hover:text-text"
              )}
            >
              Line
            </button>
          </div>

          <button
            type="button"
            disabled={!canEditWords}
            onClick={handleAddWordAtPlayhead}
            title="Add word at playhead"
            className="w-7 h-7 rounded-md hover:bg-hover disabled:opacity-35 text-text-secondary hover:text-text flex items-center justify-center cursor-pointer transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setShowTimingPopover((p) => !p)}
            title="Word timing precision & reset"
            className={cn(
              "w-7 h-7 rounded-md flex items-center justify-center cursor-pointer transition-colors",
              showTimingPopover
                ? "bg-primary/20 text-primary border border-primary/40"
                : "hover:bg-hover text-text-secondary hover:text-text"
            )}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
          </button>

          <span className="w-px h-4 bg-hairline mx-0.5" />

          <button
            type="button"
            disabled={!canEditWords || selectedWordIdx === null}
            onClick={handleSplitSelectedWord}
            title="Split selected word at playhead"
            className="w-7 h-7 rounded-md hover:bg-hover disabled:opacity-30 text-text-secondary hover:text-text flex items-center justify-center cursor-pointer transition-colors"
          >
            <Scissors className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={!canEditWords || selectedWordIdx === null || selectedWordIdx >= edlWords.length - 1}
            onClick={handleMergeWithNextWord}
            title="Merge selected word with next word"
            className="w-7 h-7 rounded-md hover:bg-hover disabled:opacity-30 text-text-secondary hover:text-text flex items-center justify-center cursor-pointer transition-colors"
          >
            <Merge className="w-3.5 h-3.5 rotate-90" />
          </button>
          <button
            type="button"
            disabled={!onToggleWordEmphasis || !selectedWordKey}
            onClick={() => selectedWordKey && onToggleWordEmphasis?.(selectedWordKey)}
            title="Toggle emphasis highlight on selected word"
            className={cn(
              "w-7 h-7 rounded-md flex items-center justify-center cursor-pointer transition-colors disabled:opacity-30",
              isSelectedWordStarred
                ? "bg-amber-500/20 text-amber-300 border border-amber-400/40"
                : "hover:bg-hover text-text-secondary hover:text-text"
            )}
          >
            <Star className={cn("w-3.5 h-3.5", isSelectedWordStarred && "fill-current")} />
          </button>
          <button
            type="button"
            disabled={!canEditWords || selectedWordIdx === null}
            onClick={handleDeleteSelectedWord}
            title="Remove selected word from captions"
            className="w-7 h-7 rounded-md hover:bg-rose-500/15 disabled:opacity-30 text-text-secondary hover:text-rose-400 flex items-center justify-center cursor-pointer transition-colors"
          >
            <EyeOff className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            disabled={!canUndoWords}
            onClick={onUndoWords}
            title="Undo timeline caption edit"
            className="w-7 h-7 rounded-md hover:bg-hover disabled:opacity-30 text-text-secondary hover:text-text flex items-center justify-center cursor-pointer transition-colors"
          >
            <Undo2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={!canRedoWords}
            onClick={onRedoWords}
            title="Redo timeline caption edit"
            className="w-7 h-7 rounded-md hover:bg-hover disabled:opacity-30 text-text-secondary hover:text-text flex items-center justify-center cursor-pointer transition-colors"
          >
            <Redo2 className="w-3.5 h-3.5" />
          </button>

          <span className="w-px h-4 bg-hairline mx-0.5" />

          <button
            type="button"
            onClick={() => setSnapEnabled((p) => !p)}
            title={snapEnabled ? "Magnetic snapping ON (Alt to bypass)" : "Magnetic snapping OFF"}
            className={cn(
              "w-7 h-7 rounded-md flex items-center justify-center cursor-pointer transition-colors border",
              snapEnabled
                ? "bg-primary/20 border-primary/45 text-primary"
                : "border-transparent hover:bg-hover text-text-secondary hover:text-text"
            )}
          >
            <Magnet className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setRippleLinked((p) => !p)}
            title={rippleLinked ? "Linked neighbor edge trim ON" : "Linked neighbor edge trim OFF"}
            className={cn(
              "w-7 h-7 rounded-md flex items-center justify-center cursor-pointer transition-colors border",
              rippleLinked
                ? "bg-primary/20 border-primary/45 text-primary"
                : "border-transparent hover:bg-hover text-text-secondary hover:text-text"
            )}
          >
            <Link2 className="w-3.5 h-3.5" />
          </button>
        </div>

        <div
          data-testid="timeline-net-duration"
          className="px-2 py-0.5 rounded-md bg-recessed border border-hairline text-[11px] font-mono tabular-nums text-text-secondary shrink-0"
        >
          {formatRulerTime(currentRelSec)} <span className="text-text-tertiary">/</span> {formatRulerTime(safeNetDuration)}
        </div>
      </div>

      {/* OPTIONAL INLINE TIMING PRECISION BAR */}
      {showTimingPopover && (
        <div className="px-3 py-1.5 bg-recessed/70 border-b border-line/60 flex items-center justify-between gap-2 text-[10.5px] shrink-0">
          {selectedWord && selectedWordIdx !== null ? (
            <div className="flex items-center gap-2 flex-wrap">
              <span className="font-semibold text-primary truncate max-w-[110px]">&ldquo;{selectedWord.word}&rdquo;</span>
              <label className="flex items-center gap-1 text-text-secondary">
                <span>In</span>
                <input
                  type="number"
                  step={0.05}
                  min={0}
                  max={Math.max(0, selectedWord.end - MIN_WORD_DUR)}
                  value={Number(selectedWord.start.toFixed(2))}
                  onChange={(e) => {
                    if (!onCommitWords) return;
                    const v = Math.max(0, Math.min(selectedWord.end - MIN_WORD_DUR, Number(e.target.value) || 0));
                    const next = edlWords.map((w, i) =>
                      i === selectedWordIdx ? { ...w, start: v, sourceStart: clipStart + v } : w
                    );
                    onCommitWords(next, true);
                  }}
                  className="w-14 h-6 px-1.5 rounded bg-card border border-hairline font-mono text-[10.5px] text-text"
                />
              </label>
              <label className="flex items-center gap-1 text-text-secondary">
                <span>Out</span>
                <input
                  type="number"
                  step={0.05}
                  min={selectedWord.start + MIN_WORD_DUR}
                  max={safeNetDuration}
                  value={Number(selectedWord.end.toFixed(2))}
                  onChange={(e) => {
                    if (!onCommitWords) return;
                    const v = Math.min(safeNetDuration, Math.max(selectedWord.start + MIN_WORD_DUR, Number(e.target.value) || 0));
                    const next = edlWords.map((w, i) =>
                      i === selectedWordIdx ? { ...w, end: v } : w
                    );
                    onCommitWords(next, true);
                  }}
                  className="w-14 h-6 px-1.5 rounded bg-card border border-hairline font-mono text-[10.5px] text-text"
                />
              </label>
            </div>
          ) : (
            <span className="text-text-tertiary">Click any word pill on the timeline to adjust exact In / Out seconds.</span>
          )}
          {hasCustomWordEdits && onResetWordEdits && (
            <button
              type="button"
              onClick={onResetWordEdits}
              className="text-[10px] text-amber-400 hover:underline cursor-pointer shrink-0"
            >
              Reset timeline edits
            </button>
          )}
        </div>
      )}

      {/* TOOLBAR ROW 2 */}
      <div
        data-testid="timeline-zoom-controls"
        className="px-3 py-1.5 flex items-center justify-between gap-2 border-b border-line/60 shrink-0"
      >
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setPxPerSec((p) => Math.max(MIN_PX_PER_SEC, Math.round(p * 0.78)))}
            title="Zoom out"
            className="w-6 h-6 rounded hover:bg-hover text-text-secondary hover:text-text flex items-center justify-center cursor-pointer"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <input
            type="range"
            aria-label="Timeline zoom"
            min={MIN_PX_PER_SEC}
            max={MAX_PX_PER_SEC}
            step={4}
            value={pxPerSec}
            onChange={(e) => setPxPerSec(Number(e.target.value))}
            className="w-28 accent-primary cursor-pointer h-1.5"
          />
          <button
            type="button"
            onClick={() => setPxPerSec((p) => Math.min(MAX_PX_PER_SEC, Math.round(p * 1.25)))}
            title="Zoom in"
            className="w-6 h-6 rounded hover:bg-hover text-text-secondary hover:text-text flex items-center justify-center cursor-pointer"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={handleFitToView}
            title="Fit full clip in timeline"
            className="w-6 h-6 rounded hover:bg-hover text-text-secondary hover:text-text flex items-center justify-center cursor-pointer"
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="flex items-center gap-2 min-w-0">
          {selectedWord ? (
            <span className="text-[10px] text-text-tertiary truncate">
              Double-click to rename · Drag body or edges
            </span>
          ) : (
            <span className="text-[10px] text-text-tertiary truncate">
              Click a word to edit timing
            </span>
          )}
          {isAlphaExportMode && (
            <button
              type="button"
              onClick={onToggleCheckerboard}
              className={cn(
                "h-5 px-1.5 rounded text-[9.5px] font-medium cursor-pointer border shrink-0",
                showCheckerboard
                  ? "border-primary/40 bg-primary/15 text-primary"
                  : "border-hairline text-text-muted hover:text-text"
              )}
            >
              Alpha Grid
            </button>
          )}
        </div>
      </div>

      {/* MULTI-TRACK TIMELINE BODY */}
      <div className="flex-1 min-h-0 flex overflow-hidden bg-canvas/55">
        <div className="w-[92px] shrink-0 border-r border-line/80 bg-panel flex flex-col overflow-hidden z-20">
          <div className="h-7 border-b border-line/60 bg-recessed/30 shrink-0" />
          <div className="h-[62px] border-b border-line/50 px-2.5 flex items-center gap-1.5 shrink-0">
            <Type className="w-3.5 h-3.5 text-primary shrink-0" />
            <span className="text-[11.5px] font-semibold text-text truncate">Captions</span>
          </div>
          <div className="h-[48px] border-b border-line/50 px-2.5 flex items-center gap-1.5 shrink-0">
            <Play className="w-3 h-3 text-text-secondary fill-current shrink-0" />
            <span className="text-[11.5px] font-medium text-text-secondary truncate">Video</span>
          </div>
          <div className="h-[54px] border-b border-line/50 px-2.5 flex items-center gap-1.5 shrink-0">
            <Music2 className="w-3.5 h-3.5 text-text-secondary shrink-0" />
            <span className="text-[11.5px] font-medium text-text-secondary truncate">Audio</span>
          </div>
          {showBrollLane && (
            <div className="h-[34px] border-b border-line/50 px-2.5 flex items-center gap-1.5 shrink-0">
              <Film className="w-3 h-3 text-sky-400 shrink-0" />
              <span className="text-[10.5px] font-medium text-text-secondary truncate">B-Roll</span>
            </div>
          )}
          {showSfxLane && (
            <div className="h-[30px] border-b border-line/50 px-2.5 flex items-center gap-1.5 shrink-0">
              <Volume2 className="w-3 h-3 text-amber-400 shrink-0" />
              <span className="text-[10.5px] font-medium text-text-secondary truncate">SFX</span>
            </div>
          )}
        </div>

        <div
          ref={scrollRef}
          onWheel={(e) => {
            if (e.ctrlKey || e.metaKey) {
              e.preventDefault();
              const factor = e.deltaY < 0 ? 1.15 : 0.87;
              setPxPerSec((p) => Math.max(MIN_PX_PER_SEC, Math.min(MAX_PX_PER_SEC, Math.round(p * factor))));
            }
          }}
          className="flex-1 min-w-0 overflow-x-auto overflow-y-auto relative"
        >
          <div
            ref={trackCanvasRef}
            data-testid="caption-timeline-track"
            style={{ width: `${timelineWidthPx}px` }}
            onPointerDown={(e) => {
              if ((e.target as HTMLElement).dataset.noScrub === "1") return;
              beginDrag(e, { kind: "scrub" });
              onSeekClipTime(clientXToRelSec(e.clientX));
            }}
            onPointerMove={handlePointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            className={cn(
              "relative min-h-full touch-none",
              dragKind === "word_move" || dragKind === "line_move" || dragKind === "broll_move" || dragKind === "sfx_move"
                ? "cursor-grabbing"
                : dragKind === "word_left" ||
                  dragKind === "word_right" ||
                  dragKind === "trim_in" ||
                  dragKind === "trim_out" ||
                  dragKind === "broll_left" ||
                  dragKind === "broll_right"
                ? "cursor-ew-resize"
                : "cursor-pointer"
            )}
          >
            {dragBadge && (
              <div
                data-testid="timeline-drag-badge"
                style={{ left: `${Math.max(54, Math.min(timelineWidthPx - 54, dragBadge.xPx))}px` }}
                className="absolute top-0.5 -translate-x-1/2 px-2 py-0.5 rounded bg-primary text-[9.5px] font-mono font-semibold text-white whitespace-nowrap pointer-events-none z-40 shadow-lg"
              >
                {dragBadge.label}
              </div>
            )}

            {snapGuideRelSec !== null && (
              <div
                data-testid="timeline-snap-guide"
                style={{ left: `${relSecToPx(snapGuideRelSec)}px` }}
                className="absolute inset-y-0 w-px bg-amber-300 shadow-[0_0_8px_rgba(252,211,77,0.95)] pointer-events-none z-30"
              />
            )}

            <div className="h-7 border-b border-line/60 bg-recessed/30 relative">
              {rulerTicks.map((t) => (
                <div
                  key={t}
                  style={{ left: `${relSecToPx(t)}px` }}
                  className="absolute top-0 bottom-0 border-l border-hairline/70 pl-1.5 flex items-center pointer-events-none"
                >
                  <span className="text-[10px] font-mono tabular-nums text-text-tertiary whitespace-nowrap">
                    {formatRulerTime(t)}
                  </span>
                </div>
              ))}
            </div>

            {/* TRACK 1: T CAPTIONS */}
            <div className="h-[62px] border-b border-line/50 relative bg-panel/40">
              {rulerTicks.map((t) => (
                <div
                  key={`g_${t}`}
                  style={{ left: `${relSecToPx(t)}px` }}
                  className="absolute inset-y-0 border-l border-white/[0.03] pointer-events-none"
                />
              ))}

              {captionLaneMode === "word"
                ? edlWords.map((w, idx) => {
                    const leftPx = relSecToPx(w.start);
                    const widthPx = Math.max(12, relSecToPx(Math.max(MIN_WORD_DUR, w.end - w.start)) - 2);
                    const wKey = w.key || `${w.word}_${w.start.toFixed(2)}`;
                    const role = wordRoles[wKey] || "base";
                    const isStarred = role === "hero" || role === "accent" || role === "serif" || role === "script";
                    const isSelected = selectedWordIdx === idx;
                    const isActive = currentRelSec >= w.start - 0.02 && currentRelSec <= w.end + 0.02;
                    const isEditing = editingWordIdx === idx;

                    return (
                      <div
                        key={`${wKey}_${idx}`}
                        data-no-scrub="1"
                        style={{ left: `${leftPx}px`, width: `${widthPx}px` }}
                        title={`${w.word} (${formatRulerTime(w.start)} – ${formatRulerTime(w.end)}) · Drag to move, edges to trim, double-click to edit`}
                        onPointerDown={(e) => {
                          if (isEditing) return;
                          e.stopPropagation();
                          setSelectedWordIdx(idx);
                          if (canEditWords) {
                            beginDrag(
                              e,
                              {
                                kind: "word_move",
                                wordIdx: idx,
                                origStart: w.start,
                                origEnd: w.end,
                                downRelSec: clientXToRelSec(e.clientX),
                                origWords: edlWords.map((item) => ({ ...item })),
                                moved: false,
                              },
                              `w_${idx}`
                            );
                          } else {
                            onSeekClipTime(w.start + 0.01);
                          }
                        }}
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          if (!canEditWords) return;
                          setSelectedWordIdx(idx);
                          setEditingWordIdx(idx);
                          setEditingWordDraft(w.word);
                        }}
                        className={cn(
                          "absolute top-2 bottom-2 rounded-[9px] border px-1.5 flex flex-col justify-center overflow-hidden group transition-all",
                          isSelected
                            ? "bg-primary text-white border-white/25 shadow-[0_4px_16px_rgba(124,92,255,0.45),inset_0_1px_0_rgba(255,255,255,0.28)] z-20 cursor-grab active:cursor-grabbing"
                            : isActive
                            ? "bg-primary/35 text-white border-primary/70 shadow-[inset_0_1px_0_rgba(255,255,255,0.16)] z-10 cursor-grab"
                            : "bg-white/[0.06] text-text border-white/[0.1] hover:bg-white/[0.1] hover:border-white/[0.18] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] cursor-grab"
                        )}
                      >
                        {canEditWords && !isEditing && widthPx >= 18 && (
                          <div
                            data-no-scrub="1"
                            onPointerDown={(e) => {
                              e.stopPropagation();
                              setSelectedWordIdx(idx);
                              beginDrag(
                                e,
                                {
                                  kind: "word_left",
                                  wordIdx: idx,
                                  origStart: w.start,
                                  origEnd: w.end,
                                  origWords: edlWords.map((item) => ({ ...item })),
                                  moved: false,
                                },
                                `wl_${idx}`
                              );
                            }}
                            className="absolute left-0 inset-y-0 w-2 cursor-ew-resize z-20 hover:bg-white/25 transition-colors"
                          />
                        )}

                        {isEditing ? (
                          <input
                            type="text"
                            autoFocus
                            data-no-scrub="1"
                            value={editingWordDraft}
                            onChange={(e) => setEditingWordDraft(e.target.value)}
                            onBlur={() => handleCommitInlineWordText(idx, editingWordDraft)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                handleCommitInlineWordText(idx, editingWordDraft);
                              } else if (e.key === "Escape") {
                                e.preventDefault();
                                setEditingWordIdx(null);
                              }
                            }}
                            className="w-full h-6 px-1 rounded bg-black/50 text-white text-[11px] font-semibold focus:outline-none border border-white/40"
                          />
                        ) : (
                          <>
                            <div className="flex items-center gap-1 min-w-0 pointer-events-none">
                              {widthPx >= 24 && (
                                <span className="text-[11px] font-semibold truncate leading-tight">
                                  {w.word}
                                </span>
                              )}
                              {isStarred && widthPx >= 28 && (
                                <Star className="w-2.5 h-2.5 text-amber-300 fill-current shrink-0" />
                              )}
                            </div>
                            {isSelected && widthPx >= 54 && (
                              <span className="text-[9px] text-white/80 font-medium leading-none mt-0.5 pointer-events-none flex items-center gap-0.5">
                                <span className="font-serif font-bold">T</span> Text
                              </span>
                            )}
                          </>
                        )}

                        {canEditWords && !isEditing && widthPx >= 18 && (
                          <div
                            data-no-scrub="1"
                            onPointerDown={(e) => {
                              e.stopPropagation();
                              setSelectedWordIdx(idx);
                              beginDrag(
                                e,
                                {
                                  kind: "word_right",
                                  wordIdx: idx,
                                  origStart: w.start,
                                  origEnd: w.end,
                                  origWords: edlWords.map((item) => ({ ...item })),
                                  moved: false,
                                },
                                `wr_${idx}`
                              );
                            }}
                            className="absolute right-0 inset-y-0 w-2 cursor-ew-resize z-20 hover:bg-white/25 transition-colors"
                          />
                        )}
                      </div>
                    );
                  })
                : captionEvents.map((ev) => {
                    const leftPx = relSecToPx(ev.start);
                    const widthPx = Math.max(24, relSecToPx(Math.max(0.15, ev.end - ev.start)) - 3);
                    const isSelected = selectedLineId === ev.id;
                    const isActive = currentRelSec >= ev.start - 0.02 && currentRelSec <= ev.end + 0.02;
                    return (
                      <div
                        key={ev.id}
                        data-no-scrub="1"
                        style={{ left: `${leftPx}px`, width: `${widthPx}px` }}
                        title={`${ev.text} (${formatRulerTime(ev.start)} – ${formatRulerTime(ev.end)}) · Drag to shift line`}
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          setSelectedLineId(ev.id);
                          const memberIndices: number[] = [];
                          const memberStarts: number[] = [];
                          const memberEnds: number[] = [];
                          edlWords.forEach((w, wi) => {
                            const mid = (w.start + w.end) * 0.5;
                            if (mid >= ev.start - 0.05 && mid <= ev.end + 0.05) {
                              memberIndices.push(wi);
                              memberStarts.push(w.start);
                              memberEnds.push(w.end);
                            }
                          });
                          if (canEditWords && memberIndices.length > 0) {
                            beginDrag(
                              e,
                              {
                                kind: "line_move",
                                wordIndices: memberIndices,
                                origStarts: memberStarts,
                                origEnds: memberEnds,
                                downRelSec: clientXToRelSec(e.clientX),
                                origWords: edlWords.map((item) => ({ ...item })),
                                moved: false,
                              },
                              ev.id
                            );
                          } else {
                            onSeekClipTime(ev.start + 0.01);
                          }
                        }}
                        className={cn(
                          "absolute top-2 bottom-2 rounded-lg border px-2 flex flex-col justify-center overflow-hidden cursor-grab active:cursor-grabbing transition-colors",
                          isSelected
                            ? "bg-primary text-white border-primary-hover shadow-[0_0_12px_rgba(139,92,246,0.45)] z-20"
                            : isActive
                            ? "bg-primary/35 text-white border-primary/80 z-10"
                            : "bg-primary/14 text-text border-primary/30 hover:bg-primary/24"
                        )}
                      >
                        <span className="text-[11px] font-semibold truncate pointer-events-none">{ev.text}</span>
                        {widthPx >= 64 && (
                          <span className="text-[9px] text-white/70 pointer-events-none">
                            {formatRulerTime(ev.start)} – {formatRulerTime(ev.end)}
                          </span>
                        )}
                      </div>
                    );
                  })}
            </div>

            {/* TRACK 2: VIDEO FILMSTRIP */}
            <div className="h-[48px] border-b border-line/50 relative bg-[#0c0d12] overflow-hidden">
              <div
                style={{ width: `${relSecToPx(safeNetDuration)}px` }}
                className="absolute inset-y-1 left-0 rounded-md overflow-hidden border border-white/10 flex bg-black"
              >
                {filmstripFrames.length > 0 ? (
                  filmstripFrames.map((src, i) => (
                    <img
                      key={i}
                      src={src}
                      alt=""
                      draggable={false}
                      style={{ width: `${100 / filmstripFrames.length}%` }}
                      className="h-full object-cover border-r border-black/50 last:border-r-0 pointer-events-none opacity-90"
                    />
                  ))
                ) : (
                  <div
                    className="w-full h-full opacity-60 pointer-events-none"
                    style={{
                      backgroundImage:
                        "repeating-linear-gradient(90deg, rgba(139,92,246,0.14) 0px, rgba(139,92,246,0.14) 48px, rgba(0,0,0,0.65) 48px, rgba(0,0,0,0.65) 50px)",
                    }}
                  />
                )}
              </div>

              <span className="absolute left-1.5 top-2 px-1.5 py-0.5 rounded bg-black/75 border border-white/10 text-[9px] font-medium text-white/85 pointer-events-none z-10">
                Video
              </span>

              {tightenCuts &&
                excisedSpans
                  .filter((sp) => !sp.disabled)
                  .map((sp, i) => {
                    const l = relSecToPx(Math.max(0, sp.start - clipStart));
                    const w = Math.max(4, relSecToPx(sp.end - sp.start));
                    return (
                      <div
                        key={i}
                        style={{
                          left: `${l}px`,
                          width: `${w}px`,
                          backgroundImage:
                            "repeating-linear-gradient(-45deg, rgba(244,63,94,0.55), rgba(244,63,94,0.55) 3px, transparent 3px, transparent 6px)",
                        }}
                        title={`Cut dead air (${(sp.end - sp.start).toFixed(1)}s)`}
                        className="absolute inset-y-1 border-x border-rose-500/70 pointer-events-none z-10"
                      />
                    );
                  })}

              <div
                role="slider"
                aria-label="Trim In"
                aria-valuenow={clipStart}
                data-testid="timeline-trim-in"
                data-no-scrub="1"
                onPointerDown={(e) => beginDrag(e, { kind: "trim_in", origClipStart: clipStart, downX: e.clientX })}
                style={{ left: "0px" }}
                title={`In: ${formatTimestamp(clipStart, hours)} (drag to trim start)`}
                className="absolute inset-y-1 w-2.5 cursor-ew-resize z-20 bg-primary/80 hover:bg-primary rounded-l flex items-center justify-center"
              >
                <span className="w-px h-3.5 bg-white/90 pointer-events-none" />
              </div>

              <div
                role="slider"
                aria-label="Trim Out"
                aria-valuenow={clipEnd}
                data-testid="timeline-trim-out"
                data-no-scrub="1"
                onPointerDown={(e) => beginDrag(e, { kind: "trim_out", origClipEnd: clipEnd, downX: e.clientX })}
                style={{ left: `${Math.max(8, relSecToPx(safeNetDuration) - 10)}px` }}
                title={`Out: ${formatTimestamp(clipEnd, hours)} (drag to trim end)`}
                className="absolute inset-y-1 w-2.5 cursor-ew-resize z-20 bg-primary/80 hover:bg-primary rounded-r flex items-center justify-center"
              >
                <span className="w-px h-3.5 bg-white/90 pointer-events-none" />
              </div>
            </div>

            {/* TRACK 3: AUDIO WAVEFORM */}
            <div className="h-[54px] border-b border-line/50 relative bg-primary/[0.06] overflow-hidden">
              <svg
                width={relSecToPx(safeNetDuration)}
                height={52}
                viewBox={`0 0 ${waveformPeaks.length * 3} 52`}
                preserveAspectRatio="none"
                className="absolute left-0 top-0 bottom-0 h-full pointer-events-none"
              >
                <line x1={0} y1={26} x2={waveformPeaks.length * 3} y2={26} stroke="rgba(167,139,250,0.18)" strokeWidth="1" />
                {waveformPeaks.map((amp, i) => {
                  const h = Math.max(2, amp * 44);
                  const y = 26 - h / 2;
                  return (
                    <rect
                      key={i}
                      x={i * 3}
                      y={y}
                      width={2}
                      height={h}
                      rx={1}
                      fill={amp > 0.55 ? "rgba(167,139,250,0.78)" : "rgba(148,163,184,0.52)"}
                    />
                  );
                })}
              </svg>
            </div>

            {showBrollLane && (
              <div data-testid="timeline-broll-lane" className="h-[34px] border-b border-line/50 relative bg-white/[0.02]">
                {brollPlacements.map((br) => {
                  const l = relSecToPx(br.timeline_start);
                  const w = Math.max(20, relSecToPx(br.timeline_end - br.timeline_start));
                  const isPlain = Boolean(br.is_plain_background);
                  const isBeingDragged = activeDragId === br.id;
                  return (
                    <div
                      key={br.id}
                      data-testid={`timeline-broll-block-${br.id}`}
                      data-no-scrub="1"
                      onPointerDown={(e) =>
                        beginDrag(
                          e,
                          {
                            kind: "broll_move",
                            id: br.id,
                            origStart: br.timeline_start,
                            origEnd: br.timeline_end,
                            downRelSec: clientXToRelSec(e.clientX),
                            moved: false,
                          },
                          br.id
                        )
                      }
                      style={{ left: `${l}px`, width: `${w}px` }}
                      title={`${br.label || br.filename || "B-Roll"} (${br.timeline_start.toFixed(1)}s–${br.timeline_end.toFixed(1)}s)`}
                      className={cn(
                        "absolute top-1 bottom-1 rounded border flex items-center justify-between cursor-grab active:cursor-grabbing group transition-colors",
                        isPlain
                          ? "bg-emerald-500/30 border-emerald-400/75 hover:bg-emerald-500/45"
                          : "bg-sky-500/35 border-sky-400/70 hover:bg-sky-500/50",
                        isBeingDragged && "ring-1 ring-white z-20"
                      )}
                    >
                      {onUpdateBrollPlacement && (
                        <span
                          data-testid={`timeline-broll-left-${br.id}`}
                          data-no-scrub="1"
                          onPointerDown={(e) =>
                            beginDrag(e, { kind: "broll_left", id: br.id, origStart: br.timeline_start, origEnd: br.timeline_end }, br.id)
                          }
                          className="absolute -left-1 inset-y-0 w-2.5 cursor-ew-resize z-20"
                        />
                      )}
                      <span className="text-[9.5px] text-white/95 truncate px-1.5 flex items-center gap-1 pointer-events-none">
                        <Film className="w-2.5 h-2.5 shrink-0" />
                        <span className="truncate">{br.label || br.filename || "B-Roll"}</span>
                      </span>
                      {onUpdateBrollPlacement && (
                        <span
                          data-testid={`timeline-broll-right-${br.id}`}
                          data-no-scrub="1"
                          onPointerDown={(e) =>
                            beginDrag(e, { kind: "broll_right", id: br.id, origStart: br.timeline_start, origEnd: br.timeline_end }, br.id)
                          }
                          className="absolute -right-1 inset-y-0 w-2.5 cursor-ew-resize z-20"
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {showSfxLane && (
              <div data-testid="timeline-sfx-lane" className="h-[30px] border-b border-line/50 relative bg-white/[0.02] flex items-center">
                {sfxCues.length === 0 ? (
                  <span className="px-2 text-[9.5px] text-text-tertiary flex items-center gap-1 pointer-events-none">
                    <Volume2 className="w-3 h-3" /> MusicMaster Ready
                  </span>
                ) : (
                  sfxCues.map((cue) => {
                    const l = relSecToPx(cue.time_sec);
                    const role = String(cue.role || "whoosh").toLowerCase();
                    const dotColor = SFX_ROLE_COLORS[role] || "#F59E0B";
                    const isHov = hoveredCueId === cue.id || activeDragId === cue.id;
                    return (
                      <div
                        key={cue.id}
                        data-no-scrub="1"
                        onMouseEnter={() => setHoveredCueId(cue.id)}
                        onMouseLeave={() => setHoveredCueId(null)}
                        style={{ left: `${l}px` }}
                        className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 z-20 flex items-center"
                      >
                        <button
                          type="button"
                          data-testid={`timeline-sfx-pip-${cue.id}`}
                          data-no-scrub="1"
                          onPointerDown={(e) => {
                            if (e.button !== 0) return;
                            beginDrag(
                              e,
                              { kind: "sfx_move", id: cue.id, origTimeSec: cue.time_sec, downRelSec: clientXToRelSec(e.clientX), moved: false },
                              cue.id
                            );
                          }}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            onDeleteSfxCue?.(cue.id);
                          }}
                          title={`${cue.filename || cue.asset_id} (${role} · ${cue.time_sec.toFixed(1)}s)`}
                          style={{ backgroundColor: cue.muted ? "#475569" : dotColor }}
                          className={cn(
                            "w-2.5 h-2.5 rotate-45 rounded-[2px] border border-black/60 shadow transition-transform cursor-grab active:cursor-grabbing",
                            cue.muted ? "opacity-40" : "hover:scale-125"
                          )}
                        />
                        {isHov && onDeleteSfxCue && dragKind !== "sfx_move" && (
                          <button
                            type="button"
                            data-no-scrub="1"
                            onClick={(e) => {
                              e.stopPropagation();
                              onDeleteSfxCue(cue.id);
                            }}
                            title="Remove SFX cue"
                            className="ml-1 w-3.5 h-3.5 rounded-full bg-black/90 text-rose-400 hover:text-white flex items-center justify-center cursor-pointer"
                          >
                            <X className="w-2.5 h-2.5" />
                          </button>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            )}

            <div
              style={{ left: `${playheadPx}px` }}
              className="absolute top-0 bottom-0 pointer-events-none z-30"
            >
              <div className="w-3 h-2.5 -translate-x-1/2 rounded-b-sm bg-white shadow-[0_0_8px_rgba(255,255,255,0.85)]" />
              <div className="w-[1.5px] -translate-x-1/2 h-full bg-white shadow-[0_0_6px_rgba(255,255,255,0.75)]" />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
