import math
import re
import time
from datetime import datetime, timezone
from typing import Dict, Any, List, Optional
from sqlalchemy.orm import Session
from sqlalchemy import func

from backend.database.session import SessionLocal, init_db
from backend.database.models import TelemetryEvent, ClipScoreAggregate, QueryLog
from backend.services.feedback import get_learned_feature_weights
from backend.services.learning import (
    extract_clip_feature_vector,
    get_active_lesson_records,
    get_learned_reranker_model,
)

# ---------------------------------------------------------------------------
# Signal Weight Configuration (Tuneable production hyperparameters)
# ---------------------------------------------------------------------------
WEIGHTS = {
    "download": 8.0,        # Undisputed primary North Star signal (user exported/downloaded the clip)
    "thumbs_up": 3.0,       # Explicit strong endorsement
    "save": 2.5,            # Bookmarked for production/sharing
    "loop": 1.5,            # User replayed/looped segment
    "trim": 1.0,            # User invested time editing/fine-tuning range
    "high_completion": 2.0, # Watched >= 85% of duration
    "mid_completion": 1.0,  # Watched 50% - 84% of duration
    "immediate_skip": -2.0, # Played but abandoned < 20%
    "thumbs_down": -4.0,    # Explicit negative rejection
    "dwell_bonus": 0.5,     # Card examined closely (>5 seconds)
}

SMOOTHING_PRIOR_WEIGHT = 5.0 # Laplace/Bayesian shrinkage towards neutral prior
NEUTRAL_PRIOR = 1.0
MIN_MULTIPLIER = 0.50
MAX_MULTIPLIER = 2.50

def calculate_clip_relevance_score(
    impressions: int,
    plays: int,
    total_watch_seconds: float,
    avg_completion: float,
    loops: int,
    downloads: int,
    saves: int,
    thumbs_up: int,
    thumbs_down: int,
    trims: int,
    avg_rank_discount: float = 1.0,
) -> float:
    """
    Computes a normalized relevance multiplier [0.5, 2.5] based on explicit & implicit signals.
    Employs Bayesian smoothing so low-sample clips don't distort ranking.
    """
    if impressions == 0 and plays == 0:
        return 1.0

    # Accumulate positive signals
    pos_score = 0.0
    pos_score += downloads * WEIGHTS["download"]
    pos_score += thumbs_up * WEIGHTS["thumbs_up"]
    pos_score += saves * WEIGHTS["save"]
    pos_score += loops * WEIGHTS["loop"]
    pos_score += trims * WEIGHTS["trim"]

    # Completion rate impact
    if avg_completion >= 0.85:
        pos_score += plays * WEIGHTS["high_completion"]
    elif avg_completion >= 0.50:
        pos_score += plays * WEIGHTS["mid_completion"]
    elif avg_completion > 0 and avg_completion < 0.20:
        pos_score += plays * WEIGHTS["immediate_skip"]

    # Position discount bonus: interactions on lower-ranked clips carry higher merit
    weighted_pos = pos_score * avg_rank_discount

    # Accumulate negative signals
    neg_score = (thumbs_down * abs(WEIGHTS["thumbs_down"]))

    # Effective exposures
    sample_size = max(impressions, plays)
    
    # Bayesian smoothed net score
    # Normalized so zero net signals yield 1.0 multiplier
    raw_delta = (weighted_pos - neg_score)
    smoothed_multiplier = (raw_delta + SMOOTHING_PRIOR_WEIGHT * NEUTRAL_PRIOR) / (sample_size + SMOOTHING_PRIOR_WEIGHT)

    # Scale smoothed score into [MIN_MULTIPLIER, MAX_MULTIPLIER]
    multiplier = max(MIN_MULTIPLIER, min(MAX_MULTIPLIER, smoothed_multiplier))
    return round(multiplier, 3)

def compute_and_update_aggregates(db: Optional[Session] = None) -> Dict[str, Any]:
    """
    Aggregates raw telemetry events across all clips and updates ClipScoreAggregate.
    Can be run as a cron job, Celery/FastAPI background task, or CLI script.
    """
    own_session = False
    if db is None:
        db = SessionLocal()
        own_session = True

    try:
        # Fetch distinct clip IDs from events
        distinct_clips = (
            db.query(TelemetryEvent.clip_id, TelemetryEvent.video_id)
            .distinct()
            .all()
        )

        updated_count = 0
        results_summary = []

        for clip_id, video_id in distinct_clips:
            events = db.query(TelemetryEvent).filter(TelemetryEvent.clip_id == clip_id).all()
            if not events:
                continue

            impressions = 0
            clicks = 0
            plays = 0
            total_watch_seconds = 0.0
            completion_rates: List[float] = []
            loops = 0
            downloads = 0
            saves = 0
            thumbs_up = 0
            thumbs_down = 0
            trims = 0
            rank_discounts: List[float] = []

            for ev in events:
                rank = ev.position_rank or 0
                # Rank discount: 1 / log2(rank + 2), so rank 0 has factor 1.0, rank 7 has factor 0.33
                # Lower ranked clips getting clicks indicates strong relevance
                pos_discount = 1.0 / math.log2(rank + 2)
                rank_discounts.append(1.0 / pos_discount) # Inverse factor rewards lower-rank actions

                etype = ev.event_type
                if etype == "impression":
                    impressions += 1
                elif etype in ("play", "watch_progress"):
                    plays += 1
                    total_watch_seconds += ev.watch_time_seconds or 0.0
                    if ev.completion_rate and ev.completion_rate > 0:
                        completion_rates.append(ev.completion_rate)
                elif etype == "loop":
                    loops += 1
                elif etype == "download":
                    downloads += 1
                elif etype == "save":
                    saves += 1
                elif etype == "unsave":
                    saves = max(0, saves - 1)
                elif etype == "thumbs_up":
                    thumbs_up += 1
                elif etype == "thumbs_down":
                    thumbs_down += 1
                elif etype == "trim":
                    trims += 1
                elif etype == "dwell" and (ev.dwell_time_ms or 0) > 4000:
                    clicks += 1

            avg_completion = sum(completion_rates) / len(completion_rates) if completion_rates else 0.0
            avg_rank_factor = sum(rank_discounts) / len(rank_discounts) if rank_discounts else 1.0
            # Bound the rank inversion factor
            avg_rank_factor = min(2.0, max(0.8, avg_rank_factor))

            multiplier = calculate_clip_relevance_score(
                impressions=impressions,
                plays=plays,
                total_watch_seconds=total_watch_seconds,
                avg_completion=avg_completion,
                loops=loops,
                downloads=downloads,
                saves=saves,
                thumbs_up=thumbs_up,
                thumbs_down=thumbs_down,
                trims=trims,
                avg_rank_discount=avg_rank_factor,
            )

            agg = db.query(ClipScoreAggregate).filter_by(clip_id=clip_id).first()
            if not agg:
                agg = ClipScoreAggregate(clip_id=clip_id, video_id=video_id)
                db.add(agg)

            agg.total_impressions = impressions
            agg.total_clicks = clicks
            agg.total_plays = plays
            agg.total_watch_seconds = round(total_watch_seconds, 2)
            agg.avg_completion_rate = round(avg_completion, 3)
            agg.total_loops = loops
            agg.total_downloads = downloads
            agg.total_saves = saves
            agg.thumbs_up = thumbs_up
            agg.thumbs_down = thumbs_down
            agg.total_trims = trims
            agg.rank_multiplier = multiplier
            agg.last_calculated_at = datetime.now(timezone.utc)

            updated_count += 1
            results_summary.append({
                "clip_id": clip_id,
                "video_id": video_id,
                "multiplier": multiplier,
                "plays": plays,
                "downloads": downloads,
                "saves": saves,
            })

        db.commit()
        return {
            "status": "success",
            "updated_clips": updated_count,
            "clips": results_summary,
            "timestamp": time.time(),
        }
    finally:
        if own_session:
            db.close()

def get_clip_multipliers(clip_ids: List[str], db: Optional[Session] = None) -> Dict[str, float]:
    """
    Returns a dictionary of {clip_id: rank_multiplier} for candidate clips.
    Used during moment ranking / search retrieval.
    """
    if not clip_ids:
        return {}

    own_session = False
    if db is None:
        db = SessionLocal()
        own_session = True

    try:
        rows = (
            db.query(ClipScoreAggregate.clip_id, ClipScoreAggregate.rank_multiplier)
            .filter(ClipScoreAggregate.clip_id.in_(clip_ids))
            .all()
        )
        multipliers = {cid: mult for cid, mult in rows}
        return multipliers
    finally:
        if own_session:
            db.close()

def _compute_lesson_multiplier(clip: Dict[str, Any], lessons: List[Dict[str, Any]]) -> tuple[float, List[str]]:
    """Computes a score multiplier from active Teach Catch LessonRecord rules."""
    if not lessons:
        return 1.0, []

    text = f"{clip.get('title', '')} {clip.get('hook', '')} {clip.get('reason', '')}".lower()
    clip_words = set(re.findall(r"[a-zA-Z]{4,}", text))
    clip_cat = str(clip.get("type") or clip.get("category") or "").lower().strip()
    dur = float(clip.get("duration", 0) or (float(clip.get("end", 0)) - float(clip.get("start", 0))))

    mult = 1.0
    matched_notes: List[str] = []
    stop = {"clips", "clip", "prefer", "avoid", "more", "less", "keep", "start", "under", "over", "about", "with", "that", "this", "from", "moments", "moment"}

    for les in lessons:
        rule_low = str(les.get("rule") or "").lower()
        conf = float(les.get("confidence", 1.0) or 1.0)
        sig = str(les.get("signal") or "positive").lower()
        aspect = str(les.get("aspect") or "").lower()
        les_cat = str(les.get("category") or "").lower().strip()

        # 1. Explicit duration rule matching (e.g. "under 40 seconds" or "shorter")
        m_under = re.search(r"under\s+(\d{2,3})\s*s", rule_low)
        if m_under and dur > 0:
            limit = float(m_under.group(1))
            if dur <= limit:
                mult *= 1.08
                matched_notes.append(f"fits <{int(limit)}s rule")
            else:
                mult *= 0.85
                matched_notes.append(f"exceeds <{int(limit)}s rule")

        # 2. Topic / keyword matching from rule
        rule_tokens = {t for t in re.findall(r"[a-zA-Z]{4,}", rule_low) if t not in stop}
        overlap = clip_words.intersection(rule_tokens)
        if overlap and aspect in ("topic", "tone", "quality", ""):
            delta = min(0.18, 0.07 * len(overlap) * conf)
            if sig == "negative" or any(neg in rule_low for neg in ("avoid", "skip", "never", "boring")):
                mult *= (1.0 - delta)
                matched_notes.append(f"demoted by lesson ({', '.join(sorted(overlap)[:2])})")
            else:
                mult *= (1.0 + delta)
                matched_notes.append(f"boosted by lesson ({', '.join(sorted(overlap)[:2])})")
        elif les_cat and les_cat == clip_cat and sig == "positive":
            mult *= min(1.12, 1.0 + 0.05 * conf)

    return round(max(0.70, min(1.35, mult)), 3), matched_notes[:2]

def apply_learned_ranking(
    clips: List[Dict[str, Any]],
    db: Optional[Session] = None,
    video_id: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """
    Continuous Learning Ranking Engine:
    Evaluates candidate clips against the learned creator preference model across:
      1. Learned Category Multipliers (Bayesian empirical ratio)
      2. Continuous Gaussian Duration Fit (affinity centered around user's preferred duration)
      3. Semantic Topic & Hook Keyword Alignment (positive vs negative vocabulary)
      4. Exact Clip Historical Telemetry (interactions on this specific clip if previously seen)
      5. Trained PurePythonLogisticRegression Reranker (from ClipOutcomeRecord labels)
      6. Active Teach Catch LessonRecord rules
    Dynamically adjusts virality scores and sorts clips so preferred content rises to the top.
    """
    if not clips:
        return []

    # 1. Fetch exact clip multipliers from SQL telemetry (for previously encountered clips)
    clip_ids = [c["id"] for c in clips if "id" in c]
    exact_multipliers = get_clip_multipliers(clip_ids, db=db)

    # 2. Fetch generalized continuous learning feature weights from feedback profile
    learned_features = get_learned_feature_weights()
    category_weights: Dict[str, float] = learned_features.get("category_weights", {})
    target_dur: float = float(learned_features.get("target_duration", 45.0) or 45.0)
    std_dev: float = float(learned_features.get("duration_std_dev", 20.0) or 20.0)
    generic_topic_stops = {
        "here", "there", "could", "would", "should", "test", "local", "vid", "video",
        "clip", "make", "made", "that", "this", "with", "from", "your", "have", "what",
        "when", "they", "them", "just", "like", "more", "most", "about", "into",
    }
    fav_topics = {t for t in learned_features.get("favorite_topics", []) if t not in generic_topic_stops and len(t) >= 4}
    neg_topics = {t for t in learned_features.get("negative_topics", []) if t not in generic_topic_stops and len(t) >= 4}

    # 3. Fetch trained ML reranker & active Teach Catch lessons
    reranker_model = get_learned_reranker_model()
    active_lessons = get_active_lesson_records(video_id=video_id)

    reranked = []
    for idx, clip in enumerate(clips):
        c = dict(clip)
        cid = c.get("id")
        base_score = float(c.get("virality_score", 7.0))
        # Keep base score pristine if already stored
        if "base_virality_score" in c:
            base_score = float(c["base_virality_score"])

        # Factor A: Category Affinity Multiplier
        cat = str(c.get("type", "insight")).lower().strip()
        m_cat = category_weights.get(cat, 1.0)

        # Factor B: Continuous Duration Fit (Gaussian curve around learned target)
        dur = float(c.get("duration", 0) or (float(c.get("end", 0)) - float(c.get("start", 0))))
        if dur > 0 and std_dev > 0:
            diff = dur - target_dur
            gauss = math.exp(-(diff ** 2) / (2.0 * (std_dev ** 2)))
            # If close to target: up to +28% boost; if far away: down to -15%
            m_dur = round(max(0.75, min(1.30, 0.88 + (0.38 * gauss))), 3)
        else:
            m_dur = 1.0

        # Factor C: Topic & Hook Semantic Fit
        title_hook_text = f"{c.get('title', '')} {c.get('hook', '')}".lower()
        clip_words = set(re.findall(r"[a-zA-Z]{3,}", title_hook_text))
        pos_matches = clip_words.intersection(fav_topics)
        neg_matches = clip_words.intersection(neg_topics)
        topic_delta = (len(pos_matches) * 0.08) - (len(neg_matches) * 0.12)
        m_topic = round(max(0.80, min(1.25, 1.0 + topic_delta)), 3)

        # Factor D: Exact historical clip multiplier
        m_exact = exact_multipliers.get(cid, 1.0)

        # Factor E: Logistic Regression ML Reranker probability
        m_ml = 1.0
        ml_prob: Optional[float] = None
        if reranker_model is not None:
            vec = extract_clip_feature_vector(c)
            ml_prob = round(reranker_model.predict_proba(vec), 3)
            m_ml = round(max(0.82, min(1.22, 0.82 + (0.40 * ml_prob))), 3)

        # Factor F: Active Teach Catch Lesson rules
        m_lesson, lesson_notes = _compute_lesson_multiplier(c, active_lessons)

        # Unified generalized multiplier (damped softly so learned signals calibrate rank without clamping everything to 10.0)
        raw_mult = m_cat * m_dur * m_topic * m_exact * m_ml * m_lesson
        total_mult = round(max(0.55, min(1.35, 1.0 + (raw_mult - 1.0) * 0.40)), 3)

        # Calculate final adjusted virality score with bounded additive delta preserving real Judge score spread
        learned_delta = max(-1.5, min(0.8, (raw_mult - 1.0) * 1.4))
        adjusted_score = round(max(1.0, min(9.8, base_score + learned_delta)), 1)

        # Generate human-readable learning breakdown explanation
        reasons = []
        if m_cat > 1.05:
            reasons.append(f"{cat} category (+{int(round((m_cat - 1.0) * 100))}%)")
        elif m_cat < 0.95:
            reasons.append(f"{cat} category ({int(round((m_cat - 1.0) * 100))}%)")

        if m_dur > 1.05:
            reasons.append(f"~{int(dur)}s duration fit (+{int(round((m_dur - 1.0) * 100))}%)")
        elif m_dur < 0.95:
            reasons.append(f"duration mismatch ({int(round((m_dur - 1.0) * 100))}%)")

        if pos_matches:
            reasons.append(f"topics: {', '.join(list(pos_matches)[:2])} (+{int(round((m_topic - 1.0) * 100))}%)")
        if neg_matches:
            reasons.append(f"demoted topics: {', '.join(list(neg_matches)[:2])}")

        if m_exact != 1.0:
            reasons.append(f"clip telemetry history ({m_exact}x)")

        if ml_prob is not None and abs(m_ml - 1.0) > 0.03:
            reasons.append(f"learned reranker ({int(ml_prob * 100)}% fit)")

        reasons.extend(lesson_notes)

        c["base_virality_score"] = base_score
        c["rank_multiplier"] = total_mult
        c["virality_score"] = adjusted_score
        c["learned_signals"] = {
            "total_mult": total_mult,
            "category_mult": m_cat,
            "duration_mult": m_dur,
            "topic_mult": m_topic,
            "exact_mult": m_exact,
            "ml_mult": m_ml,
            "reranker_prob": ml_prob,
            "lesson_mult": m_lesson,
            "reasons": reasons,
            "summary": f"Adapted by catch learning engine: {' · '.join(reasons) if reasons else 'neutral baseline'}"
        }
        reranked.append(c)

    # Re-sort descending by the feedback-adjusted score, then earlier start time
    reranked.sort(key=lambda x: (x.get("virality_score", 0), -x.get("start", 0)), reverse=True)
    return reranked

if __name__ == "__main__":
    init_db()
    print("[Ranking Engine] Initializing database and computing continuous learning scores...")
    res = compute_and_update_aggregates()
    print(f"[Ranking Engine] Successfully processed {res['updated_clips']} clips.")
    for c in res.get("clips", []):
        print(f" -> Clip {c['clip_id']}: Multiplier={c['multiplier']} (Plays={c['plays']}, DL={c['downloads']}, Saves={c['saves']})")

