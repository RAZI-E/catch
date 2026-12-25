"use client";

import { useEffect, useRef, useState, useId } from "react";
import { useRouter, usePathname, useSearchParams } from "next/navigation";
import { Link2, Loader2, Upload, Users, X } from "lucide-react";
import { useAppStore } from "@/lib/store";
import { parseYouTubeId } from "@/lib/youtube";
import { cn } from "@/lib/utils";

interface UrlFieldProps {
  variant?: "bar" | "hero";
  className?: string;
  autoFocus?: boolean;
  showNiche?: boolean;
}

export function UrlField({ variant = "bar", className, autoFocus = false, showNiche = true }: UrlFieldProps) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const inputId = useId();
  const errorId = useId();

  const { url, setUrl, audienceNiche, setAudienceNiche, activeJobs, backendReady, uploadLocalFiles, startJob } = useAppStore();
  const [inputError, setInputError] = useState<string | null>(null);
  const [isNavigating, setIsNavigating] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);

  const debounceTimerRef = useRef<NodeJS.Timeout | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const parseAllYouTubeIds = (raw: string): string[] => {
    const tokens = raw.split(/[\s,;]+/).map((t) => t.trim()).filter(Boolean);
    const seen = new Set<string>();
    const ids: string[] = [];
    for (const tok of tokens) {
      const id = parseYouTubeId(tok);
      if (id && !seen.has(id)) {
        seen.add(id);
        ids.push(id);
      }
    }
    return ids;
  };

  const parsedIds = parseAllYouTubeIds(url);
  const parsedId = parsedIds[0] || null;
  const isValidLink = parsedIds.length > 0;
  const currentJob = parsedId ? activeJobs[parsedId] : null;
  const isAnalyzing = currentJob?.status === "running" && parsedIds.length === 1;
  const isButtonDisabled = !isValidLink || isAnalyzing || !backendReady;

  // Reset isNavigating on route or search param changes, or when active job finishes
  useEffect(() => {
    setIsNavigating(false);
  }, [pathname, searchParams]);

  useEffect(() => {
    if (parsedId && activeJobs[parsedId]?.status && activeJobs[parsedId]?.status !== "running") {
      setIsNavigating(false);
    }
  }, [parsedId, activeJobs]);

  // Autofocus desktop only
  useEffect(() => {
    if (autoFocus && inputRef.current) {
      const isTouchDevice =
        "ontouchstart" in window ||
        navigator.maxTouchPoints > 0 ||
        (window.matchMedia && window.matchMedia("(pointer: coarse)").matches);

      if (!isTouchDevice) {
        inputRef.current.focus();
      }
    }
  }, [autoFocus]);

  // Press "/" anywhere on the page to focus the field (unless on studio page or already in an input)
  useEffect(() => {
    const handleGlobalSlash = (e: KeyboardEvent) => {
      if (e.key === "/") {
        if (pathname?.startsWith("/studio")) return;
        const activeTag = (document.activeElement?.tagName || "").toLowerCase();
        const isInput =
          activeTag === "input" ||
          activeTag === "textarea" ||
          (document.activeElement as HTMLElement)?.isContentEditable;
        if (!isInput) {
          e.preventDefault();
          inputRef.current?.focus();
        }
      }
    };

    window.addEventListener("keydown", handleGlobalSlash);
    return () => window.removeEventListener("keydown", handleGlobalSlash);
  }, [pathname]);

  // Paste anywhere handler for hero variant
  useEffect(() => {
    if (variant !== "hero") return;

    const handleGlobalPaste = (e: ClipboardEvent) => {
      const activeTag = (document.activeElement?.tagName || "").toLowerCase();
      const isInput =
        activeTag === "input" ||
        activeTag === "textarea" ||
        (document.activeElement as HTMLElement)?.isContentEditable;

      if (!isInput) {
        const text = e.clipboardData?.getData("text") || "";
        if (text.trim()) {
          e.preventDefault();
          setUrl(text.trim());
          setInputError(null);
          inputRef.current?.focus();
        }
      }
    };

    window.addEventListener("paste", handleGlobalPaste);
    return () => window.removeEventListener("paste", handleGlobalPaste);
  }, [variant, setUrl]);

  // Debounced input validation (500ms after user stops typing)
  const handleInputChange = (val: string) => {
    setUrl(val);

    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }

    if (!val.trim()) {
      setInputError(null);
      return;
    }

    debounceTimerRef.current = setTimeout(() => {
      const ids = parseAllYouTubeIds(val);
      if (ids.length === 0 && val.trim().length > 0) {
        setInputError("That doesn't look like a valid YouTube link");
      } else {
        setInputError(null);
      }
    }, 500);
  };

  const handleClear = () => {
    setUrl("");
    setInputError(null);
    setIsNavigating(false);
    inputRef.current?.focus();
  };

  const handleSubmit = async () => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }

    if (!url.trim()) return;

    const ids = parseAllYouTubeIds(url);
    if (ids.length === 0) {
      setInputError("That doesn't look like a valid YouTube link");
      return;
    }

    setInputError(null);
    setIsNavigating(true);

    // Multi-video batch mode: queue all links concurrently and show live progress in Library
    if (ids.length > 1) {
      await Promise.allSettled(
        ids.map((id) => startJob(id, `https://www.youtube.com/watch?v=${id}`, false))
      );
      setUrl("");
      setIsNavigating(false);
      router.push("/?view=library");
      return;
    }

    // Safety timeout so button state never remains stuck in "Opening"
    setTimeout(() => {
      setIsNavigating(false);
    }, 1500);

    router.push(`/studio?v=${ids[0]}`);
  };

  const handleLocalFiles = async (files: FileList | File[] | null | undefined) => {
    if (!files || !backendReady || isUploading) return;
    const list = Array.from(files);
    if (list.length === 0) return;
    setInputError(null);
    setIsUploading(true);
    try {
      const videoIds = await uploadLocalFiles(list);
      if (videoIds.length === 1) {
        router.push(`/studio?v=${videoIds[0]}`);
      } else if (videoIds.length > 1) {
        router.push("/?view=library");
      }
    } finally {
      setIsUploading(false);
    }
  };

  if (variant === "hero") {
    return (
      <div className={cn("w-full max-w-[640px] flex flex-col items-center relative", className)}>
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
        <label htmlFor={inputId} className="sr-only">
          YouTube link
        </label>
        <div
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
            "flex items-center w-full h-[54px] rounded-full border transition-all duration-200 pl-4 pr-2 gap-2.5",
            "bg-card dark:bg-[#14161D]/95 backdrop-blur-xl",
            "shadow-[0_4px_20px_rgba(45,35,20,0.07),0_1px_2px_rgba(45,35,20,0.04)] dark:shadow-[0_14px_40px_rgba(0,0,0,0.42)]",
            isDragOver
              ? "border-primary/70 bg-primary/[0.06] shadow-[0_0_0_3px_rgba(109,74,255,0.18),0_12px_32px_rgba(45,35,20,0.08)]"
              : inputError
              ? "border-danger/70 shadow-[0_0_0_3px_rgba(209,52,47,0.14),0_10px_28px_rgba(45,35,20,0.08)]"
              : "border-[rgba(31,28,24,0.10)] hover:border-[rgba(31,28,24,0.18)] dark:border-white/[0.10] dark:hover:border-white/[0.18] focus-within:bg-white dark:focus-within:bg-[#171A23] focus-within:border-primary/50 dark:focus-within:border-white/[0.24] focus-within:shadow-[0_0_0_3px_rgba(109,74,255,0.12),0_10px_30px_rgba(45,35,20,0.09)] dark:focus-within:shadow-[0_0_0_3px_rgba(124,92,255,0.14),0_16px_44px_rgba(0,0,0,0.48)]"
          )}
        >
          <Link2 className="w-[17px] h-[17px] text-text-3 shrink-0" strokeWidth={1.75} />

          <input
            ref={inputRef}
            id={inputId}
            type="text"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            value={url}
            disabled={!backendReady || isUploading}
            onChange={(e) => handleInputChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                handleSubmit();
              }
            }}
            placeholder={
              isDragOver
                ? "Drop files to import..."
                : "Paste a YouTube link or drop a file"
            }
            aria-describedby={inputError ? errorId : undefined}
            className="flex-1 h-full bg-transparent border-0 px-0 text-[14.5px] text-text placeholder:text-text-3/90 focus:outline-none focus:ring-0 focus-visible:outline-none font-sans min-w-0"
          />

          {/* Clear Button (Cross Icon) */}
          {url.trim().length > 0 && (
            <button
              type="button"
              onClick={handleClear}
              aria-label="Clear video link"
              className="w-8 h-8 rounded-full flex items-center justify-center text-text-3 hover:text-text hover:bg-hover transition-colors cursor-pointer shrink-0"
              title="Clear input"
            >
              <X className="w-4 h-4" />
            </button>
          )}

          {/* Single clean Upload icon button */}
          <button
            type="button"
            disabled={!backendReady || isUploading}
            onClick={() => fileInputRef.current?.click()}
            title="Upload local video or audio files (.mp4, .mov, .mkv, .mp3, .wav)"
            aria-label="Upload local video or audio files"
            className="w-9 h-9 rounded-full flex items-center justify-center text-text-secondary hover:text-text hover:bg-hover disabled:opacity-45 transition-colors cursor-pointer shrink-0 select-none"
          >
            {isUploading ? (
              <Loader2 className="w-4 h-4 animate-spin text-primary" />
            ) : (
              <Upload className="w-4 h-4" strokeWidth={1.85} />
            )}
          </button>

          <button
            type="button"
            onClick={handleSubmit}
            disabled={isButtonDisabled || isUploading}
            className={cn(
              "h-[38px] px-5 rounded-full text-[13px] font-semibold flex items-center gap-2 transition-all duration-200 cursor-pointer shrink-0 select-none",
              isButtonDisabled || isUploading
                ? "bg-recessed text-text-tertiary dark:bg-white/[0.08] dark:text-text-secondary/80 disabled:cursor-not-allowed"
                : "bg-gradient-to-r from-[#7C5CFF] to-[#6B4BFF] hover:from-[#8A6DFF] hover:to-[#7859FF] text-white shadow-[0_4px_16px_rgba(124,92,255,0.38)]"
            )}
          >
            {!backendReady ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Starting...</span>
              </>
            ) : isAnalyzing ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Analyzing</span>
              </>
            ) : isNavigating ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Opening</span>
              </>
            ) : (
              <span>Find clips</span>
            )}
          </button>
        </div>

        {/* Subtle Audience / Niche pill */}
        {showNiche && (
          <div className="mt-3 flex items-center gap-2 w-full max-w-[390px] px-3.5 h-8 rounded-full bg-white/[0.025] border border-white/[0.07] hover:border-white/[0.12] focus-within:bg-white/[0.045] focus-within:border-white/[0.20] transition-all">
            <Users className="w-3.5 h-3.5 text-text-3 shrink-0" />
            <input
              type="text"
              value={audienceNiche}
              onChange={(e) => setAudienceNiche(e.target.value)}
              placeholder="Target audience (optional, e.g. SaaS founders)"
              className="flex-1 bg-transparent border-0 px-0 text-12 text-text placeholder:text-text-3/85 focus:outline-none min-w-0"
            />
            {audienceNiche.trim().length > 0 && (
              <button
                type="button"
                onClick={() => setAudienceNiche("")}
                className="text-text-3 hover:text-text cursor-pointer"
                title="Clear niche"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
        )}

        {/* Inline error 8px under field */}
        {inputError && (
          <div
            id={errorId}
            aria-live="polite"
            className="w-full text-center mt-2 text-12 text-danger font-medium animate-in fade-in duration-100"
          >
            {inputError}
          </div>
        )}
      </div>
    );
  }

  // Bar variant (recessed pill, clean single upload icon)
  return (
    <div className={cn("w-full max-w-[540px] flex flex-col items-center justify-center relative", className)}>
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
      <label htmlFor={inputId} className="sr-only">
        YouTube link
      </label>
      <div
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
          "flex items-center w-full h-8 rounded-full border transition-all px-1 pl-3 gap-1.5",
          isDragOver
            ? "border-primary/70 bg-primary/10"
            : inputError
            ? "border-danger/70"
            : "border-white/[0.08] bg-recessed/90 focus-within:bg-[#171A23] focus-within:border-white/[0.22] focus-within:shadow-[0_0_0_2px_rgba(124,92,255,0.14)]"
        )}
      >
        <input
          ref={inputRef}
          id={inputId}
          type="text"
          value={url}
          disabled={!backendReady || isUploading}
          onChange={(e) => handleInputChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              handleSubmit();
            }
          }}
          placeholder="Paste YouTube link or drop a file..."
          aria-describedby={inputError ? errorId : undefined}
          className="flex-1 h-full bg-transparent border-0 px-0 text-13 text-text placeholder:text-text-3 focus:outline-none font-sans min-w-0"
        />

        {/* Clear Button (Cross Icon) */}
        {url.trim().length > 0 && (
          <button
            type="button"
            onClick={handleClear}
            aria-label="Clear video link"
            className="w-6 h-6 rounded-full flex items-center justify-center text-text-3 hover:text-text hover:bg-white/[0.08] transition-colors cursor-pointer shrink-0"
            title="Clear search bar"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}

        <button
          type="button"
          disabled={!backendReady || isUploading}
          onClick={() => fileInputRef.current?.click()}
          title="Upload local video or audio files"
          aria-label="Upload local video or audio files"
          className="w-6 h-6 rounded-full text-text-3 hover:text-text hover:bg-white/[0.08] disabled:opacity-40 flex items-center justify-center cursor-pointer transition-colors shrink-0"
        >
          {isUploading ? <Loader2 className="w-3.5 h-3.5 animate-spin text-primary" /> : <Upload className="w-3.5 h-3.5" />}
        </button>

        <button
          type="button"
          onClick={handleSubmit}
          disabled={isButtonDisabled}
          className={cn(
            "h-6 px-3 rounded-full text-12 font-medium flex items-center gap-1.5 transition-all cursor-pointer shrink-0",
            isButtonDisabled
              ? "bg-white/[0.07] text-text-3 disabled:cursor-not-allowed"
              : "bg-primary hover:bg-primary-hover text-white"
          )}
        >
          {!backendReady ? (
            <>
              <Loader2 className="w-3 h-3 animate-spin" />
              <span>Starting...</span>
            </>
          ) : isAnalyzing ? (
            <>
              <Loader2 className="w-3 h-3 animate-spin" />
              <span>Analyzing</span>
            </>
          ) : isNavigating ? (
            <>
              <Loader2 className="w-3 h-3 animate-spin" />
              <span>Opening</span>
            </>
          ) : (
            <span>Find clips</span>
          )}
        </button>
      </div>

      {inputError && (
        <div
          id={errorId}
          aria-live="polite"
          className="absolute top-9 left-3 text-11 text-danger font-medium animate-in fade-in duration-100"
        >
          {inputError}
        </div>
      )}
    </div>
  );
}
