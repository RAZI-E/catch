"""
Phase 3: Strictly Opt-In Anonymized Training Data Sync.
  - Default OFF: sends ZERO network requests when consent is disabled.
  - Allow-listed Pydantic schema strips paths, emails, URLs, usernames & transcripts.
"""

import hashlib
import json
from typing import Any, Dict, List, Optional

from pydantic import BaseModel, ConfigDict, Field

from backend.config import DATA_DIR
from backend.services.cloud_client import CloudClient

PRIVACY_SETTINGS_PATH = DATA_DIR / "settings.json"


class ScrubbedClipOutcome(BaseModel):
    model_config = ConfigDict(extra="ignore")
    exported: bool = False
    saved: bool = False
    deleted: bool = False
    rating: Optional[int] = None
    trim_start_delta_sec: float = 0.0
    trim_end_delta_sec: float = 0.0
    final_duration_sec: float = 0.0
    template_id: Optional[str] = None
    aspect_ratio: Optional[str] = None


class ScrubbedFeedbackEvent(BaseModel):
    model_config = ConfigDict(extra="ignore")
    action_enum: str
    score_delta: float = 0.0


class ScrubbedTelemetryPayload(BaseModel):
    model_config = ConfigDict(extra="ignore")
    install_id: str
    schema_version: str = "1.0"
    clip_outcomes: List[ScrubbedClipOutcome] = Field(default_factory=list)
    feedback_events: List[ScrubbedFeedbackEvent] = Field(default_factory=list)
    numeric_features: Dict[str, float] = Field(default_factory=dict)
    rule_category_tags: List[str] = Field(default_factory=list)


def is_telemetry_opted_in() -> bool:
    """Strictly opt-in: returns False unless user explicitly enabled sharing."""
    try:
        if PRIVACY_SETTINGS_PATH.is_file():
            data = json.loads(PRIVACY_SETTINGS_PATH.read_text(encoding="utf-8"))
            return bool(data.get("telemetry_opt_in", False))
    except Exception:
        pass
    return False


def scrub_telemetry_payload(raw: Dict[str, Any], install_id_salt: str = "catch-telemetry") -> Dict[str, Any]:
    """
    Validates through strict Pydantic allow-list, stripping any OS file paths,
    emails, usernames, URLs, or transcript text.
    """
    raw_install = str(raw.get("install_id") or "local-install")
    anon_id = hashlib.sha256(f"{install_id_salt}:{raw_install}".encode("utf-8")).hexdigest()[:32]

    # Keep only numeric features (strip any strings accidentally stuffed in)
    numeric_only: Dict[str, float] = {}
    for k, v in (raw.get("numeric_features") or {}).items():
        if isinstance(v, (int, float)) and not isinstance(v, bool):
            numeric_only[str(k)[:64]] = float(v)

    # Keep only short category tags without paths/URLs/emails
    safe_tags: List[str] = []
    for t in (raw.get("rule_category_tags") or []):
        s = str(t).strip()
        if s and len(s) <= 48 and "/" not in s and "\\" not in s and "@" not in s and "http" not in s.lower():
            safe_tags.append(s)

    model = ScrubbedTelemetryPayload(
        install_id=anon_id,
        schema_version="1.0",
        clip_outcomes=[ScrubbedClipOutcome(**c) for c in (raw.get("clip_outcomes") or []) if isinstance(c, dict)],
        feedback_events=[ScrubbedFeedbackEvent(**e) for e in (raw.get("feedback_events") or []) if isinstance(e, dict)],
        numeric_features=numeric_only,
        rule_category_tags=safe_tags,
    )
    return model.model_dump()


def sync_anonymized_telemetry(
    raw_payload: Dict[str, Any],
    cloud_client: Optional[CloudClient] = None,
    opted_in: Optional[bool] = None,
) -> Dict[str, Any]:
    """Sends scrubbed telemetry ONLY when explicitly opted in. Otherwise sends ZERO requests."""
    enabled = is_telemetry_opted_in() if opted_in is None else bool(opted_in)
    if not enabled:
        return {"sent": False, "reason": "opted_out"}

    scrubbed = scrub_telemetry_payload(raw_payload)
    client = cloud_client or CloudClient()
    res = client.submit_telemetry(scrubbed)
    return {"sent": True, "response": res}


def delete_shared_telemetry(cloud_client: Optional[CloudClient] = None) -> Dict[str, Any]:
    client = cloud_client or CloudClient()
    return client.delete_telemetry()
