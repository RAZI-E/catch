"use client";

import { useEffect, useState, useRef, useMemo, useCallback } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useSearchParams, useParams, useRouter } from "next/navigation";
import { Loader2, AlertCircle, Check } from "lucide-react";
import { toast } from "sonner";

import { Analysis, Clip, EditSegment } from "@/lib/types";
import { apiFetch, safeJson, sendFeedbackEvent } from "@/lib/api";
import { getLocalAnalysis, getLocalVideoBlob, saveLocalAnalysis } from "@/lib/localLibrary";
import { formatTimestamp, parseTimestamp, elapsedLabel } from "@/lib/time";
import { useTelemetry } from "@/hooks/use-telemetry";
import { generateQueryId } from "@/lib/telemetry";
import { useAppStore } from "@/lib/store";
import { useAuth } from "@/lib/auth";
import { cn } from "@/lib/utils";

import { MomentsPanel } from "@/components/studio/MomentsPanel";
import { ClipBar } from "@/components/studio/ClipBar";
import type { ExportItem } from "@/components/export-drawer";
import type { PlayerHandle } from "@/components/studio/Player";

const Player = dynamic(() => import("@/components/studio/Player").then((m) => m.Player), {
  ssr: false,
  loading: () => (
    <div className="w-full h-full flex items-center justify-center bg-canvas text-text-tertiary">
      <Loader2 className="w-6 h-6 animate-spin" />
    </div>
  ),
});

const CatchStrip = dynamic(() => import("@/components/studio/CatchStrip").then((m) => m.CatchStrip), {
  ssr: false,
  loading: () => <div className="w-full h-[72px] bg-sidebar animate-pulse" />,
});

const TranscriptPanel = dynamic(() => import("@/components/studio/TranscriptPanel").then((m) => m.TranscriptPanel), {
  ssr: false,
  loading: () => <div className="w-full h-full p-6 text-text-tertiary">Loading transcript...</div>,
});

interface StudioWorkspaceProps {
  videoId: string;
  initialClipId?: string;
}

export function StudioWorkspace({ videoId: initialVideoId, initialClipId }: StudioWorkspaceProps) {
  const params = useParams();
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathnameId = typeof window !== "undefined"
    ? window.location.pathname.replace(/^\/studio\/?/, "").replace(/\.html$/, "").trim()
    : "";
  const videoId =
    params?.videoId && params.videoId !== "preview"
      ? (params.videoId as string)
      : (initialVideoId || searchParams?.get("v") || searchParams?.get("video") || (pathnameId !== "studio" ? pathnameId : "") || "");
  const queryClipId = searchParams.get("clip") || initialClipId;

  const {
    url,
    setUrl,
    activeJobs,
    updateJobAnalysis,
    startJob,
    uploadLocalFile,
    startBackgroundPoll,
    setExportQueue,
    setIsExportQueueOpen,
  } = useAppStore();
  const { requireCreditsOrOpenPricing } = useAuth();

  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [selectedClipId, setSelectedClipId] = useState<string | null>(queryClipId || null);
  const [playhead, setPlayhead] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [loopRange, setLoopRange] = useState(true);
  const [isClipMode, setIsClipMode] = useState(true);
  const [hoveredClipId, setHoveredClipId] = useState<string | null>(null);
  const [loudnorm, setLoudnorm] = useState(false);
  const [exportQuality, setExportQuality] = useState<"source" | "1080p" | "2k" | "4k">("1080p");

  // Tabs (Transcript / Manual Clip)
  const [activeTab, setActiveTab] = useState<"clips" | "transcript" | "manual">("clips");
  const [manualStartInput, setManualStartInput] = useState("0:30");
  const [manualEndInput, setManualEndInput] = useState("1:15");
  const [manualRange, setManualRange] = useState<{ start: number; end: number } | null>(null);

  const [isExporting, setIsExporting] = useState(false);

  // Telemetry & Feedback
  const [queryId] = useState(() => generateQueryId());
  const [savedClipIds, setSavedClipIds] = useState<Set<string>>(new Set());
  const [clipRatings, setClipRatings] = useState<Record<string, 1 | -1>>({});
  const [, setLearningProfile] = useState<any>(null);
  const rangeDebounceTimerRef = useRef<NodeJS.Timeout | null>(null);
  const dwellStartRef = useRef<number>(Date.now());
  const activeClipRankRef = useRef<number>(0);
  const playStartTimeRef = useRef<number | null>(null);
  const transcriptSearchInputRef = useRef<HTMLInputElement>(null);
  const playerRef = useRef<PlayerHandle | null>(null);

  const duration = analysis?.meta.duration || 0;
  const hours = duration >= 3600;
  const clips = useMemo(() => analysis?.clips || [], [analysis?.clips]);
  const selectedClip = clips.find((c) => c.id === selectedClipId) || null;

  // Catch Studio always delivers the full contiguous clip [start, end] (no internal jump-cuts)
  const resolveClipEdl = useCallback((_clip: Clip | null): EditSegment[] | null => null, []);

  const syncClipBodyEditSegments = useCallback((clip: Clip, s: number, e: number): Clip => {
    const d = Math.round((e - s) * 10) / 10;
    return {
      ...clip,
      start: s,
      end: e,
      duration: d,
      net_duration: d,
      edit_segments: [],
      excised_spans: [],
    };
  }, []);

  const activeEditSegments = useMemo(() => resolveClipEdl(selectedClip), [selectedClip, resolveClipEdl]);

  const telemetry = useTelemetry({ queryId, videoId });
  const hasInitializedClipRef = useRef<string | null>(null);
  const telemetryRef = useRef(telemetry);
  telemetryRef.current = telemetry;
  const analysisRef = useRef(analysis);
  analysisRef.current = analysis;

  // Keep TopBar URL synced to active video
  useEffect(() => {
    const canonicalUrl = videoId.startsWith("local_")
      ? `local://${videoId}`
      : `https://www.youtube.com/watch?v=${videoId}`;
    if (url !== canonicalUrl) setUrl(canonicalUrl);
  }, [videoId, url, setUrl]);

  useEffect(() => {
    document.title = analysis?.meta.title ? `${analysis.meta.title} - Studio - catch` : "Studio - catch";
  }, [analysis?.meta.title]);

  useEffect(() => {
    return () => {
      if (rangeDebounceTimerRef.current) clearTimeout(rangeDebounceTimerRef.current);
    };
  }, []);

  const selectClipAndSyncUrl = useCallback((clipId: string | null) => {
    setSelectedClipId(clipId);
    const urlObj = new URL(window.location.href);
    if (clipId) {
      urlObj.searchParams.set("clip", clipId);
    } else {
      urlObj.searchParams.delete("clip");
    }
    window.history.replaceState({}, "", urlObj.toString());
  }, []);

  const activeJobsRef = useRef(activeJobs);
  activeJobsRef.current = activeJobs;
  const isStartingJobRef = useRef(false);

  const loadVideo = useCallback(
    async (force = false) => {
      if (force && !requireCreditsOrOpenPricing(1)) return;
      setIsLoading(true);
      setErrorMsg(null);

      const existingJob = activeJobsRef.current[videoId];
      if (existingJob?.status === "done" && existingJob.analysis && !force) {
        setAnalysis(existingJob.analysis);
        setIsLoading(false);
        return;
      }
      if (!force && existingJob?.status === "running") {
        setIsLoading(false);
        if (existingJob.jobId) {
          startBackgroundPoll(existingJob.jobId, videoId);
        }
        return;
      }

      if (!force) {
        try {
          const res = await apiFetch(`/api/analyze?video=${videoId}`);
          if (res.ok) {
            const data: any = await safeJson(res);
            const payload = data?.analysis?.clips ? data.analysis : data;
            if (payload && payload.cached !== false && payload.clips && payload.clips.length > 0) {
              saveLocalAnalysis(videoId, payload);
              setAnalysis(payload);
              setIsLoading(false);
              if (payload.scan_status && !payload.scan_status.complete) {
                startBackgroundPoll(activeJobsRef.current[videoId]?.jobId || "", videoId);
              }
              return;
            }
          }
        } catch {}

        // Fallback to user's browser-local saved clips (zero server storage needed!)
        const localSaved = getLocalAnalysis(videoId);
        if (localSaved && localSaved.clips && localSaved.clips.length > 0) {
          setAnalysis(localSaved);
          setIsLoading(false);
          return;
        }
      }

      if (isStartingJobRef.current) return;
      isStartingJobRef.current = true;
      try {
        const videoUrl = videoId.startsWith("local_")
          ? `local://${videoId}`
          : `https://www.youtube.com/watch?v=${videoId}`;
        const result = await startJob(videoId, videoUrl, force);
        if (result) {
          setAnalysis(result);
        } else if (videoId.startsWith("local_")) {
          // If the server restarted and cleared ephemeral disk, seamlessly re-upload from IndexedDB!
          const localBlob = await getLocalVideoBlob(videoId);
          if (localBlob) {
            const filename = `${(analysis?.meta?.title || videoId).replace(/[\\/:*?"<>|]/g, "_")}.mp4`;
            const file = new File([localBlob], filename, { type: localBlob.type || "video/mp4" });
            const newId = await uploadLocalFile(file);
            if (newId) {
              router.replace(`/studio?v=${encodeURIComponent(newId)}`);
              return;
            }
          }
          setErrorMsg("Local uploaded media file could not be found. Please re-upload the video from Library.");
        } else {
          setErrorMsg("We couldn't load this video. Please check the URL or try again.");
        }
      } finally {
        isStartingJobRef.current = false;
        setIsLoading(false);
      }
    },
    [videoId, startJob, startBackgroundPoll]
  );

  const loadVideoRef = useRef(loadVideo);
  loadVideoRef.current = loadVideo;
  const queryForce = searchParams.get("force") === "true";
  useEffect(() => {
    if (queryForce && typeof window !== "undefined") {
      // Strip force=true from the URL so refreshing later won't re-trigger re-analysis
      const url = new URL(window.location.href);
      url.searchParams.delete("force");
      window.history.replaceState({}, "", url.pathname + url.search + url.hash);
    }
    loadVideoRef.current(queryForce);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [videoId]);

  useEffect(() => {
    if (!analysis || !analysis.clips.length) return;
    if (hasInitializedClipRef.current === videoId) return;
    hasInitializedClipRef.current = videoId;

    if (queryClipId) {
      const match = analysis.clips.find((c) => c.id === queryClipId);
      if (match) {
        setSelectedClipId(match.id);
        playerRef.current?.seek(match.start);
        return;
      }
    }
    if (!selectedClipId) {
      const firstClip = analysis.clips[0];
      setSelectedClipId(firstClip.id);
      playerRef.current?.seek(firstClip.start);
    }
  }, [analysis, queryClipId, videoId, selectedClipId]);

  const activeJobAnalysis = activeJobs[videoId]?.analysis;
  useEffect(() => {
    if (!activeJobAnalysis) return;
    saveLocalAnalysis(videoId, activeJobAnalysis);
    setIsLoading(false);
    setErrorMsg(null);
    setAnalysis((prev) => {
      if (!prev) return activeJobAnalysis;
      const incomingClips = activeJobAnalysis.clips || [];
      const currentClips = prev.clips || [];
      if (
        incomingClips.length <= currentClips.length &&
        activeJobAnalysis.scan_status?.complete === prev.scan_status?.complete
      ) {
        return prev;
      }
      const userTrimMap = new Map<string, { start: number; end: number; duration: number }>();
      for (const c of currentClips) {
        userTrimMap.set(c.id, { start: c.start, end: c.end, duration: c.duration ?? Math.round((c.end - c.start) * 10) / 10 });
      }
      const mergedClips = incomingClips.map((inc) => {
        const userTrim = userTrimMap.get(inc.id);
        return userTrim ? { ...inc, start: userTrim.start, end: userTrim.end, duration: userTrim.duration } : inc;
      });
      return {
        ...activeJobAnalysis,
        clips: mergedClips,
        meta: activeJobAnalysis.meta || prev.meta,
        segments: activeJobAnalysis.segments?.length ? activeJobAnalysis.segments : prev.segments,
        scan_status: activeJobAnalysis.scan_status || prev.scan_status,
      };
    });
  }, [activeJobAnalysis, videoId]);

  const pendingRangePersistRef = useRef<{
    clipId: string;
    s: number;
    e: number;
    d: number;
    clip: Clip | null;
  } | null>(null);

  const flushPendingRangePersist = useCallback(async () => {
    const pending = pendingRangePersistRef.current;
    if (!pending) return;
    pendingRangePersistRef.current = null;
    if (rangeDebounceTimerRef.current) {
      clearTimeout(rangeDebounceTimerRef.current);
      rangeDebounceTimerRef.current = null;
    }
    const res = await sendFeedbackEvent("clip_adjusted", {
      clipId: pending.clipId,
      newStart: pending.s,
      newEnd: pending.e,
      newDuration: pending.d,
      clipType: pending.clip?.type,
      clipTitle: pending.clip?.title,
      hook: pending.clip?.hook,
      videoId,
    });
    if (res?.profile) setLearningProfile(res.profile);
  }, [videoId]);

  const handleUpdateClipRange = useCallback(
    (clipId: string, newStart: number, newEnd: number) => {
      if (newEnd <= newStart) return;
      const s = Math.round(newStart * 10) / 10;
      const e = Math.round(newEnd * 10) / 10;
      const d = Math.round((e - s) * 10) / 10;

      const prevAnalysis = analysisRef.current;
      const updatedClip = prevAnalysis?.clips.find((c) => c.id === clipId) || null;
      const patchedClip = updatedClip ? syncClipBodyEditSegments(updatedClip, s, e) : null;

      if (prevAnalysis) {
        const nextAnalysis: Analysis = {
          ...prevAnalysis,
          clips: prevAnalysis.clips.map((c) => (c.id === clipId ? syncClipBodyEditSegments(c, s, e) : c)),
        };
        analysisRef.current = nextAnalysis;
        setAnalysis(nextAnalysis);
        // Immediately sync into Zustand store so edits never get lost on navigation
        updateJobAnalysis(videoId, nextAnalysis);
      } else {
        setAnalysis((prev) => {
          if (!prev) return null;
          return {
            ...prev,
            clips: prev.clips.map((c) => (c.id === clipId ? syncClipBodyEditSegments(c, s, e) : c)),
          };
        });
      }

      pendingRangePersistRef.current = { clipId, s, e, d, clip: patchedClip };
      if (rangeDebounceTimerRef.current) clearTimeout(rangeDebounceTimerRef.current);
      rangeDebounceTimerRef.current = setTimeout(() => {
        const existingClip = (analysisRef.current?.clips || []).find((c) => c.id === clipId);
        telemetryRef.current.trackTrim(
          clipId,
          activeClipRankRef.current,
          { start: existingClip?.start ?? s, end: existingClip?.end ?? e },
          { start: s, end: e }
        );
        void flushPendingRangePersist();
      }, 500);
    },
    [videoId, updateJobAnalysis, syncClipBodyEditSegments, flushPendingRangePersist]
  );

  const handleSelectClip = (clip: Clip, index = 0) => {
    if (selectedClipId && dwellStartRef.current) {
      telemetry.trackDwell(selectedClipId, activeClipRankRef.current, Date.now() - dwellStartRef.current);
    }
    dwellStartRef.current = Date.now();
    activeClipRankRef.current = index;
    selectClipAndSyncUrl(clip.id);
    setManualRange(null);
    setPlayhead(clip.start);
    playerRef.current?.seek(clip.start);
    playerRef.current?.play();
  };

  const handleRateClip = async (clipId: string, index: number, rating: 1 | -1) => {
    const existing = clipRatings[clipId];
    const newRating = existing === rating ? undefined : rating;
    setClipRatings((prev) => {
      const next = { ...prev };
      if (newRating) next[clipId] = newRating;
      else delete next[clipId];
      return next;
    });
    const c = clips.find((x) => x.id === clipId);
    if (newRating) telemetry.trackRating(clipId, index, newRating);

    const res = await sendFeedbackEvent(
      newRating === 1 ? "thumbs_up" : newRating === -1 ? "thumbs_down" : "clip_unrated",
      {
        clipId,
        clipType: c?.type,
        clipTitle: c?.title,
        hook: c?.hook,
        viralityScore: c?.virality_score,
        duration: c?.duration,
        videoId: analysis?.meta.id,
      }
    );
    if (res?.profile) setLearningProfile(res.profile);
    if (res?.reranked_clips) {
      setAnalysis((p) => (p ? { ...p, clips: res.reranked_clips } : p));
    }
  };

  const handleToggleSaveClip = (clipId: string, index: number) => {
    const isSaved = !savedClipIds.has(clipId);
    setSavedClipIds((prev) => {
      const next = new Set(prev);
      if (isSaved) next.add(clipId);
      else next.delete(clipId);
      return next;
    });
    telemetry.trackSave(clipId, index, isSaved);
    if (isSaved) {
      toast.success("Saved to your clips");
      const c = clips.find((x) => x.id === clipId);
      sendFeedbackEvent("save", {
        clipId,
        clipType: c?.type,
        clipTitle: c?.title,
        hook: c?.hook,
        viralityScore: c?.virality_score,
        duration: c?.duration,
        videoId: analysis?.meta.id || videoId,
      })
        .then((res) => {
          if (res?.profile) setLearningProfile(res.profile);
          if (res?.reranked_clips) setAnalysis((p) => (p ? { ...p, clips: res.reranked_clips } : p));
        })
        .catch(() => {});
    }
  };

  // Clean native 16:9 export (pushes into global TopBar Exports queue)
  const handleExport16x9 = useCallback(
    async (
      clip: { start: number; end: number; title: string; id?: string },
      qualityOverride?: "source" | "1080p" | "2k" | "4k"
    ) => {
      const q = qualityOverride || exportQuality;
      const targetClipObj = clips.find((c) => c.id === clip.id) || (selectedClip?.id === clip.id ? selectedClip : null);
      const currentIn = targetClipObj ? targetClipObj.start : clip.start;
      const currentOut = targetClipObj ? targetClipObj.end : clip.end;
      const qLabel = q === "2k" ? "2K" : q === "4k" ? "4K" : q === "1080p" ? "1080p" : "Normal";

      const exportId = `export_${Date.now()}`;
      const newItem: ExportItem = {
        id: exportId,
        title: clip.title,
        range: `${formatTimestamp(currentIn, hours)} – ${formatTimestamp(currentOut, hours)}`,
        kind: `${qLabel} MP4${loudnorm ? " • -14 LUFS" : ""}`,
        status: "encoding",
        progress: 30,
      };

      setExportQueue((prev) => [newItem, ...prev]);
      setIsExportQueueOpen(true);
      setIsExporting(true);

      const pollInterval = setInterval(() => {
        setExportQueue((prev) =>
          prev.map((item) =>
            item.id === exportId && item.status === "encoding"
              ? { ...item, progress: Math.min(92, (item.progress || 0) + 14) }
              : item
          )
        );
      }, 350);

      const clipEdl = targetClipObj ? resolveClipEdl(targetClipObj) : null;
      const clipRank = clips.findIndex((c) => c.id === clip.id);
      const resolvedRank = clipRank >= 0 ? clipRank : activeClipRankRef.current;
      const clipDuration = Math.round((currentOut - currentIn) * 10) / 10;

      try {
        const requestExport = () =>
          apiFetch("/api/download", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              videoId,
              kind: "clip",
              title: clip.title,
              resolution: q,
              start: currentIn,
              end: currentOut,
              layout: "native",
              burnCaptions: false,
              burnHeadline: false,
              loudnorm,
              autoDelete: true,
            }),
          });

        let res = await requestExport();
        // If the server only received lightweight audio for fast clip finding (or restarted),
        // seamlessly attach the full source video from IndexedDB so the export has FULL VIDEO + AUDIO!
        if (res.status === 404 && videoId.startsWith("local_")) {
          const localBlob = await getLocalVideoBlob(videoId);
          if (localBlob && localBlob.type.startsWith("video/")) {
            toast.info("Preparing full-resolution video for export…");
            const safeSrcName = `${(analysis?.meta?.title || videoId).replace(/[\\/:*?"<>|]/g, "_")}.mp4`;
            const fd = new FormData();
            fd.append("file", new File([localBlob], safeSrcName, { type: localBlob.type || "video/mp4" }));
            const attachRes = await apiFetch(`/api/media/attach?video_id=${encodeURIComponent(videoId)}`, {
              method: "POST",
              body: fd,
            });
            if (attachRes.ok) {
              res = await requestExport();
            }
          }
        }
        if (!res.ok) {
          const errData = await safeJson(res).catch(() => ({}));
          throw new Error(errData?.detail || `Export failed (HTTP ${res.status})`);
        }
        const blob = await res.blob();
        const blobUrl = URL.createObjectURL(blob);
        const a = document.createElement("a");
        const safeClipName = (clip.title || "clip").replace(/[^a-zA-Z0-9 _-]/g, "").trim().replace(/\s+/g, "_").slice(0, 80) || "clip";
        a.href = blobUrl;
        a.download = `${safeClipName}-${qLabel}.mp4`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(blobUrl), 10_000);

        if (clip.id) {
          telemetry.trackDownload(clip.id, resolvedRank, "native", "clip", {
            start: currentIn,
            end: currentOut,
            duration: clipDuration,
            title: clip.title,
          });
        }
        sendFeedbackEvent(selectedClip ? "clip_downloaded" : "manual_clip_created", {
          clipId: clip.id || `manual_${Math.round(currentIn)}_${Math.round(currentOut)}`,
          clipTitle: clip.title,
          clipType: targetClipObj?.type || selectedClip?.type || "insight",
          hook: targetClipObj?.hook || selectedClip?.hook || "",
          duration: clipDuration,
          start: currentIn,
          end: currentOut,
          layout: "native",
          kind: "clip",
          videoId,
        })
          .then((r) => {
            if (r?.profile) setLearningProfile(r.profile);
          })
          .catch(() => {});

        clearInterval(pollInterval);
        setExportQueue((prev) =>
          prev.map((item) =>
            item.id === exportId ? { ...item, status: "ready", progress: 100, downloadUrl: blobUrl } : item
          )
        );
        toast.success("Exported 16:9 MP4");
      } catch (err: any) {
        clearInterval(pollInterval);
        setExportQueue((prev) =>
          prev.map((item) =>
            item.id === exportId ? { ...item, status: "error", error: err?.message || "Export failed" } : item
          )
        );
        toast.error(err?.message || "16:9 export failed");
      } finally {
        setIsExporting(false);
      }
    },
    [clips, selectedClip, hours, loudnorm, exportQuality, resolveClipEdl, videoId, telemetry, setExportQueue, setIsExportQueueOpen]
  );

  const handleBatchExport16x9 = useCallback(
    async (batchClips: Clip[]) => {
      if (!batchClips.length || isExporting) return;
      setIsExportQueueOpen(true);
      setIsExporting(true);

      const batchItems = batchClips.map((c, i) => ({ clip: c, exportId: `batch_${Date.now()}_${i}` }));
      setExportQueue((prev) => [
        ...batchItems.map(({ clip: c, exportId }) => ({
          id: exportId,
          title: c.title,
          range: `${formatTimestamp(c.start, hours)} – ${formatTimestamp(c.end, hours)}`,
          kind: "Batch 16:9 Native MP4",
          status: "queued" as const,
          progress: 0,
        })),
        ...prev,
      ]);

      let succeeded = 0;
      for (const item of batchItems) {
        const c = item.clip;
        setExportQueue((prev) =>
          prev.map((q) => (q.id === item.exportId ? { ...q, status: "encoding", progress: 35 } : q))
        );
        try {
          const res = await apiFetch("/api/download", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              videoId,
              kind: "clip",
              title: c.title,
              resolution: exportQuality,
              start: c.start,
              end: c.end,
              layout: "native",
              burnCaptions: false,
              burnHeadline: false,
              loudnorm,
              autoDelete: true,
            }),
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const blob = await res.blob();
          const blobUrl = URL.createObjectURL(blob);
          const a = document.createElement("a");
          const safeBatchName = (c.title || "clip").replace(/[^a-zA-Z0-9 _-]/g, "").trim().replace(/\s+/g, "_").slice(0, 80) || "clip";
          const qLabel = exportQuality === "2k" ? "2K" : exportQuality === "4k" ? "4K" : exportQuality;
          a.href = blobUrl;
          a.download = `${safeBatchName}-${qLabel}.mp4`;
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          setTimeout(() => URL.revokeObjectURL(blobUrl), 10_000);

          setExportQueue((prev) =>
            prev.map((q) => (q.id === item.exportId ? { ...q, status: "ready", progress: 100, downloadUrl: blobUrl } : q))
          );
          succeeded++;
        } catch (err: any) {
          setExportQueue((prev) =>
            prev.map((q) => (q.id === item.exportId ? { ...q, status: "error", error: err?.message || "Failed" } : q))
          );
        }
      }
      setIsExporting(false);
      if (succeeded > 0) toast.success(`Exported ${succeeded} of ${batchItems.length} 16:9 clips`);
      else toast.error("Batch export failed");
    },
    [isExporting, setIsExportQueueOpen, setExportQueue, hours, videoId, resolveClipEdl, loudnorm, exportQuality]
  );

  const stepClip = useCallback(
    (direction: number) => {
      if (!clips.length) return;
      const currentIndex = clips.findIndex((c) => c.id === selectedClipId);
      let nextIndex = currentIndex + direction;
      if (nextIndex < 0) nextIndex = clips.length - 1;
      if (nextIndex >= clips.length) nextIndex = 0;
      const nextClip = clips[nextIndex];
      selectClipAndSyncUrl(nextClip.id);
      setHoveredClipId(nextClip.id);
      playerRef.current?.seek(nextClip.start);
    },
    [clips, selectedClipId, selectClipAndSyncUrl]
  );

  // Allow TopBar Exports menu to trigger quality-selected export of the active clip
  useEffect(() => {
    const onTopBarExport = (e: Event) => {
      const q = (e as CustomEvent<{ quality?: "source" | "1080p" | "2k" | "4k" }>).detail?.quality;
      if (selectedClip) {
        void handleExport16x9(selectedClip, q);
      } else if (manualRange) {
        void handleExport16x9({ start: manualRange.start, end: manualRange.end, title: "Custom segment" }, q);
      }
    };
    window.addEventListener("catch-studio:export", onTopBarExport);
    return () => window.removeEventListener("catch-studio:export", onTopBarExport);
  }, [selectedClip, manualRange, handleExport16x9]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const activeTag = (document.activeElement?.tagName || "").toLowerCase();
      if (activeTag === "input" || activeTag === "textarea") return;

      if (e.key === " ") {
        e.preventDefault();
        playerRef.current?.toggle();
      } else if (e.key.toLowerCase() === "i" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        const t = Math.round(playhead * 10) / 10;
        const insideAnyClip = clips.some((c) => t > c.start + 0.1 && t < c.end - 0.1);
        if (insideAnyClip) {
          toast.info("Move the playhead outside existing clips to mark a new custom clip.");
          return;
        }
        const nextEnd =
          manualRange && manualRange.end > t + 0.5
            ? manualRange.end
            : Math.min(duration || t + 30, t + 30);
        selectClipAndSyncUrl(null);
        setManualRange({ start: t, end: nextEnd });
        setManualStartInput(formatTimestamp(t, hours));
        setManualEndInput(formatTimestamp(nextEnd, hours));
        setActiveTab("manual");
        toast.success(`In set at ${formatTimestamp(t, hours)} — press O to set Out`);
      } else if (e.key.toLowerCase() === "o" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        const t = Math.round(playhead * 10) / 10;
        const insideAnyClip = clips.some((c) => t > c.start + 0.1 && t < c.end - 0.1);
        if (insideAnyClip) {
          toast.info("Move the playhead outside existing clips to mark a new custom clip.");
          return;
        }
        const nextStart =
          manualRange && manualRange.start < t - 0.5
            ? manualRange.start
            : Math.max(0, t - 30);
        if (t <= nextStart + 0.5) {
          toast.error("Out point must be after In point.");
          return;
        }
        selectClipAndSyncUrl(null);
        setManualRange({ start: nextStart, end: t });
        setManualStartInput(formatTimestamp(nextStart, hours));
        setManualEndInput(formatTimestamp(t, hours));
        setActiveTab("manual");
        toast.success(`Custom clip ready (${formatTimestamp(nextStart, hours)} – ${formatTimestamp(t, hours)})`);
      } else if (e.key.toLowerCase() === "j") {
        e.preventDefault();
        stepClip(1);
      } else if (e.key.toLowerCase() === "k") {
        e.preventDefault();
        stepClip(-1);
      } else if (e.key === "[") {
        e.preventDefault();
        if (selectedClip) {
          const delta = e.shiftKey ? 1.0 : -1.0;
          const newStart = Math.max(0, Math.min(selectedClip.end - 0.5, Math.round((selectedClip.start + delta) * 10) / 10));
          handleUpdateClipRange(selectedClip.id, newStart, selectedClip.end);
          setPlayhead(newStart);
          playerRef.current?.seek(newStart);
        }
      } else if (e.key === "]") {
        e.preventDefault();
        if (selectedClip) {
          const delta = e.shiftKey ? -1.0 : 1.0;
          const newEnd = Math.min(duration, Math.max(selectedClip.start + 0.5, Math.round((selectedClip.end + delta) * 10) / 10));
          handleUpdateClipRange(selectedClip.id, selectedClip.start, newEnd);
          setPlayhead(newEnd);
          playerRef.current?.seek(newEnd);
        }
      } else if (e.key.toLowerCase() === "l") {
        e.preventDefault();
        setLoopRange((prev) => !prev);
      } else if (e.key.toLowerCase() === "e") {
        e.preventDefault();
        if (selectedClip) void handleExport16x9(selectedClip);
      } else if (e.key === "/") {
        e.preventDefault();
        setActiveTab("transcript");
        setTimeout(() => transcriptSearchInputRef.current?.focus(), 50);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [playhead, selectedClip, duration, handleExport16x9, handleUpdateClipRange, stepClip]);

  const activeJob = activeJobs[videoId];
  const isRunning = activeJob?.status === "running";

  if (isLoading || isRunning) {
    const steps = activeJob?.steps || [
      { id: "download", label: "Loading", status: "running" },
      { id: "transcribe", label: "Transcribing audio", status: "pending" },
      { id: "moments", label: "Finding viral moments", status: "pending" },
    ];
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-8 bg-canvas text-left">
        <div className="w-full max-w-md bg-panel border border-line rounded-xl p-6 space-y-5 shadow-lg animate-in fade-in duration-150">
          <div className="flex items-center gap-2.5 pb-3 border-b border-line">
            <img src="/clip.png" alt="catch" className="w-5 h-5 rounded object-contain shrink-0" />
            <Loader2 className="w-4 h-4 text-primary animate-spin" />
            <h3 className="text-15 font-semibold text-text">Analyzing video</h3>
          </div>
          <div className="space-y-3.5 text-13">
            {steps.map((step) => {
              const isRunningStep = step.status === "running";
              const isDone = step.status === "done";
              return (
                <div key={step.id} className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <div
                      className={cn(
                        "w-5 h-5 rounded-full flex items-center justify-center text-11",
                        isDone
                          ? "bg-primary text-white"
                          : isRunningStep
                          ? "bg-primary/20 text-primary border border-primary/50"
                          : "bg-raised text-text-muted border border-line"
                      )}
                    >
                      {isDone ? <Check className="w-3 h-3 stroke-[2.5]" /> : isRunningStep ? <Loader2 className="w-3 h-3 animate-spin" /> : null}
                    </div>
                    <span className={cn("font-medium", isRunningStep ? "text-text font-semibold" : isDone ? "text-text-muted" : "text-text-muted/60")}>
                      {step.label}
                    </span>
                  </div>
                  {step.started_at && (
                    <span className="text-11 text-text-muted tabular-nums">
                      {elapsedLabel(step.started_at, step.ended_at)}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    );
  }

  if (!analysis) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-8 bg-canvas text-center select-none">
        <div className="max-w-md space-y-4 flex flex-col items-center">
          <div className="w-12 h-12 rounded-full bg-rose-500/10 text-rose-500 flex items-center justify-center">
            <AlertCircle className="w-6 h-6" />
          </div>
          <h2 className="text-18 font-semibold text-text">We couldn't load this video</h2>
          <p className="text-13 text-text-muted leading-relaxed">
            {(() => {
              const raw = String(activeJob?.error || errorMsg || "");
              const isYtBlock = /403|bot|sign in|confirm you|drm|forbidden|blocked|http_403/i.test(raw);
              if (isYtBlock) {
                return "YouTube is blocking us from getting this video. Try downloading it and uploading the file instead.";
              }
              return raw || "The video could not be processed. Please verify the URL or try uploading the video file directly.";
            })()}
          </p>
          <div className="flex items-center gap-3 pt-2">
            <Link href="/" className="h-8 px-4 rounded-md border border-line bg-panel hover:bg-raised text-text text-12 font-medium flex items-center transition-colors cursor-pointer">
              Back to library
            </Link>
            <button type="button" onClick={() => loadVideo(true)} className="h-8 px-4 rounded-md bg-primary hover:bg-primary-hover text-white text-12 font-semibold transition-colors cursor-pointer">
              Try again
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col lg:flex-row overflow-hidden relative min-h-0">
      {/* LEFT RAIL (Desktop lg+): MOMENTS DISCOVERY LIST (~340px) */}
      <div className="hidden lg:flex h-full shrink-0">
        <MomentsPanel
          videoId={analysis.meta.id}
          clips={clips}
          selectedId={selectedClipId}
          savedClipIds={savedClipIds}
          clipRatings={clipRatings}
          videoDuration={duration}
          hoveredClipId={hoveredClipId}
          isLoading={false}
          onSelect={handleSelectClip}
          onHoverClip={setHoveredClipId}
          onRate={handleRateClip}
          onToggleSave={handleToggleSaveClip}
          onExport16x9={(clip) => void handleExport16x9(clip)}
          onBatchExport={(batchClips) => void handleBatchExport16x9(batchClips)}
          onRegenerate={() => loadVideo(true)}
          onPlayClip={(clip) => {
            selectClipAndSyncUrl(clip.id);
            setIsClipMode(true);
            const edl = resolveClipEdl(clip);
            playerRef.current?.seek(edl && edl.length > 0 ? edl[0].start : clip.start);
            playerRef.current?.play();
          }}
        />
      </div>

      {/* MAIN WORKSPACE: CLEAN 16:9 NATIVE PLAYER + TIMELINE + CLIPS / TRANSCRIPT */}
      <main className="flex-1 flex flex-col bg-canvas overflow-hidden min-w-0 min-h-0">
        {/* TOP: Full-width clean 16:9 native Player */}
        <div className="flex-none aspect-video max-h-[38vh] lg:aspect-auto lg:max-h-none lg:flex-1 lg:min-h-[280px] w-full border-b border-line bg-black lg:bg-canvas relative flex items-center justify-center overflow-hidden">
          <Player
            videoId={analysis.meta?.id || videoId}
            title={analysis.meta.title}
            duration={analysis.meta.duration}
            range={isClipMode && selectedClip ? { start: selectedClip.start, end: selectedClip.end } : (isClipMode && manualRange ? manualRange : null)}
            editSegments={isClipMode ? activeEditSegments : null}
            loop={loopRange}
            ratio="native"
            layout="native"
            showCropControls={false}
            showSafeZone={false}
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

        {/* MIDDLE: CatchStrip Heatmap Timeline */}
        <CatchStrip
          clips={clips}
          duration={duration}
          playhead={playhead}
          isPlaying={isPlaying}
          selectedId={selectedClipId}
          hoveredClipId={hoveredClipId}
          segments={analysis.segments}
          isClipMode={isClipMode}
          onSelect={(id) => {
            selectClipAndSyncUrl(id);
            const c = clips.find((x) => x.id === id);
            if (c) {
              playerRef.current?.pause();
              const edl = resolveClipEdl(c);
              const firstStart = edl && edl.length > 0 ? edl[0].start : c.start;
              playerRef.current?.seek(firstStart);
              setPlayhead(firstStart);
              setIsClipMode(true);
            }
          }}
          onHoverClip={setHoveredClipId}
          onChangeRange={handleUpdateClipRange}
          onSeek={(t) => {
            setPlayhead(t);
            playerRef.current?.seek(t);
            if (selectedClip && (t < selectedClip.start || t > selectedClip.end)) {
              setIsClipMode(false);
            }
          }}
          onScrubStart={() => playerRef.current?.setScrubbing(true)}
          onScrubEnd={() => playerRef.current?.setScrubbing(false)}
          onPlay={() => playerRef.current?.play()}
          onStartClipPlayback={(id, fromTime) => {
            selectClipAndSyncUrl(id);
            setIsClipMode(true);
            playerRef.current?.seek(fromTime);
            playerRef.current?.play();
          }}
          onSetClipMode={setIsClipMode}
          animateRise={false}
        />

        {/* CLIP BAR: Compact In/Out/Duration + Context Controls + Export 16:9 */}
        <ClipBar
          start={selectedClip ? selectedClip.start : manualRange ? manualRange.start : 0}
          end={selectedClip ? selectedClip.end : manualRange ? manualRange.end : Math.min(duration, 30)}
          coreStart={selectedClip?.core_start}
          coreEnd={selectedClip?.core_end}
          duration={duration}
          hours={hours}
          loop={loopRange}
          loudnorm={loudnorm}
          exportQuality={exportQuality}
          onChangeExportQuality={setExportQuality}
          isExporting={isExporting}
          onUpdateRange={(s, e) => {
            if (selectedClip) handleUpdateClipRange(selectedClip.id, s, e);
            else setManualRange({ start: s, end: e });
            playerRef.current?.seek(s);
          }}
          onPlayClip={() => {
            const firstStart =
              activeEditSegments && activeEditSegments.length > 0
                ? activeEditSegments[0].start
                : selectedClip
                ? selectedClip.start
                : manualRange
                ? manualRange.start
                : 0;
            setIsClipMode(true);
            playerRef.current?.seek(firstStart);
            playerRef.current?.play();
          }}
          onToggleLoop={() => setLoopRange((prev) => !prev)}
          onToggleLoudnorm={() => setLoudnorm((prev) => !prev)}
          onExport16x9={(quality) => {
            if (selectedClip) {
              void handleExport16x9(selectedClip, quality);
            } else if (manualRange) {
              void handleExport16x9({ start: manualRange.start, end: manualRange.end, title: "Custom segment" }, quality);
            }
          }}
        />

        {/* BOTTOM TABS: Mobile shows Clips / Transcript / Manual; Desktop shows Transcript / Manual */}
        <div className="flex-1 flex flex-col bg-panel overflow-hidden min-h-0">
          <div className="h-10 lg:h-9 border-b border-line px-3 flex items-center justify-between bg-panel shrink-0">
            <div className="h-7 lg:h-6 bg-recessed rounded-md p-0.5 inline-flex items-center text-12 font-medium w-full lg:w-auto">
              <button
                type="button"
                onClick={() => setActiveTab("clips")}
                className={cn(
                  "lg:hidden flex-1 h-full px-3 rounded text-12 transition-all cursor-pointer whitespace-nowrap",
                  activeTab === "clips" ? "bg-card text-text font-semibold shadow-card" : "text-text-3 hover:text-text-2"
                )}
              >
                Clips ({clips.length})
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("transcript")}
                className={cn(
                  "flex-1 lg:flex-none h-full px-3 lg:px-2.5 rounded text-12 transition-all cursor-pointer whitespace-nowrap",
                  activeTab === "transcript"
                    ? "bg-card text-text font-semibold shadow-card"
                    : activeTab === "clips"
                    ? "text-text-3 hover:text-text-2 lg:bg-card lg:text-text lg:font-medium lg:shadow-card"
                    : "text-text-3 hover:text-text-2"
                )}
              >
                Transcript
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("manual")}
                className={cn(
                  "flex-1 lg:flex-none h-full px-3 lg:px-2.5 rounded text-12 transition-all cursor-pointer whitespace-nowrap",
                  activeTab === "manual" ? "bg-card text-text font-semibold shadow-card" : "text-text-3 hover:text-text-2"
                )}
              >
                Manual
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-hidden min-h-0">
            {activeTab === "clips" && (
              <div className="lg:hidden h-full w-full overflow-hidden">
                <MomentsPanel
                  videoId={analysis.meta.id}
                  clips={clips}
                  selectedId={selectedClipId}
                  savedClipIds={savedClipIds}
                  clipRatings={clipRatings}
                  videoDuration={duration}
                  hoveredClipId={hoveredClipId}
                  isLoading={false}
                  onSelect={(clip, idx) => {
                    handleSelectClip(clip, idx);
                    setIsClipMode(true);
                    const edl = resolveClipEdl(clip);
                    playerRef.current?.seek(edl && edl.length > 0 ? edl[0].start : clip.start);
                  }}
                  onHoverClip={setHoveredClipId}
                  onRate={handleRateClip}
                  onToggleSave={handleToggleSaveClip}
                  onExport16x9={(clip) => void handleExport16x9(clip)}
                  onBatchExport={(batchClips) => void handleBatchExport16x9(batchClips)}
                  onRegenerate={() => loadVideo(true)}
                  onPlayClip={(clip) => {
                    selectClipAndSyncUrl(clip.id);
                    setIsClipMode(true);
                    const edl = resolveClipEdl(clip);
                    playerRef.current?.seek(edl && edl.length > 0 ? edl[0].start : clip.start);
                    playerRef.current?.play();
                  }}
                />
              </div>
            )}

            {(activeTab === "transcript" || activeTab === "clips") && (
              <div className={cn("h-full w-full", activeTab === "clips" && "hidden lg:block")}>
                <TranscriptPanel
                  segments={analysis.segments}
                  playhead={playhead}
                  selectedRange={selectedClip ? { start: selectedClip.start, end: selectedClip.end } : manualRange}
                  hours={hours}
                  onSeek={(t) => {
                    setPlayhead(t);
                    playerRef.current?.seek(t);
                  }}
                  onUpdateRange={(s, e) => {
                    if (selectedClip) handleUpdateClipRange(selectedClip.id, s, e);
                    else setManualRange({ start: s, end: e });
                  }}
                  searchInputRef={transcriptSearchInputRef}
                />
              </div>
            )}

            {activeTab === "manual" && (
              <div className="p-6 max-w-lg space-y-4 text-left">
                <h3 className="text-13 font-semibold text-text">Manual timestamp cutting</h3>
                <p className="text-12 text-text-muted">
                  Enter any start and end time (MM:SS or seconds) to preview and export cleanly in 16:9.
                </p>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="text-12 font-medium text-text-2 block mb-1">Start</label>
                    <input
                      type="text"
                      value={manualStartInput}
                      onChange={(e) => setManualStartInput(e.target.value)}
                      className="w-full h-8 px-2.5 text-12 tabular-nums bg-recessed text-text rounded-lg border-0 focus:bg-card focus:outline-none focus:ring-2 focus:ring-primary/55"
                    />
                  </div>
                  <div>
                    <label className="text-12 font-medium text-text-2 block mb-1">End</label>
                    <input
                      type="text"
                      value={manualEndInput}
                      onChange={(e) => setManualEndInput(e.target.value)}
                      className="w-full h-8 px-2.5 text-12 tabular-nums bg-recessed text-text rounded-lg border-0 focus:bg-card focus:outline-none focus:ring-2 focus:ring-primary/55"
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
                      selectClipAndSyncUrl(null);
                      playerRef.current?.seek(s);
                      playerRef.current?.play();
                    }}
                    className="h-8 px-3 rounded-lg border border-line bg-card hover:bg-card-hover text-12 font-medium text-text cursor-pointer transition-colors shadow-card"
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
                      void handleExport16x9({ start: s, end: e, title: "Custom segment" });
                    }}
                    className="h-8 px-3.5 rounded-lg bg-primary hover:bg-primary-hover text-white text-12 font-semibold cursor-pointer transition-colors shadow-xs"
                  >
                    Export 16:9
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
