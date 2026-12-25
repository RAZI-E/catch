"use client";

import React, { createContext, useContext, useEffect, useState, useCallback, useRef } from "react";
import { Analysis, Step, RecentItem, JobView } from "@/lib/types";
import type { ExportItem } from "@/components/export-drawer";
import { apiFetch, safeJson } from "@/lib/api";
import {
  deleteLocalVideo,
  getLocalLoadTiming,
  listLocalRecent,
  saveLocalAnalysis,
  saveLocalLoadTiming,
  saveLocalVideoBlob,
  type LoadTiming,
} from "@/lib/localLibrary";
import { captureLocalVideoThumb } from "@/lib/thumbnails";
import { extractAudioForFastUpload } from "@/lib/audioExtract";
import { toast } from "sonner";
import { DiagnosticsModal } from "@/components/desktop/DiagnosticsModal";

export type ThemeMode = "light" | "dark";

export interface ActiveJob {
  jobId: string;
  videoId: string;
  url: string;
  status: "running" | "done" | "error" | "interrupted";
  steps: Step[];
  analysis?: Analysis | null;
  error?: string | null;
  startedAt: number;
}

const INITIAL_STEPS: Step[] = [
  { id: "download", label: "Loading", status: "pending" },
  { id: "audio", label: "Extracting audio", status: "pending" },
  { id: "transcribe", label: "Transcribing", status: "pending" },
  { id: "moments", label: "Finding moments", status: "pending" },
];

interface AppContextType {
  url: string;
  setUrl: (val: string) => void;
  audienceNiche: string;
  setAudienceNiche: (val: string) => void;
  theme: ThemeMode;
  resolvedTheme: "dark" | "light";
  setTheme: (val: ThemeMode) => void;
  toggleTheme: () => void;
  ratio: "16:9" | "9:16" | "1:1";
  setRatio: (val: "16:9" | "9:16" | "1:1") => void;
  followTranscript: boolean;
  setFollowTranscript: (val: boolean) => void;
  isShortcutsOpen: boolean;
  setIsShortcutsOpen: (val: boolean) => void;
  backendReady: boolean;
  backendMessage: string;
  isDiagnosticsOpen: boolean;
  setIsDiagnosticsOpen: (val: boolean) => void;
  activeJobs: Record<string, ActiveJob>;
  updateJobAnalysis: (videoId: string, analysis: Analysis) => void;
  startJob: (videoId: string, targetUrl: string, force?: boolean) => Promise<Analysis | null>;
  uploadLocalFile: (file: File, startedAtMs?: number) => Promise<string | null>;
  uploadLocalFiles: (files: File[], startedAtMs?: number) => Promise<string[]>;
  startBackgroundPoll: (jobId: string, videoId: string) => void;
  getJob: (videoId: string) => ActiveJob | undefined;
  recentVideos: RecentItem[];
  isLoadingRecent: boolean;
  libraryStatus: "loading" | "ready" | "error";
  libraryError: string | null;
    refreshRecentVideos: () => Promise<void>;
  deleteRecentVideo: (videoId: string, keepLearned?: boolean) => Promise<boolean>;
  exportQueue: ExportItem[];
  setExportQueue: React.Dispatch<React.SetStateAction<ExportItem[]>>;
  isExportQueueOpen: boolean;
  setIsExportQueueOpen: React.Dispatch<React.SetStateAction<boolean>>;
  clearExportQueue: () => void;
  deleteExportItem: (item: ExportItem) => Promise<void>;
}

const AppContext = createContext<AppContextType | null>(null);

export function AppStoreProvider({ children }: { children: React.ReactNode }) {
  // 1. Top bar URL field & target audience/niche
  const [url, setUrl] = useState("");
  const [audienceNiche, setAudienceNicheState] = useState(() => {
    if (typeof window !== "undefined") {
      return localStorage.getItem("catch_audience_niche") || "";
    }
    return "";
  });

  const setAudienceNiche = useCallback((val: string) => {
    setAudienceNicheState(val);
    try {
      localStorage.setItem("catch_audience_niche", val);
    } catch {}
  }, []);

  // 2. UI Preferences (persisted in localStorage)
  const [theme, setThemeState] = useState<ThemeMode>("dark");
  const [resolvedTheme, setResolvedTheme] = useState<"dark" | "light">("dark");
  const [ratio, setRatioState] = useState<"16:9" | "9:16" | "1:1">("16:9");
  const [followTranscript, setFollowTranscriptState] = useState(true);
  const [isShortcutsOpen, setIsShortcutsOpen] = useState(false);
  const [exportQueue, setExportQueue] = useState<ExportItem[]>([]);
  const [isExportQueueOpen, setIsExportQueueOpen] = useState(false);

  const clearExportQueue = useCallback(() => {
    setExportQueue([]);
  }, []);

  const deleteExportItem = useCallback(async (item: ExportItem) => {
    try {
      if (typeof window !== "undefined" && (window as any).catchDesktop?.trashItem && item.downloadUrl) {
        try {
          await (window as any).catchDesktop.trashItem(item.downloadUrl);
        } catch {}
      }
      const res = await apiFetch(`/api/exports/${item.id}`, { method: "DELETE" });
      if (!res.ok && res.status === 409) {
        toast.error("File is open in another app. Please close it and retry.");
        return;
      }
      setExportQueue((prev) => prev.filter((x) => x.id !== item.id));
      toast.success("Export deleted and moved to Trash");
    } catch {
      toast.error("Failed to delete export");
    }
  }, []);

  // 3. Backend health readiness gating
  const [backendReady, setBackendReady] = useState(false);
  const [backendMessage, setBackendMessage] = useState("Starting Catch...");
  const [isDiagnosticsOpen, setIsDiagnosticsOpen] = useState(false);
  const abortControllersRef = useRef<Record<string, AbortController>>({});
  const requestIdsRef = useRef<Record<string, number>>({});
  const loadTimingsRef = useRef<Record<string, LoadTiming>>({});

  useEffect(() => {
    let mounted = true;
    let delay = 500;

    const checkHealth = async () => {
      try {
        const res = await apiFetch("/api/health");
        if (res.ok) {
          const data = await safeJson(res);
          if (data && data.ready) {
            if (mounted) {
              setBackendReady(true);
              setBackendMessage("Ready");
            }
            return;
          }
        }
      } catch {
        // Backend still spinning up
      }
      if (mounted) {
        delay = Math.min(delay * 1.5, 4000);
        setTimeout(checkHealth, delay);
      }
    };

    checkHealth();
    return () => {
      mounted = false;
    };
  }, []);

  // Global shortcut: Ctrl+Shift+D for hidden diagnostics view
  useEffect(() => {
    const handleGlobalKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "d") {
        e.preventDefault();
        setIsDiagnosticsOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", handleGlobalKey);
    return () => window.removeEventListener("keydown", handleGlobalKey);
  }, []);

  // 4. Global active jobs map (videoId -> ActiveJob)
  const [activeJobs, setActiveJobs] = useState<Record<string, ActiveJob>>({});
  const activeJobsRef = useRef(activeJobs);
  activeJobsRef.current = activeJobs;

  // 5. Library recent videos & status
  const [recentVideos, setRecentVideos] = useState<RecentItem[]>([]);
  const [isLoadingRecent, setIsLoadingRecent] = useState(false);
  const [libraryStatus, setLibraryStatus] = useState<"loading" | "ready" | "error">("loading");
  const [libraryError, setLibraryError] = useState<string | null>(null);

  // Helper to apply theme classes (dark / light only; dark default)
  const applyTheme = useCallback((mode: ThemeMode) => {
    const isDark = mode !== "light";
    const actual: "dark" | "light" = isDark ? "dark" : "light";
    setResolvedTheme(actual);

    if (typeof document !== "undefined") {
      if (isDark) {
        document.documentElement.classList.add("dark");
        document.documentElement.style.colorScheme = "dark";
      } else {
        document.documentElement.classList.remove("dark");
        document.documentElement.style.colorScheme = "light";
      }
    }

    if (typeof window !== "undefined") {
      (window as any).catchWindow?.setTheme?.(actual);
    }
  }, []);

  // Initialize theme, ratio, followTranscript from localStorage
  useEffect(() => {
    try {
      const rawTheme = localStorage.getItem("catch_theme");
      const savedTheme: ThemeMode = rawTheme === "light" ? "light" : "dark";
      setThemeState(savedTheme);
      applyTheme(savedTheme);

      const savedRatio = localStorage.getItem("catch_ratio") as "16:9" | "9:16" | "1:1" | null;
      if (savedRatio && ["16:9", "9:16", "1:1"].includes(savedRatio)) {
        setRatioState(savedRatio);
      }

      const savedFollow = localStorage.getItem("catch_follow_transcript");
      if (savedFollow !== null) {
        setFollowTranscriptState(savedFollow === "true");
      }
    } catch {
      // LocalStorage access fallback
    }
  }, [applyTheme]);

  useEffect(() => {
    if (!backendReady) return;
    apiFetch("/api/settings")
      .then((res) => (res.ok ? safeJson(res) : null))
      .then((data) => {
        if (data && typeof data.audience_niche === "string") {
          setAudienceNicheState((prev) => prev || data.audience_niche);
        }
      })
      .catch(() => {});
  }, [backendReady]);

  const setTheme = useCallback((newTheme: ThemeMode) => {
    setThemeState(newTheme);
    try {
      localStorage.setItem("catch_theme", newTheme);
    } catch {}
    applyTheme(newTheme);
  }, [applyTheme]);

  const toggleTheme = useCallback(() => {
    setThemeState((prev) => {
      const next: ThemeMode = prev === "light" ? "dark" : "light";
      try {
        localStorage.setItem("catch_theme", next);
      } catch {}
      applyTheme(next);
      return next;
    });
  }, [applyTheme]);

  const setRatio = useCallback((newRatio: "16:9" | "9:16" | "1:1") => {
    setRatioState(newRatio);
    try {
      localStorage.setItem("catch_ratio", newRatio);
    } catch {
      /* ignore */
    }
  }, []);

  const setFollowTranscript = useCallback((val: boolean) => {
    setFollowTranscriptState(val);
    try {
      localStorage.setItem("catch_follow_transcript", String(val));
    } catch {
      /* ignore */
    }
  }, []);

  // Fetch recent videos (merged with user's browser-local saved library)
  const refreshRecentVideos = useCallback(async () => {
    const localItems = listLocalRecent();
    try {
      setIsLoadingRecent(true);
      const res = await apiFetch("/api/recent");
      const serverData = res.ok ? await safeJson(res) : null;
      const serverItems: RecentItem[] = serverData?.recent || serverData?.items || [];
      const mergedMap = new Map<string, RecentItem>();
      for (const item of localItems) mergedMap.set(item.id, item);
      for (const item of serverItems) mergedMap.set(item.id, item);
      const items = Array.from(mergedMap.values()).sort(
        (a, b) => Number((b as any).cached_at || 0) - Number((a as any).cached_at || 0)
      );
      setRecentVideos(items);
      setLibraryStatus("ready");
      setLibraryError(null);
      try {
        localStorage.setItem("catch_has_videos", String(items.length > 0));
      } catch {
        /* ignore */
      }
    } catch (err: any) {
      console.warn("Failed to fetch recent videos; showing local library", err);
      setRecentVideos(localItems);
      setLibraryStatus("ready");
      setLibraryError(null);
    } finally {
      setIsLoadingRecent(false);
    }
  }, []);

  // Load initial videos on mount
  useEffect(() => {
    refreshRecentVideos();
  }, [refreshRecentVideos]);

  // Delete recent video (wipes from BOTH localStorage/IndexedDB AND server)
  const deleteRecentVideo = useCallback(
    async (videoId: string, keepLearned: boolean = true): Promise<boolean> => {
      try {
        await deleteLocalVideo(videoId);
        let serverOk = true;
        try {
          let res = await apiFetch(`/api/recent/${videoId}?keep_learned=${keepLearned}`, { method: "DELETE" });
          if (!res.ok) {
            res = await apiFetch(`/api/recent/delete`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ video_id: videoId, id: videoId, keep_learned: keepLearned }),
            });
          }
          serverOk = res.ok;
        } catch {
          serverOk = false;
        }
        setRecentVideos((prev) => {
          const next = prev.filter((v) => v.id !== videoId);
          try {
            localStorage.setItem("catch_has_videos", String(next.length > 0));
          } catch {
            /* ignore */
          }
          return next;
        });
        if (typeof window !== "undefined") {
          window.dispatchEvent(new CustomEvent("catch:video-deleted", { detail: { videoId } }));
        }
        toast.success(serverOk ? "Video removed from your device and library" : "Video removed from your device");
        return true;
      } catch {
        toast.error("Failed to remove video");
        return false;
      }
    },
    []
  );

  // Background discovery poller for newly discovered clips
  const startBackgroundPoll = useCallback(
    (jobId: string, videoId: string) => {
      let lastClipCount = 0;
      const interval = setInterval(async () => {
        try {
          let jobAnalysis: Analysis | null = null;
          let isComplete = false;

          if (jobId) {
            const res = await apiFetch(`/api/analyze?job=${jobId}`);
            if (res.ok) {
              const job: JobView = await safeJson(res);
              jobAnalysis = job.analysis || null;
              isComplete = !job.background_scanning && (job.analysis?.scan_status?.complete ?? true);
            }
          }

          if (!jobAnalysis) {
            const res = await apiFetch(`/api/analyze?video=${videoId}`);
            if (res.ok) {
              const data = await safeJson(res);
              if (data && data.cached !== false && data.clips && data.clips.length > 0) {
                jobAnalysis = data;
                isComplete = jobAnalysis?.scan_status?.complete ?? true;
              }
            }
          }

          if (jobAnalysis) {
            const currentCount = jobAnalysis.clips.length;
            if (currentCount > lastClipCount && lastClipCount > 0) {
              toast.info(`Found ${currentCount - lastClipCount} more moments! (${currentCount} total)`);
            }
            lastClipCount = currentCount;

            setActiveJobs((prev) => {
              const existing = prev[videoId] || {
                jobId,
                videoId,
                url: `https://www.youtube.com/watch?v=${videoId}`,
                status: "done" as const,
                steps: [],
                analysis: null,
                startedAt: Date.now(),
              };
              return {
                ...prev,
                [videoId]: {
                  ...existing,
                  analysis: jobAnalysis,
                },
              };
            });
          }

          if (isComplete) {
            clearInterval(interval);
            refreshRecentVideos();
          }
        } catch {
          clearInterval(interval);
        }
      }, 2000);
    },
    [refreshRecentVideos]
  );

  // Global analysis job runner
  const startJob = useCallback(
    async (videoId: string, targetUrl: string, force = false): Promise<Analysis | null> => {
      // Abort previous running request for this video if any
      if (abortControllersRef.current[videoId]) {
        abortControllersRef.current[videoId].abort();
      }
      const controller = new AbortController();
      abortControllersRef.current[videoId] = controller;
      const currentRequestId = (requestIdsRef.current[videoId] || 0) + 1;
      requestIdsRef.current[videoId] = currentRequestId;

      // Initialize job in global state
      const initialSteps = INITIAL_STEPS.map((s) =>
        s.id === "download" ? { ...s, status: "running" as const, started_at: Date.now() } : s
      );

      const existingAnalysis = activeJobsRef.current[videoId]?.analysis || null;

      setActiveJobs((prev) => ({
        ...prev,
        [videoId]: {
          jobId: "",
          videoId,
          url: targetUrl,
          status: "running",
          steps: initialSteps,
          analysis: existingAnalysis,
          error: null,
          startedAt: Date.now(),
        },
      }));

      try {
        const res = await apiFetch("/api/analyze", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            url: targetUrl,
            force,
            ...(audienceNiche.trim() ? { audience_niche: audienceNiche.trim() } : {}),
          }),
          signal: controller.signal,
        });

        const body = await safeJson(res);
        if (requestIdsRef.current[videoId] !== currentRequestId) return null;
        if (!res.ok) throw new Error(body.detail || body.error || "Failed to start analysis");

        const jobId = body.id;
        setActiveJobs((prev) => ({
          ...prev,
          [videoId]: {
            ...prev[videoId],
            jobId,
          },
        }));
        // Update Library immediately so the video is visible in history
        refreshRecentVideos();

        // Poll until done
        for (;;) {
          if (requestIdsRef.current[videoId] !== currentRequestId) return null;
          const statusRes = await apiFetch(`/api/analyze?job=${jobId}`, {
            signal: controller.signal,
          });
          const job: JobView = await safeJson(statusRes);
          if (requestIdsRef.current[videoId] !== currentRequestId) return null;

          setActiveJobs((prev) => {
            if (!prev[videoId]) return prev;
            return {
              ...prev,
              [videoId]: {
                ...prev[videoId],
                steps: job.steps || prev[videoId].steps,
              },
            };
          });

          if (job.done) {
            if (job.error) {
              const isRateLimit = job.error.includes("429") || job.error.toLowerCase().includes("rate limit") || job.error.includes("busy");
              const isKeyInvalid = job.error.toLowerCase().includes("invalid_api_key") || job.error.includes("401");
              const errDisplay = isRateLimit
                ? "Groq is busy, retrying in 30s"
                : isKeyInvalid
                ? "Groq API key is invalid or expired. Check Settings."
                : job.error;

              const preservedAnalysis = job.analysis || existingAnalysis || null;
              const hasPreservedClips = !!(preservedAnalysis?.clips && preservedAnalysis.clips.length > 0);

              setActiveJobs((prev) => ({
                ...prev,
                [videoId]: {
                  ...prev[videoId],
                  status: "error",
                  error: errDisplay,
                  analysis: preservedAnalysis,
                },
              }));

              if (hasPreservedClips) {
                toast.warning("We couldn't generate new clips. Your previous clips are kept.", {
                  action: {
                    label: "Retry",
                    onClick: () => startJob(videoId, targetUrl, true),
                  },
                });
              } else {
                toast.error(errDisplay);
              }
              return preservedAnalysis;
            } else if (job.analysis) {
              setActiveJobs((prev) => ({
                ...prev,
                [videoId]: {
                  ...prev[videoId],
                  status: "done",
                  analysis: job.analysis,
                },
              }));
              if (typeof window !== "undefined") {
                const durSec = Number(job.analysis.meta?.duration || 60);
                const mins = Math.max(1, Math.ceil(durSec / 60));
                window.dispatchEvent(
                  new CustomEvent("catch:credits-used", { detail: { minutes: mins, videoId, isReanalyze: force } })
                );
              }
              refreshRecentVideos();
              toast.success("Analysis complete! All moments ready.");

              if (job.background_scanning || (job.analysis.scan_status && !job.analysis.scan_status.complete)) {
                startBackgroundPoll(jobId, videoId);
              }
              return job.analysis;
            }
            return null;
          }

          await new Promise((r) => setTimeout(r, 600));
        }
      } catch (err: any) {
        if (err.name === "AbortError" || requestIdsRef.current[videoId] !== currentRequestId) {
          return null;
        }
        const msg = err.message || "Failed to analyze video";
        const isNetworkOrOffline =
          msg.includes("fetch") ||
          msg.includes("Network") ||
          msg.includes("Failed to fetch") ||
          msg.includes("offline") ||
          msg.includes("502") ||
          msg.includes("503") ||
          msg.includes("504");

        const status = isNetworkOrOffline ? "interrupted" : "error";
        const userMsg = isNetworkOrOffline
          ? "Network offline: host is unreachable. Check connection and click Retry."
          : msg;

        const preservedAnalysis = existingAnalysis || null;
        const hasPreservedClips = !!(preservedAnalysis?.clips && preservedAnalysis.clips.length > 0);

        setActiveJobs((prev) => ({
          ...prev,
          [videoId]: {
            ...prev[videoId],
            status,
            error: userMsg,
            analysis: preservedAnalysis,
          },
        }));

        if (hasPreservedClips) {
          toast.warning("We couldn't generate new clips. Your previous clips are kept.", {
            action: {
              label: "Retry",
              onClick: () => startJob(videoId, targetUrl, true),
            },
          });
        } else {
          toast.error(userMsg);
        }
        return preservedAnalysis;
      }
    },
    [refreshRecentVideos, startBackgroundPoll]
  );

  const trackLocalJob = useCallback(
    (jobId: string, videoId: string, loadTiming?: LoadTiming) => {
      const effectiveTiming =
        loadTiming || loadTimingsRef.current[videoId] || getLocalLoadTiming(videoId) || undefined;
      if (effectiveTiming) {
        loadTimingsRef.current[videoId] = effectiveTiming;
        saveLocalLoadTiming(videoId, effectiveTiming);
      }

      const mergeStepsWithLoadTiming = (incomingSteps: Step[]): Step[] => {
        const timing = loadTimingsRef.current[videoId] || getLocalLoadTiming(videoId);
        return incomingSteps.map((s) => {
          if (s.id === "download") {
            return {
              ...s,
              label: "Loading",
              status: "done" as const,
              started_at: timing?.started_at ?? s.started_at,
              ended_at: timing?.ended_at ?? s.ended_at,
            };
          }
          return s;
        });
      };

      const now = Date.now();
      const initialSteps = INITIAL_STEPS.map((s) =>
        s.id === "download"
          ? {
              ...s,
              label: "Loading",
              status: "done" as const,
              started_at: effectiveTiming?.started_at ?? now,
              ended_at: effectiveTiming?.ended_at ?? now,
            }
          : s.id === "audio"
          ? { ...s, status: "running" as const, started_at: now }
          : s
      );

      setActiveJobs((prev) => ({
        ...prev,
        [videoId]: {
          jobId,
          videoId,
          url: `local://${videoId}`,
          status: "running",
          steps: initialSteps,
          analysis: null,
          error: null,
          startedAt: effectiveTiming?.started_at ?? now,
        },
      }));

      refreshRecentVideos();

      void (async () => {
        for (;;) {
          try {
            const statusRes = await apiFetch(`/api/analyze?job=${jobId}`);
            const job: JobView = await safeJson(statusRes);
            setActiveJobs((prev) => {
              if (!prev[videoId]) return prev;
              return {
                ...prev,
                [videoId]: {
                  ...prev[videoId],
                  steps: mergeStepsWithLoadTiming(job.steps || prev[videoId].steps),
                },
              };
            });
            if (job.done) {
              if (job.error) {
                setActiveJobs((prev) => ({
                  ...prev,
                  [videoId]: { ...prev[videoId], status: "error", error: job.error },
                }));
                toast.error(job.error);
              } else if (job.analysis) {
                setActiveJobs((prev) => ({
                  ...prev,
                  [videoId]: { ...prev[videoId], status: "done", analysis: job.analysis },
                }));
                if (typeof window !== "undefined") {
                  const durSec = Number(job.analysis.meta?.duration || 60);
                  const mins = Math.max(1, Math.ceil(durSec / 60));
                  window.dispatchEvent(
                    new CustomEvent("catch:credits-used", { detail: { minutes: mins, videoId } })
                  );
                }
                refreshRecentVideos();
                toast.success(`Moments ready for ${job.analysis.meta?.title || "video"}!`);
                if (job.background_scanning || (job.analysis.scan_status && !job.analysis.scan_status.complete)) {
                  startBackgroundPoll(jobId, videoId);
                }
              }
              return;
            }
          } catch {
            return;
          }
          await new Promise((r) => setTimeout(r, 800));
        }
      })();
    },
    [refreshRecentVideos, startBackgroundPoll]
  );

  const uploadLocalFile = useCallback(
    async (file: File, startedAtMs?: number): Promise<string | null> => {
      const uploadStartedAt = startedAtMs ?? Date.now();
      try {
        // Extract lightweight mono audio in the browser for 10x–50x faster clip-finding upload!
        // The FULL original video stays in IndexedDB for preview, thumbnails & full MP4 exports.
        const extracted = await extractAudioForFastUpload(file);
        const origTitle = file.name.replace(/\.[^/.]+$/, "") || file.name;

        const formData = new FormData();
        formData.append("file", extracted.file);
        formData.append("title", origTitle);
        if (extracted.durationSec > 0) {
          formData.append("duration", String(Math.round(extracted.durationSec * 10) / 10));
        }
        if (audienceNiche.trim()) {
          formData.append("audience_niche", audienceNiche.trim());
        }
        const res = await apiFetch(`/api/upload`, {
          method: "POST",
          body: formData,
        });
        const body = await safeJson(res);
        if (!res.ok) {
          const rawErr = body?.detail ?? body?.error ?? "Failed to upload local file";
          const errMsg =
            typeof rawErr === "string"
              ? rawErr
              : Array.isArray(rawErr)
              ? rawErr.map((x: any) => x?.msg || JSON.stringify(x)).join(", ")
              : JSON.stringify(rawErr);
          throw new Error(errMsg);
        }
        const uploadEndedAt = Date.now();
        const jobId: string = body.id;
        const videoId: string = body.video_id;
        // Persist the actual uploaded video file strictly in the user's browser (IndexedDB)
        void saveLocalVideoBlob(videoId, file);
        // Grab a real frame right away so the Library card always has a thumbnail
        void captureLocalVideoThumb(videoId, 2, file);
        trackLocalJob(jobId, videoId, { started_at: uploadStartedAt, ended_at: uploadEndedAt });
        return videoId;
      } catch (err: any) {
        toast.error(err?.message || "Failed to upload file");
        return null;
      }
    },
    [audienceNiche, trackLocalJob]
  );

  const uploadLocalFiles = useCallback(
    async (files: File[], startedAtMs?: number): Promise<string[]> => {
      const batchStartedAt = startedAtMs ?? Date.now();
      const supportedExt = /\.(mp4|mov|mkv|webm|m4v|mp3|wav|m4a|aac|ogg|flac)$/i;
      const valid = files.filter((f) => supportedExt.test(f.name) && f.size >= 100);
      if (valid.length === 0) {
        toast.error("No supported video or audio files found (.mp4, .mov, .mkv, .webm, .mp3, .wav).");
        return [];
      }
      const batch = valid.slice(0, 50);
      const queuedIds: string[] = [];
      const concurrency = 3;
      for (let i = 0; i < batch.length; i += concurrency) {
        const chunk = batch.slice(i, i + concurrency);
        const results = await Promise.allSettled(
          chunk.map((file) => uploadLocalFile(file, batchStartedAt))
        );
        for (const r of results) {
          if (r.status === "fulfilled" && r.value) queuedIds.push(r.value);
        }
      }
      if (queuedIds.length > 1) {
        toast.success(`Queued ${queuedIds.length} videos for parallel clip finding`);
      }
      return queuedIds;
    },
    [uploadLocalFile]
  );

  const getJob = useCallback(
    (videoId: string) => {
      return activeJobs[videoId];
    },
    [activeJobs]
  );

  const updateJobAnalysis = useCallback((videoId: string, analysis: Analysis) => {
    saveLocalAnalysis(videoId, analysis);
    setActiveJobs((prev) => {
      if (!prev[videoId]) return prev;
      return {
        ...prev,
        [videoId]: {
          ...prev[videoId],
          analysis,
        },
      };
    });
  }, []);

  return (
    <AppContext.Provider
      value={{
        url,
        setUrl,
        audienceNiche,
        setAudienceNiche,
        theme,
        resolvedTheme,
        setTheme,
        toggleTheme,
        ratio,
        setRatio,
        followTranscript,
        setFollowTranscript,
        isShortcutsOpen,
        setIsShortcutsOpen,
        backendReady,
        backendMessage,
        isDiagnosticsOpen,
        setIsDiagnosticsOpen,
        activeJobs,
        updateJobAnalysis,
        startJob,
        uploadLocalFile,
        uploadLocalFiles,
        startBackgroundPoll,
        getJob,
        recentVideos,
        isLoadingRecent,
        libraryStatus,
        libraryError,
        refreshRecentVideos,
        deleteRecentVideo,
        exportQueue,
        setExportQueue,
        isExportQueueOpen,
        setIsExportQueueOpen,
        clearExportQueue,
        deleteExportItem,
      }}
    >
      {children}
      <DiagnosticsModal
        isOpen={isDiagnosticsOpen}
        onClose={() => setIsDiagnosticsOpen(false)}
      />
    </AppContext.Provider>
  );
}

export function useAppStore() {
  const ctx = useContext(AppContext);
  if (!ctx) {
    throw new Error("useAppStore must be used within an AppStoreProvider");
  }
  return ctx;
}
