"""
Groq Smart Hook Swapper & Cold-Open Extractor.
Generates 2-3 ranked hook candidates per clip using openai/gpt-oss-120b
(llama-3.3-70b-versatile fallback):
  1) Internal Cold-Open: pulls the punchiest 2.5-5.0s moment from inside the clip
     to play at 0.0s as a cold-open teaser before the full clip.
  2) Video Hook Bank: matches high-curiosity standalone hooks from elsewhere in the video.
"""

import json
import time
import uuid
from typing import Any, Dict, List, Optional

from backend.services.logger import log_llm_call
from backend.services.rate_limiter import estimate_tokens, wait_for_rate_budget

HOOK_EXTRACTOR_SYSTEM_PROMPT = """You are a viral short-form retention director designing scroll-stopping cold opens (0.0s–4.5s) for Reels, TikTok, and Shorts.
Given a clip's timestamped lines AND optional standalone Hook Bank moments from elsewhere in the video, select 2 to 3 ranked opening hooks (each 2.4s to 5.2s long):
1. At least one `"internal_cold_open"` pulled from INSIDE the clip — pick the single highest-curiosity payoff, shocking number, contrarian claim, or emotional confession occurring later in the clip so it teases the story at 0.0s.
2. Any matching `"hook_bank"` line from elsewhere in the video that naturally sets up this clip's core promise.

PSYCHOLOGY & QUALITY RULES:
- NEVER pick greetings ("Hey guys", "Welcome back"), throat-clearing ("So today I want to talk about..."), or half-sentences that start mid-clause.
- Every hook MUST open a curiosity loop that forces the viewer to keep watching for the explanation.
- Use exact decimal timestamps from the provided lines.
- Each hook duration MUST be between 2.4s and 5.2s.

Output ONLY valid JSON:
{
  "hooks": [
    {
      "source_type": "internal_cold_open",
      "start": 41.2,
      "end": 44.8,
      "hook_text": "Verbatim spoken hook line",
      "reason": "Opens an immediate curiosity gap with a concrete result",
      "rank": 1
    }
  ]
}"""


def _clip_sentences(segments: List[Dict[str, Any]], start: float, end: float) -> List[Dict[str, Any]]:
    rows = []
    for seg in segments or []:
        s = float(seg.get("start", 0.0))
        e = float(seg.get("end", s + 1.0))
        if e < start or s > end:
            continue
        rows.append({
            "start": round(max(start, s), 2),
            "end": round(min(end, e), 2),
            "text": str(seg.get("text", "")).strip(),
        })
    return rows


def _heuristic_hooks(
    clip: Dict[str, Any],
    segments: List[Dict[str, Any]],
    hook_bank: Optional[List[Dict[str, Any]]],
) -> List[Dict[str, Any]]:
    c_start = float(clip.get("start", 0.0))
    c_end = float(clip.get("end", c_start + 30.0))
    rows = _clip_sentences(segments, c_start, c_end)
    results: List[Dict[str, Any]] = []

    # 1. Pick punchiest later moment inside clip for internal cold open
    later = [r for r in rows if r["start"] >= c_start + 3.0 and r["text"]]
    pool = later or rows
    if pool:
        best = max(
            pool,
            key=lambda r: (
                (2 if ("!" in r["text"] or "?" in r["text"]) else 0)
                + (2 if any(ch.isdigit() for ch in r["text"]) else 0)
                + (1 if 4 <= len(r["text"].split()) <= 16 else 0),
                r["start"],
            ),
        )
        hs = best["start"]
        he = min(c_end, max(hs + 2.6, min(hs + 4.8, best["end"])))
        results.append({
            "id": f"hk_int_{uuid.uuid4().hex[:6]}",
            "source_type": "internal_cold_open",
            "start": round(hs, 2),
            "end": round(he, 2),
            "hook_text": best["text"],
            "reason": "Punchiest claim/payoff pulled forward as 0.0s cold open",
            "rank": 1,
        })

    # 2. Include top non-overlapping hook bank entries
    for idx, hk in enumerate(hook_bank or []):
        h_s = float(hk.get("start", 0.0))
        h_e = float(hk.get("end", h_s + 3.5))
        if h_e <= h_s + 0.5:
            continue
        if h_e >= c_start - 1.5 and h_s <= c_end + 1.5:
            continue
        results.append({
            "id": str(hk.get("id") or f"hk_bank_{idx}"),
            "source_type": "hook_bank",
            "start": round(h_s, 2),
            "end": round(min(h_e, h_s + 5.2), 2),
            "hook_text": str(hk.get("hook_text", "")).strip(),
            "reason": "Strong standalone opener from video Hook Bank",
            "rank": len(results) + 1,
        })
        if len(results) >= 3:
            break

    return results[:3]


def extract_clip_hooks(
    clip: Dict[str, Any],
    segments: List[Dict[str, Any]],
    hook_bank: Optional[List[Dict[str, Any]]] = None,
    client: Any = None,
    config: Optional[Dict[str, Any]] = None,
    job_id: Optional[str] = None,
    video_id: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """
    Runs Groq (openai/gpt-oss-120b with llama-3.3-70b-versatile fallback) to rank 2-3 hooks
    combining internal cold-opens and matching video Hook Bank lines.
    """
    c_start = float(clip.get("start", 0.0))
    c_end = float(clip.get("end", c_start + 30.0))
    rows = _clip_sentences(segments, c_start, c_end)

    if client is not None and (rows or hook_bank):
        judge_cfg = (config or {}).get("pipeline", {}).get("judge", {})
        primary_model = judge_cfg.get("model", "openai/gpt-oss-120b")
        fallback_model = judge_cfg.get("fallback_model", "llama-3.3-70b-versatile")

        clip_lines = "\n".join(f"[{r['start']:.2f}s - {r['end']:.2f}s] {r['text']}" for r in rows[:35])
        bank_payload = [
            {
                "id": hk.get("id"),
                "start": hk.get("start"),
                "end": hk.get("end"),
                "hook_text": hk.get("hook_text", ""),
            }
            for hk in (hook_bank or [])[:12]
        ]
        user_prompt = (
            f"Clip title: {clip.get('title', '')} ({c_start:.2f}s to {c_end:.2f}s)\n"
            f"CLIP LINES:\n{clip_lines}\n\n"
            f"VIDEO HOOK BANK:\n{json.dumps(bank_payload, ensure_ascii=False)}\n\n"
            f"Return 2-3 ranked hooks JSON."
        )
        est_tok = estimate_tokens(HOOK_EXTRACTOR_SYSTEM_PROMPT + "\n" + user_prompt)

        for model in (primary_model, fallback_model):
            t0 = time.time()
            try:
                wait_for_rate_budget(est_tok)
                resp = client.chat.completions.create(
                    model=model,
                    temperature=0.15,
                    max_tokens=700,
                    response_format={"type": "json_object"},
                    messages=[
                        {"role": "system", "content": HOOK_EXTRACTOR_SYSTEM_PROMPT},
                        {"role": "user", "content": user_prompt},
                    ],
                )
                parsed = json.loads(resp.choices[0].message.content or "{}")
                out: List[Dict[str, Any]] = []
                for idx, h in enumerate(parsed.get("hooks") or []):
                    if not isinstance(h, dict):
                        continue
                    hs = float(h.get("start", 0.0))
                    he = float(h.get("end", 0.0))
                    if he <= hs + 1.2:
                        continue
                    he = min(he, hs + 5.2)
                    stype = str(h.get("source_type") or "internal_cold_open")
                    if stype not in ("internal_cold_open", "hook_bank"):
                        stype = "internal_cold_open"
                    out.append({
                        "id": f"hk_{idx}_{int(hs * 10)}",
                        "source_type": stype,
                        "start": round(hs, 2),
                        "end": round(he, 2),
                        "hook_text": str(h.get("hook_text") or "").strip(),
                        "reason": str(h.get("reason") or "High-curiosity opening moment").strip(),
                        "rank": int(h.get("rank") or (idx + 1)),
                    })
                log_llm_call(
                    model=model,
                    stage="hook_swap",
                    prompt_tokens=est_tok,
                    completion_tokens=100,
                    duration_ms=int((time.time() - t0) * 1000),
                    status_code=200,
                    job_id=job_id,
                    video_id=video_id,
                )
                if out:
                    out.sort(key=lambda x: x["rank"])
                    return out[:3]
            except Exception as e:
                log_llm_call(
                    model=model,
                    stage="hook_swap",
                    prompt_tokens=est_tok,
                    completion_tokens=0,
                    duration_ms=int((time.time() - t0) * 1000),
                    status_code=500,
                    job_id=job_id,
                    video_id=video_id,
                    error=str(e)[:200],
                )
                continue

    return _heuristic_hooks(clip, segments, hook_bank)
