"""
Phase 2: Audio-Reactive Beat & Onset Detection Engine (Pure NumPy + FFmpeg).
Extracts bass-heavy energy onsets, beat timestamps, and estimated BPM from any
music track or video audio stream with zero heavy ML/C-extension dependencies,
and compiles beat-locked FFmpeg reactive filter expressions.
"""

import math
import subprocess
from pathlib import Path
from typing import Any, Dict, List, Optional

import numpy as np

from backend.config import get_ffmpeg_command


def _decode_mono_pcm(audio_path: Path | str, sample_rate: int = 16000, max_duration: float = 90.0) -> np.ndarray:
    """Decodes an audio/video file to normalized float32 mono PCM via bundled FFmpeg."""
    p = Path(audio_path)
    if not p.is_file():
        return np.zeros(0, dtype=np.float32)

    ffmpeg = get_ffmpeg_command()
    cmd = [
        ffmpeg,
        "-v", "error",
        "-i", str(p),
        "-t", f"{max(1.0, float(max_duration)):.2f}",
        "-vn",
        "-ac", "1",
        "-ar", str(sample_rate),
        "-f", "f32le",
        "pipe:1",
    ]
    res = subprocess.run(cmd, capture_output=True, timeout=30)
    if res.returncode != 0 or not res.stdout:
        return np.zeros(0, dtype=np.float32)
    return np.frombuffer(res.stdout, dtype=np.float32)


def detect_audio_beats(
    audio_path: Path | str,
    max_duration: float = 90.0,
    sensitivity: float = 1.35,
    min_interval_sec: float = 0.35,
    max_beats: int = 80,
) -> Dict[str, Any]:
    """
    Detects musical beat hits and bass drops using FFT bass-band spectral flux.
    Returns `{bpm, beat_count, beats: [{time, strength, is_drop}]}`.
    """
    sr = 16000
    samples = _decode_mono_pcm(audio_path, sample_rate=sr, max_duration=max_duration)
    if samples.size < 2048:
        return {"bpm": 0.0, "beat_count": 0, "beats": []}

    hop = 512
    win_size = 1024
    n_frames = 1 + (samples.size - win_size) // hop
    if n_frames < 8:
        return {"bpm": 0.0, "beat_count": 0, "beats": []}

    window = np.hanning(win_size).astype(np.float32)
    # Strided frame matrix
    idx = np.arange(win_size)[None, :] + np.arange(n_frames)[:, None] * hop
    frames = samples[idx] * window[None, :]
    spec = np.abs(np.fft.rfft(frames, axis=1))

    # Emphasize bass + kick transient band (40 Hz – 250 Hz -> bins 2..16 at 16kHz/1024)
    bass_spec = spec[:, 2:17]
    full_spec = spec[:, 2:160]
    bass_flux = np.maximum(0.0, np.diff(bass_spec, axis=0, prepend=bass_spec[:1])).sum(axis=1)
    full_flux = np.maximum(0.0, np.diff(full_spec, axis=0, prepend=full_spec[:1])).sum(axis=1)
    onset_env = (0.72 * bass_flux) + (0.28 * full_flux)

    max_env = float(onset_env.max())
    if max_env <= 1e-6:
        return {"bpm": 0.0, "beat_count": 0, "beats": []}
    onset_norm = onset_env / max_env

    # Adaptive local threshold (moving average over ~0.6s window)
    half_w = max(4, int(round(0.30 * sr / hop)))
    kernel = np.ones(2 * half_w + 1, dtype=np.float32) / float(2 * half_w + 1)
    local_mean = np.convolve(onset_norm, kernel, mode="same")
    thresh = np.maximum(0.18, local_mean * float(sensitivity))

    # Peak picking with minimum spacing
    min_gap_frames = max(1, int(round(min_interval_sec * sr / hop)))
    raw_peaks: List[Dict[str, Any]] = []
    last_peak = -min_gap_frames
    for i in range(1, n_frames - 1):
        val = float(onset_norm[i])
        if val >= float(thresh[i]) and val >= float(onset_norm[i - 1]) and val >= float(onset_norm[i + 1]):
            if (i - last_peak) >= min_gap_frames:
                raw_peaks.append({
                    "frame": i,
                    "time": round((i * hop) / float(sr), 3),
                    "strength": round(min(1.0, val), 3),
                })
                last_peak = i

    # Keep strongest beats if exceeding cap
    if len(raw_peaks) > max_beats:
        raw_peaks = sorted(raw_peaks, key=lambda x: x["strength"], reverse=True)[:max_beats]
        raw_peaks.sort(key=lambda x: x["time"])

    # Classify top 30% strongest peaks as bass drops
    strengths = [p["strength"] for p in raw_peaks]
    drop_cutoff = float(np.percentile(strengths, 70)) if len(strengths) >= 4 else 0.72
    beats = [
        {
            "time": p["time"],
            "strength": p["strength"],
            "is_drop": bool(p["strength"] >= drop_cutoff),
        }
        for p in raw_peaks
    ]

    # Estimate BPM from median inter-beat interval clamped to [60, 185]
    bpm = 0.0
    if len(beats) >= 3:
        ibis = [beats[k + 1]["time"] - beats[k]["time"] for k in range(len(beats) - 1)]
        valid_ibis = [d for d in ibis if 0.25 <= d <= 1.5]
        if valid_ibis:
            med = float(np.median(valid_ibis))
            est = 60.0 / max(0.25, med)
            while est < 70.0:
                est *= 2.0
            while est > 180.0:
                est /= 2.0
            bpm = round(est, 1)

    return {
        "bpm": bpm,
        "beat_count": len(beats),
        "beats": beats,
    }


def build_audio_reactive_ffmpeg_filter(
    beats: List[Dict[str, Any]],
    width: int,
    height: int,
    intensity: float = 0.5,
    max_pulses: int = 24,
) -> str:
    """
    Compiles beat timestamps into a lightweight FFmpeg beat-pulse filter expression:
    brief micro-punch crop/scale kick + subtle vignette flash on strong bass drops.
    Returns empty string if no beats or intensity <= 0.
    """
    eff_int = max(0.0, min(1.0, float(intensity or 0.0)))
    if not beats or eff_int <= 0.01:
        return ""

    # Prioritize bass drops / strongest beats to keep FFmpeg expression compact and fast
    chosen = sorted(beats, key=lambda b: (1 if b.get("is_drop") else 0, float(b.get("strength", 0.5))), reverse=True)[:max_pulses]
    chosen.sort(key=lambda b: float(b.get("time", 0.0)))

    # Exponential decay pulse: 1 at beat time t0, decays cleanly over ~0.16s
    terms = []
    for b in chosen:
        t0 = float(b.get("time", 0.0))
        st = max(0.3, min(1.0, float(b.get("strength", 0.6))))
        terms.append(f"if(between(t,{t0:.3f},{t0 + 0.16:.3f}),{st:.2f}*(1-(t-{t0:.3f})/0.16),0)")

    if not terms:
        return ""

    pulse_expr = "+".join(terms)
    # Subtle micro-shake X/Y jitter (2–8px max) + crisp beat brightness kick via eq/crop
    max_zoom_px = max(4, int(round(min(width, height) * 0.025 * eff_int)))
    pad_w = width + max_zoom_px * 2
    pad_h = height + max_zoom_px * 2
    crop_x = f"{max_zoom_px}+trunc(sin(t*48)*{max(2, int(round(max_zoom_px * 0.65)))}*min(1,{pulse_expr}))"
    crop_y = f"{max_zoom_px}+trunc(cos(t*41)*{max(2, int(round(max_zoom_px * 0.65)))}*min(1,{pulse_expr}))"
    return (
        f"scale={pad_w}:{pad_h}:flags=fast_bilinear,"
        f"crop={width}:{height}:x='{crop_x}':y='{crop_y}'"
    )
