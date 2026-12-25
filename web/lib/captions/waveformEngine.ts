/**
 * High-Resolution Web Audio PCM Waveform Engine with Multi-Resolution Mipmap Pyramid.
 * - Decodes real audio via Web Audio API `decodeAudioData()` once per loaded video URL.
 * - Caches a multi-level Float32Array peak pyramid (2ms, 10ms, 50ms buckets) in memory.
 * - Renders devicePixelRatio-sharp vertical peak bars strictly for the visible scroll viewport at 60fps.
 */

import { apiFetch } from "../api";
import type { SequenceSegment } from "./sequenceModel";

export interface WaveformPyramid {
  durationSec: number;
  /** 2ms buckets (~500 peaks/sec) for ultra-deep 800-1200 px/sec fumble cutting */
  finePeaks: Float32Array;
  fineRate: number;
  /** 10ms buckets (~100 peaks/sec) for medium zoom */
  medPeaks: Float32Array;
  medRate: number;
  /** 50ms buckets (~20 peaks/sec) for zoomed-out overview */
  coarsePeaks: Float32Array;
  coarseRate: number;
}

const _waveformCache = new Map<string, WaveformPyramid>();
const _inflight = new Map<string, Promise<WaveformPyramid | null>>();

function buildPeaksFromChannel(channel: Float32Array, sampleRate: number, bucketsPerSec: number): Float32Array {
  const durationSec = channel.length / sampleRate;
  const count = Math.max(1, Math.ceil(durationSec * bucketsPerSec));
  const peaks = new Float32Array(count);
  const samplesPerBucket = sampleRate / bucketsPerSec;

  for (let i = 0; i < count; i++) {
    const start = Math.floor(i * samplesPerBucket);
    const end = Math.min(channel.length, Math.floor((i + 1) * samplesPerBucket));
    let maxVal = 0;
    // Stride slightly on huge buckets to keep decoding instantaneous
    const step = end - start > 64 ? Math.floor((end - start) / 32) : 1;
    for (let s = start; s < end; s += step) {
      const a = Math.abs(channel[s]);
      if (a > maxVal) maxVal = a;
    }
    peaks[i] = maxVal;
  }

  // Normalize gently so quiet dialogue stays clearly visible
  let globalMax = 0.01;
  for (let i = 0; i < peaks.length; i++) {
    if (peaks[i] > globalMax) globalMax = peaks[i];
  }
  const scale = 1 / Math.max(0.15, globalMax);
  for (let i = 0; i < peaks.length; i++) {
    peaks[i] = Math.min(1, Math.pow(peaks[i] * scale, 0.85));
  }
  return peaks;
}

export function getCachedWaveform(mediaUrl: string): WaveformPyramid | null {
  return _waveformCache.get(mediaUrl) || null;
}

export async function loadWaveformPyramid(mediaUrl: string): Promise<WaveformPyramid | null> {
  if (!mediaUrl || typeof window === "undefined") return null;
  const cached = _waveformCache.get(mediaUrl);
  if (cached) return cached;

  const existing = _inflight.get(mediaUrl);
  if (existing) return existing;

  const promise = (async (): Promise<WaveformPyramid | null> => {
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;

      const res = await apiFetch(mediaUrl);
      if (!res.ok) return null;
      const buf = await res.arrayBuffer();
      if (!buf || buf.byteLength === 0) return null;

      const ctx = new AudioCtx();
      try {
        const audioBuffer = await ctx.decodeAudioData(buf);
        const ch0 = audioBuffer.getChannelData(0);
        const sr = audioBuffer.sampleRate;
        const pyramid: WaveformPyramid = {
          durationSec: audioBuffer.duration,
          fineRate: 500,
          finePeaks: buildPeaksFromChannel(ch0, sr, 500),
          medRate: 100,
          medPeaks: buildPeaksFromChannel(ch0, sr, 100),
          coarseRate: 20,
          coarsePeaks: buildPeaksFromChannel(ch0, sr, 20),
        };
        _waveformCache.set(mediaUrl, pyramid);
        return pyramid;
      } finally {
        try {
          await ctx.close();
        } catch {}
      }
    } catch {
      return null;
    } finally {
      _inflight.delete(mediaUrl);
    }
  })();

  _inflight.set(mediaUrl, promise);
  return promise;
}

/**
 * Draws virtualized PCM waveform bars strictly for the visible horizontal viewport
 * inside an A1 segment canvas slice.
 */
export function drawSegmentWaveformCanvas(params: {
  canvas: HTMLCanvasElement;
  segment: SequenceSegment;
  pyramid: WaveformPyramid | null;
  pxPerSec: number;
  viewportLeftPx: number;
  viewportWidthPx: number;
  barColor?: string;
  muted?: boolean;
}): void {
  const {
    canvas,
    segment,
    pyramid,
    pxPerSec,
    viewportLeftPx,
    viewportWidthPx,
    barColor = "#34D399",
    muted = false,
  } = params;

  const segLeftPx = segment.seq_start * pxPerSec;
  const segRightPx = segment.seq_end * pxPerSec;
  const visLeft = Math.max(segLeftPx, viewportLeftPx - 40);
  const visRight = Math.min(segRightPx, viewportLeftPx + viewportWidthPx + 40);
  const drawW = Math.max(0, Math.ceil(visRight - visLeft));
  const drawH = canvas.clientHeight || 40;

  if (drawW <= 0 || drawH <= 0) return;

  const dpr = typeof window !== "undefined" ? Math.min(2, window.devicePixelRatio || 1) : 1;
  const targetW = Math.max(1, Math.round(drawW * dpr));
  const targetH = Math.max(1, Math.round(drawH * dpr));
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }

  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, drawW, drawH);

  // Center baseline
  const midY = drawH * 0.5;
  ctx.fillStyle = muted ? "rgba(148,163,184,0.18)" : "rgba(52,211,153,0.22)";
  ctx.fillRect(0, midY - 0.5, drawW, 1);

  const barStep = pxPerSec >= 300 ? 2 : 3;
  const barW = barStep === 2 ? 1.5 : 2;
  ctx.fillStyle = muted ? "rgba(148,163,184,0.38)" : barColor;

  // Choose optimal mipmap level based on pxPerSec
  const peaks = pyramid
    ? pxPerSec >= 180
      ? pyramid.finePeaks
      : pxPerSec >= 45
      ? pyramid.medPeaks
      : pyramid.coarsePeaks
    : null;
  const rate = pyramid
    ? pxPerSec >= 180
      ? pyramid.fineRate
      : pxPerSec >= 45
      ? pyramid.medRate
      : pyramid.coarseRate
    : 100;

  const maxAmp = Math.max(4, drawH * 0.44);

  for (let x = 0; x < drawW; x += barStep) {
    const seqSec = (visLeft + x) / pxPerSec;
    const srcSec = segment.source_start + (seqSec - segment.seq_start);
    let amp = 0.08;

    if (peaks && peaks.length > 0) {
      const idx0 = Math.max(0, Math.min(peaks.length - 1, Math.floor(srcSec * rate)));
      const spanSamples = Math.max(1, Math.ceil((barStep / pxPerSec) * rate));
      const idx1 = Math.min(peaks.length - 1, idx0 + spanSamples);
      let pk = 0;
      for (let i = idx0; i <= idx1; i++) {
        if (peaks[i] > pk) pk = peaks[i];
      }
      amp = Math.max(0.05, pk);
    } else {
      // Lightweight deterministic placeholder until decodeAudioData finishes
      amp = 0.14 + 0.35 * Math.abs(Math.sin(srcSec * 13.7) * Math.cos(srcSec * 5.3));
    }

    const h = Math.max(2, amp * maxAmp * 2);
    ctx.fillRect(x, midY - h * 0.5, barW, h);
  }

  ctx.restore();
}
