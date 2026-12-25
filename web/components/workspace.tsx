"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Search,
  Sun,
  Moon,
  Keyboard,
  Download,
  AlertCircle,
  Loader2,
  Trash2,
  MoreVertical,
  Play,
} from "lucide-react";
import { toast } from "sonner";
import { useTelemetry } from "@/hooks/use-telemetry";
import { generateQueryId } from "@/lib/telemetry";
import { Player, PlayerHandle } from "@/components/player";
import { CatchStrip } from "@/components/catch-strip";
import { ClipBar } from "@/components/clip-bar";
import { MomentsList } from "@/components/moments/MomentsList";
import { TranscriptView } from "@/components/transcript-view";
import { ExportDrawer, ExportItem } from "@/components/export-drawer";
import { ShortcutsPopover } from "@/components/shortcuts-popover";
import { ExportFormatType } from "@/components/export/ExportMenu";
import {
  buildSrt,
  buildVtt,
  buildTxt,
  getCaptionFilename,
} from "@/lib/captions/srt";
import {
  Analysis,
  Clip,
  ClipType,
  ExportLayout,
  JobView,
  RecentItem,
  Step,
} from "@/lib/types";
import {
  formatTimestamp,
  parseTimestamp,
  parseYouTubeId,
  formatRelativeTime,
} from "@/lib/time";
import { apiFetch, getApiUrl, safeJson, sendFeedbackEvent, getFeedbackProfile } from "@/lib/api";
import { cn } from "@/lib/utils";

const INITIAL_STEPS: Step[] = [
  { id: "download", label: "Downloading", status: "pending" },
  { id: "audio", label: "Extracting audio", status: "pending" },
  { id: "transcribe", label: "Transcribing", status: "pending" },
  { id: "moments", label: "Finding moments", status: "pending" },
];

export function Workspace() {
  const playerRef = useRef<PlayerHandle>(null);
  const runTokenRef = useRef(0);
  const transcriptSearchInputRef = useRef<HTMLInputElement>(null);

  // Core State
  const [url, setUrl] = useState("");
  const [phase, setPhase] = useState<"idle" | "running" | "error">("idle");
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [steps, setSteps] = useState<Step[]>(INITIAL_STEPS);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [playhead, setPlayhead] = useState(0);
  const [_isPlaying, setIsPlaying] = useState(false);
  const [loopRange, setLoopRange] = useState(true);

  // Ratio Framing & Preview: "native" | "9:16" | "1:1"
  const [ratio, setRatio] = useState<"native" | "9:16" | "1:1">("native");
  const [layout, setLayout] = useState<ExportLayout>("native");
  const [autoDelete, setAutoDelete] = useState(false);
  const [captionFormat, setCaptionFormat] = useState<"srt" | "vtt" | "txt">("srt");
  const [isExporting, setIsExporting] = useState(false);
  const [exportingFormat, setExportingFormat] = useState<ExportFormatType | null>(null);

  // Tabs & Views
  const [activeTab, setActiveTab] = useState<"transcript" | "manual" | "exports">("transcript");
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const [isLibraryOpen, setIsLibraryOpen] = useState(false);
  const [isShortcutsOpen, setIsShortcutsOpen] = useState(false);
  const [exportQueue, setExportQueue] = useState<ExportItem[]>([]);
  const [isExportDrawerOpen, setIsExportDrawerOpen] = useState(false);
  const [hoveredClipId, setHoveredClipId] = useState<string | null>(null);

  // Library & Recent Videos
  const [recentVideos, setRecentVideos] = useState<RecentItem[]>([]);
  const [homeFilter, setHomeFilter] = useState<"all" | "podcasts" | "high_virality" | "many_clips">("all");
  const [homeSearch, setHomeSearch] = useState("");
  const [menuOpenVideoId, setMenuOpenVideoId] = useState<string | null>(null);

  // Manual clip tab state
  const [manualStartInput, setManualStartInput] = useState("0:30");
  const [manualEndInput, setManualEndInput] = useState("1:15");
  const [manualRange, setManualRange] = useState<{ start: number; end: number } | null>(null);

  // Telemetry & Feedback
  const [queryId] = useState(() => generateQueryId());
  const [savedClipIds, setSavedClipIds] = useState<Set<string>>(new Set());
  const [clipRatings, setClipRatings] = useState<Record<string, 1 | -1>>({});
  const [, setLearningProfile] = useState<any>(null);
  const rangeDebounceTimerRef = useRef<NodeJS.Timeout | null>(null);
  const dwellStartRef = useRef<number>(Date.now());
  const activeClipRankRef = useRef<number>(0);
  const playStartTimeRef = useRef<number | null>(null);

  const duration = analysis?.meta.duration || 0;
  const hours = duration >= 3600;
  const clips = useMemo(() => analysis?.clips || [], [analysis?.clips]);
  const selectedClip = clips.find((c) => c.id === selectedClipId) || null;

  const telemetry = useTelemetry({
    queryId,
    videoId: analysis?.meta.id,
  });

  // Load Persisted Theme & Recent Videos
  const refreshRecentVideos = useCallback(() => {
    apiFetch("/api/recent")
      .then((res) => (res.ok ? safeJson(res) : null))
      .then((data) => {
        if (data && Array.isArray(data.recent)) {
          setRecentVideos(data.recent);
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    const savedTheme = (localStorage.getItem("catch_theme") as "dark" | "light") || "dark";
    setTheme(savedTheme);
    document.documentElement.className = savedTheme;
    refreshRecentVideos();
    getFeedbackProfile().then((profile) => {
      if (profile) setLearningProfile(profile);
    });
  }, [refreshRecentVideos]);

  const toggleTheme = () => {
    const next = theme === "dark" ? "light" : "dark";
    setTheme(next);
    localStorage.setItem("catch_theme", next);
    document.documentElement.className = next;
  };

  const handleAnalyzeRef = useRef<any>(null);
  const handleToggleSaveClipRef = useRef<any>(null);
  const handleExportRef = useRef<any>(null);
  const stepClipRef = useRef<any>(null);
  const handleUpdateClipRangeRef = useRef<any>(null);

  // Keyboard Shortcuts: Space, J, K, I, O, L, E, /, ?
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const activeTag = (document.activeElement?.tagName || "").toLowerCase();
      const isInput = activeTag === "input" || activeTag === "textarea";

      // Enter to analyze if url field focused
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        handleAnalyzeRef.current?.();
        return;
      }

      if (isInput) return;

      if (e.key === " ") {
        e.preventDefault();
        playerRef.current?.toggle();
      } else if (e.key === "Enter" && selectedClip) {
        e.preventDefault();
        playerRef.current?.seek(selectedClip.start);
        playerRef.current?.play();
      } else if (e.key.toLowerCase() === "s" && selectedClip) {
        e.preventDefault();
        handleToggleSaveClipRef.current?.(selectedClip.id, activeClipRankRef.current);
      } else if (e.key.toLowerCase() === "j") {
        e.preventDefault();
        stepClipRef.current?.(1); // J moves selection down (next)
      } else if (e.key.toLowerCase() === "k") {
        e.preventDefault();
        stepClipRef.current?.(-1); // K moves selection up (previous)
      } else if (e.key === "[") {
        e.preventDefault();
        if (selectedClip) {
          // [ extends start backward (increases clip length), or trims if Shift is held
          const delta = e.shiftKey ? 1.0 : -1.0;
          const newStart = Math.max(0, Math.min(selectedClip.end - 0.5, Math.round((selectedClip.start + delta) * 10) / 10));
          handleUpdateClipRangeRef.current?.(selectedClip.id, newStart, selectedClip.end);
          setPlayhead(newStart);
          playerRef.current?.seek(newStart);
        }
      } else if (e.key === "]") {
        e.preventDefault();
        if (selectedClip) {
          // ] extends end forward (increases clip length), or trims if Shift is held
          const delta = e.shiftKey ? -1.0 : 1.0;
          const newEnd = Math.min(duration, Math.max(selectedClip.start + 0.5, Math.round((selectedClip.end + delta) * 10) / 10));
          handleUpdateClipRangeRef.current?.(selectedClip.id, selectedClip.start, newEnd);
          setPlayhead(newEnd);
          playerRef.current?.seek(newEnd);
        }
      } else if (e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
        e.preventDefault();
        if (selectedClip) {
          // Alt+Arrows slides/repositions the entire clip window
          const span = selectedClip.end - selectedClip.start;
          const delta = e.key === "ArrowLeft" ? -1.0 : 1.0;
          let newStart = Math.round((selectedClip.start + delta) * 10) / 10;
          newStart = Math.max(0, Math.min(duration - span, newStart));
          const newEnd = Math.round((newStart + span) * 10) / 10;
          handleUpdateClipRangeRef.current?.(selectedClip.id, newStart, newEnd);
          setPlayhead(newStart);
          playerRef.current?.seek(newStart);
        }
      } else if (e.key.toLowerCase() === "i") {
        e.preventDefault();
        if (selectedClip) {
          handleUpdateClipRangeRef.current?.(selectedClip.id, playhead, selectedClip.end);
        }
      } else if (e.key.toLowerCase() === "o") {
        e.preventDefault();
        if (selectedClip) {
          handleUpdateClipRangeRef.current?.(selectedClip.id, selectedClip.start, playhead);
        }
      } else if (e.key.toLowerCase() === "l") {
        e.preventDefault();
        setLoopRange((prev) => !prev);
      } else if (e.key.toLowerCase() === "e") {
        e.preventDefault();
        if (selectedClip) {
          handleExportRef.current?.(selectedClip, "clip");
        }
      } else if (e.key === "/") {
        e.preventDefault();
        setActiveTab("transcript");
        setTimeout(() => transcriptSearchInputRef.current?.focus(), 50);
      } else if (e.key === "?") {
        e.preventDefault();
        setIsShortcutsOpen((prev) => !prev);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [selectedClipId, playhead, clips, selectedClip, duration]);

  const stepClip = (direction: number) => {
    if (!clips.length) return;
    const currentIndex = clips.findIndex((c) => c.id === selectedClipId);
    let nextIndex = currentIndex + direction;
    if (nextIndex < 0) nextIndex = clips.length - 1;
    if (nextIndex >= clips.length) nextIndex = 0;
    const nextClip = clips[nextIndex];
    setSelectedClipId(nextClip.id);
    setHoveredClipId(nextClip.id);
    playerRef.current?.seek(nextClip.start);
  };
  stepClipRef.current = stepClip;

  // Analysis Trigger & Polling
  const handleAnalyze = async (overrideUrl?: string, force = false) => {
    const targetUrl = (overrideUrl || url).trim();
    const vid = parseYouTubeId(targetUrl);
    if (!vid) {
      toast.error("Please enter a valid YouTube link");
      return;
    }

    const currentToken = ++runTokenRef.current;
    setPhase("running");
    setErrorMsg(null);
    setAnalysis(null);
    setSelectedClipId(null);
    setIsLibraryOpen(false);
    setSteps(INITIAL_STEPS.map((s) => (s.id === "download" ? { ...s, status: "running", started_at: Date.now() } : s)));

    try {
      const res = await apiFetch("/api/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: targetUrl, force }),
      });

      const body = await safeJson(res);
      if (!res.ok) throw new Error(body.detail || body.error || "Failed to start analysis");

      for (;;) {
        if (runTokenRef.current !== currentToken) return;
        const statusRes = await apiFetch(`/api/analyze?job=${body.id}`);
        const job: JobView = await safeJson(statusRes);

        if (runTokenRef.current !== currentToken) return;
        if (job.steps) setSteps(job.steps);

        if (job.done) {
          if (job.error) {
            setPhase("error");
            setErrorMsg(job.error);
            toast.error(job.error);
          } else if (job.analysis) {
            setAnalysis(job.analysis);
            setPhase("idle");
            if (job.analysis.clips.length > 0) {
              const firstClip = job.analysis.clips[0];
              setSelectedClipId(firstClip.id);
              playerRef.current?.seek(firstClip.start);
            }
            refreshRecentVideos();
            toast.success("Analysis complete! All moments ready.");
            if (job.background_scanning || (job.analysis.scan_status && !job.analysis.scan_status.complete)) {
              startBackgroundDiscoveryPoll(body.id, currentToken);
            }
          }
          return;
        }

        await new Promise((r) => setTimeout(r, 600));
      }
    } catch (err: any) {
      if (runTokenRef.current !== currentToken) return;
      setPhase("error");
      const msg = err.message || "Failed to analyze video";
      setErrorMsg(msg);
      toast.error(msg);
    }
  };

  const startBackgroundDiscoveryPoll = (jobId: string, currentToken: number) => {
    let lastClipCount = 0;
    const interval = setInterval(async () => {
      if (runTokenRef.current !== currentToken) {
        clearInterval(interval);
        return;
      }
      try {
        const res = await apiFetch(`/api/analyze?job=${jobId}`);
        if (!res.ok) return;
        const job: JobView = await safeJson(res);
        if (runTokenRef.current !== currentToken) {
          clearInterval(interval);
          return;
        }
        if (job.analysis) {
          setAnalysis((prev) => {
            if (!prev) return job.analysis || null;
            const incomingClips = job.analysis?.clips || [];
            if (incomingClips.length > lastClipCount && lastClipCount > 0) {
              toast.info(`Discovered ${incomingClips.length - lastClipCount} more moments!`, { duration: 2500 });
            }
            lastClipCount = incomingClips.length;
            return {
              ...prev,
              clips: incomingClips,
              scan_status: job.analysis?.scan_status || prev.scan_status,
            };
          });
        }
        if (!job.background_scanning || job.analysis?.scan_status?.complete) {
          clearInterval(interval);
          refreshRecentVideos();
        }
      } catch {
        /* ignore */
      }
    }, 3000);
  };
  handleAnalyzeRef.current = handleAnalyze;

  // Range Updates & Telemetry
  const handleUpdateClipRange = useCallback((clipId: string, newStart: number, newEnd: number) => {
    if (newEnd <= newStart) return;
    const s = Math.round(newStart * 10) / 10;
    const e = Math.round(newEnd * 10) / 10;
    const d = Math.round((e - s) * 10) / 10;

    const currentAnalysis = analysis;
    const existingClip = currentAnalysis?.clips.find((c) => c.id === clipId);
    const oldStart = existingClip?.start;
    const oldEnd = existingClip?.end;
    const oldDuration = existingClip?.duration;

    setAnalysis((prev) => {
      if (!prev) return null;
      return {
        ...prev,
        clips: prev.clips.map((c) =>
          c.id === clipId ? { ...c, start: s, end: e, duration: d } : c
        ),
      };
    });

    telemetry.trackTrim(
      clipId,
      activeClipRankRef.current,
      { start: oldStart ?? s, end: oldEnd ?? e },
      { start: s, end: e }
    );

    if (rangeDebounceTimerRef.current) clearTimeout(rangeDebounceTimerRef.current);
    rangeDebounceTimerRef.current = setTimeout(async () => {
      const res = await sendFeedbackEvent("clip_adjusted", {
        clipId,
        oldStart,
        oldEnd,
        oldDuration,
        newStart: s,
        newEnd: e,
        newDuration: d,
        clipType: existingClip?.type,
        clipTitle: existingClip?.title,
        hook: existingClip?.hook,
        videoId: currentAnalysis?.meta?.id,
      });
      if (res?.profile) setLearningProfile(res.profile);
    }, 700);
  }, [analysis, telemetry]);
  handleUpdateClipRangeRef.current = handleUpdateClipRange;

  const handleSelectClip = (clip: Clip, index = 0) => {
    if (selectedClipId && dwellStartRef.current) {
      const dwellMs = Date.now() - dwellStartRef.current;
      telemetry.trackDwell(selectedClipId, activeClipRankRef.current, dwellMs);
    }
    dwellStartRef.current = Date.now();
    activeClipRankRef.current = index;

    setSelectedClipId(clip.id);
    setPlayhead(clip.start);
    playerRef.current?.seek(clip.start);
    playerRef.current?.play();
    telemetry.trackPlay(clip.id, index, clip.start);

    sendFeedbackEvent("clip_previewed", {
      clipId: clip.id,
      clipType: clip.type,
      clipTitle: clip.title,
      virality_score: clip.virality_score,
      duration: clip.duration,
      videoId: analysis?.meta.id,
    }).then((res) => {
      if (res?.profile) setLearningProfile(res.profile);
    });
  };

  const handleRateClip = (clipId: string, rank: number, rating: 1 | -1) => {
    setClipRatings((prev) => {
      const next = { ...prev };
      if (next[clipId] === rating) delete next[clipId];
      else next[clipId] = rating;
      return next;
    });
    telemetry.trackRating(clipId, rank, rating);

    const targetClip = analysis?.clips.find((c) => c.id === clipId);
    sendFeedbackEvent(rating === 1 ? "thumbs_up" : "thumbs_down", {
      clipId,
      videoId: analysis?.meta.id,
      clipType: targetClip?.type,
      clipTitle: targetClip?.title,
      hook: targetClip?.hook,
      duration: targetClip?.duration,
    }).then((res) => {
      if (res?.profile) setLearningProfile(res.profile);
      if (res?.reranked_clips) {
        setAnalysis((prev) => (prev ? { ...prev, clips: res.reranked_clips } : prev));
      }
    });

    toast.success(
      rating === 1 ? "Liked moment — learned your preference" : "Disliked moment — demoting similar clips"
    );
  };

  const handleToggleSaveClip = (clipId: string, rank: number) => {
    const isSaved = !savedClipIds.has(clipId);
    setSavedClipIds((prev) => {
      const next = new Set(prev);
      if (isSaved) next.add(clipId);
      else next.delete(clipId);
      return next;
    });
    telemetry.trackSave(clipId, rank, isSaved);

    const targetClip = analysis?.clips.find((c) => c.id === clipId);
    sendFeedbackEvent(isSaved ? "save" : "unsave", {
      clipId,
      videoId: analysis?.meta.id,
      clipType: targetClip?.type,
      clipTitle: targetClip?.title,
      hook: targetClip?.hook,
      duration: targetClip?.duration,
    }).then((res) => {
      if (res?.profile) setLearningProfile(res.profile);
      if (res?.reranked_clips) {
        setAnalysis((prev) => (prev ? { ...prev, clips: res.reranked_clips } : prev));
      }
    });

    toast.success(isSaved ? "Saved bookmark" : "Removed bookmark");
  };
  handleToggleSaveClipRef.current = handleToggleSaveClip;

  // Export Trigger with consistent "Export clip" -> "Exported" vocabulary
  const handleExport = async (
    clip?: { id?: string; start?: number; end?: number; title?: string; type?: ClipType; virality_score?: number },
    format: ExportFormatType = "clip"
  ) => {
    if (!analysis) return;

    // Use CURRENT In and Out values from clip bar (including manual trims)
    const inSec = selectedClip
      ? selectedClip.start
      : (manualRange ? manualRange.start : (clip?.start ?? 0));
    const outSec = selectedClip
      ? selectedClip.end
      : (manualRange ? manualRange.end : (clip?.end ?? Math.min(duration, 30)));
    const titleStr = selectedClip?.title || clip?.title || analysis.meta.title || "Custom segment";

    const vid = analysis.meta.id;
    const exportId = Math.random().toString(36).substring(2, 9);
    const rangeStr = `${formatTimestamp(inSec, hours)} – ${formatTimestamp(outSec, hours)}`;
    const displayRatio = ratio === "native" ? "16:9" : ratio;

    const newItem: ExportItem = {
      id: exportId,
      title: titleStr,
      range: rangeStr,
      kind:
        format === "clip_audio"
          ? "Audio (MP3)"
          : format === "captions"
          ? `Captions (${captionFormat.toUpperCase()})`
          : "Video (MP4)",
      status: "encoding",
      progress: 25,
    };

    setExportQueue((prev) => [newItem, ...prev]);
    setIsExportDrawerOpen(true);
    setIsExporting(true);
    setExportingFormat(format);

    try {
      if (format === "captions") {
        // Captions generation from transcript
        let content = "";
        let ext = captionFormat;

        if (captionFormat === "vtt") {
          content = buildVtt({
            segments: analysis.segments,
            inSec,
            outSec,
            ratio: displayRatio,
          });
        } else if (captionFormat === "txt") {
          content = buildTxt({
            segments: analysis.segments,
            inSec,
            outSec,
          });
        } else {
          content = buildSrt({
            segments: analysis.segments,
            inSec,
            outSec,
            ratio: displayRatio,
          });
          ext = "srt";
        }

        const filename = getCaptionFilename({
          title: titleStr,
          ratio: displayRatio,
          inSec,
          outSec,
          format: ext,
        });

        // Trigger download with Blob
        const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);

        setExportQueue((prev) =>
          prev.map((item) =>
            item.id === exportId
              ? { ...item, status: "ready", progress: 100 }
              : item
          )
        );

        toast.success("Exported");
        setIsExporting(false);
        setExportingFormat(null);
        return;
      }

      // Video or Audio download
      const q = new URLSearchParams({
        videoId: vid,
        kind: format === "clip_audio" ? "clip_audio" : "clip",
        layout: ratio === "9:16" ? "crop" : layout,
        autoDelete: autoDelete ? "1" : "0",
        start: String(inSec),
        end: String(outSec),
      });

      const directUrl = getApiUrl(`/api/download?${q.toString()}`);

      setTimeout(() => {
        setExportQueue((prev) =>
          prev.map((item) => (item.id === exportId ? { ...item, progress: 75 } : item))
        );
      }, 700);

      setTimeout(() => {
        setExportQueue((prev) =>
          prev.map((item) =>
            item.id === exportId
              ? { ...item, status: "ready", progress: 100, downloadUrl: directUrl }
              : item
          )
        );

        // Native download trigger
        const link = document.createElement("a");
        link.href = directUrl;
        link.setAttribute("download", "");
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);

        // Toast: exact word "Exported" for all three
        toast.success("Exported");
        setIsExporting(false);
        setExportingFormat(null);
      }, 1500);

      telemetry.trackDownload(
        clip?.id || "custom_clip",
        activeClipRankRef.current,
        layout,
        format,
        { start: inSec, end: outSec, title: titleStr }
      );
    } catch (err: any) {
      setIsExporting(false);
      setExportingFormat(null);
      setExportQueue((prev) =>
        prev.map((item) =>
          item.id === exportId ? { ...item, status: "error", error: err.message } : item
        )
      );
      toast.error(`Export failed: ${err.message}`, {
        action: {
          label: "Retry",
          onClick: () => handleExport(clip, format),
        },
      });
    }
  };
  handleExportRef.current = handleExport;

  const handleRemoveVideo = async (videoId: string, videoTitle?: string) => {
    setMenuOpenVideoId(null);
    setRecentVideos((prev) => prev.filter((v) => v.id !== videoId));
    try {
      const res = await apiFetch(`/api/recent/${videoId}`, { method: "DELETE" });
      if (!res.ok) {
        await apiFetch("/api/recent/delete", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: videoId }),
        });
      }
      toast.success(videoTitle ? `Removed "${videoTitle.slice(0, 32)}..." from app` : "Video removed from app");
    } catch {
      toast.error("Failed to remove video");
      refreshRecentVideos();
    }
  };

  const filteredHomeVideos = useMemo(() => {
    let list = recentVideos;
    if (homeSearch.trim()) {
      const q = homeSearch.toLowerCase().trim();
      list = list.filter(
        (v) => v.title.toLowerCase().includes(q) || v.channel.toLowerCase().includes(q)
      );
    }
    if (homeFilter === "high_virality") {
      list = list.filter((v) => (v.top_score ?? 0) >= 9.5);
    } else if (homeFilter === "many_clips") {
      list = list.filter((v) => (v.clip_count ?? 0) >= 10);
    } else if (homeFilter === "podcasts") {
      list = list.filter(
        (v) =>
          v.title.toLowerCase().includes("podcast") ||
          v.channel.toLowerCase().includes("podcast") ||
          v.duration > 1200
      );
    }
    return list;
  }, [recentVideos, homeSearch, homeFilter]);

  return (
    <div className="flex flex-col h-screen w-screen bg-canvas text-text select-none overflow-hidden font-sans">
      {/* TOP HEADER: 48px, one row, translucent: canvas at 80% with 20px backdrop blur */}
      <header className="h-12 border-b border-hairline bg-canvas/80 backdrop-blur-[20px] px-4 flex items-center justify-between gap-4 z-40 shrink-0">
        {/* Left: Brand Wordmark (13px/600) + Ghost Text Button "Library" */}
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => {
              setIsLibraryOpen(true);
            }}
            title="catch"
            className="flex items-center gap-2 group text-left cursor-pointer"
          >
            <img
              src="/clip.png"
              alt="catch"
              className="w-5 h-5 rounded-md object-contain shrink-0 group-hover:scale-105 transition-transform"
            />
            <span className="font-semibold text-13 tracking-tight text-text-primary group-hover:text-primary transition-colors">
              catch
            </span>
          </button>

          <button
            type="button"
            onClick={() => setIsLibraryOpen((prev) => !prev)}
            className={cn(
              "text-13 font-medium transition-colors cursor-pointer px-2 py-1 rounded-md hover:bg-hover",
              isLibraryOpen
                ? "text-primary font-medium bg-hover"
                : "text-text-secondary hover:text-text-primary"
            )}
          >
            Library
          </button>
        </div>

        {/* Center: ONE rounded URL field, 32px tall, 560px max width, with the "Find clips" button INSIDE right edge */}
        <div className="flex-1 max-w-[560px] mx-auto flex items-center justify-center px-2">
          <div className="flex items-center w-full h-8 rounded-md bg-raised border border-hairline focus-within:border-primary/50 transition-colors px-1.5 pl-3 gap-1.5 shadow-xs">
            <input
              type="text"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && handleAnalyze()}
              placeholder="Paste a YouTube link..."
              className="flex-1 h-full bg-transparent text-13 text-text-primary placeholder:text-text-tertiary focus:outline-none font-sans min-w-0"
            />
            <button
              type="button"
              onClick={() => handleAnalyze()}
              disabled={phase === "running" || !url.trim()}
              className="h-6 px-2.5 bg-primary hover:bg-primary-hover disabled:opacity-40 text-white text-12 font-medium flex items-center gap-1.5 transition-colors cursor-pointer rounded shrink-0 shadow-xs"
            >
              {phase === "running" ? (
                <>
                  <Loader2 className="w-3 h-3 animate-spin" />
                  <span>Analyzing</span>
                </>
              ) : (
                <span>Find clips</span>
              )}
            </button>
          </div>
        </div>

        {/* Right: Aspect Ratio Segmented Control, Theme Toggle, Shortcuts, Exports */}
        <div className="flex items-center gap-2 shrink-0">
          {/* Ratio Segmented Control (16:9, 9:16, 1:1) with sliding thumb / raised tone */}
          {analysis && (
            <div className="flex items-center bg-canvas border border-hairline rounded-md p-0.5 text-12 font-medium tabular-nums">
              {(["native", "9:16", "1:1"] as const).map((r) => {
                const isSelected = ratio === r;
                return (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setRatio(r)}
                    className={cn(
                      "px-2 py-0.5 rounded text-12 transition-all cursor-pointer",
                      isSelected
                        ? "bg-raised text-text-primary font-medium shadow-xs"
                        : "text-text-tertiary hover:text-text-secondary"
                    )}
                  >
                    {r === "native" ? "16:9" : r}
                  </button>
                );
              })}
            </div>
          )}

          {/* Theme Toggle (28x28 ghost icon button) */}
          <button
            type="button"
            onClick={toggleTheme}
            title={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
            className="w-7 h-7 rounded-md flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-hover transition-colors cursor-pointer"
          >
            {theme === "dark" ? <Sun className="w-4 h-4" strokeWidth={1.5} /> : <Moon className="w-4 h-4" strokeWidth={1.5} />}
          </button>

          {/* Shortcuts Popover Trigger (28x28 ghost icon button) */}
          <button
            type="button"
            onClick={() => setIsShortcutsOpen(true)}
            title="Keyboard shortcuts (?)"
            className="w-7 h-7 rounded-md flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-hover transition-colors cursor-pointer"
          >
            <Keyboard className="w-4 h-4" strokeWidth={1.5} />
          </button>

          {/* Export Queue Button */}
          {exportQueue.length > 0 && (
            <button
              type="button"
              onClick={() => setIsExportDrawerOpen((prev) => !prev)}
              className="flex items-center gap-1.5 h-7 px-2.5 text-12 font-medium bg-raised border border-hairline hover:border-primary/50 text-text-primary rounded-md transition-colors cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-primary" strokeWidth={1.5} />
              <span className="tabular-nums">Exports ({exportQueue.length})</span>
            </button>
          )}
        </div>
      </header>

      {/* MAIN VIEWPORT */}
      <div className="flex-1 flex overflow-hidden relative">
        {/* VIEW A: LIBRARY (YouTube Feed) */}
        {isLibraryOpen || (!analysis && phase === "idle" && recentVideos.length > 0) ? (
          <div className="flex-1 overflow-y-auto p-6 bg-canvas text-left">
            <div className="max-w-7xl mx-auto space-y-6">
              {/* Library Bar */}
              <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 pb-2 border-b border-line">
                <div className="flex items-center gap-1.5 overflow-x-auto">
                  {(["all", "podcasts", "high_virality", "many_clips"] as const).map((f) => (
                    <button
                      key={f}
                      type="button"
                      onClick={() => setHomeFilter(f)}
                      className={cn(
                        "px-3 py-1 text-12 font-medium rounded-md border transition-colors cursor-pointer",
                        homeFilter === f
                          ? "bg-primary text-white border-primary font-semibold"
                          : "bg-panel border-line text-text-muted hover:text-text hover:bg-raised"
                      )}
                    >
                      {f === "all" ? "All videos" : f === "podcasts" ? "Podcasts" : f === "high_virality" ? "Top virality" : "10+ clips"}
                    </button>
                  ))}
                </div>

                <div className="relative w-64">
                  <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none" />
                  <input
                    type="text"
                    value={homeSearch}
                    onChange={(e) => setHomeSearch(e.target.value)}
                    placeholder="Filter library..."
                    className="w-full h-8 pl-8 pr-7 text-12 bg-panel text-text rounded-md border border-line focus:border-primary focus:outline-none placeholder:text-text-muted font-sans"
                  />
                </div>
              </div>

              {/* Videos Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-5">
                {filteredHomeVideos.map((item) => (
                  <div
                    key={item.id}
                    onClick={() => {
                      setUrl(item.url);
                      setIsLibraryOpen(false);
                      handleAnalyze(item.url);
                    }}
                    className="group flex flex-col cursor-pointer border border-line rounded-xl overflow-hidden bg-panel hover:border-primary/50 transition-colors shadow-xs"
                  >
                    <div className="relative aspect-video bg-canvas overflow-hidden">
                      <img
                        src={item.thumbnail || `https://i.ytimg.com/vi/${item.id}/hqdefault.jpg`}
                        alt={item.title}
                        className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                        loading="lazy"
                      />
                      <div className="absolute inset-0 bg-canvas/30 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                        <div className="w-10 h-10 rounded-full bg-primary text-white flex items-center justify-center shadow-lg">
                          <Play className="w-4 h-4 fill-current ml-0.5" />
                        </div>
                      </div>
                      <div className="absolute bottom-2 right-2 px-1.5 py-0.5 rounded bg-panel/90 text-text tabular-nums text-12 font-medium">
                        {formatTimestamp(item.duration, item.duration >= 3600)}
                      </div>
                    </div>

                    <div className="p-3 flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h3 className="text-13 font-semibold text-text line-clamp-2 leading-snug group-hover:text-primary transition-colors">
                          {item.title}
                        </h3>
                        <p className="text-12 text-text-muted mt-1 truncate">{item.channel}</p>
                        <div className="flex items-center gap-2 text-12 text-text-muted tabular-nums mt-1">
                          <span>{item.clip_count ?? 0} clips</span>
                          <span>•</span>
                          <span>{formatRelativeTime(item.cached_at)}</span>
                        </div>
                      </div>

                      <div className="relative shrink-0">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setMenuOpenVideoId(menuOpenVideoId === item.id ? null : item.id);
                          }}
                          className="p-1 rounded text-text-muted hover:text-text hover:bg-raised transition-colors cursor-pointer"
                        >
                          <MoreVertical className="w-4 h-4" />
                        </button>

                        {menuOpenVideoId === item.id && (
                          <div
                            onClick={(e) => e.stopPropagation()}
                            className="absolute right-0 top-7 z-50 w-44 bg-raised border border-line rounded-lg shadow-xl py-1"
                          >
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleRemoveVideo(item.id, item.title);
                              }}
                              className="w-full px-3 py-1.5 text-left text-12 text-rose-400 hover:bg-canvas flex items-center gap-2 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>Remove from app</span>
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        ) : phase === "running" ? (
          /* VIEW B: THREE REAL STAGES LOADING STATE */
          <div className="flex-1 flex flex-col items-center justify-center p-8 bg-canvas text-left">
            <div className="w-full max-w-md bg-panel border border-line rounded-xl p-6 space-y-5 shadow-lg">
              <div className="flex items-center gap-2.5 pb-3 border-b border-line">
                <img
                  src="/clip.png"
                  alt="catch"
                  className="w-5 h-5 rounded object-contain shrink-0"
                />
                <Loader2 className="w-4 h-4 text-primary animate-spin" />
                <h3 className="text-15 font-semibold text-text">Analyzing video</h3>
              </div>

              {/* Three Real Stages */}
              <div className="space-y-3.5 text-13">
                {[
                  {
                    id: "download",
                    label: "Downloading",
                    active: steps.find((s) => s.id === "download" || s.id === "audio")?.status === "running",
                    done: steps.find((s) => s.id === "download")?.status === "done",
                  },
                  {
                    id: "transcribe",
                    label: "Transcribing",
                    active: steps.find((s) => s.id === "transcribe")?.status === "running",
                    done: steps.find((s) => s.id === "transcribe")?.status === "done",
                  },
                  {
                    id: "moments",
                    label: "Finding moments",
                    active: steps.find((s) => s.id === "moments")?.status === "running",
                    done: steps.find((s) => s.id === "moments")?.status === "done",
                  },
                ].map((st) => (
                  <div key={st.id} className="flex items-center justify-between">
                    <span className={cn(st.active ? "text-primary font-semibold" : st.done ? "text-text" : "text-text-muted")}>
                      {st.label}
                    </span>
                    <span className="text-12 font-medium tabular-nums">
                      {st.active ? (
                        <span className="text-primary flex items-center gap-1.5">
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span>In progress</span>
                        </span>
                      ) : st.done ? (
                        <span className="text-emerald-400 font-semibold">Done</span>
                      ) : (
                        <span className="text-text-muted">Pending</span>
                      )}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        ) : phase === "error" ? (
          /* VIEW C: PRECISE ERROR STATE */
          <div className="flex-1 flex flex-col items-center justify-center p-8 bg-canvas text-left">
            <div className="w-full max-w-md bg-panel border border-rose-500/40 rounded-xl p-6 space-y-4 shadow-lg">
              <div className="flex items-center gap-2.5 text-rose-400">
                <AlertCircle className="w-5 h-5 shrink-0" />
                <h3 className="text-15 font-semibold">Analysis failed</h3>
              </div>
              <p className="text-13 text-text-muted leading-relaxed">
                {errorMsg || "The video could not be processed. Please verify the URL and try again."}
              </p>
              <button
                type="button"
                onClick={() => handleAnalyze()}
                className="h-8 px-4 rounded-md bg-primary hover:bg-primary-hover text-white text-12 font-semibold transition-colors cursor-pointer"
              >
                Retry
              </button>
            </div>
          </div>
        ) : !analysis ? (
          /* VIEW D: CLEAN EMPTY STATE (ONE SENTENCE + PRIMARY BUTTON) */
          <div className="flex-1 flex flex-col items-center justify-center p-8 bg-canvas text-center">
            <div className="max-w-md space-y-4 flex flex-col items-center">
              <img
                src="/clip.png"
                alt="catch logo"
                className="w-14 h-14 rounded-2xl object-contain shadow-lg mb-1 hover:scale-105 transition-transform"
              />
              <h2 className="text-22 font-semibold text-text tracking-tight">Extract viral moments</h2>
              <p className="text-13 text-text-muted leading-relaxed">
                Paste a YouTube link above or open your library to find viral clips.
              </p>
              <div className="pt-2 flex items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={() => setIsLibraryOpen(true)}
                  className="h-9 px-4 rounded-md border border-line bg-panel hover:bg-raised text-text text-13 font-medium transition-colors cursor-pointer"
                >
                  Browse library
                </button>
              </div>
            </div>
          </div>
        ) : (
          /* VIEW E: THE PURPOSE-BUILT EDITING WORKSPACE */
          <>
            {/* LEFT COLUMN: MOMENTS LIST (340PX FIXED INDEPENDENT SCROLL) */}
            <MomentsList
              videoId={analysis.meta.id}
              clips={clips}
              selectedId={selectedClipId}
              savedClipIds={savedClipIds}
              clipRatings={clipRatings}
              videoDuration={duration}
              hoveredClipId={hoveredClipId}
              isLoading={false}
              ratio={ratio === "native" ? "16:9" : ratio}
              onSelect={handleSelectClip}
              onHoverClip={setHoveredClipId}
              onRate={handleRateClip}
              onToggleSave={handleToggleSaveClip}
              onExport={handleExport}
              onRegenerate={() => handleAnalyze(undefined, true)}
              onPlayClip={(clip) => {
                playerRef.current?.seek(clip.start);
                playerRef.current?.play();
              }}
            />

            {/* RIGHT COLUMN: PLAYER + CATCH STRIP + CLIP BAR + TABS */}
            <main className="flex-1 flex flex-col bg-canvas overflow-hidden">
              {/* 1. TOP: PLAYER (16:9) + LIVE CROP PREVIEW */}
              <div className="flex-1 min-h-[300px] w-full border-b border-line bg-canvas relative flex items-center justify-center overflow-hidden">
                <Player
                  videoId={analysis.meta.id}
                  title={analysis.meta.title}
                  duration={analysis.meta.duration}
                  range={selectedClip ? { start: selectedClip.start, end: selectedClip.end } : manualRange}
                  loop={loopRange}
                  ratio={ratio}
                  onPlayhead={setPlayhead}
                  onPlaying={(playing) => {
                    setIsPlaying(playing);
                    if (playing) {
                      playStartTimeRef.current = Date.now();
                      if (selectedClip) telemetry.trackPlay(selectedClip.id, activeClipRankRef.current, playhead);
                    } else if (playStartTimeRef.current && selectedClip) {
                      const watchedSec = (Date.now() - playStartTimeRef.current) / 1000;
                      const completion = Math.min(1.0, watchedSec / Math.max(1, selectedClip.duration || 1));
                      telemetry.trackPause(selectedClip.id, activeClipRankRef.current, playhead, watchedSec, completion);
                      playStartTimeRef.current = null;
                    }
                  }}
                  onLoop={(count) => {
                    if (selectedClip) telemetry.trackLoop(selectedClip.id, activeClipRankRef.current, count, 1.0);
                  }}
                  playerRef={playerRef}
                />
              </div>

              {/* 2. MIDDLE: THE SIGNATURE CATCH STRIP (96PX FULL WIDTH ENERGY GRAPH) */}
              <CatchStrip
                clips={clips}
                duration={duration}
                playhead={playhead}
                selectedId={selectedClipId}
                hoveredClipId={hoveredClipId}
                segments={analysis.segments}
                onSelect={(id) => {
                  setSelectedClipId(id);
                  const c = clips.find((x) => x.id === id);
                  if (c) {
                    playerRef.current?.seek(c.start);
                    playerRef.current?.play();
                  }
                }}
                onHoverClip={setHoveredClipId}
                onChangeRange={handleUpdateClipRange}
                onSeek={(t) => {
                  setPlayhead(t);
                  playerRef.current?.seek(t);
                }}
                animateRise={true}
              />

              {/* 3. CLIP BAR: THE ONE UNIFIED PLACE FOR IN / OUT / NUDGE / EXPORT */}
              <ClipBar
                start={selectedClip ? selectedClip.start : manualRange ? manualRange.start : 0}
                end={selectedClip ? selectedClip.end : manualRange ? manualRange.end : Math.min(duration, 30)}
                duration={duration}
                hours={hours}
                loop={loopRange}
                ratio={ratio === "native" ? "16:9" : ratio}
                isExporting={isExporting}
                exportingFormat={exportingFormat}
                onUpdateRange={(s, e) => {
                  if (selectedClip) {
                    handleUpdateClipRange(selectedClip.id, s, e);
                  } else {
                    setManualRange({ start: s, end: e });
                  }
                  playerRef.current?.seek(s);
                }}
                onPlayClip={() => {
                  const s = selectedClip ? selectedClip.start : manualRange ? manualRange.start : 0;
                  playerRef.current?.seek(s);
                  playerRef.current?.play();
                }}
                onToggleLoop={() => setLoopRange((prev) => !prev)}
                onExport={(format) => {
                  if (selectedClip) {
                    handleExport(selectedClip, format);
                  } else if (manualRange) {
                    handleExport({ start: manualRange.start, end: manualRange.end, title: "Custom segment" }, format);
                  }
                }}
              />

              {/* 4. BOTTOM TABS: TRANSCRIPT / MANUAL CLIP / EXPORTS */}
              <div className="flex-1 flex flex-col bg-panel overflow-hidden">
                <div className="h-9 border-b border-hairline px-3 flex items-center justify-between bg-panel shrink-0">
                  {/* Left: 24px segmented tab control */}
                  <div className="h-6 bg-raised border border-hairline/60 rounded-md p-0.5 inline-flex items-center text-12 font-medium">
                    <button
                      type="button"
                      onClick={() => setActiveTab("transcript")}
                      className={cn(
                        "h-full px-2.5 rounded text-12 transition-all cursor-pointer",
                        activeTab === "transcript"
                          ? "bg-canvas text-text-primary font-medium shadow-xs"
                          : "text-text-tertiary hover:text-text-secondary"
                      )}
                    >
                      Transcript
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveTab("manual")}
                      className={cn(
                        "h-full px-2.5 rounded text-12 transition-all cursor-pointer",
                        activeTab === "manual"
                          ? "bg-canvas text-text-primary font-medium shadow-xs"
                          : "text-text-tertiary hover:text-text-secondary"
                      )}
                    >
                      Manual clip
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveTab("exports")}
                      className={cn(
                        "h-full px-2.5 rounded text-12 transition-all cursor-pointer",
                        activeTab === "exports"
                          ? "bg-canvas text-text-primary font-medium shadow-xs"
                          : "text-text-tertiary hover:text-text-secondary"
                      )}
                    >
                      Exports & settings
                    </button>
                  </div>
                </div>

                <div className="flex-1 overflow-hidden">
                  {activeTab === "transcript" && (
                    <TranscriptView
                      segments={analysis.segments}
                      playhead={playhead}
                      selectedRange={selectedClip ? { start: selectedClip.start, end: selectedClip.end } : manualRange}
                      hours={hours}
                      onSeek={(t) => {
                        setPlayhead(t);
                        playerRef.current?.seek(t);
                      }}
                      searchInputRef={transcriptSearchInputRef}
                    />
                  )}

                  {activeTab === "manual" && (
                    <div className="p-6 max-w-lg space-y-4 text-left">
                      <h3 className="text-13 font-semibold text-text">Manual timestamp cutting</h3>
                      <p className="text-12 text-text-muted">
                        Enter any start and end time (MM:SS or seconds) to preview and export.
                      </p>

                      <div className="grid grid-cols-2 gap-4">
                        <div>
                          <label className="text-12 font-medium text-text-muted block mb-1">Start</label>
                          <input
                            type="text"
                            value={manualStartInput}
                            onChange={(e) => setManualStartInput(e.target.value)}
                            className="w-full h-8 px-2.5 text-12 tabular-nums bg-canvas text-text rounded-md border border-line"
                          />
                        </div>
                        <div>
                          <label className="text-12 font-medium text-text-muted block mb-1">End</label>
                          <input
                            type="text"
                            value={manualEndInput}
                            onChange={(e) => setManualEndInput(e.target.value)}
                            className="w-full h-8 px-2.5 text-12 tabular-nums bg-canvas text-text rounded-md border border-line"
                          />
                        </div>
                      </div>

                      <div className="flex items-center gap-3 pt-2">
                        <button
                          type="button"
                          onClick={() => {
                            const s = parseTimestamp(manualStartInput);
                            const e = parseTimestamp(manualEndInput);
                            if (s === null || e === null || e <= s) {
                              toast.error("Please enter valid start and end times");
                              return;
                            }
                            setManualRange({ start: s, end: e });
                            setSelectedClipId(null);
                            playerRef.current?.seek(s);
                            playerRef.current?.play();
                          }}
                          className="h-8 px-3 rounded-md border border-line bg-panel hover:bg-raised text-12 font-medium text-text cursor-pointer"
                        >
                          Preview range
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            const s = parseTimestamp(manualStartInput);
                            const e = parseTimestamp(manualEndInput);
                            if (s === null || e === null || e <= s) {
                              toast.error("Please enter valid start and end times");
                              return;
                            }
                            handleExport({ start: s, end: e, title: "Custom segment" }, "clip");
                          }}
                          className="h-8 px-3.5 rounded-md bg-primary hover:bg-primary-hover text-white text-12 font-semibold cursor-pointer"
                        >
                          Export clip
                        </button>
                      </div>
                    </div>
                  )}

                  {activeTab === "exports" && (
                    <div className="p-6 max-w-xl space-y-5 text-left">
                      <div className="space-y-3">
                        <h3 className="text-13 font-semibold text-text">Export settings</h3>

                        <label className="flex items-center justify-between p-3 rounded-lg border border-line bg-canvas cursor-pointer">
                          <div>
                            <p className="text-13 font-medium text-text">Aspect ratio layout</p>
                            <p className="text-12 text-text-muted">Choose framing for social media export</p>
                          </div>
                          <select
                            value={layout}
                            onChange={(e) => setLayout(e.target.value as ExportLayout)}
                            className="h-8 text-12 bg-panel text-text rounded-md border border-line px-2 focus:outline-none cursor-pointer"
                          >
                            <option value="native">Original (16:9)</option>
                            <option value="crop">9:16 Vertical (Center crop)</option>
                            <option value="blur">9:16 Vertical (Blurred background)</option>
                          </select>
                        </label>

                        <label className="flex items-center justify-between p-3 rounded-lg border border-line bg-canvas cursor-pointer">
                          <div>
                            <p className="text-13 font-medium text-text">Caption format</p>
                            <p className="text-12 text-text-muted">SRT default; VTT and plain TXT alternatives</p>
                          </div>
                          <select
                            value={captionFormat}
                            onChange={(e) => setCaptionFormat(e.target.value as "srt" | "vtt" | "txt")}
                            className="h-8 text-12 bg-panel text-text rounded-md border border-line px-2 focus:outline-none cursor-pointer"
                          >
                            <option value="srt">SubRip (.srt) - Premiere, Resolve, Final Cut, CapCut</option>
                            <option value="vtt">WebVTT (.vtt) - Web players</option>
                            <option value="txt">Plain Text (.txt) - Spoken transcript</option>
                          </select>
                        </label>

                        <label className="flex items-center justify-between p-3 rounded-lg border border-line bg-canvas cursor-pointer">
                          <div>
                            <p className="text-13 font-medium text-text">Auto-delete temporary files</p>
                            <p className="text-12 text-text-muted">Free server disk space immediately after export</p>
                          </div>
                          <input
                            type="checkbox"
                            checked={autoDelete}
                            onChange={(e) => setAutoDelete(e.target.checked)}
                            className="w-4 h-4 rounded border-line text-primary focus:ring-primary"
                          />
                        </label>
                      </div>

                      <div className="pt-2 border-t border-line space-y-2">
                        <h4 className="text-13 font-semibold text-text">Full media downloads</h4>
                        <div className="flex items-center gap-3">
                          <a
                            href={getApiUrl(`/api/download?videoId=${analysis.meta.id}&kind=video`)}
                            download
                            className="h-8 px-3 rounded-md border border-line bg-panel hover:bg-raised text-12 font-medium text-text flex items-center gap-1.5 cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5" />
                            <span>Full video (MP4)</span>
                          </a>
                          <a
                            href={getApiUrl(`/api/download?videoId=${analysis.meta.id}&kind=audio`)}
                            download
                            className="h-8 px-3 rounded-md border border-line bg-panel hover:bg-raised text-12 font-medium text-text flex items-center gap-1.5 cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5" />
                            <span>Full audio (MP3)</span>
                          </a>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </main>
          </>
        )}
      </div>

      {/* EXPORT QUEUE DRAWER */}
      <ExportDrawer
        isOpen={isExportDrawerOpen}
        items={exportQueue}
        onClose={() => setIsExportDrawerOpen(false)}
        onClear={() => setExportQueue([])}
      />

      {/* KEYBOARD SHORTCUTS MODAL */}
      <ShortcutsPopover
        isOpen={isShortcutsOpen}
        onClose={() => setIsShortcutsOpen(false)}
      />
    </div>
  );
}
