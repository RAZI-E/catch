"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { Loader2, Upload } from "lucide-react";
import { VideoCard } from "@/components/library/VideoCard";
import { AnalyzingCard } from "@/components/library/AnalyzingCard";
import { LibraryFilters, LibraryFilterType } from "@/components/library/LibraryFilters";
import { useAuth } from "@/lib/auth";
import { useAppStore } from "@/lib/store";
import { elapsedLabel } from "@/lib/time";
import { cn } from "@/lib/utils";

const INITIAL_UPLOAD_STEPS = [
  { id: "download", label: "Loading", status: "running" },
  { id: "audio", label: "Extracting audio", status: "pending" },
  { id: "transcribe", label: "Transcribing", status: "pending" },
  { id: "moments", label: "Finding moments", status: "pending" },
] as const;

export function LibraryGrid() {
  const router = useRouter();
  const { recentVideos, activeJobs, backendReady, uploadLocalFiles } = useAppStore();
  const { requireCreditsOrOpenPricing } = useAuth();
  const [filter, setFilter] = useState<LibraryFilterType>("all");
  const [search, setSearch] = useState("");
  const [isDragging, setIsDragging] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadStartMs, setUploadStartMs] = useState<number | null>(null);
  const [uploadingLabel, setUploadingLabel] = useState<string>("");
  const [, setTick] = useState(0);
  const [mounted, setMounted] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!isUploading || !uploadStartMs) return;
    const t = setInterval(() => setTick((n) => n + 1), 250);
    return () => clearInterval(t);
  }, [isUploading, uploadStartMs]);

  const handleFilesSelected = async (files: FileList | File[]) => {
    const list = Array.from(files);
    if (!list.length || !backendReady || isUploading) return;
    if (!requireCreditsOrOpenPricing(1)) return;

    const startedAt = Date.now();
    setUploadingLabel(list.length === 1 ? list[0].name : `${list.length} videos`);
    setUploadStartMs(startedAt);
    setIsUploading(true);
    try {
      const ids = await uploadLocalFiles(list, startedAt);
      if (ids.length === 1) {
        router.push(`/studio?v=${encodeURIComponent(ids[0])}`);
      } else {
        setIsUploading(false);
        setUploadStartMs(null);
      }
    } catch {
      setIsUploading(false);
      setUploadStartMs(null);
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
        {/* Filters, Centered Upload Action & Search */}
        <LibraryFilters
          currentFilter={filter}
          onFilterChange={setFilter}
          search={search}
          onSearchChange={setSearch}
          centerAction={
            <button
              type="button"
              disabled={!backendReady || isUploading}
              onClick={() => fileInputRef.current?.click()}
              className="h-8 px-4 rounded-lg bg-primary hover:bg-primary-hover disabled:opacity-50 text-white text-12 font-semibold flex items-center gap-1.5 cursor-pointer transition-colors shadow-xs whitespace-nowrap"
            >
              {isUploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
              <span>{isUploading ? "Uploading..." : "Upload Videos"}</span>
            </button>
          }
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

      {/* Exact same 4-step Analyzing progress card shown immediately on upload */}
      {mounted &&
        isUploading &&
        createPortal(
          <div
            style={{ zIndex: 9990 }}
            className="fixed inset-0 flex items-center justify-center bg-black/60 backdrop-blur-xl p-5 animate-in fade-in duration-150"
          >
            <div className="w-full max-w-md bg-panel dark:bg-[#13151D] border border-line dark:border-white/[0.12] rounded-xl p-6 space-y-5 shadow-[0_30px_90px_rgba(0,0,0,0.45)] text-left">
              <div className="flex items-center gap-2.5 pb-3 border-b border-line">
                <img src="/clip.png" alt="catch" className="w-5 h-5 rounded object-contain shrink-0" />
                <Loader2 className="w-4 h-4 text-primary animate-spin shrink-0" />
                <h3 className="text-15 font-semibold text-text truncate">
                  Analyzing {uploadingLabel || "video"}
                </h3>
              </div>
              <div className="space-y-3.5 text-13">
                {INITIAL_UPLOAD_STEPS.map((step) => {
                  const isRunningStep = step.status === "running";
                  return (
                    <div key={step.id} className="flex items-center justify-between">
                      <div className="flex items-center gap-3">
                        <div
                          className={cn(
                            "w-5 h-5 rounded-full flex items-center justify-center text-11",
                            isRunningStep
                              ? "bg-primary/20 text-primary border border-primary/50"
                              : "bg-raised text-text-muted border border-line"
                          )}
                        >
                          {isRunningStep ? <Loader2 className="w-3 h-3 animate-spin" /> : null}
                        </div>
                        <span
                          className={cn(
                            "font-medium",
                            isRunningStep ? "text-text font-semibold" : "text-text-muted/60"
                          )}
                        >
                          {step.label}
                        </span>
                      </div>
                      {isRunningStep && uploadStartMs && (
                        <span className="text-11 text-text-muted tabular-nums">
                          {elapsedLabel(uploadStartMs)}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}

