"use client";

import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { FolderOpen, Loader2, Upload, X } from "lucide-react";
import { VideoCard } from "@/components/library/VideoCard";
import { AnalyzingCard } from "@/components/library/AnalyzingCard";
import { LibraryFilters, LibraryFilterType } from "@/components/library/LibraryFilters";
import { useAppStore } from "@/lib/store";
import { cn } from "@/lib/utils";

export function LibraryGrid() {
  const router = useRouter();
  const { recentVideos, activeJobs, backendReady, uploadLocalFiles, importLocalFolderPath } = useAppStore();
  const [filter, setFilter] = useState<LibraryFilterType>("all");
  const [search, setSearch] = useState("");
  const [isDragging, setIsDragging] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [showFolderModal, setShowFolderModal] = useState(false);
  const [folderPathInput, setFolderPathInput] = useState("");
  const [includeSubfolders, setIncludeSubfolders] = useState(false);
  const [isScanningFolder, setIsScanningFolder] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);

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

  const handleScanFolderPath = async () => {
    if (!folderPathInput.trim() || isScanningFolder) return;
    setIsScanningFolder(true);
    try {
      const res = await importLocalFolderPath(folderPathInput.trim(), includeSubfolders);
      if (res) {
        setShowFolderModal(false);
        setFolderPathInput("");
      }
    } finally {
      setIsScanningFolder(false);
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
      <input
        ref={folderInputRef}
        type="file"
        multiple
        {...({ webkitdirectory: "", directory: "" } as any)}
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

            <button
              type="button"
              disabled={!backendReady || isUploading}
              onClick={() => setShowFolderModal(true)}
              className="h-8 px-3 rounded-lg border border-line bg-card hover:bg-card-hover disabled:opacity-50 text-text text-12 font-medium flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              <FolderOpen className="w-3.5 h-3.5 text-primary" />
              <span>Import Folder</span>
            </button>
          </div>
          <span className="text-11 text-text-tertiary">
            Drag &amp; drop MP4, MOV, MKV, WebM, MP3, or WAV files anywhere in your library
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
                : "Upload local video files or import a whole folder to start finding clips."}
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

      {/* Folder Import Modal */}
      {showFolderModal && (
        <div
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setShowFolderModal(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl bg-panel border border-line shadow-2xl p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-[15px] font-semibold text-text">Import Local Folder</h3>
              <button
                type="button"
                onClick={() => setShowFolderModal(false)}
                className="p-1 rounded hover:bg-hover text-text-tertiary hover:text-text cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-12 text-text-secondary leading-relaxed">
              Choose a folder directly from your browser, or paste a local directory path to scan and queue videos automatically.
            </p>

            <button
              type="button"
              onClick={() => {
                setShowFolderModal(false);
                folderInputRef.current?.click();
              }}
              className="w-full h-10 rounded-xl border border-dashed border-primary/50 bg-primary/10 hover:bg-primary/15 text-primary text-13 font-semibold flex items-center justify-center gap-2 cursor-pointer transition-colors"
            >
              <FolderOpen className="w-4 h-4" />
              <span>Choose Folder from Computer</span>
            </button>

            <div className="relative flex items-center py-1">
              <div className="flex-1 border-t border-line" />
              <span className="px-2 text-[10px] uppercase tracking-wider text-text-tertiary">or scan path</span>
              <div className="flex-1 border-t border-line" />
            </div>

            <div className="space-y-2.5">
              <input
                type="text"
                value={folderPathInput}
                onChange={(e) => setFolderPathInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleScanFolderPath();
                }}
                placeholder="e.g. D:\Podcasts\Episodes"
                className="w-full h-9 px-3 rounded-lg bg-recessed text-text text-12 border border-hairline focus:outline-none focus:ring-2 focus:ring-primary/55 placeholder:text-text-tertiary"
              />
              <label className="flex items-center gap-2 text-12 text-text-secondary cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={includeSubfolders}
                  onChange={(e) => setIncludeSubfolders(e.target.checked)}
                  className="accent-primary"
                />
                <span>Include subfolders</span>
              </label>
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShowFolderModal(false)}
                className="h-8 px-3 rounded-lg border border-line bg-card hover:bg-card-hover text-12 text-text-secondary cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!folderPathInput.trim() || isScanningFolder}
                onClick={() => void handleScanFolderPath()}
                className="h-8 px-3.5 rounded-lg bg-primary hover:bg-primary-hover disabled:opacity-50 text-white text-12 font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                {isScanningFolder && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Scan &amp; Import</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

