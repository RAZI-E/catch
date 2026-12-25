"use client";

import { memo, useEffect, useState } from "react";
import {
  ThumbsUp,
  ThumbsDown,
  Bookmark,
  BookmarkCheck,
  Download,
  Info,
  Check,
  ArrowUpRight,
  Loader2,
} from "lucide-react";
import { formatTimestamp } from "@/lib/time";
import { getHeatColor } from "@/lib/heat";
import { captureLocalVideoThumb, getCachedThumb } from "@/lib/thumbnails";
import { cn } from "@/lib/utils";

const PILLAR_LABELS: Record<string, string> = {
  steps: "Steps",
  tools: "Tools",
  content_ideas: "Ideas",
  tips_tricks: "Tips",
  money_business: "Money",
  techniques: "Technique",
};

export interface MomentCardProps {
  id: string;
  title: string;
  category: string;
  startSec: number;
  endSec: number;
  durationLabel: string;
  netDurationSec?: number;
  hookQuote: string;
  reason: string;
  score: number;
  tier?: "green" | "orange" | "red";
  viralPillars?: string[];
  saveShareScore?: number;
  seriesPart?: number;
  seriesTotal?: number;
  scoreBreakdown?: {
    hook_strength?: number;
    pillar_compounding?: number;
    shortform_tightness?: number;
    standalone_clarity?: number;
    audience_alignment?: number;
    emotional_delivery?: number;
    emotional_punch?: number;
    flow_delivery?: number;
    pillar_count?: number;
    save_share_score?: number;
    bonus?: number;
    penalty?: number;
    quote_verified?: boolean;
    summary?: string;
  };
  heat: number;
  videoDurationSec: number;
  videoId?: string;
  thumbSec?: number;
  thumbnailUrl?: string;
  liked?: boolean;
  saved?: boolean;
  selected?: boolean;
  hovered?: boolean;
  isExporting?: boolean;
  onSelect: () => void;
  onHover: (hovered: boolean) => void;
  onLike: () => void;
  onDislike: () => void;
  onSave: () => void;
  onExport16x9: () => void;
  onPlay?: () => void;
}

export const MomentCard = memo(function MomentCard({
  id,
  title,
  category,
  startSec,
  endSec,
  durationLabel,
  netDurationSec,
  hookQuote,
  reason,
  score,
  tier = "orange",
  viralPillars = [],
  saveShareScore,
  seriesPart,
  seriesTotal,
  scoreBreakdown,
  heat,
  videoDurationSec,
  videoId,
  thumbSec,
  thumbnailUrl,
  liked,
  saved,
  selected = false,
  hovered = false,
  isExporting = false,
  onSelect,
  onHover,
  onLike,
  onDislike,
  onSave,
  onExport16x9,
  onPlay,
}: MomentCardProps) {
  const targetThumbSec = Math.round(thumbSec ?? startSec + 2);
  const [localThumb, setLocalThumb] = useState<string | null>(() =>
    videoId ? getCachedThumb(videoId, targetThumbSec) : null
  );
  const [imageLoaded, setImageLoaded] = useState(false);
  const [imageError, setImageError] = useState(false);
  const [showScorePopover, setShowScorePopover] = useState(false);

  useEffect(() => {
    if (!videoId) return;
    let active = true;
    const cached = getCachedThumb(videoId, targetThumbSec);
    if (cached) {
      setLocalThumb(cached);
      setImageLoaded(true);
      return;
    }
    if (videoId.startsWith("local_") || imageError || !thumbnailUrl) {
      void captureLocalVideoThumb(videoId, targetThumbSec).then((dataUrl) => {
        if (active && dataUrl) {
          setLocalThumb(dataUrl);
          setImageLoaded(true);
          setImageError(false);
        }
      });
    }
    return () => {
      active = false;
    };
  }, [videoId, targetThumbSec, imageError, thumbnailUrl]);

  const effectiveThumbSrc = localThumb || (!imageError ? thumbnailUrl : undefined);

  const heatColor = getHeatColor(heat);
  const safeVideoDuration = videoDurationSec > 0 ? videoDurationSec : 1;
  const clipDuration = Math.max(0, endSec - startSec);
  const displayDurationLabel =
    netDurationSec && Math.abs(netDurationSec - clipDuration) >= 0.8
      ? `${Math.round(netDurationSec)}s`
      : durationLabel;

  const locatorLeft = Math.max(0, Math.min(100, (startSec / safeVideoDuration) * 100));
  const locatorWidth = Math.max(2, Math.min(100 - locatorLeft, (clipDuration / safeVideoDuration) * 100));
  const categoryInitial = (category || "M").charAt(0).toUpperCase();

  const tierDotColor = tier === "green" ? "#10B981" : tier === "red" ? "#EF4444" : "#F59E0B";
  const tierLabel =
    tier === "green"
      ? "Green Tier: High Viral Package"
      : tier === "red"
      ? "Red Tier: Hook Bank Opener"
      : "Orange Tier: Solid Insight";

  const primaryPillar = viralPillars.length > 0 ? PILLAR_LABELS[viralPillars[0]] || viralPillars[0] : null;

  return (
    <div
      tabIndex={0}
      data-moment-id={id}
      onClick={onSelect}
      onDoubleClick={() => onPlay?.()}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          onPlay?.();
        }
      }}
      onMouseEnter={() => onHover(true)}
      onMouseLeave={() => onHover(false)}
      className={cn(
        "group relative w-full min-h-[118px] rounded-xl p-3 select-none cursor-pointer transition-all duration-200 outline-none flex flex-col justify-between gap-2",
        "bg-card shadow-card hover:bg-card-hover hover:shadow-card-hover dark:bg-raised dark:shadow-[0_1px_2px_rgba(0,0,0,0.25)] dark:hover:bg-[#282d37]",
        selected && "bg-primary-soft ring-[1.5px] ring-inset ring-primary/55 hover:bg-primary-soft/80",
        hovered && !selected && "bg-card-hover dark:bg-[#282d37]",
        "focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-panel"
      )}
    >
      {/* 1. TOP ROW: Thumbnail + Duration Badge, Single Title, Compact Category/Pillar Pill, Score Info */}
      <div className="flex items-start gap-3 w-full shrink-0">
        <div className="w-[96px] h-[54px] rounded-lg overflow-hidden shrink-0 relative bg-canvas/40 shadow-xs">
          <div
            style={{
              background: `linear-gradient(135deg, ${heatColor}40, rgba(34, 38, 46, 0.95))`,
            }}
            className="absolute inset-0 w-full h-full flex items-center justify-center font-semibold text-20 text-text-primary/90 select-none transition-transform duration-200 group-hover:scale-[1.03]"
          >
            <span>{categoryInitial}</span>
          </div>

          {effectiveThumbSrc ? (
            <img
              src={effectiveThumbSrc}
              alt={title}
              loading="lazy"
              onLoad={() => setImageLoaded(true)}
              onError={() => {
                if (!localThumb) setImageError(true);
              }}
              className={cn(
                "absolute inset-0 w-full h-full object-cover transition-opacity duration-150 group-hover:scale-[1.03]",
                imageLoaded ? "opacity-100" : "opacity-0"
              )}
            />
          ) : null}

          <span
            title={tierLabel}
            style={{ backgroundColor: tierDotColor }}
            className="absolute top-1.5 left-1.5 z-10 w-2 h-2 rounded-full ring-2 ring-black/60 shadow-xs"
          />

          <div className="absolute bottom-1.5 right-1.5 z-10 bg-[rgba(0,0,0,0.75)] backdrop-blur-[4px] text-white px-1.5 py-0.5 rounded-[6px] text-10 font-medium tabular-nums leading-none pointer-events-none select-none">
            {displayDurationLabel}
          </div>
        </div>

        {/* Single Bold Title + Compact Category/Pillar Pill */}
        <div className="flex-1 min-w-0 flex flex-col justify-start gap-1.5">
          <h4 className="text-13 font-semibold text-text-primary leading-[17px] line-clamp-2 text-left" title={title}>
            {title}
          </h4>

          <div className="flex items-center flex-wrap gap-1.5 text-11 text-text-secondary select-none">
            <span style={{ backgroundColor: heatColor }} className="w-1.5 h-1.5 rounded-full shrink-0" />
            <span className="capitalize truncate leading-none">{category}</span>
            {primaryPillar && (
              <span className="px-1.5 py-0.5 rounded bg-white/[0.06] border border-hairline text-[10px] font-medium text-text-secondary leading-none">
                {primaryPillar}
              </span>
            )}
            {seriesPart && seriesTotal && (
              <span className="px-1.5 py-0.5 rounded bg-primary/15 text-primary text-[10px] font-semibold leading-none">
                Part {seriesPart}/{seriesTotal}
              </span>
            )}
            {scoreBreakdown?.quote_verified && (
              <span
                title="Evidence quote verified verbatim in transcript"
                className="inline-flex items-center gap-0.5 text-[10px] text-emerald-500 font-medium leading-none"
              >
                <Check className="w-2.5 h-2.5 stroke-[2.5]" />
              </span>
            )}
          </div>
        </div>

        {/* Score Breakdown Popover */}
        <div className="relative shrink-0">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setShowScorePopover((prev) => !prev);
            }}
            title="Why this scored"
            className={cn(
              "w-5 h-5 flex items-center justify-center rounded text-text-tertiary hover:text-text-primary hover:bg-hover transition-colors cursor-pointer",
              showScorePopover && "text-text-primary bg-hover"
            )}
          >
            <Info className="w-3.5 h-3.5" strokeWidth={1.5} />
          </button>

          {showScorePopover && (
            <div
              onClick={(e) => e.stopPropagation()}
              className="absolute right-0 top-6 z-50 w-64 bg-card border border-line rounded-lg shadow-card p-3 text-12 text-left text-text space-y-2.5 animate-in fade-in zoom-in-95 duration-100"
            >
              <div className="flex items-center justify-between pb-1.5 border-b border-hairline">
                <div className="flex items-center gap-1.5">
                  <span style={{ backgroundColor: tierDotColor }} className="w-2 h-2 rounded-full" />
                  <span className="font-semibold text-13">Why this scored</span>
                </div>
                <span style={{ color: heatColor }} className="font-semibold text-12 tabular-nums">
                  {score.toFixed(1)} / 10
                </span>
              </div>

              {hookQuote && (
                <div className="space-y-1">
                  <span className="text-[11px] font-semibold text-text-tertiary uppercase tracking-wider select-none">
                    Hook Quote
                  </span>
                  <p className="font-serif italic text-12 text-text/90 leading-relaxed bg-recessed p-2 rounded border border-line">
                    &ldquo;{hookQuote}&rdquo;
                  </p>
                </div>
              )}

              <div className="space-y-1">
                <span className="text-[11px] font-semibold text-text-tertiary uppercase tracking-wider select-none">
                  Reason
                </span>
                <p className="text-12 text-text-secondary leading-relaxed">
                  {reason || "High save/share potential with crisp short-form pacing."}
                </p>
              </div>

              <div className="space-y-1 text-11 text-text-tertiary tabular-nums pt-1.5 border-t border-hairline/60">
                <div className="flex justify-between">
                  <span>Hook strength (25%)</span>
                  <span className="text-text font-mono font-medium">
                    {(scoreBreakdown?.hook_strength ?? score * 0.96).toFixed(1)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>Pillar compounding (20%)</span>
                  <span className="text-text font-mono font-medium">
                    {(scoreBreakdown?.pillar_compounding ?? score * 0.93).toFixed(1)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>Short-form tightness (20%)</span>
                  <span className="text-text font-mono font-medium">
                    {(scoreBreakdown?.shortform_tightness ?? scoreBreakdown?.flow_delivery ?? score * 0.94).toFixed(1)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>Standalone clarity (15%)</span>
                  <span className="text-text font-mono font-medium">
                    {(scoreBreakdown?.standalone_clarity ?? score * 0.95).toFixed(1)}
                  </span>
                </div>
                {(saveShareScore !== undefined || scoreBreakdown?.save_share_score !== undefined) && (
                  <div className="flex justify-between text-primary pt-1 border-t border-line/40 font-medium">
                    <span>Save / Share Appeal</span>
                    <span>{(saveShareScore ?? scoreBreakdown?.save_share_score ?? 8.0).toFixed(1)} / 10</span>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* 2. 1-LINE HOOK QUOTE */}
      {hookQuote && (
        <p
          className="font-serif italic text-12 leading-[17px] line-clamp-1 text-text-primary/70 text-left select-none"
          title={`\u201C${hookQuote}\u201D`}
        >
          &ldquo;{hookQuote}&rdquo;
        </p>
      )}

      {/* 3. BOTTOM ROW: Time Range, Locator Track, Clean Action Row */}
      <div className="h-7 flex items-center justify-between gap-2 w-full shrink-0 select-none">
        <span className="text-11 tabular-nums text-text-secondary shrink-0 font-sans">
          {formatTimestamp(startSec, startSec >= 3600 || endSec >= 3600)} – {formatTimestamp(endSec, startSec >= 3600 || endSec >= 3600)}
        </span>

        <div
          className="h-[3px] flex-1 bg-recessed dark:bg-white/[0.08] rounded-full relative overflow-hidden min-w-[20px]"
          title={`Position: ${formatTimestamp(startSec, startSec >= 3600 || endSec >= 3600)} – ${formatTimestamp(endSec, startSec >= 3600 || endSec >= 3600)}`}
        >
          <div
            style={{
              left: `${locatorLeft}%`,
              width: `${locatorWidth}%`,
              backgroundColor: heatColor,
            }}
            className="absolute top-0 bottom-0 rounded-full transition-all duration-300"
          />
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onLike();
            }}
            title={liked ? "Liked" : "Like moment"}
            className={cn(
              "w-6 h-6 flex items-center justify-center rounded hover:bg-hover transition-colors cursor-pointer",
              liked ? "text-primary" : "text-text-secondary hover:text-text-primary"
            )}
          >
            <ThumbsUp className={cn("w-3.5 h-3.5", liked && "fill-current")} strokeWidth={1.5} />
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onDislike();
            }}
            title="Dislike moment"
            className={cn(
              "w-6 h-6 flex items-center justify-center rounded hover:bg-hover transition-colors cursor-pointer",
              liked === false ? "text-primary" : "text-text-secondary hover:text-text-primary"
            )}
          >
            <ThumbsDown className={cn("w-3.5 h-3.5", liked === false && "fill-current")} strokeWidth={1.5} />
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onSave();
            }}
            title={saved ? "Saved" : "Save moment"}
            className={cn(
              "w-6 h-6 flex items-center justify-center rounded hover:bg-hover transition-colors cursor-pointer",
              saved ? "text-primary" : "text-text-secondary hover:text-text-primary"
            )}
          >
            {saved ? (
              <BookmarkCheck className="w-3.5 h-3.5 fill-current" strokeWidth={1.5} />
            ) : (
              <Bookmark className="w-3.5 h-3.5" strokeWidth={1.5} />
            )}
          </button>

          <button
            type="button"
            disabled={isExporting}
            onClick={(e) => {
              e.stopPropagation();
              onExport16x9();
            }}
            title="Export clean 16:9 MP4"
            className="h-6 px-2 flex items-center gap-1 rounded bg-primary/10 hover:bg-primary/20 text-primary text-[10px] font-semibold transition-colors cursor-pointer disabled:opacity-50"
          >
            {isExporting ? <Loader2 className="w-3 h-3 animate-spin" /> : <Download className="w-3 h-3" strokeWidth={1.75} />}
            <span>Export</span>
          </button>
        </div>
      </div>
    </div>
  );
});
