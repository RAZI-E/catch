"use client";

import { useMemo, useRef, useState, useEffect } from "react";
import { Clip } from "@/lib/types";
import { formatTimestamp, formatClipDuration } from "@/lib/time";
import { cn } from "@/lib/utils";

interface TimelineProps {
  clips: Clip[];
  duration: number;
  playhead: number;
  selectedId: string | null;
  manualRange: { start: number; end: number } | null;
  onSelect: (id: string) => void;
  onChangeRange: (id: string, start: number, end: number) => void;
  onSeek: (seconds: number) => void;
}

const CLIP_TYPE_THEME: Record<string, { bg: string; border: string; text: string; dot: string }> = {
  story: { bg: "bg-purple-500/20", border: "border-purple-500/50", text: "text-purple-300", dot: "bg-purple-400" },
  insight: { bg: "bg-cyan-500/20", border: "border-cyan-500/50", text: "text-cyan-300", dot: "bg-cyan-400" },
  opinion: { bg: "bg-pink-500/20", border: "border-pink-500/50", text: "text-pink-300", dot: "bg-pink-400" },
  lesson: { bg: "bg-blue-500/20", border: "border-blue-500/50", text: "text-blue-300", dot: "bg-blue-400" },
  funny: { bg: "bg-amber-500/20", border: "border-amber-500/50", text: "text-amber-300", dot: "bg-amber-400" },
  roast: { bg: "bg-rose-500/20", border: "border-rose-500/50", text: "text-rose-300", dot: "bg-rose-400" },
  teaching: { bg: "bg-emerald-500/20", border: "border-emerald-500/50", text: "text-emerald-300", dot: "bg-emerald-400" },
};

export function Timeline({
  clips,
  duration,
  playhead,
  selectedId,
  manualRange,
  onSelect,
  onChangeRange,
  onSeek,
}: TimelineProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [hoverTime, setHoverTime] = useState<number | null>(null);
  const [hoverX, setHoverX] = useState<number | null>(null);
  const [hoverHandle, setHoverHandle] = useState<"start" | "end" | "move" | null>(null);

  const [dragging, setDragging] = useState<{
    type: "playhead" | "start" | "end" | "move";
    clipId?: string;
    originX: number;
    start: number;
    end: number;
  } | null>(null);

  const safeDuration = duration > 0 ? duration : 1;
  const hours = safeDuration >= 3600;

  // Generate smart ruler tick marks based on total duration
  const rulerTicks = useMemo(() => {
    if (safeDuration <= 0) return [];

    let step = 60; // 1 min default
    if (safeDuration <= 180) step = 15;
    else if (safeDuration <= 600) step = 30;
    else if (safeDuration <= 1800) step = 120;
    else if (safeDuration <= 3600) step = 300;
    else if (safeDuration <= 7200) step = 600;
    else step = 900;

    const ticks: { time: number; label: string; pct: number }[] = [];
    for (let t = 0; t <= safeDuration; t += step) {
      ticks.push({
        time: t,
        label: formatTimestamp(t, hours),
        pct: (t / safeDuration) * 100,
      });
    }
    return ticks;
  }, [safeDuration, hours]);

  // Distribute clips into 3 visual lanes so overlapping clips don't collide
  const placedClips = useMemo(() => {
    const sorted = [...clips].sort((a, b) => a.start - b.start);
    const lanes: number[] = [];
    return sorted.map((c) => {
      let laneIndex = lanes.findIndex((laneEnd) => laneEnd <= c.start + 0.2);
      if (laneIndex === -1) {
        laneIndex = lanes.length < 3 ? lanes.length : 0;
        if (laneIndex < lanes.length) lanes[laneIndex] = c.end;
        else lanes.push(c.end);
      } else {
        lanes[laneIndex] = c.end;
      }
      return { clip: c, lane: laneIndex };
    });
  }, [clips]);

  const getTimeFromClientX = (clientX: number) => {
    if (!trackRef.current) return 0;
    const rect = trackRef.current.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return ratio * safeDuration;
  };

  useEffect(() => {
    const handlePointerMove = (e: PointerEvent) => {
      if (!dragging || !trackRef.current) return;
      const rect = trackRef.current.getBoundingClientRect();
      if (rect.width <= 0) return;

      const deltaPixels = e.clientX - dragging.originX;
      const deltaT = (deltaPixels / rect.width) * safeDuration;

      if (dragging.type === "playhead") {
        const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        onSeek(ratio * safeDuration);
      } else if (dragging.clipId) {
        if (dragging.type === "start") {
          // Dragging left (negative deltaT) extends start earlier, lengthening clip
          // Dragging right (positive deltaT) trims start later, shortening clip
          const newStart = Math.max(0, Math.min(dragging.end - 0.5, Math.round((dragging.start + deltaT) * 10) / 10));
          onChangeRange(dragging.clipId, newStart, dragging.end);
          onSeek(newStart);
        } else if (dragging.type === "end") {
          // Dragging right (positive deltaT) extends end later, lengthening clip
          // Dragging left (negative deltaT) trims end earlier, shortening clip
          const newEnd = Math.min(safeDuration, Math.max(dragging.start + 0.5, Math.round((dragging.end + deltaT) * 10) / 10));
          onChangeRange(dragging.clipId, dragging.start, newEnd);
          onSeek(newEnd);
        } else if (dragging.type === "move") {
          // Slip tool: slide whole clip window forward/backward preserving duration
          const span = dragging.end - dragging.start;
          let newStart = Math.round((dragging.start + deltaT) * 10) / 10;
          newStart = Math.max(0, Math.min(safeDuration - span, newStart));
          const newEnd = Math.round((newStart + span) * 10) / 10;
          onChangeRange(dragging.clipId, newStart, newEnd);
          onSeek(newStart);
        }
      }
    };

    const handlePointerUp = () => {
      setDragging(null);
    };

    if (dragging) {
      window.addEventListener("pointermove", handlePointerMove);
      window.addEventListener("pointerup", handlePointerUp);
    }
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
    };
  }, [dragging, safeDuration, onSeek, onChangeRange]);

  const selectedClip = clips.find((c) => c.id === selectedId);
  const activeRange = selectedClip ? { start: selectedClip.start, end: selectedClip.end } : manualRange;
  const playheadPercent = Math.max(0, Math.min(100, (playhead / safeDuration) * 100));

  return (
    <div className="w-full bg-surface border-b border-border/80 px-4 py-2 select-none">
      {/* Timecode Header & Ruler */}
      <div className="flex justify-between items-center text-[10px] text-muted-foreground font-mono mb-1.5">
        <div className="flex items-center gap-2">
          <span className="font-semibold text-foreground">{formatTimestamp(playhead, hours)}</span>
          <span className="opacity-40">/</span>
          <span>{formatTimestamp(safeDuration, hours)}</span>
        </div>
        {selectedClip && (
          <span className="text-[10px] text-muted-foreground truncate max-w-sm">
            Active clip: <strong className="text-foreground">{selectedClip.title}</strong>
          </span>
        )}
      </div>

      {/* Main Timeline Scrubber Box */}
      <div
        ref={trackRef}
        onPointerDown={(e) => {
          const target = e.target as HTMLElement;
          if (target.closest("[data-draghandle]")) return;
          const t = getTimeFromClientX(e.clientX);
          onSeek(t);
          setDragging({
            type: "playhead",
            originX: e.clientX,
            start: t,
            end: t,
          });
        }}
        onPointerMove={(e) => {
          if (!trackRef.current) return;
          const rect = trackRef.current.getBoundingClientRect();
          const t = getTimeFromClientX(e.clientX);
          setHoverTime(t);
          setHoverX(e.clientX - rect.left);
        }}
        onPointerLeave={() => {
          setHoverTime(null);
          setHoverX(null);
        }}
        className="relative h-[72px] bg-surface-muted/70 rounded-lg border border-border/70 cursor-pointer overflow-visible"
      >
        {/* Top Timecode Ruler Row */}
        <div className="h-4 border-b border-border/60 bg-surface/50 relative overflow-hidden pointer-events-none">
          {rulerTicks.map((tick, i) => (
            <div
              key={i}
              style={{ left: `${tick.pct}%` }}
              className="absolute top-0 bottom-0 flex flex-col justify-between -translate-x-1/2"
            >
              <div className="h-1.5 w-px bg-border/80" />
              <span className="text-[8px] font-mono text-muted-foreground/70 leading-none pb-0.5">
                {tick.label}
              </span>
            </div>
          ))}
        </div>

        {/* Visual Clip Lanes */}
        <div className="relative h-[52px]">
          {placedClips.map(({ clip, lane }) => {
            const leftPct = (clip.start / safeDuration) * 100;
            const widthPct = Math.max(0.6, ((clip.end - clip.start) / safeDuration) * 100);
            const isSelected = clip.id === selectedId;
            const theme = CLIP_TYPE_THEME[clip.type] || CLIP_TYPE_THEME.insight;

            return (
              <div
                key={clip.id}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelect(clip.id);
                }}
                style={{
                  left: `${leftPct}%`,
                  width: `${widthPct}%`,
                  top: `${lane * 16 + 2}px`,
                  height: "14px",
                }}
                title={`${clip.title} • ${formatTimestamp(clip.start, hours)} - ${formatTimestamp(clip.end, hours)} (${formatClipDuration(clip.end - clip.start)})`}
                className={cn(
                  "absolute rounded px-1 flex items-center gap-1 border transition-all text-left truncate cursor-pointer",
                  isSelected
                    ? "bg-blue-600/35 border-blue-400 text-blue-100 z-10 shadow-xs ring-1 ring-blue-500/30"
                    : cn(theme.bg, theme.border, "hover:brightness-125 text-foreground/80 z-0")
                )}
              >
                <span className={cn("w-1 h-1 rounded-full shrink-0", isSelected ? "bg-blue-400" : theme.dot)} />
                <span className="truncate text-[8px] font-mono leading-none font-medium">
                  {clip.title}
                </span>
              </div>
            );
          })}

          {/* Ambient Spotlight Dimming outside active clip range */}
          {activeRange && (
            <>
              <div
                style={{ left: 0, width: `${(activeRange.start / safeDuration) * 100}%` }}
                className="absolute top-0 bottom-0 bg-[#121212]/40 pointer-events-none z-15 backdrop-brightness-75 transition-all"
              />
              <div
                style={{
                  left: `${(activeRange.end / safeDuration) * 100}%`,
                  right: 0,
                }}
                className="absolute top-0 bottom-0 bg-[#121212]/40 pointer-events-none z-15 backdrop-brightness-75 transition-all"
              />
            </>
          )}

          {/* Selected Range Highlight - Clean clip area highlight without bars */}
          {activeRange && (
            <div
              style={{
                left: `${(activeRange.start / safeDuration) * 100}%`,
                width: `${Math.max(0.3, ((activeRange.end - activeRange.start) / safeDuration) * 100)}%`,
              }}
              className="absolute top-0 bottom-0 pointer-events-none z-20"
            >
              {/* Highlighted Clip Area Body */}
              <div
                data-draghandle="move"
                onPointerDown={(e) => {
                  const target = e.target as HTMLElement;
                  if (target.closest('[data-draghandle="start"]') || target.closest('[data-draghandle="end"]')) return;
                  e.stopPropagation();
                  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                  if (!selectedClip) return;
                  setDragging({
                    type: "move",
                    clipId: selectedClip.id,
                    originX: e.clientX,
                    start: selectedClip.start,
                    end: selectedClip.end,
                  });
                }}
                onPointerEnter={() => setHoverHandle("move")}
                onPointerLeave={() => setHoverHandle(null)}
                title="Drag to slide clip window (Slip Tool)"
                className="absolute inset-0 cursor-grab active:cursor-grabbing bg-blue-500/25 border border-blue-400/60 rounded-xs pointer-events-auto group"
              >
                {/* Floating Range Duration Badge */}
                <div
                  className={cn(
                    "absolute -top-6 left-1/2 -translate-x-1/2 whitespace-nowrap px-1.5 py-0.5 rounded bg-[#121212]/95 text-white font-mono text-[9px] border border-blue-500/50 shadow-md flex items-center gap-1 pointer-events-none transition-opacity duration-150",
                    hoverHandle === "start" || hoverHandle === "end" || dragging?.type === "start" || dragging?.type === "end"
                      ? "opacity-20"
                      : "opacity-100"
                  )}
                >
                  <span className="font-semibold text-blue-400">{formatClipDuration(activeRange.end - activeRange.start, true)}</span>
                  <span className="text-white/60">•</span>
                  <span>{formatTimestamp(activeRange.start, hours)} – {formatTimestamp(activeRange.end, hours)}</span>
                </div>
              </div>

              {/* In-Point Edge Handle (Left) - Clean edge without bar */}
              <div
                data-draghandle="start"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                  if (!selectedClip) return;
                  setDragging({
                    type: "start",
                    clipId: selectedClip.id,
                    originX: e.clientX,
                    start: selectedClip.start,
                    end: selectedClip.end,
                  });
                }}
                onPointerEnter={() => setHoverHandle("start")}
                onPointerLeave={() => setHoverHandle(null)}
                title="Drag edge to trim start"
                className="absolute left-0 top-0 bottom-0 w-3 -translate-x-1/2 cursor-ew-resize pointer-events-auto z-30"
              >
                {/* Live Floating In-Point Timestamp Tooltip */}
                {(hoverHandle === "start" || dragging?.type === "start") && (
                  <div className="absolute -top-7 left-1/2 -translate-x-1/2 whitespace-nowrap px-2 py-0.5 rounded bg-[#121212] text-blue-200 border border-blue-400 font-mono text-[10px] font-semibold shadow-xl pointer-events-none z-40 animate-in fade-in duration-100 flex items-center gap-1">
                    <span>{formatTimestamp(activeRange.start, hours)}</span>
                  </div>
                )}
              </div>

              {/* Out-Point Edge Handle (Right) - Clean edge without bar */}
              <div
                data-draghandle="end"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                  if (!selectedClip) return;
                  setDragging({
                    type: "end",
                    clipId: selectedClip.id,
                    originX: e.clientX,
                    start: selectedClip.start,
                    end: selectedClip.end,
                  });
                }}
                onPointerEnter={() => setHoverHandle("end")}
                onPointerLeave={() => setHoverHandle(null)}
                title="Drag edge to trim end"
                className="absolute right-0 top-0 bottom-0 w-3 translate-x-1/2 cursor-ew-resize pointer-events-auto z-30"
              >
                {/* Live Floating Out-Point Timestamp Tooltip */}
                {(hoverHandle === "end" || dragging?.type === "end") && (
                  <div className="absolute -top-7 left-1/2 -translate-x-1/2 whitespace-nowrap px-2 py-0.5 rounded bg-[#121212] text-blue-200 border border-blue-400 font-mono text-[10px] font-semibold shadow-xl pointer-events-none z-40 animate-in fade-in duration-100 flex items-center gap-1">
                    <span>{formatTimestamp(activeRange.end, hours)}</span>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Hover Ghost Scrubber Needle */}
          {hoverX !== null && hoverTime !== null && !dragging && (
            <div
              style={{ left: `${(hoverTime / safeDuration) * 100}%` }}
              className="absolute top-0 bottom-0 w-px bg-white/40 pointer-events-none -translate-x-1/2 z-25"
            >
              <div className="absolute -top-5 left-1/2 -translate-x-1/2 px-1 py-0.5 rounded bg-[#121212]/95 text-[8.5px] font-mono text-white/90 border border-border/80 shadow-xs pointer-events-none whitespace-nowrap">
                {formatTimestamp(hoverTime, hours)}
              </div>
            </div>
          )}

          {/* Playhead Needle with Diamond Pin */}
          <div
            style={{ left: `${playheadPercent}%` }}
            className="absolute top-0 bottom-0 w-[2px] bg-blue-400 z-35 pointer-events-none -translate-x-1/2 shadow-xs shadow-blue-400"
          >
            {/* Top Pin Diamond */}
            <div className="w-3 h-3 bg-blue-500 rotate-45 -translate-x-[5px] -translate-y-2.5 shadow-md shadow-blue-500/50 border border-white/50" />
          </div>
        </div>
      </div>
    </div>
  );
}
