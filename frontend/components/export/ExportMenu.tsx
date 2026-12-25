"use client";

import { useEffect, useRef } from "react";
import { FileVideo, FileAudio, Subtitles, Loader2, Upload, Music } from "lucide-react";
import { formatClipDuration } from "@/lib/time";
import { ExportLayout } from "@/lib/types";
import { cn } from "@/lib/utils";

export type ExportFormatType = "clip" | "clip_audio" | "captions";

export interface ExportPackagingControls {
  layout: ExportLayout;
  onChangeLayout: (layout: ExportLayout) => void;
  tightenCuts: boolean;
  onToggleTightenCuts: () => void;
  burnHeadline: boolean;
  onToggleBurnHeadline: () => void;
  autoZoomCuts: boolean;
  onToggleAutoZoomCuts: () => void;
  burnCaptions: boolean;
  onToggleBurnCaptions: () => void;
  musicFilename?: string | null;
  musicVolumeDb?: number;
  onPickMusicFile?: (file: File) => void;
  onClearMusic?: () => void;
  onChangeMusicVolumeDb?: (db: number) => void;
}

export interface ExportMenuProps {
  isOpen: boolean;
  onClose: () => void;
  onExport: (format: ExportFormatType) => void;
  ratio: string; // e.g. "16:9", "9:16", "1:1"
  layoutLabel?: string;
  durationSec: number;
  audioFormat?: string;
  burnCaptions?: boolean;
  isExporting?: boolean;
  exportingFormat?: ExportFormatType | null;
  side?: "top" | "bottom";
  align?: "left" | "right";
  className?: string;
  packaging?: ExportPackagingControls;
}

export function ExportMenu({
  isOpen,
  onClose,
  onExport,
  ratio,
  layoutLabel,
  durationSec,
  audioFormat = "MP3",
  burnCaptions = false,
  isExporting = false,
  exportingFormat = null,
  side = "top",
  align = "right",
  className,
  packaging,
}: ExportMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const bgmInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isOpen) return;

    const handlePointerDown = (e: MouseEvent | TouchEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const durationLabel = formatClipDuration(Math.max(0, durationSec), false);
  const normalizedRatio = layoutLabel
    ? layoutLabel
    : ratio.toLowerCase().includes("9:16")
    ? "9:16"
    : ratio.toLowerCase().includes("1:1")
    ? "1:1"
    : "16:9";

  const items = [
    {
      id: "clip" as ExportFormatType,
      label: "Video clip",
      secondaryText: `MP4, ${normalizedRatio}${burnCaptions ? " • Burned captions" : ""}, ${durationLabel}`,
      icon: FileVideo,
    },
    {
      id: "clip_audio" as ExportFormatType,
      label: "Audio only",
      secondaryText: `${audioFormat}, ${durationLabel}`,
      icon: FileAudio,
    },
    {
      id: "captions" as ExportFormatType,
      label: "Captions",
      secondaryText: "SRT, works in Premiere Pro, Resolve, Final Cut, CapCut",
      icon: Subtitles,
    },
  ];

  return (
    <div
      ref={menuRef}
      onClick={(e) => e.stopPropagation()}
      className={cn(
        "absolute z-50 w-80 bg-card border border-line rounded-lg shadow-card py-1.5 text-left animate-in fade-in zoom-in-95 duration-100",
        side === "top" ? "bottom-full mb-1.5" : "top-full mt-1.5",
        align === "right" ? "right-0" : "left-0",
        className
      )}
    >
      <div className="px-3 py-1 mb-1 border-b border-line text-[11px] font-semibold text-text-3 uppercase tracking-wider select-none flex items-center justify-between">
        <span>Export & Short-Form Packaging</span>
      </div>

      {packaging && (
        <div className="px-3 py-2 mb-1.5 border-b border-hairline space-y-2 text-11">
          <div className="grid grid-cols-2 gap-1">
            {(
              [
                ["card_white", "White Card (Practical)"],
                ["card_dark", "Dark Card (Theory)"],
                ["crop", "9:16 Smart Crop"],
                ["square", "1:1 Square"],
              ] as [ExportLayout, string][]
            ).map(([val, lbl]) => (
              <button
                key={val}
                type="button"
                onClick={() => packaging.onChangeLayout(val)}
                className={cn(
                  "px-2 py-1 rounded text-[10px] font-medium border text-left truncate cursor-pointer transition-colors",
                  packaging.layout === val
                    ? "bg-primary/15 border-primary text-primary"
                    : "bg-recessed/70 border-hairline text-text-secondary hover:text-text"
                )}
              >
                {lbl}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-x-2 gap-y-1 text-[11px] text-text-secondary">
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={packaging.tightenCuts}
                onChange={packaging.onToggleTightenCuts}
                className="w-3.5 h-3.5 accent-primary rounded"
              />
              <span className="truncate">Tighten Jump-Cuts</span>
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={packaging.burnHeadline}
                onChange={packaging.onToggleBurnHeadline}
                className="w-3.5 h-3.5 accent-primary rounded"
              />
              <span className="truncate">Burn 1-Line Headline</span>
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={packaging.autoZoomCuts}
                onChange={packaging.onToggleAutoZoomCuts}
                className="w-3.5 h-3.5 accent-primary rounded"
              />
              <span className="truncate">Auto Zoom-Punch</span>
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={packaging.burnCaptions}
                onChange={packaging.onToggleBurnCaptions}
                className="w-3.5 h-3.5 accent-primary rounded"
              />
              <span className="truncate">Organic 1-Line Captions</span>
            </label>
          </div>

          {packaging.onPickMusicFile && (
            <div className="pt-1 border-t border-hairline/70 flex items-center justify-between gap-2">
              <input
                ref={bgmInputRef}
                type="file"
                accept=".mp3,.wav,.m4a,.aac,.ogg,.flac"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f) packaging.onPickMusicFile?.(f);
                }}
              />
              <button
                type="button"
                onClick={() => bgmInputRef.current?.click()}
                className="px-2 py-1 rounded bg-recessed hover:bg-hover border border-hairline text-[10px] text-text-secondary flex items-center gap-1 truncate max-w-[140px] cursor-pointer"
              >
                {packaging.musicFilename ? <Music className="w-2.5 h-2.5 text-primary shrink-0" /> : <Upload className="w-2.5 h-2.5 shrink-0" />}
                <span className="truncate">{packaging.musicFilename || "Background Music"}</span>
              </button>
              {packaging.musicFilename && packaging.onChangeMusicVolumeDb && (
                <div className="flex items-center gap-1">
                  {[-18, -15].map((db) => (
                    <button
                      key={db}
                      type="button"
                      onClick={() => packaging.onChangeMusicVolumeDb?.(db)}
                      className={cn(
                        "px-1.5 py-0.5 rounded text-[10px] border cursor-pointer",
                        packaging.musicVolumeDb === db
                          ? "border-primary text-primary bg-primary/10"
                          : "border-hairline text-text-tertiary"
                      )}
                    >
                      {db}dB
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      <div className="space-y-0.5">
        {items.map((item) => {
          const Icon = item.icon;
          const isThisExporting = isExporting && exportingFormat === item.id;

          return (
            <button
              key={item.id}
              type="button"
              disabled={isExporting}
              onClick={() => {
                onExport(item.id);
                onClose();
              }}
              className={cn(
                "w-full px-2.5 py-2 hover:bg-hover flex items-start gap-2.5 text-left transition-colors cursor-pointer group",
                isExporting && "opacity-60 cursor-not-allowed"
              )}
            >
              <div className="w-5 h-5 rounded flex items-center justify-center shrink-0 mt-0.5 text-primary group-hover:scale-105 transition-transform">
                <Icon className="w-4 h-4" strokeWidth={1.5} />
              </div>

              <div className="flex-1 min-w-0 flex flex-col justify-center">
                <span className="font-medium text-12 text-text-primary group-hover:text-primary transition-colors leading-tight">
                  {item.label}
                </span>
                <span className="text-[11px] text-text-secondary leading-tight mt-0.5 truncate">
                  {item.secondaryText}
                </span>
              </div>

              {isThisExporting && (
                <div className="shrink-0 mt-1">
                  <Loader2 className="w-3.5 h-3.5 text-primary animate-spin" />
                </div>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

