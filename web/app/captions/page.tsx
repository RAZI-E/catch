"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Loader2, Play, Subtitles, Sparkles, Upload } from "lucide-react";
import { useAppStore } from "@/lib/store";
import { formatTimestamp } from "@/lib/time";
import { CaptionsWorkspace } from "@/components/captions/CaptionsWorkspace";
import { CaptionUploadModal } from "@/components/captions/CaptionUploadModal";

function CaptionsPageContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const videoId = searchParams.get("v") || searchParams.get("video");
  const clipId = searchParams.get("clip") || undefined;
  const startRaw = searchParams.get("start");
  const endRaw = searchParams.get("end");
  const initialStart = startRaw !== null ? Number(startRaw) : null;
  const initialEnd = endRaw !== null ? Number(endRaw) : null;
  const [isUploadOpen, setIsUploadOpen] = useState(false);

  const { recentVideos, isLoadingRecent, refreshRecentVideos } = useAppStore();

  useEffect(() => {
    if (!videoId && recentVideos.length === 0) {
      void refreshRecentVideos();
    }
  }, [videoId, recentVideos.length, refreshRecentVideos]);

  if (videoId) {
    return (
      <div className="flex-1 w-full h-[calc(100vh-48px)] flex flex-col overflow-hidden">
        <CaptionsWorkspace
          videoId={videoId}
          initialClipId={clipId}
          initialStart={Number.isFinite(initialStart) ? initialStart : null}
          initialEnd={Number.isFinite(initialEnd) ? initialEnd : null}
        />
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col items-center justify-center p-8 bg-canvas text-center select-none overflow-y-auto">
      <div className="max-w-3xl w-full space-y-8 flex flex-col items-center">
        <div className="space-y-2">
          <div className="w-11 h-11 rounded-2xl bg-primary/15 text-primary flex items-center justify-center mx-auto mb-3">
            <Subtitles className="w-5 h-5" />
          </div>
          <h2 className="text-[22px] font-semibold text-text tracking-tight">
            Short-Form Captions &amp; Reframing Studio
          </h2>
          <p className="text-13 text-text-muted max-w-md mx-auto">
            Upload a local video for instant word-level captions, or pick an analyzed clip below to style and export.
          </p>
        </div>

        {isLoadingRecent && recentVideos.length === 0 ? (
          <div className="flex items-center gap-2 text-12 text-text-muted py-6">
            <Loader2 className="w-4 h-4 animate-spin text-primary" />
            <span>Loading your recent videos...</span>
          </div>
        ) : recentVideos.length > 0 ? (
          <div className="w-full space-y-3 text-left">
            <div className="flex items-center justify-between gap-2">
              <span className="text-11 uppercase font-semibold tracking-wider text-text-tertiary">
                Recent Videos ({recentVideos.length})
              </span>
              <button
                type="button"
                data-testid="captions-landing-upload-btn"
                onClick={() => setIsUploadOpen(true)}
                className="h-7 px-3 rounded-lg bg-primary hover:bg-primary-hover text-white text-11 font-semibold flex items-center gap-1.5 cursor-pointer transition-colors"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>Upload Video</span>
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3.5">
              {recentVideos.slice(0, 9).map((video) => (
                <Link
                  key={video.id}
                  href={`/captions?v=${encodeURIComponent(video.id)}`}
                  className="group flex flex-col rounded-xl overflow-hidden bg-card hover:bg-card-hover border border-line/60 shadow-card hover:shadow-card-hover transition-all"
                >
                  <div className="relative aspect-video bg-[#0e1015] overflow-hidden">
                    <img
                      src={video.thumbnail || `https://i.ytimg.com/vi/${video.id}/hqdefault.jpg`}
                      alt={video.title}
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-200"
                    />
                    <div className="absolute inset-0 bg-black/30 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                      <span className="px-3 py-1 rounded-full bg-primary text-white text-11 font-semibold flex items-center gap-1 shadow-md">
                        <Play className="w-3 h-3 fill-current" /> Open in Captions
                      </span>
                    </div>
                    <div className="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 rounded bg-black/75 text-white text-10 tabular-nums font-medium">
                      {formatTimestamp(video.duration, video.duration >= 3600)}
                    </div>
                  </div>
                  <div className="p-3">
                    <h4 className="text-13 font-medium text-text line-clamp-1 group-hover:text-primary transition-colors">
                      {video.title}
                    </h4>
                    <span className="text-11 text-text-muted mt-0.5 block">
                      {video.clip_count ?? 0} clips ready to caption
                    </span>
                  </div>
                </Link>
              ))}
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-3">
            <button
              type="button"
              data-testid="captions-landing-upload-btn"
              onClick={() => setIsUploadOpen(true)}
              className="h-9 px-4 rounded-lg bg-primary hover:bg-primary-hover text-white text-12 font-semibold flex items-center gap-2 transition-colors cursor-pointer"
            >
              <Upload className="w-4 h-4" />
              <span>Upload Video</span>
            </button>
            <Link
              href="/?view=library"
              className="h-9 px-4 rounded-lg border border-hairline bg-card hover:bg-hover text-text-secondary text-12 font-medium flex items-center gap-2 transition-colors"
            >
              <Sparkles className="w-4 h-4" />
              <span>Analyze link in Studio</span>
            </Link>
          </div>
        )}
      </div>

      <CaptionUploadModal
        open={isUploadOpen}
        onClose={() => setIsUploadOpen(false)}
        onUploaded={(newVideoId) => {
          setIsUploadOpen(false);
          router.push(`/captions?v=${encodeURIComponent(newVideoId)}&clip=full`);
        }}
      />
    </div>
  );
}

export default function CaptionsPage() {
  return (
    <Suspense fallback={<div className="flex-1 bg-canvas" />}>
      <CaptionsPageContent />
    </Suspense>
  );
}
