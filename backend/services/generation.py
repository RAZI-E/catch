"""
Atomic generation and job state machine service.
Guarantees:
1. Generations write to a new generation_id and become is_current=True ONLY if validation passes
   and contains at least 1 valid clip.
2. A failed, empty, or partial generation NEVER overwrites or replaces current clips.
3. Failures are never cached as results.
4. Jobs are idempotent per (video_id, params_hash).
"""

import hashlib
import json
import time
import uuid
from datetime import datetime, timezone
from typing import Dict, Any, Optional, List, Tuple
from pydantic import BaseModel, Field, ValidationError

from backend.database.session import SessionLocal
from backend.database.models import JobRecord, GenerationRecord
from backend.config import CACHE_DIR, JOBS_DIR

class ClipValidationModel(BaseModel):
    model_config = {"extra": "allow"}
    start: float = Field(ge=0.0)
    end: float = Field(gt=0.0)
    title: str = Field(min_length=1)
    hook: str = Field(default="")
    type: str = Field(default="insight")
    reason: Optional[str] = Field(default="")
    virality_score: float = Field(ge=0.0, le=10.0, default=7.5)
    evidence_quote: Optional[str] = None
    score_breakdown: Optional[Dict[str, Any]] = None
    net_duration: Optional[float] = None
    edit_segments: Optional[List[Dict[str, Any]]] = None
    excised_spans: Optional[List[Dict[str, Any]]] = None
    viral_pillars: Optional[List[str]] = None
    pillar_count: Optional[int] = None
    save_share_score: Optional[float] = None
    tier: Optional[str] = None
    is_stitched: Optional[bool] = None
    stitched_hook_source_time: Optional[float] = None
    series_group_id: Optional[str] = None
    series_part: Optional[int] = None
    series_total: Optional[int] = None
    recommended_theme: Optional[str] = None
    headline: Optional[str] = None
    headline_accent_words: Optional[List[str]] = None
    music_guidance: Optional[Dict[str, Any]] = None
    broll_cues: Optional[List[str]] = None
    zoom_cut_timestamps: Optional[List[float]] = None

class GenerationValidationModel(BaseModel):
    model_config = {"extra": "allow"}
    meta: Dict[str, Any]
    clips: List[ClipValidationModel] = Field(min_length=1)
    words: Optional[List[Dict[str, Any]]] = None
    segments: Optional[List[Dict[str, Any]]] = None
    scan_status: Optional[Dict[str, Any]] = None
    hook_bank: Optional[List[Dict[str, Any]]] = None
    audience_niche: Optional[str] = None

def compute_params_hash(video_id: str, model: str = "", prompt_version: str = "v1", ratio: str = "native") -> str:
    """Computes a deterministic hash for (video_id, params)."""
    raw = f"{video_id}:{model}:{prompt_version}:{ratio}"
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:16]

# ---------------------------------------------------------------------------
# Job State Machine: queued -> running -> succeeded / failed
# ---------------------------------------------------------------------------

def get_or_create_job(video_id: str, params_hash: str) -> Tuple[Dict[str, Any], bool]:
    """
    Idempotent job lookup. If a job for (video_id, params_hash) is currently
    queued or running, returns that job (is_new=False).
    Otherwise creates a new job (is_new=True).
    """
    db = SessionLocal()
    try:
        # Check for active running or queued job
        existing = db.query(JobRecord).filter(
            JobRecord.video_id == video_id,
            JobRecord.params_hash == params_hash,
            JobRecord.status.in_(["queued", "running"]),
        ).order_by(JobRecord.created_at.desc()).first()

        if existing:
            # Check if stale (e.g. running for > 15 minutes without update)
            now = datetime.now(timezone.utc)
            updated_at = existing.updated_at or existing.created_at
            if updated_at and updated_at.tzinfo is None:
                updated_at = updated_at.replace(tzinfo=timezone.utc)
            elapsed_sec = (now - updated_at).total_seconds() if updated_at else 0

            if elapsed_sec < 900:  # 15 minutes
                job_dict = {
                    "id": existing.id,
                    "video_id": existing.video_id,
                    "params_hash": existing.params_hash,
                    "status": existing.status,
                    "progress": existing.progress,
                    "current_step": existing.current_step,
                    "steps": existing.get_steps(),
                    "error": existing.error,
                    "generation_id": existing.generation_id,
                    "created_at": existing.created_at.isoformat() if existing.created_at else None,
                }
                return job_dict, False

        # Create fresh job
        job_id = str(uuid.uuid4())
        initial_steps = [
            {"id": "download", "label": "Fetching video info", "status": "running", "started_at": int(time.time() * 1000)},
            {"id": "audio", "label": "Extracting audio track", "status": "pending"},
            {"id": "transcribe", "label": "Transcribing speech with Whisper", "status": "pending"},
            {"id": "moments", "label": "Detecting viral moments", "status": "pending"},
        ]

        new_job = JobRecord(
            id=job_id,
            video_id=video_id,
            params_hash=params_hash,
            status="queued",
            progress=0.0,
            current_step="queued",
            steps_json=json.dumps(initial_steps),
        )
        db.add(new_job)
        db.commit()

        job_dict = {
            "id": job_id,
            "video_id": video_id,
            "params_hash": params_hash,
            "status": "queued",
            "progress": 0.0,
            "current_step": "queued",
            "steps": initial_steps,
            "error": None,
            "generation_id": None,
            "created_at": new_job.created_at.isoformat(),
        }
        return job_dict, True
    finally:
        db.close()

def update_job_status(
    job_id: str,
    status: str,
    current_step: Optional[str] = None,
    progress: Optional[float] = None,
    steps: Optional[List[Dict[str, Any]]] = None,
    error: Optional[str] = None,
    generation_id: Optional[str] = None,
):
    """Updates job progress and state machine status."""
    db = SessionLocal()
    try:
        job = db.query(JobRecord).filter(JobRecord.id == job_id).first()
        if job:
            job.status = status
            if current_step is not None:
                job.current_step = current_step
            if progress is not None:
                job.progress = progress
            if steps is not None:
                job.set_steps(steps)
            if error is not None:
                job.error = error
            if generation_id is not None:
                job.generation_id = generation_id
            job.updated_at = datetime.now(timezone.utc)
            db.commit()
    except Exception as e:
        print(f"[Generation] Failed to update job status: {e}")
    finally:
        db.close()

# ---------------------------------------------------------------------------
# Atomic Generation Persistence
# ---------------------------------------------------------------------------

def save_atomic_generation(
    video_id: str,
    analysis_payload: Dict[str, Any],
    model: str = "openai/gpt-oss-120b",
    prompt_version: str = "v1",
    params_hash: Optional[str] = None,
    transcript_hash: Optional[str] = None,
    ratio: str = "native",
) -> Tuple[bool, Optional[str], Optional[str]]:
    """
    Saves generation atomically inside a single database transaction.
    Becomes is_current=1 ONLY if validation passes and contains at least 1 valid clip.
    Returns (success, generation_id, error_message).
    """
    # 1. Strict Pydantic validation
    try:
        validated = GenerationValidationModel(**analysis_payload)
    except ValidationError as ve:
        err_msg = f"Validation failed: {ve}"
        print(f"[AtomicGeneration] {err_msg}")
        return False, None, err_msg

    clips = validated.clips
    if len(clips) < 1:
        return False, None, "Generation contains 0 clips; rejecting atomic commit."

    generation_id = str(uuid.uuid4())
    db = SessionLocal()
    try:
        # 2. Begin atomic transaction: insert new generation and make it current
        # De-activate previous current generations for this video_id
        db.query(GenerationRecord).filter(
            GenerationRecord.video_id == video_id,
            GenerationRecord.is_current == 1,
        ).update({"is_current": 0})

        # Insert new validated generation
        new_gen = GenerationRecord(
            id=generation_id,
            video_id=video_id,
            params_hash=params_hash,
            transcript_hash=transcript_hash,
            model=model,
            prompt_version=prompt_version,
            ratio=ratio,
            clip_count=len(clips),
            is_current=1,
            data_json=json.dumps(analysis_payload),
        )
        db.add(new_gen)
        db.commit()

        # 3. Synchronize to legacy file cache for backwards compatibility
        try:
            CACHE_DIR.mkdir(parents=True, exist_ok=True)
            cache_file = CACHE_DIR / f"{video_id}.json"
            with open(cache_file, "w", encoding="utf-8") as f:
                json.dump(analysis_payload, f, indent=2)
        except Exception as e:
            print(f"[AtomicGeneration] Disk cache sync warning: {e}")

        return True, generation_id, None
    except Exception as e:
        db.rollback()
        return False, None, str(e)
    finally:
        db.close()

def get_current_generation(video_id: str) -> Optional[Dict[str, Any]]:
    """
    Retrieves the currently active validated generation for video_id from database.
    Falls back to legacy disk cache only if it contains >= 1 valid clip.
    """
    db = SessionLocal()
    try:
        gen = db.query(GenerationRecord).filter(
            GenerationRecord.video_id == video_id,
            GenerationRecord.is_current == 1,
        ).first()

        if gen and gen.clip_count > 0:
            data = gen.get_data()
            if data and data.get("clips") and len(data["clips"]) > 0:
                data["generation_id"] = gen.id
                return data
    except Exception as e:
        print(f"[Generation] Error reading from db: {e}")
    finally:
        db.close()

    # Fallback to legacy disk cache (with strict >= 1 clip requirement)
    cache_file = CACHE_DIR / f"{video_id}.json"
    if cache_file.is_file():
        try:
            with open(cache_file, "r", encoding="utf-8") as f:
                data = json.load(f)
                if data and isinstance(data, dict) and data.get("clips") and len(data["clips"]) > 0:
                    return data
        except Exception:
            pass

    return None

def get_previous_or_current_clips(video_id: str) -> Optional[Dict[str, Any]]:
    """
    Guarantees existing clips are never lost if a re-generation fails or is rate-limited.
    Returns the most recent generation that has clips.
    """
    current = get_current_generation(video_id)
    if current:
        return current

    # Find most recent generation with clips
    db = SessionLocal()
    try:
        past = db.query(GenerationRecord).filter(
            GenerationRecord.video_id == video_id,
            GenerationRecord.clip_count > 0,
        ).order_by(GenerationRecord.created_at.desc()).first()
        if past:
            data = past.get_data()
            if data and data.get("clips") and len(data["clips"]) > 0:
                return data
    except Exception:
        pass
    finally:
        db.close()

    return None
