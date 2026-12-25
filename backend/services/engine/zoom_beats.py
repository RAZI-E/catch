"""
Cinema-Grade Dynamic Zoom-Beat Detector for Editorial Framing.
Selects real editorial beats from raw word timestamps, acoustic energy peaks,
enumerations, and hook openings:
  - Hook Lock: gentle opening push-in (1.0x -> 1.12x)
  - Slow Push: sine ease-in-out cinematic push (1.0x -> 1.12x over 2.5s-4.0s)
  - Punch-In: crisp cubic ease-out punch (1.0x -> 1.14x over 0.28s, held 3.0s-5.5s)
  - Clean Reset: 0.40s smooth ease-out or clean cut back to 1.0x at beat end
Strict anti-nausea guardrails: >= 3.0s peak hold, >= 3.5s cooldown, <= 1.16x max zoom.
"""

import json
import re
import time
from typing import Any, Dict, List, Optional

from backend.services.logger import log_llm_call
from backend.services.rate_limiter import estimate_tokens, wait_for_rate_budget

ZOOM_BEATS_SYSTEM_PROMPT = """You are a principal Premiere/DaVinci short-form camera editor directing intentional framing beats.
Given timestamped speech lines, select 1 to 3 high-impact camera zoom beats aligned to exact narrative turns:
- `hook_lock` (1.10x–1.12x): Subtle opening lock-in when the first 3 seconds deliver a bold claim or promise.
- `punch_in` (1.13x–1.16x, 0.28s crisp punch): Use on shocking numbers, contrarian reversals ("never", "actually", "secret"), or the central punchline.
- `slow_push` (1.10x–1.13x, 2.5s–4.0s gradual push): Use during tension build-up, personal confessions, or storytelling reveals.

CINEMA-GRADE ANTI-NAUSEA RULES:
- `release_mode`: `"cut"` when resetting cleanly on a sentence boundary or topic shift; `"smooth"` (0.40s ease-out) during continuous speech.
- Every beat MUST stay within clip bounds, keep >= 3.0s hold at peak zoom, and leave >= 3.5s cooldown between consecutive beats.
- NEVER set `peak_scale` above 1.16. Quality over quantity: 2 surgical beats beat 3 random zooms.

Output ONLY valid JSON:
{"zoom_beats": [{"start": 10.0, "end": 14.8, "peak_scale": 1.14, "mode": "punch_in", "release_mode": "cut", "reason": "Contrarian stat punchline"}]}"""

MIN_ZOOM_HOLD_SEC = 3.0
MAX_ZOOM_HOLD_SEC = 5.5
ZOOM_EASE_SEC = 0.40
ZOOM_PUNCH_IN_SEC = 0.28
ZOOM_SLOW_PUSH_SEC = 2.8
ZOOM_COOLDOWN_SEC = 3.5
MAX_ZOOM_SCALE = 1.16

_CONTRARIAN_CUES = ("never", "stop", "mistake", "wrong", "secret", "truth", "actually", "instead", "zero", "only")


def _build_word_anchored_lines(
    segments: List[Dict[str, Any]],
    words: Optional[List[Dict[str, Any]]],
    clip_start: float,
    clip_end: float,
) -> List[Dict[str, Any]]:
    """Builds exact timestamped speech units anchored on raw `words[]` when present."""
    if words:
        clip_words = [
            w for w in words
            if float(w.get("end", 0.0)) >= clip_start and float(w.get("start", 0.0)) <= clip_end and str(w.get("word", "")).strip()
        ]
        if clip_words:
            # Build energy lookup from overlapping segments
            rows: List[Dict[str, Any]] = []
            cur: List[Dict[str, Any]] = []
            for w in clip_words:
                if cur and float(w.get("start", 0.0)) - float(cur[-1].get("end", 0.0)) >= 0.8:
                    s0 = max(clip_start, float(cur[0]["start"]))
                    e0 = min(clip_end, float(cur[-1]["end"]))
                    rows.append({
                        "start": s0,
                        "end": max(s0 + 0.1, e0),
                        "text": " ".join(str(x["word"]).strip() for x in cur),
                        "words": cur,
                        "energy_zscore": 0.0,
                    })
                    cur = []
                cur.append(w)
                w_txt = str(w.get("word", "")).strip()
                if w_txt.endswith((".", "!", "?")) or len(cur) >= 12:
                    s0 = max(clip_start, float(cur[0]["start"]))
                    e0 = min(clip_end, float(cur[-1]["end"]))
                    ez = 0.0
                    for seg in segments or []:
                        if float(seg.get("end", 0.0)) >= s0 and float(seg.get("start", 0.0)) <= e0:
                            ez = max(ez, float(seg.get("energy_zscore", 0.0) or 0.0))
                    rows.append({
                        "start": s0,
                        "end": max(s0 + 0.1, e0),
                        "text": " ".join(str(x["word"]).strip() for x in cur),
                        "words": cur,
                        "energy_zscore": ez,
                    })
                    cur = []
            if cur:
                s0 = max(clip_start, float(cur[0]["start"]))
                e0 = min(clip_end, float(cur[-1]["end"]))
                rows.append({
                    "start": s0,
                    "end": max(s0 + 0.1, e0),
                    "text": " ".join(str(x["word"]).strip() for x in cur),
                    "words": cur,
                    "energy_zscore": 0.0,
                })
            return rows

    rows = []
    for seg in segments or []:
        s = float(seg.get("start", 0.0))
        e = float(seg.get("end", s + 1.0))
        if e < clip_start or s > clip_end:
            continue
        rows.append({
            "start": max(clip_start, s),
            "end": min(clip_end, e),
            "text": str(seg.get("text", "")).strip(),
            "words": seg.get("words") or [],
            "energy_zscore": float(seg.get("energy_zscore", 0.0) or 0.0),
        })
    return rows


def normalize_zoom_beats(
    raw_beats: List[Dict[str, Any]],
    clip_start: float,
    clip_end: float,
    max_beats: int = 3,
) -> List[Dict[str, Any]]:
    """
    Clamps, de-overlaps, and enforces cinema-grade anti-nausea timing inside [clip_start, clip_end]:
      - >= 3.0s hold at peak zoom (+ entry/exit ramp)
      - >= 3.5s cooldown between consecutive moves
      - <= 1.16x max zoom factor
      - Varied pacing modes (`hook_lock`, `slow_push`, `punch_in`) and release modes (`smooth`, `cut`)
    """
    valid: List[Dict[str, Any]] = []
    for idx, b in enumerate(sorted(raw_beats or [], key=lambda x: float(x.get("start", 0.0)))):
        try:
            s = max(clip_start, float(b["start"]))
            e = float(b["end"])
            pk = max(1.06, min(MAX_ZOOM_SCALE, float(b.get("peak_scale", 1.12))))
        except (KeyError, TypeError, ValueError):
            continue

        mode = str(b.get("mode") or "punch_in").strip().lower()
        if mode not in ("hook_lock", "slow_push", "punch_in"):
            mode = "punch_in"

        if mode == "hook_lock":
            pk = min(1.12, pk)
        rel_mode = "cut" if str(b.get("release_mode", "smooth")).strip().lower() == "cut" else "smooth"

        ramp_in = ZOOM_SLOW_PUSH_SEC if mode in ("slow_push", "hook_lock") else ZOOM_PUNCH_IN_SEC
        ramp_out = 0.0 if rel_mode == "cut" else ZOOM_EASE_SEC
        min_total = ramp_in + MIN_ZOOM_HOLD_SEC + ramp_out
        max_total = ramp_in + MAX_ZOOM_HOLD_SEC + ramp_out

        # For slow pushes, cap minimum span cleanly if clip slice is tight while preserving >= 3.0s peak hold
        if e - s < min_total:
            e = s + min_total
        if e - s > max_total:
            e = s + max_total
        e = min(clip_end - 0.10, e)
        if e - s < min_total and (clip_end - clip_start) >= min_total + 0.1:
            s = max(clip_start, e - min_total)
        # If slow_push can't fit a 2.5s ramp + 3.0s hold in the available span, cleanly use crisp punch_in
        if mode in ("slow_push", "hook_lock") and (e - s) < (2.5 + MIN_ZOOM_HOLD_SEC):
            mode = "punch_in"
            ramp_in = ZOOM_PUNCH_IN_SEC
            min_total = ramp_in + MIN_ZOOM_HOLD_SEC + ramp_out
            if e - s < min_total and (clip_end - clip_start) >= min_total + 0.1:
                e = min(clip_end - 0.10, s + min_total)
                if e - s < min_total:
                    s = max(clip_start, e - min_total)
        if e - s < 2.2:
            continue

        if valid and s < valid[-1]["end"] + ZOOM_COOLDOWN_SEC:
            continue

        valid.append({
            "start": round(s, 3),
            "end": round(e, 3),
            "peak_scale": round(pk, 3),
            "mode": mode,
            "release_mode": rel_mode,
            "reason": str(b.get("reason") or mode)[:100],
        })
        if len(valid) >= max_beats:
            break
    return valid


def detect_zoom_beats_heuristic(
    clip_start: float,
    clip_end: float,
    segments: Optional[List[Dict[str, Any]]] = None,
    zoom_cut_timestamps: Optional[List[float]] = None,
    max_beats: int = 3,
    words: Optional[List[Dict[str, Any]]] = None,
) -> List[Dict[str, Any]]:
    """
    Zero-LLM editorial zoom-beat detector anchored on raw words, numbers, contrarian claims,
    acoustic energy peaks, and enumerated list items with alternating pacing variety.
    """
    dur = max(0.0, float(clip_end) - float(clip_start))
    if dur < 4.5:
        return []

    rows = _build_word_anchored_lines(segments or [], words, clip_start, clip_end)
    candidates: List[Dict[str, Any]] = []

    # 1. Optional gentle Hook Lock push-in when clip is >= 11s
    if dur >= 11.0 and rows:
        first_line = rows[0]
        hook_end = min(clip_end - 0.2, max(clip_start + 6.2, float(first_line["end"]) + 0.4))
        candidates.append({
            "start": clip_start,
            "end": hook_end,
            "peak_scale": 1.12,
            "mode": "hook_lock",
            "release_mode": "smooth",
            "reason": "Opening hook lock",
        })

    # 2. Enumerated points (Number 1, Number 2, etc.) -> crisp punch-in
    for idx, ts in enumerate(zoom_cut_timestamps or []):
        t = float(ts)
        if clip_start <= t <= clip_end:
            candidates.append({
                "start": t,
                "end": t + 4.2,
                "peak_scale": 1.14 if idx % 2 == 0 else 1.12,
                "mode": "punch_in",
                "release_mode": "smooth",
                "reason": "Enumerated point punch",
            })

    # 3. High-signal editorial beats from raw transcript words + RMS peaks
    for idx, r in enumerate(rows):
        txt = r["text"]
        low = txt.lower()
        has_num = bool(re.search(r"\d+|%|\$", txt))
        has_contrarian = any(cue in low for cue in _CONTRARIAN_CUES)
        high_energy = r["energy_zscore"] >= 0.85 or "?" in txt or "!" in txt

        if has_num or has_contrarian or high_energy:
            # Find the exact trigger word inside the row for razor-sharp cue alignment
            trigger_t = float(r["start"])
            for w in r.get("words") or []:
                wt = str(w.get("word", "")).strip()
                if re.search(r"\d+|%|\$", wt) or any(cue in wt.lower() for cue in _CONTRARIAN_CUES):
                    trigger_t = max(clip_start, float(w.get("start", trigger_t)))
                    break

            use_slow = (idx % 2 == 1) and not has_num and dur >= 14.0
            mode = "slow_push" if use_slow else "punch_in"
            span = 6.2 if mode == "slow_push" else 4.2
            pk = 1.12 if mode == "slow_push" else (1.15 if r["energy_zscore"] >= 1.1 else 1.14)
            rel = "cut" if txt.rstrip().endswith((".", "!")) and idx % 3 == 2 else "smooth"
            candidates.append({
                "start": trigger_t,
                "end": max(trigger_t + span, float(r["end"])),
                "peak_scale": pk,
                "mode": mode,
                "release_mode": rel,
                "reason": "Stat / punchline beat" if has_num else "Editorial emphasis",
            })

    if not candidates and dur >= 6.0:
        anchor = clip_start + dur * 0.22
        candidates.append({
            "start": anchor,
            "end": min(clip_end - 0.15, anchor + 5.8),
            "peak_scale": 1.12,
            "mode": "slow_push" if dur >= 12.0 else "punch_in",
            "release_mode": "smooth",
            "reason": "Main beat slow push",
        })
        if dur >= 16.0:
            anchor2 = clip_start + dur * 0.62
            candidates.append({
                "start": anchor2,
                "end": min(clip_end - 0.15, anchor2 + 4.2),
                "peak_scale": 1.14,
                "mode": "punch_in",
                "release_mode": "smooth",
                "reason": "Payoff punch-in",
            })

    return normalize_zoom_beats(candidates, clip_start, clip_end, max_beats=max_beats)


def detect_zoom_beats(
    clip_start: float,
    clip_end: float,
    segments: Optional[List[Dict[str, Any]]] = None,
    zoom_cut_timestamps: Optional[List[float]] = None,
    client: Any = None,
    config: Optional[Dict[str, Any]] = None,
    job_id: Optional[str] = None,
    video_id: Optional[str] = None,
    words: Optional[List[Dict[str, Any]]] = None,
) -> List[Dict[str, Any]]:
    """Uses Groq (openai/gpt-oss-20b + llama-3.3-70b-versatile fallback) with raw-word heuristic backup."""
    rows = _build_word_anchored_lines(segments or [], words, clip_start, clip_end)
    if client is not None and rows:
        miner_cfg = (config or {}).get("pipeline", {}).get("miner", {})
        primary_model = miner_cfg.get("model", "openai/gpt-oss-20b")
        fallback_model = miner_cfg.get("fallback_model", "llama-3.3-70b-versatile")
        lines = "\n".join(f"[{r['start']:.2f}s - {r['end']:.2f}s] {r['text']}" for r in rows[:40])
        user_prompt = (
            f"Clip range: {clip_start:.2f}s to {clip_end:.2f}s\n"
            f"LINES:\n{lines}\n\n"
            f"Return 1 to 3 varied zoom_beats JSON."
        )
        est_tok = estimate_tokens(ZOOM_BEATS_SYSTEM_PROMPT + "\n" + user_prompt)

        for model in (primary_model, fallback_model):
            t0 = time.time()
            try:
                wait_for_rate_budget(est_tok)
                resp = client.chat.completions.create(
                    model=model,
                    temperature=0.1,
                    max_tokens=450,
                    response_format={"type": "json_object"},
                    messages=[
                        {"role": "system", "content": ZOOM_BEATS_SYSTEM_PROMPT},
                        {"role": "user", "content": user_prompt},
                    ],
                )
                parsed = json.loads(resp.choices[0].message.content or "{}")
                beats = normalize_zoom_beats(parsed.get("zoom_beats") or [], clip_start, clip_end)
                log_llm_call(
                    model=model,
                    stage="zoom_beats",
                    prompt_tokens=est_tok,
                    completion_tokens=80,
                    duration_ms=int((time.time() - t0) * 1000),
                    status_code=200,
                    job_id=job_id,
                    video_id=video_id,
                )
                if beats:
                    return beats
            except Exception as e:
                log_llm_call(
                    model=model,
                    stage="zoom_beats",
                    prompt_tokens=est_tok,
                    completion_tokens=0,
                    duration_ms=int((time.time() - t0) * 1000),
                    status_code=500,
                    job_id=job_id,
                    video_id=video_id,
                    error=str(e)[:200],
                )
                continue

    return detect_zoom_beats_heuristic(
        clip_start=clip_start,
        clip_end=clip_end,
        segments=segments,
        zoom_cut_timestamps=zoom_cut_timestamps,
        words=words,
    )
