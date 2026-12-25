"use client";

import { useEffect, useState } from "react";
import {
  Play,
  Download,
  Loader2,
  Minus,
  Plus,
  Sparkles,
  ArrowRight,
} from "lucide-react";
import { InfinityArrowIcon } from "@/components/icons";
import { formatTimestamp, parseTimestamp, formatClipDuration } from "@/lib/time";
import type { ExportFormatType } from "@/components/export/ExportMenu";
import { cn } from "@/lib/utils";

interface ClipBarProps {
  start: number;
  end: number;
  coreStart?: number;
  coreEnd?: number;
  duration: number; // total video duration
  hours: boolean;
  loop: boolean;
  ratio?: string;
  loudnorm?: boolean;
  isExporting?: boolean;
  exportingFormat?: ExportFormatType | null;
  onUpdateRange: (newStart: number, newEnd: number) => void;
  onPlayClip: () => void;
  onToggleLoop: () => void;
  onToggleLoudnorm?: () => void;
  onExport?: (format: ExportFormatType) => void;
  onExport16x9?: () => void;
  onOpenInCaptions?: () => void;
}

export function ClipBar({
  start,
  end,
  coreStart,
  coreEnd,
  duration,
  hours,
  loop,
  ratio: _ratio,
  loudnorm = false,
  isExporting = false,
  exportingFormat: _exportingFormat,
  onUpdateRange,
  onPlayClip,
  onToggleLoop,
  onToggleLoudnorm,
  onExport,
  onExport16x9,
  onOpenInCaptions,
}: ClipBarProps) {
  const [inInput, setInInput] = useState(formatTimestamp(start, hours));
  const [outInput, setOutInput] = useState(formatTimestamp(end, hours));
  const [isEditingIn, setIsEditingIn] = useState(false);
  const [isEditingOut, setIsEditingOut] = useState(false);

  useEffect(() => {
    if (!isEditingIn) {
      setInInput(formatTimestamp(start, hours));
    }
    if (!isEditingOut) {
      setOutInput(formatTimestamp(end, hours));
    }
  }, [start, end, hours, isEditingIn, isEditingOut]);

  const commitIn = () => {
    setIsEditingIn(false);
    const val = parseTimestamp(inInput);
    if (val !== null && val >= 0 && val < end - 0.2) {
      const rounded = Math.round(val * 10) / 10;
      onUpdateRange(rounded, end);
      setInInput(formatTimestamp(rounded, hours));
    } else {
      setInInput(formatTimestamp(start, hours));
    }
  };

  const commitOut = () => {
    setIsEditingOut(false);
    const val = parseTimestamp(outInput);
    const maxDur = duration > 0 ? duration : Infinity;
    if (val !== null && val > start + 0.2 && val <= maxDur) {
      const rounded = Math.round(val * 10) / 10;
      onUpdateRange(start, rounded);
      setOutInput(formatTimestamp(rounded, hours));
    } else {
      setOutInput(formatTimestamp(end, hours));
    }
  };

  const nudgeIn = (delta: number) => {
    const newStart = Math.max(0, Math.min(end - 0.2, Math.round((start + delta) * 10) / 10));
    onUpdateRange(newStart, end);
  };

  const nudgeOut = (delta: number) => {
    const maxDur = duration > 0 ? duration : start + 3600;
    const newEnd = Math.min(maxDur, Math.max(start + 0.2, Math.round((end + delta) * 10) / 10));
    onUpdateRange(start, newEnd);
  };

  const expandContextBoth = (padSec: number) => {
    const maxDur = duration > 0 ? duration : end + padSec;
    const newStart = Math.max(0, Math.round((start - padSec) * 10) / 10);
    const newEnd = Math.min(maxDur, Math.round((end + padSec) * 10) / 10);
    if (newEnd > newStart + 0.2) {
      onUpdateRange(newStart, newEnd);
    }
  };

  const hasCoreBounds =
    typeof coreStart === "number" &&
    typeof coreEnd === "number" &&
    coreEnd > coreStart + 0.5;
  const isPaddedBeyondCore =
    hasCoreBounds &&
    (start < (coreStart as number) - 0.5 || end > (coreEnd as number) + 0.5);

  const clipDuration = Math.max(0, end - start);

  return (
    <div className="h-11 border-b border-line bg-panel px-4 flex items-center justify-between gap-4 shrink-0 select-none">
      {/* Left: 28px circular play button, inline In/Out text with hover nudges, duration */}
      <div className="flex items-center gap-3.5">
        <button
          type="button"
          onClick={onPlayClip}
          title="Play clip from in point"
          className="w-7 h-7 rounded-full bg-primary hover:bg-primary-hover text-white flex items-center justify-center transition-all cursor-pointer shadow-xs active:scale-95 shrink-0"
        >
          <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
        </button>

        {/* Inline In Point */}
        <div className="flex items-center gap-1 group/in relative text-12 tabular-nums">
          <span className="text-text-tertiary font-normal">In</span>
          {isEditingIn ? (
            <input
              type="text"
              autoFocus
              value={inInput}
              onChange={(e) => setInInput(e.target.value)}
              onBlur={commitIn}
              onKeyDown={(e) => e.key === "Enter" && commitIn()}
              className="w-14 px-1 py-0.5 text-center bg-recessed text-text rounded text-12 font-medium focus:outline-none"
            />
          ) : (
            <span
              onClick={() => setIsEditingIn(true)}
              className="text-text-primary font-medium cursor-pointer hover:bg-hover px-1 py-0.5 rounded transition-colors"
              title="Click to edit timestamp"
            >
              {formatTimestamp(start, hours)}
            </span>
          )}
          <div className="opacity-0 group-hover/in:opacity-100 flex items-center gap-0.5 transition-opacity">
            <button
              type="button"
              onClick={() => nudgeIn(-1)}
              title="-1s"
              className="p-0.5 text-text-tertiary hover:text-text-primary cursor-pointer"
            >
              <Minus className="w-2.5 h-2.5" />
            </button>
            <button
              type="button"
              onClick={() => nudgeIn(1)}
              title="+1s"
              className="p-0.5 text-text-tertiary hover:text-text-primary cursor-pointer"
            >
              <Plus className="w-2.5 h-2.5" />
            </button>
          </div>
        </div>

        {/* Inline Out Point */}
        <div className="flex items-center gap-1 group/out relative text-12 tabular-nums">
          <span className="text-text-tertiary font-normal">Out</span>
          {isEditingOut ? (
            <input
              type="text"
              autoFocus
              value={outInput}
              onChange={(e) => setOutInput(e.target.value)}
              onBlur={commitOut}
              onKeyDown={(e) => e.key === "Enter" && commitOut()}
              className="w-14 px-1 py-0.5 text-center bg-recessed text-text rounded text-12 font-medium focus:outline-none"
            />
          ) : (
            <span
              onClick={() => setIsEditingOut(true)}
              className="text-text-primary font-medium cursor-pointer hover:bg-hover px-1 py-0.5 rounded transition-colors"
              title="Click to edit timestamp"
            >
              {formatTimestamp(end, hours)}
            </span>
          )}
          <div className="opacity-0 group-hover/out:opacity-100 flex items-center gap-0.5 transition-opacity">
            <button
              type="button"
              onClick={() => nudgeOut(-1)}
              title="-1s"
              className="p-0.5 text-text-tertiary hover:text-text-primary cursor-pointer"
            >
              <Minus className="w-2.5 h-2.5" />
            </button>
            <button
              type="button"
              onClick={() => nudgeOut(1)}
              title="+1s"
              className="p-0.5 text-text-tertiary hover:text-text-primary cursor-pointer"
            >
              <Plus className="w-2.5 h-2.5" />
            </button>
          </div>
        </div>

        <span className="text-12 font-normal text-text-secondary tabular-nums">
          {formatClipDuration(clipDuration, true)}
        </span>

        {/* Quick Context Buffer Controls */}
        <div className="flex items-center gap-1 pl-2 border-l border-line/70">
          <button
            type="button"
            disabled={start <= 0.05}
            onClick={() => nudgeIn(-5)}
            title="Pull In point 5s earlier for more lead-in context"
            className="h-6 px-1.5 rounded text-[11px] font-medium tabular-nums text-text-secondary hover:text-text-primary hover:bg-hover disabled:opacity-35 disabled:cursor-not-allowed border border-hairline transition-colors cursor-pointer"
          >
            -5s
          </button>
          <button
            type="button"
            onClick={() => expandContextBoth(5)}
            title="Add 5s context before In and 5s after Out"
            className="h-6 px-2 rounded text-[11px] font-medium text-primary bg-primary/10 hover:bg-primary/15 border border-primary/25 transition-colors cursor-pointer"
          >
            ±5s Context
          </button>
          <button
            type="button"
            disabled={duration > 0 && end >= duration - 0.05}
            onClick={() => nudgeOut(5)}
            title="Push Out point 5s later for more tail context"
            className="h-6 px-1.5 rounded text-[11px] font-medium tabular-nums text-text-secondary hover:text-text-primary hover:bg-hover disabled:opacity-35 disabled:cursor-not-allowed border border-hairline transition-colors cursor-pointer"
          >
            +5s
          </button>
          {isPaddedBeyondCore && (
            <button
              type="button"
              onClick={() => onUpdateRange(coreStart as number, coreEnd as number)}
              title="Tighten clip back to core AI moment bounds"
              className="h-6 px-2 rounded text-[11px] font-medium text-text-secondary hover:text-text-primary hover:bg-hover border border-hairline transition-colors cursor-pointer"
            >
              Tighten
            </button>
          )}
        </div>
      </div>

      {/* Right: Loop + Optional Loudnorm + Clean Export 16:9 + Style & Caption -> */}
      <div className="flex items-center gap-2">
        {onToggleLoudnorm && (
          <button
            type="button"
            onClick={onToggleLoudnorm}
            title="Optional -14 LUFS loudness normalization (disables zero-loss stream copy)"
            className={cn(
              "h-7 px-2 rounded-md text-[11px] font-medium border transition-colors cursor-pointer",
              loudnorm
                ? "text-primary bg-primary/10 border-primary/30"
                : "text-text-tertiary border-hairline hover:text-text-secondary hover:bg-hover"
            )}
          >
            -14 LUFS
          </button>
        )}

        <button
          type="button"
          onClick={onToggleLoop}
          title={loop ? "Loop active (repeats clip)" : "Loop clip (Infinity loop)"}
          className={cn(
            "w-7 h-7 rounded-md flex items-center justify-center transition-colors cursor-pointer",
            loop
              ? "text-primary bg-primary/10"
              : "text-text-tertiary hover:text-text-primary hover:bg-hover"
          )}
        >
          <InfinityArrowIcon className="w-[18px] h-[18px]" />
        </button>

        <button
          type="button"
          disabled={isExporting}
          onClick={() => (onExport16x9 ? onExport16x9() : onExport?.("clip"))}
          className="h-7 px-3 rounded-md border border-line bg-card hover:bg-card-hover disabled:opacity-50 disabled:cursor-not-allowed text-text text-12 font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
        >
          {isExporting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" strokeWidth={1.5} />}
          <span>Export 16:9</span>
        </button>

        {onOpenInCaptions && (
          <button
            type="button"
            onClick={onOpenInCaptions}
            className="h-7 px-3 rounded-md bg-primary hover:bg-primary-hover text-white text-12 font-semibold flex items-center gap-1.5 transition-colors cursor-pointer shadow-xs"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>Style &amp; Caption</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    </div>
  );
}
