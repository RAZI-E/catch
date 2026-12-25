"use client";

import type { Analysis, RecentItem } from "@/lib/types";
import { clearCachedThumbsForVideo } from "@/lib/thumbnails";

const RECENT_KEY = "catch_studio_recent_videos";
const ANALYSIS_PREFIX = "catch_studio_analysis_";
const LOAD_TIMING_PREFIX = "catch_studio_load_timing_";
const IDB_NAME = "catch_studio_media";
const IDB_STORE = "videos";

export interface LoadTiming {
  started_at: number;
  ended_at: number;
}

export function saveLocalLoadTiming(videoId: string, timing: LoadTiming): void {
  if (typeof window === "undefined" || !videoId) return;
  try {
    localStorage.setItem(`${LOAD_TIMING_PREFIX}${videoId}`, JSON.stringify(timing));
  } catch {}
}

export function getLocalLoadTiming(videoId: string): LoadTiming | null {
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

// ---------------------------------------------------------------------------
// 1. Metadata + Clips persistence (localStorage)
// ---------------------------------------------------------------------------

export function listLocalRecent(): RecentItem[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeLocalRecent(items: RecentItem[]) {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(items.slice(0, 50)));
  } catch {
    // Quota full — keep silently safe
  }
}

export function saveLocalAnalysis(videoId: string, analysis: Analysis) {
  if (typeof window === "undefined" || !videoId || !analysis) return;
  try {
    // Strip ultra-verbose raw word arrays if quota is tight
    const compact: Analysis = {
      ...analysis,
      cached_at: analysis.cached_at || Date.now() / 1000,
    };
    try {
      localStorage.setItem(`${ANALYSIS_PREFIX}${videoId}`, JSON.stringify(compact));
    } catch {
      const lighter = { ...compact, words: undefined };
      localStorage.setItem(`${ANALYSIS_PREFIX}${videoId}`, JSON.stringify(lighter));
    }

    const clips = analysis.clips || [];
    const topScore = clips.reduce((m, c) => Math.max(m, Number(c.virality_score || 0)), 0);
    const meta = analysis.meta || ({} as any);
    const entry: RecentItem = {
      id: videoId,
      title: meta.title || videoId,
      channel: meta.channel || "Local file",
      duration: Number(meta.duration || 0),
      thumbnail: meta.thumbnail || "",
      clip_count: clips.length,
      top_score: Math.round(topScore * 10) / 10,
      cached_at: compact.cached_at || Date.now() / 1000,
    } as RecentItem;

    const existing = listLocalRecent().filter((x) => x.id !== videoId);
    writeLocalRecent([entry, ...existing]);
  } catch {
    // Ignore storage quota errors
  }
}

export function getLocalAnalysis(videoId: string): Analysis | null {
  if (typeof window === "undefined" || !videoId) return null;
  try {
    const raw = localStorage.getItem(`${ANALYSIS_PREFIX}${videoId}`);
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (data && Array.isArray(data.clips) && data.clips.length > 0) {
      return data as Analysis;
    }
  } catch {}
  return null;
}

// ---------------------------------------------------------------------------
// 2. Actual Uploaded Video File persistence (IndexedDB — handles GBs locally)
// ---------------------------------------------------------------------------

function openMediaDb(): Promise<IDBDatabase | null> {
  if (typeof window === "undefined" || !("indexedDB" in window)) return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveLocalVideoBlob(videoId: string, file: Blob): Promise<void> {
  const db = await openMediaDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).put(file, videoId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function getLocalVideoBlob(videoId: string): Promise<Blob | null> {
  const db = await openMediaDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, "readonly");
      const req = tx.objectStore(IDB_STORE).get(videoId);
      req.onsuccess = () => resolve(req.result instanceof Blob ? req.result : null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function deleteLocalVideo(videoId: string): Promise<void> {
  if (typeof window === "undefined" || !videoId) return;
  try {
    localStorage.removeItem(`${ANALYSIS_PREFIX}${videoId}`);
    localStorage.removeItem(`${LOAD_TIMING_PREFIX}${videoId}`);
    clearCachedThumbsForVideo(videoId);
    const next = listLocalRecent().filter((x) => x.id !== videoId);
    writeLocalRecent(next);
  } catch {}

  const db = await openMediaDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).delete(videoId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}
