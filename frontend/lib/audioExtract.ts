"use client";

/**
 * Extracts a lightweight mono WAV audio track directly in the browser using Web Audio API.
 * Used for 10x–50x faster clip-finding uploads (especially on mobile) while keeping the
 * full source video strictly in IndexedDB for instant preview, thumbnails, and MP4 export.
 */

const MAX_TARGET_BYTES = 22 * 1024 * 1024; // stay safely under Groq Whisper 25MB limit

function encodeMonoWav(samples: Float32Array, sampleRate: number): Blob {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) {
      view.setUint8(offset + i, s.charCodeAt(i));
    }
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // 16-bit
  writeStr(36, "data");
  view.setUint32(40, samples.length * 2, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++, offset += 2) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }

  return new Blob([buffer], { type: "audio/wav" });
}

export interface ExtractedAudioResult {
  file: File;
  durationSec: number;
  extracted: boolean;
}

/**
 * Attempts to convert any video file into a tiny mono WAV (16kHz, or 8kHz for long videos).
 * If the file is already audio-only, or if the browser cannot decode the codec (e.g. MKV/HEVC),
 * gracefully returns the original file so clip finding always succeeds.
 */
export async function extractAudioForFastUpload(
  originalFile: File
): Promise<ExtractedAudioResult> {
  const isAudio =
    originalFile.type.startsWith("audio/") ||
    /\.(mp3|wav|m4a|aac|ogg|flac)$/i.test(originalFile.name);

  if (isAudio || typeof window === "undefined") {
    return { file: originalFile, durationSec: 0, extracted: false };
  }

  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx || typeof OfflineAudioContext === "undefined") {
    return { file: originalFile, durationSec: 0, extracted: false };
  }

  // Avoid decoding enormous files (>350MB) into RAM on mobile browsers
  if (originalFile.size > 350 * 1024 * 1024) {
    return { file: originalFile, durationSec: 0, extracted: false };
  }

  let ctx: AudioContext | null = null;
  try {
    const arrayBuf = await originalFile.arrayBuffer();
    ctx = new AudioCtx();
    const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
    const durationSec = decoded.duration || 0;
    if (durationSec <= 0) {
      return { file: originalFile, durationSec: 0, extracted: false };
    }

    // Choose 16kHz for normal videos, 8kHz for longer videos so WAV stays compact (<22MB)
    let targetRate = 16000;
    const est16k = durationSec * 16000 * 2 + 44;
    if (est16k > MAX_TARGET_BYTES) {
      targetRate = 8000;
    }
    const estFinal = durationSec * targetRate * 2 + 44;
    // Only use extracted audio if it is actually smaller than the original video
    if (estFinal >= originalFile.size) {
      return { file: originalFile, durationSec, extracted: false };
    }

    const frameCount = Math.max(1, Math.ceil(durationSec * targetRate));
    const offline = new OfflineAudioContext(1, frameCount, targetRate);
    const source = offline.createBufferSource();
    source.buffer = decoded;
    source.connect(offline.destination);
    source.start(0);
    const rendered = await offline.startRendering();
    const samples = rendered.getChannelData(0);
    const wavBlob = encodeMonoWav(samples, targetRate);

    const stem = originalFile.name.replace(/\.[^/.]+$/, "") || "audio";
    const audioFile = new File([wavBlob], `${stem}.wav`, { type: "audio/wav" });

    return { file: audioFile, durationSec, extracted: true };
  } catch {
    return { file: originalFile, durationSec: 0, extracted: false };
  } finally {
    if (ctx) {
      try {
        await ctx.close();
      } catch {}
    }
  }
}
