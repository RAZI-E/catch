"use client";

import { getLocalVideoBlob } from "@/lib/localLibrary";

const THUMB_PREFIX = "catch_studio_thumb_";
const memoryCache = new Map<string, string>();
const inFlight = new Map<string, Promise<string | null>>();

function thumbKey(videoId: string, sec: number): string {
  return `${THUMB_PREFIX}${videoId}_${Math.max(0, Math.round(sec))}`;
}

export function getCachedThumb(videoId: string, sec: number): string | null {
  if (!videoId) return null;
  const k = thumbKey(videoId, sec);
  const mem = memoryCache.get(k);
  if (mem) return mem;
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(k);
    if (raw && raw.startsWith("data:image/")) {
      memoryCache.set(k, raw);
      return raw;
    }
  } catch {}
  return null;
}

export function saveCachedThumb(videoId: string, sec: number, dataUrl: string): void {
  if (!videoId || !dataUrl.startsWith("data:image/")) return;
  const k = thumbKey(videoId, sec);
  memoryCache.set(k, dataUrl);
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(k, dataUrl);
  } catch {
    // localStorage quota full — keep in memory cache
  }
}

export function clearCachedThumbsForVideo(videoId: string): void {
  if (!videoId) return;
  const prefix = `${THUMB_PREFIX}${videoId}_`;
  for (const k of Array.from(memoryCache.keys())) {
    if (k.startsWith(prefix)) memoryCache.delete(k);
  }
  if (typeof window === "undefined") return;
  try {
    const toRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(prefix)) toRemove.push(k);
    }
    for (const k of toRemove) localStorage.removeItem(k);
  } catch {}
}

// Serialize frame grabs so uploading/rendering 15 clips doesn't overwhelm decoders
let queueTail: Promise<unknown> = Promise.resolve();

function extractFrameFromBlob(blob: Blob, targetSec: number, maxWidth = 320): Promise<string | null> {
  return new Promise((resolve) => {
    if (typeof document === "undefined") {
      resolve(null);
      return;
    }
    const objectUrl = URL.createObjectURL(blob);
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.crossOrigin = "anonymous";

    let settled = false;
    const finish = (result: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      video.pause();
      video.removeAttribute("src");
      video.load();
      URL.revokeObjectURL(objectUrl);
      resolve(result);
    };

    const timer = setTimeout(() => finish(null), 8000);

    video.onerror = () => finish(null);

    video.onloadedmetadata = () => {
      const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
      const seekTo =
        dur > 0
          ? Math.max(0, Math.min(dur - 0.1, targetSec > dur ? dur * 0.25 : targetSec))
          : Math.max(0, targetSec);
      try {
        video.currentTime = seekTo;
      } catch {
        finish(null);
      }
    };

    video.onseeked = () => {
      try {
        const vw = video.videoWidth || 320;
        const vh = video.videoHeight || 180;
        const scale = Math.min(1, maxWidth / vw);
        const w = Math.max(1, Math.round(vw * scale));
        const h = Math.max(1, Math.round(vh * scale));
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          finish(null);
          return;
        }
        ctx.drawImage(video, 0, 0, w, h);
        const dataUrl = canvas.toDataURL("image/jpeg", 0.72);
        finish(dataUrl);
      } catch {
        finish(null);
      }
    };

    video.src = objectUrl;
  });
}

/**
 * Grabs a JPEG thumbnail frame from the user's locally stored video Blob (IndexedDB)
 * at `sec` seconds, caching it in memory + localStorage for instant reloads.
 */
export function captureLocalVideoThumb(
  videoId: string,
  sec: number,
  explicitBlob?: Blob
): Promise<string | null> {
  if (!videoId || typeof window === "undefined") return Promise.resolve(null);
  const roundedSec = Math.max(0, Math.round(sec));
  const cached = getCachedThumb(videoId, roundedSec);
  if (cached) return Promise.resolve(cached);

  const k = thumbKey(videoId, roundedSec);
  const existing = inFlight.get(k);
  if (existing) return existing;

  const task = new Promise<string | null>((resolve) => {
    queueTail = queueTail.then(async () => {
      try {
        const blob = explicitBlob ?? (await getLocalVideoBlob(videoId));
        if (!blob || !blob.type.startsWith("video/")) {
          resolve(null);
          return;
        }
        const dataUrl = await extractFrameFromBlob(blob, roundedSec);
        if (dataUrl) {
          saveCachedThumb(videoId, roundedSec, dataUrl);
        }
        resolve(dataUrl);
      } catch {
        resolve(null);
      } finally {
        inFlight.delete(k);
      }
    });
  });

  inFlight.set(k, task);
  return task;
}
