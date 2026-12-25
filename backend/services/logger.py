"""
Structured logging service for Catch observability and diagnostics.
Records token counts, model calls, status codes, retry counts, latencies, and errors
into SQLite and an in-memory ring buffer for the hidden diagnostics view.
"""

import time
from datetime import datetime, timezone
from typing import List, Dict, Any, Optional
from backend.database.session import SessionLocal
from backend.database.models import StructuredLogRecord
from backend.services.pricing_rates import estimate_call_cost_usd

# In-memory ring buffer for sub-millisecond retrieval by diagnostics view
MAX_IN_MEMORY_LOGS = 250
_IN_MEMORY_LOGS: List[Dict[str, Any]] = []

def log_llm_call(
    model: str,
    stage: str,
    prompt_tokens: int,
    completion_tokens: int,
    duration_ms: int,
    status_code: int = 200,
    retry_count: int = 0,
    job_id: Optional[str] = None,
    video_id: Optional[str] = None,
    error: Optional[str] = None,
    raw_output: Optional[str] = None,
    cached_tokens: int = 0,
    audio_seconds: float = 0.0,
    estimated_usd: Optional[float] = None,
) -> Dict[str, Any]:
    """Records an LLM or STT execution event with token/audio cost telemetry into SQLite and memory."""
    total_tokens = prompt_tokens + completion_tokens
    if estimated_usd is None:
        estimated_usd = estimate_call_cost_usd(
            model=model,
            prompt_tokens=prompt_tokens,
            cached_tokens=cached_tokens,
            completion_tokens=completion_tokens,
            audio_seconds=audio_seconds,
        )
    entry = {
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "job_id": job_id,
        "video_id": video_id,
        "model": model,
        "stage": stage,
        "prompt_tokens": prompt_tokens,
        "cached_tokens": cached_tokens,
        "completion_tokens": completion_tokens,
        "total_tokens": total_tokens,
        "audio_seconds": round(float(audio_seconds or 0.0), 3),
        "estimated_usd": round(float(estimated_usd or 0.0), 6),
        "status_code": status_code,
        "retry_count": retry_count,
        "duration_ms": duration_ms,
        "error": error,
        "raw_output": raw_output[:500] if raw_output else None,  # truncate raw output in summary
    }

    # Store in memory
    _IN_MEMORY_LOGS.append(entry)
    if len(_IN_MEMORY_LOGS) > MAX_IN_MEMORY_LOGS:
        _IN_MEMORY_LOGS.pop(0)

    # Persist in SQLite
    try:
        db = SessionLocal()
        record = StructuredLogRecord(
            job_id=job_id,
            video_id=video_id,
            model=model,
            stage=stage,
            prompt_tokens=prompt_tokens,
            cached_tokens=cached_tokens,
            completion_tokens=completion_tokens,
            total_tokens=total_tokens,
            audio_seconds=float(audio_seconds or 0.0),
            estimated_usd=float(estimated_usd or 0.0),
            status_code=status_code,
            retry_count=retry_count,
            duration_ms=duration_ms,
            error=error,
            raw_output=raw_output[:4000] if raw_output else None,
        )
        db.add(record)
        db.commit()
        db.close()
    except Exception as e:
        print(f"[Logger] Failed to write structured log to db: {e}")

    return entry

def get_recent_structured_logs(limit: int = 50, video_id: Optional[str] = None) -> List[Dict[str, Any]]:
    """Retrieves recent logs for the hidden diagnostics view."""
    try:
        db = SessionLocal()
        query = db.query(StructuredLogRecord)
        if video_id:
            query = query.filter(StructuredLogRecord.video_id == video_id)
        records = query.order_by(StructuredLogRecord.created_at.desc()).limit(limit).all()
        result = [
            {
                "id": r.id,
                "job_id": r.job_id,
                "video_id": r.video_id,
                "model": r.model,
                "stage": r.stage,
                "prompt_tokens": r.prompt_tokens,
                "completion_tokens": r.completion_tokens,
                "total_tokens": r.total_tokens,
                "status_code": r.status_code,
                "retry_count": r.retry_count,
                "duration_ms": r.duration_ms,
                "error": r.error,
                "created_at": r.created_at.isoformat() if r.created_at else None,
            }
            for r in records
        ]
        db.close()
        return result
    except Exception:
        # Fall back to in-memory buffer
        logs = list(reversed(_IN_MEMORY_LOGS))
        if video_id:
            logs = [l for l in logs if l.get("video_id") == video_id]
        return logs[:limit]

def get_per_video_cost_summary(video_id: Optional[str] = None, limit: int = 100) -> Dict[str, Any]:
    """Aggregates estimated Groq cost, tokens, and audio seconds per video and stage."""
    db = None
    try:
        db = SessionLocal()
        query = db.query(StructuredLogRecord)
        if video_id:
            query = query.filter(StructuredLogRecord.video_id == video_id)
        records = query.order_by(StructuredLogRecord.created_at.desc()).limit(limit * 10).all()
    except Exception:
        records = []
    finally:
        if db is not None:
            db.close()

    by_video: Dict[str, Dict[str, Any]] = {}
    total_usd = 0.0
    total_audio_sec = 0.0
    total_tokens = 0

    for r in records:
        vid = r.video_id or "unknown"
        bucket = by_video.setdefault(
            vid,
            {
                "video_id": vid,
                "calls": 0,
                "prompt_tokens": 0,
                "cached_tokens": 0,
                "completion_tokens": 0,
                "total_tokens": 0,
                "audio_seconds": 0.0,
                "estimated_usd": 0.0,
                "by_model": {},
            },
        )
        pt = int(r.prompt_tokens or 0)
        ct = int(getattr(r, "cached_tokens", 0) or 0)
        ot = int(r.completion_tokens or 0)
        tt = int(r.total_tokens or (pt + ot))
        asec = float(getattr(r, "audio_seconds", 0.0) or 0.0)
        usd = float(getattr(r, "estimated_usd", 0.0) or 0.0)
        if usd == 0.0 and (pt or ct or ot or asec):
            usd = estimate_call_cost_usd(r.model, pt, ct, ot, asec)

        bucket["calls"] += 1
        bucket["prompt_tokens"] += pt
        bucket["cached_tokens"] += ct
        bucket["completion_tokens"] += ot
        bucket["total_tokens"] += tt
        bucket["audio_seconds"] = round(bucket["audio_seconds"] + asec, 3)
        bucket["estimated_usd"] = round(bucket["estimated_usd"] + usd, 6)
        bucket["by_model"][r.model] = round(bucket["by_model"].get(r.model, 0.0) + usd, 6)

        total_usd += usd
        total_audio_sec += asec
        total_tokens += tt

    videos = sorted(by_video.values(), key=lambda x: x["estimated_usd"], reverse=True)[:limit]
    avg_usd_per_hour = (total_usd / (total_audio_sec / 3600.0)) if total_audio_sec > 0 else 0.0

    return {
        "total_estimated_usd": round(total_usd, 6),
        "total_audio_seconds": round(total_audio_sec, 3),
        "total_tokens": total_tokens,
        "estimated_usd_per_source_hour": round(avg_usd_per_hour, 4),
        "videos": videos,
    }


def get_diagnostics_metrics() -> Dict[str, Any]:
    """Returns aggregated performance and error metrics."""
    total_calls = len(_IN_MEMORY_LOGS)
    if total_calls == 0:
        return {
            "total_calls": 0,
            "error_rate_pct": 0.0,
            "avg_latency_ms": 0,
            "total_tokens_consumed": 0,
            "total_estimated_usd": 0.0,
        }

    errors = sum(1 for l in _IN_MEMORY_LOGS if l.get("error") or l.get("status_code", 200) >= 400)
    avg_lat = sum(l.get("duration_ms", 0) for l in _IN_MEMORY_LOGS) / total_calls
    total_tokens = sum(l.get("total_tokens", 0) for l in _IN_MEMORY_LOGS)
    total_usd = sum(float(l.get("estimated_usd", 0.0) or 0.0) for l in _IN_MEMORY_LOGS)

    return {
        "total_calls": total_calls,
        "error_count": errors,
        "error_rate_pct": round((errors / total_calls) * 100, 1),
        "avg_latency_ms": int(avg_lat),
        "total_tokens_consumed": total_tokens,
        "total_estimated_usd": round(total_usd, 6),
    }
