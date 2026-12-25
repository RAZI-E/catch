"use client";

import { useEffect, useState, useRef, useMemo, useCallback } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Play,
  Pause,
  Download,
  Loader2,
  AlertCircle,
  ArrowLeft,
  Scissors,
  Sparkles,
  Music,
  Upload,
  X,
  Eye,
  Minus,
  Plus,
  Subtitles,
  Layers,
  Pencil,
  Check,
  RotateCcw,
  Volume2,
  VolumeX,
  FolderOpen,
  RefreshCw,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Film,
  Move,
  Search,
  Maximize2,
} from "lucide-react";
import { toast } from "sonner";

import {
  Analysis,
  AudioLibraryResponse,
  BrollAsset,
  BrollPlacement,
  BrollTransition,
  Clip,
  EditSegment,
  ExportLayout,
  ExportResolution,
  FlatPosterConfig,
  HookBankItem,
  HookCandidate,
  HookVariant,
  MotionOverlay,
  MusicMasterPlan,
  PanKeyframe,
  Segment,
  SfxCue,
  TextAnimationStyle,
  ZoomBeat,
} from "@/lib/types";
import { AudioMixPreviewController } from "@/lib/captions/audioPreview";
import { evaluateBrollAtTime } from "@/lib/captions/brollMath";
import { buildPosterCardsForBroll, normalizePosterConfig, resolvePosterCanvas } from "@/lib/captions/posterLayout";
import { apiFetch, getApiUrl, safeJson, sendFeedbackEvent } from "@/lib/api";
import { formatTimestamp, formatClipDuration } from "@/lib/time";
import { buildSrt, buildVtt, buildTxt, getCaptionFilename } from "@/lib/captions/srt";
import { ACCENT_SWATCH_PALETTE, CAPTION_LOOK_CATEGORIES, CAPTION_PRESETS, GLOW_SWATCH_PALETTE, getCaptionPresetById, type CaptionLookCategory } from "@/lib/captions/presets";
import {
  describePanPosition,
  evaluateCameraAtTime,
  evaluatePanAtTime,
  findNearestPanKeyframe,
  MAX_CAMERA_SCALE,
  MIN_CAMERA_SCALE,
  normalizePanKeyframes,
} from "@/lib/captions/keyframes";
import {
  buildCaptionPlan,
  CAPTION_LEAD_SEC,
  CaptionEvent,
  computeEdlTimeline,
  computeZoomScaleAtTime,
  cycleWordOverrideRole,
  extractEdlMappedWords,
  extractWordsFromSegments,
  makeWordKey,
  mapSourceTimeToEdl,
  mapZoomBeatsToEdl,
  parseImportedRawCaptions,
  RawCaptionWord,
  WordOverrideRole,
  WordPositionOverride,
  WordRole,
  WordToken,
} from "@/lib/captions/roles";
import { CaptionStageOverlay } from "@/components/captions/CaptionStageOverlay";
import { CaptionTemplateCard } from "@/components/captions/CaptionTemplateCard";
import { PremiereTimeline } from "@/components/captions/PremiereTimeline";
import {
  compileSequenceEDL,
  deleteSelection,
  deleteWordsInSequence,
  editCaptionClipText,
  initSequenceState,
  razorSplitAtTime,
  restoreWordsInSequence,
  rippleTrimSegmentEdge,
  setSequenceCaptionMode,
  shiftAuxiliaryTracksOnRipple,
  toggleSegmentLink,
  type CaptionTrackMode,
  type SequenceState,
  type SequenceTrackId,
  type TrackHeaderState,
} from "@/lib/captions/sequenceModel";
import { CaptionUploadModal } from "@/components/captions/CaptionUploadModal";
import { ForegroundCutoutCanvas } from "@/components/captions/ForegroundCutoutCanvas";
import { LumetriColorPanel } from "@/components/captions/LumetriColorPanel";
import {
  DEFAULT_OBJECT_SELECTION,
  ObjectSelectionPanel,
  type BehindTextLayer,
  type ObjectSelectionConfig,
} from "@/components/captions/ObjectSelectionPanel";
import {
  ColorGradeSettings,
  DEFAULT_COLOR_GRADE,
  computeAutoColorGradeFromImageData,
  computeSvgLumetriFilterParams,
  computeWhiteBalanceFromRgb,
  isNeutralColorGrade,
} from "@/lib/colorGrade";
import {
  reclampBrollAfterTrim,
  reclampSfxCuesAfterTrim,
} from "@/lib/captions/timelineMath";
import { useAppStore } from "@/lib/store";
import type { ExportItem } from "@/components/export-drawer";
import { InfinityArrowIcon } from "@/components/icons";
import { loadYouTubeApi, YTPlayerInstance } from "@/lib/youtube";
import { cn } from "@/lib/utils";

interface CaptionsWorkspaceProps {
  videoId: string;
  initialClipId?: string;
  initialStart?: number | null;
  initialEnd?: number | null;
}

const LAYOUT_OPTIONS: { id: ExportLayout; label: string; short: string }[] = [
  { id: "crop", label: "9:16 Crop", short: "9:16 Crop" },
  { id: "blur", label: "9:16 Blur", short: "9:16 Blur" },
  { id: "card_dark", label: "Dark Card", short: "Dark Card" },
  { id: "card_white", label: "White Card", short: "White Card" },
  { id: "square", label: "1:1 Square", short: "1:1" },
  { id: "native", label: "16:9 Native", short: "16:9" },
];

export function CaptionsWorkspace({
  videoId,
  initialClipId,
  initialStart = null,
  initialEnd = null,
}: CaptionsWorkspaceProps) {
  const searchParams = useSearchParams();
  const queryClipId = searchParams.get("clip") || initialClipId;

  const { activeJobs, setExportQueue, setIsExportQueueOpen, url, setUrl } = useAppStore();

  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const queryStartRaw = searchParams.get("start");
  const queryEndRaw = searchParams.get("end");
  const parsedQueryStart = queryStartRaw !== null ? Number(queryStartRaw) : initialStart;
  const parsedQueryEnd = queryEndRaw !== null ? Number(queryEndRaw) : initialEnd;
  const hasValidQueryRange =
    parsedQueryStart !== null &&
    parsedQueryEnd !== null &&
    Number.isFinite(parsedQueryStart) &&
    Number.isFinite(parsedQueryEnd) &&
    parsedQueryEnd > parsedQueryStart;
  const appliedQueryRangeRef = useRef<string | null>(null);

  const [selectedClipId, setSelectedClipId] = useState<string | null>(queryClipId || null);
  const [customRange, setCustomRange] = useState<{ start: number; end: number } | null>(
    !queryClipId && hasValidQueryRange
      ? { start: parsedQueryStart as number, end: parsedQueryEnd as number }
      : null
  );

  // Playback & Stage
  const isLocalSource = String(videoId || "").startsWith("local_");
  const [mediaAvailable, setMediaAvailable] = useState<boolean>(false);
  const [playhead, setPlayhead] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [loop, setLoop] = useState(true);
  const [showSafeZone, setShowSafeZone] = useState(true);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const blurBgVideoRef = useRef<HTMLVideoElement | null>(null);
  const ytMountRef = useRef<HTMLDivElement | null>(null);
  const ytPlayerRef = useRef<YTPlayerInstance | null>(null);
  const [ytReady, setYtReady] = useState(false);
  const [ytFailed, setYtFailed] = useState(false);
  const pendingYtPlayRef = useRef(false);
  const pendingYtSeekRef = useRef<number | null>(null);
  const playheadRef = useRef(0);
  const isPlayingRef = useRef(false);
  const stageDragMovedRef = useRef(false);
  const edlIdxRef = useRef(0);
  playheadRef.current = playhead;
  isPlayingRef.current = isPlaying;

  // Framing & Short-form Packaging Controls
  const [layout, setLayout] = useState<ExportLayout>("card_dark");
  const manualLayoutLockedRef = useRef(false);
  const [cropX, setCropX] = useState<number>(0.5);
  const [cropY, setCropY] = useState<number>(0.5);
  const [videoScale, setVideoScale] = useState<number>(1.0);
  const [autoFaceTrack, setAutoFaceTrack] = useState<boolean>(true);
  const [panKeyframesByClip, setPanKeyframesByClip] = useState<Record<string, PanKeyframe[]>>({});
  const [draftPan, setDraftPan] = useState<{ time: number; x: number; y: number; scale: number } | null>(null);
  const [fgScale, setFgScale] = useState<number>(1.0);
  const [fgOffsetX, setFgOffsetX] = useState<number>(0.0);
  const [fgOffsetY, setFgOffsetY] = useState<number>(0.0);
  const [isDraggingBlurFg, setIsDraggingBlurFg] = useState(false);
  const [isDraggingCrop, setIsDraggingCrop] = useState(false);
  const [tightenCuts, setTightenCuts] = useState(true);
  const [autoZoomCuts, setAutoZoomCuts] = useState(false);
  const [showHeadline, setShowHeadline] = useState<boolean>(true);
  const [presetId, setPresetId] = useState<string>("kinetic_lime");
  const [captionScale, setCaptionScale] = useState<number>(1.0);
  const [captionOffsetX, setCaptionOffsetX] = useState<number>(0);
  const [captionOffsetY, setCaptionOffsetY] = useState<number>(0);
  const [syncOffsetMs, setSyncOffsetMs] = useState<number>(0);
  const [captionAccentColor, setCaptionAccentColor] = useState<string | null>(() => {
    if (typeof window !== "undefined") {
      try {
        const saved = localStorage.getItem("catch_preferred_accent_color");
        if (saved && /^#[0-9A-Fa-f]{6}$/.test(saved)) return saved.toUpperCase();
      } catch {}
    }
    return null;
  });
  const [glowEnabledOverride, setGlowEnabledOverride] = useState<boolean | null>(() => {
    if (typeof window !== "undefined") {
      try {
        const saved = localStorage.getItem("catch_preferred_glow_enabled");
        if (saved === "true") return true;
        if (saved === "false") return false;
      } catch {}
    }
    return null;
  });
  const [captionGlowColor, setCaptionGlowColor] = useState<string>(() => {
    if (typeof window !== "undefined") {
      try {
        const saved = localStorage.getItem("catch_preferred_glow_color");
        if (saved && /^#[0-9A-Fa-f]{6}$/.test(saved)) return saved.toUpperCase();
      } catch {}
    }
    return "#FFFFFF";
  });
  const [exportMode, setExportMode] = useState<"video_with_captions" | "captions_only_alpha" | "separate_layers">("video_with_captions");
  const [exportResolution, setExportResolution] = useState<ExportResolution>("1080p");
  const [alphaFormat, setAlphaFormat] = useState<"prores_4444" | "webm_vp9">("prores_4444");
  const [showCheckerboard, setShowCheckerboard] = useState<boolean>(true);
  const [wordOverrides, setWordOverrides] = useState<Record<string, WordOverrideRole>>({});
  const [wordPositionOverrides, setWordPositionOverrides] = useState<Record<string, WordPositionOverride>>({});
  const [moveTextMode, setMoveTextMode] = useState<"off" | "word" | "line">("off");
  const [dragCaptionGuide, setDragCaptionGuide] = useState<{
    xPct: number;
    yPct: number;
    snapX: boolean;
    snapY: boolean;
    label: string;
  } | null>(null);
  const stageContainerRef = useRef<HTMLDivElement | null>(null);
  const [stageWidth, setStageWidth] = useState<number>(360);
  const [loudnorm, setLoudnorm] = useState(true);
  const [fadeAudio, setFadeAudio] = useState(true);

  // AI Pacing & Smart Hook Swapper states
  const [activeEdlSliceIdx, setActiveEdlSliceIdx] = useState(0);
  const [isGeneratingPacing, setIsGeneratingPacing] = useState(false);
  const [pacingStatsByClip, setPacingStatsByClip] = useState<Record<string, { removedSec: number; cutCount: number }>>({});
  const [hookCandidatesByClip, setHookCandidatesByClip] = useState<Record<string, HookCandidate[]>>({});
  const [hookCycleIdxByClip, setHookCycleIdxByClip] = useState<Record<string, number>>({});

  // Inspector Tab state
  const [inspectorTab, setInspectorTab] = useState<"style" | "looks" | "timing" | "media" | "colors">("style");
  const [mediaSubTab, setMediaSubTab] = useState<"broll" | "audio">("broll");
  const [findQuery, setFindQuery] = useState("");
  const [replaceQuery, setReplaceQuery] = useState("");
  const [lookSearchQuery, setLookSearchQuery] = useState("");
  const [lookCategory, setLookCategory] = useState<"All" | CaptionLookCategory>("All");
  const [showExportMenu, setShowExportMenu] = useState(false);
  const [showClipMenu, setShowClipMenu] = useState(false);
  const [isPreviewMuted, setIsPreviewMuted] = useState(false);
  const [timelineUndoStack, setTimelineUndoStack] = useState<RawCaptionWord[][]>([]);
  const [timelineRedoStack, setTimelineRedoStack] = useState<RawCaptionWord[][]>([]);
  // Full-Width Premiere NLE Sequence State + 50-step Undo/Redo + Resizable Bottom Dock Height
  const [sequenceByClip, setSequenceByClip] = useState<Record<string, SequenceState>>({});
  const [seqUndoByClip, setSeqUndoByClip] = useState<Record<string, SequenceState[]>>({});
  const [seqRedoByClip, setSeqRedoByClip] = useState<Record<string, SequenceState[]>>({});
  const [timelineHeightPct, setTimelineHeightPct] = useState<number>(() => {
    if (typeof window !== "undefined") {
      const saved = Number(window.localStorage.getItem("catch.captions.timelineHeightPct"));
      if (Number.isFinite(saved) && saved >= 20 && saved <= 60) return saved;
    }
    return 34;
  });
  const workspaceBodyRef = useRef<HTMLDivElement | null>(null);
  // Lumetri Basic Correction color grading state
  const [colorGrade, setColorGrade] = useState<ColorGradeSettings>(() => ({ ...DEFAULT_COLOR_GRADE }));
  const [isPickingWhiteBalance, setIsPickingWhiteBalance] = useState(false);
  const lumetriFilter = useMemo(() => computeSvgLumetriFilterParams(colorGrade), [colorGrade]);

  // AI Object Selection (Photoshop/Premiere-style foreground/background depth separation)
  const [objectSelection, setObjectSelection] = useState<ObjectSelectionConfig>(() => ({
    ...DEFAULT_OBJECT_SELECTION,
  }));
  const [isSelectingObject, setIsSelectingObject] = useState(false);
  const [showObjectMaskOverlay, setShowObjectMaskOverlay] = useState(true);
  const [isSegmentingObject, setIsSegmentingObject] = useState(false);
  const [isTrackingObjectVideo, setIsTrackingObjectVideo] = useState(false);
  const [objectTrackProgressPct, setObjectTrackProgressPct] = useState(0);
  const [objectTrackedMask, setObjectTrackedMask] = useState<{
    maskUrl: string;
    startSec: number;
    endSec: number;
    avgCoveragePct: number;
  } | null>(null);
  const objectTrackRunIdRef = useRef<number>(0);
  const [objectCutoutPreview, setObjectCutoutPreview] = useState<{
    cutoutDataUrl: string;
    maskOverlayDataUrl: string;
    coveragePct: number;
    engine: string;
  } | null>(null);

  useEffect(() => {
    if (!isSelectingObject) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setIsSelectingObject(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isSelectingObject]);

  const runObjectSelectionSegment = useCallback(
    async (
      cfgOverride?: Partial<ObjectSelectionConfig>,
      framingOverride?: { x?: number; y?: number; scale?: number }
    ) => {
      if (!videoId || !mediaAvailable) {
        toast.error("Load a local video first to use AI Object Selection.");
        return;
      }
      const cfg = { ...objectSelection, ...(cfgOverride || {}) };
      const tSec = Number.isFinite(playheadRef.current) ? playheadRef.current : 0;
      setIsSegmentingObject(true);
      try {
        const res = await apiFetch("/api/object-selection/segment", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            videoId,
            timeSec: tSec,
            mode: cfg.mode,
            points: cfg.points,
            layout,
            cropX: framingOverride?.x ?? cropX,
            cropY: framingOverride?.y ?? cropY,
            videoScale: framingOverride?.scale ?? videoScale,
            expand: cfg.expand,
            feather: cfg.feather,
          }),
        });
        const data = await safeJson(res);
        if (!res.ok) throw new Error(data?.detail || `HTTP ${res.status}`);
        setObjectCutoutPreview({
          cutoutDataUrl: String(data.cutoutDataUrl || ""),
          maskOverlayDataUrl: String(data.maskOverlayDataUrl || ""),
          coveragePct: Number(data.coveragePct ?? 0),
          engine: String(data.engine || "u2netp_neural"),
        });
      } catch (err: any) {
        toast.error(err?.message || "AI Object Selection failed");
      } finally {
        setIsSegmentingObject(false);
      }
    },
    [videoId, mediaAvailable, objectSelection, layout, cropX, cropY, videoScale]
  );

  const runFullVideoObjectTrack = useCallback(
    async (
      cfgOverride?: Partial<ObjectSelectionConfig>,
      framingOverride?: { x?: number; y?: number; scale?: number },
      rangeOverride?: { start: number; end: number }
    ) => {
      if (!videoId || !mediaAvailable) {
        toast.error("Load a local video first to extract foreground across the video.");
        return;
      }
      const runId = ++objectTrackRunIdRef.current;
      const cfg = { ...objectSelection, ...(cfgOverride || {}) };
      setIsTrackingObjectVideo(true);
      setObjectTrackProgressPct(4);
      try {
        const startRes = await apiFetch("/api/object-selection/track-start", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            videoId,
            startSec: rangeOverride?.start ?? 0,
            endSec: rangeOverride?.end ?? undefined,
            mode: cfg.mode,
            points: cfg.points,
            layout,
            cropX: framingOverride?.x ?? cropX,
            cropY: framingOverride?.y ?? cropY,
            videoScale: framingOverride?.scale ?? videoScale,
            expand: cfg.expand,
            feather: cfg.feather,
          }),
        });
        const startData = await safeJson(startRes);
        if (!startRes.ok) throw new Error(startData?.detail || `HTTP ${startRes.status}`);
        const jobId = String(startData.job_id || "");
        if (!jobId) throw new Error("Missing tracking job id");

        while (objectTrackRunIdRef.current === runId) {
          await new Promise((r) => setTimeout(r, 650));
          if (objectTrackRunIdRef.current !== runId) return;
          const stRes = await apiFetch(`/api/object-selection/track-status/${encodeURIComponent(jobId)}`);
          const stData = await safeJson(stRes);
          if (!stRes.ok) throw new Error(stData?.detail || `HTTP ${stRes.status}`);
          setObjectTrackProgressPct(Number(stData.progress ?? 0));
          if (stData.status === "done" && stData.maskUrl) {
            setObjectTrackedMask({
              maskUrl: getApiUrl(String(stData.maskUrl)),
              startSec: Number(stData.startSec ?? 0),
              endSec: Number(stData.endSec ?? 0),
              avgCoveragePct: Number(stData.avgCoveragePct ?? 0),
            });
            setIsTrackingObjectVideo(false);
            toast.success("Foreground extracted across full video — press Play to preview!");
            return;
          }
          if (stData.status === "error") {
            throw new Error(stData.error || "Full-video Object Selection failed");
          }
        }
      } catch (err: any) {
        if (objectTrackRunIdRef.current === runId) {
          setIsTrackingObjectVideo(false);
          toast.error(err?.message || "Full-video Object Selection failed");
        }
      }
    },
    [videoId, mediaAvailable, objectSelection, layout, cropX, cropY, videoScale]
  );

  const handleClickObjectSelectionOnStage = useCallback(
    (
      e: React.MouseEvent<HTMLDivElement>,
      currentCam: { x: number; y: number; scale: number },
      clipRange: { start: number; end: number }
    ) => {
      const stage = stageContainerRef.current;
      if (!stage) return;
      const rect = stage.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
      const label: 1 | 0 = e.altKey ? 0 : 1;
      const nextPoints = e.shiftKey || e.altKey
        ? [...objectSelection.points, { x: Number(nx.toFixed(4)), y: Number(ny.toFixed(4)), label }]
        : [{ x: Number(nx.toFixed(4)), y: Number(ny.toFixed(4)), label }];
      const nextCfg: ObjectSelectionConfig = {
        ...objectSelection,
        enabled: true,
        mode: "point_select",
        points: nextPoints,
      };
      setObjectSelection(nextCfg);
      if (!e.shiftKey && !e.altKey) {
        setIsSelectingObject(false);
      }
      void runObjectSelectionSegment(nextCfg, currentCam);
      void runFullVideoObjectTrack(nextCfg, currentCam, clipRange);
    },
    [objectSelection, runObjectSelectionSegment, runFullVideoObjectTrack]
  );

  const handleAddBehindSubjectText = useCallback(
    (clipDurSec: number, curSec: number) => {
      const dur = Math.max(2.0, clipDurSec || 10.0);
      const startSec = Number(Math.max(0, Math.min(dur - 0.5, curSec)).toFixed(1));
      const endSec = Number(Math.min(dur, Math.max(startSec + 1.5, startSec + 5.0)).toFixed(1));
      const nextLayer: BehindTextLayer = {
        id: `bt_${Date.now().toString(36)}`,
        text: "FOCUS",
        font: "inter_black",
        sizePct: 22,
        color: "#FFFFFF",
        posX: 50,
        posY: 36,
        opacity: 0.95,
        uppercase: true,
        startSec,
        endSec,
      };
      const nextCfg: ObjectSelectionConfig = {
        ...objectSelection,
        enabled: true,
        behindTextLayers: [...objectSelection.behindTextLayers, nextLayer],
      };
      setObjectSelection(nextCfg);
      if (!objectCutoutPreview) {
        void runObjectSelectionSegment(nextCfg);
      }
      toast.success("Added behind-subject text layer");
    },
    [objectSelection, objectCutoutPreview, runObjectSelectionSegment]
  );

  useEffect(() => {
    if (!isPickingWhiteBalance) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setIsPickingWhiteBalance(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isPickingWhiteBalance]);

  const handleAutoColorGrade = useCallback(() => {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) {
      toast.error("Load a video frame first to run Auto color correction.");
      return;
    }
    try {
      const sampleW = 160;
      const sampleH = Math.max(90, Math.round((sampleW * video.videoHeight) / video.videoWidth));
      const canvas = document.createElement("canvas");
      canvas.width = sampleW;
      canvas.height = sampleH;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;
      ctx.drawImage(video, 0, 0, sampleW, sampleH);
      const imgData = ctx.getImageData(0, 0, sampleW, sampleH);
      setColorGrade((prev) => computeAutoColorGradeFromImageData(imgData.data, prev));
      toast.success("Auto Basic Correction applied");
    } catch {
      toast.error("Could not sample video frame for Auto correction.");
    }
  }, []);

  const handlePickWhiteBalanceAtEvent = useCallback(
    (e: React.MouseEvent<HTMLDivElement>, currentPanX: number) => {
      const video = videoRef.current;
      if (!video || !video.videoWidth || !video.videoHeight) {
        setIsPickingWhiteBalance(false);
        toast.error("Video frame not ready for White Balance sampling.");
        return;
      }
      try {
        const rect = video.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) {
          setIsPickingWhiteBalance(false);
          return;
        }
        const rx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        const ry = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));

        const vW = video.videoWidth;
        const vH = video.videoHeight;
        const videoAspect = vW / vH;
        const boxAspect = rect.width / rect.height;
        const isCover = layout === "crop" || layout === "square";

        let srcU = rx;
        let srcV = ry;
        if (isCover) {
          if (videoAspect > boxAspect) {
            const visibleFrac = boxAspect / videoAspect;
            const offsetU = (1 - visibleFrac) * currentPanX;
            srcU = offsetU + rx * visibleFrac;
          } else {
            const visibleFrac = videoAspect / boxAspect;
            const offsetV = (1 - visibleFrac) * 0.5;
            srcV = offsetV + ry * visibleFrac;
          }
        } else {
          if (videoAspect > boxAspect) {
            const drawnH = rect.width / videoAspect;
            const padY = (rect.height - drawnH) / 2;
            srcV = (e.clientY - rect.top - padY) / Math.max(1, drawnH);
          } else {
            const drawnW = rect.height * videoAspect;
            const padX = (rect.width - drawnW) / 2;
            srcU = (e.clientX - rect.left - padX) / Math.max(1, drawnW);
          }
        }
        srcU = Math.max(0, Math.min(1, srcU));
        srcV = Math.max(0, Math.min(1, srcV));

        const sampleW = Math.min(320, vW);
        const sampleH = Math.max(1, Math.round((sampleW * vH) / vW));
        const canvas = document.createElement("canvas");
        canvas.width = sampleW;
        canvas.height = sampleH;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) return;
        ctx.drawImage(video, 0, 0, sampleW, sampleH);

        const cx = Math.min(sampleW - 1, Math.max(0, Math.round(srcU * (sampleW - 1))));
        const cy = Math.min(sampleH - 1, Math.max(0, Math.round(srcV * (sampleH - 1))));
        const radius = 2;
        const x0 = Math.max(0, cx - radius);
        const y0 = Math.max(0, cy - radius);
        const pw = Math.min(sampleW - x0, radius * 2 + 1);
        const ph = Math.min(sampleH - y0, radius * 2 + 1);
        const patch = ctx.getImageData(x0, y0, pw, ph).data;
        let sumR = 0;
        let sumG = 0;
        let sumB = 0;
        const count = Math.max(1, pw * ph);
        for (let i = 0; i < patch.length; i += 4) {
          sumR += patch[i];
          sumG += patch[i + 1];
          sumB += patch[i + 2];
        }
        const wb = computeWhiteBalanceFromRgb(sumR / count, sumG / count, sumB / count);
        setColorGrade((prev) => ({
          ...prev,
          enabled: true,
          temperature: wb.temperature,
          tint: wb.tint,
        }));
        setIsPickingWhiteBalance(false);
        toast.success(`White Balance set (Temp ${wb.temperature.toFixed(1)}, Tint ${wb.tint.toFixed(1)})`);
      } catch {
        setIsPickingWhiteBalance(false);
        toast.error("Could not sample pixel for White Balance.");
      }
    },
    [layout]
  );
  // Active caption kinetic motion & mixed serif hero (driven by the 3 Viral Caption styles)
  const [textAnimation, setTextAnimation] = useState<TextAnimationStyle>("bounce_pop");
  const [mixedSerifHero, setMixedSerifHero] = useState(false);
  // Editorial Overlays: Speaker Title Card (lower-third) & Progressive Glow Quote Reveal
  const [editorialOverlaysByClip, setEditorialOverlaysByClip] = useState<Record<string, MotionOverlay[]>>({});
  const [isFetchingHooks, setIsFetchingHooks] = useState(false);
  const [isFetchingZoomBeats, setIsFetchingZoomBeats] = useState(false);
  const seekGuardUntilRef = useRef<number>(0);

  // Contextual V2 B-Roll Cutaway states
  const [brollAssets, setBrollAssets] = useState<BrollAsset[]>([]);
  const [brollPlacementsByClip, setBrollPlacementsByClip] = useState<Record<string, BrollPlacement[]>>({});
  const [selectedBrollId, setSelectedBrollId] = useState<string | null>(null);
  const [isPlanningPosterId, setIsPlanningPosterId] = useState<string | null>(null);
  const [preferredFlatPosterColor, setPreferredFlatPosterColor] = useState<string>(() => {
    if (typeof window !== "undefined") {
      try {
        const saved = localStorage.getItem("catch_preferred_flat_poster_color");
        if (saved && /^#[0-9A-Fa-f]{6}$/.test(saved)) return saved.toUpperCase();
      } catch {}
    }
    return "";
  });
  const [isUploadingBroll, setIsUploadingBroll] = useState(false);
  const [isPlanningBroll, setIsPlanningBroll] = useState(false);
  const [editingBrollId, setEditingBrollId] = useState<string | null>(null);
  const [editingBrollLabel, setEditingBrollLabel] = useState<string>("");
  const brollInputRef = useRef<HTMLInputElement>(null);
  const brollVideoRef = useRef<HTMLVideoElement>(null);

  // Music Bed & MusicMaster AI Sound Engineer
  const [musicId, setMusicId] = useState<string | null>(null);
  const [musicFilename, setMusicFilename] = useState<string | null>(null);
  const [musicVolumeDb, setMusicVolumeDb] = useState<number>(-18);
  const [musicFadeInSec, setMusicFadeInSec] = useState<number>(0.3);
  const [musicFadeOutSec, setMusicFadeOutSec] = useState<number>(0.8);
  const [musicReason, setMusicReason] = useState<string | null>(null);
  const [isUploadingMusic, setIsUploadingMusic] = useState(false);
  const musicInputRef = useRef<HTMLInputElement>(null);
  const [audioLibrary, setAudioLibrary] = useState<AudioLibraryResponse | null>(null);
  const [musicMasterEnabled, setMusicMasterEnabled] = useState(false);
  const [isRunningMusicMaster, setIsRunningMusicMaster] = useState(false);
  const [sfxCuesByClip, setSfxCuesByClip] = useState<Record<string, SfxCue[]>>({});
  const [sfxExpanded, setSfxExpanded] = useState(false);
  const audioCtrlRef = useRef<AudioMixPreviewController | null>(null);
  const musicIdRef = useRef<string | null>(null);
  const sfxCuesRef = useRef<SfxCue[]>([]);
  musicIdRef.current = musicId;

  const router = useRouter();
  const [isUploadModalOpen, setIsUploadModalOpen] = useState(false);

  // Export progress
  const [isExporting, setIsExporting] = useState(false);

  // Inline word/line edits & lossless raw JSON/plain-text caption import
  const [editedSegments, setEditedSegments] = useState<Record<number, string>>({});
  const [editingSegIdx, setEditingSegIdx] = useState<number | null>(null);
  const [editingSegDraft, setEditingSegDraft] = useState<string>("");
  const [allCapsText, setAllCapsText] = useState<boolean>(false);
  const [importedWordsByClip, setImportedWordsByClip] = useState<Record<string, Segment["words"]>>({});
  const [showImportCaptions, setShowImportCaptions] = useState(false);
  const [importDraft, setImportDraft] = useState("");

  const activePreset = useMemo(() => getCaptionPresetById(presetId), [presetId]);
  const effectiveGlowEnabled = glowEnabledOverride !== null ? glowEnabledOverride : activePreset.defaultGlowEnabled;

  // Hydrate persistent preferred accent color & glow preferences from backend settings.json
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await apiFetch("/api/settings");
        if (!res.ok) return;
        const data = await safeJson(res);
        if (!active) return;
        const pref = String(data?.preferred_accent_color || "").trim().toUpperCase();
        if (/^#[0-9A-F]{6}$/.test(pref)) {
          setCaptionAccentColor(pref);
          try {
            localStorage.setItem("catch_preferred_accent_color", pref);
          } catch {}
        }
        if (typeof data?.preferred_glow_enabled === "boolean") {
          setGlowEnabledOverride(data.preferred_glow_enabled);
          try {
            localStorage.setItem("catch_preferred_glow_enabled", String(data.preferred_glow_enabled));
          } catch {}
        }
        const prefGlowCol = String(data?.preferred_glow_color || "").trim().toUpperCase();
        if (/^#[0-9A-F]{6}$/.test(prefGlowCol)) {
          setCaptionGlowColor(prefGlowCol);
          try {
            localStorage.setItem("catch_preferred_glow_color", prefGlowCol);
          } catch {}
        }
        const prefFpCol = String(data?.preferred_flat_poster_color || "").trim().toUpperCase();
        if (/^#[0-9A-F]{6}$/.test(prefFpCol)) {
          setPreferredFlatPosterColor(prefFpCol);
          try {
            localStorage.setItem("catch_preferred_flat_poster_color", prefFpCol);
          } catch {}
        }
      } catch {}
    })();
    return () => {
      active = false;
    };
  }, []);

  const accentPersistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const glowPersistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flatPosterPersistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const persistFlatPosterColor = useCallback((hex: string) => {
    const cleanHex = /^#[0-9A-Fa-f]{6}$/.test(hex.trim()) ? hex.trim().toUpperCase() : "";
    if (!cleanHex) return;
    setPreferredFlatPosterColor(cleanHex);
    try {
      localStorage.setItem("catch_preferred_flat_poster_color", cleanHex);
    } catch {}
    if (flatPosterPersistTimerRef.current) clearTimeout(flatPosterPersistTimerRef.current);
    flatPosterPersistTimerRef.current = setTimeout(() => {
      void apiFetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ preferred_flat_poster_color: cleanHex }),
      }).catch(() => {});
    }, 250);
  }, []);

  const persistPreferredAccent = useCallback((hex: string) => {
    const clean = hex.toUpperCase();
    setCaptionAccentColor(clean);
    try {
      localStorage.setItem("catch_preferred_accent_color", clean);
    } catch {}
    if (accentPersistTimerRef.current) {
      clearTimeout(accentPersistTimerRef.current);
    }
    accentPersistTimerRef.current = setTimeout(() => {
      void apiFetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ preferred_accent_color: clean }),
      }).catch(() => {});
    }, 250);
  }, []);

  const persistPreferredGlow = useCallback((nextEnabled: boolean, nextColor: string) => {
    const cleanHex = /^#[0-9A-Fa-f]{6}$/.test(nextColor.trim()) ? nextColor.trim().toUpperCase() : "#FFFFFF";
    setGlowEnabledOverride(nextEnabled);
    setCaptionGlowColor(cleanHex);
    try {
      localStorage.setItem("catch_preferred_glow_enabled", String(nextEnabled));
      localStorage.setItem("catch_preferred_glow_color", cleanHex);
    } catch {}
    if (glowPersistTimerRef.current) {
      clearTimeout(glowPersistTimerRef.current);
    }
    glowPersistTimerRef.current = setTimeout(() => {
      void apiFetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          preferred_glow_enabled: nextEnabled,
          preferred_glow_color: cleanHex,
        }),
      }).catch(() => {});
    }, 250);
  }, []);

  useEffect(() => {
    return () => {
      if (accentPersistTimerRef.current) {
        clearTimeout(accentPersistTimerRef.current);
      }
      if (glowPersistTimerRef.current) {
        clearTimeout(glowPersistTimerRef.current);
      }
      if (flatPosterPersistTimerRef.current) {
        clearTimeout(flatPosterPersistTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const el = stageContainerRef.current;
    if (!el) return;
    const updateWidth = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 20) setStageWidth(w);
    };
    updateWidth();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(updateWidth);
    ro.observe(el);
    return () => ro.disconnect();
  }, [layout, isLoading]);

  useEffect(() => {
    const canonicalUrl = videoId.startsWith("local_")
      ? `local://${videoId}`
      : `https://www.youtube.com/watch?v=${videoId}`;
    if (url !== canonicalUrl) setUrl(canonicalUrl);
  }, [videoId, url, setUrl]);

  // Load analysis JSON
  useEffect(() => {
    let active = true;
    const load = async () => {
      setIsLoading(true);
      setErrorMsg(null);
      const fromJob = activeJobs[videoId]?.analysis;
      if (fromJob && fromJob.clips?.length) {
        if (active) {
          setAnalysis(fromJob);
          setIsLoading(false);
        }
        return;
      }
      try {
        const res = await apiFetch(`/api/analyze?video=${encodeURIComponent(videoId)}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await safeJson(res);
        if (active && data && data.clips) {
          setAnalysis(data);
          setIsLoading(false);
          return;
        }
        throw new Error("Analysis not cached yet. Analyze this video in Studio first.");
      } catch (err: any) {
        if (active) {
          setErrorMsg(err?.message || "Could not load video for captioning.");
          setIsLoading(false);
        }
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [videoId, activeJobs]);

  // Check if local cached MP4 is streamable via HTTP 206, and trigger background caching if needed
  useEffect(() => {
    setMediaAvailable(false);
    let active = true;
    let timer: NodeJS.Timeout | null = null;
    let prepared = false;
    const check = async () => {
      try {
        const res = await apiFetch(`/api/media/${encodeURIComponent(videoId)}`, { method: "HEAD" });
        if (active && res.ok) {
          setMediaAvailable(true);
          if (timer) {
            clearInterval(timer);
            timer = null;
          }
          return;
        }
        if (active && !prepared && !isLocalSource) {
          prepared = true;
          void apiFetch(`/api/media/${encodeURIComponent(videoId)}/prepare`, { method: "POST" }).catch(() => {});
        }
      } catch {}
    };
    void check();
    timer = setInterval(check, 3000);
    return () => {
      active = false;
      if (timer) clearInterval(timer);
    };
  }, [videoId, isLocalSource]);

  const clips = useMemo(() => analysis?.clips || [], [analysis?.clips]);
  const hookBank = useMemo(() => analysis?.hook_bank || [], [analysis?.hook_bank]);
  const duration = analysis?.meta.duration || 0;
  const hours = duration >= 3600;

  // Helper to extend/clamp outer body edit_segments edges to match adjusted [s, e]
  const syncClipBodyEditSegments = useCallback((clip: Clip, s: number, e: number): Clip => {
    const d = Math.round((e - s) * 10) / 10;
    const segs = clip.edit_segments;
    if (!segs || segs.length === 0) {
      return { ...clip, start: s, end: e, duration: d, net_duration: d };
    }
    const hooks = segs.filter((seg) => seg.role === "hook");
    const bodies = segs.filter((seg) => seg.role !== "hook").map((seg) => ({ ...seg }));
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
    const filtered = bodies
      .map((b, idx) => ({
        ...b,
        start: idx === 0 ? s : Math.max(s, b.start),
        end: idx === bodies.length - 1 ? e : Math.min(e, b.end),
      }))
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

  // Resolve initial selected clip & honor adjusted start/end bounds passed from Studio
  useEffect(() => {
    if (!analysis || !clips.length) return;
    if (queryClipId) {
      const m = clips.find((c) => c.id === queryClipId);
      if (m) {
        if (hasValidQueryRange) {
          const sig = `${videoId}:${m.id}:${parsedQueryStart}:${parsedQueryEnd}`;
          if (appliedQueryRangeRef.current !== sig) {
            appliedQueryRangeRef.current = sig;
            const s = Math.round((parsedQueryStart as number) * 10) / 10;
            const e = Math.round((parsedQueryEnd as number) * 10) / 10;
            setAnalysis((prev) =>
              prev
                ? {
                    ...prev,
                    clips: prev.clips.map((c) => (c.id === m.id ? syncClipBodyEditSegments(c, s, e) : c)),
                  }
                : prev
            );
            setCustomRange(null);
          }
        }
        if (selectedClipId !== m.id) setSelectedClipId(m.id);
        return;
      }
    }
    if (customRange) return;
    if (!selectedClipId) {
      setSelectedClipId(clips[0].id);
    }
  }, [
    analysis,
    clips,
    videoId,
    queryClipId,
    selectedClipId,
    customRange,
    hasValidQueryRange,
    parsedQueryStart,
    parsedQueryEnd,
    syncClipBodyEditSegments,
  ]);

  const selectedClip = useMemo(
    () => (selectedClipId ? clips.find((c) => c.id === selectedClipId) || null : null),
    [clips, selectedClipId]
  );

  // Preselect layout from clip recommended_theme unless manually overridden
  useEffect(() => {
    if (!selectedClip || manualLayoutLockedRef.current) return;
    if (selectedClip.recommended_theme === "white_practical") {
      setLayout("card_white");
    } else if (selectedClip.recommended_theme === "dark_theory") {
      setLayout("card_dark");
    }
  }, [selectedClip?.id, selectedClip?.recommended_theme]);

  useEffect(() => {
    document.title = selectedClip
      ? `${selectedClip.title} - Captions - catch`
      : "Captions - catch";
  }, [selectedClip?.title]);

  const activeRange = useMemo(() => {
    if (selectedClip) return { start: selectedClip.start, end: selectedClip.end };
    if (customRange) return customRange;
    return { start: 0, end: Math.min(duration || 30, 30) };
  }, [selectedClip, customRange, duration]);

  const effectiveSegments = useMemo<Segment[]>(() => {
    const raw = analysis?.segments || [];
    const applyCase = (s: string) => (allCapsText ? s.toUpperCase() : s);
    return raw.map((seg, idx) => {
      const ov = editedSegments[idx];
      if (!ov || ov.trim() === seg.text.trim()) {
        if (!allCapsText) return seg;
        return {
          ...seg,
          text: applyCase(seg.text),
          words: seg.words?.map((w) => ({ ...w, word: applyCase(w.word) })),
        };
      }
      const newWords = ov.trim().split(/\s+/).filter(Boolean);
      const segDur = Math.max(0.1, seg.end - seg.start);
      const charTotal = Math.max(1, newWords.reduce((sum, w) => sum + w.length, 0));
      let cur = seg.start;
      const words = newWords.map((w) => {
        const wd = segDur * (w.length / charTotal);
        const obj = { word: applyCase(w), start: Number(cur.toFixed(2)), end: Number((cur + wd).toFixed(2)) };
        cur += wd;
        return obj;
      });
      return { ...seg, text: applyCase(ov.trim()), words };
    });
  }, [analysis?.segments, editedSegments, allCapsText]);

  const visibleTranscriptRows = useMemo(() => {
    const out: { idx: number; seg: Segment }[] = [];
    effectiveSegments.forEach((seg, idx) => {
      if (seg.end >= activeRange.start - 0.5 && seg.start <= activeRange.end + 0.5) {
        out.push({ idx, seg });
      }
    });
    return out;
  }, [effectiveSegments, activeRange.start, activeRange.end]);

  const resolveClipEdl = useCallback(
    (clip: Clip | null): EditSegment[] | null => {
      if (!clip) return null;
      const hookEnabled = clip.stitched_hook_enabled !== false;
      const baseHook = hookEnabled ? (clip.edit_segments || []).filter((s) => s.role === "hook") : [];
      if (!tightenCuts) {
        return baseHook.length > 0
          ? [...baseHook, { start: clip.start, end: clip.end, role: "body" }]
          : null;
      }
      const spans = clip.excised_spans || [];
      const hasDisabledSpan = spans.some((sp) => Boolean(sp.disabled));
      if (!hasDisabledSpan && (clip.edit_segments || []).length > 0) {
        const rawBody = (clip.edit_segments || []).filter((s) => s.role !== "hook");
        const directBody = rawBody
          .map((b, idx) => ({
            ...b,
            start: idx === 0 ? clip.start : Math.max(clip.start, b.start),
            end: idx === rawBody.length - 1 ? clip.end : Math.min(clip.end, b.end),
          }))
          .filter((b) => b.end > b.start + 0.15);
        const combined = [...baseHook, ...directBody];
        if (combined.length > 1) return combined;
        if (combined.length === 1 && baseHook.length > 0) return combined;
      }
      const activeCuts = spans.filter((sp) => !sp.disabled);
      if (activeCuts.length === 0) {
        return baseHook.length > 0
          ? [...baseHook, { start: clip.start, end: clip.end, role: "body" }]
          : null;
      }
      const sorted = [...activeCuts].sort((a, b) => a.start - b.start);
      const body: EditSegment[] = [];
      let cursor = clip.start;
      for (const cut of sorted) {
        if (cut.end <= clip.start || cut.start >= clip.end) continue;
        if (cut.start > cursor + 0.35) body.push({ start: cursor, end: cut.start, role: "body", cut_reason: cut.reason });
        cursor = Math.max(cursor, cut.end);
      }
      if (clip.end > cursor + 0.35) body.push({ start: cursor, end: clip.end, role: "body" });
      const mergedBody = body.length > 0 ? body : [{ start: clip.start, end: clip.end, role: "body" as const }];
      return baseHook.length > 0 ? [...baseHook, ...mergedBody] : (mergedBody.length > 1 ? mergedBody : null);
    },
    [tightenCuts]
  );

  const activeEdl = useMemo(() => resolveClipEdl(selectedClip), [selectedClip, resolveClipEdl]);

  // Unified EDL timeline words (canonical lossless words[] direct source)
  const clipImportedWords = importedWordsByClip[selectedClip?.id || "custom"];
  const hasInlineSegmentEdits = Object.keys(editedSegments).length > 0;
  const canonicalSourceWords = useMemo(() => {
    const base =
      clipImportedWords && clipImportedWords.length > 0
        ? clipImportedWords
        : hasInlineSegmentEdits
        ? undefined
        : analysis?.words && analysis.words.length > 0
        ? analysis.words
        : undefined;
    if (!base || !allCapsText) return base;
    return base.map((w) => ({ ...w, word: String(w.word || "").toUpperCase() }));
  }, [clipImportedWords, hasInlineSegmentEdits, analysis?.words, allCapsText]);

  // Single-Source-of-Truth NLE Sequence State for the active clip
  const seqClipKey = `${selectedClip?.id || "custom"}:${activeRange.start.toFixed(2)}:${activeRange.end.toFixed(2)}`;
  const baseSequence = useMemo(() => {
    const rawWordsForSeq =
      canonicalSourceWords && canonicalSourceWords.length > 0
        ? canonicalSourceWords
        : extractWordsFromSegments(effectiveSegments, activeRange.start, activeRange.end).map((w, idx) => ({
            id: idx + 1,
            word: w.word,
            start: w.sourceStart ?? w.start,
            end: (w.sourceStart ?? w.start) + Math.max(0.05, w.end - w.start),
            sourceStart: w.sourceStart ?? w.start,
            key: w.key,
          }));
    return initSequenceState({
      clipStart: activeRange.start,
      clipEnd: activeRange.end,
      editSegments: activeEdl,
      sourceWords: rawWordsForSeq,
      sourceDuration: duration || activeRange.end,
      captionMode: "word",
      linkedSelection: true,
    });
  }, [activeRange.start, activeRange.end, activeEdl, canonicalSourceWords, effectiveSegments, duration]);

  const activeSequence = sequenceByClip[seqClipKey] ?? baseSequence;
  const compiledSequence = useMemo(() => compileSequenceEDL(activeSequence), [activeSequence]);

  const edlTimeline = useMemo(
    () => ({
      slices: compiledSequence.slices,
      totalDuration: compiledSequence.totalDuration,
    }),
    [compiledSequence.slices, compiledSequence.totalDuration]
  );

  const pushSequenceState = useCallback(
    (updater: (cur: SequenceState) => SequenceState, recordUndo = true) => {
      setSequenceByClip((prev) => {
        const cur = prev[seqClipKey] ?? baseSequence;
        const next = updater(cur);
        if (next === cur) return prev;
        if (recordUndo) {
          setSeqUndoByClip((u) => ({
            ...u,
            [seqClipKey]: [...(u[seqClipKey] || []).slice(-49), cur],
          }));
          setSeqRedoByClip((r) => ({ ...r, [seqClipKey]: [] }));
        }
        return { ...prev, [seqClipKey]: next };
      });
    },
    [seqClipKey, baseSequence]
  );

  const handleNleUndo = useCallback(() => {
    setSeqUndoByClip((prevUndo) => {
      const stack = prevUndo[seqClipKey] || [];
      if (stack.length === 0) return prevUndo;
      const previous = stack[stack.length - 1];
      setSequenceByClip((prevSeq) => {
        const cur = prevSeq[seqClipKey] ?? baseSequence;
        setSeqRedoByClip((r) => ({
          ...r,
          [seqClipKey]: [...(r[seqClipKey] || []).slice(-49), cur],
        }));
        return { ...prevSeq, [seqClipKey]: previous };
      });
      return { ...prevUndo, [seqClipKey]: stack.slice(0, -1) };
    });
  }, [seqClipKey, baseSequence]);

  const handleNleRedo = useCallback(() => {
    setSeqRedoByClip((prevRedo) => {
      const stack = prevRedo[seqClipKey] || [];
      if (stack.length === 0) return prevRedo;
      const next = stack[stack.length - 1];
      setSequenceByClip((prevSeq) => {
        const cur = prevSeq[seqClipKey] ?? baseSequence;
        setSeqUndoByClip((u) => ({
          ...u,
          [seqClipKey]: [...(u[seqClipKey] || []).slice(-49), cur],
        }));
        return { ...prevSeq, [seqClipKey]: next };
      });
      return { ...prevRedo, [seqClipKey]: stack.slice(0, -1) };
    });
  }, [seqClipKey, baseSequence]);

  const handleNleSplitAtTime = useCallback(
    (seqSec: number, opts?: { targetTrack?: SequenceTrackId | "ALL_TARGETED"; altBypassLink?: boolean }) => {
      pushSequenceState((cur) => razorSplitAtTime(cur, seqSec, opts));
    },
    [pushSequenceState]
  );

  const handleNleDeleteSelection = useCallback(
    (
      selectedIds: string[],
      opts?: { mode?: "ripple" | "lift"; deleteCaptionsOnly?: boolean; deleteVideoOnly?: boolean }
    ) => {
      const clipKey = selectedClip?.id || "custom";
      pushSequenceState((cur) => {
        const { state: next, rippleShifts } = deleteSelection(cur, selectedIds, opts);
        if (rippleShifts.length > 0) {
          const shifted = shiftAuxiliaryTracksOnRipple({
            broll: brollPlacementsByClip[clipKey] || [],
            keyframes: panKeyframesByClip[clipKey] || [],
            sfx: sfxCuesByClip[clipKey] || [],
            shifts: rippleShifts,
          });
          setBrollPlacementsByClip((prev) => ({ ...prev, [clipKey]: shifted.broll }));
          setPanKeyframesByClip((prev) => ({ ...prev, [clipKey]: shifted.keyframes }));
          setSfxCuesByClip((prev) => ({ ...prev, [clipKey]: shifted.sfx }));
        }
        return next;
      });
    },
    [pushSequenceState, selectedClip?.id, brollPlacementsByClip, panKeyframesByClip, sfxCuesByClip]
  );

  const handleNleTrimSegmentEdge = useCallback(
    (segId: string, edge: "left" | "right", newSeqSec: number) => {
      pushSequenceState((cur) => rippleTrimSegmentEdge(cur, segId, edge, newSeqSec).state, false);
    },
    [pushSequenceState]
  );

  const handleNleEditCaptionText = useCallback(
    (clipId: string, nextText: string) => {
      pushSequenceState((cur) => editCaptionClipText(cur, clipId, nextText));
    },
    [pushSequenceState]
  );

  const handleNleToggleSegmentLink = useCallback(
    (segId: string) => {
      pushSequenceState((cur) => toggleSegmentLink(cur, segId));
    },
    [pushSequenceState]
  );

  const handleNleRestoreAllWords = useCallback(() => {
    pushSequenceState((cur) => restoreWordsInSequence(cur, cur.deletedWordIds));
  }, [pushSequenceState]);

  const handleNleSetCaptionMode = useCallback(
    (mode: CaptionTrackMode) => {
      pushSequenceState((cur) => setSequenceCaptionMode(cur, mode), false);
    },
    [pushSequenceState]
  );

  const handleNleToggleLinked = useCallback(() => {
    pushSequenceState((cur) => ({ ...cur, linkedSelection: !cur.linkedSelection }), false);
  }, [pushSequenceState]);

  const handleNleUpdateTrackHeader = useCallback(
    (trackId: SequenceTrackId, patch: Partial<TrackHeaderState>) => {
      pushSequenceState(
        (cur) => ({
          ...cur,
          tracks: {
            ...cur.tracks,
            [trackId]: { ...cur.tracks[trackId], ...patch },
          },
        }),
        false
      );
      if (trackId === "A1" && typeof patch.muted === "boolean") {
        setIsPreviewMuted(patch.muted);
      }
    },
    [pushSequenceState]
  );

  const handleStartTimelineResize = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      const bodyEl = workspaceBodyRef.current;
      if (!bodyEl) return;
      const rect = bodyEl.getBoundingClientRect();
      if (rect.height <= 0) return;

      const onMove = (ev: PointerEvent) => {
        const fromBottomPx = rect.bottom - ev.clientY;
        const pct = Math.max(20, Math.min(60, Math.round((fromBottomPx / rect.height) * 1000) / 10));
        setTimelineHeightPct(pct);
        try {
          window.localStorage.setItem("catch.captions.timelineHeightPct", String(pct));
        } catch {}
      };
      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    },
    []
  );

  // YouTube IFrame Fallback Lifecycle (streams YouTube clips in /captions before local MP4 finishes caching)
  useEffect(() => {
    if (mediaAvailable || isLocalSource) {
      if (ytPlayerRef.current) {
        try {
          ytPlayerRef.current.destroy();
        } catch {}
        ytPlayerRef.current = null;
      }
      setYtReady(false);
      return;
    }

    let destroyed = false;
    setYtReady(false);
    setYtFailed(false);

    void loadYouTubeApi().then((apiLoaded) => {
      if (destroyed || !apiLoaded || !window.YT?.Player || !ytMountRef.current) {
        if (!destroyed && !apiLoaded) setYtFailed(true);
        return;
      }

      ytMountRef.current.innerHTML = "";
      const containerNode = document.createElement("div");
      containerNode.className = "w-full h-full pointer-events-none";
      ytMountRef.current.appendChild(containerNode);

      try {
        const initialStartSec = pendingYtSeekRef.current ?? (playheadRef.current > 0 ? playheadRef.current : activeRange.start);
        ytPlayerRef.current = new window.YT.Player(containerNode, {
          width: "100%",
          height: "100%",
          videoId,
          playerVars: {
            autoplay: 0,
            controls: 0,
            modestbranding: 1,
            rel: 0,
            iv_load_policy: 3,
            disablekb: 1,
            fs: 0,
            playsinline: 1,
            enablejsapi: 1,
            origin: typeof window !== "undefined" ? window.location.origin : undefined,
            start: Math.max(0, Math.floor(initialStartSec)),
          },
          events: {
            onReady: () => {
              if (destroyed) return;
              setYtReady(true);
              const seekTarget = pendingYtSeekRef.current ?? playheadRef.current;
              if (seekTarget > 0) {
                try {
                  ytPlayerRef.current?.seekTo(seekTarget, true);
                  setPlayhead(seekTarget);
                } catch {}
              }
              pendingYtSeekRef.current = null;
              if (pendingYtPlayRef.current || isPlayingRef.current) {
                try {
                  ytPlayerRef.current?.playVideo();
                  setIsPlaying(true);
                } catch {}
                pendingYtPlayRef.current = false;
              }
            },
            onStateChange: (event: { data: number }) => {
              if (destroyed) return;
              if (event.data === 1) {
                setIsPlaying(true);
              } else if (event.data === 2 || event.data === 0) {
                setIsPlaying(false);
              }
            },
            onError: () => {
              if (!destroyed) setYtFailed(true);
            },
          },
        });
      } catch {
        if (!destroyed) setYtFailed(true);
      }
    });

    return () => {
      destroyed = true;
      if (ytPlayerRef.current) {
        try {
          ytPlayerRef.current.destroy();
        } catch {}
        ytPlayerRef.current = null;
      }
      setYtReady(false);
    };
  }, [videoId, mediaAvailable, isLocalSource, layout]);

  // Seek player whenever active clip changes
  const seekStage = useCallback(
    (sec: number, sliceIdxHint?: number) => {
      let targetIdx = sliceIdxHint ?? edlTimeline.slices.findIndex((sl) => sec >= sl.srcStart - 0.25 && sec <= sl.srcEnd + 0.2);
      if (targetIdx < 0) targetIdx = 0;
      edlIdxRef.current = targetIdx;
      setActiveEdlSliceIdx(targetIdx);
      setDraftPan(null);
      setPlayhead(sec);
      const sl = edlTimeline.slices[targetIdx];
      const relSec = sl ? Math.max(0, sl.dstOffset + (sec - sl.srcStart)) : 0;
      audioCtrlRef.current?.seek(relSec, musicIdRef.current);
      if (mediaAvailable && videoRef.current) {
        videoRef.current.currentTime = sec;
        if (blurBgVideoRef.current) blurBgVideoRef.current.currentTime = sec;
      } else if (ytPlayerRef.current && ytReady) {
        try {
          ytPlayerRef.current.seekTo(sec, true);
        } catch {}
      } else {
        pendingYtSeekRef.current = sec;
      }
    },
    [edlTimeline.slices, mediaAvailable, ytReady]
  );

  const seekToClipTime = useCallback(
    (clipRelSec: number) => {
      const targetRel = Math.max(0, Math.min(edlTimeline.totalDuration, clipRelSec));
      const slices = edlTimeline.slices;
      for (let i = 0; i < slices.length; i++) {
        const sl = slices[i];
        if (targetRel <= sl.dstOffset + sl.duration + 0.01 || i === slices.length - 1) {
          const offsetInSlice = Math.max(0, Math.min(sl.duration, targetRel - sl.dstOffset));
          seekStage(sl.srcStart + offsetInSlice, i);
          return;
        }
      }
    },
    [edlTimeline.slices, edlTimeline.totalDuration, seekStage]
  );

  useEffect(() => {
    const firstStart = edlTimeline.slices[0]?.srcStart ?? activeRange.start;
    edlIdxRef.current = 0;
    setActiveEdlSliceIdx(0);
    setPlayhead(firstStart);
    if (mediaAvailable && videoRef.current) {
      videoRef.current.currentTime = firstStart;
      if (blurBgVideoRef.current) blurBgVideoRef.current.currentTime = firstStart;
    } else if (ytPlayerRef.current && ytReady) {
      try {
        ytPlayerRef.current.seekTo(firstStart, true);
      } catch {}
    } else {
      pendingYtSeekRef.current = firstStart;
    }
  }, [selectedClipId, customRange?.start]);

  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (mediaAvailable && v) {
      const currentlyPlaying = !v.paused && !v.ended;
      if (currentlyPlaying || isPlaying) {
        v.pause();
        blurBgVideoRef.current?.pause();
        brollVideoRef.current?.pause();
        setIsPlaying(false);
      } else {
        const startPos = edlTimeline.slices[0]?.srcStart ?? activeRange.start;
        const lastSliceEnd = edlTimeline.slices[edlTimeline.slices.length - 1]?.srcEnd ?? activeRange.end;
        const curT = Number.isFinite(v.currentTime) ? v.currentTime : playhead;
        const atClipEnd = curT >= lastSliceEnd - 0.12;
        const inAnySlice = edlTimeline.slices.some((sl) => curT >= sl.srcStart - 0.5 && curT <= sl.srcEnd + 0.5);
        if (!inAnySlice || atClipEnd) {
          edlIdxRef.current = 0;
          setActiveEdlSliceIdx(0);
          setPlayhead(startPos);
          v.currentTime = startPos;
          if (blurBgVideoRef.current) blurBgVideoRef.current.currentTime = startPos;
        }
        setDraftPan(null);
        setIsPlaying(true);
        // Always ensure main video audio is unmuted and at full volume on explicit play
        v.muted = false;
        if (v.volume === 0) v.volume = 1.0;
        const playPromise = v.play();
        if (playPromise && typeof playPromise.catch === "function") {
          playPromise.catch((err: any) => {
            if (err?.name === "NotAllowedError") {
              // Browser autoplay policy blocked unmuted playback; retry muted only for NotAllowedError
              v.muted = true;
              void v.play().catch(() => {
                setIsPlaying(false);
              });
            } else if (err?.name !== "AbortError") {
              setIsPlaying(false);
            }
          });
        }
        void blurBgVideoRef.current?.play().catch(() => {});
      }
      return;
    }

    if (!isLocalSource) {
      if (isPlaying) {
        pendingYtPlayRef.current = false;
        brollVideoRef.current?.pause();
        try {
          ytPlayerRef.current?.pauseVideo();
        } catch {}
        setIsPlaying(false);
      } else {
        const startPos = edlTimeline.slices[0]?.srcStart ?? activeRange.start;
        const lastSliceEnd = edlTimeline.slices[edlTimeline.slices.length - 1]?.srcEnd ?? activeRange.end;
        const atClipEnd = playhead >= lastSliceEnd - 0.12;
        const inAnySlice = edlTimeline.slices.some((sl) => playhead >= sl.srcStart - 0.5 && playhead <= sl.srcEnd + 0.5);
        if (!inAnySlice || atClipEnd) {
          edlIdxRef.current = 0;
          setActiveEdlSliceIdx(0);
          setPlayhead(startPos);
          if (ytPlayerRef.current && ytReady) {
            try {
              ytPlayerRef.current.seekTo(startPos, true);
            } catch {}
          } else {
            pendingYtSeekRef.current = startPos;
          }
        }
        setDraftPan(null);
        if (ytPlayerRef.current && ytReady) {
          try {
            ytPlayerRef.current.playVideo();
          } catch {}
        } else {
          pendingYtPlayRef.current = true;
        }
        setIsPlaying(true);
      }
    }
  }, [mediaAvailable, isLocalSource, isPlaying, ytReady, edlTimeline.slices, activeRange.start, activeRange.end, playhead]);

  // Space & Premiere NLE transport shortcuts are handled centrally in PremiereTimeline (strictly disabled inside inputs)

  const edlWords = useMemo(() => {
    if (!activePreset.burnCaptions) return [];
    const base = compiledSequence.activeWords;
    if (!allCapsText) return base;
    return base.map((w) => ({ ...w, word: String(w.word || "").toUpperCase() }));
  }, [activePreset.burnCaptions, compiledSequence.activeWords, allCapsText]);

  const activeBrollPlacements = useMemo(() => {
    const k = selectedClip?.id || "custom";
    return brollPlacementsByClip[k] || [];
  }, [brollPlacementsByClip, selectedClip?.id]);

  const captionPlan = useMemo(() => {
    if (!activePreset.burnCaptions) {
      return buildCaptionPlan({
        words: [],
        duration: edlTimeline.totalDuration,
        templateId: activePreset.id,
        layout,
      });
    }
    return buildCaptionPlan({
      words: edlWords,
      duration: edlTimeline.totalDuration,
      templateId: activePreset.id,
      layout,
      scale: captionScale,
      offsetXPct: captionOffsetX,
      offsetYPct: captionOffsetY,
      accentColor: captionAccentColor,
      wordOverrides,
      wordPositionOverrides,
      syncOffsetMs,
      brollPlacements: activeBrollPlacements,
    });
  }, [
    activePreset,
    edlWords,
    edlTimeline,
    layout,
    captionScale,
    captionOffsetX,
    captionOffsetY,
    syncOffsetMs,
    captionAccentColor,
    wordOverrides,
    wordPositionOverrides,
    activeBrollPlacements,
  ]);

  const roleByWordKey = useMemo(() => {
    const map = new Map<string, WordRole>();
    for (const ev of captionPlan.events) {
      for (const tok of ev.words) {
        map.set(tok.key, tok.role);
      }
    }
    return map;
  }, [captionPlan]);

  // Resolved Cinema-Grade Zoom Beats mapped cleanly through active EDL
  const effectiveSourceZoomBeats = useMemo<ZoomBeat[]>(() => {
    if (selectedClip?.zoom_beats && selectedClip.zoom_beats.length > 0) {
      return selectedClip.zoom_beats;
    }
    if (selectedClip?.zoom_cut_timestamps && selectedClip.zoom_cut_timestamps.length > 0) {
      return selectedClip.zoom_cut_timestamps.slice(0, 3).map((ts, idx) => ({
        start: Number(ts),
        end: Math.min(activeRange.end, Number(ts) + 4.2),
        peak_scale: idx % 2 === 0 ? 1.12 : 1.14,
        mode: idx % 2 === 0 ? "punch_in" : "slow_push",
        release_mode: "smooth",
      }));
    }
    const dur = Math.max(0, activeRange.end - activeRange.start);
    if (dur < 5) return [];
    const s1 = activeRange.start + dur * 0.18;
    const s2 = activeRange.start + dur * 0.62;
    return [
      {
        start: s1,
        end: Math.min(activeRange.end, s1 + 5.8),
        peak_scale: 1.12,
        mode: dur >= 12 ? "slow_push" : "punch_in",
        release_mode: "smooth",
      },
      ...(dur >= 16
        ? [{ start: s2, end: Math.min(activeRange.end, s2 + 4.2), peak_scale: 1.14, mode: "punch_in" as const, release_mode: "smooth" as const }]
        : []),
    ];
  }, [selectedClip?.zoom_beats, selectedClip?.zoom_cut_timestamps, activeRange.start, activeRange.end]);

  const edlZoomBeats = useMemo(
    () => mapZoomBeatsToEdl(effectiveSourceZoomBeats, edlTimeline.slices, edlTimeline.totalDuration),
    [effectiveSourceZoomBeats, edlTimeline]
  );

  // High-precision 60fps playhead sync using requestAnimationFrame (avoids 250ms <video> onTimeUpdate lag)
  const syncPlaybackAtTime = useCallback(
    (current: number, pauseMedia: () => void, seekMedia: (sec: number) => void) => {
      setPlayhead(current);
      if (blurBgVideoRef.current && Math.abs(blurBgVideoRef.current.currentTime - current) > 0.12) {
        blurBgVideoRef.current.currentTime = current;
      }
      const slices = edlTimeline.slices;
      const curSliceForAudio = slices[edlIdxRef.current] || slices[0];
      const audioRelSec = curSliceForAudio
        ? Math.max(0, curSliceForAudio.dstOffset + (current - curSliceForAudio.srcStart))
        : Math.max(0, current - activeRange.start);
      audioCtrlRef.current?.syncFrame(audioRelSec, musicIdRef.current, sfxCuesRef.current);
      if (slices.length > 1) {
        const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
        const curSlice = slices[edlIdxRef.current] || slices[0];
        if (
          nowMs >= seekGuardUntilRef.current &&
          !(current >= curSlice.srcStart - 0.12 && current <= curSlice.srcEnd + 0.15)
        ) {
          const matched = slices.findIndex((s) => current >= s.srcStart - 0.12 && current <= s.srcEnd + 0.12);
          if (matched >= 0 && matched !== edlIdxRef.current) {
            edlIdxRef.current = matched;
            setActiveEdlSliceIdx(matched);
          }
        }
        const seg = slices[edlIdxRef.current] || slices[0];
        if (seg && nowMs >= seekGuardUntilRef.current && current >= seg.srcEnd - 0.025) {
          const nextIdx = edlIdxRef.current + 1;
          if (nextIdx < slices.length) {
            seekGuardUntilRef.current = nowMs + 240;
            edlIdxRef.current = nextIdx;
            setActiveEdlSliceIdx(nextIdx);
            seekMedia(slices[nextIdx].srcStart);
          } else if (loop) {
            seekGuardUntilRef.current = nowMs + 240;
            edlIdxRef.current = 0;
            setActiveEdlSliceIdx(0);
            seekMedia(slices[0].srcStart);
          } else {
            pauseMedia();
            blurBgVideoRef.current?.pause();
            setIsPlaying(false);
          }
        }
      } else if (current >= activeRange.end - 0.04) {
        if (loop) {
          seekMedia(activeRange.start);
        } else {
          pauseMedia();
          blurBgVideoRef.current?.pause();
          setIsPlaying(false);
        }
      }
    },
    [edlTimeline.slices, activeRange.start, activeRange.end, loop]
  );

  const syncPlaybackFrame = useCallback(
    (v: HTMLVideoElement) => {
      syncPlaybackAtTime(
        v.currentTime,
        () => v.pause(),
        (sec) => {
          v.currentTime = sec;
        }
      );
    },
    [syncPlaybackAtTime]
  );

  useEffect(() => {
    if (!isPlaying) return;
    let rafId = 0;
    const tick = () => {
      if (mediaAvailable) {
        const v = videoRef.current;
        if (v && !v.paused && !v.ended) {
          syncPlaybackFrame(v);
        }
      } else if (ytPlayerRef.current && ytReady) {
        try {
          const state = ytPlayerRef.current.getPlayerState?.();
          if (state === 1) {
            const t = ytPlayerRef.current.getCurrentTime();
            if (typeof t === "number" && !Number.isNaN(t)) {
              syncPlaybackAtTime(
                t,
                () => ytPlayerRef.current?.pauseVideo(),
                (sec) => ytPlayerRef.current?.seekTo(sec, true)
              );
            }
          }
        } catch {}
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [isPlaying, mediaAvailable, ytReady, syncPlaybackFrame, syncPlaybackAtTime]);

  const currentEdlSec = useMemo(
    () => mapSourceTimeToEdl(playhead, activeEdlSliceIdx, edlTimeline.slices),
    [playhead, activeEdlSliceIdx, edlTimeline.slices]
  );

  const activeClipKey = selectedClip?.id || "custom";
  const activeSfxCues = useMemo(() => sfxCuesByClip[activeClipKey] || [], [sfxCuesByClip, activeClipKey]);
  sfxCuesRef.current = activeSfxCues;

  // Web Audio API multi-track preview lifecycle, catalog hydration & live gain/play sync
  const fetchAudioLibrary = useCallback(async () => {
    try {
      const res = await apiFetch("/api/audio/library");
      if (res.ok) {
        const data = (await res.json()) as AudioLibraryResponse;
        setAudioLibrary(data);
      }
    } catch {}
  }, []);

  const fetchBrollLibrary = useCallback(async () => {
    if (!videoId) return;
    try {
      const res = await apiFetch(`/api/broll/${encodeURIComponent(videoId)}`);
      if (res.ok) {
        const data = await safeJson(res);
        if (Array.isArray(data?.assets)) {
          setBrollAssets(data.assets as BrollAsset[]);
        }
      }
    } catch {}
  }, [videoId]);

  useEffect(() => {
    if (!audioCtrlRef.current) {
      audioCtrlRef.current = new AudioMixPreviewController();
    }
    void fetchAudioLibrary();
    void fetchBrollLibrary();
    return () => {
      audioCtrlRef.current?.dispose();
      audioCtrlRef.current = null;
    };
  }, [fetchAudioLibrary, fetchBrollLibrary]);

  const brollDurationsById = useMemo(() => {
    const map: Record<string, number> = {};
    for (const a of brollAssets) {
      if (a.asset_id && a.duration_sec > 0) map[a.asset_id] = a.duration_sec;
    }
    return map;
  }, [brollAssets]);

  const activeBrollState = useMemo(
    () => evaluateBrollAtTime(currentEdlSec, activeBrollPlacements, brollDurationsById),
    [currentEdlSec, activeBrollPlacements, brollDurationsById]
  );

  const activeBrollAssetId = activeBrollState?.active.asset_id ?? null;
  const activeBrollMediaType = activeBrollState?.active.media_type ?? null;
  const activeBrollTargetSec = activeBrollState?.assetTimeSec ?? 0;

  useEffect(() => {
    const bv = brollVideoRef.current;
    if (!bv) return;
    if (!activeBrollAssetId || activeBrollMediaType !== "video") {
      if (!bv.paused) bv.pause();
      return;
    }
    // Only seek once metadata is loaded and never thrash while a seek is already in flight
    if (bv.readyState >= 1 && !bv.seeking) {
      const drift = Math.abs((bv.currentTime || 0) - activeBrollTargetSec);
      if ((!isPlaying && drift > 0.08) || (isPlaying && drift > 0.45)) {
        try {
          bv.currentTime = activeBrollTargetSec;
        } catch {}
      }
    }
    if (isPlaying && bv.paused && bv.readyState >= 2) {
      void bv.play().catch(() => {});
    } else if (!isPlaying && !bv.paused) {
      bv.pause();
    }
  }, [activeBrollAssetId, activeBrollMediaType, activeBrollTargetSec, isPlaying]);

  useEffect(() => {
    audioCtrlRef.current?.setMusicVolumeDb(musicVolumeDb);
  }, [musicVolumeDb]);

  useEffect(() => {
    const ctrl = audioCtrlRef.current;
    if (!ctrl) return;
    void ctrl.preloadAssets([musicId, ...activeSfxCues.map((c) => c.asset_id)]);
    void ctrl.syncPlayState(isPlaying, musicId, currentEdlSec);
  }, [isPlaying, musicId, activeSfxCues]);
  const panKeyframes = useMemo(
    () => normalizePanKeyframes(panKeyframesByClip[activeClipKey], edlTimeline.totalDuration),
    [panKeyframesByClip, activeClipKey, edlTimeline.totalDuration]
  );
  const hasManualKeyframes = panKeyframes.length > 0;
  const nearestKeyframe = useMemo(
    () => findNearestPanKeyframe(currentEdlSec, panKeyframes, 0.15),
    [currentEdlSec, panKeyframes]
  );
  const activeCamera = useMemo(() => {
    if (!isPlaying && !nearestKeyframe && draftPan && Math.abs(draftPan.time - currentEdlSec) <= 0.15) {
      return { x: draftPan.x, y: draftPan.y, scale: draftPan.scale };
    }
    return evaluateCameraAtTime(currentEdlSec, panKeyframes, {
      x: cropX,
      y: cropY,
      scale: videoScale,
    });
  }, [isPlaying, nearestKeyframe, draftPan, currentEdlSec, panKeyframes, cropX, cropY, videoScale]);
  const activePanX = activeCamera.x;
  const activePanY = activeCamera.y;
  const activeCameraScale = activeCamera.scale;

  const updateCameraValue = useCallback(
    (patch: { x?: number; y?: number; scale?: number }, targetKfId?: string | null) => {
      const nextX =
        patch.x !== undefined
          ? Math.round(Math.max(0, Math.min(1, patch.x)) * 1000) / 1000
          : activeCamera.x;
      const nextY =
        patch.y !== undefined
          ? Math.round(Math.max(0, Math.min(1, patch.y)) * 1000) / 1000
          : activeCamera.y;
      const nextScale =
        patch.scale !== undefined
          ? Math.round(Math.max(MIN_CAMERA_SCALE, Math.min(MAX_CAMERA_SCALE, patch.scale)) * 100) / 100
          : activeCamera.scale;

      if (patch.x !== undefined) setCropX(nextX);
      if (patch.y !== undefined) setCropY(nextY);
      if (patch.scale !== undefined) setVideoScale(nextScale);

      const kfId = targetKfId !== undefined ? targetKfId : nearestKeyframe?.id;
      if (kfId) {
        setDraftPan(null);
        setPanKeyframesByClip((prev) => ({
          ...prev,
          [activeClipKey]: (prev[activeClipKey] || []).map((k) =>
            k.id === kfId
              ? { ...k, crop_x_ratio: nextX, crop_y_ratio: nextY, scale: nextScale }
              : k
          ),
        }));
      } else {
        setDraftPan({ time: currentEdlSec, x: nextX, y: nextY, scale: nextScale });
      }
    },
    [activeCamera.x, activeCamera.y, activeCamera.scale, nearestKeyframe?.id, activeClipKey, currentEdlSec]
  );

  const updatePanValue = useCallback(
    (rawPct: number, targetKfId?: string | null) => {
      updateCameraValue({ x: rawPct }, targetKfId);
    },
    [updateCameraValue]
  );

  const handleResetFraming = useCallback(() => {
    updateCameraValue({ x: 0.5, y: 0.5, scale: 1.0 });
  }, [updateCameraValue]);

  const handleLockKeyframeHere = useCallback(() => {
    const tClip = Math.round(Math.max(0, Math.min(edlTimeline.totalDuration, currentEdlSec)) * 10) / 10;
    const srcX =
      !nearestKeyframe && draftPan && Math.abs(draftPan.time - currentEdlSec) <= 0.15
        ? draftPan.x
        : activeCamera.x;
    const srcY =
      !nearestKeyframe && draftPan && Math.abs(draftPan.time - currentEdlSec) <= 0.15
        ? draftPan.y
        : activeCamera.y;
    const srcScale =
      !nearestKeyframe && draftPan && Math.abs(draftPan.time - currentEdlSec) <= 0.15
        ? draftPan.scale
        : activeCamera.scale;
    const panX = Math.round(Math.max(0, Math.min(1, srcX)) * 1000) / 1000;
    const panY = Math.round(Math.max(0, Math.min(1, srcY)) * 1000) / 1000;
    const sc = Math.round(Math.max(MIN_CAMERA_SCALE, Math.min(MAX_CAMERA_SCALE, srcScale)) * 100) / 100;
    setDraftPan(null);
    setPanKeyframesByClip((prev) => {
      const existing = prev[activeClipKey] || [];
      const near = findNearestPanKeyframe(tClip, existing, 0.15);
      if (near) {
        return {
          ...prev,
          [activeClipKey]: existing.map((k) =>
            k.id === near.id
              ? { ...k, time_sec: tClip, crop_x_ratio: panX, crop_y_ratio: panY, scale: sc }
              : k
          ),
        };
      }
      const nextKf: PanKeyframe = {
        id: `kf_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        time_sec: tClip,
        crop_x_ratio: panX,
        crop_y_ratio: panY,
        scale: sc,
        transition: "ease",
      };
      return {
        ...prev,
        [activeClipKey]: normalizePanKeyframes([...existing, nextKf], edlTimeline.totalDuration),
      };
    });
  }, [edlTimeline.totalDuration, currentEdlSec, nearestKeyframe, draftPan, activeCamera, activeClipKey]);

  const handleToggleKeyframeTransition = useCallback(
    (kfId: string) => {
      setPanKeyframesByClip((prev) => ({
        ...prev,
        [activeClipKey]: (prev[activeClipKey] || []).map((k) => {
          if (k.id !== kfId) return k;
          const nextTr = k.transition === "ease" ? "smooth" : k.transition === "smooth" ? "cut" : "ease";
          return { ...k, transition: nextTr };
        }),
      }));
    },
    [activeClipKey]
  );

  const handleJumpKeyframe = useCallback(
    (dir: -1 | 1) => {
      if (panKeyframes.length === 0) return;
      const eps = 0.08;
      const target =
        dir < 0
          ? [...panKeyframes].reverse().find((k) => k.time_sec < currentEdlSec - eps)
          : panKeyframes.find((k) => k.time_sec > currentEdlSec + eps);
      if (target) {
        seekToClipTime(target.time_sec);
        setCropX(target.crop_x_ratio);
        setCropY(target.crop_y_ratio ?? 0.5);
        setVideoScale(target.scale ?? 1.0);
      }
    },
    [panKeyframes, currentEdlSec, seekToClipTime]
  );

  const handleDeleteKeyframe = useCallback(
    (kfId: string) => {
      setPanKeyframesByClip((prev) => ({
        ...prev,
        [activeClipKey]: (prev[activeClipKey] || []).filter((k) => k.id !== kfId),
      }));
    },
    [activeClipKey]
  );

  const handleClearKeyframes = useCallback(() => {
    setPanKeyframesByClip((prev) => ({
      ...prev,
      [activeClipKey]: [],
    }));
  }, [activeClipKey]);

  const liveZoomScale = useMemo(
    () => (autoZoomCuts ? computeZoomScaleAtTime(edlZoomBeats, currentEdlSec) : 1.0),
    [autoZoomCuts, edlZoomBeats, currentEdlSec]
  );
  const totalVideoZoom = activeCameraScale * liveZoomScale;

  const flatPosterBeats = useMemo(() => {
    if (!activePreset.burnCaptions) return [];
    const syncSec = Math.max(-0.2, Math.min(0.2, (syncOffsetMs || 0) / 1000));
    const rawBeats = buildPosterCardsForBroll({
      words: edlWords,
      duration: edlTimeline.totalDuration,
      layout,
      brollPlacements: activeBrollPlacements,
      syncOffsetMs: 0,
    });
    return rawBeats.map((b) => {
      const bs = Math.max(0, b.start - CAPTION_LEAD_SEC + syncSec);
      const be = Math.min(edlTimeline.totalDuration, Math.max(bs + 0.22, b.end - CAPTION_LEAD_SEC + syncSec));
      return {
        ...b,
        start: Math.round(bs * 1000) / 1000,
        end: Math.round(be * 1000) / 1000,
        words: b.words.map((w) => {
          const ws = Math.max(0, w.start - CAPTION_LEAD_SEC + syncSec);
          const we = Math.max(ws + 0.04, w.end - CAPTION_LEAD_SEC + syncSec);
          return { ...w, start: Math.round(ws * 1000) / 1000, end: Math.round(we * 1000) / 1000 };
        }),
        lines: b.lines.map((ln) => ({
          ...ln,
          tokens: ln.tokens.map((tok) => {
            const ts = Math.max(0, tok.start - CAPTION_LEAD_SEC + syncSec);
            const te = Math.max(ts + 0.04, tok.end - CAPTION_LEAD_SEC + syncSec);
            return { ...tok, start: Math.round(ts * 1000) / 1000, end: Math.round(te * 1000) / 1000 };
          }),
        })),
      };
    });
  }, [activePreset.burnCaptions, edlWords, edlTimeline.totalDuration, layout, activeBrollPlacements, syncOffsetMs]);

  const activeFlatPosterBeat = useMemo(() => {
    if (!activePreset.burnCaptions || !flatPosterBeats.length) return null;
    return flatPosterBeats.find((b) => currentEdlSec >= b.start && currentEdlSec <= b.end) || null;
  }, [activePreset.burnCaptions, flatPosterBeats, currentEdlSec]);

  const activeCaptionEvent = useMemo(() => {
    if (!activePreset.burnCaptions || activeFlatPosterBeat) return null;
    return captionPlan.events.find((e) => currentEdlSec >= e.start && currentEdlSec <= e.end) || null;
  }, [activePreset.burnCaptions, activeFlatPosterBeat, captionPlan.events, currentEdlSec]);

  const selectClip = (clip: Clip) => {
    setCustomRange(null);
    setSelectedClipId(clip.id);
    const urlObj = new URL(window.location.href);
    urlObj.searchParams.set("clip", clip.id);
    urlObj.searchParams.delete("start");
    urlObj.searchParams.delete("end");
    window.history.replaceState({}, "", urlObj.toString());
  };

  const updateBounds = (newStart: number, newEnd: number) => {
    if (newEnd <= newStart) return;
    const prevStart = activeRange.start;
    const s = Math.round(newStart * 10) / 10;
    const e = Math.round(newEnd * 10) / 10;
    const newNetDur = Math.max(0.5, e - s);
    const clipKey = selectedClip?.id || "custom";

    if (selectedClip) {
      setAnalysis((prev) =>
        prev
          ? {
              ...prev,
              clips: prev.clips.map((c) =>
                c.id === selectedClip.id ? syncClipBodyEditSegments(c, s, e) : c
              ),
            }
          : prev
      );
    } else {
      setCustomRange({ start: s, end: e });
    }

    if (Math.abs(s - prevStart) > 0.01 || newNetDur < activeRange.end - activeRange.start) {
      setSfxCuesByClip((prev) => {
        const cur = prev[clipKey];
        if (!cur || cur.length === 0) return prev;
        return { ...prev, [clipKey]: reclampSfxCuesAfterTrim(cur, prevStart, s, newNetDur) };
      });
      setBrollPlacementsByClip((prev) => {
        const cur = prev[clipKey];
        if (!cur || cur.length === 0) return prev;
        return { ...prev, [clipKey]: reclampBrollAfterTrim(cur, prevStart, s, newNetDur) };
      });
    }

    if (playheadRef.current < s || playheadRef.current > e) {
      seekStage(Math.max(s, Math.min(e, playheadRef.current)));
    }
  };

  const updateSelectedClipHeadline = (hl: string) => {
    if (!selectedClip) return;
    setAnalysis((prev) =>
      prev ? { ...prev, clips: prev.clips.map((c) => (c.id === selectedClip.id ? { ...c, headline: hl } : c)) } : prev
    );
  };

  const handleToggleAutoZoom = async (enabled: boolean) => {
    setAutoZoomCuts(enabled);
    if (!enabled || !selectedClip || (selectedClip.zoom_beats && selectedClip.zoom_beats.length > 0)) return;
    setIsFetchingZoomBeats(true);
    try {
      const res = await apiFetch("/api/clips/zoom-beats", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          videoId,
          start: selectedClip.start,
          end: selectedClip.end,
          zoomCutTimestamps: selectedClip.zoom_cut_timestamps || [],
        }),
      });
      const data = await safeJson(res);
      if (res.ok && Array.isArray(data?.zoom_beats) && data.zoom_beats.length > 0) {
        setAnalysis((prev) =>
          prev
            ? {
                ...prev,
                clips: prev.clips.map((c) => (c.id === selectedClip.id ? { ...c, zoom_beats: data.zoom_beats } : c)),
              }
            : prev
        );
      }
    } catch {
      // Heuristic effectiveSourceZoomBeats handles fallback seamlessly
    } finally {
      setIsFetchingZoomBeats(false);
    }
  };

  const handleRunPacingCuts = async () => {
    if (isGeneratingPacing) return;
    setIsGeneratingPacing(true);
    try {
      const hookSegments = selectedClip
        ? (selectedClip.edit_segments || []).filter((s) => s.role === "hook" && selectedClip.stitched_hook_enabled !== false)
        : [];
      const hasEdits = Object.keys(editedSegments).length > 0;
      const res = await apiFetch("/api/clips/pacing-cuts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          videoId,
          clipId: selectedClip?.id,
          start: activeRange.start,
          end: activeRange.end,
          hookSegments,
          segmentsOverride: hasEdits ? effectiveSegments : undefined,
          wordsOverride: canonicalSourceWords,
        }),
      });
      const data = await safeJson(res);
      if (!res.ok) throw new Error(data?.detail || `HTTP ${res.status}`);
      if (selectedClip) {
        setAnalysis((prev) =>
          prev
            ? {
                ...prev,
                clips: prev.clips.map((c) =>
                  c.id === selectedClip.id
                    ? {
                        ...c,
                        edit_segments: data.edit_segments,
                        excised_spans: data.excised_spans,
                        net_duration: data.net_duration,
                      }
                    : c
                ),
              }
            : prev
        );
        setPacingStatsByClip((prev) => ({
          ...prev,
          [selectedClip.id]: {
            removedSec: Number(data.removed_sec || 0),
            cutCount: Number(data.cut_count || 0),
          },
        }));
      }
      setTightenCuts(true);
      if (Number(data.cut_count || 0) > 0) {
        toast.success(`Tightened ${data.cut_count} cuts (-${Number(data.removed_sec || 0).toFixed(1)}s dead air/fluff)`);
      } else {
        toast.info("Clip pacing is already tight!");
      }
    } catch (err: any) {
      toast.error(err?.message || "Failed to generate AI pacing cuts");
    } finally {
      setIsGeneratingPacing(false);
    }
  };

  const handleResetPacingCuts = () => {
    if (!selectedClip) return;
    const hookSegs = (selectedClip.edit_segments || []).filter((s) => s.role === "hook");
    setAnalysis((prev) =>
      prev
        ? {
            ...prev,
            clips: prev.clips.map((c) =>
              c.id === selectedClip.id
                ? {
                    ...c,
                    excised_spans: [],
                    edit_segments:
                      hookSegs.length > 0
                        ? [...hookSegs, { start: c.start, end: c.end, role: "body" as const }]
                        : undefined,
                    net_duration: Math.round((c.end - c.start) * 100) / 100,
                  }
                : c
            ),
          }
        : prev
    );
    setPacingStatsByClip((prev) => {
      const next = { ...prev };
      delete next[selectedClip.id];
      return next;
    });
    setTightenCuts(false);
    toast.success("Restored original continuous pacing");
  };

  const handleUploadBrollFiles = async (files: FileList | null) => {
    if (!files || files.length === 0 || !videoId) return;
    setIsUploadingBroll(true);
    try {
      const added: BrollAsset[] = [];
      for (const f of Array.from(files)) {
        const res = await apiFetch(
          `/api/broll/upload?videoId=${encodeURIComponent(videoId)}&filename=${encodeURIComponent(f.name)}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/octet-stream" },
            body: f,
          }
        );
        const data = await safeJson(res);
        if (!res.ok) throw new Error(data?.detail || `HTTP ${res.status}`);
        if (data?.asset) added.push(data.asset as BrollAsset);
        else if (Array.isArray(data?.assets)) added.push(...(data.assets as BrollAsset[]));
      }
      setBrollAssets((prev) => [...prev, ...added]);
      toast.success(`Added ${added.length} B-Roll ${added.length === 1 ? "asset" : "assets"}`);
    } catch (err: any) {
      toast.error(err?.message || "Failed to upload B-Roll");
    } finally {
      setIsUploadingBroll(false);
    }
  };

  const handleUpdateBrollLabel = async (assetId: string, label: string) => {
    try {
      const encoded = assetId.split("/").map(encodeURIComponent).join("/");
      const res = await apiFetch(`/api/broll/item/${encoded}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label }),
      });
      const data = await safeJson(res);
      if (res.ok && data?.asset) {
        setBrollAssets((prev) => prev.map((a) => (a.asset_id === assetId ? data.asset : a)));
      }
    } catch {}
    setEditingBrollId(null);
  };

  const handleToggleBrollPlainBg = async (asset: BrollAsset) => {
    const nextPlain = !Boolean(asset.is_plain_background);
    const tone = asset.background_tone || "dark";
    setBrollAssets((prev) =>
      prev.map((a) => (a.asset_id === asset.asset_id ? { ...a, is_plain_background: nextPlain } : a))
    );
    setBrollPlacementsByClip((prev) => {
      const next: Record<string, BrollPlacement[]> = {};
      for (const [k, arr] of Object.entries(prev)) {
        next[k] = arr.map((p) =>
          p.asset_id === asset.asset_id
            ? { ...p, is_plain_background: nextPlain, background_tone: tone, dim_opacity: nextPlain ? 0 : 0.25 }
            : p
        );
      }
      return next;
    });
    try {
      const encoded = asset.asset_id.split("/").map(encodeURIComponent).join("/");
      const res = await apiFetch(`/api/broll/item/${encoded}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ is_plain_background: nextPlain, background_tone: tone }),
      });
      const data = await safeJson(res);
      if (res.ok && data?.asset) {
        setBrollAssets((prev) => prev.map((a) => (a.asset_id === asset.asset_id ? data.asset : a)));
      }
    } catch {}
  };

  const handlePlaceSingleBrollAsset = (asset: BrollAsset) => {
    const netDur = Math.max(1.0, edlTimeline.totalDuration || 4.0);
    const startT = Math.max(0, Math.min(Math.max(0, netDur - 1.2), Math.round(currentEdlSec * 10) / 10));
    const desiredDur = asset.media_type === "image" ? 3.0 : Math.min(3.5, asset.duration_sec || 3.0);
    const endT = Math.min(netDur, Math.max(startT + 0.8, Math.round((startT + desiredDur) * 10) / 10));
    const newId = `br_${Date.now().toString(36)}`;
    const newPlacement: BrollPlacement = {
      id: newId,
      asset_id: asset.asset_id,
      filename: asset.filename,
      label: asset.label,
      media_type: asset.media_type,
      is_plain_background: asset.is_plain_background,
      background_tone: asset.background_tone,
      avg_luminance: asset.avg_luminance,
      url: asset.url,
      thumb_url: asset.thumb_url,
      timeline_start: startT,
      timeline_end: endT,
      source_start: 0,
      transition: "cut",
      dim_opacity: asset.is_plain_background ? 0 : 0.25,
      mute_audio: true,
    };
    setBrollPlacementsByClip((prev) => ({
      ...prev,
      [activeClipKey]: [...(prev[activeClipKey] || []), newPlacement].sort((a, b) => a.timeline_start - b.timeline_start),
    }));
    setSelectedBrollId(newId);
    toast.success(`Placed ${asset.label || asset.filename}`);
  };

  const handleRunPosterTextPlan = async (
    placement: BrollPlacement,
    overrideCasing?: "lowercase" | "as_spoken" | "upper"
  ) => {
    if (placement.media_type !== "image") return;
    const winStart = Math.max(0, Number(placement.timeline_start ?? 0));
    const winEnd = Math.min(edlTimeline.totalDuration, Number(placement.timeline_end ?? 0));
    const winWords = edlWords
      .map((w, idx) => {
        const rawId = (w as { id?: number }).id;
        return {
          id: typeof rawId === "number" ? rawId : idx,
          word: String(w.word || "").trim(),
          start: Number(w.start ?? 0),
          end: Number(w.end ?? 0),
        };
      })
      .filter((w) => {
        if (!w.word) return false;
        const mid = 0.5 * (w.start + w.end);
        return mid >= winStart - 0.03 && mid <= winEnd + 0.05;
      });
    if (!winWords.length) return;

    const { playResX, playResY } = resolvePosterCanvas(layout);
    const assetMatch = brollAssets.find((a) => a.asset_id === placement.asset_id);
    const lum = placement.avg_luminance ?? assetMatch?.avg_luminance;
    const cfg = normalizePosterConfig(placement.flat_poster, lum);
    const clipKeySnap = activeClipKey;

    setIsPlanningPosterId(placement.id);
    try {
      const res = await apiFetch("/api/clips/poster-text-plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          videoId,
          placement_id: placement.id,
          timeline_start: winStart,
          timeline_end: winEnd,
          words: winWords,
          canvas_width: playResX,
          canvas_height: playResY,
          casing: overrideCasing || cfg.casing || "lowercase",
          style_hint: "staircase_left",
        }),
      });
      const data = await safeJson(res);
      if (res.ok && Array.isArray(data?.cards) && data.cards.length > 0) {
        setBrollPlacementsByClip((prev) => ({
          ...prev,
          [clipKeySnap]: (prev[clipKeySnap] || []).map((p) =>
            p.id === placement.id
              ? {
                  ...p,
                  poster_plan: {
                    placement_id: String(data.placement_id || placement.id),
                    cards: data.cards,
                    source: data.source,
                  },
                }
              : p
          ),
        }));
      }
    } catch {}
    finally {
      setIsPlanningPosterId((cur) => (cur === placement.id ? null : cur));
    }
  };

  const handleUpdateFlatPoster = (placementId: string, updater: (prevCfg: FlatPosterConfig, placement: BrollPlacement) => FlatPosterConfig) => {
    let triggerPlanFor: BrollPlacement | null = null;
    setBrollPlacementsByClip((prev) => ({
      ...prev,
      [activeClipKey]: (prev[activeClipKey] || []).map((p) => {
        if (p.id !== placementId || p.media_type !== "image") return p;
        const assetMatch = brollAssets.find((a) => a.asset_id === p.asset_id);
        const lum = p.avg_luminance ?? assetMatch?.avg_luminance;
        const baseCfg = normalizePosterConfig(
          p.flat_poster || (preferredFlatPosterColor ? { text_color: preferredFlatPosterColor } : undefined),
          lum
        );
        const nextCfg = updater(baseCfg, p);
        const updated: BrollPlacement = {
          ...p,
          avg_luminance: lum,
          dim_opacity: nextCfg.enabled ? 0 : p.is_plain_background ? 0 : 0.25,
          flat_poster: nextCfg,
        };
        if (nextCfg.enabled && !p.flat_poster?.enabled && !p.poster_plan?.cards?.length) {
          triggerPlanFor = updated;
        }
        return updated;
      }),
    }));
    if (triggerPlanFor) {
      void handleRunPosterTextPlan(triggerPlanFor);
    }
  };

  const handleDeleteBrollAsset = async (assetId: string) => {
    try {
      const encoded = assetId.split("/").map(encodeURIComponent).join("/");
      await apiFetch(`/api/broll/item/${encoded}`, { method: "DELETE" });
      setBrollAssets((prev) => prev.filter((a) => a.asset_id !== assetId));
      setBrollPlacementsByClip((prev) => ({
        ...prev,
        [activeClipKey]: (prev[activeClipKey] || []).filter((p) => p.asset_id !== assetId),
      }));
    } catch {}
  };

  const handleRunBrollPlan = async () => {
    if (isPlanningBroll) return;
    if (brollAssets.length === 0) {
      brollInputRef.current?.click();
      return;
    }
    setIsPlanningBroll(true);
    try {
      const hasEdits = Object.keys(editedSegments).length > 0;
      const cutTs = edlTimeline.slices.length > 1
        ? edlTimeline.slices.slice(1).map((s) => Number(s.dstOffset.toFixed(3)))
        : [];
      const res = await apiFetch("/api/clips/broll-plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          videoId,
          clipId: selectedClip?.id,
          start: activeRange.start,
          end: activeRange.end,
          editSegments: activeEdl,
          cutTimestamps: cutTs,
          wordsOverride: canonicalSourceWords,
          segmentsOverride: hasEdits || allCapsText ? effectiveSegments : undefined,
        }),
      });
      const data = await safeJson(res);
      if (!res.ok) throw new Error(data?.detail || `HTTP ${res.status}`);
      const placed = Array.isArray(data?.broll_placements) ? (data.broll_placements as BrollPlacement[]) : [];
      setBrollPlacementsByClip((prev) => ({ ...prev, [activeClipKey]: placed }));
      if (placed.length > 0) {
        toast.success(`Placed ${placed.length} contextual B-Roll cutaways`);
      } else {
        toast.info("No B-Roll slots placed for this clip length.");
      }
    } catch (err: any) {
      toast.error(err?.message || "B-Roll AI placement failed");
    } finally {
      setIsPlanningBroll(false);
    }
  };

  const handleResetOriginalHook = () => {
    if (!selectedClip) return;
    setAnalysis((prev) =>
      prev
        ? {
            ...prev,
            clips: prev.clips.map((c) => {
              if (c.id !== selectedClip.id) return c;
              const bodyOnly = (c.edit_segments || []).filter((s) => s.role !== "hook");
              return {
                ...c,
                is_stitched: false,
                stitched_hook_enabled: false,
                stitched_hook_id: undefined,
                stitched_hook_text: undefined,
                hook: c.native_hook || c.hook,
                edit_segments: bodyOnly.length > 0 ? bodyOnly : [{ start: c.start, end: c.end, role: "body" as const }],
              };
            }),
          }
        : prev
    );
    seekStage(selectedClip.start, 0);
    toast.success("Restored original opening");
  };

  const handleSwapSmartHook = async () => {
    if (!selectedClip || isFetchingHooks) return;
    const clipKey = selectedClip.id;
    let candidates = hookCandidatesByClip[clipKey];
    if (!candidates || candidates.length === 0) {
      setIsFetchingHooks(true);
      try {
        const res = await apiFetch("/api/clips/hooks", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            videoId,
            clipId: selectedClip.id,
            start: selectedClip.start,
            end: selectedClip.end,
            title: selectedClip.title,
          }),
        });
        const data = await safeJson(res);
        if (!res.ok) throw new Error(data?.detail || `HTTP ${res.status}`);
        candidates = data?.hook_candidates || [];
        setHookCandidatesByClip((prev) => ({ ...prev, [clipKey]: candidates || [] }));
      } catch (err: any) {
        toast.error(err?.message || "Could not extract hook candidates");
        setIsFetchingHooks(false);
        return;
      } finally {
        setIsFetchingHooks(false);
      }
    }
    if (!candidates || candidates.length === 0) {
      toast.info("No stronger cold-open hooks found for this clip.");
      return;
    }
    const nextIdx = selectedClip.is_stitched ? ((hookCycleIdxByClip[clipKey] ?? -1) + 1) % candidates.length : 0;
    const chosen = candidates[nextIdx];
    setHookCycleIdxByClip((prev) => ({ ...prev, [clipKey]: nextIdx }));
    setAnalysis((prev) =>
      prev
        ? {
            ...prev,
            clips: prev.clips.map((c) => {
              if (c.id !== selectedClip.id) return c;
              const body = (c.edit_segments || [{ start: c.start, end: c.end, role: "body" as const }]).filter(
                (s) => s.role !== "hook"
              );
              return {
                ...c,
                native_hook: c.native_hook || c.hook,
                is_stitched: true,
                stitched_hook_enabled: true,
                stitched_hook_id: chosen.id,
                stitched_hook_source_time: chosen.start,
                stitched_hook_text: chosen.hook_text,
                hook: chosen.hook_text,
                edit_segments: [
                  { start: chosen.start, end: chosen.end, role: "hook", cut_reason: chosen.source_type },
                  ...body,
                ],
              };
            }),
          }
        : prev
    );
    seekStage(chosen.start, 0);
    toast.success(
      chosen.source_type === "internal_cold_open"
        ? `Cold-open hook #${nextIdx + 1} pulled to start`
        : `Hook Bank opener #${nextIdx + 1} applied`
    );
  };

  const toggleStitchedHook = () => {
    if (!selectedClip) return;
    setAnalysis((prev) =>
      prev
        ? {
            ...prev,
            clips: prev.clips.map((c) =>
              c.id === selectedClip.id ? { ...c, stitched_hook_enabled: c.stitched_hook_enabled === false } : c
            ),
          }
        : prev
    );
  };

  const swapHook = (hook: HookBankItem) => {
    if (!selectedClip) return;
    setAnalysis((prev) =>
      prev
        ? {
            ...prev,
            clips: prev.clips.map((c) => {
              if (c.id !== selectedClip.id) return c;
              const body = (c.edit_segments || [{ start: c.start, end: c.end, role: "body" as const }]).filter(
                (s) => s.role !== "hook"
              );
              return {
                ...c,
                native_hook: c.native_hook || c.hook,
                is_stitched: true,
                stitched_hook_enabled: true,
                stitched_hook_id: hook.id,
                stitched_hook_source_time: hook.start,
                stitched_hook_text: hook.hook_text,
                hook: hook.hook_text,
                edit_segments: [{ start: hook.start, end: hook.end, role: "hook", cut_reason: "stitched_hook" }, ...body],
              };
            }),
          }
        : prev
    );
    seekStage(hook.start, 0);
    toast.success("Hook swapped");
  };

  const handleUploadMusic = async (file: File | null | undefined) => {
    if (!file) return;
    setIsUploadingMusic(true);
    try {
      const res = await apiFetch(`/api/audio/upload?filename=${encodeURIComponent(file.name)}`, {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body: file,
      });
      const data = await safeJson(res);
      if (!res.ok) throw new Error(data?.detail || "Upload failed");
      setMusicId(data.asset_id || data.music_id);
      setMusicFilename(data.filename || file.name);
      setMusicReason("Custom uploaded track");
      void audioCtrlRef.current?.preloadAssets([data.asset_id || data.music_id]);
      toast.success(`Loaded ${data.filename || file.name}`);
    } catch (err: any) {
      toast.error(err?.message || "Failed to load background music");
    } finally {
      setIsUploadingMusic(false);
    }
  };

  const handleOpenAudioFolder = async () => {
    try {
      const target = audioLibrary?.audio_dir;
      if (typeof window !== "undefined" && (window as any).catchDesktop?.openFolder && target) {
        await (window as any).catchDesktop.openFolder(target);
      } else {
        await apiFetch("/api/audio/open-folder", { method: "POST" });
      }
      await fetchAudioLibrary();
    } catch {
      toast.error("Could not open audio library folder");
    }
  };

  const handleRunMusicMaster = async (clipOverride?: Clip | null) => {
    if (isRunningMusicMaster) return;
    setIsRunningMusicMaster(true);
    const clipObj = clipOverride ?? selectedClip;
    const key = clipObj?.id || "custom";
    const cStart = clipObj ? clipObj.start : activeRange.start;
    const cEnd = clipObj ? clipObj.end : activeRange.end;
    const clipEdl = clipObj ? resolveClipEdl(clipObj) : null;
    try {
      const res = await apiFetch("/api/clips/music-master", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          videoId,
          clipId: clipObj?.id,
          start: cStart,
          end: cEnd,
          title: clipObj?.title || analysis?.meta.title,
          category: clipObj?.type || "insight",
          hook: clipObj?.hook,
          viralPillars: clipObj?.viral_pillars || [],
          editSegments: clipEdl,
          zoomBeats: effectiveSourceZoomBeats,
          zoomCutTimestamps: clipObj?.zoom_cut_timestamps || [],
          brollPlacements: brollPlacementsByClip[key] || [],
        }),
      });
      const plan = (await safeJson(res)) as MusicMasterPlan;
      if (!res.ok) throw new Error((plan as any)?.detail || `HTTP ${res.status}`);
      await fetchAudioLibrary();

      if (plan.empty_library) {
        setMusicMasterEnabled(false);
        toast.info("Audio library is empty. Click Open Folder to drop tracks into audio/music & audio/sfx.");
        return;
      }

      if (plan.music?.asset_id) {
        setMusicId(plan.music.asset_id);
        setMusicFilename(plan.music.filename || plan.music.asset_id.split("/").pop() || plan.music.asset_id);
        setMusicVolumeDb(Math.round(plan.music.volume_db ?? -18));
        setMusicFadeInSec(plan.music.fade_in_sec ?? 0.3);
        setMusicFadeOutSec(plan.music.fade_out_sec ?? 0.8);
        setMusicReason(plan.music.reason || null);
      }
      const cues = Array.isArray(plan.sfx_cues) ? plan.sfx_cues : [];
      setSfxCuesByClip((prev) => ({ ...prev, [key]: cues }));
      if (cues.length > 0) setSfxExpanded(true);
      void audioCtrlRef.current?.preloadAssets([plan.music?.asset_id, ...cues.map((c) => c.asset_id)]);
      toast.success(
        plan.music?.filename
          ? `MusicMaster: ${plan.music.filename} + ${cues.length} SFX`
          : `MusicMaster placed ${cues.length} SFX cues`
      );
    } catch (err: any) {
      setMusicMasterEnabled(false);
      toast.error(err?.message || "MusicMaster failed to plan audio mix");
    } finally {
      setIsRunningMusicMaster(false);
    }
  };

  const handleToggleMusicMaster = async (enabled: boolean) => {
    setMusicMasterEnabled(enabled);
    if (!enabled) {
      setSfxCuesByClip((prev) => ({ ...prev, [activeClipKey]: [] }));
      return;
    }
    await handleRunMusicMaster();
  };

  const handleToggleCueMute = (cueId: string) => {
    setSfxCuesByClip((prev) => ({
      ...prev,
      [activeClipKey]: (prev[activeClipKey] || []).map((c) => (c.id === cueId ? { ...c, muted: !c.muted } : c)),
    }));
  };

  const handleDeleteCue = (cueId: string) => {
    setSfxCuesByClip((prev) => ({
      ...prev,
      [activeClipKey]: (prev[activeClipKey] || []).filter((c) => c.id !== cueId),
    }));
  };

  const handleUpdateCueTime = (cueId: string, nextTimeSec: number) => {
    setSfxCuesByClip((prev) => ({
      ...prev,
      [activeClipKey]: (prev[activeClipKey] || []).map((c) =>
        c.id === cueId ? { ...c, time_sec: nextTimeSec } : c
      ),
    }));
  };

  const handleExportSidecar = (fmt: "srt" | "vtt" | "txt") => {
    const title = selectedClip?.title || analysis?.meta.title || "clip";
    const opts = {
      segments: effectiveSegments,
      inSec: activeRange.start,
      outSec: activeRange.end,
      ratio: layout === "square" ? "1:1" : layout === "native" ? "16:9" : "9:16",
    };
    const content = fmt === "vtt" ? buildVtt(opts) : fmt === "txt" ? buildTxt(opts) : buildSrt(opts);
    const filename = getCaptionFilename({
      title,
      ratio: opts.ratio,
      inSec: activeRange.start,
      outSec: activeRange.end,
      format: fmt,
    });
    const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
    const dlUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = dlUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(dlUrl);
    toast.success(`Exported ${fmt.toUpperCase()} captions`);
  };

  const handleExportVideo = async (targetClip?: Clip, variantOverride?: HookVariant) => {
    const clipObj = targetClip || selectedClip;
    const cStart = clipObj ? clipObj.start : activeRange.start;
    const cEnd = clipObj ? clipObj.end : activeRange.end;
    const baseTitle = clipObj?.title || analysis?.meta.title || "Short Clip";
    const cTitle = variantOverride ? `${baseTitle} [${variantOverride.name}]` : baseTitle;
    const isActiveClipExport = !targetClip || targetClip.id === selectedClip?.id;
    const hasNleEdits = isActiveClipExport && Boolean(sequenceByClip[seqClipKey]);
    const clipEdl = hasNleEdits
      ? compiledSequence.editSegments
      : clipObj
      ? resolveClipEdl(clipObj)
      : null;
    const exportWordsOverride = hasNleEdits
      ? compiledSequence.activeSourceWords.map((w) => ({
          ...w,
          word: allCapsText ? String(w.word || "").toUpperCase() : w.word,
        }))
      : canonicalSourceWords;
    const isCard = layout === "card_white" || layout === "card_dark";
    const headline = isCard && showHeadline ? (activeHeadline || "").trim() : "";

    const effPreset = variantOverride
      ? getCaptionPresetById(variantOverride.caption_style)
      : activePreset;
    const baseBroll = brollPlacementsByClip[clipObj?.id || "custom"] || [];
    const effBroll = variantOverride
      ? variantOverride.broll_strategy === "none"
        ? []
        : variantOverride.broll_strategy === "minimal"
        ? baseBroll.slice(0, 1)
        : baseBroll
      : baseBroll;
    const effAutoZoom = variantOverride
      ? variantOverride.zoom_strategy !== "static"
      : autoZoomCuts;

    const exportId = `cap_exp_${Date.now()}_${variantOverride?.id || "std"}`;
    const resBadge = exportResolution === "4k" ? "4K" : exportResolution === "2k" ? "2K" : "1080p";
    const modeLabel =
      exportMode === "captions_only_alpha"
        ? `Alpha (${alphaFormat === "webm_vp9" ? "WEBM" : "MOV"})`
        : exportMode === "separate_layers"
        ? `Layers ZIP (${alphaFormat === "webm_vp9" ? "MP4+WEBM" : "MP4+MOV"})`
        : `${layout} • ${resBadge}${effPreset.burnCaptions ? ` • ${effPreset.name}` : ""}`;
    const newItem: ExportItem = {
      id: exportId,
      title: cTitle,
      range: `${formatTimestamp(cStart, hours)} – ${formatTimestamp(cEnd, hours)}`,
      kind: modeLabel,
      status: "encoding",
      progress: 25,
    };

    setExportQueue((prev) => [newItem, ...prev]);
    setIsExportQueueOpen(true);
    setIsExporting(true);

    const poll = setInterval(() => {
      setExportQueue((prev) =>
        prev.map((q) => (q.id === exportId && q.status === "encoding" ? { ...q, progress: Math.min(92, (q.progress || 0) + 10) } : q))
      );
    }, 450);

    try {
      const hasEdits = Object.keys(editedSegments).length > 0;
      const startRes = await apiFetch("/api/export/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          videoId,
          kind: "clip",
          start: cStart,
          end: cEnd,
          layout,
          burnCaptions: effPreset.burnCaptions,
          captionStyle: effPreset.assStyleKey,
          highlightActiveWord: effPreset.highlightActiveWord,
          captionScale,
          captionOffsetX,
          captionOffsetY,
          captionAccentColor,
          glowEnabled: effectiveGlowEnabled,
          glowColor: captionGlowColor,
          wordOverrides: Object.keys(wordOverrides).length > 0 ? wordOverrides : undefined,
          wordPositionOverrides:
            Object.keys(wordPositionOverrides).length > 0 ? wordPositionOverrides : undefined,
          wordsOverride: exportWordsOverride,
          segmentsOverride: hasEdits || allCapsText ? effectiveSegments : undefined,
          burnHeadline: Boolean(isCard && showHeadline && headline),
          showHeadline: Boolean(isCard && showHeadline && headline),
          headline,
          headlineAccentWords: clipObj?.headline_accent_words || [],
          editSegments: clipEdl,
          tightenCuts,
          autoZoomCuts: effAutoZoom,
          zoomCutTimestamps: clipObj?.zoom_cut_timestamps || [],
          zoomBeats: effAutoZoom ? effectiveSourceZoomBeats : undefined,
          musicId,
          musicVolumeDb,
          musicFadeInSec,
          musicFadeOutSec,
          sfxCues: (sfxCuesByClip[clipObj?.id || "custom"] || []).filter((c) => !c.muted),
          brollPlacements: effBroll,
          loudnorm,
          cropX,
          cropY,
          videoScale,
          autoFaceTrack: (layout === "crop" || layout === "square") ? autoFaceTrack : false,
          panKeyframes: (() => {
            const kfs = normalizePanKeyframes(panKeyframesByClip[clipObj?.id || "custom"]);
            return kfs.length > 0 ? kfs : undefined;
          })(),
          fgScale: layout === "blur" ? fgScale : 1.0,
          fgOffsetX: layout === "blur" ? fgOffsetX : 0.0,
          fgOffsetY: layout === "blur" ? fgOffsetY : 0.0,
          syncOffsetMs,
          exportMode,
          exportResolution,
          alphaFormat,
          textAnimation,
          mixedSerifHero,
          motionOverlays: editorialOverlaysByClip[clipObj?.id || "custom"] || [],
          colorGrade: isNeutralColorGrade(colorGrade) ? undefined : colorGrade,
          objectSelection:
            objectSelection.enabled &&
            (objectSelection.captionsBehindSubject || objectSelection.behindTextLayers.length > 0)
              ? objectSelection
              : undefined,
          autoDelete: true,
        }),
      });
      if (!startRes.ok) {
        const err = await safeJson(startRes).catch(() => ({}));
        throw new Error(err?.detail || `HTTP ${startRes.status}`);
      }
      const startData = await safeJson<{ job_id: string; status: string }>(startRes);
      const jobId = startData.job_id;
      if (!jobId) {
        throw new Error("Server did not return an export job id.");
      }

      // Poll async export status every 1.2s (eliminates browser fetch timeouts on 2K/4K renders)
      let jobFilename: string | null = null;
      let consecutiveNetErrs = 0;
      const maxPollMs = 15 * 60 * 1000;
      const pollStartedAt = Date.now();
      while (true) {
        if (Date.now() - pollStartedAt > maxPollMs) {
          throw new Error("Export timed out after 15 minutes.");
        }
        await new Promise((r) => setTimeout(r, 1200));
        try {
          const stRes = await apiFetch(`/api/export/status/${encodeURIComponent(jobId)}`);
          if (!stRes.ok) {
            const err = await safeJson(stRes).catch(() => ({}));
            throw new Error(err?.detail || `Export status HTTP ${stRes.status}`);
          }
          consecutiveNetErrs = 0;
          const stData = await safeJson<{ status: string; filename?: string | null; error?: string | null }>(stRes);
          if (stData.status === "done") {
            jobFilename = stData.filename || null;
            break;
          }
          if (stData.status === "error") {
            throw new Error(stData.error || "Video export failed on server.");
          }
        } catch (pollErr: any) {
          // Only tolerate brief transient network blips; rethrow real server errors immediately
          if (pollErr instanceof TypeError && consecutiveNetErrs < 5) {
            consecutiveNetErrs += 1;
            continue;
          }
          throw pollErr;
        }
      }

      // Trigger native browser download directly from disk (no res.blob() RAM overhead on 4K MP4s)
      const safeSlug = baseTitle.replace(/[^a-zA-Z0-9_-]/g, "_");
      const varSuffix = variantOverride ? `-${variantOverride.id}` : "";
      const resSuffix = exportResolution === "1080p" ? "" : `-${exportResolution.toUpperCase()}`;
      const alphaExt = alphaFormat === "webm_vp9" ? "webm" : "mov";
      const fallbackName =
        exportMode === "captions_only_alpha"
          ? `${safeSlug}${varSuffix}-${layout}-captions-alpha.${alphaExt}`
          : exportMode === "separate_layers"
          ? `${safeSlug}${varSuffix}-${layout}-layers.zip`
          : `${safeSlug}${varSuffix}-${layout}${resSuffix}.mp4`;

      const downloadUrl = getApiUrl(`/api/export/file/${encodeURIComponent(jobId)}`);
      const a = document.createElement("a");
      a.href = downloadUrl;
      a.download = jobFilename || fallbackName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);

      void sendFeedbackEvent("clip_downloaded", {
        clipId: clipObj?.id || `cap_${Math.round(cStart)}`,
        clipTitle: cTitle,
        clipType: clipObj?.type || "insight",
        duration: Math.round((cEnd - cStart) * 10) / 10,
        start: cStart,
        end: cEnd,
        layout,
        kind: "clip",
        videoId,
      });

      clearInterval(poll);
      setExportQueue((prev) =>
        prev.map((q) => (q.id === exportId ? { ...q, status: "ready", progress: 100, downloadUrl } : q))
      );
      toast.success(
        exportMode === "video_with_captions"
          ? `Exported ${resBadge} video!`
          : "Exported styled video!"
      );
    } catch (err: any) {
      clearInterval(poll);
      setExportQueue((prev) =>
        prev.map((q) => (q.id === exportId ? { ...q, status: "error", error: err?.message || "Failed" } : q))
      );
      toast.error(err?.message || "Export failed");
    } finally {
      setIsExporting(false);
    }
  };

  const handleBatchExportAll = async () => {
    if (!clips.length || isExporting) return;
    toast.info(`Queueing ${clips.length} clips for export...`);
    for (const c of clips) {
      await handleExportVideo(c);
    }
  };

  const handleSelectViralCaptionStyle = (styleId: "white_minimal" | "viral_kinetic" | "editorial_pro" | "off") => {
    if (styleId === "off") {
      setPresetId("off");
      setTextAnimation("default");
      setMixedSerifHero(false);
      return;
    }
    if (styleId === "white_minimal") {
      setPresetId("editorial_minimal");
      setTextAnimation("focus_pull");
      setMixedSerifHero(true);
      persistPreferredGlow(false, "#FFFFFF");
      setCaptionAccentColor(layout === "card_white" ? "#111111" : "#FFFFFF");
      return;
    }
    if (styleId === "viral_kinetic") {
      setPresetId("kinetic_lime");
      setTextAnimation("bounce_pop");
      setMixedSerifHero(false);
      persistPreferredGlow(true, "#B8FF3C");
      setCaptionAccentColor("#B8FF3C");
      return;
    }
    // editorial_pro
    setPresetId("cinematic_depth");
    setTextAnimation("flicker_in");
    setMixedSerifHero(true);
    persistPreferredGlow(true, "#F59E0B");
    setCaptionAccentColor("#F59E0B");
  };

  const extractTranscriptQuoteForRange = (startSec: number, endSec: number) => {
    const matched = edlWords.filter(
      (w) => Number(w.end ?? w.start ?? 0) >= startSec - 0.05 && Number(w.start ?? 0) <= endSec + 0.05
    );
    if (matched.length === 0) return null;
    const text = matched.map((w) => w.word).join(" ").trim();
    const word_timings = matched.map((w) => ({
      word: w.word,
      start: Number(w.start ?? startSec),
      end: Number(w.end ?? w.start ?? startSec + 0.2),
    }));
    return { text, word_timings };
  };

  const handleAddEditorialOverlay = (type: "speaker_card" | "quote_reveal") => {
    const dur = Math.max(2.0, edlTimeline.totalDuration || 15.0);
    const startSec = Number(Math.max(0, Math.min(dur - 0.6, currentEdlSec)).toFixed(1));
    const defaultLen = type === "speaker_card" ? 4.0 : 6.0;
    const endSec = Number(Math.min(dur, Math.max(startSec + 1.0, startSec + defaultLen)).toFixed(1));

    if (type === "speaker_card") {
      const isVertLayout = layout === "crop" || layout === "blur" || layout === "card_white" || layout === "card_dark";
      const next: MotionOverlay = {
        id: `ed_spk_${Date.now().toString(36)}`,
        type: "speaker_card",
        timeline_start: startSec,
        timeline_end: endSec,
        text: "DANIEL EK",
        subtext: "Founder of Spotify",
        theme: "dark",
        position: "right",
        pos_x: 93,
        pos_y: isVertLayout ? 72 : 66,
      };
      setEditorialOverlaysByClip((prev) => ({
        ...prev,
        [activeClipKey]: [...(prev[activeClipKey] || []), next],
      }));
      toast.success(`Added Speaker Title Card (${startSec}s–${endSec}s)`);
      return;
    }

    const pulled = extractTranscriptQuoteForRange(startSec, endSec);
    const next: MotionOverlay = {
      id: `ed_qt_${Date.now().toString(36)}`,
      type: "quote_reveal",
      timeline_start: startSec,
      timeline_end: endSec,
      text:
        pulled?.text ||
        "The reasonable man adapts himself to the world. The unreasonable one persists in trying to adapt the world to himself.",
      subtext: "",
      theme: "dark",
      position: "left",
      pos_x: 6,
      pos_y: 11,
      word_timings: pulled?.word_timings,
    };
    setEditorialOverlaysByClip((prev) => ({
      ...prev,
      [activeClipKey]: [...(prev[activeClipKey] || []), next],
    }));
    toast.success(`Added Quote Reveal (${startSec}s–${endSec}s)`);
  };

  const handleUpdateEditorialOverlay = (id: string, patch: Partial<MotionOverlay>) => {
    setEditorialOverlaysByClip((prev) => ({
      ...prev,
      [activeClipKey]: (prev[activeClipKey] || []).map((ov) =>
        ov.id === id ? { ...ov, ...patch } : ov
      ),
    }));
  };

  const handlePullTranscriptForQuote = (id: string) => {
    const ov = (editorialOverlaysByClip[activeClipKey] || []).find((o) => o.id === id);
    if (!ov) return;
    const pulled = extractTranscriptQuoteForRange(ov.timeline_start, ov.timeline_end);
    if (!pulled) {
      toast.info("No spoken transcript words found in that timestamp range.");
      return;
    }
    handleUpdateEditorialOverlay(id, { text: pulled.text, word_timings: pulled.word_timings });
    toast.success("Synced quote text & word timings from transcript!");
  };

  const handleRemoveEditorialOverlay = (id: string) => {
    setEditorialOverlaysByClip((prev) => ({
      ...prev,
      [activeClipKey]: (prev[activeClipKey] || []).filter((o) => o.id !== id),
    }));
  };

  const handleStartDragEditorialOverlay = (
    e: React.PointerEvent<HTMLDivElement>,
    ov: MotionOverlay,
    defaultX: number,
    defaultY: number
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const container = stageContainerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const origX = ov.pos_x ?? defaultX;
    const origY = ov.pos_y ?? defaultY;

    const minX = ov.type === "speaker_card" ? -40 : 4;
    const maxX = ov.type === "speaker_card" ? 150 : 96;
    const minY = ov.type === "speaker_card" ? -15 : 4;
    const maxY = ov.type === "speaker_card" ? 105 : 88;

    const onMove = (ev: PointerEvent) => {
      const dxPct = ((ev.clientX - startClientX) / rect.width) * 100;
      const dyPct = ((ev.clientY - startClientY) / rect.height) * 100;
      const nextX = Math.max(minX, Math.min(maxX, Math.round((origX + dxPct) * 10) / 10));
      const nextY = Math.max(minY, Math.min(maxY, Math.round((origY + dyPct) * 10) / 10));
      handleUpdateEditorialOverlay(ov.id, { pos_x: nextX, pos_y: nextY });
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const timelineCaptionEvents = useMemo(
    () =>
      captionPlan.events.map((ev) => ({
        id: ev.id,
        start: ev.start,
        end: ev.end,
        text: ev.words.map((w) => w.rawText).join(" "),
      })),
    [captionPlan.events]
  );

  const wordRolesRecord = useMemo(() => {
    const rec: Record<string, WordRole> = {};
    roleByWordKey.forEach((role, k) => {
      rec[k] = role;
    });
    for (const [k, ov] of Object.entries(wordOverrides)) {
      rec[k] = ov;
    }
    return rec;
  }, [roleByWordKey, wordOverrides]);

  const mapEdlWordsToSource = useCallback(
    (words: RawCaptionWord[]): RawCaptionWord[] => {
      const slices = edlTimeline.slices;
      return words.map((w) => {
        const relS = Math.max(0, w.start);
        const relE = Math.max(relS + 0.06, w.end);
        let srcS = activeRange.start + relS;
        let srcE = activeRange.start + relE;
        for (let i = 0; i < slices.length; i++) {
          const sl = slices[i];
          if (relS <= sl.dstOffset + sl.duration + 0.02 || i === slices.length - 1) {
            const offS = Math.max(0, relS - sl.dstOffset);
            srcS = sl.srcStart + offS;
            srcE = srcS + (relE - relS);
            break;
          }
        }
        return {
          word: w.word,
          start: Number(srcS.toFixed(3)),
          end: Number(srcE.toFixed(3)),
          sourceStart: Number(srcS.toFixed(3)),
          key: w.key,
        };
      });
    },
    [edlTimeline.slices, activeRange.start]
  );

  const handlePushWordUndo = useCallback(() => {
    const snap = mapEdlWordsToSource(edlWords);
    setTimelineUndoStack((prev) => [...prev.slice(-39), snap]);
    setTimelineRedoStack([]);
  }, [edlWords, mapEdlWordsToSource]);

  const commitTimelineWords = useCallback(
    (nextEdlWords: RawCaptionWord[], pushUndo = true) => {
      if (pushUndo) {
        const snap = mapEdlWordsToSource(edlWords);
        setTimelineUndoStack((prev) => [...prev.slice(-39), snap]);
        setTimelineRedoStack([]);
      }
      const nextSource = mapEdlWordsToSource(nextEdlWords);
      setImportedWordsByClip((prev) => ({
        ...prev,
        [activeClipKey]: nextSource,
      }));
    },
    [edlWords, mapEdlWordsToSource, activeClipKey]
  );

  const handleUndoTimelineWords = useCallback(() => {
    setTimelineUndoStack((prev) => {
      if (prev.length === 0) return prev;
      const previousWords = prev[prev.length - 1];
      const currentSnap = mapEdlWordsToSource(edlWords);
      setTimelineRedoStack((r) => [...r.slice(-39), currentSnap]);
      setImportedWordsByClip((imp) => ({ ...imp, [activeClipKey]: previousWords }));
      return prev.slice(0, -1);
    });
  }, [edlWords, mapEdlWordsToSource, activeClipKey]);

  const handleRedoTimelineWords = useCallback(() => {
    setTimelineRedoStack((prev) => {
      if (prev.length === 0) return prev;
      const nextWords = prev[prev.length - 1];
      const currentSnap = mapEdlWordsToSource(edlWords);
      setTimelineUndoStack((u) => [...u.slice(-39), currentSnap]);
      setImportedWordsByClip((imp) => ({ ...imp, [activeClipKey]: nextWords }));
      return prev.slice(0, -1);
    });
  }, [edlWords, mapEdlWordsToSource, activeClipKey]);

  const handleResetTimelineWordEdits = useCallback(() => {
    setImportedWordsByClip((prev) => {
      const next = { ...prev };
      delete next[activeClipKey];
      return next;
    });
    setTimelineUndoStack([]);
    setTimelineRedoStack([]);
    toast.success("Restored original caption timing");
  }, [activeClipKey]);

  const handleToggleTimelineWordEmphasis = useCallback(
    (wordKey: string) => {
      const currentRole: WordRole = roleByWordKey.get(wordKey) || wordOverrides[wordKey] || "base";
      const nextRole = cycleWordOverrideRole(currentRole);
      setWordOverrides((prev) => ({ ...prev, [wordKey]: nextRole }));
    },
    [roleByWordKey, wordOverrides]
  );

  useEffect(() => {
    if (moveTextMode === "off") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMoveTextMode("off");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [moveTextMode]);

  const handleStartDragCaption = useCallback(
    (
      e: React.PointerEvent,
      target: { kind: "word"; token: WordToken } | { kind: "line"; event: CaptionEvent }
    ) => {
      const stageEl = stageContainerRef.current;
      if (!stageEl) return;
      e.preventDefault();
      e.stopPropagation();

      if (isPlaying) {
        videoRef.current?.pause();
        blurBgVideoRef.current?.pause();
        brollVideoRef.current?.pause();
        setIsPlaying(false);
      }

      const keys =
        target.kind === "word"
          ? [target.token.key]
          : target.event.words.map((w) => w.key).filter(Boolean);
      if (keys.length === 0) return;

      const label =
        target.kind === "word"
          ? target.token.text
          : target.event.words
              .map((w) => w.rawText)
              .join(" ")
              .slice(0, 24);

      // When detaching a single word, ensure playhead sits inside that word's span so it stays visible under the cursor
      if (target.kind === "word") {
        const tok = target.token;
        if (currentEdlSec < tok.start - 0.01 || currentEdlSec > tok.end + 0.01) {
          seekToClipTime(tok.start + 0.02);
        }
      }

      const rect = stageEl.getBoundingClientRect();
      const groupId =
        target.kind === "word"
          ? `w_${target.token.key}`
          : `ln_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;

      const updateAt = (clientX: number, clientY: number, altKey: boolean) => {
        const rawX = ((clientX - rect.left) / Math.max(1, rect.width)) * 100;
        const rawY = ((clientY - rect.top) / Math.max(1, rect.height)) * 100;
        let xPct = Math.max(10, Math.min(90, Math.round(rawX * 10) / 10));
        let yPct = Math.max(10, Math.min(90, Math.round(rawY * 10) / 10));
        let snapX = false;
        let snapY = false;
        if (!altKey) {
          if (Math.abs(xPct - 50) <= 1.8) {
            xPct = 50;
            snapX = true;
          }
          if (Math.abs(yPct - 50) <= 1.8) {
            yPct = 50;
            snapY = true;
          }
        }
        setDragCaptionGuide({ xPct, yPct, snapX, snapY, label });
        setWordPositionOverrides((prev) => {
          const next = { ...prev };
          for (const k of keys) {
            next[k] = { xPct, yPct, groupId };
          }
          return next;
        });
      };

      updateAt(e.clientX, e.clientY, e.altKey);

      const onMove = (ev: PointerEvent) => {
        updateAt(ev.clientX, ev.clientY, ev.altKey);
      };
      const onUp = () => {
        setDragCaptionGuide(null);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    },
    [isPlaying, currentEdlSec, seekToClipTime]
  );

  const handleFindReplaceAll = useCallback(() => {
    const q = findQuery.trim();
    if (!q) return;
    const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const rx = new RegExp(escaped, "gi");
    let count = 0;
    const updates: Record<number, string> = {};
    for (const { idx, seg } of visibleTranscriptRows) {
      if (rx.test(seg.text)) {
        rx.lastIndex = 0;
        updates[idx] = seg.text.replace(rx, replaceQuery);
        count += 1;
      }
    }
    if (count === 0) {
      toast.info(`No captions matching "${q}"`);
      return;
    }
    setEditedSegments((prev) => ({ ...prev, ...updates }));
    toast.success(`Replaced "${q}" in ${count} caption card${count === 1 ? "" : "s"}`);
  }, [findQuery, replaceQuery, visibleTranscriptRows]);

  if (isLoading) {
    return (
      <div className="flex-1 flex items-center justify-center bg-canvas text-text-muted gap-2">
        <Loader2 className="w-5 h-5 animate-spin text-primary" />
        <span className="text-13">Loading clip in Captions...</span>
      </div>
    );
  }

  if (errorMsg || !analysis) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-8 bg-canvas text-center gap-3">
        <AlertCircle className="w-8 h-8 text-rose-500" />
        <p className="text-14 font-medium text-text">{errorMsg || "Video not analyzed yet."}</p>
        <Link
          href={`/studio?v=${encodeURIComponent(videoId)}`}
          className="h-8 px-4 rounded-md bg-primary text-white text-12 font-semibold flex items-center gap-1.5"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Analyze in Studio first</span>
        </Link>
      </div>
    );
  }

  const isCardLayout = layout === "card_white" || layout === "card_dark";
  const isSourceVertical =
    typeof (analysis.meta as any)?.height === "number" &&
    typeof (analysis.meta as any)?.width === "number" &&
    (analysis.meta as any).height > (analysis.meta as any).width;
  const isVertical =
    layout === "crop" || layout === "blur" || isCardLayout || (layout === "native" && isSourceVertical);
  const isAlphaExportMode = exportMode !== "video_with_captions";
  const activeHeadline = selectedClip?.headline || selectedClip?.title || analysis.meta.title;
  const accentWords = selectedClip?.headline_accent_words || [];

  const rawDurationSec = Math.max(0.5, activeRange.end - activeRange.start);
  const liveRemovedSec = Math.max(0, rawDurationSec - edlTimeline.totalDuration);
  const liveCutCount = selectedClip
    ? (pacingStatsByClip[selectedClip.id]?.cutCount ??
        (selectedClip.excised_spans || []).filter((sp) => !sp.disabled).length)
    : 0;

  const brollOverlayNode = activeBrollState ? (
    <div
      data-testid="broll-v2-overlay"
      className={cn(
        "absolute inset-0 z-[15] overflow-hidden pointer-events-none",
        activeBrollState.active.is_plain_background && activeBrollState.active.background_tone === "light"
          ? "bg-white"
          : "bg-black"
      )}
    >
      {activeBrollState.active.media_type === "image" ? (
        <img
          src={getApiUrl(
            `/api/broll/file/${activeBrollState.active.asset_id.split("/").map(encodeURIComponent).join("/")}`
          )}
          alt={activeBrollState.active.label || "B-Roll"}
          style={{
            transform: `translateX(${activeBrollState.translateXPct.toFixed(2)}%) scale(${activeBrollState.zoomScale.toFixed(4)})`,
          }}
          className="w-full h-full object-cover"
        />
      ) : (
        <video
          key={activeBrollState.active.asset_id}
          ref={brollVideoRef}
          src={getApiUrl(
            `/api/broll/file/${activeBrollState.active.asset_id.split("/").map(encodeURIComponent).join("/")}`
          )}
          muted
          playsInline
          loop
          preload="auto"
          onLoadedMetadata={(e) => {
            const bv = e.currentTarget;
            try {
              bv.currentTime = activeBrollState.assetTimeSec;
            } catch {}
            if (isPlayingRef.current) {
              void bv.play().catch(() => {});
            }
          }}
          onCanPlay={(e) => {
            if (isPlayingRef.current && e.currentTarget.paused) {
              void e.currentTarget.play().catch(() => {});
            }
          }}
          style={{
            transform: `translateX(${activeBrollState.translateXPct.toFixed(2)}%) scale(${activeBrollState.zoomScale.toFixed(4)})`,
          }}
          className="w-full h-full object-cover"
        />
      )}
      {!(activeBrollState.active.is_plain_background || (activeBrollState.active.media_type === "image" && activeBrollState.active.flat_poster?.enabled)) &&
        activeBrollState.active.dim_opacity > 0 && (
          <div
            style={{ opacity: activeBrollState.active.dim_opacity }}
            className="absolute inset-0 bg-black pointer-events-none"
          />
        )}
      {activeBrollState.flashOpacity > 0.01 && (
        <div
          style={{ opacity: activeBrollState.flashOpacity }}
          className="absolute inset-0 bg-white pointer-events-none"
        />
      )}
    </div>
  ) : null;

  return (
    <div className="flex-1 flex flex-col overflow-hidden bg-canvas">
      {/* TOP BAR: Apple Pro Frosted Glass Header */}
      <header className="h-12 px-4 border-b border-white/[0.07] bg-panel/85 apple-glass flex items-center justify-between gap-3 shrink-0 z-30">
        <div className="flex items-center gap-2.5 min-w-0">
          <Link
            href={`/studio?v=${encodeURIComponent(videoId)}${selectedClipId ? `&clip=${encodeURIComponent(selectedClipId)}` : ""}`}
            title="Back to Studio"
            className="w-7 h-7 rounded-full hover:bg-white/[0.08] text-text-secondary hover:text-text flex items-center justify-center shrink-0 transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
          </Link>
          <div className="flex items-center gap-1.5 shrink-0">
            <span className="w-2 h-4 rounded-full bg-primary shadow-[0_0_10px_rgba(124,92,255,0.5)] inline-block" />
            <span className="text-[14px] font-semibold tracking-[-0.02em] text-text">Catch</span>
            <span className="text-[14px] font-normal tracking-[-0.01em] text-text-muted">Captions</span>
          </div>

          {/* Compact Clip Switcher Dropdown */}
          <div className="relative min-w-0">
            <button
              type="button"
              onClick={() => setShowClipMenu((p) => !p)}
              title={selectedClip?.title || analysis.meta.title}
              className="h-7 px-3 rounded-full bg-white/[0.05] hover:bg-white/[0.09] border border-white/[0.08] text-[12px] text-text-secondary hover:text-text flex items-center gap-1.5 max-w-[240px] cursor-pointer transition-all"
            >
              <span className="truncate font-medium">{selectedClip?.title || analysis.meta.title}</span>
              <ChevronDown className="w-3.5 h-3.5 text-text-muted shrink-0" />
            </button>
            {showClipMenu && (
              <div className="absolute left-0 top-9 w-[290px] max-h-[320px] overflow-y-auto rounded-2xl bg-[#181A22]/90 apple-glass border border-white/[0.11] shadow-[0_24px_60px_rgba(0,0,0,0.65)] p-1.5 z-50 space-y-1">
                <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-text-tertiary">
                  Clips ({clips.length})
                </div>
                {clips.map((c) => {
                  const active = c.id === selectedClipId && !customRange;
                  const dotColor = c.tier === "green" ? "#10B981" : "#F59E0B";
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => {
                        selectClip(c);
                        setShowClipMenu(false);
                      }}
                      className={cn(
                        "w-full text-left px-2.5 py-2 rounded-lg text-12 transition-colors flex items-start gap-2 cursor-pointer",
                        active ? "bg-primary/15 text-text ring-1 ring-primary/40" : "hover:bg-hover text-text-secondary"
                      )}
                    >
                      <span style={{ backgroundColor: dotColor }} className="w-2 h-2 rounded-full mt-1.5 shrink-0" />
                      <div className="min-w-0 flex-1">
                        <div className="font-medium leading-snug line-clamp-1">{c.title}</div>
                        <div className="text-[10px] text-text-tertiary tabular-nums mt-0.5 flex items-center gap-1.5">
                          <span>{formatTimestamp(c.start, hours)} – {formatTimestamp(c.end, hours)}</span>
                          {c.series_part && <span className="text-primary font-semibold">Part {c.series_part}</span>}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <span className="hidden md:inline-flex items-center gap-1.5 text-[11px] text-emerald-400/90 font-medium shrink-0">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
            Saved
          </span>
        </div>

        {/* Top-Right Actions: Upload + Resolution + Primary Export Pill */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            data-testid="captions-upload-btn"
            onClick={() => setIsUploadModalOpen(true)}
            title="Upload local video directly for captions"
            className="h-8 px-3 rounded-full border border-white/[0.09] bg-white/[0.04] hover:bg-white/[0.09] text-text-secondary hover:text-text text-[11.5px] font-medium flex items-center gap-1.5 cursor-pointer transition-all"
          >
            <Upload className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Upload</span>
          </button>

          <div className="relative">
            <button
              type="button"
              data-testid="top-export-btn"
              onClick={() => setShowExportMenu((p) => !p)}
              className="h-8 px-4 rounded-full bg-primary hover:bg-primary-hover text-white text-[12.5px] font-semibold flex items-center gap-1.5 shadow-[0_2px_12px_rgba(124,92,255,0.38),inset_0_1px_0_rgba(255,255,255,0.24)] cursor-pointer transition-all active:scale-[0.98]"
            >
              {isExporting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
              <span>{isExporting ? "Exporting..." : "Export"}</span>
              <ChevronDown className="w-3.5 h-3.5 opacity-80" />
            </button>

            {showExportMenu && (
              <div className="absolute right-0 top-10 w-[308px] rounded-2xl bg-[#181A22]/92 apple-glass border border-white/[0.11] shadow-[0_24px_64px_rgba(0,0,0,0.68)] p-4 z-50 space-y-3.5">
                <div className="flex items-center justify-between">
                  <span className="text-[12px] font-semibold text-text">Export Video</span>
                  <button
                    type="button"
                    onClick={() => setShowExportMenu(false)}
                    className="text-text-muted hover:text-text cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>

                {/* Export Layer */}
                <div className="space-y-1.5">
                  <span className="text-[10.5px] font-medium text-text-secondary block">Export Layer</span>
                  <div className="grid grid-cols-3 gap-1">
                    {[
                      { id: "video_with_captions", label: "Burned-In" },
                      { id: "captions_only_alpha", label: "Alpha Caps" },
                      { id: "separate_layers", label: "V1 + V2" },
                    ].map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          const next = opt.id as "video_with_captions" | "captions_only_alpha" | "separate_layers";
                          setExportMode(next);
                          if (next === "captions_only_alpha") setShowCheckerboard(true);
                        }}
                        className={cn(
                          "px-1.5 py-1.5 rounded-lg border text-[10px] font-medium text-center cursor-pointer transition-colors",
                          exportMode === opt.id
                            ? "bg-primary/15 border-primary text-primary"
                            : "bg-recessed/70 border-hairline text-text-secondary hover:text-text"
                        )}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Resolution */}
                {!isAlphaExportMode ? (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[10px]">
                      <span className="text-text-muted font-medium">Resolution</span>
                      <span className="text-text-secondary font-mono">
                        {exportResolution === "4k"
                          ? layout === "square"
                            ? "2160×2160"
                            : layout === "native"
                            ? "3840×2160"
                            : "2160×3840"
                          : exportResolution === "2k"
                          ? layout === "square"
                            ? "1440×1440"
                            : layout === "native"
                            ? "2560×1440"
                            : "1440×2560"
                          : layout === "square"
                          ? "1080×1080"
                          : layout === "native"
                          ? "Source HD"
                          : "1080×1920"}
                      </span>
                    </div>
                    <div className="grid grid-cols-3 gap-1">
                      {([
                        { id: "1080p", label: "1080p HD" },
                        { id: "2k", label: "2K QHD" },
                        { id: "4k", label: "4K UHD" },
                      ] as const).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setExportResolution(opt.id)}
                          className={cn(
                            "px-1.5 py-1 rounded border text-[10px] font-semibold text-center cursor-pointer transition-colors",
                            exportResolution === opt.id
                              ? "bg-primary/15 border-primary text-primary"
                              : "bg-recessed/50 border-hairline text-text-muted hover:text-text"
                          )}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-1">
                    {[
                      { id: "prores_4444", label: "ProRes 4444 (.mov)" },
                      { id: "webm_vp9", label: "Compact Alpha (.webm)" },
                    ].map((fmt) => (
                      <button
                        key={fmt.id}
                        type="button"
                        onClick={() => setAlphaFormat(fmt.id as "prores_4444" | "webm_vp9")}
                        className={cn(
                          "px-2 py-1 rounded border text-[10px] font-medium text-center cursor-pointer transition-colors",
                          alphaFormat === fmt.id
                            ? "bg-primary/15 border-primary text-primary"
                            : "bg-recessed/50 border-hairline text-text-muted hover:text-text"
                        )}
                      >
                        {fmt.label}
                      </button>
                    ))}
                  </div>
                )}

                <button
                  type="button"
                  disabled={isExporting}
                  onClick={() => {
                    setShowExportMenu(false);
                    void handleExportVideo();
                  }}
                  className="w-full h-9 rounded-lg bg-primary hover:bg-primary-hover disabled:bg-recessed disabled:text-text-3 text-white text-12 font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer shadow-sm"
                >
                  {isExporting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                  <span>
                    {isExporting
                      ? `Rendering ${exportResolution.toUpperCase()}...`
                      : exportMode === "captions_only_alpha"
                      ? `Export Captions (${alphaFormat === "webm_vp9" ? ".webm" : ".mov"})`
                      : exportMode === "separate_layers"
                      ? "Export Separate Layers (.zip)"
                      : `Export Video (${exportResolution.toUpperCase()})`}
                  </span>
                </button>

                {clips.length > 1 && (
                  <button
                    type="button"
                    disabled={isExporting}
                    onClick={() => {
                      setShowExportMenu(false);
                      void handleBatchExportAll();
                    }}
                    className="w-full h-7 rounded-lg border border-line bg-recessed hover:bg-hover disabled:opacity-50 text-[11px] font-medium text-text-secondary flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <Layers className="w-3 h-3" />
                    <span>Batch Export All ({clips.length} clips)</span>
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </header>

      {/* PREMIERE PRO 3-UP + 100% FULL-WIDTH BOTTOM TIMELINE SHELL */}
      <div ref={workspaceBodyRef} className="flex-1 flex flex-col min-h-0 overflow-hidden">
      {/* UPPER ROW: Resizable 3-Up (Left Full-Height Captions | Center Program Monitor | Right Inspector) */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
      {/* LEFT COLUMN: Full-height Captions Card Editor (no longer squeezed above timeline!) */}
      <aside className="w-[34%] min-w-[300px] max-w-[440px] border-r border-line bg-panel flex flex-col min-h-0 overflow-hidden shrink-0">
        <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
          <div className="px-4 pt-3.5 pb-2.5 space-y-2.5 border-b border-white/[0.06] shrink-0">
            <div className="flex items-center justify-between">
              <h2 className="text-[15px] font-semibold tracking-[-0.02em] text-text">Captions</h2>
              <span className="text-[11px] text-text-tertiary font-medium tabular-nums">
                {visibleTranscriptRows.length} card{visibleTranscriptRows.length === 1 ? "" : "s"}
              </span>
            </div>

            {/* Find & Replace Row (macOS Spotlight-inspired search pills) */}
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                value={findQuery}
                onChange={(e) => setFindQuery(e.target.value)}
                placeholder="Find"
                className="h-8 px-3 rounded-[10px] bg-black/30 border border-white/[0.07] text-[12px] text-text placeholder:text-text-tertiary focus:outline-none transition-all"
              />
              <div className="flex items-center gap-1">
                <input
                  type="text"
                  value={replaceQuery}
                  onChange={(e) => setReplaceQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && findQuery.trim()) {
                      e.preventDefault();
                      handleFindReplaceAll();
                    }
                  }}
                  placeholder="Replace with"
                  className="flex-1 min-w-0 h-8 px-3 rounded-[10px] bg-black/30 border border-white/[0.07] text-[12px] text-text placeholder:text-text-tertiary focus:outline-none transition-all"
                />
                {findQuery.trim() && (
                  <button
                    type="button"
                    onClick={handleFindReplaceAll}
                    className="h-8 px-2.5 rounded-[10px] bg-primary text-white text-[10.5px] font-semibold shrink-0 cursor-pointer hover:bg-primary-hover transition-colors"
                  >
                    All
                  </button>
                )}
              </div>
            </div>

            {/* Compact Action Row: AA Caps + Reset roles on left | Import SRT on right */}
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 flex-wrap">
                <button
                  type="button"
                  role="switch"
                  aria-checked={allCapsText}
                  aria-label="Make all text capital"
                  title="Toggle ALL CAPS for all transcript & caption text"
                  onClick={() => setAllCapsText((p) => !p)}
                  className={cn(
                    "h-7 px-2.5 rounded-full border text-[10.5px] font-semibold tracking-wide transition-all cursor-pointer",
                    allCapsText
                      ? "bg-primary/20 border-primary/60 text-primary-strong shadow-[0_0_12px_rgba(124,92,255,0.2)]"
                      : "bg-white/[0.04] border-white/[0.08] text-text-secondary hover:bg-white/[0.08] hover:text-text"
                  )}
                >
                  AA Caps
                </button>
                {Object.keys(wordOverrides).length > 0 && (
                  <button
                    type="button"
                    onClick={() => setWordOverrides({})}
                    className="text-[10.5px] text-text-muted hover:text-primary cursor-pointer px-1"
                  >
                    Reset roles
                  </button>
                )}
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {clipImportedWords && clipImportedWords.length > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      setImportedWordsByClip((prev) => {
                        const next = { ...prev };
                        delete next[activeClipKey];
                        return next;
                      })
                    }
                    className="text-[10.5px] text-amber-400 hover:underline cursor-pointer"
                  >
                    Clear import
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowImportCaptions((p) => !p)}
                  className="h-7 px-2.5 rounded-md border border-hairline bg-recessed hover:bg-hover text-[11px] font-medium text-text-secondary hover:text-text cursor-pointer transition-colors"
                >
                  {showImportCaptions ? "Close" : "Import SRT"}
                </button>
              </div>
            </div>
          </div>

          {/* Scrollable Caption Cards Area */}
          <div className="flex-1 overflow-y-auto px-4 py-3 space-y-2.5">
            {showImportCaptions && (
              <div className="p-2 rounded-lg bg-recessed border border-hairline space-y-1.5">
                <textarea
                  rows={3}
                  value={importDraft}
                  onChange={(e) => setImportDraft(e.target.value)}
                  placeholder='Paste JSON words [{"word":"Hi","start":10.1,"end":10.3}] or plain text...'
                  className="w-full p-1.5 rounded bg-card border border-hairline text-[10px] text-text focus:outline-none focus:ring-1 focus:ring-primary"
                />
                <div className="flex justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      const parsed = parseImportedRawCaptions(importDraft, activeRange.start, activeRange.end);
                      if (parsed.length === 0) {
                        toast.error("Paste JSON words array or plain text first.");
                        return;
                      }
                      setImportedWordsByClip((prev) => ({ ...prev, [activeClipKey]: parsed }));
                      setShowImportCaptions(false);
                      setImportDraft("");
                      toast.success(`Imported ${parsed.length} lossless word timestamps`);
                    }}
                    className="px-2 py-0.5 rounded bg-primary text-white text-[10px] font-medium cursor-pointer"
                  >
                    Apply Words
                  </button>
                </div>
              </div>
            )}
            <p className="text-[10px] text-text-tertiary leading-tight">
              Click a word to cycle <span className="text-text-secondary font-medium">Base -&gt; Accent -&gt; Hero</span>
            </p>
            <div className="space-y-1.5">
              {visibleTranscriptRows.map(({ idx, seg }) => {
                const isEditing = editingSegIdx === idx;
                const isActive = playhead >= seg.start && playhead <= seg.end;
                const segWords = extractWordsFromSegments([seg], seg.start - 0.1, seg.end + 0.1);
                return (
                  <div
                    key={idx}
                    className={cn(
                      "px-3.5 py-2.5 rounded-xl text-11 leading-relaxed transition-all border",
                      isActive
                        ? "bg-primary/[0.09] border-primary/35 text-text shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
                        : "bg-white/[0.025] hover:bg-white/[0.04] border-white/[0.05] text-text-secondary"
                    )}
                  >
                    {isEditing ? (
                      <div className="space-y-1.5">
                        <textarea
                          rows={2}
                          autoFocus
                          value={editingSegDraft}
                          onChange={(e) => setEditingSegDraft(e.target.value)}
                          className="w-full p-1.5 rounded bg-card border border-primary/50 text-11 text-text focus:outline-none"
                        />
                        <div className="flex justify-end gap-1">
                          <button
                            type="button"
                            onClick={() => setEditingSegIdx(null)}
                            className="px-2 py-0.5 rounded bg-canvas text-[10px] text-text-muted cursor-pointer"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditedSegments((prev) => ({ ...prev, [idx]: editingSegDraft }));
                              setEditingSegIdx(null);
                              toast.success("Updated caption words");
                            }}
                            className="px-2 py-0.5 rounded bg-primary text-white text-[10px] font-medium flex items-center gap-0.5 cursor-pointer"
                          >
                            <Check className="w-2.5 h-2.5" /> Save
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-1.5 group">
                        <div className="flex items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => seekStage(seg.start)}
                            title="Seek to card"
                            className="text-[10.5px] font-mono text-text-tertiary hover:text-primary cursor-pointer tabular-nums"
                          >
                            {formatTimestamp(seg.start, hours)}
                          </button>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setEditingSegIdx(idx);
                                setEditingSegDraft(seg.text);
                              }}
                              title="Edit card text"
                              className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-hover text-text-tertiary hover:text-primary shrink-0 cursor-pointer transition-opacity"
                            >
                              <Pencil className="w-3 h-3" />
                            </button>
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-1 gap-y-1">
                          {segWords.map((w, wi) => {
                            const wKey = w.key || makeWordKey(w.word, w.sourceStart ?? w.start);
                            const currentRole: WordRole = roleByWordKey.get(wKey) || wordOverrides[wKey] || "base";
                            const isHero = currentRole === "hero";
                            const isEmphasis = currentRole === "accent" || currentRole === "serif" || currentRole === "script";
                            const isFindMatch =
                              Boolean(findQuery.trim()) &&
                              w.word.toLowerCase().includes(findQuery.trim().toLowerCase());
                            const matchedAtom = activeSequence.captions
                              .flatMap((c) => c.words)
                              .find((a) => a.key === wKey || Math.abs(a.source_start - (w.sourceStart ?? w.start)) < 0.04);
                            const isDeletedWord = Boolean(
                              matchedAtom && compiledSequence.deletedWordIdSet.has(matchedAtom.word_id)
                            );
                            return (
                              <button
                                key={`${wKey}_${wi}`}
                                type="button"
                                title={
                                  isDeletedWord
                                    ? "Deleted on timeline — click to restore"
                                    : `Role: ${currentRole.toUpperCase()} (Click: cycle role · Alt+Click: delete word)`
                                }
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (isDeletedWord && matchedAtom) {
                                    pushSequenceState((cur) => restoreWordsInSequence(cur, [matchedAtom.word_id]));
                                    return;
                                  }
                                  if (e.altKey && matchedAtom) {
                                    pushSequenceState((cur) => deleteWordsInSequence(cur, [matchedAtom.word_id]));
                                    return;
                                  }
                                  const nextRole = cycleWordOverrideRole(currentRole);
                                  setWordOverrides((prev) => ({ ...prev, [wKey]: nextRole }));
                                }}
                                className={cn(
                                  "px-1.5 py-0.5 rounded-md border transition-all cursor-pointer text-[12.5px] leading-snug tracking-[-0.005em]",
                                  isDeletedWord
                                    ? "bg-rose-500/10 border-rose-500/25 text-white/35 line-through hover:text-amber-200 hover:border-amber-400/45"
                                    : isFindMatch
                                    ? "bg-amber-500/25 border-amber-400/70 text-amber-200 font-semibold"
                                    : isHero
                                    ? "bg-primary/15 border-primary/40 text-white font-semibold underline decoration-primary decoration-2 underline-offset-4"
                                    : isEmphasis
                                    ? "bg-white/[0.06] border-white/[0.08] text-text font-medium underline decoration-primary/80 decoration-2 underline-offset-4"
                                    : "bg-transparent border-transparent hover:bg-white/[0.08] hover:text-text text-text-secondary"
                                )}
                              >
                                {w.word}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </aside>

      {/* CENTER COLUMN: Quiet Studio Stage with Physical Depth (Apple Deference) */}
      <main
        style={{
          backgroundImage:
            "radial-gradient(circle at 50% 44%, rgba(124, 92, 255, 0.055) 0%, rgba(13, 14, 18, 0) 62%)",
        }}
        className="flex-1 min-w-[300px] flex flex-col items-center justify-center p-5 bg-[#0B0C10] overflow-hidden relative"
      >
        {/* Hidden SVG Filter Definition for Real-Time 1:1 Lumetri Basic Correction */}
        <svg aria-hidden="true" className="absolute w-0 h-0 pointer-events-none">
          <defs>
            <filter id="catch-lumetri-grade" colorInterpolationFilters="sRGB">
              <feComponentTransfer>
                <feFuncR type="table" tableValues={lumetriFilter.tableR} />
                <feFuncG type="table" tableValues={lumetriFilter.tableG} />
                <feFuncB type="table" tableValues={lumetriFilter.tableB} />
              </feComponentTransfer>
              <feColorMatrix type="saturate" values={lumetriFilter.saturation.toFixed(4)} />
            </filter>
          </defs>
        </svg>

        <div className="flex-1 w-full flex items-center justify-center min-h-0">
          {/* Aspect Container */}
          <div
            ref={stageContainerRef}
            onPointerDown={(e) => {
              if (isPickingWhiteBalance || isSelectingObject || moveTextMode !== "off") return;
              stageDragMovedRef.current = false;
              const downX = e.clientX;
              const downY = e.clientY;
              if (layout === "blur") {
                e.preventDefault();
                setIsDraggingBlurFg(true);
                const rect = e.currentTarget.getBoundingClientRect();
                const startX = e.clientX;
                const startY = e.clientY;
                const initOffX = fgOffsetX;
                const initOffY = fgOffsetY;
                const move = (ev: PointerEvent) => {
                  if (Math.hypot(ev.clientX - startX, ev.clientY - startY) > 4) {
                    stageDragMovedRef.current = true;
                  }
                  let nx = initOffX + (ev.clientX - startX) / Math.max(1, rect.width);
                  let ny = initOffY + (ev.clientY - startY) / Math.max(1, rect.height);
                  nx = Math.max(-0.5, Math.min(0.5, nx));
                  ny = Math.max(-0.5, Math.min(0.5, ny));
                  if (Math.abs(nx) < 0.025) nx = 0;
                  if (Math.abs(ny) < 0.025) ny = 0;
                  setFgOffsetX(Math.round(nx * 1000) / 1000);
                  setFgOffsetY(Math.round(ny * 1000) / 1000);
                };
                const up = () => {
                  setIsDraggingBlurFg(false);
                  window.removeEventListener("pointermove", move);
                  window.removeEventListener("pointerup", up);
                };
                window.addEventListener("pointermove", move);
                window.addEventListener("pointerup", up);
              } else if (layout === "crop" || layout === "square" || activeCameraScale > 1.001) {
                setIsDraggingCrop(true);
                const rect = e.currentTarget.getBoundingClientRect();
                const dragTargetKfId = nearestKeyframe?.id || null;
                const initX = activeCamera.x;
                const initY = activeCamera.y;
                const sensitivity = Math.max(1, activeCameraScale * 0.85);
                const move = (ev: PointerEvent) => {
                  if (Math.hypot(ev.clientX - downX, ev.clientY - downY) > 4) {
                    stageDragMovedRef.current = true;
                  }
                  const dx = (ev.clientX - downX) / Math.max(1, rect.width);
                  const dy = (ev.clientY - downY) / Math.max(1, rect.height);
                  const nextX = Math.max(0, Math.min(1, initX - dx / sensitivity));
                  const nextY =
                    activeCameraScale > 1.001
                      ? Math.max(0, Math.min(1, initY - dy / sensitivity))
                      : initY;
                  updateCameraValue({ x: nextX, y: nextY }, dragTargetKfId);
                };
                const up = () => {
                  setIsDraggingCrop(false);
                  window.removeEventListener("pointermove", move);
                  window.removeEventListener("pointerup", up);
                };
                window.addEventListener("pointermove", move);
                window.addEventListener("pointerup", up);
              }
            }}
            onClick={(e) => {
              if (moveTextMode !== "off") {
                e.stopPropagation();
                return;
              }
              if (isSelectingObject) {
                e.stopPropagation();
                handleClickObjectSelectionOnStage(e, activeCamera, activeRange);
                return;
              }
              if (isPickingWhiteBalance) {
                e.stopPropagation();
                handlePickWhiteBalanceAtEvent(e, activePanX);
                return;
              }
              if (!stageDragMovedRef.current) {
                togglePlay();
              }
            }}
            className={cn(
              "relative rounded-2xl overflow-hidden border shadow-2xl flex flex-col items-center justify-center transition-all select-none",
              layout === "card_white"
                ? "bg-[#F8FAFC] border-slate-300 text-slate-900"
                : layout === "card_dark"
                ? "bg-[#0B0D12] border-white/15 text-white"
                : "bg-[#0e1015] border-white/15 text-white",
              isVertical
                ? "h-full max-h-[calc(100vh-92px)] aspect-[9/16]"
                : layout === "square"
                ? "h-full max-h-[calc(100vh-110px)] aspect-square"
                : "w-full max-w-[780px] aspect-video",
              isSelectingObject
                ? "cursor-crosshair ring-2 ring-cyan-400/80"
                : isPickingWhiteBalance
                ? "cursor-crosshair ring-2 ring-primary/80"
                : layout === "blur"
                ? "cursor-move"
                : activeCameraScale > 1.001
                ? "cursor-grab active:cursor-grabbing"
                : (layout === "crop" || layout === "square")
                ? "cursor-ew-resize"
                : undefined
            )}
          >
            {isSelectingObject && (
              <div className="absolute top-3 left-1/2 -translate-x-1/2 z-40 px-3 py-1 rounded-full bg-black/85 border border-cyan-400/70 text-[11px] font-medium text-cyan-100 shadow-lg pointer-events-none whitespace-nowrap">
                Click any person or object to select (Shift+Click add · Alt+Click exclude · Esc cancel)
              </div>
            )}
            {isPickingWhiteBalance && (
              <div className="absolute top-3 left-1/2 -translate-x-1/2 z-40 px-3 py-1 rounded-full bg-black/80 border border-primary/60 text-[11px] font-medium text-white shadow-lg pointer-events-none whitespace-nowrap">
                Click a neutral white/gray area to set White Balance (Esc to cancel)
              </div>
            )}
            {/* Card 1-Line Top Headline */}
            {isCardLayout && showHeadline && activeHeadline && (
              <div className="absolute top-[11%] left-5 right-5 z-20 text-center pointer-events-none leading-tight">
                <span className="text-[15px] sm:text-[17px] font-bold tracking-tight">
                  {activeHeadline.split(/\s+/).slice(0, 10).map((w, idx) => {
                    const clean = w.replace(/[.,!?"']/g, "").toLowerCase();
                    const isAccent = accentWords.some(
                      (a) => a.trim().toLowerCase() === clean || w.toLowerCase().includes(a.trim().toLowerCase())
                    );
                    return (
                      <span
                        key={idx}
                        className={cn(
                          isAccent ? (layout === "card_white" ? "text-amber-600" : "text-amber-400") : undefined
                        )}
                      >
                        {idx > 0 ? " " : ""}
                        {w}
                      </span>
                    );
                  })}
                </span>
              </div>
            )}

            {/* Video / Ambient Blur Layer */}
            {mediaAvailable ? (
              <>
                {layout === "blur" && (
                  <video
                    ref={blurBgVideoRef}
                    src={getApiUrl(`/api/media/${encodeURIComponent(videoId)}`)}
                    crossOrigin="anonymous"
                    muted
                    playsInline
                    style={lumetriFilter.active ? { filter: "url(#catch-lumetri-grade)" } : undefined}
                    className="absolute inset-0 w-full h-full object-cover blur-2xl scale-125 opacity-65 pointer-events-none"
                  />
                )}
                {layout === "blur" && isDraggingBlurFg && (
                  <div className="absolute inset-0 pointer-events-none z-20">
                    <div
                      className={cn(
                        "absolute inset-y-0 left-1/2 w-px -translate-x-1/2",
                        fgOffsetX === 0 ? "bg-primary/90" : "bg-white/25"
                      )}
                    />
                    <div
                      className={cn(
                        "absolute inset-x-0 top-1/2 h-px -translate-y-1/2",
                        fgOffsetY === 0 ? "bg-primary/90" : "bg-white/25"
                      )}
                    />
                  </div>
                )}
                <div
                  style={
                    layout === "blur"
                      ? {
                          width: `${(fgScale * 100).toFixed(2)}%`,
                          left: `${(50 + fgOffsetX * 100).toFixed(2)}%`,
                          top: `${(50 + fgOffsetY * 100).toFixed(2)}%`,
                          transform: "translate(-50%, -50%)",
                        }
                      : undefined
                  }
                  className={cn(
                    "overflow-hidden flex items-center justify-center",
                    isCardLayout
                      ? cn("relative w-[88%] aspect-video rounded-xl border border-black/15 shadow-lg bg-black", showHeadline ? "mt-4" : "mt-0")
                      : layout === "blur"
                      ? "absolute aspect-video z-10 bg-black cursor-move"
                      : "relative w-full h-full"
                  )}
                >
                  <video
                    ref={videoRef}
                    src={getApiUrl(`/api/media/${encodeURIComponent(videoId)}`)}
                    crossOrigin="anonymous"
                    playsInline
                    preload="auto"
                    onLoadedMetadata={(e) => {
                      const v = e.currentTarget;
                      if (playheadRef.current > 0) {
                        v.currentTime = playheadRef.current;
                        if (blurBgVideoRef.current) blurBgVideoRef.current.currentTime = playheadRef.current;
                      }
                      if (isPlayingRef.current) {
                        void v.play().catch(() => {});
                        void blurBgVideoRef.current?.play().catch(() => {});
                      }
                    }}
                    onPlay={() => setIsPlaying(true)}
                    onPause={() => setIsPlaying(false)}
                    onTimeUpdate={(e) => syncPlaybackFrame(e.currentTarget)}
                    onSeeked={(e) => setPlayhead(e.currentTarget.currentTime)}
                    style={{
                      objectFit: layout === "crop" || layout === "square" ? "cover" : "contain",
                      objectPosition: `${(activePanX * 100).toFixed(2)}% ${(activePanY * 100).toFixed(2)}%`,
                      transform: `scale(${totalVideoZoom.toFixed(4)})`,
                      transformOrigin: `${(activePanX * 100).toFixed(2)}% ${(activePanY * 100).toFixed(2)}%`,
                      filter: lumetriFilter.active ? "url(#catch-lumetri-grade)" : undefined,
                    }}
                    className={cn("w-full h-full", isPickingWhiteBalance ? "cursor-crosshair" : "cursor-pointer")}
                  />
                  {isCardLayout && brollOverlayNode}
                </div>
              </>
            ) : !isLocalSource ? (
              <>
                {layout === "blur" && (
                  <img
                    src={`https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`}
                    alt=""
                    className="absolute inset-0 w-full h-full object-cover blur-2xl scale-125 opacity-65 pointer-events-none"
                  />
                )}
                {layout === "blur" && isDraggingBlurFg && (
                  <div className="absolute inset-0 pointer-events-none z-20">
                    <div
                      className={cn(
                        "absolute inset-y-0 left-1/2 w-px -translate-x-1/2",
                        fgOffsetX === 0 ? "bg-primary/90" : "bg-white/25"
                      )}
                    />
                    <div
                      className={cn(
                        "absolute inset-x-0 top-1/2 h-px -translate-y-1/2",
                        fgOffsetY === 0 ? "bg-primary/90" : "bg-white/25"
                      )}
                    />
                  </div>
                )}
                <div
                  style={
                    layout === "blur"
                      ? {
                          width: `${(fgScale * 100).toFixed(2)}%`,
                          left: `${(50 + fgOffsetX * 100).toFixed(2)}%`,
                          top: `${(50 + fgOffsetY * 100).toFixed(2)}%`,
                          transform: "translate(-50%, -50%)",
                        }
                      : undefined
                  }
                  className={cn(
                    "overflow-hidden flex items-center justify-center bg-black",
                    isCardLayout
                      ? cn("relative w-[88%] aspect-video rounded-xl border border-black/15 shadow-lg", showHeadline ? "mt-4" : "mt-0")
                      : layout === "blur"
                      ? "absolute aspect-video z-10 cursor-move"
                      : "relative w-full h-full"
                  )}
                >
                  <div
                    ref={ytMountRef}
                    style={
                      layout === "crop" || layout === "square"
                        ? {
                            position: "absolute",
                            left: "50%",
                            top: "50%",
                            height: "100%",
                            aspectRatio: "16 / 9",
                            maxWidth: "none",
                            transform: `translate(calc(-50% + ${(
                              (0.5 - activePanX) *
                              (1 - 1 / (layout === "crop" ? 256 / 81 : 16 / 9)) *
                              100
                            ).toFixed(3)}%), -50%) scale(${liveZoomScale.toFixed(4)})`,
                            transformOrigin: "center center",
                          }
                        : {
                            transform: `scale(${liveZoomScale.toFixed(4)})`,
                            transformOrigin: "center center",
                          }
                    }
                    className={cn(
                      "[&>iframe]:w-full [&>iframe]:h-full [&>iframe]:border-0 pointer-events-none",
                      layout === "crop" || layout === "square" ? "h-full" : "w-full h-full",
                      ytReady && !ytFailed ? "opacity-100" : "opacity-0"
                    )}
                  />
                  {(!ytReady || ytFailed) && (
                    <img
                      src={`https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`}
                      alt={analysis.meta.title}
                      style={{
                        objectFit: layout === "crop" || layout === "square" ? "cover" : "contain",
                        objectPosition: layout === "crop" || layout === "square" ? `${activePanX * 100}% center` : "center center",
                        transform: `scale(${liveZoomScale.toFixed(4)})`,
                        transformOrigin: "center center",
                      }}
                      className="w-full h-full pointer-events-none"
                    />
                  )}
                  {isCardLayout && brollOverlayNode}
                </div>
                {!ytReady && (
                  <div className="absolute bottom-2 inset-x-3 text-center bg-black/75 rounded px-2 py-1 text-[10px] text-white/80 pointer-events-none z-20">
                    {ytFailed ? "YouTube preview unavailable — caching HD MP4..." : "Loading YouTube preview stream..."}
                  </div>
                )}
              </>
            ) : (
              <div
                style={
                  layout === "blur"
                    ? {
                        width: `${(fgScale * 100).toFixed(2)}%`,
                        left: `${(50 + fgOffsetX * 100).toFixed(2)}%`,
                        top: `${(50 + fgOffsetY * 100).toFixed(2)}%`,
                        transform: "translate(-50%, -50%)",
                      }
                    : undefined
                }
                className={cn(
                  "overflow-hidden flex items-center justify-center bg-black",
                  isCardLayout
                    ? cn("relative w-[88%] aspect-video rounded-xl", showHeadline ? "mt-4" : "mt-0")
                    : layout === "blur"
                    ? "absolute aspect-video z-10 cursor-move"
                    : "relative w-full h-full"
                )}
              >
                <img
                  src={getApiUrl(`/api/thumb?video=${encodeURIComponent(videoId)}&t=2`)}
                  alt={analysis.meta.title}
                  style={{
                    objectFit: layout === "crop" || layout === "square" ? "cover" : "contain",
                    objectPosition: layout === "crop" || layout === "square" ? `${activePanX * 100}% center` : "center center",
                    transform: `scale(${liveZoomScale.toFixed(4)})`,
                    transformOrigin: "center center",
                  }}
                  className="w-full h-full"
                />
                <div className="absolute bottom-2 inset-x-2 text-center bg-black/75 rounded px-2 py-1 text-[10px] text-white/80">
                  Preview image (preparing local video...)
                </div>
                {isCardLayout && brollOverlayNode}
              </div>
            )}

            {/* V2 B-Roll Cutaway Overlay (Non-card modes fill active canvas cleanly above V1 and below V3 captions) */}
            {!isCardLayout && brollOverlayNode}

            {/* TikTok / Reels / Shorts Safe-Zone Overlay */}
            {showSafeZone && isVertical && (
              <div className="absolute inset-0 pointer-events-none z-20">
                <div className="absolute right-2 bottom-16 w-9 h-40 rounded-lg border border-dashed border-current/25" />
                <div className="absolute left-3 right-14 bottom-3 h-14 rounded-lg border border-dashed border-current/25" />
              </div>
            )}

            {/* Checkerboard Transparency Preview Canvas (when exporting alpha layers) */}
            {isAlphaExportMode && showCheckerboard && (
              <div
                data-testid="alpha-checkerboard"
                className="absolute inset-0 z-[25] pointer-events-none"
                style={{
                  backgroundColor: "#14161f",
                  backgroundImage:
                    "linear-gradient(45deg, #232736 25%, transparent 25%), linear-gradient(-45deg, #232736 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #232736 75%), linear-gradient(-45deg, transparent 75%, #232736 75%)",
                  backgroundSize: "24px 24px",
                  backgroundPosition: "0 0, 0 12px, 12px -12px, -12px 0",
                }}
              />
            )}

            {/* Editorial Overlays: Speaker Title Card & Progressive Glow Quote Reveal (1:1 with FFmpeg Export) */}
            {(editorialOverlaysByClip[activeClipKey] || [])
              .filter((o) => currentEdlSec >= o.timeline_start && currentEdlSec <= o.timeline_end)
              .map((ov) => {
                const dur = Math.max(0.3, ov.timeline_end - ov.timeline_start);
                const tRel = currentEdlSec - ov.timeline_start;
                const fadeIn = Math.min(1, tRel / 0.28);
                const fadeOut = Math.min(1, (ov.timeline_end - currentEdlSec) / 0.28);
                const envOpacity = Math.max(0, Math.min(fadeIn, fadeOut));

                if (ov.type === "speaker_card") {
                  const pos = ov.position || "right";
                  const defaultX = pos === "left" ? 7 : pos === "center" ? 50 : 93;
                  const defaultY = isVertical ? 72 : 66;
                  const curX = ov.pos_x ?? defaultX;
                  const curY = ov.pos_y ?? defaultY;
                  const ovScale = ov.scale ?? 1.0;
                  const xShift = pos === "left" ? "0%" : pos === "center" ? "-50%" : "-100%";
                  const alignClass =
                    pos === "center"
                      ? "items-center text-center"
                      : pos === "right"
                      ? "items-end text-right"
                      : "items-start text-left";
                  // 1:1 proportional sizing with backend motion_overlays.py (short_dim * 0.068 vertical / 0.088 landscape)
                  const previewShortDim =
                    stageWidth > 0
                      ? isVertical || layout === "square"
                        ? stageWidth
                        : Math.round((stageWidth * 9) / 16)
                      : 360;
                  const nameFontPx = Math.max(
                    10,
                    Math.round(previewShortDim * (isVertical ? 0.068 : 0.088) * ovScale)
                  );
                  const subFontPx = Math.max(8, Math.round(nameFontPx * 0.36));
                  return (
                    <div
                      key={ov.id}
                      data-testid="editorial-speaker-card"
                      onPointerDown={(e) => handleStartDragEditorialOverlay(e, ov, defaultX, defaultY)}
                      onClick={(e) => e.stopPropagation()}
                      title="Drag to reposition Speaker Title Card"
                      style={{
                        left: `${curX}%`,
                        top: `${curY}%`,
                        opacity: envOpacity,
                        transform: `translate(${xShift}, ${((1 - fadeIn) * 8).toFixed(1)}px)`,
                      }}
                      className={cn(
                        "absolute z-[26] pointer-events-auto cursor-grab active:cursor-grabbing flex flex-col rounded-md px-1.5 py-1 hover:ring-1 hover:ring-white/40 transition-shadow select-none",
                        alignClass
                      )}
                    >
                      <div
                        style={{
                          fontFamily: '"Inter Black", "Inter ExtraBold", sans-serif',
                          fontSize: `${nameFontPx}px`,
                          transform: "scaleX(0.78)",
                          transformOrigin:
                            pos === "center"
                              ? "center center"
                              : pos === "right"
                              ? "right center"
                              : "left center",
                          textShadow: "0 3px 14px rgba(0,0,0,0.62)",
                          letterSpacing: "-0.02em",
                        }}
                        className="leading-[0.92] font-black text-white uppercase whitespace-nowrap"
                      >
                        {ov.text || "SPEAKER NAME"}
                      </div>
                      {ov.subtext && (
                        <div
                          style={{
                            fontFamily: '"Playfair Display", Georgia, serif',
                            fontSize: `${subFontPx}px`,
                            textShadow: "0 2px 8px rgba(0,0,0,0.7)",
                          }}
                          className="leading-snug text-white/95 mt-0.5 whitespace-nowrap"
                        >
                          {ov.subtext}
                        </div>
                      )}
                    </div>
                  );
                }

                if (ov.type === "quote_reveal") {
                  const pos = ov.position || "left";
                  const defaultX = pos === "left" ? 6 : pos === "center" ? 50 : 94;
                  const defaultY = 11;
                  const curX = ov.pos_x ?? defaultX;
                  const curY = ov.pos_y ?? defaultY;
                  const xShift = pos === "left" ? "0%" : pos === "center" ? "-50%" : "-100%";
                  const tokens = (ov.text || "").split(/\s+/).filter(Boolean);
                  const hasSyncedTimings =
                    Array.isArray(ov.word_timings) && ov.word_timings.length === tokens.length;
                  const weights = tokens.map((w) => Math.max(2, w.length));
                  const totalW = weights.reduce((a, b) => a + b, 0) || 1;
                  const span = Math.max(0.25, dur - 0.42);
                  let acc = 0;
                  const wordStarts = tokens.map((_, idx) => {
                    if (hasSyncedTimings && ov.word_timings) {
                      return Math.max(0.05, ov.word_timings[idx].start - ov.timeline_start);
                    }
                    const s = 0.12 + (acc / totalW) * span;
                    acc += weights[idx];
                    return s;
                  });

                  const scrimGradient =
                    pos === "left"
                      ? "linear-gradient(90deg, rgba(8,10,14,0.48) 0%, rgba(8,10,14,0.22) 56%, rgba(8,10,14,0) 82%)"
                      : pos === "right"
                      ? "linear-gradient(270deg, rgba(8,10,14,0.48) 0%, rgba(8,10,14,0.22) 56%, rgba(8,10,14,0) 82%)"
                      : "radial-gradient(circle at center, rgba(8,10,14,0.46) 0%, rgba(8,10,14,0) 76%)";

                  const textAlignClass =
                    pos === "left" ? "text-left" : pos === "right" ? "text-right" : "text-center";

                  return (
                    <div
                      key={ov.id}
                      data-testid="editorial-quote-reveal"
                      style={{ opacity: envOpacity }}
                      className="absolute inset-0 z-[26] pointer-events-none"
                    >
                      <div className="absolute inset-0" style={{ background: scrimGradient }} />
                      <div
                        onPointerDown={(e) => handleStartDragEditorialOverlay(e, ov, defaultX, defaultY)}
                        onClick={(e) => e.stopPropagation()}
                        title="Drag to reposition Quote Reveal"
                        style={{
                          left: `${curX}%`,
                          top: `${curY}%`,
                          transform: `translateX(${xShift})`,
                        }}
                        className={cn(
                          "absolute flex flex-col pointer-events-auto cursor-grab active:cursor-grabbing rounded-md p-1.5 hover:ring-1 hover:ring-white/35 transition-shadow select-none",
                          isVertical ? "w-[84%]" : "w-[56%]",
                          textAlignClass
                        )}
                      >
                        <div
                          style={{
                            fontFamily: '"Playfair Display", Georgia, serif',
                            textShadow: "0 0 12px rgba(255,255,255,0.75), 0 0 24px rgba(255,255,255,0.35)",
                          }}
                          className="text-[28px] leading-none italic font-bold text-white mb-1.5 select-none"
                        >
                          &ldquo; &rdquo;
                        </div>
                        <p
                          style={{ fontFamily: '"Playfair Display", Georgia, serif' }}
                          className={cn(
                            "italic leading-[1.24] tracking-[-0.005em]",
                            tokens.length > 32 ? "text-[12px]" : tokens.length > 18 ? "text-[14px]" : "text-[16px]"
                          )}
                        >
                          {tokens.map((tok, idx) => {
                            const prog = Math.max(0, Math.min(1, (tRel - wordStarts[idx]) / 0.18));
                            const eased = 1 - Math.pow(1 - prog, 3);
                            const alpha = 0.28 + 0.72 * eased;
                            const glowAlpha = (0.78 * eased).toFixed(2);
                            const haloAlpha = (0.36 * eased).toFixed(2);
                            return (
                              <span
                                key={`${ov.id}_w_${idx}`}
                                style={{
                                  color: `rgba(255,255,255,${alpha.toFixed(3)})`,
                                  textShadow:
                                    eased > 0.05
                                      ? `0 0 10px rgba(255,255,255,${glowAlpha}), 0 0 22px rgba(255,255,255,${haloAlpha})`
                                      : "none",
                                }}
                              >
                                {tok}{idx < tokens.length - 1 ? " " : ""}
                              </span>
                            );
                          })}
                        </p>
                        {ov.subtext && (
                          <div
                            style={{ fontFamily: '"Playfair Display", Georgia, serif' }}
                            className="mt-2 text-[10px] text-white/75"
                          >
                            {ov.subtext}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                }
                return null;
              })}

            {/* DEPTH LAYER 2: Behind-Subject Custom Display Text (strictly between Background & AI Foreground Cutout) */}
            {objectSelection.enabled &&
              objectSelection.behindTextLayers.map((ly) => {
                if (!ly.text.trim()) return null;
                if (currentEdlSec < ly.startSec || currentEdlSec > ly.endSec) return null;
                const fontFamily =
                  ly.font === "playfair_italic"
                    ? '"Playfair Display", Georgia, serif'
                    : ly.font === "condensed"
                    ? 'Impact, "Arial Narrow", "Inter", sans-serif'
                    : '"Inter", system-ui, sans-serif';
                const pxSize = Math.max(14, Math.round(stageWidth * (ly.sizePct / 100)));
                return (
                  <div
                    key={ly.id}
                    style={{
                      left: `${ly.posX}%`,
                      top: `${ly.posY}%`,
                      transform: "translate(-50%, -50%)",
                      opacity: ly.opacity,
                      color: ly.color,
                      fontFamily,
                      fontSize: `${pxSize}px`,
                      fontWeight: ly.font === "playfair_italic" ? 700 : 900,
                      fontStyle: ly.font === "playfair_italic" ? "italic" : "normal",
                      textShadow: "0 4px 20px rgba(0,0,0,0.55)",
                    }}
                    className="absolute z-[16] pointer-events-none text-center leading-[0.98] tracking-tight whitespace-pre-wrap max-w-[92%] select-none"
                  >
                    {ly.uppercase ? ly.text.toUpperCase() : ly.text}
                  </div>
                );
              })}

            {/* Live Synced 1:1 Viral Caption Preview Overlay (routes behind AI cutout when captionsBehindSubject is ON) */}
            {activePreset.burnCaptions && (
              <div
                className={cn(
                  "absolute inset-0",
                  moveTextMode !== "off" ? "pointer-events-auto z-35" : "pointer-events-none",
                  moveTextMode === "off" &&
                    (objectSelection.enabled && objectSelection.captionsBehindSubject ? "z-[18]" : "z-30")
                )}
              >
                {/* Center Snap Crosshairs + Coordinate Pill while dragging text on screen */}
                {dragCaptionGuide && (
                  <div className="absolute inset-0 pointer-events-none z-40">
                    {dragCaptionGuide.snapX && (
                      <div className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-primary shadow-[0_0_8px_rgba(139,92,246,0.9)]" />
                    )}
                    {dragCaptionGuide.snapY && (
                      <div className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-primary shadow-[0_0_8px_rgba(139,92,246,0.9)]" />
                    )}
                    <div
                      style={{
                        left: `${Math.max(16, Math.min(84, dragCaptionGuide.xPct))}%`,
                        top: `${Math.max(10, dragCaptionGuide.yPct - 8)}%`,
                      }}
                      className="absolute -translate-x-1/2 -translate-y-full px-2 py-0.5 rounded-md bg-black/90 border border-primary/60 text-[10px] font-mono text-white whitespace-nowrap shadow-lg"
                    >
                      &ldquo;{dragCaptionGuide.label}&rdquo; · {Math.round(dragCaptionGuide.xPct)}%, {Math.round(dragCaptionGuide.yPct)}%
                    </div>
                  </div>
                )}

                <CaptionStageOverlay
                  plan={captionPlan}
                  activeEvent={activeCaptionEvent}
                  activeFlatPosterBeat={activeFlatPosterBeat}
                  stageWidth={stageWidth}
                  playhead={currentEdlSec}
                  layout={layout}
                  glowEnabled={effectiveGlowEnabled}
                  glowColor={captionGlowColor}
                  textAnimation={textAnimation}
                  mixedSerifHero={mixedSerifHero}
                  moveMode={moveTextMode}
                  onStartDragCaption={handleStartDragCaption}
                />
              </div>
            )}

            {/* Floating On-Screen Move Text Bar (appears at top of preview when Move Text is toggled ON) */}
            {moveTextMode !== "off" && (
              <div
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
                data-testid="move-text-floating-bar"
                className="absolute top-2.5 left-1/2 -translate-x-1/2 z-40 flex items-center gap-1.5 px-2 py-1 rounded-full bg-black/85 backdrop-blur-md border border-primary/50 shadow-xl text-white max-w-[94%]"
              >
                <div className="inline-flex items-center rounded-full bg-white/10 p-0.5">
                  <button
                    type="button"
                    onClick={() => setMoveTextMode("word")}
                    className={cn(
                      "px-2 py-0.5 rounded-full text-[10px] font-semibold cursor-pointer transition-colors whitespace-nowrap",
                      moveTextMode === "word" ? "bg-primary text-white" : "text-white/75 hover:text-white"
                    )}
                  >
                    Single Word
                  </button>
                  <button
                    type="button"
                    onClick={() => setMoveTextMode("line")}
                    className={cn(
                      "px-2 py-0.5 rounded-full text-[10px] font-semibold cursor-pointer transition-colors whitespace-nowrap",
                      moveTextMode === "line" ? "bg-primary text-white" : "text-white/75 hover:text-white"
                    )}
                  >
                    Whole Line
                  </button>
                </div>
                {activeCaptionEvent &&
                  activeCaptionEvent.words.some((w) => Boolean(wordPositionOverrides[w.key])) && (
                    <button
                      type="button"
                      onClick={() => {
                        const keys = activeCaptionEvent.words.map((w) => w.key);
                        setWordPositionOverrides((prev) => {
                          const next = { ...prev };
                          for (const k of keys) delete next[k];
                          return next;
                        });
                      }}
                      title="Reset position of current text"
                      className="px-2 py-0.5 rounded-full bg-white/10 hover:bg-amber-500/30 text-[10px] font-medium text-amber-300 cursor-pointer whitespace-nowrap"
                    >
                      Reset
                    </button>
                  )}
                {Object.keys(wordPositionOverrides).length > 0 && (
                  <button
                    type="button"
                    onClick={() => setWordPositionOverrides({})}
                    title="Reset all custom text positions"
                    className="px-2 py-0.5 rounded-full bg-white/10 hover:bg-rose-500/30 text-[10px] font-medium text-rose-300 cursor-pointer whitespace-nowrap"
                  >
                    Reset All
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setMoveTextMode("off")}
                  className="px-2 py-0.5 rounded-full bg-white/15 hover:bg-white/25 text-[10px] font-semibold text-white cursor-pointer whitespace-nowrap"
                >
                  Done
                </button>
              </div>
            )}

            {/* DEPTH LAYER 3: Moving 60fps AI-Segmented Foreground Video Layer (pops cleanly IN FRONT of behind-subject text & captions) */}
            {objectSelection.enabled && objectTrackedMask?.maskUrl ? (
              <div
                style={
                  layout === "blur"
                    ? {
                        width: `${(fgScale * 100).toFixed(2)}%`,
                        left: `${(50 + fgOffsetX * 100).toFixed(2)}%`,
                        top: `${(50 + fgOffsetY * 100).toFixed(2)}%`,
                        transform: "translate(-50%, -50%)",
                      }
                    : undefined
                }
                className={cn(
                  "overflow-hidden flex items-center justify-center pointer-events-none z-[22]",
                  isCardLayout
                    ? cn("absolute w-[88%] aspect-video rounded-xl", showHeadline ? "mt-4" : "mt-0")
                    : layout === "blur"
                    ? "absolute aspect-video"
                    : "absolute inset-0 w-full h-full"
                )}
              >
                <ForegroundCutoutCanvas
                  videoRef={videoRef}
                  maskUrl={objectTrackedMask.maskUrl}
                  maskStartSec={objectTrackedMask.startSec}
                  showMaskTint={showObjectMaskOverlay}
                  style={{
                    objectFit: layout === "crop" || layout === "square" ? "cover" : "contain",
                    objectPosition: `${(activePanX * 100).toFixed(2)}% ${(activePanY * 100).toFixed(2)}%`,
                    transform: `scale(${totalVideoZoom.toFixed(4)})`,
                    transformOrigin: `${(activePanX * 100).toFixed(2)}% ${(activePanY * 100).toFixed(2)}%`,
                    filter: lumetriFilter.active ? "url(#catch-lumetri-grade)" : undefined,
                  }}
                />
              </div>
            ) : (
              <>
                {objectSelection.enabled && objectCutoutPreview?.cutoutDataUrl && (
                  <img
                    src={objectCutoutPreview.cutoutDataUrl}
                    alt=""
                    style={lumetriFilter.active ? { filter: "url(#catch-lumetri-grade)" } : undefined}
                    className="absolute inset-0 w-full h-full object-cover pointer-events-none z-[22] select-none"
                  />
                )}
                {objectSelection.enabled && showObjectMaskOverlay && objectCutoutPreview?.maskOverlayDataUrl && (
                  <img
                    src={objectCutoutPreview.maskOverlayDataUrl}
                    alt=""
                    className="absolute inset-0 w-full h-full object-cover pointer-events-none z-[24] select-none"
                  />
                )}
              </>
            )}
            {objectSelection.enabled &&
              showObjectMaskOverlay &&
              objectSelection.mode === "point_select" &&
              objectSelection.points.map((pt, idx) => (
                <div
                  key={`objpt_${idx}`}
                  style={{ left: `${pt.x * 100}%`, top: `${pt.y * 100}%` }}
                  className={cn(
                    "absolute w-3 h-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow pointer-events-none z-[25]",
                    pt.label === 1 ? "bg-cyan-400" : "bg-rose-500"
                  )}
                />
              ))}

            {(layout === "crop" || layout === "square" || hasManualKeyframes || activeCameraScale > 1.005) && (
              <div
                className={cn(
                  "absolute top-2.5 right-2.5 px-2 py-0.5 rounded bg-black/75 text-[10px] text-white/90 pointer-events-none z-20 transition-opacity font-mono",
                  isDraggingCrop ? "opacity-100" : "opacity-65"
                )}
              >
                {hasManualKeyframes
                  ? `Keyframes · ${activeCameraScale.toFixed(2)}x (${Math.round(activePanX * 100)}%, ${Math.round(activePanY * 100)}%)`
                  : activeCameraScale > 1.005
                  ? `Zoom ${activeCameraScale.toFixed(2)}x · Drag to reframe (${Math.round(activePanX * 100)}%, ${Math.round(activePanY * 100)}%)`
                  : autoFaceTrack
                  ? `Auto Face Track (fallback ${Math.round(cropX * 100)}%)`
                  : `Drag to pan (${Math.round(cropX * 100)}%)`}
              </div>
            )}
            {layout === "blur" && (
              <div
                className={cn(
                  "absolute top-2.5 right-2.5 px-2 py-0.5 rounded bg-black/75 text-[10px] text-white/90 pointer-events-none z-20 transition-opacity",
                  isDraggingBlurFg ? "opacity-100" : "opacity-65"
                )}
              >
                Drag foreground ({fgScale.toFixed(1)}x)
              </div>
            )}

            {/* Floating Apple Frosted Glass Video Player Capsule */}
            <div
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              className="absolute inset-x-1.5 bottom-2 z-30 px-2.5 py-1.5 rounded-2xl bg-black/55 apple-glass border border-white/[0.12] shadow-[0_12px_32px_rgba(0,0,0,0.52)] space-y-1.5"
            >
              <div className="flex items-center justify-between gap-1 text-white min-w-0">
                <div className="flex items-center gap-1.5 min-w-0">
                  <button
                    type="button"
                    onClick={togglePlay}
                    title={isPlaying ? "Pause" : "Play"}
                    className="w-6 h-6 rounded-full bg-white/15 hover:bg-white/25 backdrop-blur-sm flex items-center justify-center cursor-pointer transition-colors shrink-0"
                  >
                    {isPlaying ? (
                      <Pause className="w-3 h-3 fill-current" />
                    ) : (
                      <Play className="w-3 h-3 fill-current ml-0.5" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const next = !isPreviewMuted;
                      setIsPreviewMuted(next);
                      if (videoRef.current) videoRef.current.muted = next;
                    }}
                    title={isPreviewMuted ? "Unmute" : "Mute"}
                    className="text-white/85 hover:text-white cursor-pointer shrink-0"
                  >
                    {isPreviewMuted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
                  </button>
                  <span className="text-[10.5px] font-mono tabular-nums text-white/90 whitespace-nowrap shrink-0">
                    {formatTimestamp(Math.max(0, currentEdlSec), false)}/{formatTimestamp(Math.max(0, edlTimeline.totalDuration), false)}
                  </span>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  {activePreset.burnCaptions && (
                    <button
                      type="button"
                      data-testid="stage-move-text-toggle"
                      onClick={() => setMoveTextMode((p) => (p === "off" ? "word" : "off"))}
                      title={
                        moveTextMode === "off"
                          ? "Drag any single word or line directly on the video screen"
                          : "Exit Move Text mode"
                      }
                      className={cn(
                        "h-5.5 px-1.5 py-0.5 rounded-full text-[10px] font-semibold flex items-center gap-1 cursor-pointer transition-colors border whitespace-nowrap shrink-0",
                        moveTextMode !== "off"
                          ? "bg-primary border-primary-hover text-white shadow-[0_0_10px_rgba(139,92,246,0.5)]"
                          : "bg-white/10 border-white/15 text-white/85 hover:bg-white/20 hover:text-white"
                      )}
                    >
                      <Move className="w-2.5 h-2.5 shrink-0" />
                      <span>Move</span>
                    </button>
                  )}
                  {isVertical && (
                    <button
                      type="button"
                      onClick={() => setShowSafeZone((p) => !p)}
                      title="Toggle Safe Zone guides"
                      className={cn(
                        "p-1 rounded transition-colors cursor-pointer",
                        showSafeZone ? "text-primary bg-white/15" : "text-white/75 hover:text-white"
                      )}
                    >
                      <Eye className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      const el = stageContainerRef.current;
                      if (!el) return;
                      if (document.fullscreenElement) {
                        void document.exitFullscreen().catch(() => {});
                      } else {
                        void el.requestFullscreen?.().catch(() => {});
                      }
                    }}
                    title="Fullscreen preview"
                    className="text-white/80 hover:text-white cursor-pointer"
                  >
                    <Maximize2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
              {/* Sleek Interactive Progress Scrubber */}
              <div
                onClick={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
                  seekToClipTime(ratio * Math.max(0.1, edlTimeline.totalDuration));
                }}
                className="relative h-1.5 rounded-full bg-white/25 cursor-pointer group/scrub"
              >
                <div
                  style={{
                    width: `${Math.max(0, Math.min(100, (currentEdlSec / Math.max(0.1, edlTimeline.totalDuration)) * 100)).toFixed(2)}%`,
                  }}
                  className="h-full rounded-full bg-primary transition-[width] duration-75"
                />
              </div>
            </div>
          </div>
        </div>
      </main>

      {/* RIGHT PANEL (~340px): Apple Pro Tabbed Inspector (Style | Looks | Timing | Media | Colors) */}
      <aside className="w-[344px] border-l border-white/[0.07] bg-panel flex flex-col overflow-hidden shrink-0">
        {/* Top Apple Segmented Control */}
        <div className="px-3.5 pt-3 pb-2.5 border-b border-white/[0.06] bg-panel shrink-0">
          <div className="grid grid-cols-5 gap-0.5 p-1 rounded-[12px] bg-black/35 border border-white/[0.06]">
            {[
              { id: "style", label: "Style" },
              { id: "looks", label: "Looks" },
              { id: "timing", label: "Timing" },
              { id: "media", label: "Media" },
              { id: "colors", label: "Colors" },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setInspectorTab(tab.id as "style" | "looks" | "timing" | "media" | "colors");
                  if (tab.id !== "colors") setIsPickingWhiteBalance(false);
                }}
                className={cn(
                  "py-1.5 rounded-[8px] text-[11px] font-medium transition-all cursor-pointer text-center relative",
                  inspectorTab === tab.id
                    ? "bg-white/[0.13] text-white font-semibold shadow-[0_1px_3px_rgba(0,0,0,0.45),inset_0_0.5px_0_rgba(255,255,255,0.18)]"
                    : "text-text-secondary hover:text-text"
                )}
              >
                {tab.label}
                {tab.id === "colors" && lumetriFilter.active && (
                  <span
                    aria-label="Color grade active"
                    className="inline-block w-1.5 h-1.5 rounded-full bg-primary ml-0.5 align-middle"
                  />
                )}
              </button>
            ))}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-4 py-4 space-y-5 text-left">
          {/* TAB 1: STYLE (Active Look Summary + Text Controls + Frame & Camera) */}
          {inspectorTab === "style" && (
            <>
          {/* Active Look Quick Card */}
          <section className="p-3.5 rounded-2xl bg-white/[0.03] border border-white/[0.07] shadow-[inset_0_1px_0_rgba(255,255,255,0.05)] flex items-center justify-between gap-2.5">
            <div className="min-w-0">
              <div className="text-[9.5px] font-semibold uppercase tracking-[0.08em] text-text-tertiary">Look</div>
              <div className="text-[13.5px] font-semibold tracking-[-0.015em] text-text truncate">{activePreset.name}</div>
              <div className="text-[11px] text-text-muted truncate">{activePreset.description || "Active caption style"}</div>
            </div>
            <button
              type="button"
              onClick={() => setInspectorTab("looks")}
              className="h-7 px-3 rounded-full border border-white/[0.1] bg-white/[0.06] hover:bg-white/[0.12] text-[11px] font-medium text-text shrink-0 cursor-pointer transition-all"
            >
              Change
            </button>
          </section>

          {/* Frame & Layout */}
          <section className="space-y-3">
            <h3 className="text-[11px] font-semibold uppercase tracking-[0.07em] text-text-tertiary">
              Frame &amp; Layout
            </h3>

            <div className="grid grid-cols-3 gap-1.5">
              {LAYOUT_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    manualLayoutLockedRef.current = true;
                    setLayout(opt.id);
                    setShowHeadline(opt.id === "card_white" || opt.id === "card_dark");
                  }}
                  className={cn(
                    "px-2 py-2 rounded-lg border text-11 font-medium transition-colors cursor-pointer text-center",
                    layout === opt.id
                      ? "bg-primary/15 border-primary text-primary"
                      : "bg-recessed/70 border-hairline text-text-secondary hover:text-text"
                  )}
                >
                  {opt.short}
                </button>
              ))}
            </div>

            <div className="space-y-2.5">
              {(layout === "crop" || layout === "square") && (
                <label className="flex items-center justify-between p-2 rounded-lg bg-recessed/60 cursor-pointer text-12">
                  <div>
                    <div className="flex items-center gap-1.5">
                      <span className="text-text-secondary font-medium">Auto Face Track</span>
                      {(hasManualKeyframes || activeCameraScale > 1.005) && (
                        <span className="px-1.5 py-0.5 rounded bg-primary/15 text-primary text-[9px] font-semibold">
                          Manual framing active
                        </span>
                      )}
                    </div>
                    <span className="block text-[10px] text-text-tertiary">
                      {hasManualKeyframes || activeCameraScale > 1.005
                        ? "Overridden by manual scale & keyframes below"
                        : "Locks active speaker, ignores 1-2s interjections"}
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    aria-label="Auto Face Track"
                    checked={autoFaceTrack}
                    onChange={(e) => setAutoFaceTrack(e.target.checked)}
                    className="w-4 h-4 accent-primary rounded cursor-pointer"
                  />
                </label>
              )}

              {/* Footage Scale (100%–400%) + 2D Pan X/Y Controls — Works on ALL Aspect Ratios */}
              <div className="p-2.5 rounded-lg bg-recessed/50 border border-hairline/80 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-text-secondary">
                    Footage Scale &amp; Crop
                  </span>
                  {(activeCameraScale > 1.005 || Math.abs(activePanX - 0.5) > 0.005 || Math.abs(activePanY - 0.5) > 0.005) && (
                    <button
                      type="button"
                      onClick={handleResetFraming}
                      className="text-[10px] text-text-muted hover:text-primary flex items-center gap-1 cursor-pointer"
                      title="Reset Scale, X, and Y to default"
                    >
                      <RotateCcw className="w-2.5 h-2.5" />
                      <span>Reset</span>
                    </button>
                  )}
                </div>

                {/* Scale Slider + Quick Presets */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-11 text-text-secondary">
                    <span>{nearestKeyframe ? "Keyframe Scale" : "Scale (Zoom)"}</span>
                    <span className="font-mono text-[11px]">
                      {Math.round(activeCameraScale * 100)}% ({activeCameraScale.toFixed(2)}x)
                    </span>
                  </div>
                  <input
                    type="range"
                    aria-label="Footage Scale"
                    min={MIN_CAMERA_SCALE}
                    max={MAX_CAMERA_SCALE}
                    step={0.05}
                    value={activeCameraScale}
                    onChange={(e) => updateCameraValue({ scale: Number(e.target.value) })}
                    className="w-full accent-primary cursor-pointer"
                  />
                  <div className="grid grid-cols-4 gap-1 pt-0.5">
                    {[1.0, 1.5, 2.0, 3.0].map((sc) => (
                      <button
                        key={sc}
                        type="button"
                        onClick={() => updateCameraValue({ scale: sc })}
                        className={cn(
                          "py-0.5 rounded border text-[10px] font-mono cursor-pointer transition-colors",
                          Math.abs(activeCameraScale - sc) < 0.03
                            ? "bg-primary/15 border-primary text-primary font-semibold"
                            : "bg-card/60 border-hairline text-text-muted hover:text-text"
                        )}
                      >
                        {sc === 1.0 ? "1x" : `${sc}x`}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Position X (Horizontal Pan) */}
                <div className="space-y-1">
                  <div className="flex justify-between text-11 text-text-secondary">
                    <span>
                      {nearestKeyframe
                        ? `Position X (${describePanPosition(activePanX)})`
                        : "Position X (Pan)"}
                    </span>
                    <span className="font-mono">{Math.round(activePanX * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    aria-label="Position X"
                    min={0}
                    max={1}
                    step={0.01}
                    value={activePanX}
                    onChange={(e) => updateCameraValue({ x: Number(e.target.value) })}
                    className="w-full accent-primary cursor-pointer"
                  />
                </div>

                {/* Position Y (Vertical Pan / Tilt) */}
                <div className="space-y-1">
                  <div className="flex justify-between text-11 text-text-secondary">
                    <span>{nearestKeyframe ? "Position Y (Keyframe)" : "Position Y (Tilt)"}</span>
                    <span className="font-mono">{Math.round(activePanY * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    aria-label="Position Y"
                    min={0}
                    max={1}
                    step={0.01}
                    value={activePanY}
                    onChange={(e) => updateCameraValue({ y: Number(e.target.value) })}
                    className="w-full accent-primary cursor-pointer"
                  />
                </div>
              </div>

              {/* Manual Camera Keyframes & Lock Interface — Works on ALL Aspect Ratios */}
              <div className="p-2.5 rounded-lg bg-recessed/50 border border-hairline/80 space-y-2">
                <div className="flex items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[11px] font-semibold text-text-secondary">Camera Keyframes</span>
                    <span
                      data-testid="keyframe-count"
                      className="px-1.5 py-0.5 rounded-full bg-card border border-hairline text-[10px] font-mono text-text-muted"
                    >
                      {panKeyframes.length}
                    </span>
                  </div>
                  <div className="flex items-center gap-1">
                    {hasManualKeyframes && (
                      <>
                        <button
                          type="button"
                          onClick={() => handleJumpKeyframe(-1)}
                          title="Previous keyframe"
                          aria-label="Previous keyframe"
                          className="h-6 w-5 rounded bg-card border border-hairline text-text-muted hover:text-text flex items-center justify-center cursor-pointer"
                        >
                          <ChevronLeft className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleJumpKeyframe(1)}
                          title="Next keyframe"
                          aria-label="Next keyframe"
                          className="h-6 w-5 rounded bg-card border border-hairline text-text-muted hover:text-text flex items-center justify-center cursor-pointer"
                        >
                          <ChevronRight className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={handleClearKeyframes}
                          className="text-[10px] text-text-muted hover:text-rose-400 px-1 cursor-pointer"
                        >
                          Clear
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={handleLockKeyframeHere}
                      className="h-6 px-2 rounded bg-primary/15 hover:bg-primary/25 border border-primary/40 text-primary text-[10px] font-semibold flex items-center gap-1 cursor-pointer transition-colors"
                    >
                      <Plus className="w-3 h-3" />
                      <span>{nearestKeyframe ? "Update" : "Lock Here"}</span>
                    </button>
                  </div>
                </div>

                {/* Interactive Mini Keyframe Track */}
                <div
                  data-testid="keyframe-track"
                  onClick={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
                    seekToClipTime(ratio * edlTimeline.totalDuration);
                  }}
                  className="relative h-5 rounded bg-card border border-hairline/70 cursor-pointer flex items-center px-1.5"
                  title="Click track to seek, or click a diamond to select keyframe"
                >
                  <div className="w-full h-[2px] bg-white/10 rounded-full" />
                  {/* Live Playhead */}
                  <div
                    style={{
                      left: `${Math.max(0, Math.min(100, (currentEdlSec / Math.max(0.1, edlTimeline.totalDuration)) * 100)).toFixed(2)}%`,
                    }}
                    className="absolute top-0.5 bottom-0.5 w-[2px] bg-white/80 -translate-x-1/2 pointer-events-none rounded-full"
                  />
                  {/* Keyframe Diamond Markers */}
                  {panKeyframes.map((kf) => {
                    const pctLeft = Math.max(0, Math.min(100, (kf.time_sec / Math.max(0.1, edlTimeline.totalDuration)) * 100));
                    const isSelected = nearestKeyframe?.id === kf.id;
                    const kfScale = kf.scale ?? 1.0;
                    const kfY = kf.crop_y_ratio ?? 0.5;
                    return (
                      <button
                        key={kf.id}
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          seekToClipTime(kf.time_sec);
                          setCropX(kf.crop_x_ratio);
                          setCropY(kfY);
                          setVideoScale(kfScale);
                        }}
                        style={{ left: `${pctLeft.toFixed(2)}%` }}
                        title={`${formatTimestamp(kf.time_sec, false)}.${Math.floor((kf.time_sec % 1) * 10)} — ${kfScale.toFixed(2)}x · X ${Math.round(kf.crop_x_ratio * 100)}% Y ${Math.round(kfY * 100)}% (${kf.transition})`}
                        aria-label={`Keyframe at ${kf.time_sec.toFixed(1)}s`}
                        className={cn(
                          "absolute top-1/2 w-2.5 h-2.5 -translate-x-1/2 -translate-y-1/2 rotate-45 border cursor-pointer transition-transform",
                          isSelected
                            ? "bg-primary border-white scale-125 ring-2 ring-primary/50 z-10"
                            : kf.transition === "cut"
                            ? "bg-amber-400 border-black/50 hover:scale-115"
                            : kf.transition === "ease"
                            ? "bg-emerald-400 border-black/50 hover:scale-115"
                            : "bg-primary/80 border-white/60 hover:scale-115"
                        )}
                      />
                    );
                  })}
                </div>

                {/* Compact Scrollable Keyframe List */}
                {hasManualKeyframes ? (
                  <div className="max-h-[150px] overflow-y-auto space-y-1 pr-0.5">
                    {panKeyframes.map((kf) => {
                      const isSelected = nearestKeyframe?.id === kf.id;
                      const tenths = Math.floor((kf.time_sec % 1) * 10 + 1e-6);
                      const timeStr = `${formatTimestamp(Math.floor(kf.time_sec), false)}.${tenths}`;
                      const kfScale = kf.scale ?? 1.0;
                      const kfY = kf.crop_y_ratio ?? 0.5;
                      return (
                        <div
                          key={kf.id}
                          className={cn(
                            "flex items-center justify-between gap-1.5 px-2 py-1 rounded border text-[10px]",
                            isSelected
                              ? "bg-primary/10 border-primary/40 text-text"
                              : "bg-card/60 border-hairline/60 text-text-secondary"
                          )}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              seekToClipTime(kf.time_sec);
                              setCropX(kf.crop_x_ratio);
                              setCropY(kfY);
                              setVideoScale(kfScale);
                            }}
                            className="font-mono font-medium hover:text-primary cursor-pointer shrink-0"
                          >
                            {timeStr}
                          </button>
                          <span className="truncate text-text-muted font-mono text-[9.5px]">
                            {kfScale.toFixed(1)}x · {Math.round(kf.crop_x_ratio * 100)}%,{Math.round(kfY * 100)}%
                          </span>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleToggleKeyframeTransition(kf.id)}
                              title="Cycle Ease (continuous) / Smooth (hold+glide) / Cut (instant)"
                              className={cn(
                                "px-1.5 py-0.5 rounded border text-[9px] font-semibold uppercase cursor-pointer",
                                kf.transition === "cut"
                                  ? "bg-amber-500/15 border-amber-500/40 text-amber-400"
                                  : kf.transition === "ease"
                                  ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-400"
                                  : "bg-primary/10 border-primary/30 text-primary"
                              )}
                            >
                              {kf.transition === "cut" ? "Cut" : kf.transition === "ease" ? "Ease" : "Smooth"}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteKeyframe(kf.id)}
                              aria-label={`Delete keyframe ${timeStr}`}
                              className="p-0.5 rounded hover:bg-hover text-text-muted hover:text-rose-400 cursor-pointer"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <p className="text-[10px] text-text-tertiary">
                    Scale up to <strong className="text-text-secondary">400%</strong>, drag the preview to reframe, and click <strong className="text-text-secondary">+ Lock Here</strong> on any ratio (9:16, 1:1, 16:9).
                  </p>
                )}
              </div>
            </div>

            {layout === "blur" && (
              <div className="space-y-2 p-2.5 rounded-lg bg-recessed/50 border border-hairline/80">
                <div className="flex items-center justify-between text-11 text-text-secondary">
                  <span className="font-medium">Foreground Size</span>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-text-muted">{fgScale.toFixed(2)}x</span>
                    {(fgScale !== 1.0 || fgOffsetX !== 0.0 || fgOffsetY !== 0.0) && (
                      <button
                        type="button"
                        onClick={() => {
                          setFgScale(1.0);
                          setFgOffsetX(0.0);
                          setFgOffsetY(0.0);
                        }}
                        className="text-[10px] text-primary hover:underline cursor-pointer"
                      >
                        Reset Position
                      </button>
                    )}
                  </div>
                </div>
                <input
                  type="range"
                  aria-label="Foreground Size"
                  min={0.6}
                  max={2.2}
                  step={0.05}
                  value={fgScale}
                  onChange={(e) => setFgScale(Number(e.target.value))}
                  className="w-full accent-primary cursor-pointer"
                />
                <p className="text-[10px] text-text-tertiary">
                  Drag foreground video in preview to reposition ({Math.round(fgOffsetX * 100)}%, {Math.round(fgOffsetY * 100)}%).
                </p>
              </div>
            )}

            {isCardLayout && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-11 font-medium text-text-secondary">
                    1-Line Card Headline
                  </label>
                  <label className="flex items-center gap-1.5 text-[11px] text-text-tertiary cursor-pointer">
                    <span>{showHeadline ? "Shown" : "Hidden"}</span>
                    <input
                      type="checkbox"
                      aria-label="Show 1-Line Card Headline"
                      checked={showHeadline}
                      onChange={(e) => setShowHeadline(e.target.checked)}
                      className="w-3.5 h-3.5 accent-primary rounded cursor-pointer"
                    />
                  </label>
                </div>
                {showHeadline && (
                  <input
                    type="text"
                    value={activeHeadline}
                    onChange={(e) => updateSelectedClipHeadline(e.target.value)}
                    placeholder="Punchy 1-line hook above clip..."
                    className="w-full h-8 px-2.5 rounded-lg bg-recessed border border-hairline text-12 text-text focus:outline-none focus:ring-1 focus:ring-primary"
                  />
                )}
              </div>
            )}

            <label className="flex items-center justify-between p-2.5 rounded-lg bg-recessed/60 cursor-pointer text-12">
              <span className="text-text-secondary font-medium flex items-center gap-1.5">
                <span>Auto Zoom</span>
                {isFetchingZoomBeats && <Loader2 className="w-3 h-3 animate-spin text-primary" />}
              </span>
              <input
                type="checkbox"
                checked={autoZoomCuts}
                onChange={(e) => void handleToggleAutoZoom(e.target.checked)}
                className="w-4 h-4 accent-primary rounded"
              />
            </label>
          </section>

          {/* SECTION 2: Viral Captions (White Minimal, Viral Kinetic, Editorial Pro + Off) */}
          <section className="space-y-3 pt-4 border-t border-line">
            <div className="flex items-center justify-between">
              <h3 className="text-12 font-semibold uppercase tracking-wider text-text-tertiary flex items-center gap-1.5">
                <Subtitles className="w-3.5 h-3.5" />
                <span>2. Viral Captions</span>
              </h3>
            </div>

            {/* 3 Flagship Viral Caption Styles */}
            <div className="grid grid-cols-3 gap-2">
              {([
                {
                  id: "white_minimal",
                  name: "White Minimal",
                  presetId: "editorial_minimal",
                  stageClass: "bg-[#F8FAFC] text-[#111111] border-b border-slate-200",
                  preview: (
                    <div className="text-center leading-[1.05] tracking-tight text-[#111111]">
                      <span style={{ fontFamily: '"Inter", sans-serif' }} className="text-[10px] font-bold">
                        Build it{" "}
                      </span>
                      <span
                        style={{ fontFamily: '"Playfair Display", Georgia, serif' }}
                        className="text-[11px] italic font-bold"
                      >
                        calmly
                      </span>
                    </div>
                  ),
                },
                {
                  id: "viral_kinetic",
                  name: "Viral Kinetic",
                  presetId: "kinetic_lime",
                  stageClass: "bg-gradient-to-br from-[#0F1117] via-[#151822] to-[#0B0D12] text-white",
                  preview: (
                    <div className="text-center leading-[0.95] tracking-tight">
                      <div style={{ fontFamily: '"Inter", sans-serif' }} className="text-[8px] font-bold text-white/90">
                        TOP CREATORS
                      </div>
                      <div
                        style={{
                          fontFamily: '"Inter ExtraBold", sans-serif',
                          color: activePreset.id === "kinetic_lime" ? (captionAccentColor || "#B8FF3C") : "#B8FF3C",
                          textShadow: "0 2px 6px rgba(0,0,0,0.55)",
                        }}
                        className="text-[13px] font-extrabold tracking-tighter"
                      >
                        100% WIN
                      </div>
                    </div>
                  ),
                },
                {
                  id: "editorial_pro",
                  name: "Editorial Pro",
                  presetId: "cinematic_depth",
                  stageClass: "bg-gradient-to-br from-[#12131A] via-[#1A1822] to-[#0B0C10] text-white",
                  preview: (
                    <div className="text-center leading-none">
                      <div
                        style={{
                          fontFamily: '"Inter ExtraBold", sans-serif',
                          textShadow: "0 0 10px rgba(255,255,255,0.55)",
                        }}
                        className="text-[13px] font-extrabold tracking-tight text-white uppercase"
                      >
                        JUST
                      </div>
                      <div
                        style={{
                          fontFamily: '"Playfair Display", Georgia, serif',
                          color: activePreset.id === "cinematic_depth" ? (captionAccentColor || "#F59E0B") : "#F59E0B",
                        }}
                        className="text-[11px] italic font-bold -mt-0.5"
                      >
                        start small
                      </div>
                    </div>
                  ),
                },
              ] as const).map((style) => {
                const isSelected = activePreset.id === style.presetId;
                return (
                  <button
                    key={style.id}
                    type="button"
                    onClick={() => handleSelectViralCaptionStyle(style.id)}
                    className={cn(
                      "rounded-xl border overflow-hidden text-left transition-all cursor-pointer flex flex-col",
                      isSelected
                        ? "border-primary ring-1 ring-primary/50 bg-primary/8 shadow-[0_0_18px_rgba(106,73,240,0.18)]"
                        : "border-white/10 bg-recessed/50 hover:bg-hover"
                    )}
                  >
                    <div
                      className={cn(
                        "w-full h-[58px] px-1.5 flex flex-col justify-center items-center relative overflow-hidden select-none",
                        style.stageClass
                      )}
                    >
                      {style.preview}
                    </div>
                    <div className="px-2 py-1.5 flex items-center justify-between gap-1 bg-panel/60">
                      <span className={cn("text-[10px] font-semibold truncate", isSelected ? "text-primary" : "text-text")}>
                        {style.name}
                      </span>
                      {isSelected && <span className="w-1.5 h-1.5 rounded-full bg-primary shrink-0" />}
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Clean Video / Off Card */}
            {CAPTION_PRESETS.filter((p) => !p.burnCaptions).map((preset) => (
              <CaptionTemplateCard
                key={preset.id}
                preset={preset}
                selected={preset.id === activePreset.id}
                layout={layout}
                onSelect={() => handleSelectViralCaptionStyle("off")}
              />
            ))}

            {/* Compact Fine-Tuning Overrides */}
            {activePreset.burnCaptions && (
              <div className="p-3 rounded-xl bg-recessed/50 border border-white/10 space-y-2.5">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-text-secondary font-medium">Scale</span>
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono text-text-tertiary">{Math.round(captionScale * 100)}%</span>
                    {captionScale !== 1.0 && (
                      <button
                        type="button"
                        onClick={() => setCaptionScale(1.0)}
                        title="Reset scale"
                        className="text-text-muted hover:text-primary cursor-pointer"
                      >
                        <RotateCcw className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>
                <input
                  type="range"
                  min={0.8}
                  max={1.3}
                  step={0.05}
                  value={captionScale}
                  onChange={(e) => setCaptionScale(Number(e.target.value))}
                  className="w-full accent-primary cursor-pointer"
                />

                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-text-secondary font-medium">Horizontal Offset</span>
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono text-text-tertiary">
                      {captionOffsetX > 0 ? `+${captionOffsetX}` : captionOffsetX}%
                    </span>
                    {captionOffsetX !== 0 && (
                      <button
                        type="button"
                        onClick={() => setCaptionOffsetX(0)}
                        title="Reset horizontal offset"
                        className="text-text-muted hover:text-primary cursor-pointer"
                      >
                        <RotateCcw className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>
                <input
                  type="range"
                  aria-label="Horizontal Offset"
                  min={-35}
                  max={35}
                  step={1}
                  value={captionOffsetX}
                  onChange={(e) => setCaptionOffsetX(Number(e.target.value))}
                  className="w-full accent-primary cursor-pointer"
                />

                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-text-secondary font-medium">Vertical Offset</span>
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono text-text-tertiary">
                      {captionOffsetY > 0 ? `+${captionOffsetY}` : captionOffsetY}%
                    </span>
                    {captionOffsetY !== 0 && (
                      <button
                        type="button"
                        onClick={() => setCaptionOffsetY(0)}
                        title="Reset vertical offset"
                        className="text-text-muted hover:text-primary cursor-pointer"
                      >
                        <RotateCcw className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>
                <input
                  type="range"
                  min={-15}
                  max={15}
                  step={1}
                  value={captionOffsetY}
                  onChange={(e) => setCaptionOffsetY(Number(e.target.value))}
                  className="w-full accent-primary cursor-pointer"
                />

                <div className="flex items-center justify-between text-[11px] text-text-secondary pt-1">
                  <span>Sync (ms)</span>
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono">{syncOffsetMs >= 0 ? `+${syncOffsetMs}` : syncOffsetMs}ms</span>
                    {syncOffsetMs !== 0 && (
                      <button
                        type="button"
                        onClick={() => setSyncOffsetMs(0)}
                        className="text-[10px] text-primary hover:underline cursor-pointer"
                      >
                        Reset
                      </button>
                    )}
                  </div>
                </div>
                <input
                  type="range"
                  aria-label="Sync (ms)"
                  min={-200}
                  max={200}
                  step={10}
                  value={syncOffsetMs}
                  onChange={(e) => setSyncOffsetMs(Number(e.target.value))}
                  className="w-full accent-primary cursor-pointer"
                />

                <div className="flex items-center justify-between pt-1 border-t border-hairline/60">
                  <span className="text-[11px] text-text-secondary font-medium">Accent Color</span>
                  <div className="flex items-center gap-2">
                    {ACCENT_SWATCH_PALETTE.map((sw) => {
                      const activeHex = (captionAccentColor || activePreset.activeWordColor).toUpperCase();
                      const isSel = activeHex === sw.hex;
                      return (
                        <button
                          key={sw.hex}
                          type="button"
                          onClick={() => persistPreferredAccent(sw.hex)}
                          style={{ backgroundColor: sw.hex }}
                          title={sw.label}
                          aria-label={sw.label}
                          className={cn(
                            "w-4 h-4 rounded-full border cursor-pointer transition-transform",
                            isSel
                              ? "border-primary scale-115 ring-2 ring-primary/60"
                              : "border-white/30 hover:scale-105"
                          )}
                        />
                      );
                    })}
                    {(() => {
                      const rawHex = (captionAccentColor || activePreset.activeWordColor).toUpperCase();
                      const pickerValue = /^#[0-9A-F]{6}$/.test(rawHex) ? rawHex : "#CCFF00";
                      const isCustom = !ACCENT_SWATCH_PALETTE.some((s) => s.hex === pickerValue);
                      return (
                        <label
                          title={`Pick custom text color (${pickerValue})`}
                          className={cn(
                            "relative w-5 h-5 rounded-full p-[2px] cursor-pointer flex items-center justify-center transition-transform",
                            isCustom
                              ? "ring-2 ring-primary scale-110"
                              : "hover:scale-105 opacity-90 hover:opacity-100"
                          )}
                          style={{
                            background:
                              "conic-gradient(#FF3B30, #FFCC00, #34C759, #00C7BE, #007AFF, #AF52DE, #FF3B30)",
                          }}
                        >
                          <span
                            className="w-full h-full rounded-full border border-black/40 block"
                            style={{ backgroundColor: pickerValue }}
                          />
                          <input
                            type="color"
                            aria-label="Custom accent color"
                            value={pickerValue}
                            onChange={(e) => persistPreferredAccent(e.target.value)}
                            className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                          />
                        </label>
                      );
                    })()}
                  </div>
                </div>

                <div className="space-y-2 pt-1.5 border-t border-hairline/60">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] text-text-secondary font-medium">Text Glow</span>
                    <button
                      type="button"
                      role="switch"
                      aria-label="Text Glow"
                      aria-checked={effectiveGlowEnabled}
                      onClick={() => persistPreferredGlow(!effectiveGlowEnabled, captionGlowColor)}
                      className={cn(
                        "h-5 px-2 rounded-full text-[10px] font-semibold border transition-colors cursor-pointer",
                        effectiveGlowEnabled
                          ? "bg-primary/20 border-primary text-primary"
                          : "bg-card border-hairline text-text-muted hover:text-text"
                      )}
                    >
                      {effectiveGlowEnabled ? "On" : "Off"}
                    </button>
                  </div>

                  {effectiveGlowEnabled && (
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] text-text-tertiary">Glow Color</span>
                      <div className="flex items-center gap-2">
                        {GLOW_SWATCH_PALETTE.map((sw) => {
                          const isSel = captionGlowColor.toUpperCase() === sw.hex;
                          return (
                            <button
                              key={sw.hex}
                              type="button"
                              onClick={() => persistPreferredGlow(true, sw.hex)}
                              style={{ backgroundColor: sw.hex }}
                              title={`Glow: ${sw.label}`}
                              aria-label={`Glow ${sw.label}`}
                              className={cn(
                                "w-4 h-4 rounded-full border cursor-pointer transition-transform",
                                isSel
                                  ? "border-primary scale-115 ring-2 ring-primary/60"
                                  : "border-white/30 hover:scale-105"
                              )}
                            />
                          );
                        })}
                        {(() => {
                          const clean = /^#[0-9A-F]{6}$/.test(captionGlowColor.toUpperCase())
                            ? captionGlowColor.toUpperCase()
                            : "#FFFFFF";
                          const isCustom = !GLOW_SWATCH_PALETTE.some((s) => s.hex === clean);
                          return (
                            <label
                              title={`Pick custom glow color (${clean})`}
                              className={cn(
                                "relative w-5 h-5 rounded-full p-[2px] cursor-pointer flex items-center justify-center transition-transform",
                                isCustom
                                  ? "ring-2 ring-primary scale-110"
                                  : "hover:scale-105 opacity-90 hover:opacity-100"
                              )}
                              style={{
                                background:
                                  "conic-gradient(#FF3B30, #FFCC00, #34C759, #00C7BE, #007AFF, #AF52DE, #FF3B30)",
                              }}
                            >
                              <span
                                className="w-full h-full rounded-full border border-black/40 block"
                                style={{ backgroundColor: clean }}
                              />
                              <input
                                type="color"
                                aria-label="Custom glow color"
                                value={clean}
                                onChange={(e) => persistPreferredGlow(true, e.target.value)}
                                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                              />
                            </label>
                          );
                        })()}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Sidecar Downloads */}
            <div className="flex items-center gap-1.5 pt-1">
              <span className="text-11 text-text-tertiary mr-auto">Download sidecar:</span>
              {(["srt", "vtt", "txt"] as const).map((fmt) => (
                <button
                  key={fmt}
                  type="button"
                  onClick={() => handleExportSidecar(fmt)}
                  className="px-2 py-1 rounded border border-line bg-recessed hover:bg-hover text-[11px] font-mono uppercase text-text-secondary cursor-pointer"
                >
                  .{fmt}
                </button>
              ))}
            </div>
          </section>

          {/* SECTION 3: Editorial Overlays (Speaker Title Card + Progressive Glow Quote Reveal) */}
          <section className="space-y-3 pt-4 border-t border-line">
            <div className="flex items-center justify-between">
              <h3 className="text-12 font-semibold uppercase tracking-wider text-text-tertiary flex items-center gap-1.5">
                <Layers className="w-3.5 h-3.5" />
                <span>3. Editorial Overlays</span>
              </h3>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                data-testid="add-speaker-card-btn"
                onClick={() => handleAddEditorialOverlay("speaker_card")}
                className="px-2.5 py-2 rounded-lg border border-hairline bg-recessed/70 hover:border-primary/50 hover:text-text text-[11px] font-semibold text-text-secondary flex items-center justify-center gap-1 cursor-pointer transition-colors"
              >
                <Plus className="w-3 h-3 text-primary" />
                <span>Speaker Card</span>
              </button>
              <button
                type="button"
                data-testid="add-quote-reveal-btn"
                onClick={() => handleAddEditorialOverlay("quote_reveal")}
                className="px-2.5 py-2 rounded-lg border border-hairline bg-recessed/70 hover:border-primary/50 hover:text-text text-[11px] font-semibold text-text-secondary flex items-center justify-center gap-1 cursor-pointer transition-colors"
              >
                <Plus className="w-3 h-3 text-primary" />
                <span>Quote Reveal</span>
              </button>
            </div>

            {(editorialOverlaysByClip[activeClipKey] || []).length === 0 ? (
              <p className="text-[10px] text-text-muted leading-relaxed">
                Add a lower-third <strong className="text-text-secondary">Speaker Card</strong> (e.g. DANIEL EK / Founder of Spotify) or a progressive-glow <strong className="text-text-secondary">Quote Reveal</strong> to any timestamp range.
              </p>
            ) : (
              <div className="space-y-2.5">
                {(editorialOverlaysByClip[activeClipKey] || []).map((ov) => (
                  <div
                    key={ov.id}
                    className="p-2.5 rounded-xl bg-recessed/60 border border-hairline space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => seekToClipTime(ov.timeline_start)}
                        className="text-[11px] font-semibold text-primary hover:underline flex items-center gap-1.5 cursor-pointer"
                        title="Jump playhead to overlay start"
                      >
                        <span>{ov.type === "speaker_card" ? "Speaker Title Card" : "Quote Reveal"}</span>
                        <span className="font-mono text-[10px] text-text-muted">
                          {ov.timeline_start.toFixed(1)}s–{ov.timeline_end.toFixed(1)}s
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleRemoveEditorialOverlay(ov.id)}
                        aria-label="Remove overlay"
                        className="p-1 rounded hover:bg-hover text-text-muted hover:text-rose-400 cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>

                    {/* Timestamp Range Picker with Playhead Snap */}
                    <div className="grid grid-cols-2 gap-1.5">
                      <div className="space-y-0.5">
                        <div className="flex items-center justify-between text-[9px] text-text-tertiary">
                          <span>Start (s)</span>
                          <button
                            type="button"
                            onClick={() => {
                              const nextS = Number(currentEdlSec.toFixed(1));
                              handleUpdateEditorialOverlay(ov.id, {
                                timeline_start: nextS,
                                timeline_end: Math.max(nextS + 0.5, ov.timeline_end),
                              });
                            }}
                            className="text-primary hover:underline cursor-pointer"
                          >
                            Set Now
                          </button>
                        </div>
                        <input
                          type="number"
                          step={0.1}
                          min={0}
                          max={Math.max(0.5, edlTimeline.totalDuration)}
                          value={ov.timeline_start}
                          onChange={(e) => {
                            const nextS = Math.max(0, Number(e.target.value) || 0);
                            handleUpdateEditorialOverlay(ov.id, {
                              timeline_start: nextS,
                              timeline_end: Math.max(nextS + 0.5, ov.timeline_end),
                            });
                          }}
                          className="w-full h-7 px-2 rounded-md bg-card border border-hairline text-[11px] font-mono text-text"
                        />
                      </div>
                      <div className="space-y-0.5">
                        <div className="flex items-center justify-between text-[9px] text-text-tertiary">
                          <span>End (s)</span>
                          <button
                            type="button"
                            onClick={() => {
                              const nextE = Math.max(ov.timeline_start + 0.5, Number(currentEdlSec.toFixed(1)));
                              handleUpdateEditorialOverlay(ov.id, { timeline_end: nextE });
                            }}
                            className="text-primary hover:underline cursor-pointer"
                          >
                            Set Now
                          </button>
                        </div>
                        <input
                          type="number"
                          step={0.1}
                          min={ov.timeline_start + 0.2}
                          max={Math.max(1, edlTimeline.totalDuration)}
                          value={ov.timeline_end}
                          onChange={(e) => {
                            const nextE = Math.max(ov.timeline_start + 0.3, Number(e.target.value) || ov.timeline_start + 1);
                            handleUpdateEditorialOverlay(ov.id, { timeline_end: nextE });
                          }}
                          className="w-full h-7 px-2 rounded-md bg-card border border-hairline text-[11px] font-mono text-text"
                        />
                      </div>
                    </div>

                    {ov.type === "speaker_card" ? (
                      <div className="space-y-1.5">
                        <input
                          type="text"
                          value={ov.text}
                          onChange={(e) => handleUpdateEditorialOverlay(ov.id, { text: e.target.value })}
                          placeholder="Speaker Name (e.g. DANIEL EK)"
                          className="w-full h-7 px-2 rounded-md bg-card border border-hairline text-[11px] font-semibold text-text"
                        />
                        <input
                          type="text"
                          value={ov.subtext || ""}
                          onChange={(e) => handleUpdateEditorialOverlay(ov.id, { subtext: e.target.value })}
                          placeholder="Role / Title (e.g. Founder of Spotify)"
                          className="w-full h-7 px-2 rounded-md bg-card border border-hairline text-[11px] text-text-secondary"
                        />
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between">
                          <span className="text-[10px] text-text-tertiary">Quote Text</span>
                          <button
                            type="button"
                            onClick={() => handlePullTranscriptForQuote(ov.id)}
                            className="text-[10px] text-primary hover:underline font-medium cursor-pointer"
                          >
                            Pull from Transcript
                          </button>
                        </div>
                        <textarea
                          rows={3}
                          value={ov.text}
                          onChange={(e) =>
                            handleUpdateEditorialOverlay(ov.id, {
                              text: e.target.value,
                              word_timings: undefined,
                            })
                          }
                          placeholder="Type quote or click Pull from Transcript..."
                          className="w-full px-2 py-1.5 rounded-md bg-card border border-hairline text-[11px] text-text leading-snug resize-none"
                        />
                        <input
                          type="text"
                          value={ov.subtext || ""}
                          onChange={(e) => handleUpdateEditorialOverlay(ov.id, { subtext: e.target.value })}
                          placeholder="Optional attribution (e.g. — George Bernard Shaw)"
                          className="w-full h-7 px-2 rounded-md bg-card border border-hairline text-[10px] text-text-secondary"
                        />
                      </div>
                    )}

                    {/* Position Alignment + X / Y Sliders (or Drag Directly on Preview) */}
                    <div className="space-y-1.5 pt-1 border-t border-hairline/50">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[10px] text-text-tertiary">Position (or drag on video)</span>
                        <div className="grid grid-cols-3 gap-1">
                          {(["left", "center", "right"] as const).map((pos) => (
                            <button
                              key={pos}
                              type="button"
                              onClick={() => {
                                const snapX =
                                  pos === "left"
                                    ? ov.type === "speaker_card" ? 7 : 6
                                    : pos === "center"
                                    ? 50
                                    : ov.type === "speaker_card" ? 93 : 94;
                                handleUpdateEditorialOverlay(ov.id, { position: pos, pos_x: snapX });
                              }}
                              className={cn(
                                "px-2 py-0.5 rounded border text-[9px] font-semibold capitalize cursor-pointer",
                                (ov.position || (ov.type === "speaker_card" ? "right" : "left")) === pos
                                  ? "bg-primary/15 border-primary text-primary"
                                  : "bg-card border-hairline text-text-muted hover:text-text"
                              )}
                            >
                              {pos}
                            </button>
                          ))}
                        </div>
                      </div>
                      {ov.type === "speaker_card" && (
                        <div className="space-y-0.5">
                          <div className="flex justify-between text-[9px] text-text-muted font-mono">
                            <span>Size</span>
                            <span>{Math.round((ov.scale ?? 1.0) * 100)}%</span>
                          </div>
                          <input
                            type="range"
                            aria-label="Title card size"
                            min={40}
                            max={250}
                            step={5}
                            value={Math.round((ov.scale ?? 1.0) * 100)}
                            onChange={(e) =>
                              handleUpdateEditorialOverlay(ov.id, {
                                scale: Number(e.target.value) / 100,
                              })
                            }
                            className="w-full accent-primary cursor-pointer"
                          />
                        </div>
                      )}
                      <div className="grid grid-cols-2 gap-2">
                        <div className="space-y-0.5">
                          <div className="flex justify-between text-[9px] text-text-muted font-mono">
                            <span>X</span>
                            <span>
                              {Math.round(
                                ov.pos_x ??
                                  ((ov.position || (ov.type === "speaker_card" ? "right" : "left")) === "left"
                                    ? 7
                                    : (ov.position || (ov.type === "speaker_card" ? "right" : "left")) === "center"
                                    ? 50
                                    : 93)
                              )}%
                            </span>
                          </div>
                          <input
                            type="range"
                            aria-label="Overlay horizontal position"
                            min={ov.type === "speaker_card" ? -40 : 4}
                            max={ov.type === "speaker_card" ? 150 : 96}
                            step={1}
                            value={
                              ov.pos_x ??
                              ((ov.position || (ov.type === "speaker_card" ? "right" : "left")) === "left"
                                ? 7
                                : (ov.position || (ov.type === "speaker_card" ? "right" : "left")) === "center"
                                ? 50
                                : 93)
                            }
                            onChange={(e) => handleUpdateEditorialOverlay(ov.id, { pos_x: Number(e.target.value) })}
                            className="w-full accent-primary cursor-pointer"
                          />
                        </div>
                        <div className="space-y-0.5">
                          <div className="flex justify-between text-[9px] text-text-muted font-mono">
                            <span>Y</span>
                            <span>
                              {Math.round(
                                ov.pos_y ?? (ov.type === "speaker_card" ? (isVertical ? 72 : 66) : 11)
                              )}%
                            </span>
                          </div>
                          <input
                            type="range"
                            aria-label="Overlay vertical position"
                            min={ov.type === "speaker_card" ? -15 : 4}
                            max={ov.type === "speaker_card" ? 105 : 88}
                            step={1}
                            value={ov.pos_y ?? (ov.type === "speaker_card" ? (isVertical ? 72 : 66) : 11)}
                            onChange={(e) => handleUpdateEditorialOverlay(ov.id, { pos_y: Number(e.target.value) })}
                            className="w-full accent-primary cursor-pointer"
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* SECTION 4: AI Object Selection (Foreground / Background Depth Layer) */}
          <ObjectSelectionPanel
            value={objectSelection}
            onChange={(next) => {
              const edgeChanged = next.expand !== objectSelection.expand || next.feather !== objectSelection.feather;
              const ptsCleared = next.points.length === 0 && objectSelection.points.length > 0;
              setObjectSelection(next);
              if (next.enabled && (edgeChanged || ptsCleared)) {
                void runObjectSelectionSegment(next, activeCamera);
              }
            }}
            isSelectingObject={isSelectingObject}
            onToggleSelectObjectTool={() => {
              setIsPickingWhiteBalance(false);
              setIsSelectingObject((p) => !p);
            }}
            showMaskOverlay={showObjectMaskOverlay}
            onToggleShowMaskOverlay={() => setShowObjectMaskOverlay((p) => !p)}
            isSegmenting={isSegmentingObject}
            isTrackingVideo={isTrackingObjectVideo}
            trackProgressPct={objectTrackProgressPct}
            hasTrackedVideo={Boolean(objectTrackedMask?.maskUrl)}
            coveragePct={objectTrackedMask?.avgCoveragePct ?? objectCutoutPreview?.coveragePct ?? null}
            engineLabel={objectCutoutPreview?.engine ?? null}
            onRunAutoSelect={() => {
              setIsSelectingObject(false);
              const nextCfg: ObjectSelectionConfig = {
                ...objectSelection,
                enabled: true,
                mode: "auto_subject",
                points: [],
              };
              setObjectSelection(nextCfg);
              void runObjectSelectionSegment(nextCfg, activeCamera);
              void runFullVideoObjectTrack(nextCfg, activeCamera, activeRange);
            }}
            onRefreshCutout={() => void runObjectSelectionSegment(objectSelection, activeCamera)}
            onTrackFullVideo={() => void runFullVideoObjectTrack(objectSelection, activeCamera, activeRange)}
            onAddBehindText={() => {
              handleAddBehindSubjectText(edlTimeline.totalDuration || 10, currentEdlSec);
              if (!objectTrackedMask?.maskUrl && !isTrackingObjectVideo) {
                void runFullVideoObjectTrack(objectSelection, activeCamera, activeRange);
              }
            }}
            clipDuration={edlTimeline.totalDuration || 10}
          />
            </>
          )}

          {/* TAB 2: LOOKS (CaptionsEasy-inspired Visual Look Gallery + Categories + Search) */}
          {inspectorTab === "looks" && (
            <section className="space-y-3">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-text-tertiary absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={lookSearchQuery}
                  onChange={(e) => setLookSearchQuery(e.target.value)}
                  placeholder="Find a look or #number..."
                  className="w-full h-8 pl-8 pr-2.5 rounded-lg bg-white/[0.05] border border-white/[0.08] text-[12px] text-text placeholder:text-text-tertiary focus:outline-none focus:ring-1 focus:ring-primary/70"
                />
              </div>

              {/* Category Filter Pills */}
              <div className="flex flex-wrap gap-1">
                {CAPTION_LOOK_CATEGORIES.map((cat) => {
                  const active = lookCategory === cat;
                  return (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setLookCategory(cat)}
                      className={cn(
                        "px-2.5 py-1 rounded-full text-[10.5px] font-medium transition-all cursor-pointer border",
                        active
                          ? "bg-white text-[#0D0E12] border-white shadow-sm"
                          : "bg-white/[0.04] text-text-secondary border-white/[0.07] hover:bg-white/[0.08] hover:text-text"
                      )}
                    >
                      {cat}
                    </button>
                  );
                })}
              </div>

              <div className="space-y-2.5">
                {CAPTION_PRESETS.filter((p) => {
                  if (lookCategory !== "All" && p.category !== lookCategory) return false;
                  const q = lookSearchQuery.trim().toLowerCase();
                  if (!q) return true;
                  const numStr = p.lookNumber !== undefined ? `#${p.lookNumber}` : "";
                  return (
                    p.name.toLowerCase().includes(q) ||
                    (p.description || "").toLowerCase().includes(q) ||
                    p.id.toLowerCase().includes(q) ||
                    p.category.toLowerCase().includes(q) ||
                    p.tags.some((t) => t.toLowerCase().includes(q)) ||
                    numStr.includes(q)
                  );
                }).map((preset) => (
                  <CaptionTemplateCard
                    key={preset.id}
                    preset={preset}
                    selected={preset.id === activePreset.id}
                    layout={layout}
                    onSelect={() => {
                      if (!preset.burnCaptions) {
                        handleSelectViralCaptionStyle("off");
                      } else {
                        setPresetId(preset.id);
                        setCaptionAccentColor(null);
                        setGlowEnabledOverride(preset.defaultGlowEnabled);
                        setCaptionGlowColor(preset.defaultGlowColor || "#FFFFFF");
                        setMixedSerifHero(false);
                      }
                    }}
                  />
                ))}
              </div>
            </section>
          )}

          {/* TAB 3: TIMING (Reference-matched Pacing, Clip Bounds, Sync, Hook Swapper) */}
          {inspectorTab === "timing" && (
            <section className="space-y-4">
              <div className="space-y-2">
                <div className="text-[10.5px] font-semibold uppercase tracking-wider text-text-tertiary">
                  Clip Bounds ({formatClipDuration(Math.max(0, activeRange.end - activeRange.start), true)})
                </div>
                <div className="grid grid-cols-2 gap-2 text-11">
                  <div className="p-2.5 rounded-xl bg-recessed border border-hairline flex items-center justify-between">
                    <span className="text-text-tertiary">In</span>
                    <span className="font-mono font-medium">{formatTimestamp(activeRange.start, hours)}</span>
                    <div className="flex gap-0.5">
                      <button type="button" onClick={() => updateBounds(Math.max(0, activeRange.start - 1), activeRange.end)} className="p-0.5 hover:bg-hover rounded cursor-pointer"><Minus className="w-3 h-3" /></button>
                      <button type="button" onClick={() => updateBounds(Math.min(activeRange.end - 1, activeRange.start + 1), activeRange.end)} className="p-0.5 hover:bg-hover rounded cursor-pointer"><Plus className="w-3 h-3" /></button>
                    </div>
                  </div>
                  <div className="p-2.5 rounded-xl bg-recessed border border-hairline flex items-center justify-between">
                    <span className="text-text-tertiary">Out</span>
                    <span className="font-mono font-medium">{formatTimestamp(activeRange.end, hours)}</span>
                    <div className="flex gap-0.5">
                      <button type="button" onClick={() => updateBounds(activeRange.start, Math.max(activeRange.start + 1, activeRange.end - 1))} className="p-0.5 hover:bg-hover rounded cursor-pointer"><Minus className="w-3 h-3" /></button>
                      <button type="button" onClick={() => updateBounds(activeRange.start, Math.min(duration || 9999, activeRange.end + 1))} className="p-0.5 hover:bg-hover rounded cursor-pointer"><Plus className="w-3 h-3" /></button>
                    </div>
                  </div>
                </div>
              </div>

              <div className="p-3 rounded-xl bg-recessed/60 border border-hairline space-y-2.5">
                <div className="text-[10.5px] font-semibold uppercase tracking-wider text-text-tertiary">
                  Caption Sync
                </div>
                <div className="flex items-center justify-between text-[11px] text-text-secondary">
                  <span>Sync offset</span>
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono text-primary font-semibold">
                      {syncOffsetMs >= 0 ? `+${syncOffsetMs}` : syncOffsetMs} ms
                    </span>
                    {syncOffsetMs !== 0 && (
                      <button
                        type="button"
                        onClick={() => setSyncOffsetMs(0)}
                        className="text-[10px] text-text-muted hover:text-primary cursor-pointer"
                      >
                        Reset
                      </button>
                    )}
                  </div>
                </div>
                <input
                  type="range"
                  aria-label="Sync offset (ms)"
                  min={-200}
                  max={200}
                  step={10}
                  value={syncOffsetMs}
                  onChange={(e) => setSyncOffsetMs(Number(e.target.value))}
                  className="w-full accent-primary cursor-pointer"
                />
              </div>

              <div className="space-y-2">
                <div className="text-[10.5px] font-semibold uppercase tracking-wider text-text-tertiary">
                  Pacing &amp; Playback
                </div>
                <label className="flex items-center justify-between p-2.5 rounded-xl bg-recessed/60 border border-hairline cursor-pointer text-12">
                  <div>
                    <div className="text-text-secondary font-medium">Tighten Cuts (Remove Dead Air)</div>
                    {liveRemovedSec > 0.1 && (
                      <div className="text-[10px] text-emerald-400">
                        -{liveRemovedSec.toFixed(1)}s trimmed ({liveCutCount} cuts)
                      </div>
                    )}
                  </div>
                  <input
                    type="checkbox"
                    checked={tightenCuts}
                    onChange={(e) => setTightenCuts(e.target.checked)}
                    className="w-4 h-4 accent-primary rounded"
                  />
                </label>

                <label className="flex items-center justify-between p-2.5 rounded-xl bg-recessed/60 border border-hairline cursor-pointer text-12">
                  <span className="text-text-secondary font-medium flex items-center gap-1.5">
                    <span>Auto Zoom Beats</span>
                    {isFetchingZoomBeats && <Loader2 className="w-3 h-3 animate-spin text-primary" />}
                  </span>
                  <input
                    type="checkbox"
                    checked={autoZoomCuts}
                    onChange={(e) => void handleToggleAutoZoom(e.target.checked)}
                    className="w-4 h-4 accent-primary rounded"
                  />
                </label>

                <label className="flex items-center justify-between p-2.5 rounded-xl bg-recessed/60 border border-hairline cursor-pointer text-12">
                  <span className="text-text-secondary font-medium">Loop Clip Playback</span>
                  <input
                    type="checkbox"
                    checked={loop}
                    onChange={(e) => setLoop(e.target.checked)}
                    className="w-4 h-4 accent-primary rounded"
                  />
                </label>
              </div>

              {selectedClip && (
                <div className="space-y-2 pt-2 border-t border-hairline">
                  <div className="flex items-center justify-between">
                    <span className="text-[10.5px] font-semibold uppercase tracking-wider text-text-tertiary">
                      Smart Hook
                    </span>
                    {selectedClip.is_stitched && (
                      <button
                        type="button"
                        onClick={handleResetOriginalHook}
                        className="text-[10px] font-medium text-text-muted hover:text-primary cursor-pointer"
                      >
                        Reset Original
                      </button>
                    )}
                  </div>
                  <div className="p-2.5 rounded-xl bg-recessed/70 border border-hairline text-[11px] text-text-secondary leading-snug line-clamp-2">
                    &ldquo;{selectedClip.stitched_hook_enabled !== false && selectedClip.stitched_hook_text
                      ? selectedClip.stitched_hook_text
                      : selectedClip.hook}&rdquo;
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={isFetchingHooks}
                      onClick={() => void handleSwapSmartHook()}
                      className="flex-1 h-8 px-2.5 rounded-lg border border-primary/35 bg-primary/10 hover:bg-primary/20 text-primary text-[11px] font-semibold flex items-center justify-center gap-1 cursor-pointer transition-colors"
                    >
                      {isFetchingHooks ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3" />}
                      <span>Swap Hook</span>
                    </button>
                    {selectedClip.is_stitched && (
                      <button
                        type="button"
                        onClick={toggleStitchedHook}
                        className={cn(
                          "h-8 px-2.5 rounded-lg border text-[10.5px] font-medium cursor-pointer",
                          selectedClip.stitched_hook_enabled !== false
                            ? "bg-amber-500/15 border-amber-500/30 text-amber-300"
                            : "bg-recessed border-hairline text-text-muted"
                        )}
                      >
                        {selectedClip.stitched_hook_enabled !== false ? "On" : "Off"}
                      </button>
                    )}
                  </div>
                  {hookBank.length > 0 && (
                    <select
                      value={selectedClip?.stitched_hook_id || ""}
                      onChange={(e) => {
                        const hk = hookBank.find((h) => h.id === e.target.value);
                        if (hk) swapHook(hk);
                      }}
                      className="w-full h-8 px-2 rounded-lg bg-recessed text-[11px] text-text border border-hairline focus:outline-none focus:ring-1 focus:ring-primary cursor-pointer"
                    >
                      <option value="">Or pick from Hook Bank ({hookBank.length})</option>
                      {hookBank.map((hk) => (
                        <option key={hk.id} value={hk.id}>
                          {hk.hook_text.slice(0, 60)}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              )}
            </section>
          )}

          {/* TAB 4: MEDIA (B-Roll + Audio & MusicMaster AI) */}
          {inspectorTab === "media" && (
            <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-recessed border border-hairline">
              <button
                type="button"
                onClick={() => setMediaSubTab("broll")}
                className={cn(
                  "py-1 rounded-md text-[11px] font-semibold cursor-pointer transition-colors",
                  mediaSubTab === "broll" ? "bg-card text-text shadow-sm" : "text-text-muted hover:text-text"
                )}
              >
                B-Roll Cutaways
              </button>
              <button
                type="button"
                onClick={() => setMediaSubTab("audio")}
                className={cn(
                  "py-1 rounded-md text-[11px] font-semibold cursor-pointer transition-colors",
                  mediaSubTab === "audio" ? "bg-card text-text shadow-sm" : "text-text-muted hover:text-text"
                )}
              >
                Audio &amp; Music
              </button>
            </div>
          )}

          {/* MEDIA SUB-TAB: B-ROLL (V2 Cutaways) */}
          {inspectorTab === "media" && mediaSubTab === "broll" && (
            <>
          {/* B-ROLL CUTAWAYS (Layer V2: strictly above speaker V1, below captions V3) */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-12 font-semibold uppercase tracking-wider text-text-tertiary flex items-center gap-1.5">
                <Film className="w-3.5 h-3.5 text-primary" />
                <span>B-Roll Cutaways</span>
              </h3>
              <div className="flex items-center gap-1">
                <input
                  ref={brollInputRef}
                  type="file"
                  multiple
                  accept=".mp4,.mov,.webm,.mkv,.jpg,.jpeg,.png,.webp"
                  className="hidden"
                  onChange={(e) => {
                    void handleUploadBrollFiles(e.target.files);
                    e.target.value = "";
                  }}
                />
                <button
                  type="button"
                  disabled={isUploadingBroll}
                  onClick={() => brollInputRef.current?.click()}
                  className="h-6 px-2 rounded border border-hairline bg-card hover:bg-hover text-[10px] font-medium text-text-secondary flex items-center gap-1 cursor-pointer"
                >
                  {isUploadingBroll ? <Loader2 className="w-2.5 h-2.5 animate-spin" /> : <Plus className="w-2.5 h-2.5" />}
                  <span>Add B-Roll</span>
                </button>
                <button
                  type="button"
                  disabled={isPlanningBroll || brollAssets.length === 0}
                  onClick={() => void handleRunBrollPlan()}
                  className="h-6 px-2 rounded border border-primary/35 bg-primary/10 hover:bg-primary/20 disabled:opacity-45 text-primary text-[10px] font-semibold flex items-center gap-1 cursor-pointer"
                >
                  {isPlanningBroll ? <Loader2 className="w-2.5 h-2.5 animate-spin" /> : <Sparkles className="w-2.5 h-2.5" />}
                  <span>Auto-Place B-Roll (AI)</span>
                </button>
              </div>
            </div>

            {brollAssets.length > 0 && (
              <div className="flex gap-1.5 overflow-x-auto pb-1">
                {brollAssets.map((asset) => {
                  const thumbSrc = asset.thumb_url
                    ? getApiUrl(asset.thumb_url)
                    : asset.media_type === "image"
                    ? getApiUrl(asset.url)
                    : null;
                  return (
                    <div
                      key={asset.asset_id}
                      className="shrink-0 w-24 rounded-md border border-hairline bg-recessed/70 p-1 space-y-1 group relative"
                    >
                      <div className="relative w-full h-12 rounded overflow-hidden bg-black">
                        {thumbSrc ? (
                          <img src={thumbSrc} alt={asset.label} className="w-full h-full object-cover" />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center text-[9px] text-text-muted">
                            {asset.media_type}
                          </div>
                        )}
                        <button
                          type="button"
                          onClick={() => handlePlaceSingleBrollAsset(asset)}
                          title="Place at current playhead"
                          aria-label={`Place ${asset.label || asset.filename}`}
                          className="absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-primary/90 text-white hover:bg-primary flex items-center justify-center text-[10px] font-bold cursor-pointer shadow"
                        >
                          +
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleToggleBrollPlainBg(asset)}
                          title={`Plain background hero typography mode (${asset.background_tone || "dark"}) — click to toggle`}
                          className={cn(
                            "absolute bottom-0.5 left-0.5 px-1 py-px rounded text-[8px] font-semibold cursor-pointer border",
                            asset.is_plain_background
                              ? "bg-emerald-500/90 border-emerald-300 text-white"
                              : "bg-black/70 border-white/20 text-white/70 hover:text-white"
                          )}
                        >
                          {asset.is_plain_background ? `Plain ${asset.background_tone === "light" ? "Light" : "Dark"}` : "Plain BG"}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteBrollAsset(asset.asset_id)}
                          title="Delete asset"
                          className="absolute top-0.5 right-0.5 w-4 h-4 rounded-full bg-black/75 text-white/80 hover:text-rose-400 flex items-center justify-center text-[10px] cursor-pointer"
                        >
                          ×
                        </button>
                      </div>
                      {editingBrollId === asset.asset_id ? (
                        <input
                          type="text"
                          autoFocus
                          value={editingBrollLabel}
                          onChange={(e) => setEditingBrollLabel(e.target.value)}
                          onBlur={() => void handleUpdateBrollLabel(asset.asset_id, editingBrollLabel)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") void handleUpdateBrollLabel(asset.asset_id, editingBrollLabel);
                            if (e.key === "Escape") setEditingBrollId(null);
                          }}
                          className="w-full px-1 py-0.5 rounded bg-card border border-primary/50 text-[9px] text-text focus:outline-none"
                        />
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingBrollId(asset.asset_id);
                            setEditingBrollLabel(asset.label || asset.filename);
                          }}
                          title="Click to edit B-Roll context description"
                          className="w-full text-left truncate text-[9px] text-text-secondary hover:text-primary cursor-pointer"
                        >
                          {asset.label || asset.filename}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {activeBrollPlacements.length > 0 && (
              <div className="max-h-[280px] overflow-y-auto space-y-1.5 pr-0.5">
                {activeBrollPlacements.map((br) => {
                  const isSingleImage = br.media_type === "image";
                  const assetMeta = brollAssets.find((a) => a.asset_id === br.asset_id);
                  const imgLum = br.avg_luminance ?? assetMeta?.avg_luminance ?? 0.4;
                  const fpCfg = normalizePosterConfig(
                    br.flat_poster || (preferredFlatPosterColor ? { text_color: preferredFlatPosterColor } : undefined),
                    imgLum
                  );
                  const contrastSuggestions =
                    imgLum > 0.58
                      ? [
                          { hex: "#111111", label: "Deep Charcoal (High Contrast)" },
                          { hex: "#0F172A", label: "Slate Ink" },
                          { hex: "#FFFFFF", label: "Pure White" },
                        ]
                      : [
                          { hex: "#FFFFFF", label: "Pure White (High Contrast)" },
                          { hex: "#F4F4F0", label: "Warm Paper" },
                          { hex: "#111111", label: "Deep Charcoal" },
                        ];
                  const isSel = selectedBrollId === br.id || (isSingleImage && fpCfg.enabled);

                  return (
                    <div
                      key={br.id}
                      onClick={() => setSelectedBrollId(br.id)}
                      className={cn(
                        "rounded border bg-card/70 text-[10px] transition-colors",
                        isSel ? "border-primary/50" : "border-hairline/70"
                      )}
                    >
                      <div className="flex items-center gap-1.5 px-2 py-1">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            seekToClipTime(br.timeline_start);
                          }}
                          className="font-mono font-medium text-primary hover:underline shrink-0 cursor-pointer"
                        >
                          {formatClipDuration(br.timeline_start)}–{formatClipDuration(br.timeline_end)}
                        </button>
                        <span className="truncate flex-1 text-text-secondary" title={br.reason || br.label || br.filename}>
                          {br.label || br.filename || br.asset_id}
                        </span>
                        <select
                          value={br.transition}
                          onChange={(e) => {
                            const nextTr = e.target.value as BrollTransition;
                            setBrollPlacementsByClip((prev) => ({
                              ...prev,
                              [activeClipKey]: (prev[activeClipKey] || []).map((p) =>
                                p.id === br.id ? { ...p, transition: nextTr } : p
                              ),
                            }));
                          }}
                          className="h-5 px-1 rounded bg-recessed border border-hairline text-[9px] text-text cursor-pointer"
                        >
                          <option value="cut">Cut</option>
                          <option value="slide_left">Slide L</option>
                          <option value="slide_right">Slide R</option>
                          <option value="zoom_out">Zoom Out</option>
                          <option value="flash_cut">Flash</option>
                        </select>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setBrollPlacementsByClip((prev) => ({
                              ...prev,
                              [activeClipKey]: (prev[activeClipKey] || []).filter((p) => p.id !== br.id),
                            }));
                          }}
                          title="Remove cutaway"
                          className="p-0.5 rounded text-text-muted hover:text-rose-400 cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>

                      {isSingleImage && (
                        <div className="px-2 pb-2 pt-1 border-t border-hairline/50 space-y-2">
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="text-[10px] font-medium text-text-secondary">Flat Poster Text</span>
                            <div className="flex items-center gap-1.5">
                              {fpCfg.enabled && (
                                <button
                                  type="button"
                                  disabled={isPlanningPosterId === br.id}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void handleRunPosterTextPlan(br, fpCfg.casing);
                                  }}
                                  title="Re-plan AI descending staircase cards via PosterTextAgent"
                                  className="px-1.5 py-0.5 rounded text-[9px] font-medium border border-primary/40 bg-primary/10 text-primary hover:bg-primary/20 disabled:opacity-50 cursor-pointer"
                                >
                                  {isPlanningPosterId === br.id ? "Planning..." : "AI Staircase"}
                                </button>
                              )}
                              <button
                                type="button"
                                role="switch"
                                aria-label="Flat Poster Text"
                                aria-checked={fpCfg.enabled}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleUpdateFlatPoster(br.id, (cur) => ({
                                    ...cur,
                                    enabled: !cur.enabled,
                                  }));
                                }}
                                className={cn(
                                  "h-4.5 px-2 rounded-full text-[9px] font-semibold border transition-colors cursor-pointer",
                                  fpCfg.enabled
                                    ? "bg-primary/20 border-primary text-primary"
                                    : "bg-recessed border-hairline text-text-muted hover:text-text"
                                )}
                              >
                                {fpCfg.enabled ? "On" : "Off"}
                              </button>
                            </div>
                          </div>

                          {fpCfg.enabled && (
                            <div className="space-y-2 pt-1" onClick={(e) => e.stopPropagation()}>
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[9px] text-text-tertiary">Text Color</span>
                                <div className="flex items-center gap-1.5">
                                  {contrastSuggestions.map((sg) => (
                                    <button
                                      key={sg.hex}
                                      type="button"
                                      title={sg.label}
                                      aria-label={sg.label}
                                      onClick={() => {
                                        persistFlatPosterColor(sg.hex);
                                        handleUpdateFlatPoster(br.id, (cur) => ({ ...cur, text_color: sg.hex }));
                                      }}
                                      style={{ backgroundColor: sg.hex }}
                                      className={cn(
                                        "w-3.5 h-3.5 rounded-full border cursor-pointer",
                                        fpCfg.text_color.toUpperCase() === sg.hex
                                          ? "ring-2 ring-primary border-primary"
                                          : "border-white/30"
                                      )}
                                    />
                                  ))}
                                  <label
                                    title={`Pick custom Flat Poster color (${fpCfg.text_color})`}
                                    className="relative w-5 h-5 rounded bg-recessed border border-hairline cursor-pointer flex items-center justify-center shrink-0"
                                  >
                                    <span
                                      className="w-3.5 h-3.5 rounded-sm border border-black/30"
                                      style={{ backgroundColor: fpCfg.text_color }}
                                    />
                                    <input
                                      type="color"
                                      aria-label="Flat Poster Text Color"
                                      value={fpCfg.text_color}
                                      onChange={(e) => {
                                        const hex = e.target.value.toUpperCase();
                                        persistFlatPosterColor(hex);
                                        handleUpdateFlatPoster(br.id, (cur) => ({ ...cur, text_color: hex }));
                                      }}
                                      className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                                    />
                                  </label>
                                  <input
                                    key={`${br.id}-${fpCfg.text_color}`}
                                    type="text"
                                    aria-label="Flat Poster Text Hex"
                                    maxLength={7}
                                    defaultValue={fpCfg.text_color}
                                    onChange={(e) => {
                                      const raw = e.target.value.trim().toUpperCase();
                                      if (/^#[0-9A-F]{6}$/.test(raw)) {
                                        persistFlatPosterColor(raw);
                                        handleUpdateFlatPoster(br.id, (cur) => ({
                                          ...cur,
                                          text_color: raw,
                                        }));
                                      }
                                    }}
                                    onBlur={(e) => {
                                      const raw = e.target.value.trim().toUpperCase();
                                      if (!/^#[0-9A-F]{6}$/.test(raw)) {
                                        e.target.value = fpCfg.text_color;
                                      }
                                    }}
                                    className="w-16 h-5 px-1 rounded bg-recessed border border-hairline text-[9px] font-mono text-text-secondary uppercase"
                                  />
                                </div>
                              </div>

                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[9px] text-text-tertiary shrink-0">
                                  Size {Math.round(fpCfg.scale * 100)}%
                                </span>
                                <input
                                  type="range"
                                  aria-label="Flat Poster Text Size"
                                  min={0.75}
                                  max={1.6}
                                  step={0.05}
                                  value={fpCfg.scale}
                                  onChange={(e) => {
                                    const val = Number(e.target.value);
                                    handleUpdateFlatPoster(br.id, (cur) => ({ ...cur, scale: val }));
                                  }}
                                  className="w-full accent-primary cursor-pointer"
                                />
                              </div>

                              <div className="flex items-center justify-between gap-1">
                                <span className="text-[9px] text-text-tertiary">Align</span>
                                <div className="flex gap-1">
                                  {(
                                    [
                                      { id: "center_block_left", label: "Block Left" },
                                      { id: "upper_left", label: "Top Left" },
                                      { id: "center", label: "Center" },
                                    ] as const
                                  ).map((opt) => (
                                    <button
                                      key={opt.id}
                                      type="button"
                                      onClick={() =>
                                        handleUpdateFlatPoster(br.id, (cur) => ({ ...cur, placement: opt.id }))
                                      }
                                      className={cn(
                                        "px-1.5 py-0.5 rounded text-[8px] font-medium border cursor-pointer",
                                        fpCfg.placement === opt.id
                                          ? "bg-primary/20 border-primary text-primary"
                                          : "bg-recessed border-hairline text-text-muted"
                                      )}
                                    >
                                      {opt.label}
                                    </button>
                                  ))}
                                </div>
                              </div>

                              <div className="flex items-center justify-between gap-1">
                                <span className="text-[9px] text-text-tertiary">Case</span>
                                <div className="flex gap-1">
                                  {(
                                    [
                                      { id: "lowercase", label: "lower" },
                                      { id: "as_spoken", label: "As spoken" },
                                      { id: "upper", label: "UPPER" },
                                    ] as const
                                  ).map((opt) => (
                                    <button
                                      key={opt.id}
                                      type="button"
                                      onClick={() =>
                                        handleUpdateFlatPoster(br.id, (cur) => ({ ...cur, casing: opt.id }))
                                      }
                                      className={cn(
                                        "px-1.5 py-0.5 rounded text-[8px] font-medium border cursor-pointer",
                                        fpCfg.casing === opt.id
                                          ? "bg-primary/20 border-primary text-primary"
                                          : "bg-recessed border-hairline text-text-muted"
                                      )}
                                    >
                                      {opt.label}
                                    </button>
                                  ))}
                                </div>
                              </div>

                              <div className="flex items-center justify-between gap-1">
                                <span className="text-[9px] text-text-tertiary">Reveal</span>
                                <div className="flex gap-1">
                                  {(
                                    [
                                      { id: "instant_block", label: "Hard Cut" },
                                      { id: "word_accumulate", label: "Word-by-Word" },
                                    ] as const
                                  ).map((opt) => (
                                    <button
                                      key={opt.id}
                                      type="button"
                                      onClick={() =>
                                        handleUpdateFlatPoster(br.id, (cur) => ({ ...cur, reveal: opt.id }))
                                      }
                                      className={cn(
                                        "px-1.5 py-0.5 rounded text-[8px] font-medium border cursor-pointer",
                                        fpCfg.reveal === opt.id
                                          ? "bg-primary/20 border-primary text-primary"
                                          : "bg-recessed border-hairline text-text-muted"
                                      )}
                                    >
                                      {opt.label}
                                    </button>
                                  ))}
                                </div>
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* SECTION 4: AI Object Selection (Foreground / Background Depth Layer) */}
          <ObjectSelectionPanel
            value={objectSelection}
            onChange={(next) => {
              const edgeChanged = next.expand !== objectSelection.expand || next.feather !== objectSelection.feather;
              const ptsCleared = next.points.length === 0 && objectSelection.points.length > 0;
              setObjectSelection(next);
              if (next.enabled && (edgeChanged || ptsCleared)) {
                void runObjectSelectionSegment(next, activeCamera);
              }
            }}
            isSelectingObject={isSelectingObject}
            onToggleSelectObjectTool={() => {
              setIsPickingWhiteBalance(false);
              setIsSelectingObject((p) => !p);
            }}
            showMaskOverlay={showObjectMaskOverlay}
            onToggleShowMaskOverlay={() => setShowObjectMaskOverlay((p) => !p)}
            isSegmenting={isSegmentingObject}
            isTrackingVideo={isTrackingObjectVideo}
            trackProgressPct={objectTrackProgressPct}
            hasTrackedVideo={Boolean(objectTrackedMask?.maskUrl)}
            coveragePct={objectTrackedMask?.avgCoveragePct ?? objectCutoutPreview?.coveragePct ?? null}
            engineLabel={objectCutoutPreview?.engine ?? null}
            onRunAutoSelect={() => {
              setIsSelectingObject(false);
              const nextCfg: ObjectSelectionConfig = {
                ...objectSelection,
                enabled: true,
                mode: "auto_subject",
                points: [],
              };
              setObjectSelection(nextCfg);
              void runObjectSelectionSegment(nextCfg, activeCamera);
              void runFullVideoObjectTrack(nextCfg, activeCamera, activeRange);
            }}
            onRefreshCutout={() => void runObjectSelectionSegment(objectSelection, activeCamera)}
            onTrackFullVideo={() => void runFullVideoObjectTrack(objectSelection, activeCamera, activeRange)}
            onAddBehindText={() => {
              handleAddBehindSubjectText(edlTimeline.totalDuration || 10, currentEdlSec);
              if (!objectTrackedMask?.maskUrl && !isTrackingObjectVideo) {
                void runFullVideoObjectTrack(objectSelection, activeCamera, activeRange);
              }
            }}
            clipDuration={edlTimeline.totalDuration || 10}
          />
            </>
          )}

          {/* MEDIA SUB-TAB: AUDIO (MusicMaster AI & Sound Mix) */}
          {inspectorTab === "media" && mediaSubTab === "audio" && (
          <section className="space-y-3">
            <h3 className="text-12 font-semibold uppercase tracking-wider text-text-tertiary">
              Audio &amp; MusicMaster AI
            </h3>

            <div className="p-2.5 rounded-lg bg-recessed/60 border border-white/10 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  disabled={isGeneratingPacing}
                  onClick={() => void handleRunPacingCuts()}
                  className="h-7 px-2.5 rounded-lg border border-primary/35 bg-primary/10 hover:bg-primary/20 text-primary text-[11px] font-semibold flex items-center gap-1.5 cursor-pointer transition-colors"
                >
                  {isGeneratingPacing ? <Loader2 className="w-3 h-3 animate-spin" /> : <Scissors className="w-3 h-3" />}
                  <span>AI Pacing Cuts</span>
                </button>
                {(liveCutCount > 0 || liveRemovedSec >= 0.4) && (
                  <div className="flex items-center gap-1.5">
                    <span
                      data-testid="pacing-status-badge"
                      className="text-[10px] font-mono text-emerald-400"
                    >
                      Tightened: {formatClipDuration(rawDurationSec)} → {formatClipDuration(edlTimeline.totalDuration)}
                      {liveCutCount > 0 ? ` • ${liveCutCount} cuts` : ""}
                    </span>
                    <button
                      type="button"
                      onClick={handleResetPacingCuts}
                      className="text-[10px] text-text-muted hover:text-primary underline cursor-pointer"
                    >
                      Reset
                    </button>
                  </div>
                )}
              </div>
              <label className="flex items-center justify-between cursor-pointer text-11 text-text-secondary">
                <span>Apply tightened EDL jump-cuts</span>
                <input
                  type="checkbox"
                  checked={tightenCuts}
                  onChange={(e) => setTightenCuts(e.target.checked)}
                  className="w-3.5 h-3.5 accent-primary rounded"
                />
              </label>
            </div>

            <label className="flex items-center justify-between p-2.5 rounded-lg bg-recessed/60 cursor-pointer text-12">
              <span className="text-text-secondary font-medium">Loudness Normalize (-14 LUFS)</span>
              <input
                type="checkbox"
                checked={loudnorm}
                onChange={(e) => setLoudnorm(e.target.checked)}
                className="w-4 h-4 accent-primary rounded"
              />
            </label>

            <label className="flex items-center justify-between p-2.5 rounded-lg bg-recessed/60 cursor-pointer text-12">
              <span className="text-text-secondary font-medium">Audio Boundary Fades</span>
              <input
                type="checkbox"
                checked={fadeAudio}
                onChange={(e) => setFadeAudio(e.target.checked)}
                className="w-4 h-4 accent-primary rounded"
              />
            </label>

            {/* MusicMaster AI Sound Engineer & Local Audio Library */}
            <div className="p-2.5 rounded-lg bg-recessed/60 border border-white/10 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <label className="flex items-center gap-2 cursor-pointer text-12 font-medium text-text-secondary">
                  <input
                    type="checkbox"
                    aria-label="MusicMaster AI"
                    checked={musicMasterEnabled}
                    disabled={isRunningMusicMaster}
                    onChange={(e) => void handleToggleMusicMaster(e.target.checked)}
                    className="w-3.5 h-3.5 accent-primary rounded cursor-pointer"
                  />
                  <span className="flex items-center gap-1">
                    <Sparkles className="w-3.5 h-3.5 text-primary" />
                    <span>MusicMaster AI</span>
                  </span>
                  {isRunningMusicMaster && <Loader2 className="w-3 h-3 animate-spin text-primary" />}
                </label>

                <div className="flex items-center gap-1 shrink-0">
                  {musicMasterEnabled && (
                    <button
                      type="button"
                      disabled={isRunningMusicMaster}
                      onClick={() => void handleRunMusicMaster()}
                      title="Regenerate AI Music & SFX mix"
                      className="h-6 px-1.5 rounded border border-hairline bg-card hover:bg-hover text-[10px] font-medium text-text-secondary flex items-center gap-1 cursor-pointer"
                    >
                      <RefreshCw className="w-2.5 h-2.5" />
                      <span>Regen</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleOpenAudioFolder()}
                    title="Open local audio/music & audio/sfx folder"
                    className="h-6 px-1.5 rounded border border-hairline bg-card hover:bg-hover text-[10px] font-medium text-text-secondary flex items-center gap-1 cursor-pointer"
                  >
                    <FolderOpen className="w-2.5 h-2.5" />
                    <span>Open Folder</span>
                  </button>
                </div>
              </div>

              {(musicMasterEnabled || activeSfxCues.length > 0) && (
                <div className="space-y-1.5 pt-1 border-t border-hairline/60">
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="text-text-muted truncate" title={musicReason || undefined}>
                      {musicFilename ? `Music: ${musicFilename}` : "No track matched"} + {activeSfxCues.filter((c) => !c.muted).length} SFX
                    </span>
                    {activeSfxCues.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setSfxExpanded((p) => !p)}
                        className="text-[10px] text-primary hover:underline flex items-center gap-0.5 shrink-0 cursor-pointer"
                      >
                        <span>{sfxExpanded ? "Hide" : "Cues"}</span>
                        {sfxExpanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                      </button>
                    )}
                  </div>

                  {sfxExpanded && activeSfxCues.length > 0 && (
                    <div className="max-h-[120px] overflow-y-auto space-y-1 pr-0.5">
                      {activeSfxCues.map((cue) => (
                        <div
                          key={cue.id}
                          className={cn(
                            "flex items-center justify-between gap-1.5 px-2 py-1 rounded border text-[10px]",
                            cue.muted
                              ? "bg-card/30 border-hairline/40 text-text-tertiary line-through opacity-60"
                              : "bg-card/70 border-hairline/70 text-text-secondary"
                          )}
                        >
                          <button
                            type="button"
                            onClick={() => seekToClipTime(cue.time_sec)}
                            className="font-mono font-medium hover:text-primary shrink-0 cursor-pointer"
                          >
                            {cue.time_sec.toFixed(1)}s
                          </button>
                          {cue.role && (
                            <span className="px-1 py-0.2 rounded bg-primary/15 text-primary text-[9px] uppercase font-semibold shrink-0">
                              {cue.role}
                            </span>
                          )}
                          <span className="truncate flex-1" title={cue.reason || cue.asset_id}>
                            {cue.filename || cue.asset_id}
                          </span>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleToggleCueMute(cue.id)}
                              title={cue.muted ? "Unmute cue" : "Mute cue"}
                              className="p-0.5 rounded hover:bg-hover text-text-muted cursor-pointer"
                            >
                              {cue.muted ? <VolumeX className="w-3 h-3" /> : <Volume2 className="w-3 h-3" />}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteCue(cue.id)}
                              title="Remove cue"
                              className="p-0.5 rounded hover:bg-hover text-text-muted hover:text-rose-400 cursor-pointer"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Background Music Selector / Manual Upload + Live dB Slider */}
              <div className="space-y-1.5 pt-1 border-t border-hairline/60">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-12 font-medium text-text-secondary truncate">
                    <Music className="w-3.5 h-3.5 text-primary shrink-0" />
                    <span className="truncate">{musicFilename || "Background Music (optional)"}</span>
                  </div>
                  <input
                    ref={musicInputRef}
                    type="file"
                    accept=".mp3,.wav,.m4a,.aac,.ogg,.flac"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = "";
                      void handleUploadMusic(f);
                    }}
                  />
                  <div className="flex items-center gap-1 shrink-0">
                    {musicId && (
                      <button
                        type="button"
                        onClick={() => {
                          setMusicId(null);
                          setMusicFilename(null);
                          setMusicReason(null);
                        }}
                        title="Clear background music"
                        className="p-1 rounded hover:bg-hover text-text-muted cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={isUploadingMusic}
                      onClick={() => musicInputRef.current?.click()}
                      className="h-7 px-2 rounded border border-line bg-card hover:bg-hover text-11 font-medium flex items-center gap-1 cursor-pointer"
                    >
                      {isUploadingMusic ? <Loader2 className="w-3 h-3 animate-spin" /> : <Upload className="w-3 h-3" />}
                      <span>{musicId ? "Swap" : "Pick"}</span>
                    </button>
                  </div>
                </div>

                {audioLibrary && audioLibrary.music.length > 0 && (
                  <select
                    aria-label="Library music track"
                    value={audioLibrary.music.some((m) => m.asset_id === musicId) ? (musicId || "") : ""}
                    onChange={(e) => {
                      const aid = e.target.value;
                      if (!aid) return;
                      const found = audioLibrary.music.find((m) => m.asset_id === aid);
                      setMusicId(aid);
                      setMusicFilename(found?.filename || aid);
                      setMusicReason("Selected from local music library");
                      void audioCtrlRef.current?.preloadAssets([aid]);
                    }}
                    className="w-full h-7 px-2 rounded border border-hairline bg-card text-[11px] text-text-secondary focus:outline-none focus:ring-1 focus:ring-primary cursor-pointer"
                  >
                    <option value="">Choose from audio/music ({audioLibrary.music.length})...</option>
                    {audioLibrary.music.map((m) => (
                      <option key={m.asset_id} value={m.asset_id}>
                        {m.filename} ({Math.round(m.duration_sec)}s • {m.category})
                      </option>
                    ))}
                  </select>
                )}

                {musicId && (
                  <div className="flex items-center gap-2 pt-1 border-t border-hairline/70">
                    <span className="text-[11px] font-mono text-text-muted shrink-0">{musicVolumeDb} dB</span>
                    <input
                      type="range"
                      aria-label="Background music volume"
                      min={-22}
                      max={-10}
                      step={1}
                      value={musicVolumeDb}
                      onChange={(e) => setMusicVolumeDb(Number(e.target.value))}
                      className="flex-1 accent-primary cursor-pointer"
                    />
                    {[-18, -14, -10].map((db) => (
                      <button
                        key={db}
                        type="button"
                        onClick={() => setMusicVolumeDb(db)}
                        className={cn(
                          "px-1.5 py-0.5 rounded text-[10px] border cursor-pointer",
                          musicVolumeDb === db ? "border-primary text-primary bg-primary/10" : "border-hairline text-text-muted"
                        )}
                      >
                        {db}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </section>
          )}

          {/* TAB 4: COLORS (Premiere Pro Lumetri Basic Correction) */}
          {inspectorTab === "colors" && (
            <LumetriColorPanel
              value={colorGrade}
              onChange={setColorGrade}
              onAutoCorrect={handleAutoColorGrade}
              isPickingWhiteBalance={isPickingWhiteBalance}
              onToggleWhiteBalancePicker={() => setIsPickingWhiteBalance((p) => !p)}
            />
          )}
        </div>
      </aside>
      </div>

      {/* HORIZONTAL POINTER-CAPTURE SPLITTER */}
      <div
        role="separator"
        aria-orientation="horizontal"
        title="Drag to resize timeline height"
        onPointerDown={handleStartTimelineResize}
        className="h-[5px] w-full bg-[#16171C] hover:bg-[#2D8CEB]/70 border-t border-white/[0.08] cursor-row-resize shrink-0 transition-colors flex items-center justify-center group"
      >
        <div className="w-10 h-[2px] rounded-full bg-white/20 group-hover:bg-white/75 transition-colors" />
      </div>

      {/* BOTTOM ROW: 100% FULL-WIDTH PREMIERE PRO NLE TIMELINE */}
      <div
        style={{ height: `${timelineHeightPct}%` }}
        className="w-full min-h-[195px] max-h-[60%] shrink-0 overflow-hidden"
      >
        <PremiereTimeline
          sequence={activeSequence}
          totalDuration={edlTimeline.totalDuration}
          playheadSeqSec={currentEdlSec}
          isPlaying={isPlaying}
          mediaUrl={mediaAvailable ? getApiUrl(`/api/media/${encodeURIComponent(videoId)}`) : undefined}
          wordRoles={wordRolesRecord}
          edlWords={edlWords}
          brollPlacements={activeBrollPlacements}
          sfxCues={activeSfxCues}
          musicMasterEnabled={musicMasterEnabled}
          canUndo={(seqUndoByClip[seqClipKey] || []).length > 0}
          canRedo={(seqRedoByClip[seqClipKey] || []).length > 0}
          onTogglePlay={togglePlay}
          onSeekSeq={seekToClipTime}
          onSetPlaybackRate={(rate) => {
            if (videoRef.current) videoRef.current.playbackRate = rate;
          }}
          onSplitAtTime={handleNleSplitAtTime}
          onDeleteSelection={handleNleDeleteSelection}
          onTrimSegmentEdge={handleNleTrimSegmentEdge}
          onEditCaptionText={handleNleEditCaptionText}
          onToggleSegmentLink={handleNleToggleSegmentLink}
          onRestoreAllDeletedWords={handleNleRestoreAllWords}
          onSetCaptionMode={handleNleSetCaptionMode}
          onToggleLinkedSelection={handleNleToggleLinked}
          onUpdateTrackHeader={handleNleUpdateTrackHeader}
          onUndo={handleNleUndo}
          onRedo={handleNleRedo}
        />
      </div>
      </div>

      <CaptionUploadModal
        open={isUploadModalOpen}
        onClose={() => setIsUploadModalOpen(false)}
        onUploaded={(newVideoId) => {
          setIsUploadModalOpen(false);
          router.push(`/captions?v=${encodeURIComponent(newVideoId)}&clip=full`);
        }}
      />
    </div>
  );
}
