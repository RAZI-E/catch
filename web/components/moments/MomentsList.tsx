"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Search,
  RotateCcw,
  ArrowUpDown,
  SlidersHorizontal,
  Check,
  X,
  Sparkles,
} from "lucide-react";
import { Clip, ClipType } from "@/lib/types";
import { formatClipDuration } from "@/lib/time";
import { getApiUrl } from "@/lib/api";
import { getRankPercentile } from "@/lib/heat";
import { cn } from "@/lib/utils";
import { MomentCard } from "./MomentCard";
import { MomentCardSkeleton } from "./MomentCardSkeleton";

interface MomentsListProps {
  videoId?: string;
  clips: Clip[];
  selectedId: string | null;
  savedClipIds: Set<string>;
  clipRatings: Record<string, 1 | -1>;
  videoDuration: number;
  hoveredClipId?: string | null;
  isLoading?: boolean;
  ratio?: string;
  onSelect: (clip: Clip, index: number) => void;
  onHoverClip?: (id: string | null) => void;
  onRate: (clipId: string, index: number, rating: 1 | -1) => void;
  onToggleSave: (clipId: string, index: number) => void;
  onExport?: (clip: Clip, format: "clip" | "clip_audio" | "captions") => void;
  onExport16x9?: (clip: Clip) => void;
  onOpenInCaptions?: (clip: Clip) => void;
  onRegenerate?: () => void;
  onPlayClip?: (clip: Clip) => void;
  onOpenTeachCatch?: () => void;
  onBatchExport?: (clips: Clip[]) => void;
}

export function MomentsList({
  videoId,
  clips,
  selectedId,
  savedClipIds,
  clipRatings,
  videoDuration,
  hoveredClipId,
  isLoading = false,
  ratio: _ratio,
  onSelect,
  onHoverClip,
  onRate,
  onToggleSave,
  onExport,
  onExport16x9,
  onOpenInCaptions,
  onRegenerate,
  onPlayClip,
  onOpenTeachCatch,
  onBatchExport,
}: MomentsListProps) {
  const [search, setSearch] = useState("");
  const [activeCategoryFilter, setActiveCategoryFilter] = useState<ClipType | null>(null);
  const [sortOrder, setSortOrder] = useState<"best" | "time">("best");

  // Header popovers
  const [isSortMenuOpen, setIsSortMenuOpen] = useState(false);
  const [isFilterPopoverOpen, setIsFilterPopoverOpen] = useState(false);

  const containerRef = useRef<HTMLDivElement>(null);

  // Category counts
  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    clips.forEach((c) => {
      counts[c.type] = (counts[c.type] || 0) + 1;
    });
    return counts;
  }, [clips]);

  // Rank map by virality score for rank heat calculation
  const rankMap = useMemo(() => {
    const sorted = [...clips].sort((a, b) => b.virality_score - a.virality_score);
    const map = new Map<string, number>();
    sorted.forEach((c, idx) => map.set(c.id, idx));
    return map;
  }, [clips]);

  // Filter & sort list
  const filteredClips = useMemo(() => {
    let list = [...clips];
    if (activeCategoryFilter) {
      list = list.filter((c) => c.type === activeCategoryFilter);
    }
    if (search.trim()) {
      const q = search.toLowerCase();
      list = list.filter(
        (c) =>
          c.title.toLowerCase().includes(q) ||
          c.hook.toLowerCase().includes(q) ||
          c.reason.toLowerCase().includes(q)
      );
    }
    if (sortOrder === "best") {
      list.sort((a, b) => b.virality_score - a.virality_score);
    } else {
      list.sort((a, b) => a.start - b.start);
    }
    return list;
  }, [clips, activeCategoryFilter, search, sortOrder]);

  // Auto-scroll card into view when hovered from catch strip
  useEffect(() => {
    if (hoveredClipId && containerRef.current) {
      const el = containerRef.current.querySelector(`[data-moment-id="${hoveredClipId}"]`);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    }
  }, [hoveredClipId]);

  // Auto-scroll card into view when selected
  useEffect(() => {
    if (selectedId && containerRef.current) {
      const el = containerRef.current.querySelector(`[data-moment-id="${selectedId}"]`);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    }
  }, [selectedId]);

  // Verify 1b: Check thumbnail request (startSec + 2s) and log three different clips' URLs
  useEffect(() => {
    if (filteredClips.length > 0 && videoId) {
      console.log("[Thumbnail Verification] Three different clips' thumbnail URLs:");
      filteredClips.slice(0, 3).forEach((c, idx) => {
        const thumbTime = Math.round(c.start) + 2;
        const u = `/thumb?video=${encodeURIComponent(videoId)}&t=${thumbTime}`;
        console.log(`  Clip ${idx + 1} (${c.title}): ${u}`);
      });
    }
  }, [filteredClips, videoId]);

  // Keyboard navigation: J/K to move selection, Enter to play, S to save, E to export
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const activeTag = (document.activeElement?.tagName || "").toLowerCase();
      if (activeTag === "input" || activeTag === "textarea") return;

      if (!filteredClips.length) return;
      const currentIdx = filteredClips.findIndex((c) => c.id === selectedId);

      if (e.key === "j" || e.key === "J") {
        e.preventDefault();
        const nextIdx = currentIdx < filteredClips.length - 1 ? currentIdx + 1 : 0;
        const target = filteredClips[nextIdx];
        onSelect(target, nextIdx);
      } else if (e.key === "k" || e.key === "K") {
        e.preventDefault();
        const prevIdx = currentIdx > 0 ? currentIdx - 1 : filteredClips.length - 1;
        const target = filteredClips[prevIdx];
        onSelect(target, prevIdx);
      } else if (e.key === "Enter" && currentIdx !== -1) {
        e.preventDefault();
        onPlayClip?.(filteredClips[currentIdx]);
      } else if ((e.key === "s" || e.key === "S") && currentIdx !== -1) {
        e.preventDefault();
        onToggleSave(filteredClips[currentIdx].id, currentIdx);
      } else if ((e.key === "e" || e.key === "E") && currentIdx !== -1) {
        e.preventDefault();
        if (onExport16x9) {
          onExport16x9(filteredClips[currentIdx]);
        } else {
          onExport?.(filteredClips[currentIdx], "clip");
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [filteredClips, selectedId, onSelect, onPlayClip, onToggleSave, onExport16x9, onExport]);

  const allCategories: ClipType[] = [
    "story",
    "insight",
    "opinion",
    "lesson",
    "funny",
    "roast",
    "teaching",
  ];

  return (
    <aside className="w-[340px] h-full flex flex-col bg-sidebar border-r border-line text-left select-none shrink-0 overflow-hidden font-sans">
      {/* 1. HEADER ROW (36px): "Moments" 13px/600 with count in tertiary; Sort (ArrowUpDown) & Regenerate ghost icons */}
      <div className="h-9 px-3.5 flex items-center justify-between shrink-0 border-b border-line relative">
        <div className="flex items-center gap-1.5">
          <span className="text-13 font-semibold text-text tracking-tight">Moments</span>
          <span className="text-13 font-normal text-text-3 tabular-nums">{clips.length}</span>
        </div>

        <div className="flex items-center gap-0.5">
          {/* Sort Button: Uses ArrowUpDown icon to avoid duplicate with filter */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setIsSortMenuOpen((prev) => !prev)}
              title="Sort moments"
              className={cn(
                "w-7 h-7 flex items-center justify-center rounded-md text-text-2 hover:text-text hover:bg-hover transition-colors cursor-pointer",
                isSortMenuOpen && "bg-hover text-text"
              )}
            >
              <ArrowUpDown className="w-4 h-4" strokeWidth={1.5} />
            </button>

            {isSortMenuOpen && (
              <div
                onClick={() => setIsSortMenuOpen(false)}
                className="absolute right-0 top-8 z-50 w-36 bg-card border border-line rounded-lg shadow-card py-1 text-12 text-text animate-in fade-in zoom-in-95 duration-100"
              >
                <button
                  type="button"
                  onClick={() => setSortOrder("best")}
                  className="w-full px-2.5 py-1.5 text-left hover:bg-hover flex items-center justify-between transition-colors cursor-pointer"
                >
                  <span className={cn(sortOrder === "best" && "font-medium text-primary")}>Best first</span>
                  {sortOrder === "best" && <Check className="w-3.5 h-3.5 text-primary" strokeWidth={2} />}
                </button>
                <button
                  type="button"
                  onClick={() => setSortOrder("time")}
                  className="w-full px-2.5 py-1.5 text-left hover:bg-hover flex items-center justify-between transition-colors cursor-pointer"
                >
                  <span className={cn(sortOrder === "time" && "font-medium text-primary")}>In video order</span>
                  {sortOrder === "time" && <Check className="w-3.5 h-3.5 text-primary" strokeWidth={2} />}
                </button>
              </div>
            )}
          </div>

          {/* Batch Export Top Clips Button */}
          {onBatchExport && filteredClips.length > 1 && (
            <button
              type="button"
              onClick={() => onBatchExport(filteredClips.slice(0, 5))}
              title={`Export top ${Math.min(5, filteredClips.length)} clips`}
              className="h-7 px-2 flex items-center gap-1 rounded-md text-11 font-medium text-text-2 hover:text-text hover:bg-hover transition-colors cursor-pointer"
            >
              <span>Export top {Math.min(5, filteredClips.length)}</span>
            </button>
          )}

          {/* Regenerate Button (28x28 ghost icon button) */}
          {onRegenerate && (
            <button
              type="button"
              onClick={onRegenerate}
              title="Regenerate clips"
              className="w-7 h-7 flex items-center justify-center rounded-md text-text-secondary hover:text-text-primary hover:bg-hover transition-colors cursor-pointer"
            >
              <RotateCcw className="w-4 h-4" strokeWidth={1.5} />
            </button>
          )}
        </div>
      </div>

      {/* 2. SEARCH ROW: One 28px borderless field in recessed tone; Filter (SlidersHorizontal) popover at right */}
      <div className="p-2 border-b border-line shrink-0">
        <div className="h-7 w-full bg-recessed rounded-lg px-2 flex items-center gap-1.5 relative shadow-xs focus-within:bg-card focus-within:ring-2 focus-within:ring-primary/55 transition-all">
          <Search className="w-3.5 h-3.5 text-text-3 shrink-0 pointer-events-none" strokeWidth={1.5} />

          {/* Active Category Filter Token */}
          {activeCategoryFilter && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-primary-soft text-primary text-11 font-medium shrink-0 capitalize">
              {activeCategoryFilter}
              <button
                type="button"
                onClick={() => setActiveCategoryFilter(null)}
                className="hover:opacity-80 text-primary cursor-pointer"
              >
                <X className="w-3 h-3" strokeWidth={2} />
              </button>
            </span>
          )}

          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={activeCategoryFilter ? "Search in category..." : "Search moments"}
            className="flex-1 h-full bg-transparent text-13 text-text placeholder:text-text-3 focus:outline-none min-w-0 font-sans"
          />

          {search && (
            <button
              type="button"
              onClick={() => setSearch("")}
              className="text-text-3 hover:text-text text-12 cursor-pointer p-0.5"
            >
              ×
            </button>
          )}

          {/* Filter Popover Trigger: SlidersHorizontal */}
          <div className="relative shrink-0">
            <button
              type="button"
              onClick={() => setIsFilterPopoverOpen((prev) => !prev)}
              title="Filter by category"
              className={cn(
                "p-1 rounded text-text-3 hover:text-text hover:bg-hover transition-colors cursor-pointer",
                activeCategoryFilter && "text-primary bg-hover"
              )}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" strokeWidth={1.5} />
            </button>

            {/* Filter Popover with checkboxes and counts */}
            {isFilterPopoverOpen && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="absolute right-0 top-8 z-50 w-44 bg-card border border-line rounded-lg shadow-card p-1.5 text-12 text-text space-y-0.5 animate-in fade-in zoom-in-95 duration-100"
              >
                <button
                  type="button"
                  onClick={() => {
                    setActiveCategoryFilter(null);
                    setIsFilterPopoverOpen(false);
                  }}
                  className="w-full px-2 py-1.5 rounded text-left hover:bg-hover flex items-center justify-between cursor-pointer"
                >
                  <span className={cn(!activeCategoryFilter ? "font-medium text-primary" : "text-text-2")}>
                    All categories
                  </span>
                  {!activeCategoryFilter && <Check className="w-3.5 h-3.5 text-primary" strokeWidth={2} />}
                </button>
                <div className="h-px bg-line my-1" />
                {allCategories.map((cat) => {
                  const count = categoryCounts[cat] || 0;
                  if (count === 0) return null;
                  const isChecked = activeCategoryFilter === cat;

                  return (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => {
                        setActiveCategoryFilter(isChecked ? null : cat);
                        setIsFilterPopoverOpen(false);
                      }}
                      className="w-full px-2 py-1.5 rounded text-left hover:bg-hover flex items-center justify-between cursor-pointer capitalize"
                    >
                      <span className={cn(isChecked ? "font-medium text-primary" : "text-text-secondary")}>
                        {cat}
                      </span>
                      <span className="text-11 text-text-tertiary tabular-nums">{count}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 3. LIST OF CARDS: 12px side padding (p-3), 8px gap (space-y-2), 24px bottom padding (pb-6), overlay scrollbar */}
      <div
        ref={containerRef}
        className="flex-1 overflow-y-auto p-3 space-y-2 pb-6 [scrollbar-width:thin] [scrollbar-color:rgba(255,255,255,0.15)_transparent]"
      >
        {isLoading ? (
          Array.from({ length: 6 }).map((_, i) => (
            <MomentCardSkeleton key={i} />
          ))
        ) : filteredClips.length === 0 ? (
          <div className="p-8 text-center text-text-tertiary space-y-2">
            <p className="text-13">No moments match your search</p>
            {(search || activeCategoryFilter) && (
              <button
                type="button"
                onClick={() => {
                  setSearch("");
                  setActiveCategoryFilter(null);
                }}
                className="text-12 text-primary hover:underline cursor-pointer"
              >
                Clear search
              </button>
            )}
          </div>
        ) : (
          filteredClips.map((clip, idx) => {
            const rankIdx = rankMap.get(clip.id) ?? idx;
            const heat = getRankPercentile(rankIdx, clips.length);
            const durationLabel = formatClipDuration(Math.max(0, clip.end - clip.start), false);
            const isSelected = clip.id === selectedId;
            const isHovered = clip.id === hoveredClipId;
            const thumbTime = Math.round(clip.start) + 2;
            const thumbUrl = videoId
              ? getApiUrl(`/thumb?video=${encodeURIComponent(videoId)}&t=${thumbTime}`)
              : undefined;

            return (
              <div
                key={clip.id}
                className="transition-opacity duration-150"
              >
                <MomentCard
                  id={clip.id}
                  title={clip.title}
                  category={clip.type}
                  startSec={clip.start}
                  endSec={clip.end}
                  durationLabel={durationLabel}
                  netDurationSec={clip.net_duration}
                  hookQuote={clip.hook}
                  reason={clip.reason}
                  score={clip.virality_score}
                  tier={clip.tier}
                  viralPillars={clip.viral_pillars}
                  saveShareScore={clip.save_share_score}
                  seriesPart={clip.series_part}
                  seriesTotal={clip.series_total}
                  scoreBreakdown={clip.score_breakdown}
                  heat={heat}
                  videoDurationSec={videoDuration}
                  thumbnailUrl={thumbUrl}
                  liked={clipRatings[clip.id] === 1 ? true : clipRatings[clip.id] === -1 ? false : undefined}
                  saved={savedClipIds.has(clip.id)}
                  selected={isSelected}
                  hovered={isHovered}
                  onSelect={() => onSelect(clip, idx)}
                  onHover={(hov) => onHoverClip?.(hov ? clip.id : null)}
                  onLike={() => onRate(clip.id, idx, 1)}
                  onDislike={() => onRate(clip.id, idx, -1)}
                  onSave={() => onToggleSave(clip.id, idx)}
                  onExport16x9={() => (onExport16x9 ? onExport16x9(clip) : onExport?.(clip, "clip"))}
                  onOpenInCaptions={() => onOpenInCaptions?.(clip)}
                  onPlay={() => onPlayClip?.(clip)}
                />
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
