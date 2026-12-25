"use client";

import { useEffect, useState, useRef, useMemo, useCallback } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useSearchParams, useParams, useRouter } from "next/navigation";
import { Loader2, AlertCircle, Check } from "lucide-react";
import { toast } from "sonner";

import { Analysis, Clip, EditSegment } from "@/lib/types";
import { apiFetch, safeJson, sendFeedbackEvent } from "@/lib/api";
import { formatTimestamp, parseTimestamp, elapsedLabel } from "@/lib/time";
import { useTelemetry } from "@/hooks/use-telemetry";
import { generateQueryId } from "@/lib/telemetry";
import { useAppStore } from "@/lib/store";
import { cn } from "@/lib/utils";

import { MomentsPanel } from "@/components/studio/MomentsPanel";
import { ClipBar } from "@/components/studio/ClipBar";
import type { ExportItem } from "@/components/export-drawer";
import { TeachCatchPanel } from "@/components/studio/TeachCatchPanel";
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
    startBackgroundPoll,
    isTeachSidebarOpen,
    setIsTeachSidebarOpen,
    setExportQueue,
    setIsExportQueueOpen,
  } = useAppStore();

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

  // Tabs (Transcript / Manual Clip only — framing & captions live in /captions)
  const [activeTab, setActiveTab] = useState<"transcript" | "manual">("transcript");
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

  const resolveClipEdl = useCallback((clip: Clip | null): EditSegment[] | null => {
    if (!clip) return null;
    const hookEnabled = clip.stitched_hook_enabled !== false;
    const baseHookSegs = hookEnabled ? (clip.edit_segments || []).filter((s) => s.role === "hook") : [];
    const activeCuts = (clip.excised_spans || []).filter((sp) => !sp.disabled);
    if (activeCuts.length === 0) {
      return baseHookSegs.length > 0
        ? [...baseHookSegs, { start: clip.start, end: clip.end, role: "body" }]
        : null;
    }
    const sortedCuts = [...activeCuts].sort((a, b) => a.start - b.start);
    const bodySegs: EditSegment[] = [];
    let cursor = clip.start;
    for (const cut of sortedCuts) {
      if (cut.end <= clip.start || cut.start >= clip.end) continue;
      if (cut.start > cursor + 0.4) {
        bodySegs.push({ start: cursor, end: cut.start, role: "body", cut_reason: cut.reason });
      }
      cursor = Math.max(cursor, cut.end);
    }
    if (clip.end > cursor + 0.4) {
      bodySegs.push({ start: cursor, end: clip.end, role: "body" });
    }
    const finalBody = bodySegs.length > 0 ? bodySegs : [{ start: clip.start, end: clip.end, role: "body" as const }];
    return [...baseHookSegs, ...finalBody];
  }, []);

  const syncClipBodyEditSegments = useCallback((clip: Clip, s: number, e: number): Clip => {
    const d = Math.round((e - s) * 10) / 10;
    const segs = clip.edit_segments;
    if (!segs || segs.length === 0) {
      return { ...clip, start: s, end: e, duration: d, net_duration: d };
    }
    const hooks = segs.filter((seg) => seg.role === "hook");
    const bodies = segs
      .filter((seg) => seg.role !== "hook")
      .map((seg) => ({ ...seg }));
    if (bodies.length === 0) {
      return {
        ...clip,
        start: s,
        end: e,
        duration: d,
        net_duration: d,
        edit_segments: [...hooks, { start: s, end: e, role: "body" }],
      };
    }
    // Keep internal pacing cuts intact while extending/clamping outer body edges to [s, e]
    const filtered = bodies
      .map((b, idx) => {
        const nextStart = idx === 0 ? s : Math.max(s, b.start);
        const nextEnd = idx === bodies.length - 1 ? e : Math.min(e, b.end);
        return { ...b, start: nextStart, end: nextEnd };
      })
      .filter((b) => b.end > b.start + 0.15);
    const finalBodies = filtered.length > 0 ? filtered : [{ start: s, end: e, role: "body" as const }];
    const hookDur = hooks.reduce((sum, h) => sum + Math.max(0, h.end - h.start), 0);
    const bodyDur = finalBodies.reduce((sum, b) => sum + Math.max(0, b.end - b.start), 0);
    return {
      ...clip,
      start: s,
      end: e,
      duration: d,
      net_duration: Math.round((hookDur + bodyDur) * 10) / 10,
      edit_segments: [...hooks, ...finalBodies],
    };
  }, []);

  const activeEditSegments = useMemo(() => resolveClipEdl(selectedClip), [selectedClip, resolveClipEdl]);

  const handleToggleExcisedCut = useCallback((clipId: string, cutIdx: number) => {
    setAnalysis((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        clips: prev.clips.map((c) => {
          if (c.id !== clipId || !c.excised_spans) return c;
          return {
            ...c,
            excised_spans: c.excised_spans.map((sp, i) => (i === cutIdx ? { ...sp, disabled: !sp.disabled } : sp)),
          };
        }),
      };
    });
  }, []);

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
      setIsLoading(true);
      setErrorMsg(null);

      const existingJob = activeJobsRef.current[videoId];
      if (existingJob?.status === "done" && existingJob.analysis && !force) {
        setAnalysis(existingJob.analysis);
        setIsLoading(false);
        return;
      }
      if (!force && existingJob?.status === "running") return;

      if (!force) {
        try {
          const res = await apiFetch(`/api/analyze?video=${videoId}`);
          if (res.ok) {
            const data: any = await safeJson(res);
            if (data && data.cached !== false && data.clips && data.clips.length > 0) {
              setAnalysis(data);
              setIsLoading(false);
              if (data.scan_status && !data.scan_status.complete) {
                startBackgroundPoll(activeJobsRef.current[videoId]?.jobId || "", videoId);
              }
              return;
            }
          }
        } catch {}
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
  useEffect(() => {
    loadVideoRef.current();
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
        // Immediately sync into Zustand store so instant navigation to /captions never loses edits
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
    async (clip: { start: number; end: number; title: string; id?: string }) => {
      const targetClipObj = clips.find((c) => c.id === clip.id) || (selectedClip?.id === clip.id ? selectedClip : null);
      const currentIn = targetClipObj ? targetClipObj.start : clip.start;
      const currentOut = targetClipObj ? targetClipObj.end : clip.end;

      const exportId = `export_${Date.now()}`;
      const newItem: ExportItem = {
        id: exportId,
        title: clip.title,
        range: `${formatTimestamp(currentIn, hours)} – ${formatTimestamp(currentOut, hours)}`,
        kind: `16:9 Native MP4${loudnorm ? " • -14 LUFS" : ""}`,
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
        const res = await apiFetch("/api/download", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            videoId,
            kind: "clip",
            start: currentIn,
            end: currentOut,
            layout: "native",
            burnCaptions: false,
            burnHeadline: false,
            editSegments: clipEdl,
            tightenCuts: Boolean(clipEdl && clipEdl.length > 1),
            autoZoomCuts: false,
            loudnorm,
            autoDelete: true,
          }),
        });
        if (!res.ok) {
          const errData = await safeJson(res).catch(() => ({}));
          throw new Error(errData?.detail || `Export failed (HTTP ${res.status})`);
        }
        const blob = await res.blob();
        const blobUrl = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = blobUrl;
        a.download = `${clip.title.replace(/[^a-zA-Z0-9_-]/g, "_")}-16x9.mp4`;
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
    [clips, selectedClip, hours, loudnorm, resolveClipEdl, videoId, telemetry, setExportQueue, setIsExportQueueOpen]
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
              start: c.start,
              end: c.end,
              layout: "native",
              burnCaptions: false,
              burnHeadline: false,
              editSegments: resolveClipEdl(c),
              loudnorm,
              autoDelete: true,
            }),
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const blob = await res.blob();
          const blobUrl = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = blobUrl;
          a.download = `${c.title.replace(/[^a-zA-Z0-9_-]/g, "_")}-16x9.mp4`;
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
    [isExporting, setIsExportQueueOpen, setExportQueue, hours, videoId, resolveClipEdl, loudnorm]
  );

  const openInCaptions = useCallback(
    (clip?: Clip | null, customRange?: { start: number; end: number } | null) => {
      void flushPendingRangePersist();
      const qs = new URLSearchParams({ v: videoId });
      const liveClip =
        clip?.id
          ? (analysisRef.current?.clips || []).find((c) => c.id === clip.id) || clip
          : null;
      if (liveClip?.id) {
        qs.set("clip", liveClip.id);
        qs.set("start", String(liveClip.start));
        qs.set("end", String(liveClip.end));
      } else if (customRange) {
        qs.set("start", String(customRange.start));
        qs.set("end", String(customRange.end));
      } else if (selectedClipId) {
        const cur = (analysisRef.current?.clips || []).find((c) => c.id === selectedClipId);
        qs.set("clip", selectedClipId);
        if (cur) {
          qs.set("start", String(cur.start));
          qs.set("end", String(cur.end));
        }
      }
      router.push(`/captions?${qs.toString()}`);
    },
    [videoId, selectedClipId, router, flushPendingRangePersist]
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

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const activeTag = (document.activeElement?.tagName || "").toLowerCase();
      if (activeTag === "input" || activeTag === "textarea") return;

      if (e.key === " ") {
        e.preventDefault();
        playerRef.current?.toggle();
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
      { id: "download", label: "Downloading", status: "running" },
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
    <div className="flex-1 flex overflow-hidden relative">
      {/* LEFT RAIL: MOMENTS DISCOVERY LIST (~340px) */}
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
        onOpenInCaptions={(clip) => openInCaptions(clip)}
        onBatchExport={(batchClips) => void handleBatchExport16x9(batchClips)}
        onRegenerate={() => loadVideo(true)}
        onOpenTeachCatch={() => setIsTeachSidebarOpen((prev) => !prev)}
        onPlayClip={(clip) => {
          selectClipAndSyncUrl(clip.id);
          setIsClipMode(true);
          const edl = resolveClipEdl(clip);
          playerRef.current?.seek(edl && edl.length > 0 ? edl[0].start : clip.start);
          playerRef.current?.play();
        }}
      />

      {/* MAIN WORKSPACE: CLEAN 16:9 NATIVE PLAYER + TIMELINE + TRANSCRIPT */}
      <main className="flex-1 flex flex-col bg-canvas overflow-hidden">
        {/* TOP: Full-width clean 16:9 native Player (zero crop overlay / zero vertical card sidebar) */}
        <div className="flex-1 min-h-[280px] w-full border-b border-line bg-canvas relative flex items-center justify-center overflow-hidden">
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
          onToggleExcisedCut={handleToggleExcisedCut}
          animateRise={false}
        />

        {/* CLIP BAR: Compact In/Out/Duration + Context Controls + Export 16:9 + Style & Caption -> */}
        <ClipBar
          start={selectedClip ? selectedClip.start : manualRange ? manualRange.start : 0}
          end={selectedClip ? selectedClip.end : manualRange ? manualRange.end : Math.min(duration, 30)}
          coreStart={selectedClip?.core_start}
          coreEnd={selectedClip?.core_end}
          duration={duration}
          hours={hours}
          loop={loopRange}
          loudnorm={loudnorm}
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
          onExport16x9={() => {
            if (selectedClip) {
              void handleExport16x9(selectedClip);
            } else if (manualRange) {
              void handleExport16x9({ start: manualRange.start, end: manualRange.end, title: "Custom segment" });
            }
          }}
          onOpenInCaptions={() => openInCaptions(selectedClip, manualRange)}
        />

        {/* BOTTOM TABS: Spacious Transcript + Manual Clip (zero overlapping drawers) */}
        <div className="flex-1 flex flex-col bg-panel overflow-hidden">
          <div className="h-9 border-b border-line px-3 flex items-center justify-between bg-panel shrink-0">
            <div className="h-6 bg-recessed rounded-md p-0.5 inline-flex items-center text-12 font-medium">
              <button
                type="button"
                onClick={() => setActiveTab("transcript")}
                className={cn(
                  "h-full px-2.5 rounded text-12 transition-all cursor-pointer",
                  activeTab === "transcript" ? "bg-card text-text font-medium shadow-card" : "text-text-3 hover:text-text-2"
                )}
              >
                Transcript
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("manual")}
                className={cn(
                  "h-full px-2.5 rounded text-12 transition-all cursor-pointer",
                  activeTab === "manual" ? "bg-card text-text font-medium shadow-card" : "text-text-3 hover:text-text-2"
                )}
              >
                Manual clip
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-hidden">
            {activeTab === "transcript" && (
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
            )}

            {activeTab === "manual" && (
              <div className="p-6 max-w-lg space-y-4 text-left">
                <h3 className="text-13 font-semibold text-text">Manual timestamp cutting</h3>
                <p className="text-12 text-text-muted">
                  Enter any start and end time (MM:SS or seconds) to preview, export cleanly in 16:9, or style in Captions.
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
                    className="h-8 px-3 rounded-lg border border-line bg-card hover:bg-card-hover text-text text-12 font-medium cursor-pointer transition-colors"
                  >
                    Export 16:9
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
                      openInCaptions(null, { start: s, end: e });
                    }}
                    className="h-8 px-3.5 rounded-lg bg-primary hover:bg-primary-hover text-white text-12 font-semibold cursor-pointer transition-colors shadow-xs"
                  >
                    Style &amp; Caption &rarr;
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </main>

      {/* Teach Catch Panel */}
      <TeachCatchPanel
        isOpen={isTeachSidebarOpen}
        onClose={() => setIsTeachSidebarOpen(false)}
        selectedClip={selectedClip}
        videoId={videoId}
        onRegenerateWithLessons={() => loadVideo(true)}
        onFeedbackApplied={({ reranked_clips, added_clip, adjusted_range }) => {
          if (reranked_clips && reranked_clips.length > 0) {
            setAnalysis((prev) => (prev ? { ...prev, clips: reranked_clips } : prev));
          }
          if (added_clip) {
            selectClipAndSyncUrl(added_clip.id);
            setPlayhead(added_clip.start);
            playerRef.current?.seek(added_clip.start);
          } else if (adjusted_range) {
            setPlayhead(adjusted_range.start);
            playerRef.current?.seek(adjusted_range.start);
          }
        }}
      />
    </div>
  );
}
