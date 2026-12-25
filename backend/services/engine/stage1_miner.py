"""
Stage 1: Dual Candidate Mining (Body Candidates + Hook Bank) & Audience Lock.
- Supports optional audience_niche avatar (or auto-infers from video title/description).
- Extracts BOTH:
  1) body_candidates hitting 1+ of the 6 Viral Pillars (steps, tools, content_ideas,
     tips_tricks, money_business, techniques) while valuing beginner-accessible insights
     and rejecting Q&A banter, context-less name-drops, and bloated >40s takes.
  2) hook_bank: standalone 2.5-6.0s high-curiosity opening lines usable for stitching.
- Exposes both mine_candidate_windows_dual() -> {"body_candidates", "hook_bank", "audience_niche"}
  and mine_candidate_windows() for backward compatibility.
"""

from concurrent.futures import ThreadPoolExecutor, as_completed
import threading
from typing import List, Dict, Any, Optional, Tuple

from backend.services.cache_manager import get_settings
from backend.services.feedback import get_llm_guidance
from backend.services.moments import _call_groq_resilient

VIRAL_PILLARS = (
    "steps",
    "tools",
    "content_ideas",
    "tips_tricks",
    "money_business",
    "techniques",
)

MINER_SYSTEM_PROMPT = """You are an elite short-form viral producer and retention scientist for Reels, Shorts, and TikTok.
Your job is to mine high-performing raw building blocks from a long video transcript in TWO separate lists:

1. "body_candidates" — Standalone 18–42s (up to 55s ONLY if it is a rapid 5–7 item list) value segments that hit AT LEAST ONE of the 6 Viral Pillars:
   - steps: Numbered frameworks or multi-step processes ("two advantages", "step 1/2/3").
   - tools: Specific apps, AI tools, software, gear, or named resources.
   - content_ideas: Actionable creative formats, content concepts, or repeatable angles.
   - tips_tricks: Tactical shortcuts, hacks, workflows, or quick wins.
   - money_business: Revenue, clients, jobs, pricing, monetization, career ROI (even if "money" is never spoken).
   - techniques: Non-obvious methods, psychological principles, or counter-intuitive frameworks.

   BODY QUALITY RULES:
   - COLD-VIEWER CONTEXT RULE: A clip MUST establish its subject/topic in the first 1–2 sentences. NEVER start a clip mid-sentence, lowercase, or with a dangling continuation ("And...", "But...", "So...", "I mean...", "Yeah...", "in these...", "spending more on it"). If the payoff answers a question or refers back to an earlier noun ("it", "that", "this", "they"), pull `start` backward to include the full setup sentence or question that introduces the subject.
   - HIGH-RETENTION PAYOFF SIGNAL: Strongly prioritize moments with concrete numbers/metrics (e.g. "$1B", "2% fee", "724 startups", "94 NPS"), contrarian beliefs, emotional turning points, sharp analogies, or repeatable playbooks over generic advice or small talk.
   - COMPLETE SENTENCE ENDINGS: Always end on a finished sentence/payoff (never cut mid-thought or mid-list item).
   - Value beginner-accessible & knowledge-gap insights (explain "why" cleanly; don't skip fundamentals just because an expert knows them).
   - REJECT audience Q&A / live-chat banter, inside jokes, context-less praise of unknown people/testimonials, and sprawling explanations that cannot land in <45s.
   - Tag `viral_pillars` (array of 1+ pillar strings from the 6 above).
   - Tag `has_native_hook` (bool): true ONLY if the exact opening sentence creates instant curiosity/tension without preamble.
   - Tag `is_dense_list` (bool) and `list_items` (`[{"label": "...", "start": 10.0, "end": 18.0}]`) if the speaker rapidly enumerates 3+ distinct steps/tools/tips.

2. "hook_bank" — Standalone 2.5 to 6.0 second high-curiosity, high-energy opening lines from ANYWHERE in this window (bold claims, counter-intuitive psychology, relatable analogies, "There's one trick...") that could serve as a cold-open hook stitched onto a valuable body segment elsewhere in the video.

Use exact decimal seconds from the [start - end] transcript tags.
If this excerpt is short or contains no strong standalone moment, return valid JSON with empty arrays: {"body_candidates": [], "hook_bank": []}. Never refuse in prose.
OUTPUT ONLY VALID JSON matching this schema:
{
  "body_candidates": [
    {
      "start": 12.5,
      "end": 44.0,
      "title": "Short working title",
      "hook": "Exact spoken words starting the clip",
      "type": "teaching",
      "viral_pillars": ["techniques", "money_business"],
      "has_native_hook": false,
      "is_dense_list": false,
      "list_items": [],
      "reason": "Why a cold viewer saves/shares this",
      "evidence_quote": "Verbatim quote from inside the clip"
    }
  ],
  "hook_bank": [
    {
      "start": 184.0,
      "end": 188.4,
      "hook_text": "Exact high-curiosity 2.5-6s spoken hook line",
      "topic_tags": ["editing", "retention"],
      "viral_pillars": ["techniques"]
    }
  ]
}"""


def resolve_audience_niche(
    audience_niche: Optional[str] = None,
    video_title: Optional[str] = None,
    video_description: Optional[str] = None,
) -> str:
    """
    Resolves effective audience/niche avatar from explicit parameter, saved settings.json,
    or auto-inference from video title/description.
    """
    if audience_niche and audience_niche.strip():
        return audience_niche.strip()

    try:
        saved = get_settings().get("audience_niche", "")
        if isinstance(saved, str) and saved.strip():
            return saved.strip()
    except Exception:
        pass

    title = (video_title or "").strip()
    desc = (video_description or "").strip()
    if title:
        clean_title = title.split("|")[0].split("—")[0].split("-")[0].strip()
        if clean_title:
            return f"Viewers interested in {clean_title[:80]}"
    if desc:
        first_line = desc.splitlines()[0].strip()[:80]
        if first_line:
            return f"Viewers interested in {first_line}"
    return "General high-retention short-form viewers"


def _normalize_viral_pillars(raw: Any) -> List[str]:
    if not isinstance(raw, list):
        return []
    out: List[str] = []
    for item in raw:
        slug = str(item or "").strip().lower().replace("-", "_").replace(" ", "_")
        alias = {
            "step": "steps",
            "framework": "steps",
            "tool": "tools",
            "software": "tools",
            "content": "content_ideas",
            "ideas": "content_ideas",
            "tip": "tips_tricks",
            "tips": "tips_tricks",
            "tricks": "tips_tricks",
            "money": "money_business",
            "business": "money_business",
            "roi": "money_business",
            "technique": "techniques",
            "method": "techniques",
        }.get(slug, slug)
        if alias in VIRAL_PILLARS and alias not in out:
            out.append(alias)
    return out


def mine_candidate_windows_dual(
    sentences: List[Dict[str, Any]],
    duration: float,
    client: Any,
    config: Dict[str, Any],
    active_lessons: Optional[List[str]] = None,
    job_id: Optional[str] = None,
    video_id: Optional[str] = None,
    window_start_sec: float = 0.0,
    window_end_sec: Optional[float] = None,
    audience_niche: Optional[str] = None,
    video_title: Optional[str] = None,
    video_description: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Dual-output miner: runs overlapping 4-minute windows (45s overlap) through openai/gpt-oss-20b
    (qwen/qwen3.8-27b fallback) with automatic half-splitting on 413 payload errors, and returns:
      {
        "body_candidates": [...],
        "hook_bank": [...],
        "audience_niche": "..."
      }
    """
    resolved_niche = resolve_audience_niche(audience_niche, video_title, video_description)
    if not sentences:
        return {"body_candidates": [], "hook_bank": [], "audience_niche": resolved_niche}

    window_dur = 240.0
    step_dur = 195.0

    miner_cfg = config["pipeline"]["miner"]
    primary_model = miner_cfg.get("model", "openai/gpt-oss-20b")
    fallback_model = miner_cfg.get("fallback_model", "openai/gpt-oss-120b")
    temperature = float(miner_cfg.get("temperature", 0.2))
    candidate_models = [primary_model]
    if fallback_model and fallback_model != primary_model:
        candidate_models.append(fallback_model)

    lessons_text = ""
    if active_lessons:
        lessons_text = "\n\nAPPLY THESE USER PREFERENCES:\n" + "\n".join(f"- {l}" for l in active_lessons)

    creator_guidance = get_llm_guidance() or ""

    effective_end = min(duration, window_end_sec) if window_end_sec is not None else duration
    body_candidates: List[Dict[str, Any]] = []
    hook_bank: List[Dict[str, Any]] = []
    agg_lock = threading.Lock()

    def _mine_span(w_start: float, w_end: float, depth: int = 0) -> None:
        win_sentences = [
            s for s in sentences
            if s["end"] >= w_start and s["start"] <= w_end
        ]
        if not win_sentences:
            return
        # Fold tiny trailing excerpts (< 40s) instead of asking LLM to mine 5-15 clips from 28s
        # Never skip the sole/opening window (w_start == 0.0) of a short video
        span_sec = float(win_sentences[-1]["end"]) - float(win_sentences[0]["start"])
        if span_sec < 40.0 and depth == 0 and w_start > 0.0:
            return

        transcript_lines = []
        for s in win_sentences:
            tags = []
            if s.get("is_energy_peak"):
                tags.append("PEAK")
            if s.get("is_enumeration"):
                tags.append(f"ENUM:{s.get('enum_label', 'point')}")
            tag_prefix = f" ({', '.join(tags)})" if tags else ""
            transcript_lines.append(f"[{s['start']:.2f}s - {s['end']:.2f}s]{tag_prefix} {s['text']}")

        transcript_block = "\n".join(transcript_lines)
        # Pre-flight split if transcript block is too large for fast Groq TPM window
        if len(transcript_block) > 9500 and (w_end - w_start) > 90.0 and depth < 3:
            mid = round((w_start + w_end) / 2.0, 1)
            _mine_span(w_start, min(w_end, mid + 20.0), depth + 1)
            _mine_span(max(w_start, mid - 20.0), w_end, depth + 1)
            return

        user_prompt = (
            f"Total video duration: {duration:.1f}s.\n"
            f"TARGET AUDIENCE / CREATOR AVATAR: {resolved_niche}\n"
            f"(Downgrade or skip off-niche tangents that would confuse this audience.)\n"
            f"TRANSCRIPT WINDOW ({w_start:.1f}s to {w_end:.1f}s):{lessons_text}\n"
            f"{creator_guidance}\n"
            f"{transcript_block}\n\n"
            f"Return JSON with keys 'body_candidates' and 'hook_bank'."
        )

        try:
            model_contexts = {m: 32000 for m in candidate_models}
            raw_items = _call_groq_resilient(
                client=client,
                candidate_models=candidate_models,
                model_contexts=model_contexts,
                transcript_text=transcript_block,
                duration=duration,
                job_id=job_id,
                video_id=video_id,
                system_prompt=MINER_SYSTEM_PROMPT,
                user_prompt_override=user_prompt,
                stage="mining",
                temperature=temperature,
            )

            for item in raw_items:
                if not isinstance(item, dict):
                    continue
                role = item.pop("_mining_role", "body")
                if role == "hook_bank" or ("hook_text" in item and "end" in item and "body_candidates" not in item and "reason" not in item):
                    h_start = float(item.get("start", 0.0))
                    h_end = float(item.get("end", h_start + 3.5))
                    if h_end <= h_start:
                        h_end = h_start + 3.5
                    with agg_lock:
                        hook_bank.append({
                            "id": f"hk_{len(hook_bank)}_{int(h_start * 10)}",
                            "start": round(h_start, 2),
                            "end": round(min(h_end, h_start + 7.5), 2),
                            "hook_text": str(item.get("hook_text") or item.get("hook") or item.get("title") or "").strip(),
                            "topic_tags": [str(t).lower().strip() for t in (item.get("topic_tags") or []) if t],
                            "viral_pillars": _normalize_viral_pillars(item.get("viral_pillars")),
                            "tier": "red",
                            "window_start": w_start,
                            "window_end": w_end,
                        })
                    continue

                item["window_start"] = w_start
                item["window_end"] = w_end
                raw_cat = item.get("type") or item.get("category") or "insight"
                item["category"] = str(raw_cat).lower().strip()
                item["type"] = item["category"]
                item["viral_pillars"] = _normalize_viral_pillars(item.get("viral_pillars"))
                if not item["viral_pillars"]:
                    if item["category"] == "teaching":
                        item["viral_pillars"] = ["techniques"]
                item["has_native_hook"] = bool(item.get("has_native_hook", True))
                list_items = item.get("list_items") if isinstance(item.get("list_items"), list) else []
                item["list_items"] = list_items
                item["is_dense_list"] = bool(item.get("is_dense_list") or len(list_items) >= 4)
                item["audience_niche"] = resolved_niche
                with agg_lock:
                    body_candidates.append(item)

        except Exception as e:
            err_s = str(e)
            if ("413" in err_s or "too large" in err_s.lower()) and (w_end - w_start) > 90.0 and depth < 3:
                mid = round((w_start + w_end) / 2.0, 1)
                _mine_span(w_start, min(w_end, mid + 20.0), depth + 1)
                _mine_span(max(w_start, mid - 20.0), w_end, depth + 1)
                return
            print(f"[Miner] Window {w_start}-{w_end} warning: {e}")

    windows: List[Tuple[float, float]] = []
    window_start = max(0.0, window_start_sec)
    while window_start < effective_end:
        window_end = min(effective_end, window_start + window_dur)
        windows.append((window_start, window_end))
        window_start += step_dur
        if window_end >= effective_end:
            break

    if len(windows) <= 1:
        for ws, we in windows:
            _mine_span(ws, we, depth=0)
    else:
        max_workers = min(2, len(windows))
        with ThreadPoolExecutor(max_workers=max_workers) as pool:
            futs = [pool.submit(_mine_span, ws, we, 0) for ws, we in windows]
            for fut in as_completed(futs):
                try:
                    fut.result()
                except Exception as ex:
                    print(f"[Miner] Parallel window error: {ex}")

    # Deduplicate heavily overlapping mined candidates from the 45s overlap
    deduped_candidates: List[Dict[str, Any]] = []
    for cand in sorted(body_candidates, key=lambda x: float(x.get("start", 0.0))):
        cs = float(cand.get("start", 0.0))
        ce = float(cand.get("end", cs + 20.0))
        if any(
            max(0.0, min(ce, float(p.get("end", 0.0))) - max(cs, float(p.get("start", 0.0))))
            / max(1.0, min(ce - cs, float(p.get("end", 0.0)) - float(p.get("start", 0.0))))
            > 0.65
            for p in deduped_candidates
        ):
            continue
        deduped_candidates.append(cand)

    # Deduplicate hook_bank entries with near-identical starts
    deduped_hooks: List[Dict[str, Any]] = []
    for hk in sorted(hook_bank, key=lambda x: x["start"]):
        if not hk["hook_text"]:
            continue
        if any(abs(hk["start"] - prev["start"]) < 2.0 for prev in deduped_hooks):
            continue
        deduped_hooks.append(hk)

    return {
        "body_candidates": deduped_candidates,
        "hook_bank": deduped_hooks,
        "audience_niche": resolved_niche,
    }


def mine_candidate_windows(
    sentences: List[Dict[str, Any]],
    duration: float,
    client: Any,
    config: Dict[str, Any],
    active_lessons: Optional[List[str]] = None,
    job_id: Optional[str] = None,
    video_id: Optional[str] = None,
    window_start_sec: float = 0.0,
    window_end_sec: Optional[float] = None,
    audience_niche: Optional[str] = None,
    video_title: Optional[str] = None,
    video_description: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """Backward-compatible wrapper returning body_candidates directly."""
    res = mine_candidate_windows_dual(
        sentences=sentences,
        duration=duration,
        client=client,
        config=config,
        active_lessons=active_lessons,
        job_id=job_id,
        video_id=video_id,
        window_start_sec=window_start_sec,
        window_end_sec=window_end_sec,
        audience_niche=audience_niche,
        video_title=video_title,
        video_description=video_description,
    )
    return res["body_candidates"]


def format_sec(sec: float) -> str:
    m = int(sec // 60)
    s = int(sec % 60)
    return f"{m:02d}:{s:02d}"
