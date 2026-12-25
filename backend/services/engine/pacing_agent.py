"""
Groq AI Pacing Cut Agent.
Analyzes word-level Whisper timestamps using openai/gpt-oss-20b (llama-3.3-70b-versatile
fallback) + acoustic pause rules (>0.45s) to remove dead air, stutters, filler words,
false starts, and mid-clip rambling while leaving 70ms breathing cushions so jump-cuts sound natural.
"""

import json
import re
import time
from typing import Any, Dict, List, Optional, Tuple

from backend.services.engine.stage2_refiner import _subtract_cuts_into_edl, compute_net_duration
from backend.services.logger import log_llm_call
from backend.services.rate_limiter import estimate_tokens, wait_for_rate_budget

FILLER_WORDS = {"um", "uh", "uhm", "erm", "ah", "er", "hmm"}

PACING_SYSTEM_PROMPT = """You are a principal short-form retention editor (MrBeast / Alex Hormozi / Ali Abdaal pacing standards).
Given numbered Whisper words inside ONE video clip (`[idx: start-end word]`), identify exact word ranges to REMOVE so every single second earns viewer retention.

REMOVE:
- Verbal crutches & fillers ("um", "uh", "like", "you know", "basically", "sort of", "I mean", "kind of") when non-essential.
- Stutters, repeated words, or false starts where the speaker aborts and restarts a thought.
- Weak throat-clearing transitions ("so yeah anyway", "let me think about this") and redundant mid-clip rambling that adds zero new meaning.

NEVER REMOVE:
- The opening hook (first 3 seconds) or the final payoff / punchline.
- Intentional emphasis words, numbers, or dramatic setup words right before a reveal.
- Words that would leave a grammatically broken or unintelligible sentence.

Return ONLY valid JSON with inclusive word index ranges:
{"remove_ranges": [{"start_idx": 12, "end_idx": 16, "reason": "false_start"}]}"""


def extract_clip_words(
    segments: List[Dict[str, Any]],
    clip_start: float,
    clip_end: float,
    canonical_words: Optional[List[Dict[str, Any]]] = None,
) -> List[Dict[str, Any]]:
    words: List[Dict[str, Any]] = []
    if canonical_words:
        for w in canonical_words:
            text = str(w.get("word", "")).strip()
            if not text:
                continue
            ws = float(w.get("start", 0.0))
            we = float(w.get("end", ws + 0.06))
            if we >= clip_start - 0.02 and ws <= clip_end + 0.02:
                cs = round(max(clip_start, ws), 3)
                ce = round(min(clip_end, max(cs + 0.04, we)), 3)
                words.append({"word": text, "start": cs, "end": ce})
        if words:
            words.sort(key=lambda x: x["start"])
            return words

    for seg in segments or []:
        s_start = float(seg.get("start", 0.0))
        s_end = float(seg.get("end", s_start + 1.0))
        if s_end < clip_start - 0.1 or s_start > clip_end + 0.1:
            continue
        s_words = seg.get("words") or []
        if s_words:
            for w in s_words:
                text = str(w.get("word", "")).strip()
                if not text:
                    continue
                ws = float(w.get("start", s_start))
                we = float(w.get("end", max(ws + 0.06, s_end)))
                if we >= clip_start and ws <= clip_end:
                    words.append({
                        "word": text,
                        "start": round(max(clip_start, ws), 3),
                        "end": round(min(clip_end, max(ws + 0.05, we)), 3),
                    })
        else:
            toks = [t for t in str(seg.get("text", "")).strip().split() if t]
            if not toks:
                continue
            tot_ch = max(1, sum(len(t) for t in toks))
            dur = max(0.1, s_end - s_start)
            cur = s_start
            for tok in toks:
                wd = dur * (len(tok) / tot_ch)
                if cur + wd >= clip_start and cur <= clip_end:
                    words.append({
                        "word": tok,
                        "start": round(max(clip_start, cur), 3),
                        "end": round(min(clip_end, cur + wd), 3),
                    })
                cur += wd
    words.sort(key=lambda x: x["start"])
    return words


def analyze_pacing_cuts(
    clip_start: float,
    clip_end: float,
    segments: List[Dict[str, Any]],
    hook_segments: Optional[List[Dict[str, Any]]] = None,
    client: Any = None,
    config: Optional[Dict[str, Any]] = None,
    job_id: Optional[str] = None,
    video_id: Optional[str] = None,
    cushion_sec: float = 0.07,
    words_override: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    """
    Detects dead air (>0.38s), fillers/stutters, and LLM-identified fluff ranges,
    producing an EDL (`edit_segments`) collapsing gaps to crisp ~70ms breath cushions
    around kept words plus post-EDL `cut_timestamps`.
    """
    words = extract_clip_words(segments, clip_start, clip_end, canonical_words=words_override)
    cut_spans: List[Dict[str, Any]] = []

    # 1. Deterministic word-gap silence (> 0.38s -> collapse to ~0.07s cushion) & explicit filler/stutter spans
    for i, w in enumerate(words):
        clean = re.sub(r"[^\w']", "", w["word"].lower())
        if i > 0:
            prev = words[i - 1]
            gap = w["start"] - prev["end"]
            if gap > 0.38:
                cut_spans.append({
                    "start": round(prev["end"], 3),
                    "end": round(w["start"], 3),
                    "reason": "dead_air",
                })
            prev_clean = re.sub(r"[^\w']", "", prev["word"].lower())
            if clean and clean == prev_clean and 1 < i < len(words) - 2:
                cut_spans.append({
                    "start": round(prev["start"], 3),
                    "end": round(prev["end"], 3),
                    "reason": "stutter",
                })
        if clean in FILLER_WORDS and 1 < i < len(words) - 2:
            cut_spans.append({
                "start": round(w["start"], 3),
                "end": round(w["end"], 3),
                "reason": "filler",
            })

    # 2. Groq AI Pacing Cut pass (openai/gpt-oss-20b with llama-3.3-70b-versatile fallback)
    if client is not None and len(words) >= 8:
        miner_cfg = (config or {}).get("pipeline", {}).get("miner", {})
        primary_model = miner_cfg.get("model", "openai/gpt-oss-20b")
        fallback_model = miner_cfg.get("fallback_model", "llama-3.3-70b-versatile")
        word_lines = " ".join(
            f"[{idx}:{w['start']:.2f}-{w['end']:.2f} {w['word']}]"
            for idx, w in enumerate(words[:220])
        )
        user_prompt = (
            f"Clip {clip_start:.2f}s to {clip_end:.2f}s.\nWORDS:\n{word_lines}\n"
            f"Return tight remove_ranges JSON."
        )
        est_tok = estimate_tokens(PACING_SYSTEM_PROMPT + "\n" + user_prompt)

        for model in (primary_model, fallback_model):
            t0 = time.time()
            try:
                wait_for_rate_budget(est_tok)
                resp = client.chat.completions.create(
                    model=model,
                    temperature=0.1,
                    max_tokens=500,
                    response_format={"type": "json_object"},
                    messages=[
                        {"role": "system", "content": PACING_SYSTEM_PROMPT},
                        {"role": "user", "content": user_prompt},
                    ],
                )
                parsed = json.loads(resp.choices[0].message.content or "{}")
                for rr in parsed.get("remove_ranges") or []:
                    if not isinstance(rr, dict):
                        continue
                    s_i = int(rr.get("start_idx", -1))
                    e_i = int(rr.get("end_idx", -1))
                    if 1 <= s_i <= e_i < len(words) - 1:
                        cut_spans.append({
                            "start": words[s_i]["start"],
                            "end": words[e_i]["end"],
                            "reason": str(rr.get("reason") or "pacing"),
                        })
                log_llm_call(
                    model=model,
                    stage="pacing_cuts",
                    prompt_tokens=est_tok,
                    completion_tokens=80,
                    duration_ms=int((time.time() - t0) * 1000),
                    status_code=200,
                    job_id=job_id,
                    video_id=video_id,
                )
                break
            except Exception as e:
                log_llm_call(
                    model=model,
                    stage="pacing_cuts",
                    prompt_tokens=est_tok,
                    completion_tokens=0,
                    duration_ms=int((time.time() - t0) * 1000),
                    status_code=500,
                    job_id=job_id,
                    video_id=video_id,
                    error=str(e)[:200],
                )
                continue

    # Split target 70ms total inter-word breath cushion across edges (~35ms each side)
    # so gaps > 0.38s collapse cleanly and short fillers/stutters aren't dropped by min_cut_gap_sec.
    side_cushion = max(0.03, min(0.045, float(cushion_sec) * 0.5))
    body_segments, excised_spans = _subtract_cuts_into_edl(
        clip_start,
        clip_end,
        cut_spans,
        cushion_sec=side_cushion,
        min_kept_seg_sec=0.75,
        min_cut_gap_sec=0.18,
    )

    clean_hooks = [
        {"start": round(float(h["start"]), 2), "end": round(float(h["end"]), 2), "role": "hook", "cut_reason": h.get("cut_reason", "swapped_hook")}
        for h in (hook_segments or [])
        if float(h.get("end", 0)) > float(h.get("start", 0)) + 0.3
    ]
    full_edl = clean_hooks + body_segments
    raw_dur = round(max(0.0, clip_end - clip_start), 2)
    net_dur = compute_net_duration(full_edl, clip_start, clip_end)
    body_net = compute_net_duration(body_segments, clip_start, clip_end)

    cut_timestamps: List[float] = []
    cum = 0.0
    for seg in full_edl[:-1]:
        cum += max(0.0, float(seg["end"]) - float(seg["start"]))
        cut_timestamps.append(round(cum, 3))

    return {
        "edit_segments": full_edl,
        "excised_spans": excised_spans,
        "cut_timestamps": cut_timestamps,
        "net_duration": net_dur,
        "raw_duration": raw_dur,
        "removed_sec": round(max(0.0, raw_dur - body_net), 2),
        "cut_count": len(excised_spans),
    }
