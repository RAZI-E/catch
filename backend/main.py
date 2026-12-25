"""
Catch Studio — Standalone Backend API (Viral Clip Finder & Batch Processor).
Zero captions code: strictly focused on multi-video ingestion, Whisper word-level
transcription, staged AI viral moment detection, library management, preview streaming,
and clean 16:9 MP4 / audio exports.
"""

import gc
import hashlib
import json
import os
import shutil
import subprocess
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import BackgroundTasks, FastAPI, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from backend.config import (
    CACHE_DIR,
    DATA_DIR,
    JOBS_DIR,
    MEDIA_DIR,
    WORK_DIR,
    get_ffmpeg_command,
    resolve_groq_api_key,
)

def resolve_youtube_api_key() -> str:
    return (os.getenv("YOUTUBE_API_KEY") or get_settings().get("youtube_api_key") or "").strip()

EXPORTS_DIR = DATA_DIR / "exports"
from backend.database.models import GenerationRecord, JobRecord, TombstoneRecord
from backend.database.session import SessionLocal, init_db
from backend.services.cache_manager import clean_cache_lru, get_settings, save_settings
from backend.services.doctor import run_doctor_checks
from backend.services.generation import (
    compute_params_hash,
    get_current_generation,
    get_or_create_job,
    save_atomic_generation,
    update_job_status,
)
from backend.services.media import (
    convert_to_speech_mp3,
    has_audio_stream,
    probe_duration,
    probe_resolution,
)
from backend.services.moments import detect_initial_moments, detect_moments_for_single_chunk
from backend.services.range_stream import range_requests_response
from backend.services.transcription import transcribe_audio_bundle
from backend.services.yt import (
    download_audio_stream,
    download_video_stream,
    extract_video_id,
    fetch_metadata,
)

app = FastAPI(title="Catch Studio API", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

ALLOWED_MEDIA_EXTS = {".mp4", ".mov", ".mkv", ".webm", ".m4v", ".avi", ".mp3", ".wav", ".m4a", ".aac", ".ogg", ".flac"}
VIDEO_EXTS = {".mp4", ".mov", ".mkv", ".webm", ".m4v", ".avi"}

# Concurrent multi-video analysis pool (default 1 for low-RAM containers like Render 512MB)
MAX_CONCURRENT_ANALYSES = int(os.getenv("CATCH_STUDIO_MAX_CONCURRENT", "1"))
_analyze_pool = ThreadPoolExecutor(max_workers=max(1, MAX_CONCURRENT_ANALYSES))

_bg_dl_in_flight: set[str] = set()
_bg_dl_lock = threading.Lock()
_export_store: Dict[str, Dict[str, Any]] = {}
_export_lock = threading.Lock()


@app.on_event("startup")
def on_startup():
    for d in (DATA_DIR, CACHE_DIR, MEDIA_DIR, WORK_DIR, JOBS_DIR, EXPORTS_DIR):
        d.mkdir(parents=True, exist_ok=True)
    init_db()


# ---------------------------------------------------------------------------
# Helpers: Jobs & Cache
# ---------------------------------------------------------------------------

def _pad_clips_context(
    clips: List[Dict[str, Any]],
    video_duration: float,
    pad_sec: float = 10.0,
) -> List[Dict[str, Any]]:
    """
    Automatically adds context before and after every generated clip (default +10s each side)
    so setups/questions and conclusions are included without needing to click a button.
    Preserves original core_start/core_end for timeline visibility.
    """
    max_dur = float(video_duration) if video_duration and video_duration > 0 else 0.0
    out: List[Dict[str, Any]] = []
    for c in clips or []:
        if not isinstance(c, dict):
            continue
        item = dict(c)
        orig_start = float(item.get("start") or 0.0)
        orig_end = float(item.get("end") or orig_start)
        if item.get("core_start") is None:
            item["core_start"] = round(orig_start, 2)
        if item.get("core_end") is None:
            item["core_end"] = round(orig_end, 2)
        new_start = max(0.0, orig_start - pad_sec)
        new_end = orig_end + pad_sec
        if max_dur > 0:
            new_end = min(max_dur, new_end)
        item["start"] = round(new_start, 2)
        item["end"] = round(max(new_start + 0.5, new_end), 2)
        item["duration"] = round(item["end"] - item["start"], 2)
        out.append(item)
    return out


def create_fresh_steps() -> List[Dict[str, Any]]:
    return [
        {"id": "download", "label": "Loading", "status": "pending"},
        {"id": "audio", "label": "Extracting audio", "status": "pending"},
        {"id": "transcribe", "label": "Transcribing", "status": "pending"},
        {"id": "moments", "label": "Finding moments", "status": "pending"},
    ]


def save_job(job: Dict[str, Any]):
    JOBS_DIR.mkdir(parents=True, exist_ok=True)
    path = JOBS_DIR / f"{job['id']}.json"
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(job, indent=2), encoding="utf-8")
    tmp.replace(path)
    if job.get("done"):
        gc.collect()


def get_job(job_id: str) -> Optional[Dict[str, Any]]:
    path = JOBS_DIR / f"{job_id}.json"
    if not path.is_file():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None


def touch_step(job: Dict[str, Any], step_id: str, status: str):
    now_ms = time.time() * 1000.0
    for s in job.get("steps", []):
        if s["id"] == step_id:
            if status == "running" and not s.get("started_at"):
                s["started_at"] = now_ms
            if status in ("done", "error", "skipped"):
                if not s.get("started_at"):
                    s["started_at"] = now_ms
                s["ended_at"] = now_ms
            s["status"] = status
            break
    save_job(job)


def get_cached_analysis(video_id: str) -> Optional[Dict[str, Any]]:
    try:
        with SessionLocal() as db:
            if (
                db.query(TombstoneRecord)
                .filter(TombstoneRecord.id == video_id, TombstoneRecord.entity_type == "video")
                .first()
            ):
                return None
    except Exception:
        pass

    current = get_current_generation(video_id)
    if current and current.get("clips"):
        return current

    legacy = CACHE_DIR / f"{video_id}.json"
    if legacy.is_file():
        try:
            data = json.loads(legacy.read_text(encoding="utf-8"))
            if data and data.get("clips"):
                return data
        except Exception:
            pass
    return None


def save_cached_analysis(video_id: str, analysis: Dict[str, Any]):
    try:
        with SessionLocal() as db:
            if (
                db.query(TombstoneRecord)
                .filter(TombstoneRecord.id == video_id, TombstoneRecord.entity_type == "video")
                .first()
            ):
                return
    except Exception:
        pass

    clips = analysis.get("clips") or []
    if clips:
        save_atomic_generation(video_id, analysis)
    try:
        CACHE_DIR.mkdir(parents=True, exist_ok=True)
        (CACHE_DIR / f"{video_id}.json").write_text(json.dumps(analysis, indent=2), encoding="utf-8")
    except Exception as e:
        print(f"[CatchStudio] Cache write warning: {e}")


def clear_video_tombstone(video_id: str):
    try:
        with SessionLocal() as db:
            deleted = (
                db.query(TombstoneRecord)
                .filter(TombstoneRecord.id == video_id, TombstoneRecord.entity_type == "video")
                .delete()
            )
            if deleted:
                db.commit()
    except Exception:
        pass


def _ensure_bg_video_download(video_id: str) -> str:
    if not video_id or video_id.startswith("local_"):
        return "skipped"
    v_dest = MEDIA_DIR / f"{video_id}.mp4"
    alt_dest = WORK_DIR / video_id / f"{video_id}.mp4"
    if (v_dest.is_file() and v_dest.stat().st_size >= 100_000) or (
        alt_dest.is_file() and alt_dest.stat().st_size >= 100_000
    ):
        return "ready"
    with _bg_dl_lock:
        if video_id in _bg_dl_in_flight:
            return "downloading"
        _bg_dl_in_flight.add(video_id)

    def _dl():
        try:
            MEDIA_DIR.mkdir(parents=True, exist_ok=True)
            download_video_stream(video_id, v_dest)
            settings = get_settings()
            if settings.get("auto_cleanup", True):
                clean_cache_lru(settings.get("cache_cap_gb", 10.0))
        except Exception as ex:
            print(f"[Background Video Download] {ex}")
        finally:
            with _bg_dl_lock:
                _bg_dl_in_flight.discard(video_id)

    threading.Thread(target=_dl, daemon=True).start()
    return "downloading"


def _ensure_local_playback_mp4(video_id: str, source_media: Path) -> Path:
    MEDIA_DIR.mkdir(parents=True, exist_ok=True)
    out_mp4 = MEDIA_DIR / f"{video_id}.mp4"
    if out_mp4.is_file() and out_mp4.stat().st_size > 10_000:
        return out_mp4
    if source_media.suffix.lower() == ".mp4":
        try:
            # Zero-copy instant hardlink on same filesystem (avoids duplicating huge MP4s)
            os.link(source_media, out_mp4)
        except Exception:
            shutil.copy2(source_media, out_mp4)
        return out_mp4
    ffmpeg = get_ffmpeg_command()
    cmd = [
        ffmpeg, "-y", "-i", str(source_media),
        "-threads", "1",
        "-c:v", "libx264", "-preset", "ultrafast", "-crf", "23", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart",
        str(out_mp4),
    ]
    res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if res.returncode == 0 and out_mp4.is_file():
        return out_mp4
    return source_media


def _find_video_file(video_id: str) -> Optional[Path]:
    candidates = [
        MEDIA_DIR / f"{video_id}.mp4",
        WORK_DIR / video_id / f"{video_id}.mp4",
    ]
    for p in candidates:
        if p.is_file() and p.stat().st_size > 10_000:
            return p
    wdir = WORK_DIR / video_id
    if wdir.is_dir():
        for f in wdir.glob("source.*"):
            if f.is_file() and f.suffix.lower() in VIDEO_EXTS:
                return f
    return None


# ---------------------------------------------------------------------------
# Analysis Pipeline (runs inside _analyze_pool for multi-video concurrency)
# ---------------------------------------------------------------------------

def run_analysis_pipeline(
    job_id: str,
    url: str,
    force: bool,
    api_key: str,
    audience_niche: Optional[str] = None,
):
    job = get_job(job_id) or {
        "id": job_id,
        "video_id": "",
        "status": "running",
        "done": False,
        "steps": create_fresh_steps(),
        "analysis": None,
        "error": None,
    }
    video_id = job.get("video_id") or extract_video_id(url) or ""
    if not video_id:
        job["done"] = True
        job["status"] = "failed"
        job["error"] = "Invalid video URL or ID."
        save_job(job)
        return

    job["video_id"] = video_id
    work_dir = WORK_DIR / video_id
    work_dir.mkdir(parents=True, exist_ok=True)

    def _is_cancelled() -> bool:
        cur_job = get_job(job_id)
        if not cur_job or cur_job.get("status") in ("failed", "cancelled"):
            return True
        try:
            with SessionLocal() as db:
                if (
                    db.query(TombstoneRecord)
                    .filter(TombstoneRecord.id == video_id, TombstoneRecord.entity_type == "video")
                    .first()
                ):
                    return True
        except Exception:
            pass
        return False

    try:
        is_local = video_id.startswith("local_")
        touch_step(job, "download", "running")
        update_job_status(job_id, status="running", current_step="download", progress=0.1)

        existing_cached = get_cached_analysis(video_id)
        reuse_tx = bool(
            force
            and existing_cached
            and existing_cached.get("segments")
            and len(existing_cached["segments"]) > 0
            and existing_cached.get("meta")
        )
        speech_mp3 = work_dir / "speech.mp3"
        transcript_words: List[Dict[str, Any]] = []
        segments: List[Dict[str, Any]] = []

        if reuse_tx:
            meta = existing_cached["meta"]
            transcript_words = existing_cached.get("words") or []
            segments = existing_cached.get("segments") or []
            job["meta"] = meta
            save_job(job)
            touch_step(job, "download", "skipped")
            touch_step(job, "audio", "skipped")
            touch_step(job, "transcribe", "skipped")
            update_job_status(job_id, status="running", current_step="moments", progress=0.75)
        elif is_local:
            meta_file = CACHE_DIR / f"{video_id}.meta.json"
            meta = None
            if meta_file.is_file():
                try:
                    meta = json.loads(meta_file.read_text(encoding="utf-8")).get("meta")
                except Exception:
                    meta = None
            source_media = _find_video_file(video_id)
            if not source_media:
                source_candidates = [f for f in work_dir.glob("source.*") if f.is_file()]
                local_mp4 = MEDIA_DIR / f"{video_id}.mp4"
                source_media = source_candidates[0] if source_candidates else (local_mp4 if local_mp4.is_file() else None)
            if not source_media:
                raise RuntimeError("Local uploaded media file could not be found.")

            # For MP4s, instant hardlink; for non-MP4s, transcode playback copy in parallel
            # so audio extraction -> Whisper -> clip finding starts IMMEDIATELY with zero wait!
            if source_media.suffix.lower() == ".mp4":
                playback_media = _ensure_local_playback_mp4(video_id, source_media)
            elif source_media.suffix.lower() in VIDEO_EXTS:
                threading.Thread(
                    target=_ensure_local_playback_mp4,
                    args=(video_id, source_media),
                    daemon=True,
                ).start()
                playback_media = source_media
            else:
                playback_media = source_media
            dur = probe_duration(source_media)
            if not meta:
                meta = {
                    "id": video_id,
                    "url": f"local://{video_id}",
                    "title": source_media.stem if source_media.stem != "source" else video_id,
                    "channel": "Local file",
                    "duration": dur,
                    "thumbnail": f"/api/thumb?video={video_id}&t=2",
                }
            elif not meta.get("duration") and dur > 0:
                meta["duration"] = dur
            job["meta"] = meta
            save_job(job)
            source_audio = source_media
            touch_step(job, "download", "done")
            update_job_status(job_id, status="running", current_step="audio", progress=0.25)
        else:
            meta = fetch_metadata(url)
            job["meta"] = meta
            save_job(job)
            try:
                CACHE_DIR.mkdir(parents=True, exist_ok=True)
                (CACHE_DIR / f"{video_id}.meta.json").write_text(
                    json.dumps({"meta": meta, "cached_at": time.time()}, indent=2),
                    encoding="utf-8",
                )
            except Exception:
                pass

            if not force:
                cached = get_cached_analysis(video_id)
                if cached and cached.get("clips"):
                    _ensure_bg_video_download(video_id)
                    for s in job["steps"]:
                        touch_step(job, s["id"], "done" if s["id"] == "download" else "skipped")
                    job["analysis"] = cached
                    job["status"] = "succeeded"
                    job["done"] = True
                    update_job_status(job_id, status="succeeded", progress=1.0)
                    save_job(job)
                    return

            source_audio = download_audio_stream(video_id, work_dir)
            touch_step(job, "download", "done")
            update_job_status(job_id, status="running", current_step="audio", progress=0.25)
            _ensure_bg_video_download(video_id)

        if not reuse_tx:
            touch_step(job, "audio", "running")
            convert_to_speech_mp3(source_audio, speech_mp3)
            touch_step(job, "audio", "done")
            update_job_status(job_id, status="running", current_step="transcribe", progress=0.5)

            touch_step(job, "transcribe", "running")
            tx_bundle = transcribe_audio_bundle(speech_mp3, api_key, work_dir)
            transcript_words = tx_bundle.get("words") or []
            segments = tx_bundle.get("segments") or []
            touch_step(job, "transcribe", "done")
            update_job_status(job_id, status="running", current_step="moments", progress=0.75)

        touch_step(job, "moments", "running")
        duration = meta.get("duration") or (segments[-1]["end"] if segments else 0)
        initial_res = detect_initial_moments(
            segments=segments,
            duration=duration,
            api_key=api_key,
            initial_max_sec=1500.0,
            audio_path=speech_mp3 if speech_mp3.is_file() else None,
            video_id=video_id,
            job_id=job_id,
            audience_niche=audience_niche,
            video_title=meta.get("title"),
            video_description=meta.get("description"),
        )
        initial_clips = _pad_clips_context(initial_res["clips"], duration, 10.0)
        remaining_chunks = initial_res["remaining_chunks"]
        touch_step(job, "moments", "done")

        is_complete = len(remaining_chunks) == 0
        final_analysis = {
            "meta": meta,
            "clips": initial_clips,
            "hook_bank": initial_res.get("hook_bank") or [],
            "audience_niche": initial_res.get("audience_niche") or audience_niche,
            "words": transcript_words,
            "segments": segments,
            "cached_at": time.time(),
            "engine": "staged_v2",
            "scan_status": {
                "complete": is_complete,
                "scanned_duration": round(initial_res["scanned_duration"], 1),
                "total_duration": round(duration, 1),
                "chunks_done": initial_res["chunks_done"],
                "total_chunks": initial_res["total_chunks"],
            },
        }

        if _is_cancelled():
            job["status"] = "cancelled"
            job["done"] = True
            job["error"] = "Job was cancelled or video was removed."
            update_job_status(job_id, status="cancelled", error=job["error"])
            save_job(job)
            return

        if initial_clips:
            ok, gen_id, err_msg = save_atomic_generation(
                video_id=video_id,
                analysis_payload=final_analysis,
                model="openai/gpt-oss-120b",
                params_hash=job.get("params_hash"),
            )
            if ok:
                job["generation_id"] = gen_id
            else:
                print(f"[CatchStudio] Atomic commit warning: {err_msg}")
                save_cached_analysis(video_id, final_analysis)
        else:
            save_cached_analysis(video_id, final_analysis)

        job["analysis"] = final_analysis
        job["status"] = "succeeded"
        job["done"] = True
        job["background_scanning"] = not is_complete
        update_job_status(job_id, status="succeeded", progress=1.0)
        save_job(job)

        if not is_complete:
            def _bg_scan():
                if _is_cancelled():
                    return
                try:
                    merged_clips = list(initial_clips)
                    done_chunks = int(initial_res.get("chunks_done") or 0)
                    total_c = int(initial_res.get("total_chunks") or len(remaining_chunks) + done_chunks)
                    for ch in remaining_chunks:
                        if _is_cancelled():
                            return
                        new_clips = detect_moments_for_single_chunk(
                            chunk_info=ch,
                            sentences=initial_res.get("sentences") or [],
                            duration=duration,
                            client=initial_res["client"],
                            active_models=initial_res["active_models"],
                            model_contexts=initial_res["model_contexts"],
                            audio_features=initial_res.get("audio_features"),
                            api_key=api_key,
                            video_id=video_id,
                            job_id=job_id,
                            audience_niche=final_analysis["audience_niche"],
                            video_title=meta.get("title"),
                            video_description=meta.get("description"),
                        )
                        if new_clips:
                            merged_clips.extend(_pad_clips_context(new_clips, duration, 10.0))
                        done_chunks += 1
                    final_analysis["clips"] = merged_clips
                    final_analysis["scan_status"] = {
                        "complete": True,
                        "scanned_duration": round(duration, 1),
                        "total_duration": round(duration, 1),
                        "chunks_done": total_c,
                        "total_chunks": total_c,
                    }
                    save_cached_analysis(video_id, final_analysis)
                    cur = get_job(job_id) or job
                    cur["analysis"] = final_analysis
                    cur["background_scanning"] = False
                    save_job(cur)
                except Exception as ex:
                    print(f"[CatchStudio BG Scan] {ex}")

            threading.Thread(target=_bg_scan, daemon=True).start()

    except Exception as e:
        job["done"] = True
        job["status"] = "failed"
        job["error"] = str(e)
        update_job_status(job_id, status="failed", error=str(e))
        for step in job["steps"]:
            if step["status"] == "running":
                touch_step(job, step["id"], "error")
        save_job(job)


def _queue_analysis(video_id: str, url: str, force: bool, api_key: str, audience_niche: Optional[str] = None) -> Dict[str, Any]:
    clear_video_tombstone(video_id)
    params_hash = compute_params_hash(video_id)

    if not force:
        cached = get_cached_analysis(video_id)
        if cached and cached.get("clips"):
            job_id = str(uuid.uuid4())
            steps = create_fresh_steps()
            for s in steps:
                s["status"] = "done" if s["id"] == "download" else "skipped"
            job = {
                "id": job_id,
                "video_id": video_id,
                "params_hash": params_hash,
                "status": "succeeded",
                "done": True,
                "meta": cached.get("meta"),
                "steps": steps,
                "analysis": cached,
                "error": None,
            }
            save_job(job)
            return {"id": job_id, "video_id": video_id, "cached": True, "status": "succeeded"}

    job_record, is_new = get_or_create_job(video_id, params_hash)
    job_id = job_record["id"]
    if not is_new:
        return {"id": job_id, "video_id": video_id, "cached": False, "status": job_record.get("status", "running")}

    job = {
        "id": job_id,
        "video_id": video_id,
        "params_hash": params_hash,
        "status": "running",
        "done": False,
        "meta": None,
        "steps": create_fresh_steps(),
        "analysis": None,
        "error": None,
    }
    save_job(job)
    _analyze_pool.submit(run_analysis_pipeline, job_id, url, force, api_key, audience_niche)
    return {"id": job_id, "video_id": video_id, "cached": False, "status": "queued"}


# ---------------------------------------------------------------------------
# API Routes
# ---------------------------------------------------------------------------

class AnalyzeRequest(BaseModel):
    url: str
    force: bool = False
    groq_key: Optional[str] = None
    audience_niche: Optional[str] = None


class BatchAnalyzeRequest(BaseModel):
    urls: List[str] = Field(min_length=1)
    force: bool = False
    groq_key: Optional[str] = None
    audience_niche: Optional[str] = None


class DownloadRequest(BaseModel):
    video: Optional[str] = None
    videoId: Optional[str] = None
    start: float = Field(ge=0.0)
    end: float = Field(gt=0.0)
    title: Optional[str] = None
    format: str = "clip"
    kind: str = "clip"
    loudnorm: bool = False
    resolution: str = "source"
    edit_segments: Optional[List[Dict[str, Any]]] = None
    editSegments: Optional[List[Dict[str, Any]]] = None


class DeleteRecentRequest(BaseModel):
    video_id: str


@app.get("/api/health")
def health():
    ffmpeg_ok = bool(shutil.which("ffmpeg") or Path(get_ffmpeg_command()).is_file())
    ffprobe_ok = bool(shutil.which("ffprobe"))
    ytdlp_ok = bool(shutil.which("yt-dlp"))
    has_key = bool(resolve_groq_api_key(None))
    has_google = bool(os.getenv("GOOGLE_CLIENT_ID", "").strip() and os.getenv("GOOGLE_CLIENT_SECRET", "").strip())
    has_paddle = bool(
        os.getenv("PADDLE_API_KEY", "").strip()
        and os.getenv("PADDLE_PRICE_PRO_MONTHLY", "").strip()
        and os.getenv("PADDLE_PRICE_STUDIO_MONTHLY", "").strip()
    )
    groq_var_names = sorted(k for k in os.environ.keys() if "GROQ" in k.upper() or "GROK" in k.upper())
    return {
        "status": "ready" if ffmpeg_ok else "degraded",
        "ready": True,
        "product": "catch-studio",
        "build": "v2_groq_diag",
        "max_concurrent_jobs": MAX_CONCURRENT_ANALYSES,
        "database": True,
        "binaries": {"ffmpeg": ffmpeg_ok, "ffprobe": ffprobe_ok, "ytdlp": ytdlp_ok},
        "has_groq_key": has_key,
        "has_google_oauth": has_google,
        "has_paddle_config": has_paddle,
        "paddle_env": os.getenv("PADDLE_ENV", "sandbox").strip().lower(),
        "groq_env_names": groq_var_names,
    }


# ---------------------------------------------------------------------------
# Google OAuth (Stateless HMAC-signed session tokens)
# ---------------------------------------------------------------------------

def _auth_secret() -> bytes:
    raw = (
        os.getenv("AUTH_SESSION_SECRET")
        or os.getenv("GOOGLE_CLIENT_SECRET")
        or os.getenv("PADDLE_WEBHOOK_SECRET")
        or "catch-studio-dev-secret-change-me"
    )
    return raw.encode("utf-8")


def _b64url_encode(data: bytes) -> str:
    import base64
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def _b64url_decode(data: str) -> bytes:
    import base64
    pad = "=" * (-len(data) % 4)
    return base64.urlsafe_b64decode(data + pad)


def _sign_token(payload: Dict[str, Any]) -> str:
    import hmac as _hmac
    body = _b64url_encode(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    sig = _b64url_encode(_hmac.new(_auth_secret(), body.encode("ascii"), hashlib.sha256).digest())
    return f"{body}.{sig}"


def _verify_token(token: str) -> Optional[Dict[str, Any]]:
    import hmac as _hmac
    if not token or "." not in token:
        return None
    try:
        body, sig = token.split(".", 1)
        expected = _b64url_encode(_hmac.new(_auth_secret(), body.encode("ascii"), hashlib.sha256).digest())
        if not _hmac.compare_digest(expected, sig):
            return None
        payload = json.loads(_b64url_decode(body).decode("utf-8"))
        if payload.get("exp") and time.time() > float(payload["exp"]):
            return None
        return payload
    except Exception:
        return None


def _is_safe_redirect_url(url: str) -> bool:
    from urllib.parse import urlparse
    try:
        parsed = urlparse(url)
        if parsed.scheme not in ("http", "https"):
            return False
        host = (parsed.hostname or "").lower()
        allowed_hosts = {"catch.lavaithan.com", "localhost", "127.0.0.1"}
        public_app = os.getenv("PUBLIC_APP_URL", "").strip()
        if public_app:
            p_host = (urlparse(public_app).hostname or "").lower()
            if p_host:
                allowed_hosts.add(p_host)
        return host in allowed_hosts or host.endswith(".vercel.app")
    except Exception:
        return False


def _google_callback_url(request: Request) -> str:
    explicit = os.getenv("GOOGLE_OAUTH_CALLBACK_URL", "").strip()
    if explicit:
        return explicit
    return str(request.base_url).rstrip("/") + "/api/auth/google/callback"


@app.get("/api/auth/google/start")
def auth_google_start(request: Request, redirect_to: Optional[str] = Query(default=None)):
    from urllib.parse import urlencode
    from fastapi.responses import RedirectResponse

    default_target = os.getenv("PUBLIC_APP_URL", "https://catch.lavaithan.com").strip() or "https://catch.lavaithan.com"
    target = redirect_to if (redirect_to and _is_safe_redirect_url(redirect_to)) else default_target

    client_id = os.getenv("GOOGLE_CLIENT_ID", "").strip()
    client_secret = os.getenv("GOOGLE_CLIENT_SECRET", "").strip()
    if not client_id or not client_secret:
        sep = "&" if "?" in target else "?"
        return RedirectResponse(url=f"{target}{sep}auth_error=not_configured", status_code=302)

    state = _sign_token({"r": target, "n": uuid.uuid4().hex, "exp": time.time() + 600})
    params = urlencode({
        "client_id": client_id,
        "redirect_uri": _google_callback_url(request),
        "response_type": "code",
        "scope": "openid email profile",
        "state": state,
        "access_type": "online",
        "prompt": "select_account",
    })
    return RedirectResponse(url=f"https://accounts.google.com/o/oauth2/v2/auth?{params}", status_code=302)


@app.get("/api/auth/google/callback")
def auth_google_callback(
    request: Request,
    code: Optional[str] = Query(default=None),
    state: Optional[str] = Query(default=None),
    error: Optional[str] = Query(default=None),
):
    import urllib.request
    from urllib.parse import urlencode
    from fastapi.responses import RedirectResponse

    default_target = os.getenv("PUBLIC_APP_URL", "https://catch.lavaithan.com").strip() or "https://catch.lavaithan.com"
    state_payload = _verify_token(state or "")
    target = state_payload.get("r") if (state_payload and _is_safe_redirect_url(str(state_payload.get("r", "")))) else default_target
    sep = "&" if "?" in target else "?"

    if error or not code or not state_payload:
        return RedirectResponse(url=f"{target}{sep}auth_error=cancelled", status_code=302)

    client_id = os.getenv("GOOGLE_CLIENT_ID", "").strip()
    client_secret = os.getenv("GOOGLE_CLIENT_SECRET", "").strip()
    if not client_id or not client_secret:
        return RedirectResponse(url=f"{target}{sep}auth_error=not_configured", status_code=302)

    try:
        token_data = urlencode({
            "code": code,
            "client_id": client_id,
            "client_secret": client_secret,
            "redirect_uri": _google_callback_url(request),
            "grant_type": "authorization_code",
        }).encode("utf-8")
        token_req = urllib.request.Request(
            "https://oauth2.googleapis.com/token",
            data=token_data,
            headers={"Content-Type": "application/x-www-form-urlencoded"},
            method="POST",
        )
        with urllib.request.urlopen(token_req, timeout=15) as resp:
            tokens = json.loads(resp.read().decode("utf-8"))
        access_token = tokens.get("access_token")
        if not access_token:
            raise ValueError("Missing access_token")

        userinfo_req = urllib.request.Request(
            "https://openidconnect.googleapis.com/v1/userinfo",
            headers={"Authorization": f"Bearer {access_token}"},
        )
        with urllib.request.urlopen(userinfo_req, timeout=15) as resp:
            profile = json.loads(resp.read().decode("utf-8"))

        user_payload = {
            "id": str(profile.get("sub") or ""),
            "email": str(profile.get("email") or ""),
            "name": str(profile.get("name") or profile.get("given_name") or ""),
            "picture": str(profile.get("picture") or ""),
            "exp": time.time() + 60 * 60 * 24 * 30,
        }
        session_token = _sign_token(user_payload)
        return RedirectResponse(url=f"{target}{sep}auth_token={session_token}", status_code=302)
    except Exception:
        return RedirectResponse(url=f"{target}{sep}auth_error=oauth_failed", status_code=302)


@app.get("/api/auth/me")
def auth_me(request: Request):
    auth_hdr = request.headers.get("authorization", "")
    token = ""
    if auth_hdr.lower().startswith("bearer "):
        token = auth_hdr[7:].strip()
    if not token:
        token = request.cookies.get("catch_auth_token", "").strip()
    payload = _verify_token(token)
    if not payload or not payload.get("email"):
        raise HTTPException(status_code=401, detail="Not authenticated")
    return {
        "authenticated": True,
        "user": {
            "id": payload.get("id", ""),
            "email": payload.get("email", ""),
            "name": payload.get("name", ""),
            "picture": payload.get("picture", ""),
        },
    }


@app.post("/api/auth/logout")
def auth_logout():
    resp = JSONResponse({"ok": True})
    resp.delete_cookie("catch_auth_token")
    return resp


def _get_billing_state() -> Dict[str, Any]:
    s = get_settings()
    tier = str(s.get("billing_tier") or "free").lower()
    if tier not in ("free", "pro", "studio"):
        tier = "free"
    credits_map = {"free": 90, "pro": 900, "studio": 2400}
    return {
        "tier": tier,
        "credits_remaining": int(s.get("billing_credits", credits_map[tier])),
        "clean_exports_left": 1 if tier == "free" else 999,
        "device_limit": 3 if tier == "studio" else 1,
        "subscription_status": str(s.get("billing_status") or "none"),
        "cancel_at_period_end": bool(s.get("billing_cancel_at_period_end", False)),
        "features": ["studio_full", "batch_process", "no_watermark"] if tier != "free" else ["sandbox", "timeline_cuts"],
    }


@app.get("/api/entitlements/status")
def entitlements_status():
    return _get_billing_state()


class CheckoutRequest(BaseModel):
    tier: str
    interval: str = "annual"
    email: Optional[str] = None


@app.post("/api/billing/checkout")
def create_paddle_checkout(req: CheckoutRequest):
    import urllib.request
    import urllib.error

    tier = req.tier.strip().lower()
    interval = req.interval.strip().lower()
    if tier == "free":
        return {"ok": True, "tier": "free", "checkout_url": None}
    if tier not in ("pro", "studio"):
        raise HTTPException(status_code=400, detail=f"Unsupported tier: {tier}")
    if interval not in ("monthly", "annual"):
        interval = "annual"

    price_env = f"PADDLE_PRICE_{tier.upper()}_{interval.upper()}"
    price_id = os.getenv(price_env, "").strip()
    api_key = os.getenv("PADDLE_API_KEY", "").strip()
    paddle_env = os.getenv("PADDLE_ENV", "sandbox").strip().lower()
    if not api_key:
        raise HTTPException(status_code=500, detail="PADDLE_API_KEY is missing in Catch Studio server .env.")
    if not price_id:
        raise HTTPException(status_code=500, detail=f"{price_env} is missing in Catch Studio server .env.")

    api_base = "https://sandbox-api.paddle.com" if paddle_env == "sandbox" else "https://api.paddle.com"
    payload: Dict[str, Any] = {
        "items": [{"price_id": price_id, "quantity": 1}],
        "custom_data": {"tier": tier, "interval": interval, "product": "catch_studio"},
    }
    if req.email and req.email.strip():
        payload["customer"] = {"email": req.email.strip()}

    body_bytes = json.dumps(payload).encode("utf-8")
    http_req = urllib.request.Request(
        f"{api_base}/transactions",
        data=body_bytes,
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "User-Agent": "CatchStudio/1.0",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(http_req, timeout=20) as resp:
            tx = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        err_body = e.read().decode("utf-8", errors="ignore")
        raise HTTPException(status_code=502, detail=f"Paddle checkout error ({e.code}): {err_body[:300]}")
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Could not reach Paddle: {e}")

    checkout_url = ((tx.get("data") or {}).get("checkout") or {}).get("url")
    tx_id = (tx.get("data") or {}).get("id")
    if not checkout_url:
        raise HTTPException(
            status_code=502,
            detail="Paddle created the transaction but returned no checkout URL. Set your Default Payment Link in Paddle Sandbox -> Checkout -> Checkout settings.",
        )
    # Guard against Paddle Default Payment Link accidentally pointing to the POST-only webhook URL
    # (which causes HTTP 405 {"detail":"Method Not Allowed"} when opened in a browser).
    if "/api/webhooks/paddle" in checkout_url and tx_id:
        app_base = (os.getenv("PUBLIC_APP_URL") or "https://catch.lavaithan.com").rstrip("/")
        checkout_url = f"{app_base}/pricing?_ptxn={tx_id}"
    return {"ok": True, "transaction_id": tx_id, "checkout_url": checkout_url, "price_id": price_id, "environment": paddle_env}


@app.get("/api/webhooks/paddle")
def paddle_webhook_get_redirect(_ptxn: Optional[str] = Query(default=None)):
    """Fallback redirect if a browser opens a cached Paddle link pointing to the webhook endpoint."""
    from fastapi.responses import RedirectResponse
    app_base = (os.getenv("PUBLIC_APP_URL") or "https://catch.lavaithan.com").rstrip("/")
    if _ptxn:
        return RedirectResponse(url=f"{app_base}/pricing?_ptxn={_ptxn}", status_code=302)
    return RedirectResponse(url=f"{app_base}/pricing", status_code=302)


@app.post("/api/webhooks/paddle")
async def paddle_webhook(request: Request):
    import hmac as _hmac

    raw = await request.body()
    secret = os.getenv("PADDLE_WEBHOOK_SECRET", "").strip()
    sig_hdr = request.headers.get("paddle-signature", "")
    if secret:
        parts = {}
        for item in sig_hdr.split(";"):
            if "=" in item:
                k, v = item.split("=", 1)
                parts[k.strip()] = v.strip()
        ts = parts.get("ts")
        h1 = parts.get("h1")
        if not ts or not h1:
            raise HTTPException(status_code=401, detail="Invalid Paddle-Signature header")
        expected = _hmac.new(secret.encode("utf-8"), f"{ts}:".encode("utf-8") + raw, hashlib.sha256).hexdigest()
        if not _hmac.compare_digest(expected, h1):
            raise HTTPException(status_code=401, detail="Invalid Paddle webhook signature")

    payload = json.loads(raw.decode("utf-8"))
    event_type = str(payload.get("event_type") or "")
    data = payload.get("data") or {}
    custom = data.get("custom_data") or {}
    tier = str(custom.get("tier") or "").strip().lower()
    s = dict(get_settings())
    if event_type in ("subscription.activated", "subscription.created", "transaction.completed"):
        new_tier = tier if tier in ("pro", "studio") else "pro"
        s["billing_tier"] = new_tier
        s["billing_credits"] = 900 if new_tier == "pro" else 2400
        s["billing_status"] = "active"
        s["billing_cancel_at_period_end"] = False
        save_settings(s)
    elif event_type == "subscription.updated":
        if tier in ("free", "pro", "studio"):
            s["billing_tier"] = tier
            s["billing_credits"] = {"free": 90, "pro": 900, "studio": 2400}[tier]
        sched = data.get("scheduled_change")
        if isinstance(sched, dict) and sched.get("action") == "cancel":
            s["billing_cancel_at_period_end"] = True
        elif "scheduled_change" in data and sched is None:
            s["billing_cancel_at_period_end"] = False
        save_settings(s)
    elif event_type == "subscription.canceled":
        s["billing_tier"] = "free"
        s["billing_credits"] = 90
        s["billing_status"] = "canceled"
        s["billing_cancel_at_period_end"] = False
        save_settings(s)
    return {"ok": True, "event_type": event_type}


@app.post("/api/analyze")
def start_analyze(req: AnalyzeRequest):
    raw_url = req.url.strip()
    if raw_url.startswith("local://"):
        video_id = raw_url[len("local://"):].strip("/")
        if not video_id:
            raise HTTPException(status_code=400, detail="Invalid local video ID.")
        cached = get_cached_analysis(video_id)
        has_tx = bool(cached and (cached.get("words") or cached.get("segments")))
        if not has_tx and not _find_video_file(video_id):
            raise HTTPException(
                status_code=404,
                detail="Local uploaded media file could not be found.",
            )
        api_key = resolve_groq_api_key(req.groq_key)
        if not api_key:
            raise HTTPException(status_code=400, detail="GROQ_API_KEY is missing. Add it in Settings.")
        return _queue_analysis(video_id, f"local://{video_id}", req.force, api_key, req.audience_niche)

    video_id = extract_video_id(raw_url)
    if not video_id:
        raise HTTPException(status_code=400, detail="Invalid YouTube URL.")
    api_key = resolve_groq_api_key(req.groq_key)
    if not api_key:
        raise HTTPException(status_code=400, detail="GROQ_API_KEY is missing. Add it in Settings.")
    return _queue_analysis(video_id, raw_url, req.force, api_key, req.audience_niche)


@app.post("/api/analyze/batch")
def start_batch_analyze(req: BatchAnalyzeRequest):
    api_key = resolve_groq_api_key(req.groq_key)
    if not api_key:
        raise HTTPException(status_code=400, detail="GROQ_API_KEY is missing. Add it in Settings.")
    queued: List[Dict[str, Any]] = []
    invalid: List[str] = []
    for raw in req.urls[:50]:
        u = raw.strip()
        if not u:
            continue
        vid = extract_video_id(u)
        if not vid:
            invalid.append(u)
            continue
        queued.append(_queue_analysis(vid, u, req.force, api_key, req.audience_niche))
    return {"queued": queued, "invalid": invalid}


@app.get("/api/analyze")
def poll_analyze(job: Optional[str] = Query(default=None), video: Optional[str] = Query(default=None)):
    if job:
        data = get_job(job)
        if not data:
            raise HTTPException(status_code=404, detail="Job not found.")
        return data
    if video:
        cached = get_cached_analysis(video)
        if cached:
            return {"video_id": video, "status": "succeeded", "done": True, "analysis": cached}
        raise HTTPException(status_code=404, detail="No cached analysis for this video.")
    raise HTTPException(status_code=400, detail="Provide ?job=<id> or ?video=<id>.")


@app.post("/api/upload")
async def upload_local_video(
    request: Request,
    filename: Optional[str] = Query(default=None),
    audience_niche: Optional[str] = Query(default=None),
    groq_key: Optional[str] = Query(default=None),
):
    content_type = (request.headers.get("content-type") or "").lower()
    upload_file: Optional[UploadFile] = None
    orig_name = filename or "upload.mp4"
    custom_title: Optional[str] = None
    custom_duration: float = 0.0
    niche = audience_niche
    gkey = groq_key

    if "multipart/form-data" in content_type:
        form = await request.form()
        raw_f = form.get("file")
        if hasattr(raw_f, "filename") and hasattr(raw_f, "file"):
            upload_file = raw_f  # type: ignore[assignment]
            orig_name = raw_f.filename or orig_name  # type: ignore[attr-defined]
        if form.get("audience_niche"):
            niche = str(form.get("audience_niche"))
        if form.get("groq_key"):
            gkey = str(form.get("groq_key"))
        if form.get("title"):
            custom_title = str(form.get("title")).strip()
        if form.get("duration"):
            try:
                custom_duration = max(0.0, float(str(form.get("duration"))))
            except Exception:
                custom_duration = 0.0

    api_key = resolve_groq_api_key(gkey)
    if not api_key:
        raise HTTPException(status_code=400, detail="GROQ_API_KEY is missing. Add it in Settings.")

    orig_name = Path(orig_name).name
    ext = Path(orig_name).suffix.lower() or ".mp4"
    if ext not in ALLOWED_MEDIA_EXTS:
        raise HTTPException(status_code=400, detail=f"Unsupported file extension: {ext}")

    video_id = f"local_{hashlib.sha1(f'{orig_name}:{time.time_ns()}'.encode()).hexdigest()[:12]}"
    work_dir = WORK_DIR / video_id
    work_dir.mkdir(parents=True, exist_ok=True)
    dest = work_dir / f"source{ext}"

    if upload_file is not None:
        with open(dest, "wb") as out:
            shutil.copyfileobj(upload_file.file, out, length=512 * 1024)
        try:
            upload_file.file.close()
        except Exception:
            pass
    else:
        # Support raw application/octet-stream uploads (from older/cached clients)
        with open(dest, "wb") as out:
            async for chunk in request.stream():
                if chunk:
                    out.write(chunk)
        if not dest.is_file() or dest.stat().st_size == 0:
            raise HTTPException(status_code=400, detail="Uploaded file was empty.")

    title = custom_title or Path(orig_name).stem
    meta = {
        "id": video_id,
        "url": f"local://{video_id}",
        "title": title,
        "channel": "Local file",
        "duration": custom_duration,
        "thumbnail": f"/api/thumb?video={video_id}&t=2",
    }
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    (CACHE_DIR / f"{video_id}.meta.json").write_text(
        json.dumps({"meta": meta, "cached_at": time.time()}, indent=2),
        encoding="utf-8",
    )

    queued = _queue_analysis(video_id, f"local://{video_id}", True, api_key, niche)
    queued["meta"] = meta
    return queued


@app.get("/api/recent")
def list_recent():
    with SessionLocal() as db:
        tombstones = {
            r[0] for r in db.query(TombstoneRecord.id).filter(TombstoneRecord.entity_type == "video").all()
        }
        gens = (
            db.query(GenerationRecord)
            .filter(GenerationRecord.is_current == 1)
            .order_by(GenerationRecord.created_at.desc())
            .all()
        )
    items: List[Dict[str, Any]] = []
    seen: set[str] = set()
    for g in gens:
        if g.video_id in tombstones or g.video_id in seen:
            continue
        seen.add(g.video_id)
        try:
            payload = json.loads(g.data_json or "{}")
            meta = payload.get("meta") or {}
            clips = payload.get("clips") or []
            top_score = max((float(c.get("virality_score") or 0) for c in clips), default=0.0)
            items.append({
                "id": g.video_id,
                "title": meta.get("title") or g.video_id,
                "channel": meta.get("channel") or "",
                "duration": float(meta.get("duration") or 0),
                "thumbnail": meta.get("thumbnail") or f"/api/thumb?video={g.video_id}&t=2",
                "clip_count": len(clips),
                "top_score": round(top_score, 1),
                "cached_at": payload.get("cached_at") or time.time(),
            })
        except Exception:
            continue
    return {"items": items, "videos": items}


@app.post("/api/recent/delete")
@app.delete("/api/recent/{video_id}")
def delete_recent(video_id: Optional[str] = None, req: Optional[DeleteRecentRequest] = None):
    vid = video_id or (req.video_id if req else None)
    if not vid:
        raise HTTPException(status_code=400, detail="Missing video_id")
    with SessionLocal() as db:
        if not db.query(TombstoneRecord).filter(TombstoneRecord.id == vid).first():
            db.add(TombstoneRecord(id=vid, entity_type="video", deleted_at=datetime.now(timezone.utc)))
        db.commit()
    try:
        (CACHE_DIR / f"{vid}.json").unlink(missing_ok=True)
    except Exception:
        pass
    return {"ok": True, "deleted": vid}


@app.get("/api/video")
def stream_video(request: Request, video: str = Query(...)):
    p = _find_video_file(video)
    if not p:
        raise HTTPException(status_code=404, detail="Video file not cached locally yet.")
    return range_requests_response(request, p, content_type="video/mp4")


@app.post("/api/media/attach")
async def attach_source_video(request: Request, video_id: str = Query(...)):
    """
    Attaches the full source video on-demand strictly for MP4 clip export
    after an ultra-fast audio-only clip-finding upload.
    """
    vid = video_id.strip()
    if not vid:
        raise HTTPException(status_code=400, detail="Missing video_id.")
    content_type = (request.headers.get("content-type") or "").lower()
    upload_file: Optional[UploadFile] = None
    orig_name = "source.mp4"
    if "multipart/form-data" in content_type:
        form = await request.form()
        raw_f = form.get("file")
        if hasattr(raw_f, "filename") and hasattr(raw_f, "file"):
            upload_file = raw_f  # type: ignore[assignment]
            orig_name = raw_f.filename or orig_name  # type: ignore[attr-defined]
    ext = Path(orig_name).suffix.lower() or ".mp4"
    if ext not in VIDEO_EXTS:
        ext = ".mp4"
    work_dir = WORK_DIR / vid
    work_dir.mkdir(parents=True, exist_ok=True)
    dest = work_dir / f"source{ext}"
    if upload_file is not None:
        with open(dest, "wb") as out:
            shutil.copyfileobj(upload_file.file, out, length=512 * 1024)
        try:
            upload_file.file.close()
        except Exception:
            pass
    else:
        with open(dest, "wb") as out:
            async for chunk in request.stream():
                if chunk:
                    out.write(chunk)
    if not dest.is_file() or dest.stat().st_size == 0:
        raise HTTPException(status_code=400, detail="Attached video was empty.")
    _ensure_local_playback_mp4(vid, dest)
    return {"ok": True, "video_id": vid, "path": dest.name}


@app.api_route("/api/media/{video_id}", methods=["GET", "HEAD"])
def stream_media_by_id(request: Request, video_id: str):
    p = _find_video_file(video_id)
    if not p:
        raise HTTPException(status_code=404, detail="Video file not cached locally yet.")
    return range_requests_response(request, p, content_type="video/mp4")


@app.get("/thumb")
@app.get("/api/thumb")
def get_thumb(video: str = Query(...), t: float = Query(default=2.0)):
    p = _find_video_file(video)
    if not p:
        raise HTTPException(status_code=404, detail="Thumbnail unavailable.")
    out_dir = CACHE_DIR / "thumbs"
    out_dir.mkdir(parents=True, exist_ok=True)
    out = out_dir / f"{video}_{int(t)}.jpg"
    if not out.is_file():
        ffmpeg = get_ffmpeg_command()
        res = subprocess.run(
            [
                ffmpeg, "-y", "-ss", f"{max(0.0, t):.2f}", "-i", str(p),
                "-vframes", "1", "-vf", "scale=360:-2", "-q:v", "5", str(out),
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        if res.returncode != 0 or not out.is_file():
            raise HTTPException(status_code=404, detail="Could not extract thumbnail.")
    return FileResponse(out, media_type="image/jpeg")


def _build_export_file(req: DownloadRequest) -> Path:
    vid = (req.videoId or req.video or "").strip()
    if not vid:
        raise HTTPException(status_code=400, detail="Missing videoId.")
    src = _find_video_file(vid)
    if not src:
        raise HTTPException(status_code=404, detail="Source video file is not available locally yet.")
    EXPORTS_DIR.mkdir(parents=True, exist_ok=True)
    raw_title = (req.title or "").strip()
    if not raw_title:
        raw_title = f"clip_{int(req.start)}s_{int(req.end)}s"
    safe_title = "".join(c if c.isalnum() or c in "-_ " else "" for c in raw_title).strip()
    safe_title = "_".join(safe_title.split())[:80] or "clip"

    is_audio = (req.format == "clip_audio" or req.kind == "clip_audio")
    res_key = (req.resolution or "source").strip().lower()
    res_map = {
        "1080p": ("scale=-2:1080:flags=lanczos", "18", "1080p"),
        "2k": ("scale=-2:1440:flags=lanczos", "17", "2K"),
        "1440p": ("scale=-2:1440:flags=lanczos", "17", "2K"),
        "4k": ("scale=-2:2160:flags=lanczos", "16", "4K"),
        "2160p": ("scale=-2:2160:flags=lanczos", "16", "4K"),
    }
    vf_scale, crf, label = res_map.get(res_key, ("", "19", "source"))
    ext = "mp3" if is_audio else "mp4"
    out_path = EXPORTS_DIR / f"{safe_title}-{label}.{ext}"
    ffmpeg = get_ffmpeg_command()

    s = float(req.start)
    dur = max(0.2, float(req.end) - s)
    if is_audio:
        cmd = [ffmpeg, "-y", "-ss", f"{s:.3f}", "-i", str(src), "-t", f"{dur:.3f}", "-vn", "-c:a", "libmp3lame", "-b:a", "192k", str(out_path)]
    else:
        cmd = [ffmpeg, "-y", "-ss", f"{s:.3f}", "-i", str(src), "-t", f"{dur:.3f}"]
        if vf_scale:
            cmd += ["-vf", vf_scale]
        cmd += ["-threads", "1", "-c:v", "libx264", "-preset", "veryfast", "-crf", crf, "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k"]
        if req.loudnorm:
            cmd += ["-af", "loudnorm=I=-14:TP=-1.5:LRA=11"]
        cmd += ["-movflags", "+faststart", str(out_path)]

    res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if res.returncode != 0 or not out_path.is_file():
        detail = res.stderr.decode("utf-8", errors="ignore")[-400:] or "FFmpeg export failed"
        raise HTTPException(status_code=500, detail=detail)
    return out_path


@app.post("/api/download")
def start_export(req: DownloadRequest):
    out_path = _build_export_file(req)
    media_type = "audio/mpeg" if out_path.suffix.lower() == ".mp3" else "video/mp4"
    return FileResponse(
        out_path,
        media_type=media_type,
        filename=out_path.name,
        headers={"Content-Disposition": f'attachment; filename="{out_path.name}"'},
    )


@app.get("/api/exports/{export_id}")
def get_export_status(export_id: str):
    with _export_lock:
        item = _export_store.get(export_id)
    if not item:
        raise HTTPException(status_code=404, detail="Export not found.")
    return item


@app.get("/api/exports/{export_id}/file")
def download_export_file(export_id: str):
    with _export_lock:
        item = _export_store.get(export_id)
    if not item or item.get("status") != "done":
        raise HTTPException(status_code=404, detail="Export not ready.")
    p = Path(item["path"])
    if not p.is_file():
        raise HTTPException(status_code=404, detail="Export file missing.")
    return FileResponse(p, filename=p.name)


@app.get("/api/settings")
def api_get_settings():
    s = dict(get_settings())
    s["has_groq_key"] = bool(resolve_groq_api_key(None))
    s["has_youtube_api_key"] = bool(resolve_youtube_api_key())
    return s


@app.post("/api/settings")
def api_save_settings(payload: Dict[str, Any]):
    # Never allow client settings updates to tamper with billing/entitlement state.
    safe_payload = {
        k: v for k, v in (payload or {}).items()
        if not str(k).startswith("billing_")
    }
    return save_settings(safe_payload)


@app.post("/api/cache/clear")
def api_clear_cache():
    clean_cache_lru(0.0)
    return {"ok": True}


# ---------------------------------------------------------------------------
# Static Frontend Serving (Catch Studio UI)
# ---------------------------------------------------------------------------

FRONTEND_OUT = Path(os.getenv("CATCH_FRONTEND_DIR", str(Path(__file__).resolve().parent.parent / "frontend" / "out")))
if FRONTEND_OUT.is_dir():
    app.mount("/_next", StaticFiles(directory=str(FRONTEND_OUT / "_next")), name="next_static")

    @app.get("/{full_path:path}")
    def serve_spa(full_path: str):
        if full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="API endpoint not found.")
        target = FRONTEND_OUT / full_path
        if target.is_file():
            return FileResponse(target)
        html_target = FRONTEND_OUT / f"{full_path}.html"
        if html_target.is_file():
            return FileResponse(html_target)
        idx_target = FRONTEND_OUT / full_path / "index.html"
        if idx_target.is_file():
            return FileResponse(idx_target)
        if full_path.startswith("studio/"):
            studio_html = FRONTEND_OUT / "studio.html"
            if studio_html.is_file():
                return FileResponse(studio_html)
        root_idx = FRONTEND_OUT / "index.html"
        if root_idx.is_file():
            return FileResponse(root_idx)
        raise HTTPException(status_code=404, detail="Frontend build not found.")
