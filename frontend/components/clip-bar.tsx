"use client";

import { useEffect, useRef, useState } from "react";
import { Play, Download, Loader2, ChevronDown } from "lucide-react";
import { InfinityArrowIcon } from "@/components/icons";
import { formatTimestamp, parseTimestamp, formatClipDuration } from "@/lib/time";
import type { ExportFormatType } from "@/components/export/ExportMenu";
import { cn } from "@/lib/utils";

export type ExportQuality = "source" | "1080p" | "2k" | "4k";

const EXPORT_OPTIONS: { id: ExportQuality; label: string; meta: string }[] = [
  { id: "source", label: "Normal", meta: "Original source quality" },
  { id: "1080p", label: "1080p HD", meta: "Full HD · Crisp MP4" },
  { id: "2k", label: "2K QHD", meta: "1440p · Sharp MP4" },
  { id: "4k", label: "4K UHD", meta: "2160p · Ultra-sharp MP4" },
];

interface ClipBarProps {
  start: number;
  end: number;
  coreStart?: number;
  coreEnd?: number;
  duration: number;
  hours: boolean;
  loop: boolean;
  ratio?: string;
  loudnorm?: boolean;
  exportQuality?: ExportQuality;
  isExporting?: boolean;
  exportingFormat?: ExportFormatType | null;
  onUpdateRange: (newStart: number, newEnd: number) => void;
  onPlayClip: () => void;
  onToggleLoop: () => void;
  onToggleLoudnorm?: () => void;
  onChangeExportQuality?: (q: ExportQuality) => void;
  onExport?: (format: ExportFormatType) => void;
  onExport16x9?: (quality?: ExportQuality) => void;
}

export function ClipBar({
  start,
  end,
  duration,
  hours,
  loop,
  isExporting = false,
  onUpdateRange,
  onPlayClip,
  onToggleLoop,
  onChangeExportQuality,
  onExport16x9,
}: ClipBarProps) {
  const [inInput, setInInput] = useState(formatTimestamp(start, hours));
  const [outInput, setOutInput] = useState(formatTimestamp(end, hours));
  const [isEditingIn, setIsEditingIn] = useState(false);
  const [isEditingOut, setIsEditingOut] = useState(false);
  const [isExportMenuOpen, setIsExportMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isEditingIn) setInInput(formatTimestamp(start, hours));
  }, [start, hours, isEditingIn]);

  useEffect(() => {
    if (!isEditingOut) setOutInput(formatTimestamp(end, hours));
  }, [end, hours, isEditingOut]);

  useEffect(() => {
    if (!isExportMenuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setIsExportMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, [isExportMenuOpen]);

  const clipDuration = Math.max(0, end - start);

  const commitIn = () => {
    setIsEditingIn(false);
    const parsed = parseTimestamp(inInput);
    if (parsed === null || parsed < 0 || parsed >= end - 0.5) {
      setInInput(formatTimestamp(start, hours));
      return;
    }
    onUpdateRange(Math.round(parsed * 10) / 10, end);
  };

  const commitOut = () => {
    setIsEditingOut(false);
    const parsed = parseTimestamp(outInput);
    const maxEnd = duration > 0 ? duration : 86400;
    if (parsed === null || parsed <= start + 0.5 || parsed > maxEnd) {
      setOutInput(formatTimestamp(end, hours));
      return;
    }
    onUpdateRange(start, Math.round(parsed * 10) / 10);
  };

  const handlePickQuality = (q: ExportQuality) => {
    setIsExportMenuOpen(false);
    onChangeExportQuality?.(q);
    onExport16x9?.(q);
  };

  return (
    <div className="min-h-[48px] px-2.5 sm:px-4 py-1.5 sm:py-0 bg-panel border-b border-line flex items-center justify-between gap-2 shrink-0 select-none">
      {/* Left: Play + Outlined Start · Subtle Total Length · Outlined End */}
      <div className="flex items-center gap-2 sm:gap-3 text-12 tabular-nums min-w-0">
        <button
          type="button"
          onClick={onPlayClip}
          title="Play clip from start"
          className="w-8 h-8 sm:w-7 sm:h-7 rounded-full bg-primary hover:bg-primary-hover text-white flex items-center justify-center transition-colors cursor-pointer shrink-0 shadow-xs"
        >
          <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
        </button>

        <div className="flex items-center gap-1.5 sm:gap-2">
          {/* Start (outlined) */}
          {isEditingIn ? (
            <input
              type="text"
              autoFocus
              value={inInput}
              onChange={(e) => setInInput(e.target.value)}
              onBlur={commitIn}
              onKeyDown={(e) => e.key === "Enter" && commitIn()}
              className="w-16 px-2 py-0.5 text-center bg-recessed text-text rounded-md border border-primary/60 text-12 font-medium focus:outline-none focus:ring-1 focus:ring-primary"
            />
          ) : (
            <button
              type="button"
              onClick={() => setIsEditingIn(true)}
              title="Click to edit start time"
              className="px-2 py-0.5 rounded-md border border-line bg-recessed/60 hover:bg-hover hover:border-text-tertiary/60 text-text font-medium transition-colors cursor-pointer"
            >
              {formatTimestamp(start, hours)}
            </button>
          )}

          {/* Total length (subtle, less prominent than In/Out) */}
          <span
            className="px-1 text-text-tertiary font-normal text-[11.5px]"
            title="Total clip duration"
          >
            {formatClipDuration(clipDuration, true)}
          </span>

          {/* End (outlined) */}
          {isEditingOut ? (
            <input
              type="text"
              autoFocus
              value={outInput}
              onChange={(e) => setOutInput(e.target.value)}
              onBlur={commitOut}
              onKeyDown={(e) => e.key === "Enter" && commitOut()}
              className="w-16 px-2 py-0.5 text-center bg-recessed text-text rounded-md border border-primary/60 text-12 font-medium focus:outline-none focus:ring-1 focus:ring-primary"
            />
          ) : (
            <button
              type="button"
              onClick={() => setIsEditingOut(true)}
              title="Click to edit end time"
              className="px-2 py-0.5 rounded-md border border-line bg-recessed/60 hover:bg-hover hover:border-text-tertiary/60 text-text font-medium transition-colors cursor-pointer"
            >
              {formatTimestamp(end, hours)}
            </button>
          )}
        </div>
      </div>

      {/* Right: Loop + Export Quality Popover */}
      <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
        <button
          type="button"
          onClick={onToggleLoop}
          aria-pressed={loop}
          aria-label={loop ? "Loop on" : "Loop off"}
          title={
            loop
              ? "Loop ON: clip repeats continuously (click to let playback continue past clip end)"
              : "Loop OFF: playback continues past clip end (click to loop this clip)"
          }
          className={cn(
            "h-8 sm:h-7 px-2 sm:px-2.5 rounded-md flex items-center gap-1.5 text-[11.5px] font-medium border transition-colors cursor-pointer",
            loop
              ? "text-primary bg-primary/12 border-primary/35"
              : "text-text-tertiary border-hairline hover:text-text hover:bg-hover"
          )}
        >
          <InfinityArrowIcon className="w-[16px] h-[16px]" />
          <span className="hidden sm:inline">{loop ? "Loop on" : "Loop off"}</span>
        </button>

        <div className="relative" ref={menuRef}>
          <button
            type="button"
            disabled={isExporting}
            onClick={() => setIsExportMenuOpen((v) => !v)}
            className="h-8 sm:h-7 px-3 rounded-md bg-primary hover:bg-primary-hover disabled:opacity-50 disabled:cursor-not-allowed text-white text-12 font-semibold flex items-center gap-1.5 transition-colors cursor-pointer shadow-xs"
          >
            {isExporting ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Download className="w-3.5 h-3.5" strokeWidth={1.75} />
            )}
            <span>Export</span>
            <ChevronDown className="w-3 h-3 opacity-85" />
          </button>

          {isExportMenuOpen && (
            <div className="absolute right-0 bottom-9 z-[120] w-52 rounded-xl bg-[#14161E] border border-white/15 shadow-2xl p-1.5 space-y-0.5">
              <div className="px-2.5 py-1 text-[10.5px] font-semibold uppercase tracking-wider text-text-tertiary">
                Choose Export Quality
              </div>
              {EXPORT_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => handlePickQuality(opt.id)}
                  className="w-full px-2.5 py-2 rounded-lg text-left hover:bg-white/[0.08] flex items-center justify-between transition-colors cursor-pointer"
                >
                  <span className="text-[12.5px] font-semibold text-white">{opt.label}</span>
                  <span className="text-[10.5px] text-white/55">{opt.meta}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
