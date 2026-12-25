"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Film, Loader2, Upload } from "lucide-react";
import { useAppStore } from "@/lib/store";
import { cn } from "@/lib/utils";

interface UrlFieldProps {
  variant?: "bar" | "hero";
  className?: string;
  autoFocus?: boolean;
  showNiche?: boolean;
}

/**
 * Web-only video uploader for catch.lavaithan.com.
 * Users download videos locally and drop/upload them directly (zero YouTube bot blocks).
 * The standalone desktop Catch Studio setup (G:\catch-studio) remains untouched.
 */
export function UrlField({ variant = "bar", className }: UrlFieldProps) {
  const router = useRouter();
  const { backendReady, uploadLocalFiles } = useAppStore();
  const [isUploading, setIsUploading] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleLocalFiles = async (files: FileList | File[] | null | undefined) => {
    if (!files || isUploading) return;
    const list = Array.from(files);
    if (list.length === 0) return;

    setErrorMsg(null);
    setIsUploading(true);
    try {
      const videoIds = await uploadLocalFiles(list);
      if (videoIds.length === 1) {
        router.push(`/studio?v=${encodeURIComponent(videoIds[0])}`);
      } else if (videoIds.length > 1) {
        router.push("/?view=library");
      }
    } catch (err: any) {
      setErrorMsg(err?.message || "Could not upload video. Please try again.");
    } finally {
      setIsUploading(false);
    }
  };

  if (variant === "hero") {
    return (
      <div className={cn("w-full max-w-[600px] flex flex-col items-center", className)}>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept=".mp4,.mov,.mkv,.webm,.m4v,.mp3,.wav,.m4a,.aac,.ogg,.flac"
          className="hidden"
          onChange={(e) => {
            const fs = e.target.files ? Array.from(e.target.files) : [];
            e.target.value = "";
            void handleLocalFiles(fs);
          }}
        />

        <button
          type="button"
          disabled={isUploading}
          onClick={() => fileInputRef.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            if (!isDragOver) setIsDragOver(true);
          }}
          onDragLeave={() => setIsDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragOver(false);
            if (e.dataTransfer.files?.length) void handleLocalFiles(e.dataTransfer.files);
          }}
          className={cn(
            "group w-full rounded-[28px] border-2 border-dashed px-6 py-10 flex flex-col items-center justify-center gap-3.5 transition-all duration-200 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed",
            "bg-card/85 dark:bg-[#14161D]/90 backdrop-blur-xl shadow-[0_12px_40px_rgba(0,0,0,0.08)] dark:shadow-[0_18px_50px_rgba(0,0,0,0.45)]",
            isDragOver
              ? "border-primary bg-primary/[0.08] scale-[1.01] shadow-[0_0_0_4px_rgba(124,92,255,0.18)]"
              : "border-line dark:border-white/[0.14] hover:border-primary/60 hover:bg-primary/[0.03]"
          )}
        >
          <div
            className={cn(
              "w-12 h-12 rounded-2xl flex items-center justify-center transition-transform duration-200 group-hover:scale-105",
              isDragOver ? "bg-primary text-white" : "bg-primary/12 text-primary"
            )}
          >
            {isUploading ? (
              <Loader2 className="w-6 h-6 animate-spin" />
            ) : (
              <Upload className="w-6 h-6" strokeWidth={1.85} />
            )}
          </div>

          <div className="space-y-1 text-center">
            <div className="text-[16px] font-semibold text-text tracking-[-0.015em]">
              {isUploading
                ? "Uploading your video…"
                : isDragOver
                ? "Drop to start finding viral clips"
                : "Drop your video here, or click to browse"}
            </div>
            <p className="text-[12.5px] text-text-secondary">
              Download your video first, then upload it here — zero YouTube blocks.
            </p>
          </div>

          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-recessed dark:bg-white/[0.06] text-[11px] font-medium text-text-tertiary">
            <Film className="w-3.5 h-3.5" />
            <span>MP4 · MOV · MKV · WebM · MP3 · WAV</span>
          </div>
        </button>

        {errorMsg && (
          <p className="mt-3 text-[12px] text-danger font-medium" role="alert">
            {errorMsg}
          </p>
        )}
      </div>
    );
  }

  return (
    <div className={cn("flex items-center justify-center", className)}>
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".mp4,.mov,.mkv,.webm,.m4v,.mp3,.wav,.m4a,.aac,.ogg,.flac"
        className="hidden"
        onChange={(e) => {
          const fs = e.target.files ? Array.from(e.target.files) : [];
          e.target.value = "";
          void handleLocalFiles(fs);
        }}
      />
      <button
        type="button"
        disabled={isUploading}
        onClick={() => fileInputRef.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          if (!isDragOver) setIsDragOver(true);
        }}
        onDragLeave={() => setIsDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragOver(false);
          if (e.dataTransfer.files?.length) void handleLocalFiles(e.dataTransfer.files);
        }}
        className={cn(
          "h-8 px-4 rounded-full text-[12.5px] font-semibold inline-flex items-center gap-2 transition-all cursor-pointer disabled:opacity-50",
          isDragOver
            ? "bg-primary text-white ring-2 ring-primary/40"
            : "bg-primary hover:bg-primary-hover text-white shadow-xs"
        )}
      >
        {isUploading ? (
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
        ) : (
          <Upload className="w-3.5 h-3.5" strokeWidth={2} />
        )}
        <span>{isUploading ? "Uploading…" : "Upload Video"}</span>
      </button>
    </div>
  );
}
