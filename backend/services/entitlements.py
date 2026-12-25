"""
Local Ed25519 Entitlement Verifier & Export Permission Evaluator.
Tamper-resistant offline check with expiry and monotonic clock-rollback detection.
"""

import base64
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

from backend.config import DATA_DIR, ENTITLEMENT_PUBLIC_KEY_B64

ENTITLEMENT_CACHE_PATH = DATA_DIR / "entitlement.json"
CLOCK_STATE_PATH = DATA_DIR / "clock_state.json"

RESOLUTION_HEIGHT_MAP = {
    "720p": 720,
    "1080p": 1080,
    "2k": 1440,
    "1440p": 1440,
    "4k": 2160,
    "2160p": 2160,
}

PRO_EXPORT_FEATURES = {
    "captions_only_alpha": "alpha_captions",
    "separate_layers": "separate_layers",
    "poster_text": "poster_text",
    "adjustment_layers": "adjustment_layers",
    "batch_export": "batch_export",
}


def _canonical_bytes(payload: Dict[str, Any]) -> bytes:
    clean = {k: v for k, v in payload.items() if k != "signature"}
    return json.dumps(clean, sort_keys=True, separators=(",", ":")).encode("utf-8")


def verify_entitlement_token(
    signed_payload: Dict[str, Any],
    public_key_b64: Optional[str] = None,
    last_seen_iso: Optional[str] = None,
    now: Optional[datetime] = None,
) -> Dict[str, Any]:
    """
    Verifies Ed25519 signature, expires_at TTL, and monotonic clock rollback.
    Returns {"valid": bool, "reason": str|None, "payload": dict|None, "needs_refresh": bool}.
    """
    pub_b64 = (public_key_b64 if public_key_b64 is not None else ENTITLEMENT_PUBLIC_KEY_B64).strip()
    if not pub_b64:
        return {"valid": False, "reason": "missing_public_key", "payload": None, "needs_refresh": True}

    sig_b64 = signed_payload.get("signature")
    if not sig_b64:
        return {"valid": False, "reason": "missing_signature", "payload": None, "needs_refresh": True}

    try:
        pub = Ed25519PublicKey.from_public_bytes(base64.b64decode(pub_b64))
        pub.verify(base64.b64decode(sig_b64), _canonical_bytes(signed_payload))
    except Exception:
        return {"valid": False, "reason": "invalid_signature", "payload": None, "needs_refresh": True}

    current = now or datetime.now(timezone.utc)
    if last_seen_iso:
        try:
            last_seen = datetime.fromisoformat(last_seen_iso.replace("Z", "+00:00"))
            # Flag obvious clock rollback (> 5 minutes backwards)
            if (last_seen - current).total_seconds() > 300:
                return {"valid": False, "reason": "clock_rollback_detected", "payload": None, "needs_refresh": True}
        except Exception:
            pass

    exp_raw = signed_payload.get("expires_at")
    if not exp_raw:
        return {"valid": False, "reason": "missing_expiry", "payload": None, "needs_refresh": True}
    try:
        exp_dt = datetime.fromisoformat(str(exp_raw).replace("Z", "+00:00"))
        if current > exp_dt:
            return {"valid": False, "reason": "expired", "payload": signed_payload, "needs_refresh": True}
    except Exception:
        return {"valid": False, "reason": "invalid_expiry", "payload": None, "needs_refresh": True}

    return {"valid": True, "reason": None, "payload": signed_payload, "needs_refresh": False}


def default_free_entitlement() -> Dict[str, Any]:
    return {
        "user_id": "local",
        "tier": "free",
        "credits_remaining": 0,
        "clean_exports_left": 1,
        "device_limit": 1,
        "features": ["sandbox", "basic_templates", "timeline_cuts", "pro_live_preview"],
    }


def load_cached_entitlement(public_key_b64: Optional[str] = None) -> Dict[str, Any]:
    if not ENTITLEMENT_CACHE_PATH.is_file():
        return default_free_entitlement()
    try:
        signed = json.loads(ENTITLEMENT_CACHE_PATH.read_text(encoding="utf-8"))
        last_seen = None
        if CLOCK_STATE_PATH.is_file():
            last_seen = json.loads(CLOCK_STATE_PATH.read_text(encoding="utf-8")).get("last_seen_iso")
        res = verify_entitlement_token(signed, public_key_b64=public_key_b64, last_seen_iso=last_seen)
        if res["valid"] and res["payload"]:
            CLOCK_STATE_PATH.write_text(json.dumps({"last_seen_iso": datetime.now(timezone.utc).isoformat()}), encoding="utf-8")
            return res["payload"]
    except Exception:
        pass
    return default_free_entitlement()


def evaluate_export_permission(
    export_options: Dict[str, Any],
    entitlement: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """
    Single local gate evaluator returning:
      { allowed, requires_watermark, max_resolution, blocked_features, upgrade_target_tier }
    """
    ent = entitlement or default_free_entitlement()
    tier = str(ent.get("tier") or "free").strip().lower()
    features = set(ent.get("features") or [])
    clean_left = int(ent.get("clean_exports_left", 0))

    max_resolution = "4K" if tier == "studio" else ("2K" if tier == "pro" else "1080p")
    max_height = 2160 if tier == "studio" else (1440 if tier == "pro" else 1080)

    blocked: List[str] = []
    upgrade_target: Optional[str] = None

    # Resolution clamp / check
    req_res = str(export_options.get("resolution") or "1080p").strip().lower()
    req_height = RESOLUTION_HEIGHT_MAP.get(req_res, 1080)
    if req_height > max_height:
        if req_height >= 2160:
            blocked.append("res_4k")
            upgrade_target = "studio"
        else:
            blocked.append("res_2k")
            upgrade_target = upgrade_target or "pro"

    # Pro export feature gates
    for opt_key, feat_flag in PRO_EXPORT_FEATURES.items():
        if export_options.get(opt_key) and feat_flag not in features:
            blocked.append(feat_flag)
            upgrade_target = upgrade_target or "pro"

    # Studio gate: batch folder import
    if export_options.get("batch_folder_import") and "batch_folder_import" not in features:
        blocked.append("batch_folder_import")
        upgrade_target = "studio"

    requires_watermark = (tier == "free") and (clean_left <= 0)
    return {
        "allowed": len(blocked) == 0,
        "requires_watermark": requires_watermark,
        "max_resolution": max_resolution,
        "blocked_features": blocked,
        "upgrade_target_tier": upgrade_target,
    }


def build_watermark_drawtext_filter(width: int = 1080, height: int = 1920) -> str:
    """
    Returns a tasteful FFmpeg drawtext filter string for the subtle
    'Made with Catch' watermark (~58% opacity, ~3.5% of shorter edge, safe inset).
    Passes bundled Inter-Bold.ttf via fontfile= so it works cleanly on Windows/macOS/Linux
    without requiring system Fontconfig.
    """
    from backend.config import FONTS_DIR

    shorter = max(240, min(int(width or 1080), int(height or 1920)))
    font_size = max(14, int(round(shorter * 0.035)))
    margin = max(16, int(round(shorter * 0.035)))

    font_opt = ""
    if FONTS_DIR:
        for candidate in ("Inter-Bold.ttf", "Inter-ExtraBold.ttf", "Inter-Black.ttf"):
            fp = FONTS_DIR / candidate
            if fp.is_file():
                escaped = str(fp.resolve()).replace("\\", "/").replace(":", "\\:").replace("'", "\\'")
                font_opt = f"fontfile='{escaped}':"
                break

    return (
        f"drawtext={font_opt}text='Made with Catch':"
        f"fontsize={font_size}:"
        f"fontcolor=white@0.58:"
        f"borderw=1:bordercolor=black@0.35:"
        f"x=w-tw-{margin}:y=h-th-{margin}"
    )
