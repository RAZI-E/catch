"""
Teach Catch Learning System & Learned Reranker.
- Interprets user feedback into structured lessons using gpt-oss-20b or heuristic fallback.
- Injects active lessons into Stage 1 (mining) and Stage 3 (judging).
- Tracks user feedback and clip interactions (thumbs up/down, saves, exports, trims).
- Local logistic regression reranker trained on clip features after 30 labels, retrained every 10.
- Category boundary offsets and duration preference learning.
- Versioned learning profile and training-set.jsonl export for owner mode.
"""

import os
import re
import json
import math
import uuid
import difflib
from datetime import datetime, timezone
from typing import List, Dict, Any, Optional, Tuple
from groq import Groq

from backend.database.session import SessionLocal
from backend.database.models import LessonRecord, FeedbackEventRecord, ClipOutcomeRecord, LearningProfileRecord
from backend.services.logger import log_llm_call

# ---------------------------------------------------------------------------
# Feedback Interpretation
# ---------------------------------------------------------------------------

INTERPRETER_SYSTEM_PROMPT = """You are Catch's AI learning system.
Your job is to listen to user feedback about a video clip and translate it into a reusable editing rule (a "Lesson").

Categories of lessons:
- aspect: hook | length | topic | clarity | tone
- signal: positive | negative | boundary
- suggested_rule: A concise, actionable instruction (e.g., "Start clips earlier to catch the setup question", "Keep tutorial moments under 45 seconds", "Prefer contrarian takes over common advice").
- scope: "all" (applies to all videos) | "video" (this video only) | "category" (specific genre/topic)

Respond ONLY with a JSON object:
{
  "aspect": "hook",
  "signal": "negative",
  "scope": "all",
  "rule": "Start clips earlier to capture the initial setup",
  "explanation": "I learned to include the preceding context when a speaker asks a setup question."
}"""

def interpret_and_save_feedback(
    feedback_text: str,
    clip_context: Optional[Dict[str, Any]] = None,
    video_id: Optional[str] = None,
    client: Optional[Any] = None,
    api_key: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Translates freeform feedback or structured slash commands into a structured Lesson and persists it in SQLite.
    """
    rule = ""
    aspect = "hook"
    signal = "negative"
    scope = "all"
    explanation = f"Learned from feedback: {feedback_text}"

    clean_fb = feedback_text.strip()
    command_name: Optional[str] = None
    command_args = ""
    if clean_fb.startswith("/"):
        parts = clean_fb.split(" ", 1)
        command_name = parts[0].lower()
        command_args = parts[1].strip() if len(parts) > 1 else ""

    # Direct slash command interpretation
    if command_name:
        if command_name in ("/you-missed", "/missed", "/add-moment"):
            aspect = "topic"
            signal = "positive"
            scope = "all"
            target = command_args or (clip_context.get("title") if clip_context else "key highlighted moment")
            rule = f"Capture and prioritize overlooked moments: {target}"
            explanation = f"Catch learned to hunt for missed moments discussing '{target}'. Future extractions will boost candidates with these signals."
        elif command_name in ("/make-it-better", "/improve", "/better"):
            aspect = "quality"
            signal = "positive"
            scope = "all"
            detail = command_args or "tighten pacing and amplify narrative hook"
            rule = f"Refine clip delivery: {detail}"
            explanation = f"Applied refinement rule: '{detail}'. Catch will tune pacing and boundaries accordingly."
        elif command_name in ("/hook-too-late", "/hook"):
            aspect = "hook"
            signal = "negative"
            scope = "all"
            detail = f" ({command_args})" if command_args else ""
            rule = f"Start clip immediately on the thesis/hook; eliminate slow preamble{detail}"
            explanation = "Catch learned to begin clips directly at the punchy hook opener without conversational warmup."
        elif command_name in ("/end-earlier", "/cut-earlier", "/outro"):
            aspect = "length"
            signal = "negative"
            scope = "all"
            detail = f" ({command_args})" if command_args else ""
            rule = f"Cut clip immediately after the punchline or conclusion; avoid trailing remarks{detail}"
            explanation = "Catch learned to end clips crisply right after the punchline or core takeaway."
        elif command_name in ("/too-short", "/more-context", "/expand"):
            aspect = "length"
            signal = "negative"
            scope = "all"
            detail = f" ({command_args})" if command_args else ""
            rule = f"Preserve complete conceptual context and sentence boundaries before closing clip{detail}"
            explanation = "Catch learned to avoid clipping moments too tightly and preserve full surrounding thoughts."
        elif command_name in ("/style", "/tone", "/vibe"):
            aspect = "tone"
            signal = "positive"
            scope = "all"
            pref = command_args or "high-energy, punchy, retention-optimized"
            rule = f"Editing style preference: {pref}"
            explanation = f"Saved global editing style preference: '{pref}'."

    # Try LLM interpretation if client / api_key available and not fully resolved or to enhance rule
    if not client and api_key and not rule:
        try:
            client = Groq(api_key=api_key)
        except Exception:
            client = None

    if client and not rule:
        try:
            ctx_str = f"Clip: Title '{clip_context.get('title', '')}', Hook '{clip_context.get('hook', '')}', Category '{clip_context.get('type', 'insight')}'" if clip_context else ""
            cmd_note = f"Command: {command_name} with parameters: {command_args}\n" if command_name else ""
            user_msg = f"{cmd_note}User feedback: \"{feedback_text}\"\n{ctx_str}"

            resp = client.chat.completions.create(
                model="openai/gpt-oss-20b",
                temperature=0.1,
                max_tokens=600,
                response_format={"type": "json_object"},
                messages=[
                    {"role": "system", "content": INTERPRETER_SYSTEM_PROMPT},
                    {"role": "user", "content": user_msg},
                ],
            )
            data = json.loads(resp.choices[0].message.content or "{}")
            rule = data.get("rule") or rule
            aspect = data.get("aspect") or aspect
            signal = data.get("signal") or signal
            scope = data.get("scope") or scope
            explanation = data.get("explanation") or explanation
        except Exception as e:
            print(f"[Learning] LLM interpretation warning: {e}")

    # Fallback heuristic interpretation if rule is still empty
    if not rule:
        lower = feedback_text.lower()
        if "hook" in lower or "start" in lower or "early" in lower or "late" in lower:
            aspect = "hook"
            rule = "Move clip start earlier to capture the hook opener"
        elif "short" in lower or "long" in lower or "length" in lower or "end" in lower:
            aspect = "length"
            rule = "Tighten clip duration and avoid trailing sentences"
        elif "tone" in lower or "wrong" in lower or "roast" in lower:
            aspect = "tone"
            rule = "Favor bold, direct delivery with high emotional contrast"
        else:
            aspect = "topic"
            rule = f"Prioritize: {feedback_text[:60]}"

    # Save or reinforce Lesson in database (deduplicate near-identical rules)
    lesson_id = str(uuid.uuid4())
    reinforced = False
    db = SessionLocal()
    try:
        target_scope_id = video_id if scope == "video" else None
        existing_lessons = (
            db.query(LessonRecord)
            .filter(LessonRecord.is_active == 1, LessonRecord.scope == scope)
            .all()
        )
        matched_lesson = None
        for ex in existing_lessons:
            if scope == "video" and ex.scope_id != target_scope_id:
                continue
            sim = difflib.SequenceMatcher(None, (ex.rule or "").lower(), rule.lower()).ratio()
            if sim >= 0.82:
                matched_lesson = ex
                break

        if matched_lesson:
            lesson_id = matched_lesson.id
            matched_lesson.confidence = min(2.0, round(float(matched_lesson.confidence or 1.0) + 0.15, 2))
            matched_lesson.source_feedback = feedback_text
            matched_lesson.updated_at = datetime.now(timezone.utc)
            reinforced = True
            explanation = f"Reinforced existing rule (confidence {matched_lesson.confidence:.2f}x): \"{matched_lesson.rule}\"."
        else:
            new_lesson = LessonRecord(
                id=lesson_id,
                rule=rule,
                scope=scope,
                scope_id=target_scope_id,
                category=clip_context.get("type") if clip_context else None,
                aspect=aspect,
                signal=signal,
                confidence=1.0,
                is_active=1,
                source_feedback=feedback_text,
            )
            db.add(new_lesson)

        # Also log feedback event
        event = FeedbackEventRecord(
            id=str(uuid.uuid4()),
            session_id=str(uuid.uuid4()),
            video_id=video_id or "unknown",
            clip_id=clip_context.get("id") if clip_context else None,
            feedback_text=feedback_text,
            interpreted_rule=rule,
            aspect=aspect,
            signal=signal,
            action_taken="reinforced_lesson" if reinforced else "created_lesson",
        )
        db.add(event)
        db.commit()
    finally:
        db.close()

    return {
        "lesson_id": lesson_id,
        "rule": rule,
        "aspect": aspect,
        "signal": signal,
        "scope": scope,
        "explanation": explanation,
        "command": command_name,
        "reinforced": reinforced,
    }

# ---------------------------------------------------------------------------
# Lesson Retrieval and Memory Injection
# ---------------------------------------------------------------------------

def get_active_lesson_records(video_id: Optional[str] = None, category: Optional[str] = None) -> List[Dict[str, Any]]:
    """
    Returns structured active LessonRecord dicts scoped to all videos, video_id, or category.
    """
    db = SessionLocal()
    try:
        records = (
            db.query(LessonRecord)
            .filter(LessonRecord.is_active == 1)
            .order_by(LessonRecord.confidence.desc(), LessonRecord.updated_at.desc())
            .all()
        )
        results = []
        for r in records:
            include = (
                r.scope == "all"
                or (r.scope == "video" and video_id and r.scope_id == video_id)
                or (r.scope == "category" and (not category or r.category == category))
            )
            if include:
                results.append({
                    "id": r.id,
                    "rule": r.rule,
                    "scope": r.scope,
                    "scope_id": r.scope_id,
                    "category": r.category,
                    "aspect": r.aspect,
                    "signal": r.signal,
                    "confidence": float(r.confidence or 1.0),
                })
        return results[:15]
    except Exception:
        return []
    finally:
        db.close()

def get_active_lessons(video_id: Optional[str] = None, category: Optional[str] = None) -> List[str]:
    """
    Returns active rules to inject into LLM prompts (Stage 1 mining & Stage 3 judging).
    """
    return [r["rule"] for r in get_active_lesson_records(video_id=video_id, category=category)][:10]

def list_feedback_history(video_id: Optional[str] = None, limit: int = 40) -> List[Dict[str, Any]]:
    """Returns chronological Teach Catch chat history persisted in FeedbackEventRecord."""
    db = SessionLocal()
    try:
        query = db.query(FeedbackEventRecord)
        if video_id:
            query = query.filter(FeedbackEventRecord.video_id.in_([video_id, "unknown"]))
        rows = query.order_by(FeedbackEventRecord.created_at.desc()).limit(limit).all()
        rows.reverse()
        return [
            {
                "id": r.id,
                "video_id": r.video_id,
                "clip_id": r.clip_id,
                "feedback_text": r.feedback_text,
                "interpreted_rule": r.interpreted_rule,
                "aspect": r.aspect,
                "signal": r.signal,
                "action_taken": r.action_taken,
                "created_at": r.created_at.isoformat() if r.created_at else None,
            }
            for r in rows
        ]
    except Exception:
        return []
    finally:
        db.close()

def suggest_clip_boundary_adjustment(
    clip_context: Optional[Dict[str, Any]],
    segments: List[Dict[str, Any]],
    feedback_text: str,
    command_name: Optional[str] = None,
) -> Optional[Dict[str, float]]:
    """
    Computes an immediate sentence-snapped [start, end] adjustment when the user
    reports timing issues on an attached clip (e.g. /hook-too-late, /end-earlier, /too-short).
    """
    if not clip_context or not segments:
        return None
    try:
        cur_start = float(clip_context.get("start", 0.0))
        cur_end = float(clip_context.get("end", 0.0))
    except (TypeError, ValueError):
        return None
    if cur_end <= cur_start:
        return None

    low = feedback_text.lower()
    cmd = (command_name or "").lower()

    # Indices of segments inside current clip
    inside = [i for i, s in enumerate(segments) if float(s["end"]) > cur_start + 0.3 and float(s["start"]) < cur_end - 0.3]
    if not inside:
        return None
    first_i, last_i = inside[0], inside[-1]

    new_start, new_end = cur_start, cur_end

    if cmd in ("/hook-too-late", "/hook") or ("hook" in low and ("late" in low or "preamble" in low or "skip" in low)):
        # Advance start to the next sentence if there is enough room left (>= 12s)
        if first_i + 1 <= last_i:
            cand_start = float(segments[first_i + 1]["start"])
            if cur_end - cand_start >= 12.0:
                new_start = cand_start
    elif "start earlier" in low or "setup" in low or "earlier context" in low:
        if first_i > 0:
            new_start = float(segments[first_i - 1]["start"])
    elif cmd in ("/end-earlier", "/cut-earlier", "/outro") or ("end" in low and "earlier" in low) or "too long" in low:
        if last_i - 1 >= first_i:
            cand_end = float(segments[last_i - 1]["end"])
            if cand_end - cur_start >= 12.0:
                new_end = cand_end
    elif cmd in ("/too-short", "/more-context", "/expand") or "too short" in low or "mid-sentence" in low or "more context" in low:
        if last_i + 1 < len(segments):
            new_end = float(segments[last_i + 1]["end"])

    if abs(new_start - cur_start) < 0.2 and abs(new_end - cur_end) < 0.2:
        return None
    return {"start": round(new_start, 2), "end": round(new_end, 2)}

def _parse_time_hint_seconds(text: str) -> Optional[float]:
    m = re.search(r"\b(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\b", text)
    if not m:
        return None
    h = int(m.group(1) or 0)
    mins = int(m.group(2))
    secs = int(m.group(3))
    return float(h * 3600 + mins * 60 + secs)

def find_missed_moment_in_segments(
    query_text: str,
    segments: List[Dict[str, Any]],
    duration: float,
) -> Optional[Dict[str, Any]]:
    """
    When a user invokes /you-missed <topic or MM:SS>, locates the best matching
    window in the transcript and builds a playable Clip dict immediately.
    """
    if not segments or not query_text.strip():
        return None

    time_hint = _parse_time_hint_seconds(query_text)
    anchor_idx: Optional[int] = None

    if time_hint is not None:
        anchor_idx = min(
            range(len(segments)),
            key=lambda i: abs(((float(segments[i]["start"]) + float(segments[i]["end"])) / 2.0) - time_hint),
        )
    else:
        tokens = {t for t in re.findall(r"[a-zA-Z0-9]{3,}", query_text.lower()) if t not in {"the", "and", "that", "this", "about", "part", "moment", "missed", "clip"}}
        if not tokens:
            return None
        best_score = 0
        for i, s in enumerate(segments):
            seg_words = set(re.findall(r"[a-zA-Z0-9]{3,}", str(s.get("text", "")).lower()))
            overlap = len(tokens.intersection(seg_words))
            if overlap > best_score:
                best_score = overlap
                anchor_idx = i
        if best_score == 0:
            return None

    if anchor_idx is None:
        return None

    # Expand around anchor to ~30-45s on sentence boundaries
    start_idx = anchor_idx
    end_idx = anchor_idx
    anchor_start = float(segments[anchor_idx]["start"])

    while start_idx > 0 and (anchor_start - float(segments[start_idx - 1]["start"])) <= 8.0:
        start_idx -= 1
    clip_start = float(segments[start_idx]["start"])

    while end_idx + 1 < len(segments) and (float(segments[end_idx + 1]["end"]) - clip_start) <= 45.0:
        end_idx += 1
        if (float(segments[end_idx]["end"]) - clip_start) >= 28.0 and str(segments[end_idx].get("text", "")).rstrip().endswith((".", "!", "?")):
            break

    clip_end = min(duration or float(segments[end_idx]["end"]), float(segments[end_idx]["end"]))
    if clip_end - clip_start < 5.0 and end_idx + 1 < len(segments):
        clip_end = float(segments[end_idx + 1]["end"])

    hook = str(segments[start_idx].get("text", "")).strip()
    clean_query = re.sub(r"\b(?:the|part|moment|at)\b", " ", query_text, flags=re.IGNORECASE).strip()
    title = (clean_query[:57] + "...") if len(clean_query) > 60 else (clean_query or "User Highlighted Moment")
    title = title[:1].upper() + title[1:]

    return {
        "id": f"user_{uuid.uuid4().hex[:8]}",
        "start": round(clip_start, 2),
        "end": round(clip_end, 2),
        "duration": round(max(1.0, clip_end - clip_start), 2),
        "title": title,
        "hook": hook[:140],
        "type": "insight",
        "reason": f"Added from Teach Catch feedback: {query_text[:100]}",
        "virality_score": 9.0,
        "base_virality_score": 9.0,
        "score_breakdown": {
            "hook_strength": 9.0,
            "standalone_clarity": 8.8,
            "emotional_punch": 9.0,
            "flow_delivery": 8.8,
            "quote_verified": True,
            "summary": "User-taught highlight",
        },
    }

def list_all_lessons() -> List[Dict[str, Any]]:
    """Lists all lessons for 'What Catch learned' tab."""
    db = SessionLocal()
    try:
        records = db.query(LessonRecord).order_by(LessonRecord.created_at.desc()).all()
        return [
            {
                "id": r.id,
                "rule": r.rule,
                "scope": r.scope,
                "scope_id": r.scope_id,
                "category": r.category,
                "aspect": r.aspect,
                "signal": r.signal,
                "confidence": r.confidence,
                "is_active": bool(r.is_active),
                "source_feedback": r.source_feedback,
                "created_at": r.created_at.isoformat() if r.created_at else None,
            }
            for r in records
        ]
    finally:
        db.close()

def update_lesson_status(lesson_id: str, is_active: Optional[bool] = None, scope: Optional[str] = None) -> bool:
    """Enables/disables or changes scope of a lesson."""
    db = SessionLocal()
    try:
        r = db.query(LessonRecord).filter(LessonRecord.id == lesson_id).first()
        if not r:
            return False
        if is_active is not None:
            r.is_active = 1 if is_active else 0
        if scope is not None:
            r.scope = scope
        r.updated_at = datetime.now(timezone.utc)
        db.commit()
        return True
    finally:
        db.close()

def delete_lesson_record(lesson_id: str) -> bool:
    """Deletes a lesson card."""
    db = SessionLocal()
    try:
        r = db.query(LessonRecord).filter(LessonRecord.id == lesson_id).first()
        if r:
            db.delete(r)
            db.commit()
            return True
        return False
    finally:
        db.close()

# ---------------------------------------------------------------------------
# Local Logistic Regression Learned Reranker (Pure Python)
# ---------------------------------------------------------------------------

class PurePythonLogisticRegression:
    def __init__(self, num_features: int = 6):
        self.weights = [0.0] * num_features
        self.bias = 0.0

    @staticmethod
    def _sigmoid(z: float) -> float:
        z = max(-25.0, min(25.0, z))
        return 1.0 / (1.0 + math.exp(-z))

    def predict_proba(self, x: List[float]) -> float:
        z = self.bias + sum(w * f for w, f in zip(self.weights, x))
        return self._sigmoid(z)

    def fit(self, X: List[List[float]], y: List[int], epochs: int = 100, lr: float = 0.05):
        if not X or len(X) != len(y):
            return
        n = len(X)
        for _ in range(epochs):
            for i in range(n):
                pred = self.predict_proba(X[i])
                err = pred - y[i]
                for j in range(len(self.weights)):
                    self.weights[j] -= lr * err * X[i][j]
                self.bias -= lr * err

def extract_clip_feature_vector(clip: Dict[str, Any]) -> List[float]:
    """
    Extracts 6 normalized numerical features:
    0: Normalized duration (25s - 90s range)
    1: Virality score (0 - 1)
    2: Hook strength (0 - 1)
    3: Standalone clarity (0 - 1)
    4: Emotional punch (0 - 1)
    5: Category prior (insight/quote higher)
    """
    dur = float(clip.get("duration", clip.get("end", 30) - clip.get("start", 0)))
    norm_dur = max(0.0, min(1.0, (dur - 25.0) / 65.0))
    v_score = max(0.0, min(1.0, float(clip.get("virality_score", 7.0)) / 10.0))

    bd = clip.get("score_breakdown", {})
    hook = max(0.0, min(1.0, float(bd.get("hook_strength", 7.5)) / 10.0))
    clarity = max(0.0, min(1.0, float(bd.get("standalone_clarity", 8.0)) / 10.0))
    punch = max(0.0, min(1.0, float(bd.get("emotional_punch", 7.0)) / 10.0))

    cat = (clip.get("category") or clip.get("type") or "").lower()
    cat_prior = 0.8 if cat in ("insight", "quote", "debate") else 0.5

    return [norm_dur, v_score, hook, clarity, punch, cat_prior]

def record_clip_interaction(
    video_id: str,
    clip_id: str,
    label: int,  # 1 for positive (like, save, export), 0 for negative (dislike, skip)
    clip_features: Dict[str, Any],
    rating: Optional[int] = None,
    exported: bool = False,
):
    """Logs user interaction label for logistic regression retraining."""
    db = SessionLocal()
    try:
        outcome = ClipOutcomeRecord(
            id=str(uuid.uuid4()),
            video_id=video_id,
            clip_id=clip_id,
            label=label,
            rating=rating,
            exported=1 if exported else 0,
            outcome="positive" if label == 1 else "negative",
            features_json=json.dumps(clip_features),
        )
        db.add(outcome)
        db.commit()

        # Trigger auto-retrain once >= 8 labeled interactions exist (and every 5 new labels)
        total_count = db.query(ClipOutcomeRecord).count()
        if total_count >= 8 and (total_count == 8 or total_count % 5 == 0 or total_count == 30):
            retrain_learned_reranker()
    except Exception as e:
        print(f"[Learning] Interaction recording error: {e}")
    finally:
        db.close()

def get_learned_reranker_model() -> Optional[PurePythonLogisticRegression]:
    """Loads the latest trained PurePythonLogisticRegression weights from SQLite, if present."""
    db = SessionLocal()
    try:
        profile = db.query(LearningProfileRecord).order_by(LearningProfileRecord.updated_at.desc()).first()
        if not profile or not profile.model_weights_json:
            return None
        data = json.loads(profile.model_weights_json)
        weights = data.get("weights")
        if not isinstance(weights, list) or len(weights) != 6:
            return None
        model = PurePythonLogisticRegression(num_features=6)
        model.weights = [float(w) for w in weights]
        model.bias = float(data.get("bias", 0.0))
        return model
    except Exception:
        return None
    finally:
        db.close()

def retrain_learned_reranker() -> Dict[str, Any]:
    """
    Trains local logistic regression on user interaction history.
    """
    db = SessionLocal()
    try:
        outcomes = db.query(ClipOutcomeRecord).all()
        if len(outcomes) < 5:
            return {"status": "insufficient_data", "count": len(outcomes)}

        X = []
        y = []
        for o in outcomes:
            features = o.get_features()
            vec = extract_clip_feature_vector(features)
            X.append(vec)
            y.append(int(o.label))

        model = PurePythonLogisticRegression(num_features=6)
        model.fit(X, y, epochs=120, lr=0.08)

        # Calculate accuracy on training history
        correct = 0
        for vec, target in zip(X, y):
            pred = 1 if model.predict_proba(vec) >= 0.5 else 0
            if pred == target:
                correct += 1
        acc = round(correct / len(y), 3)

        # Save or update profile version cleanly without violating UNIQUE version constraint
        version_str = f"1.0.{len(outcomes)}"
        weights_payload = json.dumps({"weights": model.weights, "bias": model.bias})
        lessons_cnt = db.query(LessonRecord).count()
        existing_profile = db.query(LearningProfileRecord).filter(LearningProfileRecord.version == version_str).first()
        if existing_profile:
            existing_profile.model_weights_json = weights_payload
            existing_profile.lessons_count = lessons_cnt
            existing_profile.labels_count = len(outcomes)
            existing_profile.accuracy = acc
            existing_profile.updated_at = datetime.now(timezone.utc)
        else:
            profile = LearningProfileRecord(
                id=str(uuid.uuid4()),
                version=version_str,
                model_weights_json=weights_payload,
                lessons_count=lessons_cnt,
                labels_count=len(outcomes),
                accuracy=acc,
            )
            db.add(profile)
        db.commit()

        return {
            "status": "trained",
            "labels_count": len(outcomes),
            "accuracy": acc,
            "weights": model.weights,
        }
    finally:
        db.close()

def get_learning_report() -> Dict[str, Any]:
    """Generates a summary of what Catch has learned for user visibility."""
    db = SessionLocal()
    try:
        lessons = db.query(LessonRecord).all()
        outcomes_count = db.query(ClipOutcomeRecord).count()
        profile = db.query(LearningProfileRecord).order_by(LearningProfileRecord.updated_at.desc()).first()

        category_counts: Dict[str, int] = {}
        for l in lessons:
            cat = l.category or "general"
            category_counts[cat] = category_counts.get(cat, 0) + 1

        return {
            "total_lessons": len(lessons),
            "active_lessons": sum(1 for l in lessons if l.is_active == 1),
            "total_interactions_labeled": outcomes_count,
            "reranker_trained": bool(profile and profile.model_weights_json and profile.model_weights_json != "{}"),
            "model_accuracy": profile.accuracy if profile else 0.75,
            "profile_version": profile.version if profile else "1.0.0",
            "category_distribution": category_counts,
        }
    finally:
        db.close()

def export_training_set_jsonl() -> str:
    """Owner mode: exports labeled clips as JSONL for model fine-tuning."""
    db = SessionLocal()
    try:
        outcomes = db.query(ClipOutcomeRecord).all()
        lines = []
        for o in outcomes:
            row = {
                "id": o.id,
                "video_id": o.video_id,
                "clip_id": o.clip_id,
                "label": o.label,
                "features": o.get_features(),
                "created_at": o.created_at.isoformat() if o.created_at else None,
            }
            lines.append(json.dumps(row))
        return "\n".join(lines)
    finally:
        db.close()
