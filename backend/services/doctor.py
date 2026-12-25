import os
import sys
import shutil
import platform
import subprocess
from pathlib import Path
from typing import Dict, Any, Optional
import httpx

from backend.config import (
    DATA_DIR,
    BIN_DIR,
    GROQ_API_KEY,
    resolve_groq_api_key,
    get_ytdlp_command,
    get_ffmpeg_command,
    get_ffprobe_command,
    get_js_runtime_command,
    get_subprocess_kwargs,
)
from backend.services.cache_manager import get_total_cache_size_bytes

def _run_version_cmd(cmd: list[str]) -> Optional[str]:
    try:
        proc = subprocess.run(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            timeout=4.0,
            **get_subprocess_kwargs(),
        )
        out = (proc.stdout or proc.stderr).strip()
        # Return first line or up to 60 chars
        lines = out.split("\n")
        return lines[0].strip() if lines else out[:60]
    except Exception:
        return None

def check_groq_key(api_key: Optional[str] = None) -> Dict[str, Any]:
    key = resolve_groq_api_key(api_key)
    if not key:
        return {
            "valid": False,
            "error_type": "MISSING_KEY",
            "message": "Groq API key has not been configured yet.",
        }

    try:
        res = httpx.get(
            "https://api.groq.com/openai/v1/models",
            headers={"Authorization": f"Bearer {key}"},
            timeout=6.0,
        )
        if res.status_code == 200:
            return {
                "valid": True,
                "error_type": None,
                "message": "Groq API key verified successfully.",
            }
        elif res.status_code == 401:
            return {
                "valid": False,
                "error_type": "INVALID_KEY",
                "message": "Invalid Groq API key. Please verify your key on console.groq.com.",
            }
        elif res.status_code == 429:
            return {
                "valid": False,
                "error_type": "RATE_LIMITED",
                "message": "Groq API rate limit reached. Please wait a moment.",
            }
        else:
            return {
                "valid": False,
                "error_type": "API_ERROR",
                "message": f"Groq API returned status {res.status_code}.",
            }
    except httpx.ConnectError:
        return {
            "valid": False,
            "error_type": "NO_INTERNET",
            "message": "Could not connect to Groq. Please check your internet connection.",
        }
    except httpx.TimeoutException:
        return {
            "valid": False,
            "error_type": "TIMEOUT",
            "message": "Groq API connection timed out. Please try again.",
        }
    except Exception as e:
        return {
            "valid": False,
            "error_type": "UNKNOWN",
            "message": f"Connection check failed: {str(e)}",
        }

def run_doctor_checks(groq_key: Optional[str] = None) -> Dict[str, Any]:
    """Runs end-to-end pre-flight binary and API checks."""
    # 1. yt-dlp check
    ytdlp_cmd = get_ytdlp_command()
    ytdlp_ver = _run_version_cmd(ytdlp_cmd + ["--version"])
    ytdlp_ok = bool(ytdlp_ver)

    # 2. ffmpeg check
    ffmpeg_bin = get_ffmpeg_command()
    ffmpeg_ver = _run_version_cmd([ffmpeg_bin, "-version"])
    ffmpeg_ok = bool(ffmpeg_ver and "ffmpeg" in ffmpeg_ver.lower())

    # 3. ffprobe check
    ffprobe_bin = get_ffprobe_command()
    ffprobe_ver = _run_version_cmd([ffprobe_bin, "-version"])
    ffprobe_ok = bool(ffprobe_ver and "ffprobe" in ffprobe_ver.lower())

    # 4. JS runtime check (deno, quickjs, or node)
    js_bin = get_js_runtime_command()
    js_ver = None
    js_name = "none"
    if js_bin:
        js_name = Path(js_bin).stem.lower().replace(".exe", "")
        js_ver = _run_version_cmd([js_bin, "--version"]) or _run_version_cmd([js_bin, "-v"])
    js_ok = bool(js_bin and js_ver)

    # 5. Groq key check
    groq_status = check_groq_key(groq_key)

    all_binaries_ok = ytdlp_ok and ffmpeg_ok and ffprobe_ok
    status = "ok" if (all_binaries_ok and groq_status["valid"]) else (
        "missing_key" if all_binaries_ok else "binary_error"
    )

    return {
        "status": status,
        "ytdlp": {
            "ok": ytdlp_ok,
            "path": ytdlp_cmd[0],
            "version": ytdlp_ver or "not found",
        },
        "ffmpeg": {
            "ok": ffmpeg_ok,
            "path": ffmpeg_bin,
            "version": ffmpeg_ver or "not found",
        },
        "ffprobe": {
            "ok": ffprobe_ok,
            "path": ffprobe_bin,
            "version": ffprobe_ver or "not found",
        },
        "js_runtime": {
            "ok": js_ok,
            "name": js_name,
            "path": js_bin or "not found",
            "version": js_ver or "not found",
        },
        "groq": groq_status,
    }

def get_diagnostics_report() -> Dict[str, Any]:
    """Generates an anonymized diagnostic report safe for copying/sharing."""
    total, used, free = shutil.disk_usage(DATA_DIR)
    doctor = run_doctor_checks()

    return {
        "app": "Catch Desktop",
        "version": "1.0.0",
        "platform": {
            "os": platform.system(),
            "release": platform.release(),
            "arch": platform.machine(),
            "python": sys.version.split()[0],
        },
        "storage": {
            "data_dir": str(DATA_DIR),
            "free_disk_gb": round(free / (1024**3), 2),
            "total_disk_gb": round(total / (1024**3), 2),
            "cache_size_mb": round(get_total_cache_size_bytes() / (1024**2), 2),
        },
        "binaries": {
            "ytdlp": doctor["ytdlp"],
            "ffmpeg": doctor["ffmpeg"],
            "ffprobe": doctor["ffprobe"],
            "js_runtime": doctor["js_runtime"],
        },
        "groq_configured": bool(GROQ_API_KEY or os.getenv("GROQ_API_KEY")),
    }
