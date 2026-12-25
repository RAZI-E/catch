import os
import shutil
import sys
import platform
from pathlib import Path
from typing import Optional
from dotenv import load_dotenv

# Detect whether running inside PyInstaller bundle
IS_FROZEN = getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS")
if IS_FROZEN:
    BUNDLE_DIR = Path(sys._MEIPASS).resolve()
    ROOT_DIR = BUNDLE_DIR
else:
    BUNDLE_DIR = None
    ROOT_DIR = Path(__file__).resolve().parent.parent

# Load local .env only if running in dev mode
if not IS_FROZEN and (ROOT_DIR / ".env").is_file():
    load_dotenv(ROOT_DIR / ".env", override=False)

# Parse any CLI flags passed by Electron or developer:
# e.g.: --data-dir <path>, --bin-dir <path>, --token <str>, --static-dir <path>
cli_args = {}
for i, arg in enumerate(sys.argv):
    if arg in ("--data-dir", "--bin-dir", "--token", "--static-dir", "--port", "--host") and i + 1 < len(sys.argv):
        cli_args[arg.lstrip("-").replace("-", "_")] = sys.argv[i + 1]

# 1. Per-launch random security token
APP_TOKEN = cli_args.get("token") or os.getenv("CATCH_APP_TOKEN", "").strip()

# 2. Operating System User Data Directory
def get_default_data_dir() -> Path:
    """Returns OS-specific standard user data directory for Catch."""
    custom = cli_args.get("data_dir") or os.getenv("CATCH_DATA_DIR")
    if custom:
        return Path(custom).resolve()

    system = platform.system().lower()
    if system == "windows":
        app_data = os.getenv("APPDATA") or os.path.expanduser("~\\AppData\\Roaming")
        return Path(app_data) / "Catch"
    elif system == "darwin":
        return Path.home() / "Library" / "Application Support" / "Catch"
    else:
        xdg_data = os.getenv("XDG_DATA_HOME") or (Path.home() / ".local" / "share")
        return Path(xdg_data) / "Catch"

# In frozen production mode, default to OS AppData; in repo dev mode, default to local data/ unless overridden
if IS_FROZEN or os.getenv("CATCH_DESKTOP") == "1" or cli_args.get("data_dir"):
    DATA_DIR = get_default_data_dir()
else:
    DATA_DIR = (ROOT_DIR / "data").resolve()

CACHE_DIR = DATA_DIR / "analyses"
MEDIA_DIR = DATA_DIR / "media"
WORK_DIR = DATA_DIR / "work"
JOBS_DIR = DATA_DIR / "jobs"
FEEDBACK_DIR = DATA_DIR / "feedback"
THUMBS_DIR = DATA_DIR / "thumbs"
LOGS_DIR = DATA_DIR / "logs"
USER_BIN_DIR = DATA_DIR / "bin"  # Storage for updatable active yt-dlp binary
AUDIO_DIR = DATA_DIR / "audio"
AUDIO_MUSIC_DIR = AUDIO_DIR / "music"
AUDIO_SFX_DIR = AUDIO_DIR / "sfx"
BROLL_DIR = DATA_DIR / "broll"

for d in [DATA_DIR, CACHE_DIR, MEDIA_DIR, WORK_DIR, JOBS_DIR, FEEDBACK_DIR, THUMBS_DIR, LOGS_DIR, USER_BIN_DIR, AUDIO_DIR, AUDIO_MUSIC_DIR, AUDIO_SFX_DIR, BROLL_DIR]:
    try:
        d.mkdir(parents=True, exist_ok=True)
    except Exception as e:
        sys.stderr.write(f"[Catch Config] Failed to create dir {d}: {e}\n")

# 3. Bundled Binaries Directory
def get_bundled_bin_dir() -> Path:
    custom = cli_args.get("bin_dir") or os.getenv("CATCH_BIN_DIR")
    if custom and Path(custom).is_dir():
        return Path(custom).resolve()

    if IS_FROZEN:
        candidate = BUNDLE_DIR / "bin"
        if candidate.is_dir():
            return candidate
        # Electron resourcesPath
        parent_res = Path(sys.executable).parent / "resources" / "bin"
        if parent_res.is_dir():
            return parent_res

    # Check local repo binaries/ folder for current platform
    system = platform.system().lower()
    machine = platform.machine().lower()
    arch = "x64" if machine in ("x86_64", "amd64", "x64") else ("arm64" if machine in ("arm64", "aarch64") else machine)
    plat_key = f"{'win32' if system == 'windows' else ('darwin' if system == 'darwin' else 'linux')}-{arch}"

    repo_plat = ROOT_DIR / "binaries" / plat_key
    if repo_plat.is_dir():
        return repo_plat

    legacy_bin = ROOT_DIR / "bin"
    if legacy_bin.is_dir():
        return legacy_bin

    return ROOT_DIR / "bin"

BIN_DIR = get_bundled_bin_dir()

# 4. Static UI Export Directory (for single-origin FastAPI hosting)
def get_static_dir() -> Optional[Path]:
    custom = cli_args.get("static_dir") or os.getenv("CATCH_STATIC_DIR")
    if custom and Path(custom).is_dir():
        return Path(custom).resolve()

    if IS_FROZEN:
        candidate = BUNDLE_DIR / "static"
        if candidate.is_dir():
            return candidate

    # Dev candidates
    for cand in [
        ROOT_DIR / "frontend" / "out",
        ROOT_DIR / "out",
        ROOT_DIR / "dist" / "static",
    ]:
        if cand.is_dir():
            return cand
    return None

STATIC_DIR = get_static_dir()

# 4b. Bundled Fonts Directory (for libass viral caption rendering)
def get_fonts_dir() -> Optional[Path]:
    custom = cli_args.get("fonts_dir") or os.getenv("CATCH_FONTS_DIR")
    if custom and Path(custom).is_dir():
        return Path(custom).resolve()

    candidates: list[Path] = []
    if IS_FROZEN:
        candidates.extend([
            BUNDLE_DIR / "fonts",
            Path(sys.executable).parent / "fonts",
            Path(sys.executable).parent.parent / "fonts",
            Path(sys.executable).parent / "resources" / "fonts",
        ])
    candidates.extend([
        ROOT_DIR / "resources" / "fonts",
        ROOT_DIR / "frontend" / "public" / "fonts",
    ])
    for cand in candidates:
        if cand.is_dir() and any(cand.glob("*.ttf")):
            return cand.resolve()
    return None

FONTS_DIR = get_fonts_dir()

# 4c. Bundled Vision Models Directory (YuNet face detector ONNX)
def get_models_dir() -> Optional[Path]:
    custom = cli_args.get("models_dir") or os.getenv("CATCH_MODELS_DIR")
    if custom and Path(custom).is_dir():
        return Path(custom).resolve()

    candidates: list[Path] = []
    if IS_FROZEN:
        candidates.extend([
            BUNDLE_DIR / "models",
            Path(sys.executable).parent / "models",
            Path(sys.executable).parent.parent / "models",
            Path(sys.executable).parent / "resources" / "models",
        ])
    candidates.append(ROOT_DIR / "resources" / "models")
    for cand in candidates:
        if cand.is_dir() and any(cand.glob("*.onnx")):
            return cand.resolve()
    return None

MODELS_DIR = get_models_dir()

# 4d. Bundled Audio Library Directory (resources/audio/{music,sfx})
def get_bundled_audio_dir() -> Optional[Path]:
    custom = cli_args.get("audio_dir") or os.getenv("CATCH_AUDIO_DIR")
    if custom and Path(custom).is_dir():
        return Path(custom).resolve()

    candidates: list[Path] = []
    if IS_FROZEN:
        candidates.extend([
            BUNDLE_DIR / "audio",
            Path(sys.executable).parent / "audio",
            Path(sys.executable).parent.parent / "audio",
            Path(sys.executable).parent / "resources" / "audio",
        ])
    candidates.append(ROOT_DIR / "resources" / "audio")
    for cand in candidates:
        if cand.is_dir():
            return cand.resolve()
    return None

BUNDLED_AUDIO_DIR = get_bundled_audio_dir()

# 5. Groq API Key (NO bundled secret keys — direct Groq strictly gated behind dev env flag)
DEV_DIRECT_GROQ_ENABLED = (
    not IS_FROZEN
    and os.getenv("CATCH_DEV_DIRECT_GROQ", "").strip() == "1"
)
GROQ_API_KEY = os.getenv("GROQ_API_KEY", "").strip() if DEV_DIRECT_GROQ_ENABLED else ""

def _load_saved_groq_key() -> str:
    if not DEV_DIRECT_GROQ_ENABLED:
        return ""
    try:
        settings_file = DATA_DIR / "settings.json"
        if settings_file.is_file():
            import json
            with open(settings_file, "r", encoding="utf-8") as f:
                return str(json.load(f).get("groq_key") or "").strip()
    except Exception:
        pass
    return ""

def resolve_groq_api_key(override: Optional[str] = None) -> str:
    """
    Returns a server-side Groq API key when NOT running inside a frozen/packaged
    desktop executable (IS_FROZEN is False on Render/cloud backends and local dev).
    Packaged desktop builds always return "" and must route through cloud_proxy/.
    """
    if IS_FROZEN:
        return ""
    env_key = (
        os.getenv("GROQ_API_KEY")
        or os.getenv("GROQ_KEY")
        or os.getenv("groq_api_key")
        or ""
    ).strip()
    saved = _load_saved_groq_key() if DEV_DIRECT_GROQ_ENABLED else ""
    return (override or env_key or saved).strip()

# Public cloud proxy configuration (zero secrets in desktop build)
CLOUD_PROXY_URL = os.getenv("CATCH_CLOUD_URL", "https://api.catch.lavaithan.com").strip().rstrip("/")
ENTITLEMENT_PUBLIC_KEY_B64 = os.getenv("CATCH_ENTITLEMENT_PUBKEY_B64", "").strip()


def _load_saved_gemini_key() -> str:
    try:
        settings_file = DATA_DIR / "settings.json"
        if settings_file.is_file():
            import json
            with open(settings_file, "r", encoding="utf-8") as f:
                return str(json.load(f).get("gemini_key") or "").strip()
    except Exception:
        pass
    return ""


def save_gemini_api_key(gemini_key: str) -> None:
    """Persists the user's Gemini API key into DATA_DIR/settings.json."""
    import json
    settings_file = DATA_DIR / "settings.json"
    data = {}
    if settings_file.is_file():
        try:
            with open(settings_file, "r", encoding="utf-8") as f:
                data = json.load(f) or {}
        except Exception:
            data = {}
    data["gemini_key"] = str(gemini_key or "").strip()
    settings_file.parent.mkdir(parents=True, exist_ok=True)
    with open(settings_file, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2)


def resolve_gemini_api_key(override: Optional[str] = None) -> str:
    """Returns the effective Gemini API key from override, saved settings, or environment."""
    saved = _load_saved_gemini_key()
    env_key = (os.getenv("GEMINI_API_KEY", "") or os.getenv("GOOGLE_API_KEY", "")).strip()
    return (override or saved or env_key).strip()

# 6. Binary Resolvers
def get_ytdlp_command() -> list[str]:
    """
    Finds the active yt-dlp binary.
    Order of preference:
    1. Active updated copy in USER_BIN_DIR (AppData)
    2. Bundled copy in BIN_DIR
    3. System PATH yt-dlp
    4. Python module fallback
    """
    is_win = platform.system().lower() == "windows"
    bin_name = "yt-dlp.exe" if is_win else "yt-dlp"

    # 1. User updated active binary
    user_bin = USER_BIN_DIR / bin_name
    if user_bin.is_file() and user_bin.stat().st_size > 1000:
        return [str(user_bin)]

    # 2. Bundled binary
    bundled = BIN_DIR / bin_name
    if bundled.is_file() and bundled.stat().st_size > 1000:
        return [str(bundled)]

    # 3. System PATH
    which = shutil.which("yt-dlp")
    if which:
        return [which]

    # 4. Python module fallback
    return [sys.executable, "-m", "yt_dlp"]

def get_ffmpeg_command() -> str:
    """Finds ffmpeg binary from bundled bin, system PATH, or common locations."""
    is_win = platform.system().lower() == "windows"
    bin_name = "ffmpeg.exe" if is_win else "ffmpeg"

    bundled = BIN_DIR / bin_name
    if bundled.is_file():
        return str(bundled)

    which = shutil.which("ffmpeg")
    if which:
        return which

    if is_win:
        for loc in [
            Path("C:/Program Files/ffmpeg/bin/ffmpeg.exe"),
            Path("C:/ffmpeg/bin/ffmpeg.exe"),
        ]:
            if loc.is_file():
                return str(loc)
    return "ffmpeg"

def get_ffprobe_command() -> str:
    """Finds ffprobe binary from bundled bin or system PATH."""
    is_win = platform.system().lower() == "windows"
    bin_name = "ffprobe.exe" if is_win else "ffprobe"

    bundled = BIN_DIR / bin_name
    if bundled.is_file():
        return str(bundled)

    which = shutil.which("ffprobe")
    if which:
        return which
    return "ffprobe"

def get_js_runtime_command() -> Optional[str]:
    """Finds a JavaScript runtime for yt-dlp: deno, quickjs (qjs), or node."""
    is_win = platform.system().lower() == "windows"
    for name in ["deno", "qjs", "quickjs", "node"]:
        exe_name = f"{name}.exe" if is_win else name
        bundled = BIN_DIR / exe_name
        if bundled.is_file():
            return str(bundled)

    # Check system PATH
    for name in ["deno", "qjs", "node"]:
        which = shutil.which(name)
        if which:
            return which
    return None

def get_subprocess_kwargs() -> dict:
    """Returns platform-specific kwargs to completely suppress any console window from appearing on Windows."""
    kwargs = {}
    if sys.platform == "win32":
        import subprocess
        kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
        startupinfo = subprocess.STARTUPINFO()
        startupinfo.dwFlags |= subprocess.STARTF_USESHOWWINDOW
        startupinfo.wShowWindow = 0  # SW_HIDE
        kwargs["startupinfo"] = startupinfo
    return kwargs
