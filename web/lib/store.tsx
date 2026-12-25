"use client";

import React, { createContext, useContext, useEffect, useState, useCallback, useRef } from "react";
import { Analysis, Step, RecentItem, JobView } from "@/lib/types";
import type { ExportItem } from "@/components/export-drawer";
import { apiFetch, safeJson } from "@/lib/api";
import { toast } from "sonner";
import { DiagnosticsModal } from "@/components/desktop/DiagnosticsModal";

export type ThemeMode = "system" | "light" | "dark";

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

const LOAD_TIMING_PREFIX = "catch_studio_load_timing_";

type LoadTiming = { started_at: number; ended_at: number };

function saveLoadTiming(videoId: string, timing: LoadTiming) {
  if (typeof window === "undefined" || !videoId) return;
  try {
    localStorage.setItem(`${LOAD_TIMING_PREFIX}${videoId}`, JSON.stringify(timing));
  } catch {}
}

function readLoadTiming(videoId: string): LoadTiming | null {
  if (typeof window === "undefined" || !videoId) return null;
  try {
    const raw = localStorage.getItem(`${LOAD_TIMING_PREFIX}${videoId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed.started_at === "number" &&
      typeof parsed.ended_at === "number" &&
      parsed.ended_at >= parsed.started_at
    ) {
      return { started_at: parsed.started_at, ended_at: parsed.ended_at };
    }
  } catch {}
  return null;
}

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
  isTeachSidebarOpen: boolean;
  setIsTeachSidebarOpen: (val: boolean | ((prev: boolean) => boolean)) => void;
  backendReady: boolean;
  backendMessage: string;
  isDiagnosticsOpen: boolean;
  setIsDiagnosticsOpen: (val: boolean) => void;
  activeJobs: Record<string, ActiveJob>;
  updateJobAnalysis: (videoId: string, analysis: Analysis) => void;
  startJob: (videoId: string, targetUrl: string, force?: boolean) => Promise<Analysis | null>;
  uploadLocalFile: (file: File, startedAtMs?: number) => Promise<string | null>;
  uploadLocalFiles: (files: File[], startedAtMs?: number) => Promise<string[]>;
  importLocalFolderPath: (folderPath: string, recursive?: boolean) => Promise<{ queued: number; skipped: number } | null>;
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
  const [theme, setThemeState] = useState<ThemeMode>("system");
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
  const [isTeachSidebarOpen, setIsTeachSidebarOpenState] = useState(() => {
    if (typeof window !== "undefined") {
      return localStorage.getItem("catch_teach_sidebar_open") === "true";
    }
    return false;
  });

  const setIsTeachSidebarOpen = useCallback((val: boolean | ((prev: boolean) => boolean)) => {
    setIsTeachSidebarOpenState((prev) => {
      const next = typeof val === "function" ? val(prev) : val;
      try {
        localStorage.setItem("catch_teach_sidebar_open", String(next));
      } catch {}
      return next;
    });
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
    let attempts = 0;

    const checkHealth = async () => {
      try {
        const res = await apiFetch("/api/health");
        if (res.ok) {
          const data = await safeJson(res);
          if (data && (data.ready || data.status === "ready" || data.status === "ok")) {
            if (mounted) {
              setBackendReady(true);
              setBackendMessage("Ready");
            }
            return;
          }
        }
      } catch {
        // Backend still spinning up or unreachable in static web preview
      }
      attempts += 1;
      if (mounted) {
        // Never trap web visitors on "Starting..." forever; keep UI interactive
        if (attempts >= 2) {
          setBackendReady(true);
          setBackendMessage("Ready");
        }
        delay = Math.min(delay * 1.5, 8000);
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

  // Helper to apply theme classes
  const applyTheme = useCallback((mode: ThemeMode) => {
    const isDark =
      mode === "dark" ||
      (mode === "system" &&
        typeof window !== "undefined" &&
        window.matchMedia("(prefers-color-scheme: dark)").matches);

    const actual = isDark ? "dark" : "light";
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
      (window as any).catchWindow?.setTheme?.(mode);
    }
  }, []);

  // Initialize theme, ratio, followTranscript from localStorage
  useEffect(() => {
    try {
      const savedTheme = (localStorage.getItem("catch_theme") as ThemeMode) || "system";
      setThemeState(savedTheme);
      applyTheme(savedTheme);

      const mql = window.matchMedia("(prefers-color-scheme: dark)");
      const handleMediaChange = () => {
        const curTheme = (localStorage.getItem("catch_theme") as ThemeMode) || "system";
        if (curTheme === "system") {
          applyTheme("system");
        }
      };
      mql.addEventListener("change", handleMediaChange);

      const savedRatio = localStorage.getItem("catch_ratio") as "16:9" | "9:16" | "1:1" | null;
      if (savedRatio && ["16:9", "9:16", "1:1"].includes(savedRatio)) {
        setRatioState(savedRatio);
      }

      const savedFollow = localStorage.getItem("catch_follow_transcript");
      if (savedFollow !== null) {
        setFollowTranscriptState(savedFollow === "true");
      }

      return () => {
        mql.removeEventListener("change", handleMediaChange);
      };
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
      // Cycle: system -> light -> dark -> system
      const next: ThemeMode = prev === "system" ? "light" : prev === "light" ? "dark" : "system";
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

  // Fetch recent videos
  const refreshRecentVideos = useCallback(async () => {
    try {
      setIsLoadingRecent(true);
      const res = await apiFetch("/api/recent");
      if (!res.ok) {
        console.warn(`[Library] /api/recent returned status ${res.status}`);
        // If the library cannot be retrieved or server returns an error,
        // treat as empty library so user seamlessly gets the welcome search screen
        setRecentVideos((prev) => (prev.length > 0 ? prev : []));
        setLibraryStatus("ready");
        setLibraryError(null);
        return;
      }
      const data = await safeJson(res);
      const items: RecentItem[] = data?.recent || data?.items || [];
      setRecentVideos(items);
      setLibraryStatus("ready");
      setLibraryError(null);
      try {
        localStorage.setItem("catch_has_videos", String(items.length > 0));
      } catch {
        /* ignore */
      }
    } catch (err: any) {
      console.warn("Failed to fetch recent videos", err);
      // Never block the user with a 500 error screen; treat as empty library
      setRecentVideos((prev) => (prev.length > 0 ? prev : []));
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

  // Delete recent video
  const deleteRecentVideo = useCallback(
    async (videoId: string, keepLearned: boolean = true): Promise<boolean> => {
      try {
        let res = await apiFetch(`/api/recent/${videoId}?keep_learned=${keepLearned}`, { method: "DELETE" });
        if (!res.ok) {
          // Fallback to POST /api/recent/delete if DELETE path fails
          res = await apiFetch(`/api/recent/delete`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id: videoId, keep_learned: keepLearned }),
          });
        }
        if (res.ok) {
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
          toast.success("Video and data permanently removed");
          return true;
        } else {
          toast.error("Failed to remove video");
          return false;
        }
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
        loadTiming || loadTimingsRef.current[videoId] || readLoadTiming(videoId) || undefined;
      if (effectiveTiming) {
        loadTimingsRef.current[videoId] = effectiveTiming;
        saveLoadTiming(videoId, effectiveTiming);
      }

      const mergeStepsWithLoadTiming = (incomingSteps: Step[]): Step[] => {
        const timing = loadTimingsRef.current[videoId] || readLoadTiming(videoId);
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
        const formData = new FormData();
        formData.append("file", file);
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
      const queuedIds: string[] = [];
      for (const file of valid.slice(0, 50)) {
        const vid = await uploadLocalFile(file, batchStartedAt);
        if (vid) queuedIds.push(vid);
      }
      if (queuedIds.length > 1) {
        toast.success(`Queued ${queuedIds.length} local files for clip finding`);
      }
      return queuedIds;
    },
    [uploadLocalFile]
  );

  const importLocalFolderPath = useCallback(
    async (folderPath: string, recursive = false): Promise<{ queued: number; skipped: number } | null> => {
      try {
        const res = await apiFetch("/api/upload/scan-folder", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            folderPath,
            recursive,
            ...(audienceNiche.trim() ? { audience_niche: audienceNiche.trim() } : {}),
          }),
        });
        const body = await safeJson(res);
        if (!res.ok) {
          throw new Error(body?.detail || body?.error || "Failed to import folder");
        }
        const queued: Array<{ id: string; video_id: string }> = body.queued || [];
        const skippedCount = (body.skipped || []).length;
        for (const item of queued) {
          trackLocalJob(item.id, item.video_id);
        }
        if (queued.length > 0) {
          toast.success(
            `Imported ${queued.length} video${queued.length === 1 ? "" : "s"}${
              skippedCount > 0 ? ` (${skippedCount} skipped)` : ""
            }`
          );
        } else if (skippedCount > 0) {
          toast.info(`All ${skippedCount} file${skippedCount === 1 ? "" : "s"} in folder were already analyzed or skipped.`);
        }
        refreshRecentVideos();
        return { queued: queued.length, skipped: skippedCount };
      } catch (err: any) {
        toast.error(err?.message || "Failed to import folder");
        return null;
      }
    },
    [audienceNiche, trackLocalJob, refreshRecentVideos]
  );

  const getJob = useCallback(
    (videoId: string) => {
      return activeJobs[videoId];
    },
    [activeJobs]
  );

  const updateJobAnalysis = useCallback((videoId: string, analysis: Analysis) => {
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
        isTeachSidebarOpen,
        setIsTeachSidebarOpen,
        backendReady,
        backendMessage,
        isDiagnosticsOpen,
        setIsDiagnosticsOpen,
        activeJobs,
        updateJobAnalysis,
        startJob,
        uploadLocalFile,
        uploadLocalFiles,
        importLocalFolderPath,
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
