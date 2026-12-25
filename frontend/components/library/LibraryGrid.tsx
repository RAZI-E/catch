"use client";

import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Upload } from "lucide-react";
import { VideoCard } from "@/components/library/VideoCard";
import { AnalyzingCard } from "@/components/library/AnalyzingCard";
import { LibraryFilters, LibraryFilterType } from "@/components/library/LibraryFilters";
import { useAppStore } from "@/lib/store";
import { cn } from "@/lib/utils";

export function LibraryGrid() {
  const router = useRouter();
  const { recentVideos, activeJobs, backendReady, uploadLocalFiles } = useAppStore();
  const [filter, setFilter] = useState<LibraryFilterType>("all");
  const [search, setSearch] = useState("");
  const [isDragging, setIsDragging] = useState(false);
  const [isUploading, setIsUploading] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleFilesSelected = async (files: FileList | File[]) => {
    const list = Array.from(files);
    if (!list.length || !backendReady || isUploading) return;
    setIsUploading(true);
    try {
      const ids = await uploadLocalFiles(list);
      if (ids.length === 1) {
        router.push(`/studio?v=${ids[0]}`);
      }
    } finally {
      setIsUploading(false);
    }
  };

  // Running analysis jobs
  const runningJobs = useMemo(() => {
    return Object.values(activeJobs).filter((j) => j.status === "running");
  }, [activeJobs]);

  // Filtered recent videos
  const filteredVideos = useMemo(() => {
    let list = recentVideos;
    if (search.trim()) {
      const q = search.toLowerCase().trim();
      list = list.filter(
        (v) => v.title.toLowerCase().includes(q) || v.channel.toLowerCase().includes(q)
      );
    }
    if (filter === "high_virality") {
      list = list.filter((v) => (v.top_score ?? 0) >= 9.5);
    } else if (filter === "many_clips") {
      list = list.filter((v) => (v.clip_count ?? 0) >= 10);
    } else if (filter === "podcasts") {
      list = list.filter(
        (v) =>
          v.title.toLowerCase().includes("podcast") ||
          v.channel.toLowerCase().includes("podcast") ||
          v.duration > 1200
      );
    }
    return list;
  }, [recentVideos, search, filter]);

  const isEmpty = filteredVideos.length === 0 && runningJobs.length === 0;

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        if (!isDragging) setIsDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setIsDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setIsDragging(false);
        if (e.dataTransfer.files?.length) void handleFilesSelected(e.dataTransfer.files);
      }}
      className={cn(
        "flex-1 overflow-y-auto p-6 bg-canvas text-left relative transition-colors",
        isDragging && "ring-2 ring-inset ring-primary/60 bg-primary/[0.03]"
      )}
    >
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".mp4,.mov,.mkv,.webm,.m4v,.mp3,.wav,.m4a,.aac,.ogg,.flac"
        className="hidden"
        onChange={(e) => {
          const fs = e.target.files ? Array.from(e.target.files) : [];
          e.target.value = "";
          void handleFilesSelected(fs);
        }}
      />

      <div className="max-w-7xl mx-auto space-y-6">
        {/* Top Local Import Actions + Filters */}
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!backendReady || isUploading}
              onClick={() => fileInputRef.current?.click()}
              className="h-8 px-3 rounded-lg bg-primary hover:bg-primary-hover disabled:opacity-50 text-white text-12 font-semibold flex items-center gap-1.5 cursor-pointer transition-colors shadow-xs"
            >
              {isUploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
              <span>{isUploading ? "Uploading..." : "Upload Videos"}</span>
            </button>
          </div>
          <span className="text-11 text-text-tertiary">
            Select or drag &amp; drop multiple MP4, MOV, MKV, WebM, MP3, or WAV files to process at once
          </span>
        </div>

        {/* Filters & Search */}
        <LibraryFilters
          currentFilter={filter}
          onFilterChange={setFilter}
          search={search}
          onSearchChange={setSearch}
        />

        {/* Video Grid or Empty State */}
        {isEmpty ? (
          <div className="py-24 flex flex-col items-center justify-center text-center space-y-3">
            <h2 className="text-18 font-semibold text-text">
              {search || filter !== "all" ? "No matching videos" : "No videos yet"}
            </h2>
            <p className="text-13 text-text-muted max-w-sm leading-relaxed">
              {search || filter !== "all"
                ? "Try a different search term or category filter."
                : "Upload one or multiple video files to start finding viral clips at once."}
            </p>
            {(search || filter !== "all") && (
              <button
                type="button"
                onClick={() => {
                  setSearch("");
                  setFilter("all");
                }}
                className="mt-2 text-12 text-primary hover:underline cursor-pointer"
              >
                Clear filters
              </button>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-5">
            {/* Running Jobs First */}
            {runningJobs.map((job) => (
              <AnalyzingCard key={`job-${job.videoId}`} job={job} />
            ))}

            {/* Analyzed Videos */}
            {filteredVideos.map((item) => (
              <VideoCard key={item.id} item={item} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

