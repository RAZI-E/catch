import subprocess
import re
import os
from pathlib import Path
from typing import List, Dict, Any, Optional
from backend.config import get_ffmpeg_command, get_ffprobe_command, get_fonts_dir, get_subprocess_kwargs


def probe_audio_duration_exact(file_path: Path | str) -> float:
    """Probes exact decoded audio duration via ffprobe (falling back to ffmpeg stderr)."""
    ffprobe = get_ffprobe_command()
    try:
        pr = subprocess.run(
            [
                ffprobe,
                "-v", "error",
                "-show_entries", "format=duration",
                "-of", "default=noprint_wrappers=1:nokey=1",
                str(file_path),
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            errors="replace",
            timeout=8,
            **get_subprocess_kwargs(),
        )
        raw = (pr.stdout or "").strip()
        if raw:
            val = float(raw)
            if val > 0.0:
                return val
    except Exception:
        pass
    return probe_duration(file_path)

def probe_duration(file_path: Path | str) -> float:
    """Returns media duration in seconds using ffmpeg."""
    ffmpeg = get_ffmpeg_command()
    cmd = [ffmpeg, "-hide_banner", "-i", str(file_path)]
    proc = subprocess.run(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        errors="replace",
        **get_subprocess_kwargs(),
    )
    match = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", proc.stderr)
    if not match:
        return 0.0
    h, m, s = match.groups()
    return int(h) * 3600 + int(m) * 60 + float(s)

def probe_resolution(file_path: Path | str) -> tuple[int, int]:
    """Returns (width, height) in pixels using ffmpeg."""
    ffmpeg = get_ffmpeg_command()
    cmd = [ffmpeg, "-hide_banner", "-i", str(file_path)]
    proc = subprocess.run(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        errors="replace",
        **get_subprocess_kwargs(),
    )
    match = re.search(r"Video:.*? (\d{3,5})x(\d{3,5})", proc.stderr)
    if match:
        return int(match.group(1)), int(match.group(2))
    return 1920, 1080

def has_audio_stream(file_path: Path | str) -> bool:
    """Checks whether the media file contains an audio stream."""
    ffmpeg = get_ffmpeg_command()
    cmd = [ffmpeg, "-hide_banner", "-i", str(file_path)]
    proc = subprocess.run(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        errors="replace",
        **get_subprocess_kwargs(),
    )
    return "Audio:" in proc.stderr

def convert_to_speech_mp3(source_file: Path | str, target_mp3: Path | str) -> Path:
    """Extracts/converts audio to mono, 16kHz, 64kbps CBR mp3 strictly for Whisper AI transcription."""
    ffmpeg = get_ffmpeg_command()
    target_path = Path(target_mp3)
    temp_target = target_path.with_name(f"{target_path.stem}.tmp{target_path.suffix}")

    cmd = [
        ffmpeg,
        "-y",
        "-threads", "1",
        "-i", str(source_file),
        "-vn",
        "-c:a", "libmp3lame",
        "-ac", "1",
        "-ar", "16000",
        "-b:a", "32k",
        "-write_xing", "1",
        "-id3v2_version", "3",
        str(temp_target),
    ]
    res = subprocess.run(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        errors="replace",
        **get_subprocess_kwargs(),
    )
    if res.returncode != 0:
        if temp_target.is_file():
            try:
                temp_target.unlink()
            except Exception:
                pass
        raise RuntimeError(f"FFmpeg speech audio extraction failed: {res.stderr[-400:]}")
    
    # Atomic rename so readers never encounter an incomplete file
    if temp_target.is_file():
        if target_path.is_file():
            target_path.unlink()
        temp_target.rename(target_path)

    return target_path

def convert_to_master_mp3(source_file: Path | str, target_mp3: Path | str) -> Path:
    """Extracts/converts audio to broadcast 320kbps 48kHz stereo MP3 preserving original voice fidelity."""
    ffmpeg = get_ffmpeg_command()
    cmd = [
        ffmpeg,
        "-y",
        "-i", str(source_file),
        "-vn",
        "-c:a", "libmp3lame",
        "-b:a", "320k",
        "-ar", "48000",
        str(target_mp3),
    ]
    res = subprocess.run(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        errors="replace",
        **get_subprocess_kwargs(),
    )
    if res.returncode != 0:
        raise RuntimeError(f"FFmpeg master audio extraction failed: {res.stderr[-400:]}")
    return Path(target_mp3)

def split_audio_into_chunks(audio_path: Path, work_dir: Path, max_chunk_sec: int = 600, overlap_sec: int = 5) -> List[Dict[str, Any]]:
    """
    Splits audio into chunks if it exceeds ~24MB or max_chunk_sec.
    Probes actual decoded duration of each emitted chunk via ffprobe so subsequent chunk
    start offsets stay anchored without cumulative MP3 frame-padding drift.
    """
    total_duration = probe_audio_duration_exact(audio_path)
    file_size = os.path.getsize(audio_path)
    # If smaller than 24MB and duration is under 15 minutes, single chunk is fine
    if file_size < 24 * 1024 * 1024 and total_duration <= 900:
        return [{
            "path": audio_path,
            "offset": 0.0,
            "duration": round(total_duration, 4),
            "overlap_sec": 0.0,
            "index": 0,
        }]

    ffmpeg = get_ffmpeg_command()
    chunks: List[Dict[str, Any]] = []
    t = 0.0
    idx = 0

    while t < total_duration - 0.5:
        chunk_len = min(max_chunk_sec + overlap_sec, total_duration - t)
        chunk_file = work_dir / f"chunk_{idx}.mp3"
        # Put -i before -ss so MPEG frame decode timestamps are exact across chunks (no Xing seek drift)
        cmd = [
            ffmpeg,
            "-y",
            "-i", str(audio_path),
            "-ss", f"{t:.3f}",
            "-t", f"{chunk_len:.3f}",
            "-c:a", "libmp3lame",
            "-ac", "1",
            "-ar", "16000",
            "-b:a", "64k",
            str(chunk_file),
        ]
        res = subprocess.run(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            errors="replace",
            **get_subprocess_kwargs(),
        )
        if res.returncode != 0:
            raise RuntimeError(f"FFmpeg chunk split failed at {t}s: {res.stderr[-400:]}")

        probed_dur = probe_audio_duration_exact(chunk_file)
        actual_dur = probed_dur if probed_dur > 0.5 else chunk_len

        chunks.append({
            "path": chunk_file,
            "offset": round(t, 4),
            "duration": round(actual_dur, 4),
            "overlap_sec": float(overlap_sec if idx > 0 else 0.0),
            "index": idx,
        })
        if t + actual_dur >= total_duration - 0.25 or actual_dur <= float(overlap_sec) + 1.0:
            break
        # Step forward by actual probed decoded duration minus desired overlap (zero cumulative drift)
        t = t + max(1.0, actual_dur - float(overlap_sec))
        idx += 1

    return chunks

_CACHED_ENCODER = None

def _get_fast_video_encoder() -> tuple[str, list[str]]:
    """Detects available GPU hardware acceleration (QSV, NVENC, MediaFoundation, AMF) or fast multi-threaded x264."""
    global _CACHED_ENCODER
    if _CACHED_ENCODER:
        return _CACHED_ENCODER

    ffmpeg = get_ffmpeg_command()
    for enc, extra in [
        ("h264_qsv", ["-global_quality", "21"]),
        ("h264_nvenc", ["-preset", "p4", "-cq", "21"]),
        ("h264_mf", ["-b:v", "14M"]),
        ("h264_amf", ["-quality", "speed", "-rc", "cbr", "-b:v", "14M"]),
    ]:
        try:
            r = subprocess.run(
                [ffmpeg, "-f", "lavfi", "-i", "nullsrc=s=1280x720:d=0.05", "-c:v", enc, "-f", "null", "-"],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                timeout=5,
                **get_subprocess_kwargs(),
            )
            if r.returncode == 0:
                _CACHED_ENCODER = (enc, extra)
                return _CACHED_ENCODER
        except Exception:
            continue

    _CACHED_ENCODER = ("libx264", ["-preset", "veryfast", "-crf", "19", "-threads", "0"])
    return _CACHED_ENCODER

def _escape_ffmpeg_filter_path(file_path: Path | str) -> str:
    """Escapes a filesystem path for FFmpeg filter arguments (e.g. ass=...)."""
    posix = Path(file_path).resolve().as_posix()
    return posix.replace(":", "\\:").replace("'", "\\'")


def _build_ass_filter(subtitle_path: Path | str, alpha: bool = False) -> str:
    """Builds the FFmpeg libass filter string including bundled fontsdir and optional alpha=1 preservation."""
    escaped_sub = _escape_ffmpeg_filter_path(subtitle_path)
    fonts_dir = get_fonts_dir()
    base = f"ass=filename='{escaped_sub}'"
    if fonts_dir:
        escaped_fonts = _escape_ffmpeg_filter_path(fonts_dir)
        base = f"{base}:fontsdir='{escaped_fonts}'"
    if alpha:
        base = f"{base}:alpha=1"
    return base

def _build_audio_filter(
    duration: float,
    loudnorm: bool = False,
    fade_audio: bool = True,
    trim_start: Optional[float] = None,
) -> str:
    """Builds an FFmpeg audio filter chain with frame-exact atrim, zero-origin PTS, fades, and optional loudness norm."""
    filters: List[str] = []
    if trim_start is not None:
        filters.append(f"atrim=start={trim_start:.3f}:end={trim_start + duration:.3f}")
    filters.extend(["asetpts=PTS-STARTPTS", "aresample=async=1:first_pts=0"])
    if fade_audio and duration > 0.25:
        fade_out_start = max(0.05, duration - 0.04)
        filters.append(f"afade=t=in:st=0:d=0.03,afade=t=out:st={fade_out_start:.3f}:d=0.04")
    if loudnorm:
        filters.append("loudnorm=I=-14:TP=-1.5:LRA=11")
    return ",".join(filters)


def append_audio_mix_graph(
    args: List[str],
    fc_parts: List[str],
    base_audio_label: Optional[str],
    total_duration: float,
    af_post: str,
    music_path: Optional[Path | str] = None,
    music_volume_db: float = -18.0,
    music_fade_in_sec: float = 0.3,
    music_fade_out_sec: float = 0.8,
    sfx_cues: Optional[List[Dict[str, Any]]] = None,
) -> Optional[str]:
    """
    Shared pro-grade multi-track FFmpeg audio mixer:
      - Standardizes voice `[base_audio_label]` to stereo 48kHz (`aformat=sample_rates=48000:channel_layouts=stereo`).
      - Loops short background music seamlessly (`-stream_loop -1 -i`), trims to `total_duration`, applies fades,
        and auto-ducks under dialogue via `sidechaincompress=threshold=0.03:ratio=4:attack=30:release=250`.
      - Normalizes each active SFX cue loudness, clamps gain safely in [-22, -10] dB, aligns with `adelay`,
        and mixes all streams cleanly with `amix=...:dropout_transition=0:normalize=0` + final `alimiter` & `loudnorm`.
    """
    dur = max(0.5, float(total_duration))
    has_voice = bool(base_audio_label)
    has_music = bool(music_path and Path(music_path).is_file())
    music_vol = max(-22.0, min(-10.0, float(music_volume_db)))
    m_fade_in = max(0.05, min(1.5, float(music_fade_in_sec or 0.3)))
    m_fade_out_len = max(0.1, min(2.0, float(music_fade_out_sec or 0.8)))

    ROLE_SFX_DEFAULTS = {
        "impact": -8.0,
        "hook_hit": -8.0,
        "whoosh": -10.0,
        "shutter": -10.0,
        "riser": -11.0,
        "tick": -13.0,
        "typing": -14.0,
        "ambient": -20.0,
    }
    active_sfx: List[Dict[str, Any]] = []
    for raw_cue in sfx_cues or []:
        if not isinstance(raw_cue, dict) or raw_cue.get("muted"):
            continue
        p = raw_cue.get("path")
        if not p or not Path(p).is_file():
            continue
        role = str(raw_cue.get("role") or "whoosh").strip().lower()
        t_sec = max(0.0, min(max(0.05, dur - 0.10), float(raw_cue.get("time_sec", 0.0))))
        default_role_db = ROLE_SFX_DEFAULTS.get(role, -10.0)
        raw_vol = raw_cue.get("volume_db")
        target_db = max(-22.0, min(-6.0, float(raw_vol if raw_vol is not None else default_role_db)))
        mean_db = raw_cue.get("mean_volume_db")
        max_db = raw_cue.get("max_volume_db")
        # Single-stage loudness normalization: bring source toward -14 dB dialogue reference ONCE (+12 dB cap),
        # then apply role target relative to dialogue, capping only final peak <= -1.5 dBTP to avoid double attenuation.
        norm_adj = 0.0
        if isinstance(mean_db, (int, float)) and -60.0 <= float(mean_db) <= -1.0:
            norm_adj = max(-14.0, min(12.0, -14.0 - float(mean_db)))
        eff_db = target_db + norm_adj
        if isinstance(max_db, (int, float)) and float(max_db) + eff_db > -1.5:
            eff_db = -1.5 - float(max_db)
        eff_db = max(-26.0, min(8.0, eff_db))
        src_offset = max(0.0, float(raw_cue.get("source_offset_sec") or 0.0))
        cue_dur = raw_cue.get("duration_sec")
        max_dur = raw_cue.get("max_duration_sec")
        eff_dur_val: Optional[float] = None
        if isinstance(cue_dur, (int, float)) and float(cue_dur) > 0.05:
            eff_dur_val = float(cue_dur)
        if isinstance(max_dur, (int, float)) and float(max_dur) > 0.05:
            eff_dur_val = min(eff_dur_val, float(max_dur)) if eff_dur_val is not None else float(max_dur)
        active_sfx.append({
            "path": Path(p),
            "role": role,
            "time_sec": t_sec,
            "eff_db": eff_db,
            "source_offset_sec": src_offset,
            "duration_sec": eff_dur_val,
            "has_max_duration": isinstance(max_dur, (int, float)) and float(max_dur) > 0.05,
        })

    if not has_voice and not has_music and not active_sfx:
        return None

    mix_inputs: List[str] = []

    if has_voice:
        fc_parts.append(f"[{base_audio_label}]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo[voice_std]")
        if has_music:
            fc_parts.append("[voice_std]asplit=2[voice_mix][voice_sc]")
            mix_inputs.append("[voice_mix]")
        else:
            mix_inputs.append("[voice_std]")

    if has_music:
        m_in_idx = len([x for x in args if x == "-i"])
        args.extend(["-stream_loop", "-1", "-i", str(music_path)])
        m_fade_out_start = max(0.05, dur - m_fade_out_len)
        fc_parts.append(
            f"[{m_in_idx}:a]atrim=0:{dur:.3f},asetpts=PTS-STARTPTS,"
            f"aresample=48000,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,"
            f"volume={music_vol:.1f}dB,"
            f"afade=t=in:st=0:d={m_fade_in:.2f},afade=t=out:st={m_fade_out_start:.3f}:d={m_fade_out_len:.2f}[bgm_raw]"
        )
        if has_voice:
            fc_parts.append(
                "[bgm_raw][voice_sc]sidechaincompress=threshold=0.03:ratio=4:attack=30:release=250[bgm]"
            )
        else:
            fc_parts.append("[bgm_raw]anull[bgm]")
        mix_inputs.append("[bgm]")

    for idx, cue in enumerate(active_sfx):
        s_in_idx = len([x for x in args if x == "-i"])
        args.extend(["-i", str(cue["path"])])
        delay_ms = max(0, int(round(cue["time_sec"] * 1000)))
        trim_ops: List[str] = []
        c_off = float(cue.get("source_offset_sec") or 0.0)
        c_dur = cue.get("duration_sec")
        if c_off > 0.01 or c_dur is not None:
            if c_dur is not None:
                trim_ops.append(f"atrim=start={c_off:.3f}:duration={c_dur:.3f},asetpts=PTS-STARTPTS")
            else:
                trim_ops.append(f"atrim=start={c_off:.3f},asetpts=PTS-STARTPTS")
        fade_ops: List[str] = []
        if cue.get("role") == "riser":
            fade_ops.append("afade=t=in:st=0:d=0.12")
        elif cue.get("role") == "ambient":
            amb_d = c_dur or max(1.0, dur - cue["time_sec"])
            fade_ops.append(f"afade=t=in:st=0:d=0.25,afade=t=out:st={max(0.25, amb_d - 0.35):.3f}:d=0.35")
        elif cue.get("role") == "typing" or (cue.get("has_max_duration") and c_dur is not None):
            t_d = c_dur or max(0.3, dur - cue["time_sec"])
            fade_d = min(0.15, max(0.04, t_d * 0.25))
            fade_st = max(0.02, t_d - fade_d)
            fade_ops.append(f"afade=t=out:st={fade_st:.3f}:d={fade_d:.3f}")

        chain_parts = ["aresample=48000", "aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo", "asetpts=PTS-STARTPTS"]
        chain_parts.extend(trim_ops)
        chain_parts.append(f"volume={cue['eff_db']:.1f}dB")
        chain_parts.extend(fade_ops)
        chain_parts.append(f"adelay={delay_ms}:all=1,apad=whole_dur={dur:.3f},atrim=0:{dur:.3f}")
        fc_parts.append(f"[{s_in_idx}:a]{','.join(chain_parts)}[sfx_{idx}]")
        mix_inputs.append(f"[sfx_{idx}]")

    if len(mix_inputs) == 1 and not has_music and not active_sfx:
        fc_parts.append(f"{mix_inputs[0]}{af_post}[outa]")
        return "[outa]"

    # Always apply limiter + broadcast loudnorm (-14 LUFS) after multi-track music/SFX mixes
    post_chain = af_post
    if "loudnorm=" not in post_chain:
        post_chain = f"{post_chain},alimiter=limit=0.95,loudnorm=I=-14:TP=-1.5:LRA=11"
    else:
        post_chain = f"alimiter=limit=0.95,{post_chain}"

    if len(mix_inputs) == 1:
        fc_parts.append(f"{mix_inputs[0]}{post_chain}[outa]")
    else:
        fc_parts.append(
            f"{''.join(mix_inputs)}amix=inputs={len(mix_inputs)}:duration=first:dropout_transition=0:normalize=0[mixeda]"
        )
        fc_parts.append(f"[mixeda]{post_chain}[outa]")
    return "[outa]"


def _build_smooth_zoom_filter(
    in_label: str,
    out_label: str,
    zoom_beats: List[Dict[str, float]],
    target_w: int = 1280,
    target_h: int = 720,
    ease_sec: float = 0.35,
) -> str:
    """
    Builds a frame-rate-preserving, center-anchored dynamic scale + crop expression (eval=frame)
    that smoothly eases 1.0 -> peak_scale over ease_sec, holds through the beat, and eases back
    to 1.0 over ease_sec while cropping at (iw-ow)/2:(ih-oh)/2.
    """
    terms: List[str] = []
    for b in zoom_beats or []:
        s = max(0.0, float(b["start"]))
        e = max(s + ease_sec * 2.0 + 0.1, float(b["end"]))
        pk = max(1.06, min(1.22, float(b.get("peak_scale", 1.12))))
        delta = pk - 1.0
        terms.append(
            f"{delta:.4f}*clip(min((t-{s:.2f})/{ease_sec:.2f}\\,({e:.2f}-t)/{ease_sec:.2f})\\,0\\,1)"
        )
    if not terms:
        return f"[{in_label}]setsar=1[{out_label}]"

    zoom_expr = "1+" + "+".join(terms)
    return (
        f"[{in_label}]setsar=1,"
        f"scale={target_w}:{target_h}:force_original_aspect_ratio=decrease,"
        f"pad={target_w}:{target_h}:(ow-iw)/2:(oh-ih)/2:color=black,"
        f"scale=w='trunc({target_w}*({zoom_expr})/2)*2':"
        f"h='trunc({target_h}*({zoom_expr})/2)*2':eval=frame,"
        f"crop=w={target_w}:h={target_h}:x='(iw-ow)/2':y='(ih-oh)/2'[{out_label}]"
    )


def _build_zoom_punch_filter(
    in_label: str,
    out_label: str,
    zoom_ts: List[float],
    target_w: int = 1280,
    target_h: int = 720,
    zoom_scale: float = 1.12,
    hold_sec: float = 2.0,
) -> str:
    """Compatibility wrapper converting plain timestamps into smooth zoom_beats intervals."""
    beats = [
        {"start": max(0.0, float(ts)), "end": max(0.0, float(ts)) + hold_sec, "peak_scale": zoom_scale}
        for ts in (zoom_ts or [])
    ]
    return _build_smooth_zoom_filter(in_label, out_label, beats, target_w=target_w, target_h=target_h)


CARD_VIDEO_W = 950
CARD_VIDEO_H = 534
CARD_CORNER_RADIUS = 28
CARD_HEADLINE_OFFSET_Y = 24


def get_rounded_card_mask_png(
    width: int = CARD_VIDEO_W,
    height: int = CARD_VIDEO_H,
    radius: int = CARD_CORNER_RADIUS,
) -> Path:
    """Returns a cached anti-aliased grayscale PNG mask for crisp rounded-xl card corners."""
    import tempfile
    from PIL import Image, ImageDraw

    cache_path = Path(tempfile.gettempdir()) / f"catch_card_mask_{width}x{height}_r{radius}.png"
    if cache_path.is_file() and cache_path.stat().st_size > 100:
        return cache_path
    # Render at 2x and downsample with Lanczos for smooth anti-aliased rounded corners
    scale = 2
    img = Image.new("L", (width * scale, height * scale), 0)
    draw = ImageDraw.Draw(img)
    draw.rounded_rectangle(
        [0, 0, width * scale - 1, height * scale - 1],
        radius=radius * scale,
        fill=255,
    )
    img = img.resize((width, height), Image.Resampling.LANCZOS)
    img.save(cache_path, format="PNG")
    return cache_path


def resolve_broll_target_dimensions(layout: str, src_w: int = 1280, src_h: int = 720) -> tuple[int, int]:
    """Returns exact even V2 B-Roll target (width, height) matching the active frame/card viewport."""
    if layout in ("crop", "blur"):
        return 1080, 1920
    if layout == "square":
        return 1080, 1080
    if layout in ("card_white", "card_dark"):
        return CARD_VIDEO_W, CARD_VIDEO_H
    w = max(2, int(src_w) - (int(src_w) % 2))
    h = max(2, int(src_h) - (int(src_h) % 2))
    return w, h


def append_broll_compositing_graph(
    args: List[str],
    fc_parts: List[str],
    cur_v: str,
    target_w: int,
    target_h: int,
    broll_placements: Optional[List[Dict[str, Any]]],
    fps: float = 30.0,
) -> str:
    """
    Shared V2 Contextual B-Roll compositor placed strictly AFTER V1 framing and BEFORE V3 ASS captions:
      - Handles both video clips and still images seamlessly, looping short B-roll cleanly.
      - Normalizes `setsar=1`, scales with `force_original_aspect_ratio=increase`, and center-crops
        to exact even `(target_w, target_h)` so zero stretching or black bars occur in any aspect ratio.
      - Applies subtle darkening scrim (`dim_opacity`, default 0.25) so V3 captions stay razor-sharp.
      - Applies transitions (`cut`, `slide_left`, `slide_right`, `zoom_out`, `flash_cut`) and overlays
        with `enable='between(t,timeline_start,timeline_end)':eof_action=pass`.
    """
    eff_w = max(2, int(target_w) - (int(target_w) % 2))
    eff_h = max(2, int(target_h) - (int(target_h) % 2))
    out_fps = max(15.0, min(60.0, float(fps or 30.0)))
    cur_label = cur_v

    for idx, br in enumerate(broll_placements or []):
        if not isinstance(br, dict):
            continue
        raw_p = br.get("path")
        if not raw_p or not Path(raw_p).is_file():
            continue
        ts = max(0.0, float(br.get("timeline_start", 0.0)))
        te = float(br.get("timeline_end", ts))
        seg_dur = te - ts
        if seg_dur < 0.2:
            continue

        b_path = Path(raw_p)
        is_image = bool(
            br.get("media_type") == "image"
            or b_path.suffix.lower() in (".jpg", ".jpeg", ".png", ".webp")
        )
        src_start = max(0.0, float(br.get("source_start", 0.0)))
        asset_dur = float(br.get("duration_sec") or 0.0)
        transition = str(br.get("transition") or "cut").strip().lower()
        is_flat_poster = bool(
            is_image
            and isinstance(br.get("flat_poster"), dict)
            and br["flat_poster"].get("enabled")
        )
        dim_opacity = 0.0 if is_flat_poster else max(0.0, min(0.55, float(br.get("dim_opacity", 0.25))))

        in_idx = len([x for x in args if x == "-i"])
        if is_image:
            args.extend(["-loop", "1", "-framerate", f"{out_fps:.3f}", "-t", f"{seg_dur + 0.15:.3f}", "-i", str(b_path)])
            trim_filter = f"trim=duration={seg_dur + 0.05:.3f}"
        elif asset_dur > 0.2 and asset_dur >= src_start + seg_dur:
            if src_start > 0.05:
                args.extend(["-ss", f"{src_start:.3f}", "-i", str(b_path)])
            else:
                args.extend(["-i", str(b_path)])
            trim_filter = f"trim=duration={seg_dur + 0.05:.3f}"
        else:
            args.extend(["-stream_loop", "-1", "-i", str(b_path)])
            trim_filter = f"trim=start=0:duration={seg_dur + 0.05:.3f}"

        ops: List[str] = [
            trim_filter,
            f"fps={out_fps:.3f}",
            "setsar=1",
        ]
        if transition == "zoom_out":
            up_w, up_h = eff_w * 2, eff_h * 2
            frames_z = max(1.0, round(0.45 * out_fps))
            ops.extend([
                f"scale={up_w}:{up_h}:force_original_aspect_ratio=increase:force_divisible_by=2",
                f"crop={up_w}:{up_h}:(iw-ow)/2:(ih-oh)/2",
                f"zoompan=z='max(1.0,1.12-0.12*min(1,on/{frames_z:.1f}))':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s={eff_w}x{eff_h}:fps={out_fps:.3f}",
            ])
        else:
            ops.extend([
                f"scale={eff_w}:{eff_h}:force_original_aspect_ratio=increase:force_divisible_by=2",
                f"crop={eff_w}:{eff_h}:(iw-ow)/2:(ih-oh)/2",
            ])

        if dim_opacity > 0.01:
            ops.append(f"drawbox=c=black@{dim_opacity:.2f}:t=fill")
        if transition == "flash_cut":
            ops.append("drawbox=c=white@0.75:t=fill:enable='lte(t,0.12)'")

        ops.append(f"setpts=PTS-STARTPTS+{ts:.3f}/TB")

        br_lbl = f"broll_{idx}"
        out_lbl = f"v2comp_{idx}"
        fc_parts.append(f"[{in_idx}:v]{','.join(ops)}[{br_lbl}]")

        if transition == "slide_left":
            x_expr = f"'if(lt(t,{ts:.3f}+0.22),W*pow(1-(t-{ts:.3f})/0.22,2),0)'"
        elif transition == "slide_right":
            x_expr = f"'if(lt(t,{ts:.3f}+0.22),-W*pow(1-(t-{ts:.3f})/0.22,2),0)'"
        else:
            x_expr = "0"

        fc_parts.append(
            f"[{cur_label}][{br_lbl}]overlay=x={x_expr}:y=0:enable='between(t,{ts:.3f},{te:.3f})':shortest=0:eof_action=pass[{out_lbl}]"
        )
        cur_label = out_lbl

    return cur_label


def build_cut_clip_command(
    ffmpeg: str,
    source_video: Path | str,
    output_path: Path | str,
    start: float,
    end: float,
    layout: str = "native",
    audio_fallback: Optional[Path | str] = None,
    subtitle_path: Optional[Path | str] = None,
    loudnorm: bool = False,
    fade_audio: bool = True,
    crop_x_ratio: float = 0.5,
    crop_y_ratio: float = 0.5,
    video_scale: float = 1.0,
    edit_segments: Optional[List[Dict[str, Any]]] = None,
    auto_zoom_cuts: bool = False,
    zoom_cut_timestamps: Optional[List[float]] = None,
    zoom_beats: Optional[List[Dict[str, Any]]] = None,
    show_headline: bool = True,
    fg_scale: float = 1.0,
    fg_offset_x: float = 0.0,
    fg_offset_y: float = 0.0,
    auto_face_track: bool = False,
    pan_keyframes: Optional[List[Dict[str, Any]]] = None,
    music_path: Optional[Path | str] = None,
    music_volume_db: float = -18.0,
    music_fade_in_sec: float = 0.3,
    music_fade_out_sec: float = 0.8,
    sfx_cues: Optional[List[Dict[str, Any]]] = None,
    broll_placements: Optional[List[Dict[str, Any]]] = None,
    has_audio: bool = True,
    enc_name: str = "libx264",
    enc_extra: Optional[List[str]] = None,
    color_grade_vf: str = "",
) -> tuple[List[str], bool]:
    """
    Constructs the exact FFmpeg command for single-slice or multi-segment EDL cutting,
    framing templates (`native`, `crop`, `blur`, `square`, `card_white`, `card_dark`),
    blur foreground scale/offset (`fg_scale`, `fg_offset_x`, `fg_offset_y`),
    frame-exact trim/atrim PTS lock, non-overlapping 8ms afade joins, and ASS subtitle burn-in.
    Returns (cmd_args, is_fast_stream_copy).
    """
    from backend.services.captions_ass import (
        compute_edl_timeline_segments,
        map_source_timestamps_to_edl,
        map_zoom_beats_to_edl,
    )

    enc_extra_list = list(enc_extra or ["-preset", "veryfast", "-crf", "19", "-threads", "0"])
    has_subtitles = bool(subtitle_path and Path(subtitle_path).is_file())
    has_music = bool(music_path and Path(music_path).is_file())
    has_sfx = any(
        isinstance(c, dict) and not c.get("muted") and c.get("path") and Path(c["path"]).is_file()
        for c in (sfx_cues or [])
    )
    has_broll = any(
        isinstance(b, dict) and b.get("path") and Path(b["path"]).is_file()
        and float(b.get("timeline_end", 0.0)) > float(b.get("timeline_start", 0.0)) + 0.15
        for b in (broll_placements or [])
    )
    crop_bias = max(0.0, min(1.0, float(crop_x_ratio)))
    use_fallback_audio = bool(not has_audio and audio_fallback and Path(audio_fallback).is_file())

    normalized_edl = [
        {"start": float(s["start"]), "end": float(s["end"]), "role": s.get("role", "body")}
        for s in (edit_segments or [])
        if float(s.get("end", 0.0)) > float(s.get("start", 0.0)) + 0.1
    ]
    is_multi_edl = len(normalized_edl) >= 2

    if is_multi_edl:
        slices, total_duration = compute_edl_timeline_segments(start, end, normalized_edl, crossfade_sec=0.0)
    else:
        s0 = float(normalized_edl[0]["start"]) if normalized_edl else float(start)
        e0 = float(normalized_edl[0]["end"]) if normalized_edl else float(end)
        slices, total_duration = compute_edl_timeline_segments(s0, e0, None, crossfade_sec=0.0)
        start, end = s0, e0

    mapped_zoom_beats: List[Dict[str, float]] = []
    if auto_zoom_cuts:
        if zoom_beats:
            mapped_zoom_beats = map_zoom_beats_to_edl(
                zoom_beats,
                in_sec=start,
                out_sec=end,
                edit_segments=normalized_edl if is_multi_edl else None,
                crossfade_sec=0.0,
            )
        elif zoom_cut_timestamps:
            mapped_ts = map_source_timestamps_to_edl(
                zoom_cut_timestamps,
                in_sec=start,
                out_sec=end,
                edit_segments=normalized_edl if is_multi_edl else None,
                crossfade_sec=0.0,
            )
            mapped_zoom_beats = [
                {"start": ts, "end": min(total_duration, ts + 4.0), "peak_scale": 1.12}
                for ts in mapped_ts
            ]

    # ULTRA-FAST STREAM COPY PATH (only for single contiguous slice in native layout with no filters/music/sfx/broll)
    if (
        not is_multi_edl
        and layout == "native"
        and not has_subtitles
        and not loudnorm
        and not mapped_zoom_beats
        and not has_music
        and not has_sfx
        and not has_broll
        and not color_grade_vf
    ):
        duration = max(0.5, end - start)
        copy_args = [
            ffmpeg, "-y",
            "-ss", f"{start:.3f}",
            "-t", f"{duration:.3f}",
            "-i", str(source_video),
        ]
        if use_fallback_audio:
            copy_args.extend([
                "-ss", f"{start:.3f}",
                "-t", f"{duration:.3f}",
                "-i", str(audio_fallback),
                "-c:v", "copy",
                "-c:a", "aac",
                "-b:a", "320k",
                "-ar", "48000",
                "-af", "aresample=async=1:first_pts=0",
                "-map", "0:v:0",
                "-map", "1:a:0",
            ])
        else:
            copy_args.extend(["-c", "copy", "-map", "0:v:0", "-map", "0:a:0?"])
        copy_args.extend(["-movflags", "+faststart", str(output_path)])
        return copy_args, True

    vert_w, vert_h = 1080, 1920
    ass_filter = _build_ass_filter(subtitle_path) if has_subtitles else ""
    music_vol = max(-22.0, min(-10.0, float(music_volume_db)))

    eff_fg_scale = max(0.6, min(2.2, float(fg_scale)))
    off_x_px = int(round(max(-0.5, min(0.5, float(fg_offset_x))) * vert_w))
    off_y_px = int(round(max(-0.5, min(0.5, float(fg_offset_y))) * vert_h))
    fg_box_w = max(2, int(round((vert_w * eff_fg_scale) / 2.0)) * 2)
    fg_box_h = max(2, int(round((vert_h * eff_fg_scale) / 2.0)) * 2)
    blur_overlay_expr = (
        f"overlay=x=(W-w)/2{off_x_px:+d}:y=(H-h)/2{off_y_px:+d}"
        if (off_x_px != 0 or off_y_px != 0)
        else "overlay=(W-w)/2:(H-h)/2"
    )

    # LEGACY-COMPATIBLE SIMPLE RE-ENCODE PATH with hybrid fast-seek + exact trim/atrim PTS lock
    if not is_multi_edl and not mapped_zoom_beats and not has_music and not has_sfx and not has_broll and layout not in ("card_white", "card_dark"):
        duration = max(0.5, end - start)
        pre_seek = max(0.0, start - 3.0)
        fine_start = start - pre_seek
        fine_end = fine_start + duration
        af_post = _build_audio_filter(duration, loudnorm=loudnorm, fade_audio=fade_audio, trim_start=fine_start)
        args = [ffmpeg, "-y", "-ss", f"{pre_seek:.3f}", "-i", str(source_video)]
        if use_fallback_audio:
            args.extend(["-ss", f"{pre_seek:.3f}", "-i", str(audio_fallback)])

        crop_expr_v = f"clip(round((iw-ow)*{crop_bias:.4f})\\,0\\,iw-ow)"
        v_trim = f"trim=start={fine_start:.3f}:end={fine_end:.3f},setpts=PTS-STARTPTS,setsar=1"
        if layout == "crop":
            vf_chain = f"{v_trim},scale={vert_w}:{vert_h}:force_original_aspect_ratio=increase:force_divisible_by=2,crop={vert_w}:{vert_h}:'{crop_expr_v}':'(ih-oh)/2'"
            if color_grade_vf:
                vf_chain = f"{vf_chain},{color_grade_vf}"
            if ass_filter:
                vf_chain = f"{vf_chain},{ass_filter}"
            args.extend(["-vf", vf_chain, "-map", "0:v:0", "-map", "1:a:0" if use_fallback_audio else "0:a:0?"])
        elif layout == "square":
            sq_size = 1080
            vf_chain = f"{v_trim},scale={sq_size}:{sq_size}:force_original_aspect_ratio=increase:force_divisible_by=2,crop={sq_size}:{sq_size}:'{crop_expr_v}':'(ih-oh)/2'"
            if color_grade_vf:
                vf_chain = f"{vf_chain},{color_grade_vf}"
            if ass_filter:
                vf_chain = f"{vf_chain},{ass_filter}"
            args.extend(["-vf", vf_chain, "-map", "0:v:0", "-map", "1:a:0" if use_fallback_audio else "0:a:0?"])
        elif layout == "blur":
            fc = (
                f"[0:v]{v_trim},split=2[bv][fv];"
                f"[bv]scale={vert_w}:{vert_h}:force_original_aspect_ratio=increase:force_divisible_by=2,crop={vert_w}:{vert_h}:(iw-ow)/2:(ih-oh)/2,boxblur=24:2[bg];"
                f"[fv]scale={fg_box_w}:{fg_box_h}:force_original_aspect_ratio=decrease:force_divisible_by=2[fg];"
                f"[bg][fg]{blur_overlay_expr}[base]"
            )
            post_blur = ",".join(p for p in (color_grade_vf, ass_filter) if p)
            fc = f"{fc};[base]{post_blur}[outv]" if post_blur else fc.replace("[base]", "[outv]")
            args.extend(["-filter_complex", fc, "-map", "[outv]", "-map", "1:a:0" if use_fallback_audio else "0:a:0?"])
        else:
            vf_base = f"{v_trim},scale=trunc(iw/2)*2:trunc(ih/2)*2"
            if color_grade_vf:
                vf_base = f"{vf_base},{color_grade_vf}"
            vf_chain = f"{vf_base},{ass_filter}" if ass_filter else vf_base
            args.extend(["-vf", vf_chain])
            args.extend(["-map", "0:v:0", "-map", "1:a:0" if use_fallback_audio else "0:a:0?"])

        args.extend([
            "-c:v", enc_name, *enc_extra_list,
            "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "320k", "-ar", "48000",
            "-af", af_post, "-movflags", "+faststart", str(output_path),
        ])
        return args, False

    # FULL COMPOSITE FILTER_COMPLEX PATH (EDL concat, card_white/card_dark, zoom, music bed)
    af_post = _build_audio_filter(total_duration, loudnorm=loudnorm, fade_audio=fade_audio)
    args = [ffmpeg, "-y"]
    fc_parts: List[str] = []

    if is_multi_edl:
        v_concat_inputs: List[str] = []
        a_labels: List[str] = []
        for idx, sl in enumerate(slices):
            pre_seek = max(0.0, float(sl["src_start"]) - 3.0)
            fine_s = float(sl["src_start"]) - pre_seek
            dur = float(sl["duration"])
            v_in_idx = len([x for x in args if x == "-i"])
            args.extend(["-ss", f"{pre_seek:.3f}", "-i", str(source_video)])
            if use_fallback_audio:
                a_in_idx = len([x for x in args if x == "-i"])
                args.extend(["-ss", f"{pre_seek:.3f}", "-i", str(audio_fallback)])
            else:
                a_in_idx = v_in_idx

            # Frame-exact trim/atrim preserving native source aspect/resolution (never letterbox 9:16 into 16:9!)
            fc_parts.append(
                f"[{v_in_idx}:v]trim=start={fine_s:.3f}:end={fine_s + dur:.3f},setpts=PTS-STARTPTS,"
                f"scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1[v{idx}]"
            )
            v_concat_inputs.append(f"[v{idx}]")

            if has_audio or use_fallback_audio:
                fade_part = ""
                if dur > 0.08:
                    fo_s = max(0.0, dur - 0.008)
                    fade_part = f",afade=t=in:st=0:d=0.008,afade=t=out:st={fo_s:.4f}:d=0.008"
                fc_parts.append(
                    f"[{a_in_idx}:a]atrim=start={fine_s:.3f}:end={fine_s + dur:.3f},asetpts=PTS-STARTPTS,"
                    f"aresample=48000{fade_part}[a{idx}]"
                )
                a_labels.append(f"[a{idx}]")

        fc_parts.append(f"{''.join(v_concat_inputs)}concat=n={len(slices)}:v=1:a=0[basev]")
        if a_labels:
            if len(a_labels) == 1:
                fc_parts.append(f"{a_labels[0]}acopy[basea]")
            else:
                fc_parts.append(f"{''.join(a_labels)}concat=n={len(a_labels)}:v=0:a=1[basea]")
    else:
        duration = max(0.5, end - start)
        pre_seek = max(0.0, start - 3.0)
        fine_s = start - pre_seek
        args.extend(["-ss", f"{pre_seek:.3f}", "-i", str(source_video)])
        if use_fallback_audio:
            args.extend(["-ss", f"{pre_seek:.3f}", "-i", str(audio_fallback)])
            a_src = "[1:a]"
        else:
            a_src = "[0:a]"
        fc_parts.append(f"[0:v]trim=start={fine_s:.3f}:end={fine_s + duration:.3f},setpts=PTS-STARTPTS,setsar=1[basev]")
        if has_audio or use_fallback_audio:
            fc_parts.append(f"{a_src}atrim=start={fine_s:.3f}:end={fine_s + duration:.3f},asetpts=PTS-STARTPTS,aresample=48000[basea]")

    cur_v = "basev"
    if mapped_zoom_beats:
        src_res = probe_resolution(source_video) if Path(source_video).is_file() else None
        if src_res and src_res[1] > src_res[0]:
            z_w, z_h = 1080, 1920
        else:
            z_w, z_h = 1280, 720
        fc_parts.append(_build_smooth_zoom_filter(cur_v, "zoomv", mapped_zoom_beats, target_w=z_w, target_h=z_h))
        cur_v = "zoomv"

    # Framing / Layout step with strict setsar=1, even dimensions, and exact centering
    crop_expr_c = f"clip(round((iw-ow)*{crop_bias:.4f})\\,0\\,iw-ow)"
    if layout == "crop":
        fc_parts.append(f"[{cur_v}]setsar=1,scale={vert_w}:{vert_h}:force_original_aspect_ratio=increase:force_divisible_by=2,crop={vert_w}:{vert_h}:'{crop_expr_c}':'(ih-oh)/2'[framedv]")
        cur_v = "framedv"
        if has_broll:
            cur_v = append_broll_compositing_graph(args, fc_parts, cur_v, vert_w, vert_h, broll_placements, fps=30.0)
    elif layout == "square":
        fc_parts.append(f"[{cur_v}]setsar=1,scale=1080:1080:force_original_aspect_ratio=increase:force_divisible_by=2,crop=1080:1080:'{crop_expr_c}':'(ih-oh)/2'[framedv]")
        cur_v = "framedv"
        if has_broll:
            cur_v = append_broll_compositing_graph(args, fc_parts, cur_v, 1080, 1080, broll_placements, fps=30.0)
    elif layout == "blur":
        fc_parts.append(
            f"[{cur_v}]setsar=1,split=2[bv][fv];"
            f"[bv]scale={vert_w}:{vert_h}:force_original_aspect_ratio=increase:force_divisible_by=2,crop={vert_w}:{vert_h}:(iw-ow)/2:(ih-oh)/2,boxblur=24:2[bg];"
            f"[fv]scale={fg_box_w}:{fg_box_h}:force_original_aspect_ratio=decrease:force_divisible_by=2[fg];"
            f"[bg][fg]{blur_overlay_expr}[framedv]"
        )
        cur_v = "framedv"
        if has_broll:
            cur_v = append_broll_compositing_graph(args, fc_parts, cur_v, vert_w, vert_h, broll_placements, fps=30.0)
    elif layout in ("card_white", "card_dark"):
        bg_hex = "0xF8FAFC" if layout == "card_white" else "0x0B0D12"
        fc_parts.append(f"color=c={bg_hex}:s={vert_w}x{vert_h}:d={total_duration:.3f}[cardbg]")
        grade_part = f",{color_grade_vf}" if color_grade_vf else ""
        fc_parts.append(
            f"[{cur_v}]setsar=1,scale={CARD_VIDEO_W}:{CARD_VIDEO_H}:force_original_aspect_ratio=decrease:force_divisible_by=2,"
            f"pad={CARD_VIDEO_W}:{CARD_VIDEO_H}:(ow-iw)/2:(oh-ih)/2:color=black{grade_part}[card_src]"
        )
        card_ready = (
            append_broll_compositing_graph(args, fc_parts, "card_src", CARD_VIDEO_W, CARD_VIDEO_H, broll_placements, fps=30.0)
            if has_broll
            else "card_src"
        )
        mask_path = get_rounded_card_mask_png(CARD_VIDEO_W, CARD_VIDEO_H, CARD_CORNER_RADIUS)
        mask_idx = len([x for x in args if x == "-i"])
        args.extend(["-loop", "1", "-i", str(mask_path)])
        fc_parts.append(
            f"[{card_ready}]format=yuva420p[cardrgba];"
            f"[{mask_idx}:v]format=gray[cardmask];"
            f"[cardrgba][cardmask]alphamerge[cardfg]"
        )
        card_overlay_y = f"(H-h)/2+{CARD_HEADLINE_OFFSET_Y}" if show_headline else "(H-h)/2"
        fc_parts.append(f"[cardbg][cardfg]overlay=(W-w)/2:{card_overlay_y}:shortest=1[framedv]")
        cur_v = "framedv"
        color_grade_vf = ""
    else:
        src_w_n, src_h_n = probe_resolution(source_video) if Path(source_video).is_file() else (1280, 720)
        even_w, even_h = resolve_broll_target_dimensions("native", src_w=src_w_n, src_h=src_h_n)
        fc_parts.append(f"[{cur_v}]setsar=1,scale=trunc(iw/2)*2:trunc(ih/2)*2[framedv]")
        cur_v = "framedv"
        if has_broll:
            cur_v = append_broll_compositing_graph(args, fc_parts, cur_v, even_w, even_h, broll_placements, fps=30.0)

    if color_grade_vf:
        fc_parts.append(f"[{cur_v}]{color_grade_vf}[gradedv]")
        cur_v = "gradedv"

    if ass_filter:
        fc_parts.append(f"[{cur_v}]{ass_filter}[outv]")
        final_v_map = "[outv]"
    else:
        final_v_map = f"[{cur_v}]"

    # Audio + optional background music bed (looped + sidechain-ducked) & timed SFX mix
    audio_map = append_audio_mix_graph(
        args=args,
        fc_parts=fc_parts,
        base_audio_label="basea" if (has_audio or use_fallback_audio) else None,
        total_duration=total_duration,
        af_post=af_post,
        music_path=music_path,
        music_volume_db=music_volume_db,
        music_fade_in_sec=music_fade_in_sec,
        music_fade_out_sec=music_fade_out_sec,
        sfx_cues=sfx_cues,
    )

    args.extend(["-filter_complex", ";".join(fc_parts), "-map", final_v_map])
    if audio_map:
        args.extend(["-map", audio_map])

    args.extend([
        "-c:v", enc_name, *enc_extra_list,
        "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "320k", "-ar", "48000",
        "-shortest", "-movflags", "+faststart", str(output_path),
    ])
    return args, False


def cut_clip(
    source_video: Path | str,
    output_path: Path | str,
    start: float,
    end: float,
    layout: str = "native",
    audio_fallback: Optional[Path | str] = None,
    subtitle_path: Optional[Path | str] = None,
    loudnorm: bool = False,
    fade_audio: bool = True,
    crop_x_ratio: float = 0.5,
    crop_y_ratio: float = 0.5,
    video_scale: float = 1.0,
    edit_segments: Optional[List[Dict[str, Any]]] = None,
    auto_zoom_cuts: bool = False,
    zoom_cut_timestamps: Optional[List[float]] = None,
    zoom_beats: Optional[List[Dict[str, Any]]] = None,
    show_headline: bool = True,
    fg_scale: float = 1.0,
    fg_offset_x: float = 0.0,
    fg_offset_y: float = 0.0,
    auto_face_track: bool = False,
    pan_keyframes: Optional[List[Dict[str, Any]]] = None,
    music_path: Optional[Path | str] = None,
    music_volume_db: float = -18.0,
    music_fade_in_sec: float = 0.3,
    music_fade_out_sec: float = 0.8,
    sfx_cues: Optional[List[Dict[str, Any]]] = None,
    broll_placements: Optional[List[Dict[str, Any]]] = None,
    color_grade_vf: str = "",
) -> Path:
    """
    Frame-accurate single or multi-segment EDL cutting with:
    - Manual keyframe pan evaluation (overriding auto face track when non-empty)
    - Subpixel cv2.warpAffine active-speaker face-tracking & zero-flicker zoom
    - Interactive 9:16 Blur foreground scaling/offset
    - Zero-drift trim/atrim PTS lock & non-overlapping 8ms afade joins
    - GPU hardware acceleration with libx264 fallback
    """
    ffmpeg = get_ffmpeg_command()
    has_audio = has_audio_stream(source_video)
    enc_name, enc_extra = _get_fast_video_encoder()

    has_manual_kfs = bool(pan_keyframes and len(pan_keyframes) > 0)
    has_custom_scale_or_y = bool(float(video_scale) > 1.001 or abs(float(crop_y_ratio) - 0.5) > 0.005)
    # Subpixel camera-tracker + manual keyframe warp pipeline for real readable media
    # Skip redundant CPU face-track camera warp when the source already matches target aspect ratio
    # (e.g., 1080x1920 9:16 source exported in 9:16 "crop" layout has zero horizontal pan room)
    aspect_needs_pan = True
    if layout in ("crop", "square") and not has_manual_kfs and not has_custom_scale_or_y and not (auto_zoom_cuts and (zoom_beats or zoom_cut_timestamps)):
        src_dims = probe_resolution(source_video)
        if src_dims and src_dims[0] > 0 and src_dims[1] > 0:
            src_ar = src_dims[0] / float(src_dims[1])
            tgt_ar = (9.0 / 16.0) if layout == "crop" else 1.0
            if abs(src_ar - tgt_ar) / tgt_ar <= 0.03:
                aspect_needs_pan = False

    use_camera_warp = bool(
        (
            has_manual_kfs
            or has_custom_scale_or_y
            or (auto_face_track and aspect_needs_pan and layout in ("crop", "square"))
            or (auto_zoom_cuts and (zoom_beats or zoom_cut_timestamps))
        )
        and Path(source_video).is_file()
        and Path(source_video).stat().st_size > 4096
    )
    if use_camera_warp:
        try:
            from backend.services.captions_ass import (
                compute_edl_timeline_segments,
                map_source_timestamps_to_edl,
                map_zoom_beats_to_edl,
            )
            from backend.services.camera_tracker import render_camera_tracked_clip

            norm_edl = [
                {"start": float(s["start"]), "end": float(s["end"]), "role": s.get("role", "body")}
                for s in (edit_segments or [])
                if float(s.get("end", 0.0)) > float(s.get("start", 0.0)) + 0.1
            ]
            is_multi_edl = len(norm_edl) >= 2
            if is_multi_edl:
                slices, total_duration = compute_edl_timeline_segments(start, end, norm_edl, crossfade_sec=0.0)
                s0, e0 = start, end
            else:
                s0 = float(norm_edl[0]["start"]) if norm_edl else float(start)
                e0 = float(norm_edl[0]["end"]) if norm_edl else float(end)
                slices, total_duration = compute_edl_timeline_segments(s0, e0, None, crossfade_sec=0.0)

            mapped_zoom_beats: List[Dict[str, float]] = []
            if auto_zoom_cuts:
                if zoom_beats:
                    mapped_zoom_beats = map_zoom_beats_to_edl(
                        zoom_beats, in_sec=s0, out_sec=e0,
                        edit_segments=norm_edl if is_multi_edl else None, crossfade_sec=0.0,
                    )
                elif zoom_cut_timestamps:
                    mapped_ts = map_source_timestamps_to_edl(
                        zoom_cut_timestamps, in_sec=s0, out_sec=e0,
                        edit_segments=norm_edl if is_multi_edl else None, crossfade_sec=0.0,
                    )
                    mapped_zoom_beats = [
                        {"start": ts, "end": min(total_duration, ts + 4.0), "peak_scale": 1.12}
                        for ts in mapped_ts
                    ]

            has_subtitles = bool(subtitle_path and Path(subtitle_path).is_file())
            ass_filter = _build_ass_filter(subtitle_path) if has_subtitles else ""
            af_post = _build_audio_filter(total_duration, loudnorm=loudnorm, fade_audio=fade_audio)
            try:
                return render_camera_tracked_clip(
                    ffmpeg=ffmpeg,
                    source_video=source_video,
                    output_path=output_path,
                    slices=slices,
                    total_duration=total_duration,
                    layout=layout,
                    auto_face_track=auto_face_track,
                    auto_zoom_cuts=auto_zoom_cuts,
                    mapped_zoom_beats=mapped_zoom_beats,
                    crop_x_ratio=crop_x_ratio,
                    crop_y_ratio=crop_y_ratio,
                    video_scale=video_scale,
                    audio_fallback=audio_fallback,
                    has_audio=has_audio,
                    ass_filter=ass_filter,
                    af_post=af_post,
                    show_headline=show_headline,
                    fg_scale=fg_scale,
                    fg_offset_x=fg_offset_x,
                    fg_offset_y=fg_offset_y,
                    music_path=music_path,
                    music_volume_db=music_volume_db,
                    music_fade_in_sec=music_fade_in_sec,
                    music_fade_out_sec=music_fade_out_sec,
                    sfx_cues=sfx_cues,
                    pan_keyframes=pan_keyframes,
                    broll_placements=broll_placements,
                    enc_name=enc_name,
                    enc_extra=enc_extra,
                    color_grade_vf=color_grade_vf,
                )
            except Exception as cam_hw_err:
                if enc_name != "libx264":
                    return render_camera_tracked_clip(
                        ffmpeg=ffmpeg,
                        source_video=source_video,
                        output_path=output_path,
                        slices=slices,
                        total_duration=total_duration,
                        layout=layout,
                        auto_face_track=auto_face_track,
                        auto_zoom_cuts=auto_zoom_cuts,
                        mapped_zoom_beats=mapped_zoom_beats,
                        crop_x_ratio=crop_x_ratio,
                        crop_y_ratio=crop_y_ratio,
                        video_scale=video_scale,
                        audio_fallback=audio_fallback,
                        has_audio=has_audio,
                        ass_filter=ass_filter,
                        af_post=af_post,
                        show_headline=show_headline,
                        fg_scale=fg_scale,
                        fg_offset_x=fg_offset_x,
                        fg_offset_y=fg_offset_y,
                        music_path=music_path,
                        music_volume_db=music_volume_db,
                        music_fade_in_sec=music_fade_in_sec,
                        music_fade_out_sec=music_fade_out_sec,
                        sfx_cues=sfx_cues,
                        pan_keyframes=pan_keyframes,
                        broll_placements=broll_placements,
                        enc_name="libx264",
                        enc_extra=["-preset", "veryfast", "-crf", "20", "-threads", "0"],
                        color_grade_vf=color_grade_vf,
                    )
                raise cam_hw_err
        except Exception as cam_err:
            print(f"[CameraWarp] Non-fatal fallback to pure FFmpeg pipeline: {cam_err}")

    cmd_args, is_copy = build_cut_clip_command(
        ffmpeg=ffmpeg,
        source_video=source_video,
        output_path=output_path,
        start=start,
        end=end,
        layout=layout,
        audio_fallback=audio_fallback,
        subtitle_path=subtitle_path,
        loudnorm=loudnorm,
        fade_audio=fade_audio,
        crop_x_ratio=crop_x_ratio,
        edit_segments=edit_segments,
        auto_zoom_cuts=auto_zoom_cuts,
        zoom_cut_timestamps=zoom_cut_timestamps,
        zoom_beats=zoom_beats,
        show_headline=show_headline,
        fg_scale=fg_scale,
        fg_offset_x=fg_offset_x,
        fg_offset_y=fg_offset_y,
        auto_face_track=auto_face_track,
        music_path=music_path,
        music_volume_db=music_volume_db,
        music_fade_in_sec=music_fade_in_sec,
        music_fade_out_sec=music_fade_out_sec,
        sfx_cues=sfx_cues,
        broll_placements=broll_placements,
        has_audio=has_audio,
        enc_name=enc_name,
        enc_extra=enc_extra,
        color_grade_vf=color_grade_vf,
    )

    if is_copy:
        try:
            res = subprocess.run(
                cmd_args, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                text=True, errors="replace", **get_subprocess_kwargs(),
            )
            if res.returncode == 0 and Path(output_path).is_file() and Path(output_path).stat().st_size > 1000:
                return Path(output_path)
        except Exception:
            pass
        # Rebuild re-encoding command if stream copy failed on unusual streams
        cmd_args, _ = build_cut_clip_command(
            ffmpeg=ffmpeg, source_video=source_video, output_path=output_path,
            start=start, end=end, layout=layout, audio_fallback=audio_fallback,
            subtitle_path=subtitle_path, loudnorm=True, fade_audio=fade_audio,
            crop_x_ratio=crop_x_ratio, edit_segments=edit_segments,
            auto_zoom_cuts=auto_zoom_cuts, zoom_cut_timestamps=zoom_cut_timestamps,
            zoom_beats=zoom_beats, show_headline=show_headline,
            fg_scale=fg_scale, fg_offset_x=fg_offset_x, fg_offset_y=fg_offset_y,
            auto_face_track=auto_face_track,
            music_path=music_path, music_volume_db=music_volume_db,
            music_fade_in_sec=music_fade_in_sec, music_fade_out_sec=music_fade_out_sec,
            sfx_cues=sfx_cues,
            broll_placements=broll_placements,
            has_audio=has_audio, enc_name=enc_name, enc_extra=enc_extra,
            color_grade_vf=color_grade_vf,
        )

    res = subprocess.run(
        cmd_args, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        text=True, errors="replace", **get_subprocess_kwargs(),
    )
    if res.returncode != 0:
        fallback_args = list(cmd_args)
        try:
            cv_idx = fallback_args.index("-c:v")
            pix_idx = fallback_args.index("-pix_fmt")
            if pix_idx > cv_idx:
                fallback_args[cv_idx:pix_idx] = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-threads", "0"]
        except ValueError:
            pass
        res_fb = subprocess.run(
            fallback_args, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            text=True, errors="replace", **get_subprocess_kwargs(),
        )
        if res_fb.returncode != 0:
            raise RuntimeError(f"FFmpeg clip cut failed: {(res_fb.stderr or res.stderr)[-500:]}")

    return Path(output_path)

def cut_audio_clip(
    source_audio: Path | str,
    output_path: Path | str,
    start: float,
    end: float,
    loudnorm: bool = False,
) -> Path:
    """Cuts an audio segment and saves as studio master 320kbps 48kHz stereo MP3."""
    ffmpeg = get_ffmpeg_command()
    duration = max(0.5, end - start)

    args = [
        ffmpeg,
        "-y",
        "-ss", f"{start:.3f}",
        "-t", f"{duration:.3f}",
        "-i", str(source_audio),
        "-vn",
        "-c:a", "libmp3lame",
        "-b:a", "320k",
        "-ar", "48000",
    ]
    if loudnorm:
        args.extend(["-af", _build_audio_filter(duration, loudnorm=True, fade_audio=True)])
    args.append(str(output_path))

    res = subprocess.run(
        args,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        errors="replace",
        **get_subprocess_kwargs(),
    )
    if res.returncode != 0:
        raise RuntimeError(f"FFmpeg audio cut failed: {res.stderr[-400:]}")
    return Path(output_path)


def resolve_layout_canvas(
    layout: str,
    source_video: Optional[Path | str] = None,
) -> tuple[int, int]:
    """Returns exact output (width, height) matching the main exported Track V1 clip."""
    if layout in ("crop", "blur", "card_white", "card_dark"):
        return 1080, 1920
    if layout == "square":
        return 1080, 1080
    if source_video and Path(source_video).is_file() and Path(source_video).stat().st_size > 1000:
        w, h = probe_resolution(source_video)
        w = max(2, (w // 2) * 2)
        h = max(2, (h // 2) * 2)
        return w, h
    return 1920, 1080


def build_alpha_caption_command(
    ffmpeg: str,
    subtitle_path: Path | str,
    output_path: Path | str,
    width: int = 1080,
    height: int = 1920,
    fps: float = 30.0,
    duration: float = 5.0,
    alpha_format: str = "prores_4444",
) -> List[str]:
    """
    Constructs an FFmpeg command that renders ONLY an .ass subtitle file onto a
    transparent alpha canvas (`color=c=black@0.0`, `format=yuva444p10le`, `ass=...:alpha=1`)
    encoded as ProRes 4444 (.mov) or WebM VP9 Alpha (.webm) with zero audio.
    """
    w = max(2, (int(width) // 2) * 2)
    h = max(2, (int(height) // 2) * 2)
    eff_fps = max(10.0, min(120.0, float(fps or 30.0)))
    dur = max(0.2, float(duration))
    ass_filter = _build_ass_filter(subtitle_path, alpha=True)

    fc = (
        f"color=c=black@0.0:s={w}x{h}:r={eff_fps}:d={dur:.3f},"
        f"format=yuva444p10le,{ass_filter}[outv]"
    )

    cmd = [
        ffmpeg,
        "-y",
        "-filter_complex", fc,
        "-map", "[outv]",
        "-t", f"{dur:.3f}",
    ]

    fmt = str(alpha_format or "prores_4444").strip().lower()
    if fmt == "webm_vp9":
        cmd.extend([
            "-c:v", "libvpx-vp9",
            "-pix_fmt", "yuva420p",
            "-auto-alt-ref", "0",
            "-crf", "24",
            "-b:v", "0",
            "-metadata:s:v:0", "alpha_mode=1",
            "-an",
        ])
    else:
        cmd.extend([
            "-c:v", "prores_ks",
            "-profile:v", "4444",
            "-pix_fmt", "yuva444p10le",
            "-alpha_bits", "16",
            "-vendor", "apl0",
            "-an",
        ])

    cmd.append(str(output_path))
    return cmd


def export_captions_alpha_video(
    subtitle_path: Path | str,
    output_path: Path | str,
    layout: str = "crop",
    duration: float = 5.0,
    source_video: Optional[Path | str] = None,
    width: Optional[int] = None,
    height: Optional[int] = None,
    fps: Optional[float] = None,
    alpha_format: str = "prores_4444",
) -> Path:
    """
    Renders an .ass caption file onto a true transparent alpha-channel video
    (`prores_4444` .mov or `webm_vp9` .webm) matching exact resolution, FPS, and net duration.
    """
    if width is not None and height is not None:
        w, h = int(width), int(height)
    else:
        w, h = resolve_layout_canvas(layout, source_video=source_video)

    if fps is not None:
        eff_fps = float(fps)
    elif source_video and Path(source_video).is_file() and Path(source_video).stat().st_size > 1000:
        from backend.services.camera_tracker import probe_video_fps
        eff_fps = probe_video_fps(source_video)
    else:
        eff_fps = 30.0

    ffmpeg = get_ffmpeg_command()
    out_p = Path(output_path)
    out_p.parent.mkdir(parents=True, exist_ok=True)

    cmd = build_alpha_caption_command(
        ffmpeg=ffmpeg,
        subtitle_path=subtitle_path,
        output_path=out_p,
        width=w,
        height=h,
        fps=eff_fps,
        duration=duration,
        alpha_format=alpha_format,
    )
    res = subprocess.run(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        errors="replace",
        **get_subprocess_kwargs(),
    )
    if res.returncode != 0 or not out_p.is_file():
        raise RuntimeError(f"FFmpeg alpha caption export failed: {res.stderr[-500:]}")
    return out_p
