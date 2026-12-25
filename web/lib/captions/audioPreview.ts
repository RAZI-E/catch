import { apiFetch } from "@/lib/api";
import type { SfxCue } from "@/lib/types";
import {
  computeLoopedMusicOffset,
  computeNormalizedSfxGain,
  dbToLinearGain,
  findTriggeredSfxCues,
} from "./audioMath";

export {
  computeLoopedMusicOffset,
  computeNormalizedSfxGain,
  dbToLinearGain,
  findTriggeredSfxCues,
};

/** Web Audio API multi-track engine syncing looped music + frame-accurate SFX cues to playback. */
export class AudioMixPreviewController {
  private ctx: AudioContext | null = null;
  private bufferCache = new Map<string, AudioBuffer>();
  private loadingIds = new Set<string>();
  private musicSource: AudioBufferSourceNode | null = null;
  private musicGain: GainNode | null = null;
  private activeSfxNodes = new Set<AudioBufferSourceNode>();
  private firedCueIds = new Set<string>();
  private lastTimeSec = 0;
  private currentMusicId: string | null = null;
  private currentMusicGain = dbToLinearGain(-18);
  private isPlaying = false;

  private ensureContext(): AudioContext | null {
    if (typeof window === "undefined") return null;
    if (!this.ctx) {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AC) return null;
      this.ctx = new AC();
      this.musicGain = this.ctx.createGain();
      this.musicGain.gain.value = this.currentMusicGain;
      this.musicGain.connect(this.ctx.destination);
    }
    if (this.ctx.state === "suspended") {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  async preloadAssets(assetIds: (string | null | undefined)[]): Promise<void> {
    const uniq = Array.from(new Set(assetIds.filter((x): x is string => Boolean(x))));
    await Promise.all(uniq.map((id) => this.loadBuffer(id)));
  }

  private async loadBuffer(assetId: string): Promise<AudioBuffer | null> {
    const existing = this.bufferCache.get(assetId);
    if (existing) return existing;
    if (this.loadingIds.has(assetId)) return null;
    const ctx = this.ensureContext();
    if (!ctx) return null;

    this.loadingIds.add(assetId);
    try {
      const encoded = assetId
        .split("/")
        .map((seg) => encodeURIComponent(seg))
        .join("/");
      const res = await apiFetch(`/api/audio/file/${encoded}`);
      if (!res.ok) return null;
      const ab = await res.arrayBuffer();
      const decoded = await ctx.decodeAudioData(ab.slice(0));
      this.bufferCache.set(assetId, decoded);
      return decoded;
    } catch {
      return null;
    } finally {
      this.loadingIds.delete(assetId);
    }
  }

  setMusicVolumeDb(db: number): void {
    this.currentMusicGain = dbToLinearGain(db);
    if (this.musicGain && this.ctx) {
      this.musicGain.gain.setTargetAtTime(this.currentMusicGain, this.ctx.currentTime, 0.02);
    }
  }

  stopMusic(): void {
    if (this.musicSource) {
      try {
        this.musicSource.stop();
        this.musicSource.disconnect();
      } catch {}
      this.musicSource = null;
    }
  }

  stopAll(): void {
    this.stopMusic();
    for (const node of Array.from(this.activeSfxNodes)) {
      try {
        node.stop();
        node.disconnect();
      } catch {}
    }
    this.activeSfxNodes.clear();
  }

  async syncPlayState(playing: boolean, musicId: string | null, clipRelSec: number): Promise<void> {
    this.isPlaying = playing;
    if (!playing) {
      this.stopAll();
      return;
    }
    const ctx = this.ensureContext();
    if (!ctx) return;
    this.lastTimeSec = clipRelSec;

    if (!musicId) {
      this.currentMusicId = null;
      this.stopMusic();
      return;
    }
    const trackChanged = this.currentMusicId !== musicId;
    this.currentMusicId = musicId;
    const buf = await this.loadBuffer(musicId);
    if (!this.isPlaying || this.currentMusicId !== musicId || !buf || !this.musicGain) return;
    if (trackChanged || !this.musicSource) {
      this.startMusicAtOffset(buf, clipRelSec);
    }
  }

  private startMusicAtOffset(buf: AudioBuffer, clipRelSec: number): void {
    if (!this.ctx || !this.musicGain) return;
    this.stopMusic();
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    src.connect(this.musicGain);
    const offset = computeLoopedMusicOffset(clipRelSec, buf.duration);
    src.start(0, offset);
    this.musicSource = src;
  }

  seek(clipRelSec: number, musicId: string | null): void {
    this.firedCueIds.clear();
    this.lastTimeSec = clipRelSec;
    if (!this.isPlaying || !musicId) return;
    const buf = this.bufferCache.get(musicId);
    if (buf) {
      this.startMusicAtOffset(buf, clipRelSec);
    }
  }

  syncFrame(clipRelSec: number, musicId: string | null, sfxCues: SfxCue[]): void {
    if (!this.isPlaying) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    // Start music if its buffer just finished decoding while playback was already running
    if (musicId && !this.musicSource && !this.loadingIds.has(musicId)) {
      const buf = this.bufferCache.get(musicId);
      if (buf) {
        this.currentMusicId = musicId;
        this.startMusicAtOffset(buf, clipRelSec);
      } else {
        void this.loadBuffer(musicId);
      }
    }

    const due = findTriggeredSfxCues(sfxCues, this.lastTimeSec, clipRelSec, this.firedCueIds);
    for (const cue of due) {
      this.firedCueIds.add(cue.id);
      const buf = this.bufferCache.get(cue.asset_id);
      if (!buf) {
        void this.loadBuffer(cue.asset_id);
        continue;
      }
      const node = ctx.createBufferSource();
      const gain = ctx.createGain();
      node.buffer = buf;
      const effGain = computeNormalizedSfxGain(cue);
      const offset = Math.max(0, Math.min(Math.max(0, buf.duration - 0.05), Number(cue.source_offset_sec ?? 0)));
      const availDur = Math.max(0.05, buf.duration - offset);
      let maxDur = cue.duration_sec && cue.duration_sec > 0.05 ? Math.min(cue.duration_sec, availDur) : availDur;
      if (cue.max_duration_sec && cue.max_duration_sec > 0.05) {
        maxDur = Math.min(maxDur, cue.max_duration_sec);
      }
      if (cue.role === "riser") {
        gain.gain.setValueAtTime(0.001, ctx.currentTime);
        gain.gain.linearRampToValueAtTime(effGain, ctx.currentTime + Math.min(0.12, maxDur * 0.5));
      } else {
        gain.gain.setValueAtTime(effGain, ctx.currentTime);
        if ((cue.role === "typing" || Boolean(cue.max_duration_sec)) && maxDur >= 0.25) {
          const fadeOutDur = Math.min(0.15, maxDur * 0.25);
          gain.gain.setValueAtTime(effGain, ctx.currentTime + Math.max(0.02, maxDur - fadeOutDur));
          gain.gain.linearRampToValueAtTime(0.001, ctx.currentTime + maxDur);
        }
      }
      node.connect(gain);
      gain.connect(ctx.destination);
      this.activeSfxNodes.add(node);
      node.onended = () => {
        this.activeSfxNodes.delete(node);
        try {
          node.disconnect();
          gain.disconnect();
        } catch {}
      };
      node.start(0, offset, maxDur);
    }

    this.lastTimeSec = clipRelSec;
  }

  dispose(): void {
    this.stopAll();
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}
