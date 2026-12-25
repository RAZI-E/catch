"use client";

import { Suspense, useEffect } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Play } from "lucide-react";
import { useAppStore } from "@/lib/store";
import { formatTimestamp } from "@/lib/time";
import { StudioWorkspace } from "@/components/studio/StudioWorkspace";

function StudioContent() {
  const searchParams = useSearchParams();
  const videoId = searchParams.get("v") || searchParams.get("video");
  const { recentVideos } = useAppStore();

  // Focus the top bar URL field on mount if on empty studio page
  useEffect(() => {
    if (!videoId) {
      const input = document.querySelector<HTMLInputElement>("header input");
      if (input) {
        input.focus();
      }
    }
  }, [videoId]);

  // If a video ID is present in query parameters, render Studio Workspace!
  if (videoId) {
    return (
      <div className="flex-1 w-full h-[calc(100vh-48px)] flex flex-col overflow-hidden">
        <StudioWorkspace videoId={videoId} />
      </div>
    );
  }

  // Otherwise, render empty state with recent videos
  const topRecent = recentVideos.slice(0, 4);

  return (
    <div className="flex-1 flex flex-col items-center justify-center p-8 bg-canvas text-center select-none overflow-y-auto">
      <div className="max-w-2xl w-full space-y-8 flex flex-col items-center">
        {/* Centered 20px Headline */}
        <div className="space-y-2">
          <h2 className="text-[20px] font-semibold text-text tracking-tight">
            Paste a YouTube link to find clips
          </h2>
          <p className="text-13 text-text-muted">
            Or pick a recent video from your library below
          </p>
        </div>

        {/* Quiet row of the 4 most recent videos */}
        {topRecent.length > 0 && (
          <div className="w-full space-y-3 pt-2">
            <span className="text-11 uppercase font-semibold tracking-wider text-text-tertiary">
              Recent videos
            </span>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-left">
              {topRecent.map((video) => (
                <Link
                  key={video.id}
                  href={`/studio?v=${video.id}`}
                  className="group flex flex-col border-0 rounded-xl overflow-hidden bg-card hover:bg-card-hover shadow-card hover:shadow-card-hover transition-all duration-150"
                >
                  <div className="relative aspect-video bg-[#0e1015] overflow-hidden rounded-t-xl">
                    <img
                      src={video.thumbnail || `https://i.ytimg.com/vi/${video.id}/hqdefault.jpg`}
                      alt={video.title}
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform"
                    />
                    <div className="absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-black/35 to-transparent pointer-events-none" />
                    <div className="absolute inset-0 bg-black/25 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                      <div className="w-7 h-7 rounded-full bg-primary text-white flex items-center justify-center shadow-md">
                        <Play className="w-3 h-3 fill-current ml-0.5" />
                      </div>
                    </div>
                    <div className="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 rounded-[6px] bg-[rgba(0,0,0,0.72)] backdrop-blur-[4px] text-white tabular-nums text-11 font-medium z-10 leading-normal">
                      {formatTimestamp(video.duration, video.duration >= 3600)}
                    </div>
                  </div>
                  <div className="p-2.5">
                    <h4 className="text-12 font-medium text-text line-clamp-1 group-hover:text-primary transition-colors">
                      {video.title}
                    </h4>
                    <span className="text-11 text-text-3 mt-0.5 block tabular-nums">
                      {video.clip_count ?? 0} clips
                    </span>
                  </div>
                </Link>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default function StudioPage() {
  return (
    <Suspense fallback={<div className="flex-1 bg-canvas" />}>
      <StudioContent />
    </Suspense>
  );
}
