"use client";

import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import {
  Play,
  Pause,
  Volume2,
  VolumeX,
  Maximize2,
  Minimize2,
} from "lucide-react";
import { getApiUrl, apiFetch } from "@/lib/api";
import { formatTimestamp } from "@/lib/time";
import { EditSegment, ExportLayout } from "@/lib/types";
import { cn } from "@/lib/utils";

export interface PlayerHandle {
  play: () => void;
  pause: () => void;
  toggle: () => void;
  seek: (seconds: number) => void;
  getTime: () => number;
  setScrubbing: (scrubbing: boolean) => void;
}

interface YTPlayerInstance {
  destroy: () => void;
  playVideo: () => void;
  pauseVideo: () => void;
  seekTo: (seconds: number, allowSeekAhead: boolean) => void;
  getCurrentTime: () => number;
  getPlayerState: () => number;
  mute?: () => void;
  unMute?: () => void;
  isMuted?: () => boolean;
  setVolume?: (vol: number) => void;
  getVolume?: () => number;
  setPlaybackRate?: (rate: number) => void;
  getPlaybackRate?: () => number;
}

declare global {
  interface Window {
    YT?: {
      Player: new (el: HTMLElement | string, opts: unknown) => YTPlayerInstance;
      PlayerState: {
        PLAYING: number;
        PAUSED: number;
        ENDED: number;
        BUFFERING: number;
        CUED: number;
      };
    };
    onYouTubeIframeAPIReady?: () => void;
  }
}

function loadYouTubeApi(): Promise<boolean> {
  if (typeof window === "undefined") return Promise.resolve(false);
  if (window.YT?.Player) return Promise.resolve(true);

  return new Promise((resolve) => {
    let resolved = false;

    let scriptTag = document.getElementById("yt-iframe-api") as HTMLScriptElement | null;
    if (!scriptTag) {
      scriptTag = document.createElement("script");
      scriptTag.id = "yt-iframe-api";
      scriptTag.src = "https://www.youtube.com/iframe_api";
      scriptTag.onerror = () => {
        if (!resolved) {
          resolved = true;
          resolve(false);
        }
      };
      document.head.appendChild(scriptTag);
    }

    const prevReady = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      if (prevReady) prevReady();
      if (!resolved) {
        resolved = true;
        resolve(true);
      }
    };

    const interval = setInterval(() => {
      if (window.YT?.Player) {
        clearInterval(interval);
        if (!resolved) {
          resolved = true;
          resolve(true);
        }
      }
    }, 100);

    setTimeout(() => {
      clearInterval(interval);
      if (!resolved) {
        resolved = true;
        resolve(Boolean(window.YT?.Player));
      }
    }, 6000);
  });
}

export function Player({
  videoId,
  duration,
  range,
  editSegments,
  loop,
  ratio = "native",
  layout = "native",
  cropX = 0.5,
  onCropXChange,
  previewCaption,
  previewHeadline,
  headlineAccentWords = [],
  burnHeadline = false,
  showSafeZone = false,
  showCropControls = true,
  onPlayhead,
  onPlaying,
  onLoop,
  playerRef,
}: {
  videoId: string;
  title?: string;
  duration: number;
  range: { start: number; end: number } | null;
  editSegments?: EditSegment[] | null;
  loop: boolean;
  ratio?: "native" | "9:16" | "1:1";
  layout?: ExportLayout;
  cropX?: number;
  onCropXChange?: (cropX: number) => void;
  previewCaption?: string;
  previewHeadline?: string;
  headlineAccentWords?: string[];
  burnHeadline?: boolean;
  showSafeZone?: boolean;
  showCropControls?: boolean;
  onPlayhead: (t: number) => void;
  onPlaying: (playing: boolean) => void;
  onLoop?: (count: number) => void;
  playerRef?: Ref<PlayerHandle>;
}) {
  const rootContainerRef = useRef<HTMLDivElement>(null);
  const mountRef = useRef<HTMLDivElement>(null);
  const videoElementRef = useRef<HTMLVideoElement>(null);
  const ytPlayer = useRef<YTPlayerInstance | null>(null);

  const isLocalSource = String(videoId || "").startsWith("local_");
  const [playerMode, setPlayerMode] = useState<"youtube" | "html5">(isLocalSource ? "html5" : "youtube");
  const [isReady, setIsReady] = useState(false);
  const [isPlayingState, setIsPlayingState] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);

  // Check if media is already cached locally on mount for native range-request playback
  useEffect(() => {
    if (isLocalSource) {
      setPlayerMode("html5");
      return;
    }
    let active = true;
    let pollInterval: NodeJS.Timeout | null = null;

    const checkLocalMedia = async () => {
      try {
        const res = await apiFetch(`/api/media/${encodeURIComponent(videoId)}`, { method: "HEAD" });
        if (active && res.ok) {
          setPlayerMode("html5");
          if (pollInterval) {
            clearInterval(pollInterval);
            pollInterval = null;
          }
        }
      } catch {
        // Not ready yet
      }
    };

    checkLocalMedia();
    pollInterval = setInterval(checkLocalMedia, 3000);

    return () => {
      active = false;
      if (pollInterval) clearInterval(pollInterval);
    };
  }, [videoId, isLocalSource]);

  // Custom Controls State
  const [_volume, _setVolume] = useState(100);
  const [isMuted, setIsMuted] = useState(false);
  const [playbackSpeed, setPlaybackSpeed] = useState(1);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showControls, setShowControls] = useState(true);
  const controlsTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  // Live Crop Frame Horizontal Offset (0% to 100%, synced with cropX prop)
  const [cropOffsetPercent, setCropOffsetPercent] = useState(Math.round(cropX * 100));
  const [isDraggingCrop, setIsDraggingCrop] = useState(false);

  useEffect(() => {
    if (!isDraggingCrop) {
      setCropOffsetPercent(Math.round(cropX * 100));
    }
  }, [cropX, isDraggingCrop]);

  // References
  const isPlayingRef = useRef(false);
  const rangeRef = useRef(range);
  const editSegmentsRef = useRef(editSegments);
  const edlIdxRef = useRef(0);
  const loopRef = useRef(loop);
  const durationRef = useRef(duration);
  const loopCountRef = useRef(0);
  const lastLoopSeekTimeRef = useRef(0);

  const onPlayheadRef = useRef(onPlayhead);
  const onPlayingRef = useRef(onPlaying);
  const onLoopRef = useRef(onLoop);

  const pendingSeekRef = useRef<number | null>(null);
  const pendingPlayRef = useRef<boolean>(false);
  const wasPlayingBeforeScrubRef = useRef<boolean>(false);

  rangeRef.current = range;
  editSegmentsRef.current = editSegments;
  loopRef.current = loop;
  durationRef.current = duration;
  onPlayheadRef.current = onPlayhead;
  onPlayingRef.current = onPlaying;
  onLoopRef.current = onLoop;

  const safeDuration = duration > 0 ? duration : 1;
  const hours = safeDuration >= 3600;

  useEffect(() => {
    loopCountRef.current = 0;
    lastLoopSeekTimeRef.current = 0;
    edlIdxRef.current = 0;
  }, [range?.start, range?.end, editSegments]);

  // Imperative handle
  useImperativeHandle(playerRef, () => ({
    play() {
      if (playerMode === "html5") {
        videoElementRef.current?.play().catch(() => { });
        isPlayingRef.current = true;
        setIsPlayingState(true);
        onPlayingRef.current?.(true);
        return;
      }
      if (ytPlayer.current && isReady) {
        try {
          ytPlayer.current.playVideo();
          isPlayingRef.current = true;
          setIsPlayingState(true);
          onPlayingRef.current?.(true);
        } catch (e) {
          console.warn("[Player] playVideo failed:", e);
        }
      } else {
        pendingPlayRef.current = true;
      }
    },
    pause() {
      if (playerMode === "html5") {
        videoElementRef.current?.pause();
        isPlayingRef.current = false;
        setIsPlayingState(false);
        onPlayingRef.current?.(false);
        return;
      }
      if (ytPlayer.current) {
        try {
          ytPlayer.current.pauseVideo();
          isPlayingRef.current = false;
          setIsPlayingState(false);
          onPlayingRef.current?.(false);
        } catch (e) {
          console.warn("[Player] pauseVideo failed:", e);
        }
      }
      pendingPlayRef.current = false;
    },
    toggle() {
      if (isPlayingRef.current) {
        this.pause();
      } else {
        this.play();
      }
    },
    seek(sec: number) {
      const clamped = Math.max(0, Math.min(durationRef.current || sec, sec));
      setCurrentTime(clamped);
      onPlayheadRef.current?.(clamped);

      if (playerMode === "html5") {
        if (videoElementRef.current) {
          videoElementRef.current.currentTime = clamped;
        }
        return;
      }
      if (ytPlayer.current && isReady) {
        try {
          ytPlayer.current.seekTo(clamped, true);
        } catch (e) {
          console.warn("[Player] seekTo failed:", e);
        }
      } else {
        pendingSeekRef.current = clamped;
      }
    },
    getTime() {
      if (playerMode === "html5") {
        return videoElementRef.current?.currentTime ?? 0;
      }
      try {
        return ytPlayer.current?.getCurrentTime() ?? 0;
      } catch {
        return 0;
      }
    },
    setScrubbing(scrubbing: boolean) {
      if (scrubbing) {
        wasPlayingBeforeScrubRef.current = isPlayingRef.current;
        if (isPlayingRef.current) {
          if (playerMode === "html5") videoElementRef.current?.pause();
          else ytPlayer.current?.pauseVideo();
          isPlayingRef.current = false;
          setIsPlayingState(false);
          onPlayingRef.current?.(false);
        }
        if (playerMode === "html5") {
          if (videoElementRef.current) videoElementRef.current.muted = true;
        } else {
          ytPlayer.current?.mute?.();
        }
      } else {
        if (!isMuted) {
          if (playerMode === "html5") {
            if (videoElementRef.current) videoElementRef.current.muted = false;
          } else {
            ytPlayer.current?.unMute?.();
          }
        }
        if (wasPlayingBeforeScrubRef.current) {
          if (playerMode === "html5") videoElementRef.current?.play().catch(() => {});
          else ytPlayer.current?.playVideo();
          isPlayingRef.current = true;
          setIsPlayingState(true);
          onPlayingRef.current?.(true);
        }
      }
    },
  }));

  // YouTube Iframe Lifecycle with controls=0, modestbranding=1, rel=0, iv_load_policy=3, disablekb=1
  useEffect(() => {
    if (playerMode !== "youtube") return;

    let destroyed = false;
    setIsReady(false);

    loadYouTubeApi().then((apiLoaded) => {
      if (destroyed || !apiLoaded || !window.YT?.Player || !mountRef.current) {
        if (!apiLoaded) setPlayerMode("html5");
        return;
      }

      mountRef.current.innerHTML = "";
      const containerNode = document.createElement("div");
      containerNode.className = "w-full h-full pointer-events-none";
      mountRef.current.appendChild(containerNode);

      try {
        ytPlayer.current = new window.YT.Player(containerNode, {
          width: "100%",
          height: "100%",
          videoId,
          playerVars: {
            autoplay: 0,
            controls: 0,          // HARD REQUIREMENT: custom controls, zero YouTube chrome
            modestbranding: 1,    // HARD REQUIREMENT: removes YouTube logo
            rel: 0,               // HARD REQUIREMENT: removes related videos
            iv_load_policy: 3,    // HARD REQUIREMENT: removes annotations
            disablekb: 1,         // HARD REQUIREMENT: prevents duplicate keyboard handling
            fs: 0,
            playsinline: 1,
            enablejsapi: 1,
            origin: typeof window !== "undefined" ? window.location.origin : undefined,
            start: rangeRef.current ? Math.floor(rangeRef.current.start) : 0,
          },
          events: {
            onReady: () => {
              if (destroyed) return;
              setIsReady(true);
              if (pendingSeekRef.current !== null) {
                try {
                  ytPlayer.current?.seekTo(pendingSeekRef.current, true);
                  setCurrentTime(pendingSeekRef.current);
                  onPlayheadRef.current?.(pendingSeekRef.current);
                } catch {
                  /* ignore */
                }
                pendingSeekRef.current = null;
              }
              if (pendingPlayRef.current) {
                try {
                  ytPlayer.current?.playVideo();
                  isPlayingRef.current = true;
                  setIsPlayingState(true);
                  onPlayingRef.current?.(true);
                } catch {
                  /* ignore */
                }
                pendingPlayRef.current = false;
              }
            },
            onStateChange: (event: { data: number }) => {
              if (destroyed) return;
              const playing = event.data === 1; // 1 = PLAYING
              isPlayingRef.current = playing;
              setIsPlayingState(playing);
              onPlayingRef.current?.(playing);
            },
            onError: (event: { data: number }) => {
              console.warn("[Player] YouTube error:", event.data);
            },
          },
        });
      } catch (err) {
        console.warn("[Player] Initialization failed:", err);
        setPlayerMode("html5");
      }
    });

    return () => {
      destroyed = true;
      if (ytPlayer.current) {
        try {
          ytPlayer.current.destroy();
        } catch {
          /* ignore */
        }
        ytPlayer.current = null;
      }
      setIsReady(false);
    };
  }, [videoId, playerMode]);

  // Playback Tick & Loop Check
  useEffect(() => {
    if (playerMode !== "youtube") return;

    const timer = setInterval(() => {
      if (!ytPlayer.current || !isPlayingRef.current) return;
      try {
        const current = ytPlayer.current.getCurrentTime();
        if (typeof current === "number" && !isNaN(current)) {
          setCurrentTime(current);
          onPlayheadRef.current?.(current);

          const edl = editSegmentsRef.current;
          const r = rangeRef.current;
          const now = Date.now();
          if (edl && edl.length > 0 && r) {
            const matchedIdx = edl.findIndex((s) => current >= s.start - 0.25 && current <= s.end + 0.2);
            if (matchedIdx >= 0) edlIdxRef.current = matchedIdx;
            const seg = edl[edlIdxRef.current] || edl[0];
            if (seg && current >= seg.end - 0.14) {
              const nextIdx = edlIdxRef.current + 1;
              if (nextIdx < edl.length) {
                edlIdxRef.current = nextIdx;
                const nextT = edl[nextIdx].start;
                ytPlayer.current.seekTo(nextT, true);
                setCurrentTime(nextT);
                onPlayheadRef.current?.(nextT);
              } else if (loopRef.current) {
                if (now - lastLoopSeekTimeRef.current > 800) {
                  lastLoopSeekTimeRef.current = now;
                  loopCountRef.current += 1;
                  onLoopRef.current?.(loopCountRef.current);
                  edlIdxRef.current = 0;
                  const firstT = edl[0].start;
                  ytPlayer.current.seekTo(firstT, true);
                  setCurrentTime(firstT);
                  onPlayheadRef.current?.(firstT);
                }
              } else {
                ytPlayer.current.pauseVideo();
                isPlayingRef.current = false;
                setIsPlayingState(false);
                onPlayingRef.current?.(false);
              }
            }
          } else if (r && current >= r.end - 0.15) {
            if (loopRef.current) {
              if (now - lastLoopSeekTimeRef.current > 800) {
                lastLoopSeekTimeRef.current = now;
                loopCountRef.current += 1;
                onLoopRef.current?.(loopCountRef.current);
                ytPlayer.current.seekTo(r.start, true);
                setCurrentTime(r.start);
                onPlayheadRef.current?.(r.start);
              }
            } else {
              ytPlayer.current.pauseVideo();
              isPlayingRef.current = false;
              setIsPlayingState(false);
              onPlayingRef.current?.(false);
              ytPlayer.current.seekTo(r.end, true);
              setCurrentTime(r.end);
              onPlayheadRef.current?.(r.end);
            }
          }
        }
      } catch {
        /* ignore */
      }
    }, 150);

    return () => clearInterval(timer);
  }, [playerMode]);

  // Controls auto-hide timer
  const handleMouseMove = () => {
    setShowControls(true);
    if (controlsTimeoutRef.current) clearTimeout(controlsTimeoutRef.current);
    if (isPlayingState) {
      controlsTimeoutRef.current = setTimeout(() => {
        setShowControls(false);
      }, 2500);
    }
  };

  const handleTogglePlay = () => {
    if (isPlayingState) {
      if (playerMode === "html5") videoElementRef.current?.pause();
      else ytPlayer.current?.pauseVideo();
      isPlayingRef.current = false;
      setIsPlayingState(false);
      onPlayingRef.current?.(false);
    } else {
      if (playerMode === "html5") videoElementRef.current?.play().catch(() => { });
      else ytPlayer.current?.playVideo();
      isPlayingRef.current = true;
      setIsPlayingState(true);
      onPlayingRef.current?.(true);
    }
  };

  const _handleSeek = (seconds: number) => {
    const clamped = Math.max(0, Math.min(safeDuration, seconds));
    setCurrentTime(clamped);
    onPlayheadRef.current?.(clamped);
    if (playerMode === "html5") {
      if (videoElementRef.current) videoElementRef.current.currentTime = clamped;
    } else {
      ytPlayer.current?.seekTo(clamped, true);
    }
  };

  const handleToggleMute = () => {
    if (isMuted) {
      setIsMuted(false);
      if (playerMode === "html5") {
        if (videoElementRef.current) videoElementRef.current.muted = false;
      } else {
        ytPlayer.current?.unMute?.();
      }
    } else {
      setIsMuted(true);
      if (playerMode === "html5") {
        if (videoElementRef.current) videoElementRef.current.muted = true;
      } else {
        ytPlayer.current?.mute?.();
      }
    }
  };

  const handleSpeedChange = (speed: number) => {
    setPlaybackSpeed(speed);
    if (playerMode === "html5") {
      if (videoElementRef.current) videoElementRef.current.playbackRate = speed;
    } else {
      ytPlayer.current?.setPlaybackRate?.(speed);
    }
  };

  const handleToggleFullscreen = () => {
    if (!rootContainerRef.current) return;
    if (!document.fullscreenElement) {
      rootContainerRef.current.requestFullscreen?.().then(() => setIsFullscreen(true)).catch(() => { });
    } else {
      document.exitFullscreen?.().then(() => setIsFullscreen(false)).catch(() => { });
    }
  };

  // Crop frame width percentage based on ratio
  // 16:9 is 1.777 aspect ratio.
  // 9:16 is 0.5625 aspect ratio. Crop width = (9/16) / (16/9) = 31.64% of video width.
  // 1:1 is 1.0 aspect ratio. Crop width = 1 / (16/9) = 56.25% of video width.
  const cropWidthPct = ratio === "9:16" || layout === "card_white" || layout === "card_dark" ? 31.64 : ratio === "1:1" ? 56.25 : 100;
  const isCardLayout = showCropControls && (layout === "card_white" || layout === "card_dark");
  const isCropped = showCropControls && (ratio === "9:16" || ratio === "1:1" || isCardLayout);

  // Clamp crop offset so the crop box stays within [0%, 100%]
  const halfBox = cropWidthPct / 2;
  const clampedCenter = Math.max(halfBox, Math.min(100 - halfBox, cropOffsetPercent));
  const cropLeftPct = clampedCenter - halfBox;

  return (
    <div
      ref={rootContainerRef}
      onMouseMove={handleMouseMove}
      className="relative w-full h-full bg-canvas flex items-center justify-center p-4 overflow-hidden select-none"
    >
      {/* Split view when Crop Preview is active */}
      <div className="w-full h-full max-w-full max-h-full flex items-center justify-center gap-4">
        {/* Main 16:9 Player Container with 12px radius - stays dark in light mode */}
        <div className="relative w-full max-h-full aspect-video rounded-xl overflow-hidden bg-[#0e1015] border border-black/40 shadow-md flex items-center justify-center group/player">
          {/* YouTube Video Mount */}
          <div
            ref={mountRef}
            className={cn(
              "w-full h-full [&>iframe]:w-full [&>iframe]:h-full [&>iframe]:border-0 [&>iframe]:object-cover pointer-events-none",
              playerMode !== "youtube" && "hidden"
            )}
          />

          {/* Direct MP4 Video for native HTTP Range-Request playback */}
          {playerMode === "html5" && (
            <video
              ref={videoElementRef}
              src={getApiUrl(`/api/media/${encodeURIComponent(videoId)}`)}
              playsInline
              preload="auto"
              onLoadedMetadata={() => {
                if (videoElementRef.current) {
                  if (currentTime > 0) {
                    videoElementRef.current.currentTime = currentTime;
                  }
                  if (isPlayingRef.current) {
                    videoElementRef.current.play().catch(() => { });
                  }
                }
              }}
              onTimeUpdate={(e) => {
                const current = e.currentTarget.currentTime;
                setCurrentTime(current);
                onPlayheadRef.current?.(current);
                const edl = editSegmentsRef.current;
                const r = rangeRef.current;
                if (edl && edl.length > 0 && r) {
                  const matchedIdx = edl.findIndex((s) => current >= s.start - 0.25 && current <= s.end + 0.2);
                  if (matchedIdx >= 0) edlIdxRef.current = matchedIdx;
                  const seg = edl[edlIdxRef.current] || edl[0];
                  if (seg && current >= seg.end - 0.14) {
                    const nextIdx = edlIdxRef.current + 1;
                    if (nextIdx < edl.length) {
                      edlIdxRef.current = nextIdx;
                      const nextT = edl[nextIdx].start;
                      e.currentTarget.currentTime = nextT;
                      setCurrentTime(nextT);
                      onPlayheadRef.current?.(nextT);
                    } else if (loopRef.current) {
                      edlIdxRef.current = 0;
                      const firstT = edl[0].start;
                      e.currentTarget.currentTime = firstT;
                      setCurrentTime(firstT);
                      onPlayheadRef.current?.(firstT);
                    } else {
                      e.currentTarget.pause();
                      isPlayingRef.current = false;
                      setIsPlayingState(false);
                      onPlayingRef.current?.(false);
                    }
                  }
                } else if (r && current >= r.end - 0.15) {
                  if (loopRef.current) {
                    e.currentTarget.currentTime = r.start;
                    setCurrentTime(r.start);
                    onPlayheadRef.current?.(r.start);
                  } else {
                    e.currentTarget.pause();
                    isPlayingRef.current = false;
                    setIsPlayingState(false);
                    onPlayingRef.current?.(false);
                    e.currentTarget.currentTime = r.end;
                    setCurrentTime(r.end);
                    onPlayheadRef.current?.(r.end);
                  }
                }
              }}
              onPlay={() => {
                isPlayingRef.current = true;
                setIsPlayingState(true);
                onPlayingRef.current?.(true);
              }}
              onPause={() => {
                isPlayingRef.current = false;
                setIsPlayingState(false);
                onPlayingRef.current?.(false);
              }}
              className="w-full h-full object-contain"
            />
          )}

          {/* Interactive Live Crop Overlay on 16:9 Master View */}
          {isCropped && (
            <div className="absolute inset-0 pointer-events-none z-20">
              {/* Dimmed Left Mask */}
              <div
                style={{ width: `${cropLeftPct}%` }}
                className="absolute top-0 bottom-0 left-0 bg-black/75 backdrop-blur-[0.5px]"
              />
              {/* Dimmed Right Mask */}
              <div
                style={{ left: `${cropLeftPct + cropWidthPct}%`, right: 0 }}
                className="absolute top-0 bottom-0 bg-black/75 backdrop-blur-[0.5px]"
              />

              {/* Draggable Framing Window */}
              <div
                style={{
                  left: `${cropLeftPct}%`,
                  width: `${cropWidthPct}%`,
                }}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  setIsDraggingCrop(true);
                  const parent = e.currentTarget.parentElement?.getBoundingClientRect();
                  if (!parent) return;

                  const handleMove = (ev: PointerEvent) => {
                    const pct = Math.max(0, Math.min(100, ((ev.clientX - parent.left) / parent.width) * 100));
                    setCropOffsetPercent(pct);
                    if (onCropXChange) {
                      const clampedBias = Math.max(0, Math.min(1, Math.round(pct) / 100));
                      onCropXChange(clampedBias);
                    }
                  };

                  const handleUp = () => {
                    setIsDraggingCrop(false);
                    window.removeEventListener("pointermove", handleMove);
                    window.removeEventListener("pointerup", handleUp);
                  };

                  window.addEventListener("pointermove", handleMove);
                  window.addEventListener("pointerup", handleUp);
                }}
                className={cn(
                  "absolute top-0 bottom-0 border-2 border-primary cursor-grab active:cursor-grabbing pointer-events-auto flex items-center justify-center group/crop",
                  isDraggingCrop && "border-primary-hover shadow-lg"
                )}
                title="Drag horizontally to reframe crop"
              >
                {/* Center Framing Guide Label */}
                <div className="opacity-0 group-hover/crop:opacity-100 transition-opacity bg-black/80 border border-white/15 px-2 py-0.5 rounded text-12 font-medium text-white shadow-sm pointer-events-none">
                  Drag crop frame
                </div>
              </div>
            </div>
          )}

          {/* Big Center Play/Pause Overlay on Click */}
          <div
            onClick={handleTogglePlay}
            className="absolute inset-0 cursor-pointer z-10"
          />

          {/* A single floating pill at the bottom center (28px tall, backdrop blur, dark well) */}
          <div
            className={cn(
              "absolute bottom-3 left-1/2 -translate-x-1/2 h-7 px-2.5 bg-black/80 backdrop-blur-md border border-white/15 rounded-full shadow-lg flex items-center gap-2.5 z-30 transition-all duration-300 text-white",
              showControls || !isPlayingState ? "opacity-100 translate-y-0" : "opacity-0 translate-y-2 pointer-events-none"
            )}
          >
            {/* Play/Pause: 24px circle */}
            <button
              type="button"
              onClick={handleTogglePlay}
              className="w-6 h-6 rounded-full bg-primary hover:bg-primary-hover text-white flex items-center justify-center transition-colors cursor-pointer shrink-0 shadow-xs"
              title={isPlayingState ? "Pause (Space)" : "Play (Space)"}
            >
              {isPlayingState ? <Pause className="w-3 h-3 fill-current" /> : <Play className="w-3 h-3 fill-current ml-0.5" />}
            </button>

            {/* Current / Duration in 12px tabular */}
            <div className="text-12 font-medium tabular-nums text-white/80 select-none flex items-center gap-1">
              <span className="text-white">{formatTimestamp(currentTime, hours)}</span>
              <span className="text-white/40">/</span>
              <span>{formatTimestamp(safeDuration, hours)}</span>
            </div>

            <div className="w-px h-3.5 bg-white/20 shrink-0" />

            {/* Volume Icon Button */}
            <button
              type="button"
              onClick={handleToggleMute}
              className="text-white/70 hover:text-white transition-colors cursor-pointer p-0.5"
              title={isMuted ? "Unmute" : "Mute"}
            >
              {isMuted ? <VolumeX className="w-3.5 h-3.5" strokeWidth={1.5} /> : <Volume2 className="w-3.5 h-3.5" strokeWidth={1.5} />}
            </button>

            {/* Speed Selector (compact cycle) */}
            <button
              type="button"
              onClick={() => {
                const speeds = [0.75, 1, 1.25, 1.5, 2];
                const nextIdx = (speeds.indexOf(playbackSpeed) + 1) % speeds.length;
                handleSpeedChange(speeds[nextIdx]);
              }}
              className="text-11 font-medium tabular-nums text-white/70 hover:text-white px-1 py-0.5 rounded hover:bg-white/10 transition-colors cursor-pointer"
              title="Playback speed"
            >
              {playbackSpeed}x
            </button>

            {/* Fullscreen Icon Button */}
            <button
              type="button"
              onClick={handleToggleFullscreen}
              className="text-white/70 hover:text-white transition-colors cursor-pointer p-0.5"
              title={isFullscreen ? "Exit fullscreen" : "Fullscreen"}
            >
              {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" strokeWidth={1.5} /> : <Maximize2 className="w-3.5 h-3.5" strokeWidth={1.5} />}
            </button>
          </div>
        </div>

        {/* Live 9:16 / Card or 1:1 Crop Frame Preview Window beside Player */}
        {isCropped && (
          <div
            className={cn(
              "relative rounded-xl overflow-hidden border shadow-md flex flex-col items-center justify-center shrink-0",
              layout === "card_white"
                ? "bg-[#F8FAFC] border-slate-300 text-slate-900"
                : layout === "card_dark"
                ? "bg-[#0B0D12] border-white/15 text-white"
                : "bg-[#0e1015] border-black/40 text-white",
              ratio === "9:16" || isCardLayout ? "w-[170px] md:w-[196px] aspect-[9/16]" : "w-[240px] aspect-square"
            )}
          >
            {/* Card 1-Line Headline Overlay */}
            {burnHeadline && previewHeadline && (isCardLayout || ratio === "9:16") && (
              <div className="absolute top-6 left-2.5 right-2.5 z-20 text-center pointer-events-none leading-tight">
                <span className="text-[11px] font-bold tracking-tight">
                  {previewHeadline.split(/\s+/).map((w, idx) => {
                    const clean = w.replace(/[.,!?"']/g, "").toLowerCase();
                    const isAccent = headlineAccentWords.some(
                      (a) => a.trim().toLowerCase() === clean || w.toLowerCase().includes(a.trim().toLowerCase())
                    );
                    return (
                      <span
                        key={idx}
                        className={cn(
                          isAccent
                            ? layout === "card_white"
                              ? "text-amber-600"
                              : "text-amber-400"
                            : undefined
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

            {/* Cropped / Framed Preview Canvas */}
            <div
              className={cn(
                "overflow-hidden flex items-center justify-center",
                isCardLayout
                  ? "relative w-[88%] aspect-video rounded-md shadow-sm border border-black/15 bg-black mt-3"
                  : "absolute inset-0 bg-[#0e1015]"
              )}
            >
              <img
                src={
                  isLocalSource
                    ? getApiUrl(`/api/thumb?video=${encodeURIComponent(videoId)}&t=2`)
                    : `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`
                }
                alt="Framed preview"
                style={
                  isCardLayout
                    ? { width: "100%", height: "100%", objectFit: "cover" }
                    : {
                        width: `${(100 / cropWidthPct) * 100}%`,
                        height: "100%",
                        objectFit: "cover",
                        objectPosition: `${cropOffsetPercent}% center`,
                      }
                }
                className="w-full h-full pointer-events-none"
              />
            </div>

            {/* Social Safe-Zone Guide */}
            {showSafeZone && (ratio === "9:16" || isCardLayout) && (
              <div className="absolute inset-0 pointer-events-none z-10">
                <div className="absolute right-1.5 bottom-12 w-5 h-24 rounded border border-dashed border-current/25" />
                <div className="absolute left-2 right-8 bottom-2 h-8 rounded border border-dashed border-current/25" />
              </div>
            )}

            {/* Live Burned-in 1-Line Caption Preview */}
            {previewCaption && (
              <div
                className={cn(
                  "absolute left-2.5 right-2.5 text-center pointer-events-none z-20",
                  ratio === "9:16" || isCardLayout ? "bottom-[22%]" : "bottom-3"
                )}
              >
                <span className="inline-block px-2 py-0.5 rounded bg-black/80 text-white font-bold text-[10px] leading-tight tracking-tight shadow-md border border-white/10 truncate max-w-full">
                  {previewCaption}
                </span>
              </div>
            )}

            {/* Layout Badge */}
            <div className="absolute top-1.5 left-1.5 bg-black/75 border border-white/15 px-1.5 py-0.5 rounded text-[9px] font-medium text-white shadow-xs pointer-events-none z-20">
              {layout === "card_white"
                ? "White Card"
                : layout === "card_dark"
                ? "Dark Card"
                : ratio === "9:16"
                ? "9:16"
                : "1:1"}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
