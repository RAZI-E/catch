"use client";

import { useState, useRef, useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Play, Film, MoreVertical, Trash2, RotateCw, ExternalLink, AlertTriangle, X } from "lucide-react";
import { RecentItem } from "@/lib/types";
import { formatTimestamp, formatRelativeTime } from "@/lib/time";
import { useAppStore } from "@/lib/store";
import { useAuth } from "@/lib/auth";
import { getApiUrl } from "@/lib/api";
import { captureLocalVideoThumb, getCachedThumb } from "@/lib/thumbnails";
import { toast } from "sonner";

interface VideoCardProps {
  item: RecentItem;
}

export function VideoCard({ item }: VideoCardProps) {
  const router = useRouter();
  const { deleteRecentVideo } = useAppStore();
  const { requireCreditsOrOpenPricing } = useAuth();
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [isConfirmOpen, setIsConfirmOpen] = useState(false);
  const [keepLearned, setKeepLearned] = useState(true);
  const [isOptimisticallyRemoved, setIsOptimisticallyRemoved] = useState(false);
  const [thumbError, setThumbError] = useState(false);
  const [localThumb, setLocalThumb] = useState<string | null>(() => getCachedThumb(item.id, 2));
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let active = true;
    const cached = getCachedThumb(item.id, 2);
    if (cached) {
      setLocalThumb(cached);
      return;
    }
    if (item.id.startsWith("local_") || thumbError) {
      void captureLocalVideoThumb(item.id, 2).then((dataUrl) => {
        if (active && dataUrl) setLocalThumb(dataUrl);
      });
    }
    return () => {
      active = false;
    };
  }, [item.id, thumbError]);

  const resolvedThumbSrc =
    localThumb ||
    (!thumbError
      ? item.thumbnail?.startsWith("/api/")
        ? getApiUrl(item.thumbnail)
        : item.thumbnail ||
          (item.id.startsWith("local_")
            ? getApiUrl(`/api/thumb?video=${encodeURIComponent(item.id)}&t=2`)
            : `https://i.ytimg.com/vi/${item.id}/hqdefault.jpg`)
      : null);

  // Close menu on click outside
  useEffect(() => {
    if (!isMenuOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setIsMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", handleClickOutside);
    return () => window.removeEventListener("mousedown", handleClickOutside);
  }, [isMenuOpen]);

  const executeDelete = async (preserveLearned: boolean) => {
    setIsOptimisticallyRemoved(true);
    setIsConfirmOpen(false);

    const success = await deleteRecentVideo(item.id, preserveLearned);
    if (!success) {
      // Rollback on failure
      setIsOptimisticallyRemoved(false);
      toast.error(`Failed to delete "${item.title}"`, {
        action: {
          label: "Retry",
          onClick: () => executeDelete(preserveLearned),
        },
      });
    }
  };

  const handleOpenConfirm = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsMenuOpen(false);
    setIsConfirmOpen(true);
  };

  const handleReanalyze = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsMenuOpen(false);
    if (!requireCreditsOrOpenPricing(1)) return;
    router.push(`/studio?v=${item.id}&force=true`);
  };

  if (isOptimisticallyRemoved) return null;

  return (
    <>
      <Link
        href={`/studio?v=${item.id}`}
        prefetch={true}
        className={`group flex flex-col cursor-pointer border-0 rounded-xl bg-card hover:bg-card-hover shadow-card hover:shadow-card-hover transition-all duration-150 relative text-left select-none ${
          isMenuOpen ? "z-30" : ""
        }`}
      >
      {/* Thumbnail Aspect Video with Play Overlay */}
      <div className="relative aspect-video bg-[#0e1015] overflow-hidden rounded-t-xl">
        {resolvedThumbSrc ? (
          <img
            src={resolvedThumbSrc}
            alt={item.title}
            onError={() => {
              if (!localThumb) setThumbError(true);
            }}
            className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
            loading="lazy"
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center bg-gradient-to-br from-primary/20 via-[#151822] to-[#0e1015] text-white/40">
            <Film className="w-8 h-8" strokeWidth={1.5} />
          </div>
        )}

        {/* Subtle bottom gradient scrim (transparent to 35% black, 40px tall) */}
        <div className="absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-black/35 to-transparent pointer-events-none" />

        {/* Play Overlay */}
        <div className="absolute inset-0 bg-black/25 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
          <div className="w-10 h-10 rounded-full bg-primary text-white flex items-center justify-center shadow-lg transform group-hover:scale-110 transition-transform">
            <Play className="w-4 h-4 fill-current ml-0.5" />
          </div>
        </div>

        {/* Duration badge (both themes: rgba(0,0,0,0.72), white 11px tabular text, 6px radius, backdrop blur, 6px from corner) */}
        <div className="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 rounded-[6px] bg-[rgba(0,0,0,0.72)] backdrop-blur-[4px] text-white tabular-nums text-11 font-medium z-10 leading-normal">
          {formatTimestamp(item.duration, item.duration >= 3600)}
        </div>
      </div>

      {/* Card Body */}
      <div className="p-3 flex items-start justify-between gap-2 flex-1">
        <div className="min-w-0 flex-1">
          <h3 className="text-13 font-semibold text-text line-clamp-2 leading-snug group-hover:text-primary transition-colors">
            {item.title}
          </h3>
          <p className="text-12 text-text-2 mt-1 truncate">{item.channel}</p>
          <div className="flex items-center gap-2 text-12 text-text-3 tabular-nums mt-1">
            <span>{item.clip_count ?? 0} clips</span>
            <span>•</span>
            <span>{formatRelativeTime(item.cached_at)}</span>
          </div>
        </div>

        {/* 3-Dot Action Menu */}
        <div className="relative shrink-0" ref={menuRef}>
          <button
            type="button"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setIsMenuOpen((prev) => !prev);
            }}
            title="Video options"
            className="p-1 rounded text-text-3 hover:text-text hover:bg-hover transition-colors cursor-pointer"
          >
            <MoreVertical className="w-4 h-4" />
          </button>

          {isMenuOpen && (
            <div
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
              className="absolute right-0 top-7 z-50 w-44 bg-card border border-line rounded-lg shadow-card py-1 text-12 font-medium animate-in fade-in zoom-in-95 duration-100"
            >
              <button
                type="button"
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setIsMenuOpen(false);
                  router.push(`/studio?v=${encodeURIComponent(item.id)}`);
                }}
                className="w-full px-3 py-1.5 text-left text-text hover:bg-hover flex items-center gap-2 cursor-pointer transition-colors"
              >
                <ExternalLink className="w-3.5 h-3.5 text-text-3" />
                <span>Open in studio</span>
              </button>

              <button
                type="button"
                onClick={handleReanalyze}
                className="w-full px-3 py-1.5 text-left text-text hover:bg-hover flex items-center gap-2 cursor-pointer transition-colors"
              >
                <RotateCw className="w-3.5 h-3.5 text-text-3" />
                <span>Re-analyze</span>
              </button>

              <div className="h-px bg-line my-1" />

              <button
                type="button"
                onClick={handleOpenConfirm}
                className="w-full px-3 py-1.5 text-left text-danger hover:bg-hover flex items-center gap-2 cursor-pointer transition-colors font-medium"
              >
                <Trash2 className="w-3.5 h-3.5 text-danger shrink-0" />
                <span>Remove permanently</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </Link>

    {/* Confirmation Dialog */}
    {isConfirmOpen && (
      <div
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setIsConfirmOpen(false);
        }}
        className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in duration-150"
      >
        <div
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          className="w-full max-w-md bg-panel border border-line rounded-xl shadow-2xl overflow-hidden text-left"
        >
          {/* Header */}
          <div className="p-4 border-b border-line flex items-center justify-between">
            <div className="flex items-center gap-2 text-danger">
              <AlertTriangle className="w-5 h-5 shrink-0" />
              <h3 className="text-15 font-semibold text-text">Permanently delete video?</h3>
            </div>
            <button
              type="button"
              onClick={() => setIsConfirmOpen(false)}
              className="p-1 rounded text-text-3 hover:text-text hover:bg-hover transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Body */}
          <div className="p-5 space-y-4 text-13">
            <p className="text-text font-medium line-clamp-1">
              &ldquo;{item.title}&rdquo;
            </p>

            <div className="space-y-1.5 text-text-2 bg-card p-3 rounded-lg border border-line">
              <p className="text-12 font-semibold text-text uppercase tracking-wider mb-1">
                The following will be removed permanently:
              </p>
              <ul className="list-disc list-inside space-y-1 text-12 text-text-3">
                <li>Downloaded video stream and master audio files</li>
                <li>Generated clips, virality scores, and metadata</li>
                <li>Transcript sentences and segment timecodes</li>
                <li>Disk cache entries and processing jobs</li>
              </ul>
            </div>

            {/* Checkbox: Keep learned preferences */}
            <label className="flex items-start gap-2.5 cursor-pointer select-none pt-1">
              <input
                type="checkbox"
                checked={keepLearned}
                onChange={(e) => setKeepLearned(e.target.checked)}
                className="mt-0.5 rounded border-line text-primary focus:ring-primary w-4 h-4 accent-primary cursor-pointer"
              />
              <div className="text-12 leading-relaxed">
                <span className="font-semibold text-text">
                  Keep what Catch learned from this video
                </span>
                <p className="text-text-3 mt-0.5">
                  Preserves scoring preferences, hook patterns, and feedback in your model profile, but deletes all media and clips.
                </p>
              </div>
            </label>
          </div>

          {/* Actions */}
          <div className="p-4 border-t border-line bg-card flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={() => setIsConfirmOpen(false)}
              className="px-3.5 py-1.5 rounded-lg border border-line text-text hover:bg-hover text-13 font-medium transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => executeDelete(keepLearned)}
              className="px-4 py-1.5 rounded-lg bg-danger hover:bg-danger/90 text-white text-13 font-semibold shadow-sm transition-colors cursor-pointer flex items-center gap-1.5"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Delete permanently</span>
            </button>
          </div>
        </div>
      </div>
    )}
  </>
);
}
