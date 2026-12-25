import json
import math
import re
import time
from pathlib import Path
from typing import Dict, Any, List, Optional
from collections import Counter
from backend.config import FEEDBACK_DIR

EVENTS_FILE = FEEDBACK_DIR / "events.jsonl"
PROFILE_FILE = FEEDBACK_DIR / "profile.json"

STOPWORDS = {
    "the", "and", "a", "an", "in", "on", "at", "for", "with", "about",
    "to", "from", "by", "of", "is", "are", "was", "were", "this", "that",
    "it", "i", "you", "he", "she", "we", "they", "my", "your", "his", "her",
    "what", "why", "how", "when", "where", "who", "so", "if", "or", "but",
}

ALL_CATEGORIES = ["story", "insight", "opinion", "lesson", "funny", "roast", "teaching"]

def _compute_category_weights(counter: Counter) -> Dict[str, float]:
    """
    Computes normalized continuous learning multipliers [0.55, 1.45] for each category
    based on empirical positive signals (downloads, saves, thumbs up) vs rejections.
    """
    weights = {}
    pos_sum = sum(max(0, counter[c]) for c in ALL_CATEGORIES)
    avg_pts = (pos_sum / len(ALL_CATEGORIES)) if pos_sum > 0 else 1.0

    for c in ALL_CATEGORIES:
        score = counter[c]
        if pos_sum == 0:
            weights[c] = 1.0
        elif score >= 0:
            # Positive affinity: scale from baseline 1.0 up to 1.40 (+40% boost)
            delta = (score - avg_pts) / max(2.0, avg_pts * 1.5)
            weights[c] = round(max(0.75, min(1.40, 1.0 + (delta * 0.35))), 3)
        else:
            # Negative affinity: penalty down to 0.55 (-45% demotion)
            weights[c] = round(max(0.55, 1.0 + (score * 0.05)), 3)
    return weights

def log_event(event_type: str, data: Dict[str, Any]) -> Dict[str, Any]:
    """Logs a user interaction event and updates the learned creator profile."""
    record = {
        "event": event_type,
        "timestamp": time.time(),
        "data": data,
    }

    try:
        with open(EVENTS_FILE, "a", encoding="utf-8") as f:
            f.write(json.dumps(record) + "\n")
    except Exception as e:
        print(f"[Feedback] Failed to write event: {e}")

    # Re-aggregate profile
    return update_profile()

def get_learning_profile() -> Dict[str, Any]:
    """Returns the current learned creator profile."""
    if PROFILE_FILE.is_file():
        try:
            with open(PROFILE_FILE, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            pass
    return update_profile()

def update_profile() -> Dict[str, Any]:
    """Aggregates all recorded user events into a learned profile."""
    events = []
    if EVENTS_FILE.is_file():
        try:
            with open(EVENTS_FILE, "r", encoding="utf-8") as f:
                for line in f:
                    line = line.strip()
                    if line:
                        try:
                            events.append(json.loads(line))
                        except Exception:
                            continue
        except Exception:
            pass

    durations: List[float] = []
    duration_deltas: List[float] = []
    start_deltas: List[float] = []
    category_counter: Counter = Counter()
    positive_words_counter: Counter = Counter()
    negative_words_counter: Counter = Counter()
    manual_clips: List[Dict[str, Any]] = []
    rejected_clips: List[Dict[str, Any]] = []
    downloaded_clips: List[Dict[str, Any]] = []

    for ev in events:
        etype = ev.get("event")
        d = ev.get("data", {})

        # 1. Clip adjustments (strong signal of preferred length and lead-in)
        if etype == "clip_adjusted":
            new_dur = float(d.get("new_duration") or d.get("newDuration") or 0)
            old_dur = float(d.get("old_duration") or d.get("oldDuration") or 0)
            if new_dur > 0:
                durations.append(new_dur)
            if old_dur > 0 and new_dur > 0:
                duration_deltas.append(new_dur - old_dur)

            old_start = float(d.get("old_start") or d.get("oldStart") or 0)
            new_start = float(d.get("new_start") or d.get("newStart") or 0)
            if old_start > 0 and new_start > 0:
                # If new_start < old_start, user expanded the hook start
                start_deltas.append(old_start - new_start)

            cat = str(d.get("type") or d.get("clipType") or "").lower()
            if cat:
                category_counter[cat] += 2

        # 2. Clip downloaded (highest positive intent - our primary North Star metric)
        elif etype in ("clip_downloaded", "download", "export"):
            dur = float(d.get("duration") or 0)
            if dur > 0:
                # Triple-weight in duration distribution so downloads strongly anchor target clip duration
                durations.extend([dur, dur, dur])
            cat = str(d.get("type") or d.get("clipType") or "").lower()
            if cat:
                # 12-point category boost (highest in system, 3x thumbs_up)
                category_counter[cat] += 12

            title = str(d.get("title") or d.get("clipTitle") or "")
            hook = str(d.get("hook") or "")
            _extract_keywords(f"{title} {hook}", positive_words_counter)

            downloaded_clips.append({
                "title": title[:60],
                "type": cat,
                "hook": hook[:120],
                "duration": round(dur, 1) if dur > 0 else None,
                "timestamp": ev.get("timestamp", time.time()),
            })

        # 3. Explicit Thumbs Up / Save (positive endorsement)
        elif etype in ("thumbs_up", "save"):
            dur = float(d.get("duration") or 0)
            if dur > 0:
                durations.append(dur)
            cat = str(d.get("type") or d.get("clipType") or "").lower()
            if cat:
                category_counter[cat] += 4

            title = str(d.get("title") or d.get("clipTitle") or "")
            hook = str(d.get("hook") or "")
            _extract_keywords(f"{title} {hook}", positive_words_counter)

        # 4. Explicit Thumbs Down / Skip (negative rejection)
        elif etype in ("thumbs_down", "skip", "immediate_skip"):
            cat = str(d.get("type") or d.get("clipType") or "").lower()
            if cat:
                category_counter[cat] -= 5

            title = str(d.get("title") or d.get("clipTitle") or "")
            hook = str(d.get("hook") or "")
            _extract_keywords(f"{title} {hook}", negative_words_counter)
            rejected_clips.append({
                "title": title[:60],
                "type": cat,
                "reason": str(d.get("reason", "Rejected by user")),
            })

        # 5. Manual clip created (teaches what AI missed)
        elif etype == "manual_clip_created":
            dur = float(d.get("duration") or 0)
            if dur > 0:
                durations.append(dur)
            cat = str(d.get("type") or d.get("clipType") or "insight").lower()
            category_counter[cat] += 5
            title = str(d.get("title") or d.get("clipTitle") or "")
            hook = str(d.get("hook") or "")
            _extract_keywords(f"{title} {hook}", positive_words_counter)

            manual_clips.append({
                "title": title,
                "duration": round(dur, 1),
                "type": cat,
                "hook": hook,
            })

        # 6. Category filter clicks
        elif etype == "category_filtered":
            cat = str(d.get("category", "")).lower()
            if cat and cat != "all":
                category_counter[cat] += 1

        # 7. Clip previewed
        elif etype == "clip_previewed":
            cat = str(d.get("type") or d.get("clipType") or "").lower()
            if cat:
                category_counter[cat] += 1

    # Calculations
    total_actions = len(events)
    avg_preferred_duration = round(sum(durations) / len(durations), 1) if durations else 45.0
    avg_duration_delta = round(sum(duration_deltas) / len(duration_deltas), 1) if duration_deltas else 0.0
    avg_start_delta = round(sum(start_deltas) / len(start_deltas), 1) if start_deltas else 0.0

    # Duration standard deviation for Gaussian bell-curve scoring
    if len(durations) > 1:
        variance = sum((d - avg_preferred_duration) ** 2 for d in durations) / len(durations)
        duration_std_dev = max(14.0, round(math.sqrt(variance), 1))
    else:
        duration_std_dev = 22.0

    category_weights = _compute_category_weights(category_counter)
    top_categories = [c for c, _ in category_counter.most_common(4)]
    favorite_topics = [w for w, _ in positive_words_counter.most_common(12)]
    negative_topics = [w for w, _ in negative_words_counter.most_common(8)]

    # Tendency explanations for UI and LLM
    tendency_text = "Standard duration"
    if avg_duration_delta > 5.0:
        tendency_text = f"Prefers longer, in-depth clips (+{avg_duration_delta}s avg adjustment)"
    elif avg_duration_delta < -5.0:
        tendency_text = f"Prefers concise, punchy clips ({avg_duration_delta}s avg adjustment)"

    hook_guidance = ""
    if avg_start_delta > 1.5:
        hook_guidance = f"User expands start times by ~{avg_start_delta:.1f}s. Automatically include preceding conversational setup."

    # Concrete learned rules shown in the UI
    learned_rules = []
    if avg_preferred_duration > 65:
        learned_rules.append(f"Prefers long in-depth breakdowns (~{int(avg_preferred_duration)}s) over short snippets.")
    elif avg_preferred_duration < 35:
        learned_rules.append(f"Prefers punchy, high-velocity clips (~{int(avg_preferred_duration)}s).")
    else:
        learned_rules.append(f"Target duration calibrated to ~{int(avg_preferred_duration)}s.")

    top_boosted = [f"{c} ({(w - 1.0) * 100:+.0f}%)" for c, w in sorted(category_weights.items(), key=lambda x: -x[1]) if w > 1.05]
    if top_boosted:
        learned_rules.append(f"Category boosts active: {', '.join(top_boosted[:3])}.")

    penalized = [f"{c} ({(w - 1.0) * 100:+.0f}%)" for c, w in sorted(category_weights.items(), key=lambda x: x[1]) if w < 0.95]
    if penalized:
        learned_rules.append(f"Demoting low-affinity categories: {', '.join(penalized)}.")

    if avg_start_delta > 1.2:
        learned_rules.append(f"AI auto-snapping includes +{avg_start_delta:.1f}s conversational setup buffer.")

    if favorite_topics:
        learned_rules.append(f"Boosting clips containing proven engagement topics: {', '.join(favorite_topics[:6])}.")

    profile = {
        "total_actions": total_actions,
        "total_events": total_actions,
        "preferred_duration": {
            "seconds": avg_preferred_duration,
            "std_dev": duration_std_dev,
            "mode": f"~{int(avg_preferred_duration)}s ({'in-depth' if avg_preferred_duration > 70 else 'short' if avg_preferred_duration < 38 else 'medium'})",
        },
        "duration_delta_avg": avg_duration_delta,
        "duration_adjustments": {
            "avg_delta_seconds": avg_duration_delta,
            "tendency": tendency_text,
        },
        "tendency_text": tendency_text,
        "hook_lead_in": avg_start_delta,
        "hook_guidance": hook_guidance,
        "top_categories": top_categories or ["teaching", "roast", "insight"],
        "category_scores": dict(category_counter),
        "category_affinity": dict(category_counter),
        "category_weights": category_weights,
        "favorite_topics": favorite_topics,
        "negative_topics": negative_topics,
        "learned_rules": learned_rules,
        "downloads_count": len(downloaded_clips),
        "top_downloaded_clips": downloaded_clips[-10:],
        "manual_clips_count": len(manual_clips),
        "recent_manual_clips": manual_clips[-5:],
        "recent_rejected_clips": rejected_clips[-5:],
        "llm_guidance": "",
        "updated_at": time.time(),
    }
    profile["llm_guidance"] = _format_guidance_from_profile(profile)

    try:
        with open(PROFILE_FILE, "w", encoding="utf-8") as f:
            json.dump(profile, f, indent=2)
    except Exception as e:
        print(f"[Feedback] Failed to save profile: {e}")

    return profile

def _extract_keywords(text: str, counter: Counter):
    words = re.findall(r"[a-zA-Z]{3,}", text.lower())
    for w in words:
        if w not in STOPWORDS:
            counter[w] += 1

def _format_guidance_from_profile(prof: Dict[str, Any]) -> str:
    if prof.get("total_events", 0) < 2:
        return ""

    target_dur = prof.get("preferred_duration", 45.0)
    if isinstance(target_dur, dict):
        target_dur = target_dur.get("seconds", 45.0)

    lines = [
        "\nLEARNED CREATOR PREFERENCES (ADAPT TO THIS USER'S STYLE):",
        f"- Target Clip Duration: Aim around {target_dur} seconds (User's historical preference).",
    ]

    if prof.get("duration_delta_avg", 0) > 4.0:
        lines.append("- Depth & Duration: User frequently extends clips. Give ideas room to breathe rather than cutting too early.")
    elif prof.get("duration_delta_avg", 0) < -4.0:
        lines.append("- Punchiness: User trims clips down. Keep moments tight and cut immediately when the core punchline/lesson lands.")

    if prof.get("hook_lead_in", 0) > 2.0:
        lines.append("- Hook Setup: Include 2-4 seconds of preceding context so the hook feels organic.")

    top_cats = prof.get("top_categories", [])
    if top_cats:
        lines.append(f"- Prioritized Categories: Strongly favor [{', '.join(top_cats)}] moments whenever present in the transcript.")

    topics = prof.get("favorite_topics", [])
    if topics:
        lines.append(f"- Topics Of Proven Interest: Prioritize sections discussing: {', '.join(topics)}.")

    downloads = prof.get("top_downloaded_clips", [])
    if downloads:
        lines.append("- PROVEN BESTSELLERS (Moments the creator actually downloaded and exported - Our Highest Standard):")
        lines.append("  Extract moments that match the pacing, hook strength, and high insight density of these downloaded winners:")
        for dw in downloads[-4:]:
            dur_str = f", {dw['duration']}s" if dw.get("duration") else ""
            hook_str = f" | Hook: \"{dw['hook']}\"" if dw.get("hook") else ""
            lines.append(f"  * \"{dw['title']}\" ({dw['type']}{dur_str}){hook_str}")

    manuals = prof.get("recent_manual_clips", [])
    if manuals:
        lines.append("- Style Examples of moments this user manually selected in past videos:")
        for m in manuals[-3:]:
            lines.append(f"  * \"{m['title']}\" ({m['duration']}s, {m['type']})")

    rejected = prof.get("recent_rejected_clips", [])
    if rejected:
        lines.append("- Patterns User Disliked / Thumbs-Downed (AVOID generating clips matching these):")
        for r in rejected[-3:]:
            lines.append(f"  * Avoid \"{r['title']}\" ({r['type']})")

    return "\n".join(lines) + "\n"

def get_llm_guidance() -> str:
    """Generates prompt guidance that teaches the Groq LLM the user's specific editing style."""
    prof = get_learning_profile()
    return _format_guidance_from_profile(prof)

def get_learned_feature_weights() -> Dict[str, Any]:
    """Returns the continuous learning weights used by ranking and snapping algorithms."""
    prof = get_learning_profile()
    pref_dur = prof.get("preferred_duration", {})
    if isinstance(pref_dur, dict):
        target_dur = float(pref_dur.get("seconds", 45.0) or 45.0)
        std_dev = float(pref_dur.get("std_dev", 20.0) or 20.0)
    else:
        target_dur = float(pref_dur or 45.0)
        std_dev = 20.0

    return {
        "category_weights": prof.get("category_weights", {}),
        "target_duration": target_dur,
        "duration_std_dev": std_dev,
        "hook_lead_in": float(prof.get("hook_lead_in", 0.0) or 0.0),
        "favorite_topics": prof.get("favorite_topics", []),
        "negative_topics": prof.get("negative_topics", []),
    }

