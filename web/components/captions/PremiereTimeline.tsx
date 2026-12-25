"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Play,
  Pause,
  MousePointer2,
  Scissors,
  ArrowLeftRight,
  Hand,
  Magnet,
  Link2,
  Lock,
  Unlock,
  Eye,
  EyeOff,
  Volume2,
  VolumeX,
  Undo2,
  Redo2,
  Trash2,
  ZoomIn,
  ZoomOut,
  Maximize2,
  LocateFixed,
  Film,
  Music2,
  Sparkles,
  RotateCcw,
} from "lucide-react";
import type { BrollPlacement, SfxCue } from "@/lib/types";
import type { RawCaptionWord, WordRole } from "@/lib/captions/roles";
import {
  MAX_NLE_PX_PER_SEC,
  MIN_NLE_PX_PER_SEC,
  computeAnchoredZoom,
  formatPremiereTimecode,
  pxToTime,
  timeToPx,
  type CaptionClip,
  type CaptionTrackMode,
  type SequenceSegment,
  type SequenceState,
  type SequenceTrackId,
  type TimelineTool,
  type TrackHeaderState,
} from "@/lib/captions/sequenceModel";
import {
  drawSegmentWaveformCanvas,
  getCachedWaveform,
  loadWaveformPyramid,
  type WaveformPyramid,
} from "@/lib/captions/waveformEngine";
import { cn } from "@/lib/utils";

export interface PremiereTimelineProps {
  sequence: SequenceState;
  totalDuration: number;
  playheadSeqSec: number;
  isPlaying: boolean;
  mediaUrl?: string;
  wordRoles?: Record<string, WordRole>;
  edlWords?: RawCaptionWord[];
  brollPlacements: BrollPlacement[];
  sfxCues: SfxCue[];
  musicMasterEnabled: boolean;
  canUndo: boolean;
  canRedo: boolean;
  onTogglePlay: () => void;
  onSeekSeq: (seqSec: number) => void;
  onSetPlaybackRate?: (rate: number) => void;
  onSplitAtTime: (seqSec: number, opts?: { targetTrack?: SequenceTrackId | "ALL_TARGETED"; altBypassLink?: boolean }) => void;
  onDeleteSelection: (
    selectedIds: string[],
    opts?: { mode?: "ripple" | "lift"; deleteCaptionsOnly?: boolean; deleteVideoOnly?: boolean }
  ) => void;
  onTrimSegmentEdge: (segId: string, edge: "left" | "right", newSeqSec: number) => void;
  onEditCaptionText: (clipId: string, nextText: string) => void;
  onToggleSegmentLink: (segId: string) => void;
  onRestoreAllDeletedWords: () => void;
  onSetCaptionMode: (mode: CaptionTrackMode) => void;
  onToggleLinkedSelection: () => void;
  onUpdateTrackHeader: (trackId: SequenceTrackId, patch: Partial<TrackHeaderState>) => void;
  onUndo: () => void;
  onRedo: () => void;
  onUpdateBrollPlacement?: (placementId: string, nextStart: number, nextEnd: number) => void;
  onUpdateSfxCueTime?: (cueId: string, nextTimeSec: number) => void;
}

interface ContextMenuState {
  x: number;
  y: number;
  clipId: string;
  track: SequenceTrackId;
}

const LOG_MIN_ZOOM = Math.log(MIN_NLE_PX_PER_SEC);
const LOG_MAX_ZOOM = Math.log(MAX_NLE_PX_PER_SEC);

function zoomToSlider(pps: number): number {
  const clamped = Math.max(MIN_NLE_PX_PER_SEC, Math.min(MAX_NLE_PX_PER_SEC, pps));
  return ((Math.log(clamped) - LOG_MIN_ZOOM) / (LOG_MAX_ZOOM - LOG_MIN_ZOOM)) * 100;
}

function sliderToZoom(val: number): number {
  const frac = Math.max(0, Math.min(1, val / 100));
  return Math.exp(LOG_MIN_ZOOM + frac * (LOG_MAX_ZOOM - LOG_MIN_ZOOM));
}

function chooseRulerStep(pxPerSec: number): { major: number; minorDivs: number } {
  if (pxPerSec >= 600) return { major: 0.1, minorDivs: 3 };
  if (pxPerSec >= 300) return { major: 0.2, minorDivs: 2 };
  if (pxPerSec >= 140) return { major: 0.5, minorDivs: 5 };
  if (pxPerSec >= 65) return { major: 1, minorDivs: 5 };
  if (pxPerSec >= 32) return { major: 2, minorDivs: 4 };
  if (pxPerSec >= 18) return { major: 5, minorDivs: 5 };
  return { major: 10, minorDivs: 5 };
}

function formatRulerTick(sec: number, majorStep: number): string {
  const s = Math.max(0, sec);
  const mins = Math.floor(s / 60);
  const rem = s - mins * 60;
  if (majorStep < 1) {
    return `${mins}:${rem.toFixed(1).padStart(4, "0")}`;
  }
  return `${mins}:${String(Math.floor(rem + 1e-4)).padStart(2, "0")}`;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || !(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest("[contenteditable='true']"));
}

/** Virtualized Canvas Waveform slice for a single A1 segment */
const SegmentWaveformCanvas = React.memo(function SegmentWaveformCanvas({
  segment,
  pyramid,
  pxPerSec,
  viewportLeftPx,
  viewportWidthPx,
  muted,
}: {
  segment: SequenceSegment;
  pyramid: WaveformPyramid | null;
  pxPerSec: number;
  viewportLeftPx: number;
  viewportWidthPx: number;
  muted: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const segLeftPx = segment.seq_start * pxPerSec;
  const segRightPx = segment.seq_end * pxPerSec;
  const visLeft = Math.max(segLeftPx, viewportLeftPx - 40);
  const visRight = Math.min(segRightPx, viewportLeftPx + viewportWidthPx + 40);
  const offsetX = Math.max(0, visLeft - segLeftPx);
  const widthPx = Math.max(0, Math.ceil(visRight - visLeft));

  useEffect(() => {
    const c = canvasRef.current;
    if (!c || widthPx <= 0) return;
    drawSegmentWaveformCanvas({
      canvas: c,
      segment,
      pyramid,
      pxPerSec,
      viewportLeftPx,
      viewportWidthPx,
      barColor: "#34D399",
      muted,
    });
  }, [segment, pyramid, pxPerSec, viewportLeftPx, viewportWidthPx, muted, widthPx]);

  if (widthPx <= 0) return null;

  return (
    <canvas
      ref={canvasRef}
      style={{
        position: "absolute",
        left: offsetX,
        top: 0,
        width: widthPx,
        height: "100%",
        pointerEvents: "none",
      }}
    />
  );
});

export function PremiereTimeline({
  sequence,
  totalDuration,
  playheadSeqSec,
  isPlaying,
  mediaUrl,
  wordRoles,
  edlWords,
  brollPlacements,
  sfxCues,
  musicMasterEnabled,
  canUndo,
  canRedo,
  onTogglePlay,
  onSeekSeq,
  onSetPlaybackRate,
  onSplitAtTime,
  onDeleteSelection,
  onTrimSegmentEdge,
  onEditCaptionText,
  onToggleSegmentLink,
  onRestoreAllDeletedWords,
  onSetCaptionMode,
  onToggleLinkedSelection,
  onUpdateTrackHeader,
  onUndo,
  onRedo,
}: PremiereTimelineProps) {
  const safeDur = Math.max(0.5, totalDuration || 1);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const playheadNeedleRef = useRef<HTMLDivElement | null>(null);
  const playheadHeadRef = useRef<HTMLDivElement | null>(null);

  const [tool, setTool] = useState<TimelineTool>("select");
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [autoScroll, setAutoScroll] = useState(true);
  const [pxPerSec, setPxPerSec] = useState<number>(80);
  const [scrollLeft, setScrollLeft] = useState(0);
  const [viewportWidth, setViewportWidth] = useState(900);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [hoverRazor, setHoverRazor] = useState<{ seqSec: number; xPx: number; track: SequenceTrackId } | null>(null);
  const [snapGuideX, setSnapGuideX] = useState<number | null>(null);
  const [editingCapId, setEditingCapId] = useState<string | null>(null);
  const [editingCapDraft, setEditingCapDraft] = useState("");
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [marquee, setMarquee] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [pyramid, setPyramid] = useState<WaveformPyramid | null>(() =>
    mediaUrl ? getCachedWaveform(mediaUrl) : null
  );
  const shuttleRateRef = useRef<number>(1);
  const hasAutoFitRef = useRef<boolean>(false);

  // Active segments per track
  const activeV1 = useMemo(
    () =>
      sequence.segments
        .filter((s) => s.track === "V1" && !s.deleted)
        .sort((a, b) => a.seq_start - b.seq_start),
    [sequence.segments]
  );
  const activeA1 = useMemo(
    () =>
      sequence.segments
        .filter((s) => s.track === "A1" && !s.deleted)
        .sort((a, b) => a.seq_start - b.seq_start),
    [sequence.segments]
  );
  const activeCaptions = useMemo(
    () => sequence.captions.filter((c) => !c.deleted).sort((a, b) => a.seq_start - b.seq_start),
    [sequence.captions]
  );

  // Decode high-res Web Audio PCM waveform pyramid once per loaded video URL
  useEffect(() => {
    if (!mediaUrl) {
      setPyramid(null);
      return;
    }
    const cached = getCachedWaveform(mediaUrl);
    if (cached) {
      setPyramid(cached);
      return;
    }
    let cancelled = false;
    void loadWaveformPyramid(mediaUrl).then((res) => {
      if (!cancelled && res) setPyramid(res);
    });
    return () => {
      cancelled = true;
    };
  }, [mediaUrl]);

  // Measure timeline viewport width
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const update = () => setViewportWidth(Math.max(300, el.clientWidth));
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Auto-fit once when clip loads so the entire clip fills the full-width timeline cleanly
  const handleFitSequence = useCallback(() => {
    const usableW = Math.max(320, viewportWidth - 48);
    const fitPps = Math.max(MIN_NLE_PX_PER_SEC, Math.min(240, usableW / safeDur));
    setPxPerSec(fitPps);
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollLeft = 0;
      setScrollLeft(0);
    }
  }, [viewportWidth, safeDur]);

  useEffect(() => {
    if (!hasAutoFitRef.current && viewportWidth > 320 && safeDur > 0.5) {
      hasAutoFitRef.current = true;
      handleFitSequence();
    }
  }, [viewportWidth, safeDur, handleFitSequence]);

  // Direct 60fps DOM playhead needle transform (avoids full timeline React re-renders)
  useEffect(() => {
    const x = timeToPx(playheadSeqSec, pxPerSec);
    if (playheadNeedleRef.current) {
      playheadNeedleRef.current.style.transform = `translate3d(${x}px, 0, 0)`;
    }
    if (playheadHeadRef.current) {
      playheadHeadRef.current.style.transform = `translate3d(${x}px, 0, 0)`;
    }
    // Auto-scroll page-turn while playing zoomed in
    const sc = scrollContainerRef.current;
    if (isPlaying && autoScroll && sc) {
      const rightEdge = sc.scrollLeft + sc.clientWidth - 40;
      const leftEdge = sc.scrollLeft + 20;
      if (x > rightEdge || x < leftEdge) {
        const nextLeft = Math.max(0, x - sc.clientWidth * 0.2);
        sc.scrollLeft = nextLeft;
        setScrollLeft(nextLeft);
      }
    }
  }, [playheadSeqSec, pxPerSec, isPlaying, autoScroll]);

  // Snap targets: playhead, V1 cut boundaries, and Whisper word boundaries
  const snapTargets = useMemo(() => {
    const pts = new Set<number>([0, Number(safeDur.toFixed(3)), Number(playheadSeqSec.toFixed(3))]);
    for (const seg of activeV1) {
      pts.add(Number(seg.seq_start.toFixed(3)));
      pts.add(Number(seg.seq_end.toFixed(3)));
    }
    for (const w of edlWords || []) {
      pts.add(Number(w.start.toFixed(3)));
      pts.add(Number(w.end.toFixed(3)));
    }
    return Array.from(pts).sort((a, b) => a - b);
  }, [safeDur, playheadSeqSec, activeV1, edlWords]);

  const snapSeqTime = useCallback(
    (rawSec: number, bypassSnap: boolean): { sec: number; snappedX: number | null } => {
      const clamped = Math.max(0, Math.min(safeDur, rawSec));
      if (!snapEnabled || bypassSnap) return { sec: clamped, snappedX: null };
      const thresholdSec = 8 / Math.max(15, pxPerSec);
      let best: number | null = null;
      let bestDist = thresholdSec;
      for (const t of snapTargets) {
        const d = Math.abs(t - clamped);
        if (d <= bestDist) {
          bestDist = d;
          best = t;
        }
      }
      if (best !== null) {
        return { sec: best, snappedX: timeToPx(best, pxPerSec) };
      }
      return { sec: clamped, snappedX: null };
    },
    [safeDur, snapEnabled, pxPerSec, snapTargets]
  );

  // Anchored zoom helper
  const applyAnchoredZoom = useCallback(
    (targetPps: number, anchorViewportX?: number) => {
      const sc = scrollContainerRef.current;
      const curScroll = sc ? sc.scrollLeft : scrollLeft;
      const anchorX =
        anchorViewportX !== undefined
          ? anchorViewportX
          : Math.max(0, Math.min(viewportWidth, timeToPx(playheadSeqSec, pxPerSec) - curScroll));
      const { pxPerSec: nextPps, scrollLeft: nextScroll } = computeAnchoredZoom({
        currentPxPerSec: pxPerSec,
        targetPxPerSec: targetPps,
        currentScrollLeft: curScroll,
        anchorViewportX: anchorX,
        viewportWidth,
        totalDuration: safeDur,
      });
      setPxPerSec(nextPps);
      requestAnimationFrame(() => {
        if (scrollContainerRef.current) {
          scrollContainerRef.current.scrollLeft = nextScroll;
          setScrollLeft(nextScroll);
        }
      });
    },
    [pxPerSec, scrollLeft, viewportWidth, playheadSeqSec, safeDur]
  );

  // Wheel zoom (Ctrl/Cmd/Alt + Wheel) + horizontal trackpad scroll
  const handleWheel = useCallback(
    (e: React.WheelEvent<HTMLDivElement>) => {
      if (e.ctrlKey || e.metaKey || e.altKey) {
        e.preventDefault();
        const sc = scrollContainerRef.current;
        if (!sc) return;
        const rect = sc.getBoundingClientRect();
        const anchorX = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
        const factor = e.deltaY < 0 ? 1.22 : 1 / 1.22;
        applyAnchoredZoom(pxPerSec * factor, anchorX);
      }
    },
    [applyAnchoredZoom, pxPerSec]
  );

  // Close context menu on outside click
  useEffect(() => {
    if (!contextMenu) return;
    const onDown = () => setContextMenu(null);
    window.addEventListener("pointerdown", onDown);
    return () => window.removeEventListener("pointerdown", onDown);
  }, [contextMenu]);

  // Global Premiere Pro keyboard shortcuts (strictly disabled inside text inputs)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isEditableTarget(e.target)) return;
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();

      if (mod && k === "z") {
        e.preventDefault();
        if (e.shiftKey) onRedo();
        else onUndo();
        return;
      }
      if (mod && k === "y") {
        e.preventDefault();
        onRedo();
        return;
      }
      if (mod && k === "k") {
        e.preventDefault();
        onSplitAtTime(playheadSeqSec, { targetTrack: "ALL_TARGETED" });
        return;
      }
      if (mod) return;

      if (e.code === "Space") {
        e.preventDefault();
        onTogglePlay();
        return;
      }
      if (k === "v") {
        setTool("select");
        return;
      }
      if (k === "c") {
        setTool("razor");
        return;
      }
      if (k === "b") {
        setTool("ripple");
        return;
      }
      if (k === "h") {
        setTool("hand");
        return;
      }
      if (k === "s") {
        setSnapEnabled((p) => !p);
        return;
      }
      if (e.key === "=" || e.key === "+") {
        e.preventDefault();
        applyAnchoredZoom(pxPerSec * 1.35);
        return;
      }
      if (e.key === "-") {
        e.preventDefault();
        applyAnchoredZoom(pxPerSec / 1.35);
        return;
      }
      if (e.key === "\\") {
        e.preventDefault();
        handleFitSequence();
        return;
      }
      if (e.key === "Delete" || e.key === "Backspace") {
        if (selectedIds.length > 0) {
          e.preventDefault();
          const mode = e.shiftKey || e.altKey ? "ripple" : "ripple";
          onDeleteSelection(selectedIds, { mode });
          setSelectedIds([]);
        }
        return;
      }
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        const step = e.shiftKey ? 10 / 30 : 1 / 30;
        onSeekSeq(Math.max(0, playheadSeqSec - step));
        return;
      }
      if (e.key === "ArrowRight") {
        e.preventDefault();
        const step = e.shiftKey ? 10 / 30 : 1 / 30;
        onSeekSeq(Math.min(safeDur, playheadSeqSec + step));
        return;
      }
      if (k === "k") {
        e.preventDefault();
        shuttleRateRef.current = 1;
        onSetPlaybackRate?.(1);
        if (isPlaying) onTogglePlay();
        return;
      }
      if (k === "l") {
        e.preventDefault();
        const nextRate = isPlaying ? Math.min(4, shuttleRateRef.current * 1.5) : 1;
        shuttleRateRef.current = nextRate;
        onSetPlaybackRate?.(nextRate);
        if (!isPlaying) onTogglePlay();
        return;
      }
      if (k === "j") {
        e.preventDefault();
        onSeekSeq(Math.max(0, playheadSeqSec - 1.0));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    onUndo,
    onRedo,
    onSplitAtTime,
    playheadSeqSec,
    onTogglePlay,
    applyAnchoredZoom,
    pxPerSec,
    handleFitSequence,
    selectedIds,
    onDeleteSelection,
    onSeekSeq,
    safeDur,
    isPlaying,
    onSetPlaybackRate,
  ]);

  // Ruler scrubbing via pointer capture
  const handleRulerPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const sc = scrollContainerRef.current;
    if (!sc) return;
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);

    const seekFromClientX = (clientX: number, altKey: boolean) => {
      const rect = sc.getBoundingClientRect();
      const rawSec = pxToTime(sc.scrollLeft + (clientX - rect.left), pxPerSec);
      const { sec } = snapSeqTime(rawSec, altKey);
      onSeekSeq(sec);
    };

    seekFromClientX(e.clientX, e.altKey);

    const onMove = (ev: PointerEvent) => seekFromClientX(ev.clientX, ev.altKey);
    const onUp = () => {
      target.releasePointerCapture(e.pointerId);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  // Segment click / Razor split / Selection
  const handleSegmentClick = (e: React.MouseEvent, seg: SequenceSegment) => {
    e.stopPropagation();
    if (tool === "razor") {
      const sc = scrollContainerRef.current;
      if (!sc) return;
      const rect = sc.getBoundingClientRect();
      const rawSec = pxToTime(sc.scrollLeft + (e.clientX - rect.left), pxPerSec);
      const { sec } = snapSeqTime(rawSec, e.altKey);
      onSplitAtTime(sec, { targetTrack: seg.track, altBypassLink: e.altKey });
      return;
    }
    if (tool === "hand") return;

    // Selection mode: if Linked Selection is ON, highlight linked V1/A1 sibling too
    const ids = [seg.id];
    if (sequence.linkedSelection && seg.link_group_id && !e.altKey) {
      for (const peer of sequence.segments) {
        if (!peer.deleted && peer.link_group_id === seg.link_group_id && peer.id !== seg.id) {
          ids.push(peer.id);
        }
      }
    }
    if (e.shiftKey) {
      setSelectedIds((prev) => Array.from(new Set([...prev, ...ids])));
    } else {
      setSelectedIds(ids);
    }
  };

  const handleCaptionClick = (e: React.MouseEvent, cap: CaptionClip) => {
    e.stopPropagation();
    if (tool === "razor") {
      const sc = scrollContainerRef.current;
      if (!sc) return;
      const rect = sc.getBoundingClientRect();
      const rawSec = pxToTime(sc.scrollLeft + (e.clientX - rect.left), pxPerSec);
      const { sec } = snapSeqTime(rawSec, e.altKey);
      onSplitAtTime(sec, { targetTrack: "CAPTIONS", altBypassLink: e.altKey });
      return;
    }
    if (tool === "hand") return;
    if (e.shiftKey) {
      setSelectedIds((prev) =>
        prev.includes(cap.id) ? prev.filter((id) => id !== cap.id) : [...prev, cap.id]
      );
    } else {
      setSelectedIds([cap.id]);
    }
  };

  // Edge trim pointer-capture drag (works in Selection V or Ripple B)
  const startEdgeTrim = (e: React.PointerEvent, seg: SequenceSegment, edge: "left" | "right") => {
    e.stopPropagation();
    e.preventDefault();
    if (sequence.tracks[seg.track]?.locked) return;
    const sc = scrollContainerRef.current;
    if (!sc) return;

    const onMove = (ev: PointerEvent) => {
      const rect = sc.getBoundingClientRect();
      const rawSec = pxToTime(sc.scrollLeft + (ev.clientX - rect.left), pxPerSec);
      const { sec, snappedX } = snapSeqTime(rawSec, ev.altKey);
      setSnapGuideX(snappedX);
      onTrimSegmentEdge(seg.id, edge, sec);
    };
    const onUp = () => {
      setSnapGuideX(null);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  // Canvas background pointer down: Hand pan OR Marquee box select
  const handleTracksPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const sc = scrollContainerRef.current;
    if (!sc) return;
    if (e.button === 1 || tool === "hand") {
      e.preventDefault();
      const startX = e.clientX;
      const startScroll = sc.scrollLeft;
      const onMove = (ev: PointerEvent) => {
        sc.scrollLeft = Math.max(0, startScroll - (ev.clientX - startX));
        setScrollLeft(sc.scrollLeft);
      };
      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      return;
    }

    if (tool === "select" && e.button === 0) {
      setSelectedIds([]);
      const rect = sc.getBoundingClientRect();
      const x0 = sc.scrollLeft + (e.clientX - rect.left);
      const y0 = e.clientY - rect.top;
      setMarquee({ x0, y0, x1: x0, y1: y0 });
      const onMove = (ev: PointerEvent) => {
        const x1 = sc.scrollLeft + (ev.clientX - rect.left);
        const y1 = ev.clientY - rect.top;
        setMarquee({ x0, y0, x1, y1 });
        const minT = pxToTime(Math.min(x0, x1), pxPerSec);
        const maxT = pxToTime(Math.max(x0, x1), pxPerSec);
        if (Math.abs(x1 - x0) > 6) {
          const hit: string[] = [];
          for (const c of activeCaptions) {
            if (c.seq_end >= minT && c.seq_start <= maxT) hit.push(c.id);
          }
          for (const s of [...activeV1, ...activeA1]) {
            if (s.seq_end >= minT && s.seq_start <= maxT) hit.push(s.id);
          }
          setSelectedIds(hit);
        }
      };
      const onUp = () => {
        setMarquee(null);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    }
  };

  // Razor hover preview tracking
  const handleTrackMouseMove = (e: React.MouseEvent, track: SequenceTrackId) => {
    if (tool !== "razor") {
      if (hoverRazor) setHoverRazor(null);
      return;
    }
    const sc = scrollContainerRef.current;
    if (!sc) return;
    const rect = sc.getBoundingClientRect();
    const rawSec = pxToTime(sc.scrollLeft + (e.clientX - rect.left), pxPerSec);
    const { sec } = snapSeqTime(rawSec, e.altKey);
    setHoverRazor({ seqSec: sec, xPx: timeToPx(sec, pxPerSec), track });
  };

  // Ruler ticks (virtualized to visible viewport)
  const totalCanvasWidth = Math.max(viewportWidth, Math.ceil(timeToPx(safeDur, pxPerSec) + 120));
  const { major: majorStep, minorDivs } = useMemo(() => chooseRulerStep(pxPerSec), [pxPerSec]);
  const rulerTicks = useMemo(() => {
    const startSec = Math.max(0, Math.floor(pxToTime(scrollLeft - 80, pxPerSec) / majorStep) * majorStep);
    const endSec = Math.min(safeDur + majorStep, pxToTime(scrollLeft + viewportWidth + 120, pxPerSec));
    const list: Array<{ sec: number; x: number; major: boolean; label?: string }> = [];
    const minorStep = majorStep / minorDivs;
    const maxSteps = 400;
    let count = 0;
    for (let t = startSec; t <= endSec && count < maxSteps; t += minorStep) {
      const rounded = Math.round(t * 1000) / 1000;
      const isMajor = Math.abs(rounded / majorStep - Math.round(rounded / majorStep)) < 0.02;
      list.push({
        sec: rounded,
        x: timeToPx(rounded, pxPerSec),
        major: isMajor,
        label: isMajor ? formatRulerTick(rounded, majorStep) : undefined,
      });
      count++;
    }
    return list;
  }, [scrollLeft, viewportWidth, pxPerSec, majorStep, minorDivs, safeDur]);

  // Dual-Handle Premiere Bottom Zoom Scrollbar math
  const barTrackRef = useRef<HTMLDivElement | null>(null);
  const viewFracStart = Math.max(0, Math.min(1, scrollLeft / Math.max(1, totalCanvasWidth)));
  const viewFracWidth = Math.max(0.05, Math.min(1 - viewFracStart, viewportWidth / Math.max(1, totalCanvasWidth)));

  const startZoomBarDrag = (e: React.PointerEvent, kind: "pan" | "left" | "right") => {
    e.preventDefault();
    e.stopPropagation();
    const barEl = barTrackRef.current;
    const sc = scrollContainerRef.current;
    if (!barEl || !sc) return;
    const barW = Math.max(80, barEl.clientWidth);
    const startX = e.clientX;
    const origStart = viewFracStart;
    const origWidth = viewFracWidth;
    const origEnd = origStart + origWidth;

    const onMove = (ev: PointerEvent) => {
      const dxFrac = (ev.clientX - startX) / barW;
      if (kind === "pan") {
        const nextStart = Math.max(0, Math.min(1 - origWidth, origStart + dxFrac));
        const nextScroll = nextStart * totalCanvasWidth;
        sc.scrollLeft = nextScroll;
        setScrollLeft(nextScroll);
      } else if (kind === "left") {
        const nextStart = Math.max(0, Math.min(origEnd - 0.04, origStart + dxFrac));
        const nextFracW = origEnd - nextStart;
        const targetTotalW = viewportWidth / Math.max(0.04, nextFracW);
        const targetPps = Math.max(MIN_NLE_PX_PER_SEC, Math.min(MAX_NLE_PX_PER_SEC, (targetTotalW - 120) / safeDur));
        setPxPerSec(targetPps);
        const nextScroll = Math.max(0, nextStart * (targetPps * safeDur + 120));
        sc.scrollLeft = nextScroll;
        setScrollLeft(nextScroll);
      } else {
        const nextEnd = Math.min(1, Math.max(origStart + 0.04, origEnd + dxFrac));
        const nextFracW = nextEnd - origStart;
        const targetTotalW = viewportWidth / Math.max(0.04, nextFracW);
        const targetPps = Math.max(MIN_NLE_PX_PER_SEC, Math.min(MAX_NLE_PX_PER_SEC, (targetTotalW - 120) / safeDur));
        setPxPerSec(targetPps);
        const nextScroll = Math.max(0, origStart * (targetPps * safeDur + 120));
        sc.scrollLeft = nextScroll;
        setScrollLeft(nextScroll);
      }
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const showBrollTrack = brollPlacements.length > 0;
  const showMusicTrack = musicMasterEnabled;
  const showSfxTrack = sfxCues.length > 0;
  const hasSelection = selectedIds.length > 0;

  return (
    <div
      data-testid="premiere-nle-timeline"
      className="w-full h-full flex flex-col bg-[#111216] border-t border-white/[0.08] select-none overflow-hidden text-[#E5E7EB]"
    >
      {/* TOP SEQUENCE TOOLBAR */}
      <div className="h-[34px] px-2.5 bg-[#16171C] border-b border-white/[0.07] flex items-center justify-between gap-2 shrink-0">
        {/* Left: Transport + Timecode + WORD/LINE mode */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onTogglePlay}
            title="Play / Pause (Space)"
            className="w-6 h-6 rounded-md bg-white/[0.08] hover:bg-white/[0.14] text-white flex items-center justify-center cursor-pointer transition-colors"
          >
            {isPlaying ? <Pause className="w-3 h-3 fill-current" /> : <Play className="w-3 h-3 fill-current ml-0.5" />}
          </button>

          <div
            data-testid="nle-timecode"
            className="font-mono text-[12px] font-semibold tracking-wider text-[#38BDF8] bg-black/40 border border-white/[0.08] rounded px-2 py-0.5 tabular-nums"
          >
            {formatPremiereTimecode(playheadSeqSec)}
          </div>
          <span className="text-[11px] font-mono text-white/45 tabular-nums hidden sm:inline">
            / {formatPremiereTimecode(safeDur)}
          </span>

          <div className="h-4 w-px bg-white/[0.09] mx-0.5" />

          {/* WORD | LINE Segmented Toggle */}
          <div className="inline-flex items-center bg-black/40 border border-white/[0.08] rounded p-0.5">
            {(["word", "line"] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => onSetCaptionMode(m)}
                className={cn(
                  "px-2 py-0.5 rounded-[4px] text-[10px] font-semibold uppercase tracking-wide cursor-pointer transition-colors",
                  sequence.captionMode === m
                    ? "bg-white/[0.14] text-white"
                    : "text-white/50 hover:text-white/80"
                )}
              >
                {m}
              </button>
            ))}
          </div>
        </div>

        {/* Center: Premiere NLE Switches & Edit Actions */}
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setSnapEnabled((p) => !p)}
            title="Magnetic Snap (S) — hold Alt to bypass"
            className={cn(
              "h-6 px-2 rounded flex items-center gap-1 text-[11px] font-medium cursor-pointer border transition-colors",
              snapEnabled
                ? "bg-[#2D8CEB]/20 border-[#2D8CEB]/50 text-[#60A5FA]"
                : "bg-transparent border-transparent text-white/55 hover:bg-white/[0.07]"
            )}
          >
            <Magnet className="w-3 h-3" />
            <span className="hidden md:inline">Snap</span>
          </button>

          <button
            type="button"
            data-testid="nle-linked-selection-btn"
            onClick={onToggleLinkedSelection}
            title="Linked Selection — cuts & deletes Video, Audio, and Captions above together"
            className={cn(
              "h-6 px-2 rounded flex items-center gap-1 text-[11px] font-medium cursor-pointer border transition-colors",
              sequence.linkedSelection
                ? "bg-[#2D8CEB]/25 border-[#2D8CEB]/60 text-[#60A5FA]"
                : "bg-transparent border-transparent text-white/55 hover:bg-white/[0.07]"
            )}
          >
            <Link2 className="w-3 h-3" />
            <span className="hidden md:inline">Linked</span>
          </button>

          <button
            type="button"
            onClick={() => setAutoScroll((p) => !p)}
            title="Auto-Scroll Playhead during playback"
            className={cn(
              "h-6 w-6 rounded flex items-center justify-center cursor-pointer border transition-colors",
              autoScroll
                ? "bg-white/[0.12] border-white/[0.16] text-white"
                : "bg-transparent border-transparent text-white/45 hover:bg-white/[0.07]"
            )}
          >
            <LocateFixed className="w-3 h-3" />
          </button>

          <div className="h-4 w-px bg-white/[0.09] mx-1" />

          <button
            type="button"
            data-testid="nle-split-playhead-btn"
            onClick={() => onSplitAtTime(playheadSeqSec, { targetTrack: "ALL_TARGETED" })}
            title="Split at Playhead (Ctrl+K)"
            className="h-6 px-2 rounded bg-white/[0.06] hover:bg-white/[0.13] border border-white/[0.08] text-[11px] font-medium text-white/90 flex items-center gap-1 cursor-pointer transition-colors"
          >
            <Scissors className="w-3 h-3 text-[#F43F5E]" />
            <span>Split</span>
          </button>

          <button
            type="button"
            data-testid="nle-ripple-delete-btn"
            disabled={!hasSelection}
            onClick={() => {
              onDeleteSelection(selectedIds, { mode: "ripple" });
              setSelectedIds([]);
            }}
            title="Ripple Delete — removes selected video + linked captions and closes gap (Shift+Del)"
            className={cn(
              "h-6 px-2 rounded border text-[11px] font-medium flex items-center gap-1 transition-colors",
              hasSelection
                ? "bg-rose-500/20 hover:bg-rose-500/30 border-rose-500/45 text-rose-200 cursor-pointer"
                : "bg-white/[0.03] border-white/[0.06] text-white/30 cursor-not-allowed"
            )}
          >
            <Trash2 className="w-3 h-3" />
            <span>Ripple Delete</span>
          </button>

          {sequence.deletedWordIds.length > 0 && (
            <button
              type="button"
              onClick={onRestoreAllDeletedWords}
              title="Restore all deleted caption words"
              className="h-6 px-2 rounded bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/35 text-[10.5px] font-medium text-amber-200 flex items-center gap-1 cursor-pointer transition-colors"
            >
              <RotateCcw className="w-3 h-3" />
              <span className="hidden lg:inline">Restore ({sequence.deletedWordIds.length})</span>
            </button>
          )}

          <div className="h-4 w-px bg-white/[0.09] mx-1" />

          <button
            type="button"
            disabled={!canUndo}
            onClick={onUndo}
            title="Undo (Ctrl+Z)"
            className="h-6 w-6 rounded flex items-center justify-center text-white/75 hover:bg-white/[0.1] disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
          >
            <Undo2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={!canRedo}
            onClick={onRedo}
            title="Redo (Ctrl+Shift+Z)"
            className="h-6 w-6 rounded flex items-center justify-center text-white/75 hover:bg-white/[0.1] disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
          >
            <Redo2 className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Right: Logarithmic Zoom Controls + Fit */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => applyAnchoredZoom(pxPerSec / 1.4)}
            title="Zoom Out (-)"
            className="w-5 h-5 rounded flex items-center justify-center text-white/60 hover:text-white hover:bg-white/[0.08] cursor-pointer"
          >
            <ZoomOut className="w-3 h-3" />
          </button>
          <input
            type="range"
            aria-label="Timeline Zoom"
            min={0}
            max={100}
            step={1}
            value={Math.round(zoomToSlider(pxPerSec))}
            onChange={(e) => applyAnchoredZoom(sliderToZoom(Number(e.target.value)))}
            className="w-20 sm:w-24 accent-[#2D8CEB] cursor-pointer"
          />
          <button
            type="button"
            onClick={() => applyAnchoredZoom(pxPerSec * 1.4)}
            title="Zoom In (=)"
            className="w-5 h-5 rounded flex items-center justify-center text-white/60 hover:text-white hover:bg-white/[0.08] cursor-pointer"
          >
            <ZoomIn className="w-3 h-3" />
          </button>
          <span className="text-[10px] font-mono text-white/45 w-12 text-right tabular-nums hidden lg:inline">
            {Math.round(pxPerSec)}px/s
          </span>
          <button
            type="button"
            onClick={handleFitSequence}
            title="Fit Sequence (\)"
            className="h-5 px-1.5 rounded bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.08] text-[10px] font-medium text-white/75 flex items-center gap-1 cursor-pointer"
          >
            <Maximize2 className="w-2.5 h-2.5" />
            <span>Fit</span>
          </button>
        </div>
      </div>

      {/* MAIN BODY: [Vertical Tool Rail] + [Sticky Track Headers] + [Scrollable Multi-Track Canvas] */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* A. VERTICAL TOOL STRIP */}
        <div className="w-9 bg-[#14151A] border-r border-white/[0.07] flex flex-col items-center py-2 gap-1.5 shrink-0">
          {(
            [
              { id: "select", icon: MousePointer2, label: "Selection Tool (V)" },
              { id: "razor", icon: Scissors, label: "Razor / Cut Tool (C)" },
              { id: "ripple", icon: ArrowLeftRight, label: "Ripple Trim Tool (B)" },
              { id: "hand", icon: Hand, label: "Hand Pan Tool (H)" },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = tool === item.id;
            return (
              <button
                key={item.id}
                type="button"
                data-testid={`nle-tool-${item.id}`}
                onClick={() => setTool(item.id)}
                title={item.label}
                className={cn(
                  "w-7 h-7 rounded-md flex items-center justify-center cursor-pointer transition-all",
                  active
                    ? "bg-[#2D8CEB] text-white shadow-sm"
                    : "text-white/55 hover:text-white hover:bg-white/[0.08]"
                )}
              >
                <Icon className="w-3.5 h-3.5" />
              </button>
            );
          })}
        </div>

        {/* B. STICKY TRACK HEADERS COLUMN */}
        <div className="w-[126px] bg-[#16171C] border-r border-white/[0.08] flex flex-col shrink-0 overflow-hidden">
          {/* Ruler corner */}
          <div className="h-[24px] px-2 border-b border-white/[0.08] flex items-center justify-between text-[10px] font-mono text-white/40 shrink-0">
            <span>SEQ 01</span>
            <span>30fps</span>
          </div>

          {/* C1 CAPTIONS Header */}
          <TrackHeaderRow
            track={sequence.tracks.CAPTIONS}
            heightClass="h-[42px]"
            accentBg="bg-violet-500/25 text-violet-300 border-violet-400/45"
            name="Captions"
            isAudio={false}
            onUpdate={(p) => onUpdateTrackHeader("CAPTIONS", p)}
          />

          {/* V2 B-ROLL Header (optional) */}
          {showBrollTrack && (
            <TrackHeaderRow
              track={sequence.tracks.V2_BROLL}
              heightClass="h-[30px]"
              accentBg="bg-amber-500/25 text-amber-300 border-amber-400/45"
              name="B-Roll"
              isAudio={false}
              onUpdate={(p) => onUpdateTrackHeader("V2_BROLL", p)}
            />
          )}

          {/* V1 VIDEO Header */}
          <TrackHeaderRow
            track={sequence.tracks.V1}
            heightClass="h-[46px]"
            accentBg="bg-[#2D8CEB]/25 text-[#60A5FA] border-[#2D8CEB]/55"
            name="Video"
            isAudio={false}
            onUpdate={(p) => onUpdateTrackHeader("V1", p)}
          />

          {/* A1 AUDIO Header */}
          <TrackHeaderRow
            track={sequence.tracks.A1}
            heightClass="h-[54px]"
            accentBg="bg-emerald-500/20 text-emerald-300 border-emerald-400/45"
            name="Audio"
            isAudio
            onUpdate={(p) => onUpdateTrackHeader("A1", p)}
          />

          {/* Optional A2 Music / A3 SFX */}
          {showMusicTrack && (
            <TrackHeaderRow
              track={sequence.tracks.A2_MUSIC}
              heightClass="h-[26px]"
              accentBg="bg-cyan-500/20 text-cyan-300 border-cyan-400/45"
              name="Music"
              isAudio
              onUpdate={(p) => onUpdateTrackHeader("A2_MUSIC", p)}
            />
          )}
          {showSfxTrack && (
            <TrackHeaderRow
              track={sequence.tracks.A3_SFX}
              heightClass="h-[26px]"
              accentBg="bg-pink-500/20 text-pink-300 border-pink-400/45"
              name="SFX"
              isAudio
              onUpdate={(p) => onUpdateTrackHeader("A3_SFX", p)}
            />
          )}
        </div>

        {/* C. SCROLLABLE MULTI-TRACK CANVAS */}
        <div
          ref={scrollContainerRef}
          onWheel={handleWheel}
          onScroll={(e) => setScrollLeft(e.currentTarget.scrollLeft)}
          onMouseLeave={() => setHoverRazor(null)}
          className={cn(
            "flex-1 min-w-0 overflow-x-auto overflow-y-auto relative bg-[#0F1014] [scrollbar-width:none]",
            tool === "razor" && "cursor-crosshair",
            tool === "hand" && "cursor-grab active:cursor-grabbing"
          )}
        >
          <div style={{ width: totalCanvasWidth }} className="relative min-h-full flex flex-col">
            {/* ADAPTIVE TIMECODE RULER */}
            <div
              onPointerDown={handleRulerPointerDown}
              className="h-[24px] sticky top-0 z-20 bg-[#181920] border-b border-white/[0.1] relative cursor-ew-resize shrink-0"
            >
              {rulerTicks.map((tk) => (
                <div
                  key={`${tk.sec}_${tk.major}`}
                  style={{ left: tk.x }}
                  className="absolute bottom-0 pointer-events-none"
                >
                  <div
                    className={cn(
                      "w-px",
                      tk.major ? "h-2.5 bg-white/40" : "h-1.5 bg-white/15"
                    )}
                  />
                  {tk.label && (
                    <span className="absolute -top-3.5 left-1 text-[9.5px] font-mono text-white/50 whitespace-nowrap tabular-nums">
                      {tk.label}
                    </span>
                  )}
                </div>
              ))}

              {/* Playhead Blue Chevron Cap */}
              <div
                ref={playheadHeadRef}
                style={{ transform: `translate3d(${timeToPx(playheadSeqSec, pxPerSec)}px, 0, 0)` }}
                className="absolute top-0 left-0 -ml-[5px] w-[11px] h-[14px] pointer-events-none z-30"
              >
                <div className="w-[11px] h-[10px] bg-[#2D8CEB] rounded-t-[2px]" />
                <div className="w-0 h-0 border-l-[5.5px] border-r-[5.5px] border-t-[5px] border-l-transparent border-r-transparent border-t-[#2D8CEB]" />
              </div>
            </div>

            {/* TRACK LANES CONTAINER */}
            <div
              onPointerDown={handleTracksPointerDown}
              className="relative flex-1 flex flex-col"
            >
              {/* C1 CAPTIONS LANE */}
              <div
                onMouseMove={(e) => handleTrackMouseMove(e, "CAPTIONS")}
                className={cn(
                  "h-[42px] border-b border-white/[0.06] relative bg-[#13141B]/70",
                  !sequence.tracks.CAPTIONS.visible && "opacity-35"
                )}
              >
                {activeCaptions.map((cap) => {
                  const leftPx = timeToPx(cap.seq_start, pxPerSec);
                  const widthPx = Math.max(12, timeToPx(cap.seq_end - cap.seq_start, pxPerSec));
                  if (leftPx + widthPx < scrollLeft - 120 || leftPx > scrollLeft + viewportWidth + 120) {
                    return null;
                  }
                  const isSel = selectedIds.includes(cap.id);
                  const firstKey = cap.words[0]?.key;
                  const role = firstKey ? wordRoles?.[firstKey] : undefined;
                  const isEditing = editingCapId === cap.id;

                  return (
                    <div
                      key={cap.id}
                      data-testid={`nle-cap-${cap.id}`}
                      style={{ left: leftPx, width: widthPx }}
                      onClick={(e) => handleCaptionClick(e, cap)}
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        if (sequence.tracks.CAPTIONS.locked) return;
                        setEditingCapId(cap.id);
                        setEditingCapDraft(cap.text);
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        if (!selectedIds.includes(cap.id)) setSelectedIds([cap.id]);
                        setContextMenu({ x: e.clientX, y: e.clientY, clipId: cap.id, track: "CAPTIONS" });
                      }}
                      className={cn(
                        "absolute top-1.5 bottom-1.5 rounded-[5px] px-1.5 flex items-center overflow-hidden border transition-colors",
                        isSel
                          ? "bg-violet-500/40 border-white ring-1 ring-white/80 text-white z-10"
                          : role === "hero"
                          ? "bg-amber-500/25 border-amber-400/50 text-amber-100 hover:bg-amber-500/35"
                          : role === "accent"
                          ? "bg-lime-500/20 border-lime-400/45 text-lime-100 hover:bg-lime-500/30"
                          : "bg-violet-500/20 border-violet-400/40 text-violet-100 hover:bg-violet-500/30"
                      )}
                    >
                      {isEditing ? (
                        <input
                          type="text"
                          autoFocus
                          value={editingCapDraft}
                          onChange={(e) => setEditingCapDraft(e.target.value)}
                          onBlur={() => {
                            onEditCaptionText(cap.id, editingCapDraft);
                            setEditingCapId(null);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              onEditCaptionText(cap.id, editingCapDraft);
                              setEditingCapId(null);
                            } else if (e.key === "Escape") {
                              setEditingCapId(null);
                            }
                          }}
                          onClick={(e) => e.stopPropagation()}
                          className="w-full bg-black/70 text-white text-[11px] px-1 rounded outline-none border border-white/40"
                        />
                      ) : (
                        <span className="text-[11px] font-medium truncate leading-none">
                          {cap.text}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* V2 B-ROLL LANE (optional) */}
              {showBrollTrack && (
                <div className="h-[30px] border-b border-white/[0.06] relative bg-[#121318]">
                  {brollPlacements.map((b) => {
                    const leftPx = timeToPx(b.timeline_start, pxPerSec);
                    const widthPx = Math.max(16, timeToPx(b.timeline_end - b.timeline_start, pxPerSec));
                    return (
                      <div
                        key={b.id}
                        style={{ left: leftPx, width: widthPx }}
                        className="absolute top-1 bottom-1 rounded bg-amber-500/25 border border-amber-400/50 px-1.5 flex items-center gap-1 overflow-hidden"
                      >
                        <Film className="w-2.5 h-2.5 text-amber-300 shrink-0" />
                        <span className="text-[10px] font-medium text-amber-100 truncate">
                          {b.label || b.filename || "B-Roll"}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* V1 VIDEO LANE */}
              <div
                onMouseMove={(e) => handleTrackMouseMove(e, "V1")}
                className={cn(
                  "h-[46px] border-b border-white/[0.08] relative bg-[#111319]",
                  !sequence.tracks.V1.visible && "opacity-35"
                )}
              >
                {activeV1.map((seg, idx) => {
                  const leftPx = timeToPx(seg.seq_start, pxPerSec);
                  const widthPx = Math.max(10, timeToPx(seg.seq_end - seg.seq_start, pxPerSec));
                  const isSel = selectedIds.includes(seg.id);
                  return (
                    <div
                      key={seg.id}
                      data-testid={`nle-v1-${idx}`}
                      style={{ left: leftPx, width: widthPx }}
                      onClick={(e) => handleSegmentClick(e, seg)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        if (!selectedIds.includes(seg.id)) setSelectedIds([seg.id]);
                        setContextMenu({ x: e.clientX, y: e.clientY, clipId: seg.id, track: "V1" });
                      }}
                      className={cn(
                        "absolute top-1 bottom-1 rounded-[5px] border overflow-hidden group transition-colors",
                        isSel
                          ? "bg-[#2D8CEB]/40 border-white ring-1 ring-white/85 z-10"
                          : "bg-[#1D4E89]/55 border-[#3B82F6]/50 hover:bg-[#1D4E89]/75"
                      )}
                    >
                      {/* Top filmstrip bar */}
                      <div className="h-[15px] px-1.5 bg-black/30 border-b border-white/[0.08] flex items-center justify-between text-[9.5px] font-mono text-sky-100/90">
                        <span className="truncate">
                          V1 · {seg.source_start.toFixed(1)}s–{seg.source_end.toFixed(1)}s
                        </span>
                        {seg.link_group_id && (
                          <span className="text-[8.5px] text-sky-300/80 ml-1 shrink-0">[L]</span>
                        )}
                      </div>
                      <div className="px-1.5 pt-1 text-[10px] text-white/55 font-mono truncate">
                        {(seg.source_end - seg.source_start).toFixed(2)}s
                      </div>

                      {/* Wide 10px Pointer-Capture Left/Right Trim Handles */}
                      {(tool === "select" || tool === "ripple") && !sequence.tracks.V1.locked && (
                        <>
                          <div
                            onPointerDown={(e) => startEdgeTrim(e, seg, "left")}
                            title="Drag to ripple-trim clip start"
                            className="absolute left-0 top-0 bottom-0 w-[10px] cursor-ew-resize hover:bg-white/30 transition-colors"
                          />
                          <div
                            onPointerDown={(e) => startEdgeTrim(e, seg, "right")}
                            title="Drag to ripple-trim clip end"
                            className="absolute right-0 top-0 bottom-0 w-[10px] cursor-ew-resize hover:bg-white/30 transition-colors"
                          />
                        </>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* A1 AUDIO WAVEFORM LANE */}
              <div
                onMouseMove={(e) => handleTrackMouseMove(e, "A1")}
                className="h-[54px] border-b border-white/[0.06] relative bg-[#0E1312]"
              >
                {activeA1.map((seg, idx) => {
                  const leftPx = timeToPx(seg.seq_start, pxPerSec);
                  const widthPx = Math.max(10, timeToPx(seg.seq_end - seg.seq_start, pxPerSec));
                  const isSel = selectedIds.includes(seg.id);
                  return (
                    <div
                      key={seg.id}
                      data-testid={`nle-a1-${idx}`}
                      style={{ left: leftPx, width: widthPx }}
                      onClick={(e) => handleSegmentClick(e, seg)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        if (!selectedIds.includes(seg.id)) setSelectedIds([seg.id]);
                        setContextMenu({ x: e.clientX, y: e.clientY, clipId: seg.id, track: "A1" });
                      }}
                      className={cn(
                        "absolute top-1 bottom-1 rounded-[5px] border overflow-hidden transition-colors",
                        isSel
                          ? "bg-emerald-500/25 border-white ring-1 ring-white/80 z-10"
                          : "bg-emerald-950/60 border-emerald-500/40 hover:bg-emerald-950/80"
                      )}
                    >
                      <SegmentWaveformCanvas
                        segment={seg}
                        pyramid={pyramid}
                        pxPerSec={pxPerSec}
                        viewportLeftPx={scrollLeft}
                        viewportWidthPx={viewportWidth}
                        muted={sequence.tracks.A1.muted}
                      />

                      {/* Word-boundary tick lines when zoomed in for fumble cutting */}
                      {pxPerSec >= 110 &&
                        (edlWords || []).map((w, wi) => {
                          if (w.start < seg.seq_start - 0.01 || w.start > seg.seq_end + 0.01) return null;
                          const relX = timeToPx(w.start - seg.seq_start, pxPerSec);
                          if (leftPx + relX < scrollLeft - 40 || leftPx + relX > scrollLeft + viewportWidth + 40) {
                            return null;
                          }
                          return (
                            <div
                              key={`${w.key || w.word}_${wi}`}
                              style={{ left: relX }}
                              className="absolute top-0 bottom-0 border-l border-white/[0.12] pointer-events-none"
                            >
                              {pxPerSec >= 220 && (
                                <span className="text-[8.5px] text-emerald-200/70 pl-0.5 select-none whitespace-nowrap">
                                  {w.word}
                                </span>
                              )}
                            </div>
                          );
                        })}

                      {(tool === "select" || tool === "ripple") && !sequence.tracks.A1.locked && (
                        <>
                          <div
                            onPointerDown={(e) => startEdgeTrim(e, seg, "left")}
                            className="absolute left-0 top-0 bottom-0 w-[10px] cursor-ew-resize hover:bg-white/25"
                          />
                          <div
                            onPointerDown={(e) => startEdgeTrim(e, seg, "right")}
                            className="absolute right-0 top-0 bottom-0 w-[10px] cursor-ew-resize hover:bg-white/25"
                          />
                        </>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Optional A2 Music / A3 SFX lanes */}
              {showMusicTrack && (
                <div className="h-[26px] border-b border-white/[0.06] relative bg-[#0E1216]">
                  <div
                    style={{ left: 0, width: timeToPx(safeDur, pxPerSec) }}
                    className="absolute top-1 bottom-1 rounded bg-cyan-500/20 border border-cyan-400/40 px-2 flex items-center gap-1"
                  >
                    <Music2 className="w-2.5 h-2.5 text-cyan-300" />
                    <span className="text-[9.5px] text-cyan-100">MusicMaster Bed</span>
                  </div>
                </div>
              )}

              {showSfxTrack && (
                <div className="h-[26px] border-b border-white/[0.06] relative bg-[#141016]">
                  {sfxCues.map((cue) => (
                    <div
                      key={cue.id}
                      style={{ left: timeToPx(cue.time_sec, pxPerSec) }}
                      className="absolute top-1 bottom-1 px-1.5 rounded bg-pink-500/25 border border-pink-400/50 flex items-center gap-1"
                    >
                      <Sparkles className="w-2.5 h-2.5 text-pink-300" />
                      <span className="text-[9px] text-pink-100 whitespace-nowrap">{cue.filename || cue.role || "SFX"}</span>
                    </div>
                  ))}
                </div>
              )}

              {/* RAZOR HOVER PREVIEW LINE */}
              {tool === "razor" && hoverRazor && (
                <div
                  style={{ left: hoverRazor.xPx }}
                  className="absolute top-0 bottom-0 w-px bg-[#F43F5E] pointer-events-none z-30"
                >
                  <div className="absolute top-0.5 left-1 px-1 py-0.5 rounded bg-[#F43F5E] text-white font-mono text-[9.5px] whitespace-nowrap shadow">
                    {hoverRazor.seqSec.toFixed(2)}s
                  </div>
                </div>
              )}

              {/* MAGNET SNAP GUIDE LINE */}
              {snapGuideX !== null && (
                <div
                  style={{ left: snapGuideX }}
                  className="absolute top-0 bottom-0 w-px bg-cyan-300 pointer-events-none z-30"
                />
              )}

              {/* MARQUEE SELECTION BOX */}
              {marquee && (
                <div
                  style={{
                    left: Math.min(marquee.x0, marquee.x1),
                    top: Math.min(marquee.y0, marquee.y1),
                    width: Math.abs(marquee.x1 - marquee.x0),
                    height: Math.abs(marquee.y1 - marquee.y0),
                  }}
                  className="absolute border border-[#60A5FA] bg-[#2D8CEB]/15 pointer-events-none z-30"
                />
              )}

              {/* 60FPS PLAYHEAD NEEDLE */}
              <div
                ref={playheadNeedleRef}
                style={{ transform: `translate3d(${timeToPx(playheadSeqSec, pxPerSec)}px, 0, 0)` }}
                className="absolute top-0 bottom-0 left-0 w-[1.5px] bg-[#2D8CEB] pointer-events-none z-30 shadow-[0_0_6px_rgba(45,140,235,0.65)]"
              />
            </div>
          </div>
        </div>
      </div>

      {/* PREMIERE-STYLE DUAL-HANDLE BOTTOM ZOOM SCROLLBAR */}
      <div className="h-[18px] bg-[#14151A] border-t border-white/[0.07] flex items-center shrink-0">
        <div className="w-[162px] px-2 text-[9.5px] text-white/40 truncate shrink-0 border-r border-white/[0.07]">
          {tool === "razor"
            ? "Razor: Click to cut"
            : tool === "ripple"
            ? "Ripple: Drag edges"
            : tool === "hand"
            ? "Hand: Drag to pan"
            : "V Select · C Cut · Del Ripple"}
        </div>
        <div ref={barTrackRef} className="flex-1 h-full px-2 flex items-center relative">
          <div className="w-full h-[10px] rounded-full bg-black/45 border border-white/[0.06] relative">
            <div
              style={{
                left: `${viewFracStart * 100}%`,
                width: `${viewFracWidth * 100}%`,
              }}
              onPointerDown={(e) => startZoomBarDrag(e, "pan")}
              className="absolute top-0 bottom-0 rounded-full bg-white/25 hover:bg-white/35 cursor-grab active:cursor-grabbing flex items-center justify-between"
            >
              <div
                onPointerDown={(e) => startZoomBarDrag(e, "left")}
                title="Drag to zoom"
                className="w-2.5 h-2.5 rounded-full bg-[#60A5FA] border border-white/80 -ml-1 cursor-ew-resize shrink-0"
              />
              <div
                onPointerDown={(e) => startZoomBarDrag(e, "right")}
                title="Drag to zoom"
                className="w-2.5 h-2.5 rounded-full bg-[#60A5FA] border border-white/80 -mr-1 cursor-ew-resize shrink-0"
              />
            </div>
          </div>
        </div>
      </div>

      {/* RIGHT-CLICK CONTEXT MENU */}
      {contextMenu && (
        <div
          style={{ left: Math.min(contextMenu.x, window.innerWidth - 230), top: Math.min(contextMenu.y, window.innerHeight - 220) }}
          onPointerDown={(e) => e.stopPropagation()}
          className="fixed z-50 w-[220px] rounded-lg bg-[#1C1E26] border border-white/[0.14] shadow-2xl py-1 text-[11.5px] text-white/90"
        >
          <button
            type="button"
            onClick={() => {
              onSplitAtTime(playheadSeqSec, { targetTrack: "ALL_TARGETED" });
              setContextMenu(null);
            }}
            className="w-full px-3 py-1.5 text-left hover:bg-white/[0.1] flex items-center justify-between cursor-pointer"
          >
            <span>Split at Playhead</span>
            <span className="text-[10px] text-white/45 font-mono">Ctrl+K</span>
          </button>
          <button
            type="button"
            onClick={() => {
              onDeleteSelection(selectedIds.length ? selectedIds : [contextMenu.clipId], { mode: "ripple" });
              setSelectedIds([]);
              setContextMenu(null);
            }}
            className="w-full px-3 py-1.5 text-left hover:bg-rose-500/25 text-rose-200 flex items-center justify-between cursor-pointer"
          >
            <span>Ripple Delete (+ Linked)</span>
            <span className="text-[10px] text-rose-300/70 font-mono">Shift+Del</span>
          </button>
          <button
            type="button"
            onClick={() => {
              onDeleteSelection(selectedIds.length ? selectedIds : [contextMenu.clipId], { mode: "lift" });
              setSelectedIds([]);
              setContextMenu(null);
            }}
            className="w-full px-3 py-1.5 text-left hover:bg-white/[0.1] cursor-pointer"
          >
            Lift Delete (Keep Gap)
          </button>
          <div className="my-1 border-t border-white/[0.08]" />
          {contextMenu.track !== "CAPTIONS" ? (
            <>
              <button
                type="button"
                onClick={() => {
                  onDeleteSelection([contextMenu.clipId], { mode: "ripple", deleteVideoOnly: true });
                  setSelectedIds([]);
                  setContextMenu(null);
                }}
                className="w-full px-3 py-1.5 text-left hover:bg-white/[0.1] cursor-pointer"
              >
                Delete Video Only
              </button>
              <button
                type="button"
                onClick={() => {
                  onToggleSegmentLink(contextMenu.clipId);
                  setContextMenu(null);
                }}
                className="w-full px-3 py-1.5 text-left hover:bg-white/[0.1] cursor-pointer"
              >
                Unlink / Link Audio
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => {
                onDeleteSelection([contextMenu.clipId], { mode: "lift", deleteCaptionsOnly: true });
                setSelectedIds([]);
                setContextMenu(null);
              }}
              className="w-full px-3 py-1.5 text-left hover:bg-white/[0.1] cursor-pointer"
            >
              Delete Caption Only
            </button>
          )}
          {sequence.deletedWordIds.length > 0 && (
            <>
              <div className="my-1 border-t border-white/[0.08]" />
              <button
                type="button"
                onClick={() => {
                  onRestoreAllDeletedWords();
                  setContextMenu(null);
                }}
                className="w-full px-3 py-1.5 text-left hover:bg-amber-500/20 text-amber-200 cursor-pointer"
              >
                Restore Deleted Words ({sequence.deletedWordIds.length})
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** Classic Premiere Pro Track Header Row */
function TrackHeaderRow({
  track,
  heightClass,
  accentBg,
  name,
  isAudio,
  onUpdate,
}: {
  track: TrackHeaderState;
  heightClass: string;
  accentBg: string;
  name: string;
  isAudio: boolean;
  onUpdate: (patch: Partial<TrackHeaderState>) => void;
}) {
  return (
    <div
      className={cn(
        heightClass,
        "px-1.5 border-b border-white/[0.07] flex items-center justify-between gap-1 shrink-0"
      )}
    >
      <div className="flex items-center gap-1 min-w-0">
        <button
          type="button"
          onClick={() => onUpdate({ locked: !track.locked })}
          title={track.locked ? `Unlock ${track.label}` : `Lock ${track.label}`}
          className={cn(
            "w-4 h-4 rounded flex items-center justify-center cursor-pointer transition-colors",
            track.locked ? "text-amber-400 bg-amber-500/15" : "text-white/35 hover:text-white/75"
          )}
        >
          {track.locked ? <Lock className="w-2.5 h-2.5" /> : <Unlock className="w-2.5 h-2.5" />}
        </button>

        <button
          type="button"
          onClick={() => onUpdate({ targeted: !track.targeted })}
          title={`Toggle ${track.label} target for Ctrl+K splits`}
          className={cn(
            "h-4 px-1 rounded text-[9.5px] font-bold border cursor-pointer transition-colors",
            track.targeted ? accentBg : "bg-white/[0.04] text-white/40 border-white/[0.08]"
          )}
        >
          {track.label}
        </button>

        <span className="text-[10px] text-white/55 truncate hidden sm:inline">{name}</span>
      </div>

      <div className="flex items-center gap-0.5 shrink-0">
        {isAudio ? (
          <>
            <button
              type="button"
              onClick={() => onUpdate({ muted: !track.muted })}
              title="Mute track"
              className={cn(
                "w-4 h-4 rounded text-[9px] font-bold flex items-center justify-center cursor-pointer",
                track.muted ? "bg-rose-500/30 text-rose-200" : "text-white/40 hover:text-white/80"
              )}
            >
              {track.muted ? <VolumeX className="w-2.5 h-2.5" /> : <Volume2 className="w-2.5 h-2.5" />}
            </button>
            <button
              type="button"
              onClick={() => onUpdate({ solo: !track.solo })}
              title="Solo track"
              className={cn(
                "w-4 h-4 rounded text-[9px] font-bold flex items-center justify-center cursor-pointer",
                track.solo ? "bg-amber-500/35 text-amber-200" : "text-white/40 hover:text-white/80"
              )}
            >
              S
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={() => onUpdate({ visible: !track.visible })}
            title={track.visible ? `Hide ${track.label}` : `Show ${track.label}`}
            className={cn(
              "w-4 h-4 rounded flex items-center justify-center cursor-pointer",
              track.visible ? "text-white/60 hover:text-white" : "text-white/25 hover:text-white/60"
            )}
          >
            {track.visible ? <Eye className="w-2.5 h-2.5" /> : <EyeOff className="w-2.5 h-2.5" />}
          </button>
        )}
      </div>
    </div>
  );
}
