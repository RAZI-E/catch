"""
Stage 3: Data-Driven Rubric Judge & Evidence Verification.
- Evaluates candidates using the configured Judge LLM (openai/gpt-oss-120b) when available,
  with acoustic & structural heuristic fallback.
- Scores every candidate on the 6-dimension short-form rubric from models.yaml:
  - hook_strength (0.25)
  - pillar_compounding (0.20) — rewards 2+ viral pillars & high save/share utility
  - shortform_tightness (0.20) — penalizes fluff, slow pacing, and net duration > 40s (unless is_dense_list)
  - standalone_clarity (0.15) — hard penalty for context-dependent references / cold confusion
  - audience_alignment (0.10) — match to optional audience_niche avatar
  - emotional_delivery (0.10) — vocal energy peaks & punch
- Assigns visual tier marker ("green" | "orange") plus save_share_score (1-10) & pillar_count.
- Quoted evidence verification via fuzzy similarity + pairwise tournament tie-breaker.
"""

import json
import re
import time
import difflib
from typing import List, Dict, Any, Optional, Tuple

from backend.services.logger import log_llm_call
from backend.services.rate_limiter import estimate_tokens, wait_for_rate_budget

JUDGE_SYSTEM_PROMPT = """You are a strict short-form Reels/Shorts/TikTok viral judge.
Score each candidate clip from 1.0 to 10.0 on six data-driven dimensions:
- hook_score: Strength of the first 3 seconds (curiosity, tension, cold-open hook).
- pillar_compounding_score: Utility & save/share appeal across the 6 pillars (steps, tools, content_ideas, tips_tricks, money_business, techniques). Clips hitting 2+ pillars score 8.5+.
- tightness_score: Fast pacing, zero fluff, clean edits, <= 40s (unless a rapid dense list).
- clarity_score: COLD-START CONTEXT TEST — Would a stranger scrolling Reels immediately know what specific thing/topic is being discussed? Heavily penalize clips opening mid-thought with unresolved pronouns ("it", "that", "spending more on it"), missing setup questions, chat Q&A banter, or unknown name-drops. Reward clips that include crisp 3–8 second setup context before the payoff.
- audience_score: Alignment with the target audience avatar.
- delivery_score: Vocal energy, conviction, and emotional punch.

Also return:
- save_share_score: 1.0 to 10.0 estimate of Bookmark/DM-share likelihood.
- pillar_count: Integer count of distinct viral pillars hit.
- evidence_quote: Short verbatim quote (5-15 words) copied EXACTLY from the transcript.

Output ONLY valid JSON:
{
  "judgments": [
    {
      "idx": 0,
      "hook_score": 8.9,
      "pillar_compounding_score": 8.6,
      "tightness_score": 8.8,
      "clarity_score": 8.5,
      "audience_score": 8.7,
      "delivery_score": 8.4,
      "save_share_score": 8.7,
      "pillar_count": 2,
      "evidence_quote": "verbatim quote from transcript"
    }
  ]
}"""


def verify_evidence_quote(quote: str, transcript: str) -> Tuple[float, bool]:
    """
    Checks if the model's evidence quote actually exists in the transcript text
    using fuzzy similarity. Returns (similarity_ratio, is_verified).
    """
    if not quote or not transcript:
        return 0.0, False

    clean_quote = re.sub(r"[^\w\s]", "", quote.lower()).strip()
    clean_transcript = re.sub(r"[^\w\s]", "", transcript.lower()).strip()

    if clean_quote in clean_transcript:
        return 1.0, True

    quote_words = clean_quote.split()
    if not quote_words:
        return 0.0, False

    window_size = len(quote_words)
    transcript_words = clean_transcript.split()

    best_ratio = 0.0
    for i in range(max(1, len(transcript_words) - window_size + 1)):
        window = " ".join(transcript_words[i:i + window_size])
        ratio = difflib.SequenceMatcher(None, clean_quote, window).ratio()
        if ratio > best_ratio:
            best_ratio = ratio
        if best_ratio > 0.85:
            return best_ratio, True

    return best_ratio, best_ratio >= 0.75


def _parse_json_lenient(raw: str) -> Dict[str, Any]:
    t = (raw or "").strip()
    t = re.sub(r"^```(?:json)?\s*", "", t, flags=re.IGNORECASE)
    t = re.sub(r"\s*```$", "", t)
    try:
        return json.loads(t)
    except Exception:
        m = re.search(r"\{[\s\S]*\}", t)
        if m:
            return json.loads(m.group(0))
        return {}


def _create_judge_completion(
    client: Any,
    model: str,
    temperature: float,
    max_tokens: int,
    system_prompt: str,
    user_prompt: str,
) -> Any:
    kwargs: Dict[str, Any] = {
        "model": model,
        "temperature": temperature,
        "max_tokens": max_tokens,
        "response_format": {"type": "json_object"},
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ],
    }
    if "gpt-oss" in model.lower():
        try:
            return client.chat.completions.create(**kwargs, reasoning_effort="low")
        except TypeError:
            pass
    return client.chat.completions.create(**kwargs)


def judge_candidates_with_llm(
    candidates: List[Dict[str, Any]],
    client: Any,
    config: Dict[str, Any],
    active_lessons: Optional[List[str]] = None,
    job_id: Optional[str] = None,
    video_id: Optional[str] = None,
    max_to_judge: int = 20,
    audience_niche: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """
    Calls the configured Judge LLM (openai/gpt-oss-120b, qwen/qwen3.8-27b fallback) in
    focused batches of 5 candidates to prevent reasoning-token exhaustion / json_validate_failed
    and produce calibrated 6-axis rubric sub-scores and verbatim evidence quotes.
    """
    if not candidates or client is None:
        return candidates

    judge_cfg = config.get("pipeline", {}).get("judge", {})
    primary_model = judge_cfg.get("model", "openai/gpt-oss-120b")
    fallback_model = judge_cfg.get("fallback_model", "qwen/qwen3.8-27b")
    temperature = float(judge_cfg.get("temperature", 0.1))
    max_tokens = max(4000, int(judge_cfg.get("max_tokens", 5000)))
    models_to_try = [primary_model]
    if fallback_model and fallback_model != primary_model:
        models_to_try.append(fallback_model)

    pool = list(candidates[:max_to_judge])
    rest = list(candidates[max_to_judge:])

    lessons_note = ""
    if active_lessons:
        lessons_note = "\nACTIVE USER PREFERENCES (factor into scoring):\n" + "\n".join(f"- {l}" for l in active_lessons)

    niche_line = f"\nTARGET AUDIENCE AVATAR: {audience_niche}" if audience_niche else ""

    batch_size = 5
    for b_start in range(0, len(pool), batch_size):
        batch = pool[b_start:b_start + batch_size]
        items_payload = []
        for local_idx, c in enumerate(batch):
            items_payload.append({
                "idx": local_idx,
                "title": c.get("title", ""),
                "category": c.get("category") or c.get("type", "insight"),
                "viral_pillars": c.get("viral_pillars", []),
                "net_duration_sec": c.get("net_duration", c.get("duration", 0)),
                "is_dense_list": bool(c.get("is_dense_list", False)),
                "is_stitched": bool(c.get("is_stitched", False)),
                "peak_energy_zscore": c.get("peak_energy_zscore", 0.0),
                "hook": c.get("hook", ""),
                "transcript": (c.get("transcript_text") or "")[:950],
            })

        user_prompt = (
            f"Score these {len(items_payload)} candidate clips strictly.{niche_line}{lessons_note}\n\n"
            f"CANDIDATES:\n{json.dumps(items_payload, ensure_ascii=False)}"
        )

        est_tokens = estimate_tokens(JUDGE_SYSTEM_PROMPT + "\n" + user_prompt)

        for model in models_to_try:
            t_start = time.time()
            try:
                wait_for_rate_budget(est_tokens)
                resp = _create_judge_completion(
                    client=client,
                    model=model,
                    temperature=temperature,
                    max_tokens=max_tokens,
                    system_prompt=JUDGE_SYSTEM_PROMPT,
                    user_prompt=user_prompt,
                )
                duration_ms = int((time.time() - t_start) * 1000)
                usage = getattr(resp, "usage", None)
                p_tok = getattr(usage, "prompt_tokens", est_tokens) if usage else est_tokens
                c_tok = getattr(usage, "completion_tokens", 0) if usage else 0

                content = resp.choices[0].message.content or "{}"
                parsed = _parse_json_lenient(content)
                judgments = parsed.get("judgments") or parsed.get("scores") or []

                if isinstance(judgments, list) and judgments:
                    by_idx = {int(j["idx"]): j for j in judgments if isinstance(j, dict) and "idx" in j}
                    for local_idx, cand in enumerate(batch):
                        j = by_idx.get(local_idx)
                        if not j:
                            continue
                        for k in (
                            "hook_score",
                            "pillar_compounding_score",
                            "tightness_score",
                            "clarity_score",
                            "audience_score",
                            "delivery_score",
                            "punch_score",
                            "flow_score",
                            "save_share_score",
                        ):
                            if k in j and j[k] is not None:
                                cand[k] = round(max(1.0, min(10.0, float(j[k]))), 1)
                        if j.get("pillar_count") is not None:
                            cand["pillar_count"] = max(0, int(j["pillar_count"]))
                        if j.get("evidence_quote"):
                            cand["evidence_quote"] = str(j["evidence_quote"]).strip()

                    log_llm_call(
                        model=model,
                        stage="judge",
                        prompt_tokens=p_tok,
                        completion_tokens=c_tok,
                        duration_ms=duration_ms,
                        status_code=200,
                        job_id=job_id,
                        video_id=video_id,
                    )
                    break
            except Exception as e:
                log_llm_call(
                    model=model,
                    stage="judge",
                    prompt_tokens=est_tokens,
                    completion_tokens=0,
                    duration_ms=int((time.time() - t_start) * 1000),
                    status_code=500,
                    job_id=job_id,
                    video_id=video_id,
                    error=str(e)[:250],
                )
                continue

    return pool + rest


def _heuristic_subscores(candidate: Dict[str, Any]) -> Tuple[float, float, float, float, float, float]:
    """Computes signal-driven fallback subscores across all 6 rubric dimensions."""
    base = float(candidate.get("virality_score", 7.4))
    hook_text = (candidate.get("hook") or "").strip()
    transcript = (candidate.get("transcript_text") or "").strip()
    dur = float(
        candidate.get("net_duration")
        or candidate.get("duration")
        or max(0.0, float(candidate.get("end", 32.0)) - float(candidate.get("start", 0.0)))
    )
    avg_wpm = float(candidate.get("avg_wpm", 145.0))
    pillars = candidate.get("viral_pillars") or []
    is_dense = bool(candidate.get("is_dense_list", False))
    peak_z = float(candidate.get("peak_energy_zscore", 0.0))

    hook_est = base + (0.6 if ("?" in hook_text or "!" in hook_text or candidate.get("is_stitched") or len(hook_text.split()) <= 16) else -0.3)
    pillar_est = 7.4 + min(2.2, len(pillars) * 0.9)
    tightness_est = 8.8 if (20.0 <= dur <= 40.0 and avg_wpm >= 125.0) else (8.0 if (is_dense and dur <= 55.0) else 6.6)
    clarity_est = 8.4 if (len(transcript.split()) >= 28 and not (hook_text and hook_text[0].islower())) else 6.9
    audience_est = base + (0.3 if candidate.get("audience_niche") else 0.0)
    delivery_est = base + (0.7 if peak_z > 1.0 else (0.3 if candidate.get("has_exclamation") or candidate.get("has_question") else 0.0))

    clamp = lambda v: round(max(1.0, min(10.0, v)), 1)
    return (
        clamp(hook_est),
        clamp(pillar_est),
        clamp(tightness_est),
        clamp(clarity_est),
        clamp(audience_est),
        clamp(delivery_est),
    )


def score_candidate_rubric(
    candidate: Dict[str, Any],
    weights: Optional[Dict[str, float]] = None,
) -> Dict[str, Any]:
    """
    Calculates weighted 6-axis rubric score, applies penalties/bonuses (including >40s non-list penalty),
    computes pillar_count, save_share_score, and visual tier ("green" | "orange").
    """
    w = weights or {
        "hook_strength": 0.25,
        "pillar_compounding": 0.20,
        "shortform_tightness": 0.20,
        "standalone_clarity": 0.15,
        "audience_alignment": 0.10,
        "emotional_delivery": 0.10,
    }

    h_def, p_def, t_def, c_def, a_def, d_def = _heuristic_subscores(candidate)

    hook_raw = float(candidate.get("hook_score") if candidate.get("hook_score") is not None else h_def)
    pillar_raw = float(candidate.get("pillar_compounding_score") if candidate.get("pillar_compounding_score") is not None else p_def)
    tight_raw = float(
        candidate.get("tightness_score")
        if candidate.get("tightness_score") is not None
        else (candidate.get("flow_score") if candidate.get("flow_score") is not None else t_def)
    )
    clarity_raw = float(candidate.get("clarity_score") if candidate.get("clarity_score") is not None else c_def)
    audience_raw = float(candidate.get("audience_score") if candidate.get("audience_score") is not None else a_def)
    delivery_raw = float(
        candidate.get("delivery_score")
        if candidate.get("delivery_score") is not None
        else (candidate.get("punch_score") if candidate.get("punch_score") is not None else d_def)
    )

    # Support legacy 4-key weight callers cleanly if someone passes custom weights in tests
    if "hook_strength" in w and "pillar_compounding" in w:
        base_score = (
            hook_raw * float(w.get("hook_strength", 0.25))
            + pillar_raw * float(w.get("pillar_compounding", 0.20))
            + tight_raw * float(w.get("shortform_tightness", 0.20))
            + clarity_raw * float(w.get("standalone_clarity", 0.15))
            + audience_raw * float(w.get("audience_alignment", 0.10))
            + delivery_raw * float(w.get("emotional_delivery", 0.10))
        )
    else:
        base_score = (
            hook_raw * float(w.get("hook_strength", 0.30))
            + clarity_raw * float(w.get("standalone_clarity", 0.25))
            + delivery_raw * float(w.get("emotional_punch", 0.25))
            + tight_raw * float(w.get("flow_delivery", 0.20))
        )

    bonus = 0.0
    penalty = 0.0

    pillars = list(candidate.get("viral_pillars") or [])
    pillar_count = max(len(pillars), int(candidate.get("pillar_count") or 0))

    if pillar_count >= 2:
        bonus += 0.45
    elif pillar_count == 1:
        bonus += 0.15

    category = (candidate.get("category") or candidate.get("type") or "").lower()
    if category in ("insight", "quote", "debate", "opinion", "roast", "teaching"):
        bonus += 0.25

    net_dur = float(
        candidate.get("net_duration")
        or candidate.get("duration")
        or max(0.0, float(candidate.get("end", 32.0)) - float(candidate.get("start", 0.0)))
    )
    is_dense_list = bool(candidate.get("is_dense_list", False))
    context_expanded = bool(candidate.get("context_expanded", False))

    # Hard duration penalty if net_duration > 40s unless dense multi-point enumeration or context-expanded setup (<=65s)
    dur_cap = 65.0 if context_expanded else (55.0 if is_dense_list else 40.0)
    if net_dur > dur_cap:
        overage = min(20.0, net_dur - dur_cap)
        penalty += round(0.8 + (overage * 0.05), 2)

    transcript = candidate.get("transcript_text", "")
    hook_text = candidate.get("hook", "").strip()

    if hook_text and hook_text[0].islower():
        penalty += 1.5
    elif hook_text:
        hook_low = hook_text.lower()
        if hook_low.startswith(("and ", "but ", "or ", "i mean ", "yeah ", "so yeah ")):
            penalty += 0.9
        elif len(hook_text.split()) < 4:
            penalty += 0.6

    if transcript and not transcript.rstrip().endswith((".", "!", "?", '"')):
        penalty += 1.5

    evidence_quote = candidate.get("evidence_quote") or hook_text
    sim_ratio, is_verified = verify_evidence_quote(evidence_quote, transcript)
    if not is_verified and evidence_quote:
        penalty += 1.0

    final_score = max(1.0, min(10.0, round(base_score + bonus - penalty, 1)))
    save_share_score = float(candidate.get("save_share_score") or round(max(1.0, min(10.0, (pillar_raw * 0.6 + clarity_raw * 0.4))), 1))

    # Visual pro-clipper tier: green (High Viral Package) vs orange (Medium / Needs Polish)
    is_green = (
        final_score >= 7.8
        and (pillar_count >= 2 or (pillar_count >= 1 and hook_raw >= 8.2))
        and (net_dur <= 40.5 or is_dense_list or (context_expanded and net_dur <= 65.0))
    )
    tier = "green" if is_green else "orange"

    breakdown = {
        "hook_strength": round(hook_raw, 1),
        "pillar_compounding": round(pillar_raw, 1),
        "shortform_tightness": round(tight_raw, 1),
        "standalone_clarity": round(clarity_raw, 1),
        "audience_alignment": round(audience_raw, 1),
        "emotional_delivery": round(delivery_raw, 1),
        # Compatibility keys
        "emotional_punch": round(delivery_raw, 1),
        "flow_delivery": round(tight_raw, 1),
        "bonus": round(bonus, 2),
        "penalty": round(penalty, 2),
        "quote_verified": is_verified,
        "pillar_count": pillar_count,
        "save_share_score": round(save_share_score, 1),
        "summary": (
            f"Hook {round(hook_raw, 1)}, Pillars {pillar_count} ({round(pillar_raw, 1)}), "
            f"Tight {round(tight_raw, 1)}, Clarity {round(clarity_raw, 1)}"
        ),
    }

    scored = dict(candidate)
    scored["virality_score"] = final_score
    scored["score_breakdown"] = breakdown
    scored["pillar_count"] = pillar_count
    scored["save_share_score"] = round(save_share_score, 1)
    scored["tier"] = tier
    return scored


def run_pairwise_tournament(candidates: List[Dict[str, Any]], top_k: int = 12) -> List[Dict[str, Any]]:
    """Calibrates ranks among top-K candidates to resolve score ties."""
    if len(candidates) <= 1:
        return candidates

    sorted_pool = sorted(candidates, key=lambda c: float(c.get("virality_score", 0)), reverse=True)
    top_group = sorted_pool[:top_k]
    rest = sorted_pool[top_k:]

    wins: Dict[int, int] = {i: 0 for i in range(len(top_group))}

    for i in range(len(top_group)):
        for j in range(i + 1, len(top_group)):
            c1 = top_group[i]
            c2 = top_group[j]
            b1 = c1.get("score_breakdown", {})
            b2 = c2.get("score_breakdown", {})

            v1 = bool(b1.get("quote_verified", False))
            v2 = bool(b2.get("quote_verified", False))
            if v1 != v2:
                wins[i if v1 else j] += 1
                continue

            key1 = (
                b1.get("pillar_count", 0),
                b1.get("hook_strength", 0),
                b1.get("shortform_tightness", 0),
                b1.get("standalone_clarity", 0),
            )
            key2 = (
                b2.get("pillar_count", 0),
                b2.get("hook_strength", 0),
                b2.get("shortform_tightness", 0),
                b2.get("standalone_clarity", 0),
            )
            if key1 >= key2:
                wins[i] += 1
            else:
                wins[j] += 1

    indexed = list(enumerate(top_group))
    indexed.sort(
        key=lambda pair: (float(pair[1].get("virality_score", 0)), wins[pair[0]]),
        reverse=True,
    )
    calibrated_top = [pair[1] for pair in indexed]

    return calibrated_top + rest
