/**
 * Parses a YouTube video ID from various YouTube URL formats or a raw 11-character ID.
 * Supports:
 * - Bare 11-char ID: "2KrG4n9A2Zc"
 * - Standard: "https://www.youtube.com/watch?v=2KrG4n9A2Zc"
 * - Shortened: "https://youtu.be/2KrG4n9A2Zc"
 * - Shorts: "https://www.youtube.com/shorts/2KrG4n9A2Zc"
 * - Live: "https://www.youtube.com/live/2KrG4n9A2Zc"
 * - Embed: "https://www.youtube.com/embed/2KrG4n9A2Zc"
 * - Extra parameters (e.g. &t=123s, ?feature=share) are ignored.
 */
export function parseYouTubeId(input: string): string | null {
  if (!input) return null;
  const trimmed = input.trim();
  if (!trimmed) return null;

  // Raw 11-character ID check
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) {
    return trimmed;
  }

  try {
    // Attempt standard URL parse (prefix protocol if missing)
    const urlString = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const url = new URL(urlString);
    const host = url.hostname.toLowerCase().replace(/^www\./, "").replace(/^m\./, "");

    if (host === "youtu.be") {
      const id = url.pathname.slice(1).split("/")[0].split("?")[0];
      return /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
    }

    if (host === "youtube.com" || host === "youtube-nocookie.com") {
      // 1. Check v query param (watch?v=...)
      const v = url.searchParams.get("v");
      if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) {
        return v;
      }

      // 2. Check path patterns (/shorts/ID, /live/ID, /embed/ID, /v/ID)
      const pathSegments = url.pathname.split("/").filter(Boolean);
      if (pathSegments.length >= 2) {
        const [prefix, id] = pathSegments;
        if (["shorts", "live", "embed", "v"].includes(prefix.toLowerCase())) {
          const cleanId = id.split("?")[0];
          if (/^[a-zA-Z0-9_-]{11}$/.test(cleanId)) {
            return cleanId;
          }
        }
      }
    }
  } catch {
    // Fallback regex if URL constructor fails
  }

  // Fallback regex matching common patterns
  const regex = /(?:youtu\.be\/|youtube\.com\/(?:embed\/|v\/|shorts\/|live\/|watch\?v=|watch\?.+&v=))([a-zA-Z0-9_-]{11})/i;
  const match = trimmed.match(regex);
  return match ? match[1] : null;
}

export interface YTPlayerInstance {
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

export function loadYouTubeApi(): Promise<boolean> {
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
