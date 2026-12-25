"use client";

import React, { useRef, useState } from "react";
import { Upload, X, Loader2, AlertCircle, Film, Sparkles, RotateCcw } from "lucide-react";
import { apiFetch, safeJson, uploadLocalFileWithProgress } from "@/lib/api";
import { useAppStore } from "@/lib/store";
import { cn } from "@/lib/utils";

const ACCEPTED_EXTS = [".mp4", ".mov", ".mkv", ".webm", ".m4v", ".avi"];

interface CaptionUploadModalProps {
  open: boolean;
  onClose: () => void;
  onUploaded: (videoId: string) => void;
}

type UploadPhase = "idle" | "uploading" | "transcribing" | "error";

export const CaptionUploadModal: React.FC<CaptionUploadModalProps> = ({
  open,
  onClose,
  onUploaded,
}) => {
  const { refreshRecentVideos } = useAppStore();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [phase, setPhase] = useState<UploadPhase>("idle");
  const [uploadPct, setUploadPct] = useState(0);
  const [stageHint, setStageHint] = useState("Generating word-level captions...");
  const [selectedName, setSelectedName] = useState<string>("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (!open) return null;

  const isBusy = phase === "uploading" || phase === "transcribing";

  const resetState = () => {
    setPhase("idle");
    setUploadPct(0);
    setStageHint("Generating word-level captions...");
    setSelectedName("");
    setErrorMsg(null);
  };

  const processFile = async (file: File) => {
    const ext = "." + (file.name.split(".").pop() || "").toLowerCase();
    if (!ACCEPTED_EXTS.includes(ext)) {
      setPhase("error");
      setSelectedName(file.name);
      setErrorMsg(`Unsupported format "${ext}". Please pick MP4, MOV, MKV, WEBM, M4V, or AVI.`);
      return;
    }

    setSelectedName(file.name);
    setErrorMsg(null);
    setUploadPct(0);
    setPhase("uploading");

    try {
      const startRes = await uploadLocalFileWithProgress<{
        id: string;
        video_id: string;
        status: string;
      }>(`/api/captions/upload?filename=${encodeURIComponent(file.name)}`, file, (pct) => {
        setUploadPct(pct);
      });

      const jobId = startRes?.id;
      const videoId = startRes?.video_id;
      if (!jobId || !videoId) {
        throw new Error("Server did not return an upload job ID.");
      }

      setPhase("transcribing");
      setStageHint("Extracting audio & generating word-level captions...");

      // Poll fast transcribe-only job until done or failed
      const maxDeadline = Date.now() + 10 * 60 * 1000;
      while (Date.now() < maxDeadline) {
        await new Promise((r) => setTimeout(r, 450));
        const res = await apiFetch(`/api/analyze?job=${encodeURIComponent(jobId)}`);
        const jobData = await safeJson(res);
        if (!res.ok) {
          throw new Error(jobData?.detail || `Failed checking transcription status (HTTP ${res.status})`);
        }
        const curStep = String(jobData?.current_step || "");
        if (curStep === "normalizing_media") {
          setStageHint("Optimizing video & audio sync...");
        } else if (curStep === "extracting_audio") {
          setStageHint("Extracting clean speech audio...");
        } else if (curStep === "transcribing") {
          setStageHint("Generating word-level captions...");
        }

        if (jobData?.status === "failed" || jobData?.error) {
          throw new Error(String(jobData.error || "Transcription failed."));
        }
        if (jobData?.done || jobData?.status === "succeeded") {
          void refreshRecentVideos().catch(() => {});
          resetState();
          onUploaded(videoId);
          return;
        }
      }
      throw new Error("Transcription timed out. Please try a shorter clip or retry.");
    } catch (err: any) {
      setPhase("error");
      setErrorMsg(err?.message || "Could not upload video for captions.");
    }
  };

  return (
    <div
      data-testid="caption-upload-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
      onClick={() => {
        if (!isBusy) onClose();
      }}
    >
      <div
        className="w-full max-w-md rounded-2xl border border-hairline bg-panel shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="h-12 px-4 border-b border-line flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-lg bg-primary/15 text-primary flex items-center justify-center">
              <Film className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-13 font-semibold text-text leading-tight">
                Upload Video to Captions
              </h3>
              <p className="text-[11px] text-text-muted leading-tight">
                Instant word-level Whisper sync &amp; styling
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isBusy}
            onClick={onClose}
            aria-label="Close upload modal"
            className="p-1.5 rounded-lg text-text-muted hover:text-text hover:bg-hover disabled:opacity-40 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <input
            ref={fileInputRef}
            type="file"
            data-testid="caption-upload-file-input"
            accept="video/mp4,video/quicktime,video/x-matroska,video/webm,.mp4,.mov,.mkv,.webm,.m4v,.avi"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void processFile(f);
            }}
          />

          {phase === "idle" && (
            <button
              type="button"
              data-testid="caption-upload-dropzone"
              onClick={() => fileInputRef.current?.click()}
              onDragEnter={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setIsDragging(true);
              }}
              onDragOver={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setIsDragging(true);
              }}
              onDragLeave={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setIsDragging(false);
              }}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setIsDragging(false);
                const f = e.dataTransfer?.files?.[0];
                if (f) void processFile(f);
              }}
              className={cn(
                "w-full py-10 px-6 rounded-xl border-2 border-dashed transition-all flex flex-col items-center justify-center text-center gap-3 cursor-pointer",
                isDragging
                  ? "border-primary bg-primary/10 scale-[0.99]"
                  : "border-white/15 bg-recessed/50 hover:border-primary/60 hover:bg-recessed"
              )}
            >
              <div className="w-11 h-11 rounded-full bg-primary/15 text-primary flex items-center justify-center">
                <Upload className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <div className="text-13 font-semibold text-text">
                  Drop a video here, or click to browse
                </div>
                <div className="text-11 text-text-muted">
                  MP4, MOV, MKV, WEBM, M4V, AVI — transcribes directly in seconds
                </div>
              </div>
            </button>
          )}

          {isBusy && (
            <div className="py-8 px-5 rounded-xl border border-hairline bg-recessed/50 space-y-4 text-center">
              <Loader2 className="w-8 h-8 animate-spin text-primary mx-auto" />
              <div className="space-y-1">
                <div data-testid="caption-upload-status" className="text-13 font-semibold text-text">
                  {phase === "uploading"
                    ? `Uploading video... (${uploadPct}%)`
                    : stageHint}
                </div>
                {selectedName && (
                  <div className="text-11 text-text-muted truncate max-w-[320px] mx-auto">
                    {selectedName}
                  </div>
                )}
              </div>
              {phase === "uploading" ? (
                <div className="w-full h-2 rounded-full bg-card overflow-hidden">
                  <div
                    className="h-full bg-primary transition-all duration-150"
                    style={{ width: `${Math.max(4, uploadPct)}%` }}
                  />
                </div>
              ) : (
                <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-primary/10 text-primary text-[11px] font-medium">
                  <Sparkles className="w-3 h-3" />
                  <span>Whisper Word-Level Sync Active</span>
                </div>
              )}
            </div>
          )}

          {phase === "error" && (
            <div className="p-4 rounded-xl border border-rose-500/35 bg-rose-500/10 space-y-3">
              <div className="flex items-start gap-2.5">
                <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                <div className="space-y-1 min-w-0">
                  <div className="text-12 font-semibold text-rose-300">Upload Failed</div>
                  <p className="text-11 text-rose-200/85 break-words">{errorMsg}</p>
                </div>
              </div>
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={resetState}
                  className="h-7 px-3 rounded-lg bg-card hover:bg-hover border border-hairline text-11 font-medium text-text flex items-center gap-1.5 cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Try again</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
