import json
from datetime import datetime, timezone
from sqlalchemy import (
    Column,
    Integer,
    String,
    Float,
    DateTime,
    Text,
    Index,
)
from .session import Base

class QueryLog(Base):
    """
    Records search or video analysis queries along with candidate clip sets
    and their initial rank order.
    """
    __tablename__ = "query_logs"

    id = Column(Integer, primary_key=True, autoincrement=True)
    query_id = Column(String(64), unique=True, nullable=False, index=True)
    session_id = Column(String(64), nullable=False, index=True)
    video_id = Column(String(64), nullable=False, index=True)
    search_query = Column(String(500), nullable=True)
    # JSON-encoded array of [{"clip_id": "...", "initial_rank": 0, "initial_score": 8.5}]
    candidate_clips = Column(Text, nullable=False, default="[]")
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), index=True)

    def set_candidates(self, candidates_list):
        self.candidate_clips = json.dumps(candidates_list)

    def get_candidates(self):
        try:
            return json.loads(self.candidate_clips or "[]")
        except Exception:
            return []


class TelemetryEvent(Base):
    """
    High-throughput event log capturing both explicit and implicit user feedback signals.
    """
    __tablename__ = "telemetry_events"

    id = Column(Integer, primary_key=True, autoincrement=True)
    event_id = Column(String(64), unique=True, nullable=False, index=True)
    session_id = Column(String(64), nullable=False, index=True)
    query_id = Column(String(64), nullable=False, index=True)
    clip_id = Column(String(64), nullable=False, index=True)
    video_id = Column(String(64), nullable=False, index=True)
    
    # Event types:
    # Explicit: 'thumbs_up', 'thumbs_down', 'save', 'unsave', 'trim'
    # Implicit: 'impression', 'dwell', 'play', 'pause', 'watch_progress', 'loop', 'download'
    event_type = Column(String(50), nullable=False, index=True)
    position_rank = Column(Integer, default=0) # 0-indexed position in results list
    
    # Quantitative metrics
    watch_time_seconds = Column(Float, default=0.0)
    completion_rate = Column(Float, default=0.0)
    dwell_time_ms = Column(Integer, default=0)
    rating = Column(Integer, nullable=True) # +1 or -1
    
    # Arbitrary metadata JSON (layout, timestamps, device context, hook quote, etc.)
    metadata_json = Column(Text, nullable=True, default="{}")
    client_timestamp = Column(DateTime, nullable=True)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), index=True)

    def set_metadata(self, meta_dict):
        self.metadata_json = json.dumps(meta_dict)

    def get_metadata(self):
        try:
            return json.loads(self.metadata_json or "{}")
        except Exception:
            return {}


class ClipScoreAggregate(Base):
    """
    Cached aggregated performance metrics and computed ranking multipliers per clip.
    Updated asynchronously by the feedback ranking pipeline.
    """
    __tablename__ = "clip_score_aggregates"

    clip_id = Column(String(64), primary_key=True)
    video_id = Column(String(64), nullable=False, index=True)
    
    total_impressions = Column(Integer, default=0)
    total_clicks = Column(Integer, default=0)
    total_plays = Column(Integer, default=0)
    total_watch_seconds = Column(Float, default=0.0)
    avg_completion_rate = Column(Float, default=0.0)
    total_loops = Column(Integer, default=0)
    total_downloads = Column(Integer, default=0)
    total_saves = Column(Integer, default=0)
    thumbs_up = Column(Integer, default=0)
    thumbs_down = Column(Integer, default=0)
    total_trims = Column(Integer, default=0)
    
    # Continuous learning scores
    raw_interaction_score = Column(Float, default=0.0) # Weighted aggregate of raw feedback
    rank_multiplier = Column(Float, default=1.0)       # Multiplier applied to initial LLM score (e.g. 0.5 - 2.5)
    last_calculated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

Index("idx_telemetry_query_clip", TelemetryEvent.query_id, TelemetryEvent.clip_id)
Index("idx_telemetry_clip_event", TelemetryEvent.clip_id, TelemetryEvent.event_type)


class JobRecord(Base):
    """
    Tracks asynchronous analysis/generation jobs through a deterministic state machine:
    queued -> running -> succeeded / failed.
    Idempotent per (video_id, params_hash).
    """
    __tablename__ = "jobs"

    id = Column(String(64), primary_key=True)
    video_id = Column(String(64), nullable=False, index=True)
    params_hash = Column(String(64), nullable=False, index=True)
    status = Column(String(32), nullable=False, default="queued", index=True)  # queued, running, succeeded, failed
    progress = Column(Float, default=0.0)
    current_step = Column(String(64), default="queued")
    steps_json = Column(Text, default="[]")
    error = Column(Text, nullable=True)
    generation_id = Column(String(64), nullable=True)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), index=True)
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc))

    def get_steps(self):
        try:
            return json.loads(self.steps_json or "[]")
        except Exception:
            return []

    def set_steps(self, steps):
        self.steps_json = json.dumps(steps)


class GenerationRecord(Base):
    """
    Atomic generation record. Holds completed analyses.
    A generation becomes is_current=True only if validation passes and contains at least 1 clip.
    A failed or empty generation never replaces the current generation.
    """
    __tablename__ = "generations"

    id = Column(String(64), primary_key=True)
    video_id = Column(String(64), nullable=False, index=True)
    params_hash = Column(String(64), nullable=True)
    transcript_hash = Column(String(64), nullable=True, index=True)
    model = Column(String(64), nullable=True)
    prompt_version = Column(String(32), nullable=True)
    ratio = Column(String(16), default="native")
    clip_count = Column(Integer, default=0)
    is_current = Column(Integer, default=0, index=True)  # 1 for active, 0 for past/stale
    data_json = Column(Text, nullable=False, default="{}")  # Full analysis payload
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), index=True)

    def get_data(self):
        try:
            return json.loads(self.data_json or "{}")
        except Exception:
            return {}

    def set_data(self, data):
        self.data_json = json.dumps(data)


class StructuredLogRecord(Base):
    """
    Structured log capturing job_id, video_id, model, token counts, status codes,
    retry counts, and durations for observability and hidden diagnostics view.
    """
    __tablename__ = "structured_logs"

    id = Column(Integer, primary_key=True, autoincrement=True)
    job_id = Column(String(64), nullable=True, index=True)
    video_id = Column(String(64), nullable=True, index=True)
    model = Column(String(64), nullable=False)
    stage = Column(String(32), default="generation")
    prompt_tokens = Column(Integer, default=0)
    cached_tokens = Column(Integer, default=0)
    completion_tokens = Column(Integer, default=0)
    total_tokens = Column(Integer, default=0)
    audio_seconds = Column(Float, default=0.0)
    estimated_usd = Column(Float, default=0.0)
    status_code = Column(Integer, default=200)
    retry_count = Column(Integer, default=0)
    duration_ms = Column(Integer, default=0)
    error = Column(Text, nullable=True)
    raw_output = Column(Text, nullable=True)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), index=True)


class LessonRecord(Base):
    """
    Teach Catch learned rule/preference from user feedback.
    Applies to: all videos, specific video, or specific category.
    """
    __tablename__ = "lessons"

    id = Column(String(64), primary_key=True)
    rule = Column(Text, nullable=False)
    scope = Column(String(32), default="all")  # all, video, category
    scope_id = Column(String(64), nullable=True)  # video_id or category name
    category = Column(String(64), nullable=True)
    aspect = Column(String(64), nullable=True)  # hook, length, topic, clarity, tone
    signal = Column(String(32), default="positive")  # positive, negative, boundary, style
    confidence = Column(Float, default=1.0)
    is_active = Column(Integer, default=1)  # 1 = active, 0 = disabled
    source_feedback = Column(Text, nullable=True)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), index=True)
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc))


class FeedbackEventRecord(Base):
    """
    Raw feedback chat thread and structured tag events.
    """
    __tablename__ = "feedback_events"

    id = Column(String(64), primary_key=True)
    session_id = Column(String(64), nullable=True)
    video_id = Column(String(64), nullable=False, index=True)
    clip_id = Column(String(64), nullable=True, index=True)
    feedback_text = Column(Text, nullable=True)
    interpreted_rule = Column(Text, nullable=True)
    aspect = Column(String(64), nullable=True)
    signal = Column(String(32), default="neutral")
    action_taken = Column(String(64), nullable=True)
    tags_json = Column(Text, default="[]")
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), index=True)

    def get_tags(self):
        try:
            return json.loads(self.tags_json or "[]")
        except Exception:
            return []


class ClipOutcomeRecord(Base):
    """
    Stores clip features and user interaction outcome for local learned reranker training.
    """
    __tablename__ = "clip_outcomes"

    id = Column(String(64), primary_key=True)
    clip_id = Column(String(64), nullable=False, index=True)
    video_id = Column(String(64), nullable=False, index=True)
    label = Column(Integer, default=1, index=True)  # 1 for positive, 0 for negative
    rating = Column(Integer, nullable=True)
    exported = Column(Integer, default=0)
    outcome = Column(String(32), nullable=True)
    features_json = Column(Text, default="{}")
    start_offset = Column(Float, default=0.0)
    end_offset = Column(Float, default=0.0)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), index=True)

    def get_features(self):
        try:
            return json.loads(self.features_json or "{}")
        except Exception:
            return {}


class LearningProfileRecord(Base):
    """
    Versioned learning profile storing model weights and performance metrics.
    """
    __tablename__ = "learning_profiles"

    id = Column(String(64), primary_key=True)
    version = Column(String(32), nullable=False)
    model_weights_json = Column(Text, default="{}")
    metrics_json = Column(Text, default="{}")
    lessons_count = Column(Integer, default=0)
    labels_count = Column(Integer, default=0)
    accuracy = Column(Float, default=0.75)
    is_active = Column(Integer, default=1)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), index=True)
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc))


class TombstoneRecord(Base):
    """
    Tombstone record storing IDs/hashes of deleted entities (videos or exports)
    to prevent re-importing during background folder scans or startup syncs.
    Tombstones older than 30 days are pruned.
    """
    __tablename__ = "tombstones"

    id = Column(String(64), primary_key=True)
    entity_type = Column(String(32), default="video", index=True)
    deleted_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), index=True)


class AppSuggestionRecord(Base):
    """
    User app suggestions, bug reports, and UX feedback.
    Stored locally with privacy preservation (no PII, no tokens).
    """
    __tablename__ = "app_suggestions"

    id = Column(String(64), primary_key=True)
    type = Column(String(32), nullable=False, default="idea")  # idea, bug, confusing
    text = Column(Text, nullable=False)
    email = Column(String(255), nullable=True)
    screenshot_base64 = Column(Text, nullable=True)  # max 2MB
    diagnostics_json = Column(Text, default="{}")
    status = Column(String(32), default="sent")  # sent, queued
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), index=True)

    def get_diagnostics(self):
        try:
            return json.loads(self.diagnostics_json or "{}")
        except Exception:
            return {}




