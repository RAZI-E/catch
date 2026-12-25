"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Film, Loader2, Upload } from "lucide-react";
import { useAppStore } from "@/lib/store";
import { useAuth } from "@/lib/auth";
import { elapsedLabel } from "@/lib/time";
import { cn } from "@/lib/utils";

interface UrlFieldProps {
  variant?: "bar" | "hero";
  className?: string;
  autoFocus?: boolean;
  showNiche?: boolean;
}

const INITIAL_UPLOAD_STEPS = [
  { id: "download", label: "Loading", status: "running" },
  { id: "audio", label: "Extracting audio", status: "pending" },
  { id: "transcribe", label: "Transcribing", status: "pending" },
  { id: "moments", label: "Finding moments", status: "pending" },
] as const;

/**
 * Clean drag-and-drop video upload bar for Catch Studio.
 * The instant a video is dropped/selected, it immediately switches into the
 * live "Analyzing video" progress card (Loading -> Extracting audio -> Transcribing -> Finding moments)
 * and seamlessly continues into /studio?v=<id> once the upload completes.
 */
export function UrlField({ variant = "bar", className }: UrlFieldProps) {
  const router = useRouter();
  const { uploadLocalFiles } = useAppStore();
  const { requireCreditsOrOpenPricing } = useAuth();
  const [isUploading, setIsUploading] = useState(false);
  const [uploadStartMs, setUploadStartMs] = useState<number | null>(null);
  const [, setTick] = useState(0);
  const [uploadingLabel, setUploadingLabel] = useState<string>("");
  const [isDragOver, setIsDragOver] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isUploading || !uploadStartMs) return;
    const t = setInterval(() => setTick((n) => n + 1), 250);
    return () => clearInterval(t);
  }, [isUploading, uploadStartMs]);

  const handleLocalFiles = async (files: FileList | File[] | null | undefined) => {
    if (!files || isUploading) return;
    const list = Array.from(files);
    if (list.length === 0) return;
    if (!requireCreditsOrOpenPricing(1)) return;

    setErrorMsg(null);
    setUploadingLabel(
      list.length === 1 ? list[0].name : `${list.length} videos`
    );
    const startedAt = Date.now();
    setUploadStartMs(startedAt);
    setIsUploading(true);
    try {
      const videoIds = await uploadLocalFiles(list, startedAt);
      if (videoIds.length === 1) {
        router.push(`/studio?v=${encodeURIComponent(videoIds[0])}`);
      } else if (videoIds.length > 1) {
        router.push("/?view=library");
      } else {
        setIsUploading(false);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || "Could not upload video. Please try again.");
      setIsUploading(false);
    }
  };

  if (variant === "hero") {
    // Instantly show the exact "Analyzing video" progress card the moment a file is given!
    if (isUploading) {
      return (
        <div className="w-full max-w-md bg-panel border border-line rounded-xl p-6 space-y-5 shadow-lg animate-in fade-in duration-150 text-left mx-auto">
          <div className="flex items-center gap-2.5 pb-3 border-b border-line">
            <img src="/clip.png" alt="catch" className="w-5 h-5 rounded object-contain shrink-0" />
            <Loader2 className="w-4 h-4 text-primary animate-spin shrink-0" />
            <h3 className="text-15 font-semibold text-text truncate">
              Analyzing {uploadingLabel ? uploadingLabel : "video"}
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
      );
    }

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
            "group w-full rounded-[26px] border-2 border-dashed px-6 py-8 sm:py-9 flex flex-col items-center justify-center gap-3 transition-all duration-200 cursor-pointer",
            "bg-card dark:bg-[#14161D]/92 backdrop-blur-xl",
            "shadow-[0_6px_26px_rgba(45,35,20,0.06),0_1px_2px_rgba(45,35,20,0.04)] dark:shadow-[0_18px_50px_rgba(0,0,0,0.45)]",
            isDragOver
              ? "border-primary bg-primary/[0.08] scale-[1.01] shadow-[0_0_0_4px_rgba(109,74,255,0.18)]"
              : "border-[rgba(31,28,24,0.16)] dark:border-white/[0.14] hover:border-primary/60 hover:bg-primary/[0.03]"
          )}
        >
          <div
            className={cn(
              "w-11 h-11 rounded-2xl flex items-center justify-center transition-transform duration-200 group-hover:scale-105",
              isDragOver ? "bg-primary text-white" : "bg-primary/12 text-primary"
            )}
          >
            <Upload className="w-5 h-5" strokeWidth={1.9} />
          </div>

          <div className="space-y-1 text-center">
            <div className="text-[15.5px] font-semibold text-text tracking-[-0.015em]">
              {isDragOver
                ? "Drop to start finding viral clips"
                : "Drag & drop your video here, or click to upload"}
            </div>
            <p className="text-[12.5px] text-text-secondary">
              Upload one or multiple videos at once to find viral clips automatically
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
          "h-8 px-4 rounded-full text-[12.5px] font-semibold inline-flex items-center gap-2 transition-all cursor-pointer disabled:opacity-55",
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
        <span>{isUploading ? "Loading…" : "Upload Video"}</span>
      </button>
    </div>
  );
}
