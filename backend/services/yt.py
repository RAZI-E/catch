import json
import os
import re
import shutil
import subprocess
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Dict, Any, Optional, List
from backend.config import get_ytdlp_command, get_ffmpeg_command, get_js_runtime_command, get_subprocess_kwargs

YOUTUBE_ID_REGEX = re.compile(r"(?:v=|\/|youtu\.be\/|embed\/|shorts\/)([a-zA-Z0-9_-]{11})")
LOCAL_ID_REGEX = re.compile(r"^(?:local://)?(local_[a-zA-Z0-9_-]{6,32})$")

def extract_video_id(url: str) -> Optional[str]:
    """Extract 11-char YouTube video ID or local_<id> identifier."""
    url = url.strip()
    local_match = LOCAL_ID_REGEX.match(url)
    if local_match:
        return local_match.group(1)
    if len(url) == 11 and re.match(r"^[a-zA-Z0-9_-]{11}$", url):
        return url
    match = YOUTUBE_ID_REGEX.search(url)
    return match.group(1) if match else None

def get_watch_url(video_id: str) -> str:
    return f"https://www.youtube.com/watch?v={video_id}"

_yt_rate_lock = threading.Lock()
_yt_last_request_ts = 0.0
_YT_MIN_INTERVAL_SEC = 2.5


def _wait_for_yt_slot() -> None:
    """Polite rate limiter spacing yt-dlp requests so bursts don't overwhelm YouTube."""
    global _yt_last_request_ts
    with _yt_rate_lock:
        now = time.monotonic()
        wait = _YT_MIN_INTERVAL_SEC - (now - _yt_last_request_ts)
        if wait > 0:
            time.sleep(wait)
        _yt_last_request_ts = time.monotonic()


def _base_ytdlp_cmd() -> List[str]:
    cmd = list(get_ytdlp_command())
    ffmpeg = get_ffmpeg_command()
    if ffmpeg:
        cmd.extend(["--ffmpeg-location", ffmpeg])
    js_runtime = get_js_runtime_command()
    if js_runtime:
        runtime_name = "deno" if "deno" in Path(js_runtime).stem.lower() else "node"
        cmd.extend(["--js-runtimes", f"{runtime_name}:{js_runtime}"])
    cmd.extend([
        "--concurrent-fragments", "4",
        "--buffer-size", "16M",
        "--sleep-requests", "1",
        "--retries", "3",
        "--fragment-retries", "3",
        "--retry-sleep", "http:exp=2:15",
    ])
    return cmd


def _run_ytdlp_with_backoff(cmd: List[str], max_attempts: int = 3) -> subprocess.CompletedProcess:
    """Runs yt-dlp with polite spacing and exponential backoff on transient failures only."""
    non_retryable = ("AGE_OR_PRIVATE", "UNAVAILABLE", "GEO_BLOCKED", "YOUTUBE_BLOCKED", "HTTP_403_MEDIA", "DRM")
    last_proc = None
    delay = 2.5
    for attempt in range(max_attempts):
        _wait_for_yt_slot()
        proc = subprocess.run(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            errors="replace",
            **get_subprocess_kwargs(),
        )
        if proc.returncode == 0:
            return proc
        last_proc = proc
        classified = _classify_ytdlp_error(proc.stderr or "")
        if any(tag in classified for tag in non_retryable) or attempt == max_attempts - 1:
            return proc
        time.sleep(delay)
        delay = min(delay * 2.0, 15.0)
    return last_proc  # type: ignore[return-value]

def _classify_ytdlp_error(err: str) -> str:
    err_lower = err.lower()
    if "private video" in err_lower or "sign in if you've been granted access" in err_lower:
        return "AGE_OR_PRIVATE: This video is private or age-restricted and cannot be accessed."
    if "video unavailable" in err_lower:
        return "UNAVAILABLE: This video is unavailable on YouTube."
    if "not available in your country" in err_lower or "geo" in err_lower:
        return "GEO_BLOCKED: This video is not available in your region."
    if "drm" in err_lower:
        return "DRM_PROTECTED: This video is DRM protected and cannot be downloaded."
    if "sign in" in err_lower or "bot" in err_lower or "confirm you're not a bot" in err_lower:
        return "YOUTUBE_BLOCKED: YouTube blocked this request with a bot challenge. Try again or upload a file."
    if "js runtime" in err_lower or "javascript runtime" in err_lower or "deno" in err_lower:
        return "JS_RUNTIME_MISSING: JavaScript runtime missing for yt-dlp signature extraction."
    if "403" in err_lower:
        return "HTTP_403_MEDIA: YouTube returned 403 Forbidden for this media stream."
    if "429" in err_lower or "rate limit" in err_lower:
        return "RATE_LIMITED: YouTube rate limit exceeded. Please wait a moment."
    return f"UNKNOWN: {err[-300:]}"

def resolve_youtube_api_key(override_key: Optional[str] = None) -> str:
    """Resolves official YouTube Data API v3 key from explicit override, settings.json, or YOUTUBE_API_KEY env var."""
    if override_key and str(override_key).strip():
        return str(override_key).strip()
    env_key = os.getenv("YOUTUBE_API_KEY", "").strip()
    if env_key:
        return env_key
    try:
        from backend.services.cache_manager import get_settings
        saved = str(get_settings().get("youtube_api_key") or "").strip()
        if saved:
            return saved
    except Exception:
        pass
    return ""


def _parse_iso8601_duration(iso_dur: str) -> float:
    """Converts ISO 8601 duration (e.g. PT1H2M30S) into total seconds."""
    m = re.match(r"^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$", str(iso_dur or "").strip())
    if not m:
        return 0.0
    hours = int(m.group(1) or 0)
    minutes = int(m.group(2) or 0)
    seconds = int(m.group(3) or 0)
    return float(hours * 3600 + minutes * 60 + seconds)


def fetch_metadata_via_api(video_id: str, api_key: str) -> Dict[str, Any]:
    """Fetches video metadata from YouTube's official Data API v3 (free quota, zero bot blocks)."""
    query = urllib.parse.urlencode({
        "part": "snippet,contentDetails",
        "id": video_id,
        "key": api_key,
    })
    url = f"https://www.googleapis.com/youtube/v3/videos?{query}"
    req = urllib.request.Request(url, headers={"Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            payload = json.loads(resp.read().decode("utf-8", errors="replace"))
    except urllib.error.HTTPError as e:
        body = ""
        try:
            body = e.read().decode("utf-8", errors="replace")[:300]
        except Exception:
            pass
        raise RuntimeError(f"YOUTUBE_API_ERROR: HTTP {e.code} {body}")
    except Exception as e:
        raise RuntimeError(f"YOUTUBE_API_ERROR: {e}")

    items = payload.get("items") or []
    if not items:
        raise RuntimeError("UNAVAILABLE: Video not found via YouTube Data API.")

    item = items[0]
    snippet = item.get("snippet") or {}
    details = item.get("contentDetails") or {}
    thumbs = snippet.get("thumbnails") or {}
    best_thumb = (
        (thumbs.get("maxres") or {}).get("url")
        or (thumbs.get("standard") or {}).get("url")
        or (thumbs.get("high") or {}).get("url")
        or (thumbs.get("medium") or {}).get("url")
        or f"https://i.ytimg.com/vi/{video_id}/hqdefault.jpg"
    )
    return {
        "id": video_id,
        "url": get_watch_url(video_id),
        "title": snippet.get("title") or "Untitled Video",
        "channel": snippet.get("channelTitle") or "Unknown Channel",
        "duration": _parse_iso8601_duration(details.get("duration", "")),
        "thumbnail": best_thumb,
        "description": snippet.get("description") or "",
        "metadata_source": "youtube_api_v3",
    }


def check_youtube_api_key(api_key: str) -> Dict[str, Any]:
    """Tests a YouTube Data API v3 key against a lightweight videos.list lookup."""
    key = (api_key or "").strip() or resolve_youtube_api_key()
    if not key:
        return {"valid": False, "message": "Please paste a YouTube Data API v3 key first."}
    try:
        meta = fetch_metadata_via_api("dQw4w9WgXcQ", key)
        if meta.get("id"):
            return {"valid": True, "message": "YouTube Data API v3 key verified!"}
        return {"valid": False, "message": "Unexpected response from YouTube API."}
    except Exception as e:
        return {"valid": False, "message": str(e)[:220]}


def fetch_metadata(url_or_id: str, api_key: Optional[str] = None) -> Dict[str, Any]:
    """Fetch video metadata via official YouTube Data API v3 when configured, otherwise yt-dlp."""
    video_id = extract_video_id(url_or_id)
    if not video_id:
        raise ValueError("Invalid YouTube URL or video ID.")

    yt_key = resolve_youtube_api_key(api_key)
    if yt_key:
        try:
            return fetch_metadata_via_api(video_id, yt_key)
        except RuntimeError as api_err:
            # Propagate explicit unavailable errors; fall back on quota/network hiccups only
            if str(api_err).startswith("UNAVAILABLE:"):
                raise
            print(f"[YouTubeAPI] Fallback to yt-dlp after error: {api_err}")

    watch_url = get_watch_url(video_id)
    cmd = _base_ytdlp_cmd() + [
        "--no-playlist",
        "--no-warnings",
        "--skip-download",
        "-j",
        watch_url,
    ]
    proc = _run_ytdlp_with_backoff(cmd, max_attempts=2)
    if proc.returncode != 0:
        err = proc.stderr.strip()
        classified = _classify_ytdlp_error(err)
        raise RuntimeError(classified)

    data = None
    for line in proc.stdout.strip().split("\n"):
        line = line.strip()
        if line.startswith("{") and line.endswith("}"):
            try:
                data = json.loads(line)
                break
            except Exception:
                continue

    if not data or "id" not in data:
        raise RuntimeError("Could not parse video metadata from YouTube.")

    duration = float(data.get("duration") or 0.0)
    return {
        "id": data["id"],
        "url": watch_url,
        "title": data.get("title", "Untitled Video"),
        "channel": data.get("channel") or data.get("uploader", "Unknown Channel"),
        "duration": duration,
        "thumbnail": data.get("thumbnail") or f"https://i.ytimg.com/vi/{data['id']}/hqdefault.jpg",
        "description": data.get("description", ""),
    }


def download_audio_stream(video_id: str, dest_dir: Path) -> Path:
    """Download pristine highest-quality audio stream of the YouTube video using yt-dlp."""
    watch_url = get_watch_url(video_id)
    output_tmpl = str(dest_dir / "source.%(ext)s")
    cmd = _base_ytdlp_cmd() + [
        "--no-playlist",
        "--no-warnings",
        "-f", "bestaudio/best",
        "-o", output_tmpl,
        watch_url,
    ]
    proc = _run_ytdlp_with_backoff(cmd, max_attempts=3)
    if proc.returncode != 0:
        err = proc.stderr.strip()
        raise RuntimeError(f"Audio download failed: {_classify_ytdlp_error(err)}")
    
    downloaded = [f for f in dest_dir.glob("source.*") if f.suffix != ".mp3"]
    if not downloaded:
        downloaded = list(dest_dir.glob("source.*"))
    if not downloaded:
        raise RuntimeError("Downloaded audio file was not found.")
    return downloaded[0]

def download_video_stream(video_id: str, dest_path: Path, force: bool = False) -> Path:
    """Download absolute highest quality 4K UHD video with original pristine audio merged to MP4."""
    if not force and dest_path.is_file() and dest_path.stat().st_size > 100_000:
        return dest_path

    temp_mp4 = dest_path.parent / f"{video_id}_temp.mp4"
    if not force and temp_mp4.is_file() and temp_mp4.stat().st_size > 100_000:
        try:
            temp_mp4.replace(dest_path)
            return dest_path
        except Exception:
            return temp_mp4

    watch_url = get_watch_url(video_id)
    dest_path.parent.mkdir(parents=True, exist_ok=True)
    temp_tmpl = str(dest_path.parent / f"{video_id}_temp.%(ext)s")

    attempts = [
        [
            "--no-playlist",
            "--no-warnings",
            "-f", "bestvideo[height<=1080]+bestaudio/best[height<=1080]/best",
            "--merge-output-format", "mp4",
            "-o", temp_tmpl,
            watch_url,
        ],
        [
            "--no-playlist",
            "--no-warnings",
            "--extractor-args", "youtube:player_client=tv,android,web",
            "-f", "bestvideo[height<=1080][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<=1080]+bestaudio/best[height<=1080]/best",
            "--merge-output-format", "mp4",
            "-o", temp_tmpl,
            watch_url,
        ],
    ]
    last_err = ""
    for extra in attempts:
        # Remove any stale partial temp files before retrying
        for stale in dest_path.parent.glob(f"{video_id}_temp.*"):
            try:
                stale.unlink()
            except Exception:
                pass
        cmd = _base_ytdlp_cmd() + extra
        proc = subprocess.run(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            errors="replace",
            **get_subprocess_kwargs(),
        )
        if proc.returncode == 0:
            break
        last_err = proc.stderr.strip()
    else:
        raise RuntimeError(f"Video download failed: {_classify_ytdlp_error(last_err)}")
    
    candidates = list(dest_path.parent.glob(f"{video_id}_temp.*"))
    mp4s = [c for c in candidates if c.suffix == ".mp4"]
    if not mp4s:
        raise RuntimeError("Merged MP4 video file not found.")
    
    try:
        mp4s[0].replace(dest_path)
        return dest_path
    except Exception:
        return mp4s[0]

def download_video_section(video_id: str, dest_path: Path, start: float, end: float) -> Path:
    """
    Download only a specific time segment with padding for fast, immediate clip cutting.
    """
    watch_url = get_watch_url(video_id)
    dest_path.parent.mkdir(parents=True, exist_ok=True)
    temp_tmpl = str(dest_path.parent / f"{dest_path.stem}_sec.%(ext)s")

    pad_start = max(0.0, start - 5.0)
    pad_end = end + 5.0

    cmd = _base_ytdlp_cmd() + [
        "--no-playlist",
        "--no-warnings",
        "-f", "bestvideo[height<=2160]+bestaudio/bestvideo+bestaudio/best",
        "--merge-output-format", "mp4",
        "--download-sections", f"*{pad_start:.2f}-{pad_end:.2f}",
        "--force-keyframes-at-cuts",
        "-o", temp_tmpl,
        watch_url,
    ]
    proc = subprocess.run(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        errors="replace",
        **get_subprocess_kwargs(),
    )
    if proc.returncode != 0:
        return download_video_stream(video_id, dest_path)

    candidates = list(dest_path.parent.glob(f"{dest_path.stem}_sec.*"))
    mp4s = [c for c in candidates if c.suffix == ".mp4"]
    if not mp4s:
        return download_video_stream(video_id, dest_path)

    try:
        mp4s[0].replace(dest_path)
        return dest_path
    except Exception:
        return mp4s[0]
