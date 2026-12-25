import os
import json
import shutil
from pathlib import Path
from typing import Dict, Any, List
from backend.config import DATA_DIR, MEDIA_DIR, WORK_DIR, CACHE_DIR, THUMBS_DIR

SETTINGS_FILE = DATA_DIR / "settings.json"

DEFAULT_SETTINGS: Dict[str, Any] = {
    "cache_cap_gb": 10.0,
    "default_export_dir": "",
    "auto_cleanup": True,
    "audience_niche": "",
    "preferred_accent_color": "",
    "preferred_glow_enabled": None,
    "preferred_glow_color": "#FFFFFF",
    "preferred_flat_poster_color": "",
}

def get_settings() -> Dict[str, Any]:
    if SETTINGS_FILE.is_file():
        try:
            with open(SETTINGS_FILE, "r", encoding="utf-8") as f:
                saved = json.load(f)
                return {**DEFAULT_SETTINGS, **saved}
        except Exception:
            pass
    return dict(DEFAULT_SETTINGS)

def save_settings(new_settings: Dict[str, Any]) -> Dict[str, Any]:
    current = get_settings()
    current.update(new_settings)
    try:
        with open(SETTINGS_FILE, "w", encoding="utf-8") as f:
            json.dump(current, f, indent=2)
    except Exception as e:
        print(f"[Settings] Failed to save settings: {e}")
    return current

def get_directory_size(directory: Path) -> int:
    total = 0
    if not directory.is_dir():
        return 0
    for root, _, files in os.walk(directory):
        for f in files:
            fp = Path(root) / f
            try:
                total += fp.stat().st_size
            except OSError:
                pass
    return total

def get_total_cache_size_bytes() -> int:
    return get_directory_size(MEDIA_DIR) + get_directory_size(WORK_DIR) + get_directory_size(THUMBS_DIR)

def clean_cache_lru(cap_gb: float = 10.0) -> Dict[str, Any]:
    """
    Enforces LRU cache cap. If total media/work size exceeds cap_gb,
    removes the oldest media files until size is within 80% of cap.
    Leaves metadata and transcript JSON intact in CACHE_DIR.
    """
    cap_bytes = int(cap_gb * 1024 * 1024 * 1024)
    target_bytes = int(cap_bytes * 0.8)
    current_size = get_total_cache_size_bytes()

    if current_size <= cap_bytes:
        return {"cleaned": False, "freed_bytes": 0, "current_size_bytes": current_size}

    # Gather media files with mtime
    media_files: List[Path] = []
    for d in [WORK_DIR, MEDIA_DIR, THUMBS_DIR]:
        if d.is_dir():
            for root, _, files in os.walk(d):
                for f in files:
                    media_files.append(Path(root) / f)

    # Sort oldest modified first
    media_files.sort(key=lambda p: p.stat().st_mtime if p.exists() else 0)

    freed = 0
    for fp in media_files:
        if current_size - freed <= target_bytes:
            break
        try:
            sz = fp.stat().st_size
            fp.unlink(missing_ok=True)
            freed += sz
        except Exception:
            continue

    return {
        "cleaned": True,
        "freed_bytes": freed,
        "current_size_bytes": get_total_cache_size_bytes(),
    }

def clear_media_cache() -> Dict[str, Any]:
    """Clears all cached video/audio files while keeping analysis JSON and DB intact."""
    freed = 0
    for d in [WORK_DIR, MEDIA_DIR, THUMBS_DIR]:
        if d.is_dir():
            for root, _, files in os.walk(d):
                for f in files:
                    fp = Path(root) / f
                    try:
                        sz = fp.stat().st_size
                        fp.unlink(missing_ok=True)
                        freed += sz
                    except Exception:
                        pass
    return {"status": "ok", "freed_bytes": freed}
