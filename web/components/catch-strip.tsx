"use client";

import { useEffect, useMemo, useRef, useState, useCallback } from "react";
import { Clip, Segment } from "@/lib/types";
import { formatTimestamp } from "@/lib/time";
import { getHeatColor, getScoreBounds, normalizeScore } from "@/lib/heat";
import { cn } from "@/lib/utils";
import {
  ChevronLeft,
  ChevronRight,
} from "lucide-react";

interface CatchStripProps {
  clips: Clip[];
  duration: number;
  playhead: number;
  isPlaying?: boolean;
  selectedId: string | null;
  hoveredClipId?: string | null;
  segments?: Segment[];
  isClipMode?: boolean;
  onSelect: (id: string) => void;
  onHoverClip?: (id: string | null) => void;
  onChangeRange: (clipId: string, newStart: number, newEnd: number) => void;
  onSeek: (seconds: number) => void;
  onScrubStart?: () => void;
  onScrubEnd?: () => void;
  onPlay?: () => void;
  onStartClipPlayback?: (clipId: string, fromTime: number) => void;
  onSetClipMode?: (clipMode: boolean) => void;
  onToggleExcisedCut?: (clipId: string, cutIndex: number) => void;
  animateRise?: boolean;
}

export function CatchStrip({
  clips,
  duration,
  playhead,
  isPlaying = false,
  selectedId,
  hoveredClipId: externalHoveredClipId,
  segments = [],
  isClipMode = true,
  onSelect,
  onHoverClip,
  onChangeRange,
  onSeek,
  onScrubStart,
  onScrubEnd,
  onPlay,
  onStartClipPlayback,
  onSetClipMode,
  onToggleExcisedCut,
  animateRise = false,
}: CatchStripProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const minimapRef = useRef<HTMLDivElement>(null);

  // Zoom & View Window:
  // zoom: 1.0 (full overview) to 25.0 (high magnification)
  const [zoom, setZoom] = useState(1);
  const [viewStart, setViewStart] = useState(0);

  // Synchronized refs for event handlers to prevent stale closure issues
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const viewStartRef = useRef(viewStart);
  viewStartRef.current = viewStart;

  const playheadRef = useRef(playhead);
  playheadRef.current = playhead;

  const onChangeRangeRef = useRef(onChangeRange);
  onChangeRangeRef.current = onChangeRange;
  const onSeekRef = useRef(onSeek);
  onSeekRef.current = onSeek;
  const onScrubStartRef = useRef(onScrubStart);
  onScrubStartRef.current = onScrubStart;
  const onScrubEndRef = useRef(onScrubEnd);
  onScrubEndRef.current = onScrubEnd;
  const onPlayRef = useRef(onPlay);
  onPlayRef.current = onPlay;
  const onSetClipModeRef = useRef(onSetClipMode);
  onSetClipModeRef.current = onSetClipMode;

  // Automatic Follow: Always on by default.
  // Manual horizontal pan (swipe, shift+wheel, minimap drag) suspends follow.
  // Zooming does NOT suspend it.
  // Following resumes when selecting a clip, starting playback, or clicking the off-screen marker.
  const followSuspendedRef = useRef(false);
  const [isFollowSuspended, setIsFollowSuspended] = useState(false);

  // Zoom Indicator badge ("12 min", "45s") fades in for 1 second after any zoom
  const [zoomIndicator, setZoomIndicator] = useState<string | null>(null);
  const zoomIndicatorTimerRef = useRef<NodeJS.Timeout | null>(null);

  const triggerZoomIndicator = useCallback((visDur: number) => {
    let label = "";
    if (visDur < 60) {
      label = `${Math.round(visDur)}s`;
    } else if (visDur < 3600) {
      const mins = Math.floor(visDur / 60);
      const secs = Math.round(visDur % 60);
      label = secs > 0 ? `${mins}m ${secs}s` : `${mins} min`;
    } else {
      const hrs = Math.floor(visDur / 3600);
      const mins = Math.round((visDur % 3600) / 60);
      label = mins > 0 ? `${hrs}h ${mins}m` : `${hrs} hr`;
    }
    setZoomIndicator(label);
    if (zoomIndicatorTimerRef.current) clearTimeout(zoomIndicatorTimerRef.current);
    zoomIndicatorTimerRef.current = setTimeout(() => {
      setZoomIndicator(null);
    }, 1000);
  }, []);

  // One-time hint on first use of the Studio:
  // "Pinch or scroll to zoom. Swipe sideways to pan."
  const [showGestureHint, setShowGestureHint] = useState(() => {
    if (typeof window !== "undefined") {
      return localStorage.getItem("catch_timeline_hint_dismissed") !== "true";
    }
    return false;
  });

  const dismissGestureHint = useCallback(() => {
    setShowGestureHint(false);
    try {
      localStorage.setItem("catch_timeline_hint_dismissed", "true");
    } catch {}
  }, []);

  // Track if user manually zoomed during playback to preserve their view
  const userManuallyZoomedRef = useRef(false);
  const prePlaybackWindowRef = useRef<{ zoom: number; viewStart: number } | null>(null);
  const pauseTimerRef = useRef<NodeJS.Timeout | null>(null);
  const prevSelectedIdRef = useRef<string | null>(null);

  const isScrubbingRef = useRef(false);
  const lastScrubTimeRef = useRef(0);
  const pointerDownInfoRef = useRef<{
    time: number;
    clientX: number;
    clientY: number;
    targetClipId?: string;
    isInsideSelected: boolean;
  } | null>(null);

  const [hoverTime, setHoverTime] = useState<number | null>(null);
  const [hoverX, setHoverX] = useState<number | null>(null);
  const [localHoveredClipId, setLocalHoveredClipId] = useState<string | null>(null);
  const hoveredClipId = externalHoveredClipId || localHoveredClipId;

  const [dragging, setDragging] = useState<{
    type: "playhead" | "start" | "end" | "move" | "minimap";
    originX: number;
    start: number;
    end: number;
    clipId?: string;
  } | null>(null);

  const [dragFeedback, setDragFeedback] = useState<{
    text: string;
    subtext?: string;
  } | null>(null);

  const safeDuration = duration > 0 ? duration : 1;
  const hours = safeDuration >= 3600;

  const visibleDuration = safeDuration / zoom;
  const _viewEnd = viewStart + visibleDuration;

  const { min: minScore, max: maxScore } = useMemo(() => getScoreBounds(clips), [clips]);
  const selectedClip = clips.find((c) => c.id === selectedId) || null;

  // Smooth window animator with cubic ease-out, respecting prefers-reduced-motion
  const animFrameRef = useRef<number | null>(null);
  const animateToWindow = useCallback(
    (targetZoom: number, targetViewStart: number, durationMs: number = 350) => {
      if (animFrameRef.current) {
        cancelAnimationFrame(animFrameRef.current);
        animFrameRef.current = null;
      }

      const prefersReducedMotion =
        typeof window !== "undefined" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;

      const maxZoom = Math.max(1, safeDuration / 20);
      const clampedZoom = Math.max(1, Math.min(maxZoom, targetZoom));
      const visDur = safeDuration / clampedZoom;
      const clampedStart = Math.max(0, Math.min(safeDuration - visDur, targetViewStart));

      if (prefersReducedMotion || durationMs <= 0) {
        setZoom(clampedZoom);
        setViewStart(clampedStart);
        zoomRef.current = clampedZoom;
        viewStartRef.current = clampedStart;
        return;
      }

      const startZoom = zoomRef.current;
      const startView = viewStartRef.current;
      const startTime = performance.now();

      const step = (now: number) => {
        const elapsed = now - startTime;
        const t = Math.min(1, elapsed / durationMs);
        // Cubic ease out
        const ease = 1 - Math.pow(1 - t, 3);

        const curZ = startZoom + (clampedZoom - startZoom) * ease;
        const curV = startView + (clampedStart - startView) * ease;

        setZoom(curZ);
        setViewStart(curV);
        zoomRef.current = curZ;
        viewStartRef.current = curV;

        if (t < 1) {
          animFrameRef.current = requestAnimationFrame(step);
        } else {
          animFrameRef.current = null;
        }
      };

      animFrameRef.current = requestAnimationFrame(step);
    },
    [safeDuration]
  );

  // Zoom application helper centered at focalRatio [0..1]
  const applyZoom = useCallback(
    (targetZoom: number, focalRatio: number = 0.5) => {
      userManuallyZoomedRef.current = true;
      const minVisDur = Math.min(safeDuration, 4);
      const maxZoom = Math.max(1, safeDuration / minVisDur);
      const clampedZoom = Math.max(1, Math.min(maxZoom, targetZoom));
      const currentZoom = zoomRef.current;
      const currentViewStart = viewStartRef.current;
      const currentVisDur = safeDuration / currentZoom;
      const focalTime = currentViewStart + focalRatio * currentVisDur;

      const nextVisDur = safeDuration / clampedZoom;
      let nextViewStart = focalTime - focalRatio * nextVisDur;
      nextViewStart = Math.max(0, Math.min(safeDuration - nextVisDur, nextViewStart));

      triggerZoomIndicator(nextVisDur);
      animateToWindow(clampedZoom, nextViewStart, 180);
    },
    [safeDuration, animateToWindow, triggerZoomIndicator]
  );

  // Immediate zoom helper for continuous interactive gestures (wheel, pinch-to-zoom)
  const applyZoomImmediate = useCallback(
    (targetZoom: number, focalRatio: number = 0.5) => {
      userManuallyZoomedRef.current = true;
      if (animFrameRef.current) {
        cancelAnimationFrame(animFrameRef.current);
        animFrameRef.current = null;
      }
      const minVisDur = Math.min(safeDuration, 4);
      const maxZoom = Math.max(1, safeDuration / minVisDur);
      const clampedZoom = Math.max(1, Math.min(maxZoom, targetZoom));
      const currentZoom = zoomRef.current;
      const currentViewStart = viewStartRef.current;
      const currentVisDur = safeDuration / currentZoom;
      const focalTime = currentViewStart + focalRatio * currentVisDur;

      const nextVisDur = safeDuration / clampedZoom;
      let nextViewStart = focalTime - focalRatio * nextVisDur;
      nextViewStart = Math.max(0, Math.min(safeDuration - nextVisDur, nextViewStart));

      setZoom(clampedZoom);
      setViewStart(nextViewStart);
      zoomRef.current = clampedZoom;
      viewStartRef.current = nextViewStart;

      triggerZoomIndicator(nextVisDur);
    },
    [safeDuration, triggerZoomIndicator]
  );

  // Fit overview (Fit video)
  const fitVideo = useCallback(() => {
    userManuallyZoomedRef.current = true;
    animateToWindow(1, 0, 300);
    triggerZoomIndicator(safeDuration);
  }, [animateToWindow, safeDuration, triggerZoomIndicator]);

  // Fit selected clip
  const fitClip = useCallback(() => {
    if (!selectedClip) return;
    userManuallyZoomedRef.current = true;
    const clipDur = selectedClip.end - selectedClip.start;
    const targetWinDur = Math.max(20, Math.min(safeDuration, Math.max(60, clipDur * 2.5)));
    const maxZoom = Math.max(1, safeDuration / 20);
    const targetZoom = Math.max(1, Math.min(maxZoom, safeDuration / targetWinDur));
    const targetCenter = selectedClip.start + clipDur / 2;
    let targetViewStart = targetCenter - targetWinDur / 2;
    targetViewStart = Math.max(0, Math.min(safeDuration - targetWinDur, targetViewStart));
    animateToWindow(targetZoom, targetViewStart, 350);
    triggerZoomIndicator(targetWinDur);
  }, [selectedClip, safeDuration, animateToWindow, triggerZoomIndicator]);

  // Pan view helper (horizontal pan suspends following)
  const panView = useCallback(
    (deltaSeconds: number) => {
      followSuspendedRef.current = true;
      setIsFollowSuspended(true);
      const currentZoom = zoomRef.current;
      if (currentZoom <= 1) return;
      const visDur = safeDuration / currentZoom;
      setViewStart((prev) => Math.max(0, Math.min(safeDuration - visDur, prev + deltaSeconds)));
    },
    [safeDuration]
  );

  // Re-center on playhead (resumes following)
  const recenterPlayhead = useCallback(() => {
    followSuspendedRef.current = false;
    setIsFollowSuspended(false);
    const curZoom = zoomRef.current;
    const curVisDur = safeDuration / curZoom;
    let targetStart = playheadRef.current - 0.35 * curVisDur;
    targetStart = Math.max(0, Math.min(safeDuration - curVisDur, targetStart));
    animateToWindow(curZoom, targetStart, 250);
  }, [safeDuration, animateToWindow]);

  // 1. Center viewport on selected clip when selection changes
  useEffect(() => {
    if (!selectedClip || selectedId === prevSelectedIdRef.current) return;
    prevSelectedIdRef.current = selectedId;
    followSuspendedRef.current = false;
    setIsFollowSuspended(false);
    userManuallyZoomedRef.current = false;

    const clipDur = selectedClip.end - selectedClip.start;
    const targetWinDur = Math.max(20, Math.min(safeDuration, Math.max(60, clipDur * 4)));
    const maxZoom = Math.max(1, safeDuration / 20);
    const targetZoom = Math.max(1, Math.min(maxZoom, safeDuration / targetWinDur));
    const targetCenter = selectedClip.start + clipDur / 2;
    let targetViewStart = targetCenter - targetWinDur / 2;
    targetViewStart = Math.max(0, Math.min(safeDuration - targetWinDur, targetViewStart));

    animateToWindow(targetZoom, targetViewStart, 350);
  }, [selectedId, safeDuration, selectedClip, animateToWindow]);

  // 2. Zoom in during playback & ease back after 2s pause
  useEffect(() => {
    if (pauseTimerRef.current) {
      clearTimeout(pauseTimerRef.current);
      pauseTimerRef.current = null;
    }

    if (isPlaying) {
      followSuspendedRef.current = false;
      setIsFollowSuspended(false);

      if (selectedClip && !userManuallyZoomedRef.current) {
        if (!prePlaybackWindowRef.current) {
          prePlaybackWindowRef.current = { zoom: zoomRef.current, viewStart: viewStartRef.current };
        }

        const clipDur = selectedClip.end - selectedClip.start;
        const targetWinDur = Math.max(20, Math.min(safeDuration, Math.max(45, clipDur * 2.5)));
        const maxZoom = Math.max(1, safeDuration / 20);
        const targetZoom = Math.max(1, Math.min(maxZoom, safeDuration / targetWinDur));
        let targetViewStart = playheadRef.current - 0.35 * targetWinDur;
        targetViewStart = Math.max(0, Math.min(safeDuration - targetWinDur, targetViewStart));

        animateToWindow(targetZoom, targetViewStart, 400);
      }
    } else {
      pauseTimerRef.current = setTimeout(() => {
        if (!userManuallyZoomedRef.current && prePlaybackWindowRef.current && !followSuspendedRef.current) {
          const { zoom: restoredZoom, viewStart: restoredStart } = prePlaybackWindowRef.current;
          animateToWindow(restoredZoom, restoredStart, 350);
          prePlaybackWindowRef.current = null;
        }
      }, 2000);
    }
  }, [isPlaying, selectedClip, safeDuration, animateToWindow]);

  // 3. Smooth viewport playhead following loop (keeps playhead ~35% from left at 60fps)
  useEffect(() => {
    if (!isPlaying || isFollowSuspended) return;

    let animId: number;
    const followLoop = () => {
      if (followSuspendedRef.current) return;
      const curZoom = zoomRef.current;
      if (curZoom > 1.05) {
        const curVisDur = safeDuration / curZoom;
        const curStart = viewStartRef.current;
        const curPlayhead = playheadRef.current;
        const idealStart = curPlayhead - 0.35 * curVisDur;
        const clampedStart = Math.max(0, Math.min(safeDuration - curVisDur, idealStart));

        if (Math.abs(clampedStart - curStart) > 0.05) {
          const nextStart = curStart + (clampedStart - curStart) * 0.12;
          viewStartRef.current = nextStart;
          setViewStart(nextStart);
        }
      }
      animId = requestAnimationFrame(followLoop);
    };

    animId = requestAnimationFrame(followLoop);
    return () => cancelAnimationFrame(animId);
  }, [isPlaying, isFollowSuspended, safeDuration]);

  // 4. Non-passive native wheel listener: trackpad pinch, mouse wheel, horizontal pan
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const handleNativeWheel = (e: WheelEvent) => {
      e.preventDefault();
      dismissGestureHint();

      let normY = e.deltaY;
      let normX = e.deltaX;
      if (e.deltaMode === 1) { // Line delta
        normY *= 20;
        normX *= 20;
      } else if (e.deltaMode === 2) { // Page delta
        normY *= 200;
        normX *= 200;
      }

      // Check for horizontal pan (shiftKey OR horizontal swipe > vertical)
      if (e.shiftKey || Math.abs(normX) > Math.abs(normY) * 1.1) {
        const delta = e.shiftKey ? (Math.abs(normX) > Math.abs(normY) ? normX : normY) : normX;
        const currentZoom = zoomRef.current;
        if (currentZoom > 1.0) {
          const visDur = safeDuration / currentZoom;
          const deltaSec = (delta / el.clientWidth) * visDur;
          panView(deltaSec);
        }
        return;
      }

      // Vertical Wheel / Trackpad Pinch -> Zoom
      const isPinch = e.ctrlKey;
      // Wheel up / Pinch out: normY is negative -> factor > 1 (zoom in)
      // Wheel down / Pinch in: normY is positive -> factor < 1 (zoom out)
      const sensitivity = isPinch ? 0.015 : 0.003;
      const factor = Math.exp(-normY * sensitivity);
      const clampedFactor = Math.max(0.65, Math.min(1.5, factor));

      const minVisDur = Math.min(safeDuration, 4);
      const maxZoom = Math.max(1, safeDuration / minVisDur);
      const currentZoom = zoomRef.current;
      const nextZoom = Math.max(1, Math.min(maxZoom, currentZoom * clampedFactor));

      let focalRatio = 0.5;
      if (isPlaying && !followSuspendedRef.current) {
        // Zoom around playhead
        const curVisDur = safeDuration / currentZoom;
        focalRatio = (playheadRef.current - viewStartRef.current) / curVisDur;
        focalRatio = Math.max(0.05, Math.min(0.95, focalRatio));
      } else {
        // Zoom around cursor position
        const rect = el.getBoundingClientRect();
        focalRatio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      }

      applyZoomImmediate(nextZoom, focalRatio);
    };

    el.addEventListener("wheel", handleNativeWheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", handleNativeWheel);
    };
  }, [safeDuration, isPlaying, dismissGestureHint, panView, applyZoomImmediate]);

  // Keyboard shortcuts: 0 (Fit video), Z (Fit clip), +, -
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      const activeTag = (document.activeElement?.tagName || "").toLowerCase();
      if (activeTag === "input" || activeTag === "textarea") return;

      if (e.key === "0") {
        e.preventDefault();
        fitVideo();
      } else if (e.key.toLowerCase() === "z") {
        e.preventDefault();
        fitClip();
      } else if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        applyZoom(zoomRef.current * 1.5, 0.5);
      } else if (e.key === "-" || e.key === "_") {
        e.preventDefault();
        applyZoom(zoomRef.current / 1.5, 0.5);
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [fitVideo, fitClip, applyZoom]);

  // Animation factor for initial peak rise
  const [riseProgress, setRiseProgress] = useState(animateRise ? 0 : 1);
  useEffect(() => {
    if (!animateRise) {
      setRiseProgress(1);
      return;
    }
    setRiseProgress(0);
    const start = performance.now();
    const durationMs = 600;
    let frameId: number;

    const tick = (now: number) => {
      const elapsed = now - start;
      const t = Math.min(1, elapsed / durationMs);
      const eased = 1 - Math.pow(1 - t, 3);
      setRiseProgress(eased);
      if (t < 1) {
        frameId = requestAnimationFrame(tick);
      }
    };
    frameId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frameId);
  }, [animateRise, clips.length]);

  // Precomputed 1s-resolution density buffer for 60fps performance on 3h videos
  const precomputedDensity = useMemo(() => {
    const totalSecs = Math.max(1, Math.ceil(safeDuration));
    const density = new Float32Array(totalSecs);
    density.fill(0.08);

    for (const clip of clips) {
      const mid = (clip.start + clip.end) / 2;
      const radius = Math.max(8, (clip.end - clip.start) / 2);
      const norm = normalizeScore(clip.virality_score, minScore, maxScore);
      const leftIdx = Math.max(0, Math.floor(mid - radius * 2.2));
      const rightIdx = Math.min(totalSecs - 1, Math.ceil(mid + radius * 2.2));

      for (let s = leftIdx; s <= rightIdx; s++) {
        const dist = Math.abs(s - mid);
        const weight = Math.exp(-Math.pow(dist / (radius * 0.9), 2));
        density[s] += weight * (0.35 + norm * 0.55);
      }
    }
    return density;
  }, [clips, safeDuration, minScore, maxScore]);

  // Compute energy curve density points for current visible window [viewStart, viewEnd]
  const curvePoints = useMemo(() => {
    const samples = 220;
    const points: { x: number; y: number; t: number; score: number }[] = [];
    if (visibleDuration <= 0) return points;
    const totalSecs = precomputedDensity.length;

    for (let i = 0; i <= samples; i++) {
      const frac = i / samples;
      const t = viewStart + frac * visibleDuration;
      const baseIdx = Math.max(0, Math.min(totalSecs - 2, Math.floor(t)));
      const alpha = t - baseIdx;
      const val0 = precomputedDensity[baseIdx];
      const val1 = precomputedDensity[baseIdx + 1];
      const density = val0 + (val1 - val0) * alpha;

      points.push({
        x: frac,
        y: Math.min(0.92, density) * riseProgress,
        t,
        score: density,
      });
    }
    return points;
  }, [precomputedDensity, viewStart, visibleDuration, riseProgress]);

  // Render the smooth area graph to high-DPI canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const width = canvas.parentElement?.clientWidth || 800;
    const height = 72;
    const dpr = window.devicePixelRatio || 1;

    canvas.width = width * dpr;
    canvas.height = height * dpr;
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;

    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, width, height);

    if (curvePoints.length < 2) return;

    // Draw smooth energy graph path
    ctx.beginPath();
    ctx.moveTo(0, height);

    const getX = (p: { x: number }) => p.x * width;
    const getY = (p: { y: number }) => height - p.y * (height - 14) - 6;

    ctx.lineTo(getX(curvePoints[0]), getY(curvePoints[0]));

    for (let i = 0; i < curvePoints.length - 1; i++) {
      const p0 = curvePoints[i];
      const p1 = curvePoints[i + 1];
      const midX = (getX(p0) + getX(p1)) / 2;
      const midY = (getY(p0) + getY(p1)) / 2;
      ctx.quadraticCurveTo(getX(p0), getY(p0), midX, midY);
    }
    const last = curvePoints[curvePoints.length - 1];
    ctx.lineTo(getX(last), getY(last));
    ctx.lineTo(width, height);
    ctx.closePath();

    // Area fill gradient along x-axis (55% opacity in light mode)
    const isLight = typeof document !== "undefined" && !document.documentElement.classList.contains("dark");
    const fillGrad = ctx.createLinearGradient(0, 0, width, 0);
    if (isLight) {
      fillGrad.addColorStop(0, "rgba(91, 108, 255, 0.55)");   // #5B6CFF
      fillGrad.addColorStop(0.5, "rgba(214, 51, 138, 0.55)"); // #D6338A
      fillGrad.addColorStop(1, "rgba(224, 134, 0, 0.55)");   // #E08600
    } else {
      fillGrad.addColorStop(0, "rgba(91, 108, 255, 0.18)");   // low
      fillGrad.addColorStop(0.5, "rgba(224, 72, 155, 0.20)"); // mid
      fillGrad.addColorStop(1, "rgba(255, 176, 32, 0.22)");   // high
    }
    ctx.fillStyle = fillGrad;
    ctx.fill();

    // Smooth stroke along the top edge
    ctx.beginPath();
    ctx.moveTo(getX(curvePoints[0]), getY(curvePoints[0]));
    for (let i = 0; i < curvePoints.length - 1; i++) {
      const p0 = curvePoints[i];
      const p1 = curvePoints[i + 1];
      const midX = (getX(p0) + getX(p1)) / 2;
      const midY = (getY(p0) + getY(p1)) / 2;
      ctx.quadraticCurveTo(getX(p0), getY(p0), midX, midY);
    }
    ctx.lineTo(getX(last), getY(last));
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = fillGrad;
    ctx.stroke();
  }, [curvePoints]);

  // Adaptive ruler ticks according to current zoom level
  const adaptiveTicks = useMemo(() => {
    if (visibleDuration <= 0) return [];

    let step = 300; // 5 min
    if (visibleDuration <= 10) step = 1;
    else if (visibleDuration <= 25) step = 2;
    else if (visibleDuration <= 60) step = 5;
    else if (visibleDuration <= 120) step = 10;
    else if (visibleDuration <= 300) step = 30;
    else if (visibleDuration <= 900) step = 60;
    else if (visibleDuration <= 1800) step = 120;
    else if (visibleDuration <= 3600) step = 300;
    else if (visibleDuration <= 7200) step = 600;
    else step = 900;

    const ticks: { time: number; pct: number }[] = [];
    const firstTick = Math.ceil(viewStart / step) * step;
    const maxTick = viewStart + visibleDuration;

    for (let t = firstTick; t <= maxTick; t += step) {
      const pct = ((t - viewStart) / visibleDuration) * 100;
      if (pct >= 0 && pct <= 100) {
        ticks.push({
          time: t,
          pct,
        });
      }
    }
    return ticks;
  }, [viewStart, visibleDuration]);

  // Find transcript snippet for hover preview
  const hoverSnippet = useMemo(() => {
    if (hoverTime === null || !segments.length) return null;
    const seg = segments.find((s) => hoverTime >= s.start && hoverTime <= s.end);
    return seg ? seg.text : null;
  }, [hoverTime, segments]);

  // Two-finger touch gesture (pinch to zoom and two-finger pan)
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    let touchState: {
      initialDistance: number;
      initialMidX: number;
      initialZoom: number;
      initialViewStart: number;
    } | null = null;

    const handleTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        e.preventDefault();
        const t1 = e.touches[0];
        const t2 = e.touches[1];
        const dist = Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
        const midX = (t1.clientX + t2.clientX) / 2;
        touchState = {
          initialDistance: dist,
          initialMidX: midX,
          initialZoom: zoomRef.current,
          initialViewStart: viewStartRef.current,
        };
      }
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (e.touches.length === 2 && touchState) {
        e.preventDefault();
        const t1 = e.touches[0];
        const t2 = e.touches[1];
        const dist = Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
        const currentMidX = (t1.clientX + t2.clientX) / 2;

        const rect = el.getBoundingClientRect();
        const focalRatio = Math.max(0, Math.min(1, (touchState.initialMidX - rect.left) / rect.width));

        const scale = dist / Math.max(1, touchState.initialDistance);
        const targetZoom = Math.max(1, Math.min(25, touchState.initialZoom * scale));

        const visDur = safeDuration / targetZoom;
        const panDeltaSeconds = -((currentMidX - touchState.initialMidX) / rect.width) * visDur;

        const focalTime = touchState.initialViewStart + focalRatio * (safeDuration / touchState.initialZoom);
        let nextViewStart = focalTime - focalRatio * visDur + panDeltaSeconds;
        nextViewStart = Math.max(0, Math.min(safeDuration - visDur, nextViewStart));

        setZoom(targetZoom);
        setViewStart(nextViewStart);
      }
    };

    const handleTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) {
        touchState = null;
      }
    };

    el.addEventListener("touchstart", handleTouchStart, { passive: false });
    el.addEventListener("touchmove", handleTouchMove, { passive: false });
    el.addEventListener("touchend", handleTouchEnd);
    el.addEventListener("touchcancel", handleTouchEnd);

    return () => {
      el.removeEventListener("touchstart", handleTouchStart);
      el.removeEventListener("touchmove", handleTouchMove);
      el.removeEventListener("touchend", handleTouchEnd);
      el.removeEventListener("touchcancel", handleTouchEnd);
    };
  }, [safeDuration]);

  // Dragging event listeners (Playhead seek, Start trim, End trim, Move/Slide clip, Minimap pan)
  useEffect(() => {
    const handlePointerMove = (e: PointerEvent) => {
      if (!dragging) return;

      if (dragging.type === "minimap") {
        if (!minimapRef.current) return;
        const rect = minimapRef.current.getBoundingClientRect();
        if (rect.width <= 0) return;
        const currentZoom = zoomRef.current;
        const currentVisDur = safeDuration / currentZoom;
        const clickRatio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        const centerTime = clickRatio * safeDuration;
        const nextStart = Math.max(0, Math.min(safeDuration - currentVisDur, centerTime - currentVisDur / 2));
        setViewStart(nextStart);
        return;
      }

      if (!containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
      if (rect.width <= 0) return;

      const currentZoom = zoomRef.current;
      const currentVisDur = safeDuration / currentZoom;
      const currentViewStart = viewStartRef.current;

      const deltaPixels = e.clientX - dragging.originX;
      // Scaled by visibleDuration so pointer motion is 1:1 on screen
      const deltaT = (deltaPixels / rect.width) * currentVisDur;

      if (dragging.type === "playhead") {
        const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        const seekTime = Math.max(0, Math.min(safeDuration, currentViewStart + ratio * currentVisDur));
        const now = performance.now();
        if (now - lastScrubTimeRef.current >= 33) {
          lastScrubTimeRef.current = now;
          onSeekRef.current(seekTime);
        }
      } else if (dragging.clipId) {
        if (dragging.type === "start") {
          const newStart = Math.max(0, Math.min(dragging.end - 0.5, Math.round((dragging.start + deltaT) * 10) / 10));
          const newLen = Math.round((dragging.end - newStart) * 10) / 10;
          const diff = Math.round((dragging.start - newStart) * 10) / 10;
          setDragFeedback({
            text: `Length: ${newLen.toFixed(1)}s (${diff >= 0 ? `+${diff.toFixed(1)}` : `${diff.toFixed(1)}`}s)`,
            subtext: `Start: ${formatTimestamp(newStart, hours)}`,
          });
          onChangeRangeRef.current(dragging.clipId, newStart, dragging.end);
          onSeekRef.current(newStart);
        } else if (dragging.type === "end") {
          const newEnd = Math.min(safeDuration, Math.max(dragging.start + 0.5, Math.round((dragging.end + deltaT) * 10) / 10));
          const newLen = Math.round((newEnd - dragging.start) * 10) / 10;
          const diff = Math.round((newEnd - dragging.end) * 10) / 10;
          setDragFeedback({
            text: `Length: ${newLen.toFixed(1)}s (${diff >= 0 ? `+${diff.toFixed(1)}` : `${diff.toFixed(1)}`}s)`,
            subtext: `End: ${formatTimestamp(newEnd, hours)}`,
          });
          onChangeRangeRef.current(dragging.clipId, dragging.start, newEnd);
          onSeekRef.current(newEnd);
        } else if (dragging.type === "move") {
          // Slide whole clip window forward & backward preserving duration
          const span = dragging.end - dragging.start;
          let newStart = Math.round((dragging.start + deltaT) * 10) / 10;
          newStart = Math.max(0, Math.min(safeDuration - span, newStart));
          const newEnd = Math.round((newStart + span) * 10) / 10;

          const actualShift = Math.round((newStart - dragging.start) * 10) / 10;
          setDragFeedback({
            text: `${formatTimestamp(newStart, hours)} – ${formatTimestamp(newEnd, hours)}`,
            subtext: `Shift: ${actualShift >= 0 ? `+${actualShift.toFixed(1)}` : `${actualShift.toFixed(1)}`}s`,
          });

          onChangeRangeRef.current(dragging.clipId, newStart, newEnd);
          onSeekRef.current(newStart);

          // Auto-pan view near viewport edges while sliding
          if (currentZoom > 1) {
            if (e.clientX > rect.right - 40 && currentViewStart < safeDuration - currentVisDur) {
              panView(currentVisDur * 0.02);
            } else if (e.clientX < rect.left + 40 && currentViewStart > 0) {
              panView(-currentVisDur * 0.02);
            }
          }
        }
      }
    };

    const handlePointerUp = (e: PointerEvent) => {
      if (dragging?.type === "playhead" && containerRef.current) {
        const rect = containerRef.current.getBoundingClientRect();
        const currentZoom = zoomRef.current;
        const currentVisDur = safeDuration / currentZoom;
        const currentViewStart = viewStartRef.current;
        const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        const finalSeekTime = Math.max(0, Math.min(safeDuration, currentViewStart + ratio * currentVisDur));
        onSeekRef.current(finalSeekTime);
      }
      if (isScrubbingRef.current) {
        isScrubbingRef.current = false;
        onScrubEndRef.current?.();
      }
      setDragging(null);
      setDragFeedback(null);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };

    if (dragging) {
      document.body.style.userSelect = "none";
      if (dragging.type === "move") {
        document.body.style.cursor = "grabbing";
      } else if (dragging.type === "start" || dragging.type === "end") {
        document.body.style.cursor = "ew-resize";
      }
      window.addEventListener("pointermove", handlePointerMove);
      window.addEventListener("pointerup", handlePointerUp);
      window.addEventListener("pointercancel", handlePointerUp);
    }

    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerUp);
    };
  }, [dragging, safeDuration, panView, hours]);

  const getTimeFromClientX = (clientX: number): number => {
    if (!containerRef.current) return 0;
    const rect = containerRef.current.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return viewStart + ratio * visibleDuration;
  };

  const playheadPercent = ((playhead - viewStart) / visibleDuration) * 100;
  const isPlayheadVisible = playheadPercent >= 0 && playheadPercent <= 100;

  return (
    <div className="w-full bg-recessed/40 dark:bg-sidebar border-b border-line select-none flex flex-col relative group/timeline">
      {/* Non-interactive Zoom Indicator (Fades in for 1s after any zoom) */}
      {zoomIndicator && (
        <div className="absolute top-2 right-4 z-40 bg-panel/90 backdrop-blur-md border border-line px-2.5 py-1 rounded-md shadow-sm text-11 font-mono font-semibold text-text-secondary pointer-events-none transition-opacity duration-300">
          {zoomIndicator}
        </div>
      )}

      {/* One-time Timeline Gesture Hint */}
      {showGestureHint && (
        <div
          onClick={dismissGestureHint}
          className="absolute top-2 left-1/2 -translate-x-1/2 z-40 bg-panel/95 backdrop-blur-md border border-line px-3 py-1 rounded-full shadow-md text-11 text-text-secondary flex items-center gap-2 cursor-pointer hover:bg-raised transition-all"
        >
          <span>Pinch or scroll to zoom. Swipe sideways to pan.</span>
          <span className="text-[10px] text-text-tertiary">✕</span>
        </div>
      )}

      {/* Off-screen Playhead Jump Markers */}
      {isFollowSuspended && playhead < viewStart && (
        <button
          type="button"
          onClick={recenterPlayhead}
          title="Jump to playhead"
          className="absolute left-2 top-1/2 -translate-y-1/2 z-40 bg-panel/95 backdrop-blur-md border border-line p-1.5 rounded-full shadow-md hover:bg-raised text-primary transition-all cursor-pointer flex items-center justify-center"
        >
          <ChevronLeft className="w-3.5 h-3.5" />
        </button>
      )}
      {isFollowSuspended && playhead > viewStart + visibleDuration && (
        <button
          type="button"
          onClick={recenterPlayhead}
          title="Jump to playhead"
          className="absolute right-2 top-1/2 -translate-y-1/2 z-40 bg-panel/95 backdrop-blur-md border border-line p-1.5 rounded-full shadow-md hover:bg-raised text-primary transition-all cursor-pointer flex items-center justify-center"
        >
          <ChevronRight className="w-3.5 h-3.5" />
        </button>
      )}

      {/* Container with 16px horizontal side padding */}
      <div className="px-4 w-full pt-1">
        {/* 72px High Catch Strip Track */}
        <div
          ref={containerRef}
          onPointerDown={(e) => {
            const target = e.target as HTMLElement;
            // Trim handles or move handles take priority
            if (target.closest('[data-draghandle="start"]') || target.closest('[data-draghandle="end"]') || target.closest('[data-draghandle="move"]')) {
              return;
            }

            dismissGestureHint();
            const t = getTimeFromClientX(e.clientX);

            // Handle direct drag on playhead handle
            if (target.closest('[data-draghandle="playhead"]')) {
              e.preventDefault();
              isScrubbingRef.current = true;
              onScrubStartRef.current?.();
              setDragging({
                type: "playhead",
                originX: e.clientX,
                start: playheadRef.current,
                end: playheadRef.current,
              });
              return;
            }

            // Clicking on unselected clip peak
            const peakEl = target.closest("[data-peak]");
            if (peakEl) {
              const clipId = peakEl.getAttribute("data-clip-id");
              if (clipId) {
                if (clipId !== selectedId) {
                  onSelect(clipId);
                  onSeekRef.current(t);
                  onPlayRef.current?.();
                  onSetClipModeRef.current?.(true);
                  return;
                } else {
                  // Click inside selected clip peak
                  onSeekRef.current(t);
                  if (!isPlaying) onPlayRef.current?.();
                  onSetClipModeRef.current?.(true);
                  return;
                }
              }
            }

            // Check if clicking inside selected clip range
            if (selectedClip && t >= selectedClip.start && t <= selectedClip.end) {
              onSeekRef.current(t);
              if (!isPlaying) onPlayRef.current?.();
              onSetClipModeRef.current?.(true);
            } else {
              // Clicked track outside clip: seeks, keeps play/pause state, leaves clip mode
              onSeekRef.current(t);
              onSetClipModeRef.current?.(false);
            }

            // Continuous scrub on drag
            isScrubbingRef.current = true;
            onScrubStartRef.current?.();
            setDragging({
              type: "playhead",
              originX: e.clientX,
              start: t,
              end: t,
            });
          }}
          onPointerMove={(e) => {
            if (!containerRef.current) return;
            const rect = containerRef.current.getBoundingClientRect();
            const t = getTimeFromClientX(e.clientX);
            setHoverTime(t);
            setHoverX(e.clientX - rect.left);
          }}
          onPointerLeave={() => {
            if (!dragging) {
              setHoverTime(null);
              setHoverX(null);
              setLocalHoveredClipId(null);
              onHoverClip?.(null);
            }
          }}
          className="relative w-full h-[72px] overflow-visible cursor-crosshair"
        >
          {/* Background Canvas for Smooth KDE Energy Area Graph */}
          <canvas ref={canvasRef} className="absolute inset-0 pointer-events-none" />

          {/* Selected Clip Highlight Region with Draggable Edge Trim Handles & Sliding Body */}
          {selectedClip && (() => {
            const leftPct = ((selectedClip.start - viewStart) / visibleDuration) * 100;
            const widthPct = Math.max(0.4, ((selectedClip.end - selectedClip.start) / visibleDuration) * 100);

            // Hide if completely outside visible window
            if (leftPct + widthPct < -5 || leftPct > 105) return null;

            return (
              <div
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  fitClip();
                }}
                style={{
                  left: `${leftPct}%`,
                  width: `${widthPct}%`,
                }}
                className="absolute top-0 bottom-0 pointer-events-none z-20 group/clipregion"
              >
                {/* Live Floating Badge while lengthening/trimming or repositioning */}
                {dragFeedback && (
                  <div className="absolute -top-7 left-1/2 -translate-x-1/2 whitespace-nowrap bg-primary text-white text-11 font-semibold px-2.5 py-0.5 rounded shadow-lg flex items-center gap-1.5 tabular-nums pointer-events-none z-50">
                    <span>{dragFeedback.text}</span>
                    {dragFeedback.subtext && (
                      <span className="opacity-75 font-normal text-10">({dragFeedback.subtext})</span>
                    )}
                  </div>
                )}

                {/* Center Repositioning Body: Drag to shift clip window */}
                <div
                  data-draghandle="move"
                  onPointerDown={(e) => {
                    const target = e.target as HTMLElement;
                    if (
                      target.closest('[data-draghandle="start"]') ||
                      target.closest('[data-draghandle="end"]') ||
                      target.closest('[data-excised-cut]')
                    ) return;
                    e.preventDefault();
                    e.stopPropagation();
                    setDragging({
                      type: "move",
                      clipId: selectedClip.id,
                      originX: e.clientX,
                      start: selectedClip.start,
                      end: selectedClip.end,
                    });
                    setDragFeedback({
                      text: `${formatTimestamp(selectedClip.start, hours)} – ${formatTimestamp(selectedClip.end, hours)}`,
                      subtext: "Shift: 0.0s",
                    });
                  }}
                  title="Drag to reposition clip range"
                  className={cn(
                    "absolute inset-y-0 left-3 right-3 cursor-grab active:cursor-grabbing bg-primary/20 hover:bg-primary/25 border-y-2 border-primary/60 transition-colors pointer-events-auto",
                    dragging?.type === "move" && "bg-primary/30 border-primary"
                  )}
                />

                {/* Excised internal jump-cut bands (hatched/dimmed regions; click to toggle individual cut) */}
                {(selectedClip.excised_spans || []).map((cut, cutIdx) => {
                  const clipSpan = Math.max(0.1, selectedClip.end - selectedClip.start);
                  const cutLeftPct = Math.max(0, ((cut.start - selectedClip.start) / clipSpan) * 100);
                  const cutWidthPct = Math.max(1.2, Math.min(100 - cutLeftPct, ((cut.end - cut.start) / clipSpan) * 100));
                  const isDisabled = Boolean(cut.disabled);
                  return (
                    <button
                      key={`cut_${cutIdx}`}
                      type="button"
                      data-excised-cut={cutIdx}
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleExcisedCut?.(selectedClip.id, cutIdx);
                      }}
                      title={`${isDisabled ? "Re-enable" : "Restore / Disable"} jump-cut (${cut.reason || "silence/fluff"}: ${cut.start.toFixed(1)}s–${cut.end.toFixed(1)}s)`}
                      style={{
                        left: `${cutLeftPct}%`,
                        width: `${cutWidthPct}%`,
                        backgroundImage: isDisabled
                          ? undefined
                          : "repeating-linear-gradient(45deg, rgba(245,158,11,0.28), rgba(245,158,11,0.28) 3px, rgba(0,0,0,0.45) 3px, rgba(0,0,0,0.45) 6px)",
                      }}
                      className={cn(
                        "absolute top-1 bottom-1 z-30 pointer-events-auto cursor-pointer rounded-xs border transition-opacity",
                        isDisabled
                          ? "border-dashed border-white/30 bg-white/10 opacity-40 hover:opacity-75"
                          : "border-amber-400/70 opacity-90 hover:opacity-100"
                      )}
                    />
                  );
                })}

                {/* In Handle (Start): Drag left to increase clip length, drag right to trim */}
                <div
                  data-draghandle="start"
                  onPointerDown={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setDragging({
                      type: "start",
                      clipId: selectedClip.id,
                      originX: e.clientX,
                      start: selectedClip.start,
                      end: selectedClip.end,
                    });
                    const currentLen = Math.round((selectedClip.end - selectedClip.start) * 10) / 10;
                    setDragFeedback({
                      text: `Length: ${currentLen.toFixed(1)}s`,
                      subtext: `Start: ${formatTimestamp(selectedClip.start, hours)}`,
                    });
                  }}
                  title="Drag left to increase clip length (backward), right to trim"
                  className="absolute left-0 top-0 bottom-0 w-7 -translate-x-1/2 cursor-ew-resize pointer-events-auto flex items-center justify-center group/handle z-40 touch-none select-none"
                >
                  <div className="w-2 h-full max-h-[56px] rounded-l-md bg-primary group-hover/handle:w-2.5 group-hover/handle:bg-primary-hover transition-all shadow-md flex items-center justify-center">
                    <div className="w-0.5 h-3.5 bg-white/80 rounded-full" />
                  </div>
                </div>

                {/* Out Handle (End): Drag right to increase clip length, drag left to trim */}
                <div
                  data-draghandle="end"
                  onPointerDown={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setDragging({
                      type: "end",
                      clipId: selectedClip.id,
                      originX: e.clientX,
                      start: selectedClip.start,
                      end: selectedClip.end,
                    });
                    const currentLen = Math.round((selectedClip.end - selectedClip.start) * 10) / 10;
                    setDragFeedback({
                      text: `Length: ${currentLen.toFixed(1)}s`,
                      subtext: `End: ${formatTimestamp(selectedClip.end, hours)}`,
                    });
                  }}
                  title="Drag right to increase clip length (forward), left to trim"
                  className="absolute right-0 top-0 bottom-0 w-7 translate-x-1/2 cursor-ew-resize pointer-events-auto flex items-center justify-center group/handle z-40 touch-none select-none"
                >
                  <div className="w-2 h-full max-h-[56px] rounded-r-md bg-primary group-hover/handle:w-2.5 group-hover/handle:bg-primary-hover transition-all shadow-md flex items-center justify-center">
                    <div className="w-0.5 h-3.5 bg-white/80 rounded-full" />
                  </div>
                </div>
              </div>
            );
          })()}

          {/* Suggested Clips Peaks Rising from the Baseline */}
          {clips.map((clip) => {
            const midT = (clip.start + clip.end) / 2;
            const leftPct = ((midT - viewStart) / visibleDuration) * 100;

            // Skip off-screen peaks
            if (leftPct < -5 || leftPct > 105) return null;

            const norm = normalizeScore(clip.virality_score, minScore, maxScore);
            const heatColor = getHeatColor(norm);
            const isSelected = clip.id === selectedId;
            const isHovered = hoveredClipId === clip.id;

            // Peak height (72px max container)
            const peakHeightPx = (22 + norm * 34) * riseProgress;

            return (
              <div
                key={clip.id}
                data-peak="true"
                data-clip-id={clip.id}
                style={{ left: `${leftPct}%`, bottom: "0px" }}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelect(clip.id);
                  onSeek(clip.start);
                  onPlayRef.current?.();
                  onSetClipModeRef.current?.(true);
                }}
                onPointerEnter={() => {
                  setLocalHoveredClipId(clip.id);
                  onHoverClip?.(clip.id);
                }}
                onPointerLeave={() => {
                  setLocalHoveredClipId(null);
                  onHoverClip?.(null);
                }}
                className="absolute -translate-x-1/2 flex flex-col items-center justify-end z-20 cursor-pointer pointer-events-auto group/peak"
              >
                {/* 6px unselected dots; 10px selected dot with soft ring and 1px vertical guide line */}
                <div
                  style={{
                    height: `${peakHeightPx}px`,
                    transition: "height 0.4s cubic-bezier(0.16, 1, 0.3, 1)",
                  }}
                  className="flex flex-col items-center justify-start"
                >
                  <div
                    style={{ backgroundColor: isSelected ? "var(--primary)" : heatColor }}
                    className={cn(
                      "transition-all",
                      isSelected
                        ? "w-2.5 h-2.5 rounded-full ring-2 ring-primary/50 ring-offset-1 ring-offset-panel shadow-sm bg-primary"
                        : "w-1.5 h-1.5 rounded-full opacity-85 group-hover/peak:scale-125 group-hover/peak:opacity-100"
                    )}
                  />
                  <div
                    style={{
                      backgroundColor: isSelected ? "var(--primary)" : "currentColor",
                      opacity: isSelected ? 0.7 : 0.25,
                    }}
                    className={cn(
                      "w-px flex-1 mt-0.5",
                      isSelected ? "text-primary" : "text-line"
                    )}
                  />
                </div>

                {/* Peak Hover Tooltip: Title, Range, Score */}
                {(isHovered || (isSelected && hoverTime !== null && Math.abs(hoverTime - midT) < (clip.end - clip.start) / 2)) && (
                  <div className="absolute bottom-full mb-2 whitespace-nowrap bg-card border border-line px-2.5 py-1.5 rounded-md shadow-card text-left pointer-events-none z-50">
                    <p className="text-13 font-semibold text-text-primary leading-snug line-clamp-1 max-w-[240px]">
                      {clip.title}
                    </p>
                    <div className="flex items-center gap-2 mt-0.5 text-12 text-text-tertiary tabular-nums">
                      <span>
                        {formatTimestamp(clip.start, hours)} – {formatTimestamp(clip.end, hours)}
                      </span>
                      <span className="flex items-center gap-1 font-semibold" style={{ color: heatColor }}>
                        <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: heatColor }} />
                        {clip.virality_score.toFixed(1)}
                      </span>
                    </div>
                  </div>
                )}
              </div>
            );
          })}

          {/* Hover Ghost Needle & Transcript Snippet Tooltip */}
          {hoverX !== null && hoverTime !== null && !dragging && (
            <div
              style={{ left: `${((hoverTime - viewStart) / visibleDuration) * 100}%` }}
              className="absolute top-0 bottom-0 w-px bg-text-tertiary/40 pointer-events-none -translate-x-1/2 z-30"
            >
              <div className="absolute bottom-full mb-2 left-1/2 -translate-x-1/2 bg-raised border border-hairline px-2.5 py-1 rounded-md shadow-xl text-left pointer-events-none whitespace-nowrap max-w-xs z-50">
                <span className="text-12 font-medium text-text-primary tabular-nums">
                  {formatTimestamp(hoverTime, hours)}
                </span>
                {hoverSnippet && (
                  <p className="text-12 text-text-secondary font-serif italic line-clamp-1 max-w-[200px] mt-0.5">
                    &ldquo;{hoverSnippet}&rdquo;
                  </p>
                )}
              </div>
            </div>
          )}

          {/* 1px Primary Playhead with draggable circular handle at top */}
          {isPlayheadVisible && (
            <div
              style={{ left: `${playheadPercent}%` }}
              className="absolute top-0 bottom-0 w-px bg-primary z-40 pointer-events-none -translate-x-1/2"
            >
              <div
                data-draghandle="playhead"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  e.preventDefault();
                  isScrubbingRef.current = true;
                  onScrubStartRef.current?.();
                  setDragging({
                    type: "playhead",
                    originX: e.clientX,
                    start: playheadRef.current,
                    end: playheadRef.current,
                  });
                }}
                className="w-3.5 h-3.5 rounded-full bg-primary -translate-x-[6px] -translate-y-1.5 shadow-md border-2 border-raised cursor-ew-resize pointer-events-auto hover:scale-125 transition-transform"
              />
            </div>
          )}
        </div>

        {/* 16px Adaptive Time Axis: Tabular-nums time labels adapting to current zoom (double-click to fit video) */}
        <div
          onDoubleClick={(e) => {
            e.stopPropagation();
            fitVideo();
          }}
          title="Double-click to fit full video overview"
          className="h-4 relative w-full border-t border-hairline/60 flex items-center select-none overflow-hidden cursor-pointer"
        >
          {adaptiveTicks.map((tick) => (
            <div
              key={tick.time}
              style={{ left: `${tick.pct}%` }}
              className="absolute top-0 -translate-x-1/2 flex flex-col items-center pointer-events-none"
            >
              <div className="w-px h-1 bg-hairline" />
              <span className="text-11 tabular-nums text-text-tertiary leading-none mt-0.5">
                {formatTimestamp(tick.time, hours)}
              </span>
            </div>
          ))}
        </div>

        {/* Minimap Overview Bar: Rendered when zoomed in to easily pan across entire video */}
        {zoom > 1.05 && (
          <div
            ref={minimapRef}
            onPointerDown={(e) => {
              if (!minimapRef.current) return;
              const rect = minimapRef.current.getBoundingClientRect();
              const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
              const centerTime = ratio * safeDuration;
              const nextStart = Math.max(0, Math.min(safeDuration - visibleDuration, centerTime - visibleDuration / 2));
              setViewStart(nextStart);
              setDragging({
                type: "minimap",
                originX: e.clientX,
                start: nextStart,
                end: nextStart + visibleDuration,
              });
            }}
            title="Overview minimap: Click or drag to pan timeline"
            className="h-3 my-1 relative w-full bg-raised/70 rounded-full overflow-hidden cursor-pointer border border-line"
          >
            {/* Full duration clip indicators on minimap */}
            {clips.map((clip) => {
              const startPct = (clip.start / safeDuration) * 100;
              const widthPct = Math.max(0.5, ((clip.end - clip.start) / safeDuration) * 100);
              const isSelected = clip.id === selectedId;
              return (
                <div
                  key={`minimap-${clip.id}`}
                  style={{ left: `${startPct}%`, width: `${widthPct}%` }}
                  className={cn(
                    "absolute top-0 bottom-0 rounded-xs pointer-events-none",
                    isSelected ? "bg-primary" : "bg-text-tertiary/30"
                  )}
                />
              );
            })}

            {/* Viewport Window Box */}
            <div
              style={{
                left: `${(viewStart / safeDuration) * 100}%`,
                width: `${Math.max(1, (visibleDuration / safeDuration) * 100)}%`,
              }}
              className="absolute top-0 bottom-0 bg-primary/30 border border-primary/80 rounded-full cursor-grab active:cursor-grabbing pointer-events-none"
            />
          </div>
        )}
      </div>
    </div>
  );
}
