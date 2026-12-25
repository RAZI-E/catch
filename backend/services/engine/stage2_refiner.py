"""
Stage 2: Boundary Refinement, EDL Short-Form Tightener, Cross-Video Hook Stitching & Part-Series Splitter.
- Keeps backward-compatible start/end bounds AND attaches an Edit Decision List:
  edit_segments: [{start, end, role: "hook"|"body", cut_reason?}]
  excised_spans: [{start, end, reason: "silence"|"repetition"|"fluff"}]
  net_duration: float
- Snaps boundaries to Whisper word timings and FFmpeg silence midpoints.
- Targets short-form winner distribution (20-42s default, up to 55s if is_dense_list, 18-60s hard clamp).
- Runs internal silence (>0.55s) + repetition + optional lightweight Groq fluff excision with 80ms breathing cushions.
- Semantically stitches hook_bank openers onto strong bodies lacking a native hook (openai/gpt-oss-120b batch).
- Splits multi-item 3+ enumerations >40s into ~25-35s Part-Series clips.
"""

import json
import re
import time
import uuid
from typing import List, Dict, Any, Optional, Tuple

from backend.services.engine.stage0_features import extract_internal_silences
from backend.services.logger import log_llm_call
from backend.services.rate_limiter import estimate_tokens, wait_for_rate_budget

UNRESOLVED_OPENINGS = (
    "and ", "so ", "but ", "because ", "or ", "he ", "she ", "they ", "it ", "this ", "these ", "those ", "that "
)

CONTEXT_ANTECEDENT_PAT = re.compile(
    r"(?:^(?:and|so|but|because|or|well|yeah|yes|exactly|definitely|actually|then)\b"
    r"|\b(?:spending more on|doing|using|about|for|on|with|because of)\s+(?:it|that|this|them|these|those)\b"
    r"|\b(?:that's why|that's how|this thing|that thing|that part)\b)",
    re.IGNORECASE,
)

CONTEXT_ANTECEDENT_SYSTEM_PROMPT = """You are a context continuity editor for short-form video clips.
Given the first 12 words of a candidate clip and up to 3 preceding transcript sentences, decide if the clip opens mid-thought with an unresolved pronoun, continuation word ("so", "and that's why", "spending more on it"), or answer missing its setup question.
If the clip needs setup context, pick the earliest sentence index from the preceding sentences that introduces the subject/topic.
If the clip already establishes its own topic cleanly, return {"expand_to_idx": null}.
Output ONLY valid JSON:
{"expand_to_idx": 0}"""

FILLER_PREFIX_PAT = re.compile(
    r"^(?:um+|uh+|you know|basically|literally|i mean|okay so|so yeah|alright so|let me see)[,\s]+",
    re.IGNORECASE,
)

TIGHTENER_SYSTEM_PROMPT = """You are a razor-sharp short-form editor.
Given numbered sentences inside ONE clip candidate, identify ONLY sentence indices that are pure filler, throat-clearing, redundant repetition, or off-topic tangents that can be jump-cut OUT without losing clarity or breaking flow.
Target a net spoken duration of ~23-38 seconds. Never cut the opening hook sentence or essential payload.
Output ONLY valid JSON:
{"remove_indices": [2, 4]}"""

HOOK_STITCH_SYSTEM_PROMPT = """You are a viral short-form editor matching cold-open hooks to standalone value bodies.
For each clip body that lacks a gripping native opening, check the available Hook Bank lines from elsewhere in the same video.
ONLY match a hook if it naturally flows into the body within 1 second without sounding disjointed, repetitive, or lying about the body's content.
If no hook fits naturally, output null for hook_id. Never force a mismatch.

Output ONLY valid JSON:
{
  "matches": [
    {"clip_idx": 0, "hook_id": "hk_1_1840", "reason": "Why it leads smoothly into body"}
  ]
}"""


def _nearest_silence_boundary(
    target: float,
    silence_intervals: List[Dict[str, float]],
    max_delta: float = 0.40,
) -> Optional[float]:
    """Finds a nearby silence midpoint so cuts avoid clipping breaths or syllables."""
    best_mid: Optional[float] = None
    best_dist = max_delta
    for iv in silence_intervals:
        mid = float(iv.get("mid", 0.0))
        dist = abs(mid - target)
        if dist <= best_dist:
            best_dist = dist
            best_mid = mid
    return best_mid


def _merge_cut_spans(spans: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    if not spans:
        return []
    ordered = sorted(spans, key=lambda x: (float(x["start"]), float(x["end"])))
    merged: List[Dict[str, Any]] = [dict(ordered[0])]
    for cur in ordered[1:]:
        prev = merged[-1]
        if float(cur["start"]) <= float(prev["end"]) + 0.12:
            if float(cur["end"]) > float(prev["end"]):
                prev["end"] = round(float(cur["end"]), 3)
            if cur.get("reason") and cur["reason"] not in str(prev.get("reason", "")):
                prev["reason"] = f"{prev.get('reason', 'cut')}+{cur['reason']}"
        else:
            merged.append(dict(cur))
    return merged


def _subtract_cuts_into_edl(
    clip_start: float,
    clip_end: float,
    cut_spans: List[Dict[str, Any]],
    cushion_sec: float = 0.08,
    min_kept_seg_sec: float = 1.2,
    min_cut_gap_sec: float = 0.38,
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """
    Subtracts excised silence/repetition/fluff intervals from [clip_start, clip_end]
    with an 80ms breathing cushion so cuts never clip syllables.
    Returns (edit_segments, effective_excised_spans).
    """
    raw_cuts: List[Dict[str, Any]] = []
    for sp in _merge_cut_spans(cut_spans):
        c_start = max(clip_start + 0.3, float(sp["start"]) + cushion_sec)
        c_end = min(clip_end - 0.3, float(sp["end"]) - cushion_sec)
        if c_end - c_start >= min_cut_gap_sec:
            raw_cuts.append({
                "start": round(c_start, 2),
                "end": round(c_end, 2),
                "reason": str(sp.get("reason", "fluff")),
            })

    if not raw_cuts:
        return ([{"start": round(clip_start, 2), "end": round(clip_end, 2), "role": "body"}], [])

    # Build tentative kept segments and drop any cut that would leave a micro-fragment < min_kept_seg_sec
    effective_cuts: List[Dict[str, Any]] = []
    cursor = clip_start
    for c in raw_cuts:
        seg_before = c["start"] - cursor
        seg_after = clip_end - c["end"]
        if seg_before >= min_kept_seg_sec and seg_after >= min_kept_seg_sec:
            effective_cuts.append(c)
            cursor = c["end"]

    if not effective_cuts:
        return ([{"start": round(clip_start, 2), "end": round(clip_end, 2), "role": "body"}], [])

    edit_segments: List[Dict[str, Any]] = []
    pos = clip_start
    for c in effective_cuts:
        if c["start"] - pos >= min_kept_seg_sec:
            edit_segments.append({
                "start": round(pos, 2),
                "end": round(c["start"], 2),
                "role": "body",
                "cut_reason": f"trimmed_{c['reason']}",
            })
            pos = c["end"]
    if clip_end - pos >= min_kept_seg_sec:
        edit_segments.append({
            "start": round(pos, 2),
            "end": round(clip_end, 2),
            "role": "body",
        })

    if not edit_segments:
        return ([{"start": round(clip_start, 2), "end": round(clip_end, 2), "role": "body"}], [])

    return edit_segments, effective_cuts


def compute_net_duration(edit_segments: List[Dict[str, Any]], fallback_start: float = 0.0, fallback_end: float = 0.0) -> float:
    if not edit_segments:
        return round(max(0.0, fallback_end - fallback_start), 2)
    return round(sum(max(0.0, float(s["end"]) - float(s["start"])) for s in edit_segments), 2)


def _needs_context_antecedent(opening_text: str) -> bool:
    """Checks the first 12 words for unresolved pronouns, continuations, or contextless answers."""
    words_12 = " ".join(str(opening_text or "").strip().split()[:12])
    if not words_12:
        return False
    lower = words_12.lower()
    if any(lower.startswith(prefix) for prefix in UNRESOLVED_OPENINGS):
        return True
    if words_12[0].islower():
        return True
    return bool(CONTEXT_ANTECEDENT_PAT.search(lower))


def _resolve_context_antecedent_start(
    start_idx: int,
    sentences: List[Dict[str, Any]],
    max_lookback_sents: int = 3,
    max_lookback_sec: float = 15.0,
    client: Optional[Any] = None,
    config: Optional[Dict[str, Any]] = None,
    job_id: Optional[str] = None,
    video_id: Optional[str] = None,
) -> Tuple[int, bool]:
    """
    Checks the opening 12 words of candidate[start_idx]. When unresolved pronouns or
    continuation cues appear, looks back up to 3 sentences (<= 15s earlier) via Groq
    (with deterministic heuristic fallback) to pull start back to the topic-introducing sentence.
    """
    if start_idx <= 0 or not sentences:
        return start_idx, False

    opening_text = sentences[start_idx].get("text", "")
    needs_setup = _needs_context_antecedent(opening_text)
    is_tiny_frag = len(str(opening_text).strip().split()) < 4
    if not needs_setup and not is_tiny_frag:
        return start_idx, False

    cur_start = float(sentences[start_idx]["start"])
    cand_indices: List[int] = []
    for i in range(max(0, start_idx - max_lookback_sents), start_idx):
        if cur_start - float(sentences[i]["start"]) <= max_lookback_sec:
            cand_indices.append(i)

    if not cand_indices:
        return start_idx, False

    # Fast Groq check when client is available
    if client is not None:
        try:
            miner_cfg = (config or {}).get("pipeline", {}).get("miner", {})
            model = miner_cfg.get("model", "openai/gpt-oss-20b")
            preceding_lines = "\n".join(
                f"{idx}: [{sentences[idx]['start']:.2f}s] {sentences[idx]['text']}"
                for idx in cand_indices
            )
            first_12 = " ".join(opening_text.strip().split()[:12])
            prompt = (
                f"PRECEDING SENTENCES:\n{preceding_lines}\n\n"
                f"CLIP OPENING (first 12 words): \"{first_12}\"\n"
                f"Which preceding index introduces the subject/topic needed before this opening?"
            )
            est_tok = estimate_tokens(CONTEXT_ANTECEDENT_SYSTEM_PROMPT + "\n" + prompt)
            wait_for_rate_budget(est_tok)
            t0 = time.time()
            resp = client.chat.completions.create(
                model=model,
                temperature=0.0,
                max_tokens=120,
                response_format={"type": "json_object"},
                messages=[
                    {"role": "system", "content": CONTEXT_ANTECEDENT_SYSTEM_PROMPT},
                    {"role": "user", "content": prompt},
                ],
            )
            parsed = json.loads(resp.choices[0].message.content or "{}")
            exp_idx = parsed.get("expand_to_idx")
            log_llm_call(
                model=model, stage="context_guard", prompt_tokens=est_tok, completion_tokens=20,
                duration_ms=int((time.time() - t0) * 1000), status_code=200,
                job_id=job_id, video_id=video_id,
            )
            if isinstance(exp_idx, int) and exp_idx in cand_indices and exp_idx < start_idx:
                return exp_idx, True
            if "expand_to_idx" in parsed and exp_idx is None:
                return start_idx, False
        except Exception:
            pass

    # Deterministic antecedent walk: find earliest preceding sentence inside lookback window that introduces topic
    chosen = cand_indices[-1]
    for idx in reversed(cand_indices):
        txt = sentences[idx].get("text", "").strip()
        chosen = idx
        if len(txt.split()) >= 5 and txt[:1].isupper() and not _needs_context_antecedent(txt):
            break
    return chosen, chosen < start_idx


def _expand_context_bounds(
    core_start: float,
    core_end: float,
    start_idx: int,
    end_idx: int,
    sentences: List[Dict[str, Any]],
    duration: float,
    pad_before_sec: float,
    pad_after_sec: float,
    silence_intervals: List[Dict[str, float]],
    pre_roll_sec: float = 0.15,
    post_roll_sec: float = 0.20,
) -> Tuple[float, float]:
    """
    Expands [core_start, core_end] by ~pad_before_sec / ~pad_after_sec of editorial context,
    snapping cleanly to nearby sentence boundaries (and silence midpoints) so editors get
    usable lead-in and tail context without mid-word cuts.
    """
    padded_start = core_start
    if pad_before_sec > 0.0 and core_start > 0.0:
        target_start = max(0.0, core_start - pad_before_sec)
        max_reach_start = max(0.0, core_start - (pad_before_sec + 4.0))
        chosen_start: Optional[float] = None
        for i in range(start_idx - 1, -1, -1):
            s = sentences[i]
            s_txt = str(s.get("text") or "").strip()
            wt = s.get("word_timings") or []
            s_start = float(wt[0]["start"]) if wt else float(s["start"])
            if s_start < max_reach_start:
                break
            # Only step back onto a clean sentence start (skip lowercase mid-sentence fragments)
            if s_txt and s_txt[0].islower() and chosen_start is not None:
                continue
            chosen_start = s_start
            if s_start <= target_start + 0.75 and (not s_txt or s_txt[0].isupper()):
                break
        if chosen_start is not None:
            cand_s = sentences[max(0, start_idx - 1)]
            # Avoid snapping backwards onto a dangling lowercase stub if core_start is already clean
            core_txt = str(sentences[start_idx].get("text") or "").strip()
            prev_is_fragment = bool(str(cand_s.get("text") or "").strip()[:1].islower())
            if prev_is_fragment and core_txt[:1].isupper():
                sil_s = _nearest_silence_boundary(core_start - pre_roll_sec, silence_intervals, max_delta=0.35)
                padded_start = max(0.0, sil_s if sil_s is not None and sil_s <= core_start else core_start)
            else:
                sil_s = _nearest_silence_boundary(chosen_start - pre_roll_sec, silence_intervals, max_delta=0.35)
                padded_start = max(0.0, sil_s if sil_s is not None and sil_s <= chosen_start else chosen_start - pre_roll_sec)
                padded_start = min(padded_start, core_start)
        else:
            sil_s = _nearest_silence_boundary(core_start - min(1.5, pad_before_sec), silence_intervals, max_delta=0.35)
            padded_start = max(0.0, sil_s if sil_s is not None and sil_s <= core_start else core_start)

    padded_end = core_end
    if pad_after_sec > 0.0 and (duration <= 0.0 or core_end < duration):
        max_dur = duration if duration > 0.0 else core_end + pad_after_sec + 10.0
        target_end = min(max_dur, core_end + pad_after_sec)
        max_reach_end = min(max_dur, core_end + (pad_after_sec + 4.0))
        chosen_end: Optional[float] = None
        for i in range(end_idx + 1, len(sentences)):
            s = sentences[i]
            wt = s.get("word_timings") or []
            s_end = float(wt[-1]["end"]) if wt else float(s["end"])
            if s_end > max_reach_end:
                break
            chosen_end = s_end
            if s_end >= target_end - 0.75:
                break
        if chosen_end is not None:
            sil_e = _nearest_silence_boundary(chosen_end + post_roll_sec, silence_intervals, max_delta=0.35)
            padded_end = min(max_dur, sil_e if sil_e is not None and sil_e >= chosen_end else chosen_end + post_roll_sec)
            padded_end = max(padded_end, core_end)
        else:
            sil_e = _nearest_silence_boundary(core_end + min(1.5, pad_after_sec), silence_intervals, max_delta=0.35)
            padded_end = min(max_dur, sil_e if sil_e is not None and sil_e >= core_end else core_end)

    return round(padded_start, 2), round(padded_end, 2)


def refine_clip_boundaries(
    candidate: Dict[str, Any],
    sentences: List[Dict[str, Any]],
    duration: float,
    min_duration: float = 20.0,
    max_duration: float = 42.0,
    dense_list_max_duration: float = 55.0,
    context_expanded_max_duration: float = 65.0,
    context_expanded_hard_max_duration: float = 80.0,
    pre_roll_sec: float = 0.15,
    post_roll_sec: float = 0.20,
    context_pad_before_sec: float = 5.0,
    context_pad_after_sec: float = 5.0,
    audio_features: Optional[Dict[str, Any]] = None,
    learned_profile: Optional[Dict[str, Any]] = None,
    internal_silences: Optional[List[Dict[str, Any]]] = None,
    client: Optional[Any] = None,
    config: Optional[Dict[str, Any]] = None,
    job_id: Optional[str] = None,
    video_id: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Refines clip start/end bounds, enforces data-driven short-form duration caps,
    expands boundaries to preserve topic setup context + editorial lead-in/out handles,
    and generates an EDL (`edit_segments` + `excised_spans` + `net_duration`).
    """
    raw_start = float(candidate.get("start", 0.0))
    raw_end = float(candidate.get("end", raw_start + 30.0))
    is_dense_list = bool(candidate.get("is_dense_list", False))

    if not sentences:
        core_start = max(0.0, raw_start - pre_roll_sec)
        core_end = min(duration, raw_end + post_roll_sec)
        start_snapped = max(0.0, core_start - max(0.0, context_pad_before_sec))
        end_snapped = min(duration, core_end + max(0.0, context_pad_after_sec))
        cand = dict(candidate)
        cand["core_start"] = round(core_start, 2)
        cand["core_end"] = round(core_end, 2)
        cand["context_lead_in"] = round(max(0.0, core_start - start_snapped), 2)
        cand["context_lead_out"] = round(max(0.0, end_snapped - core_end), 2)
        cand["start"] = round(start_snapped, 2)
        cand["end"] = round(end_snapped, 2)
        cand["duration"] = round(max(0.0, end_snapped - start_snapped), 1)
        cand["net_duration"] = round(max(0.0, end_snapped - start_snapped), 2)
        cand["edit_segments"] = [{"start": cand["start"], "end": cand["end"], "role": "body"}]
        cand["excised_spans"] = []
        cand["context_expanded"] = False
        return cand

    # Determine duration envelope respecting dense_list_max_duration & hard clamps (18-60s, or 65-75s if context_expanded)
    effective_min = max(18.0, float(min_duration))
    effective_max = dense_list_max_duration if is_dense_list else max_duration
    effective_max = min(60.0, max(effective_min + 4.0, float(effective_max)))

    adjusted_raw_start = raw_start
    if learned_profile:
        lead_in = float(learned_profile.get("hook_lead_in", 0.0) or 0.0)
        if lead_in > 1.2:
            # Cap learned lead-in softly so it never stacks recklessly with context expansion
            adjusted_raw_start = max(0.0, raw_start - min(2.5, lead_in))
        raw_pref = learned_profile.get("preferred_duration", 32.0)
        pref_dur = float(raw_pref.get("seconds", 32.0) if isinstance(raw_pref, dict) else (raw_pref or 32.0))
        if pref_dur > effective_max and pref_dur <= 60.0:
            effective_max = min(60.0, max(effective_max, pref_dur + 8.0))

    # Locate opening sentence index
    start_idx = 0
    for i, s in enumerate(sentences):
        if s["end"] >= adjusted_raw_start:
            start_idx = i
            break

    # 1. Context Antecedent Guard: inspect first 12 words & expand up to 3 sentences (<= 15s) back for topic setup
    start_idx, context_expanded = _resolve_context_antecedent_start(
        start_idx=start_idx,
        sentences=sentences,
        max_lookback_sents=3,
        max_lookback_sec=15.0,
        client=client,
        config=config,
        job_id=job_id,
        video_id=video_id,
    )
    if context_expanded:
        effective_max = max(effective_max, min(float(context_expanded_hard_max_duration), float(context_expanded_max_duration)))
        hard_ceiling_sec = float(context_expanded_hard_max_duration)
    else:
        hard_ceiling_sec = 60.0

    hook_sentence = sentences[start_idx]
    word_timings_start = hook_sentence.get("word_timings") or []
    refined_start = float(word_timings_start[0]["start"]) if word_timings_start else float(hook_sentence["start"])

    # Trim leading spoken filler words cleanly when word_timings are available
    if word_timings_start and FILLER_PREFIX_PAT.match(hook_sentence.get("text", "").strip()):
        filler_tokens = len(FILLER_PREFIX_PAT.match(hook_sentence["text"].strip()).group(0).split())
        if 0 < filler_tokens < len(word_timings_start):
            refined_start = float(word_timings_start[filler_tokens]["start"])

    # 2. Complete-thought ending within target envelope
    target_end_floor = max(refined_start + effective_min, min(raw_end, refined_start + effective_max))
    end_idx = start_idx

    for i in range(start_idx, len(sentences)):
        s = sentences[i]
        s_end = float((s.get("word_timings") or [{}])[-1].get("end", s["end"]))
        span_dur = s_end - refined_start

        if span_dur > effective_max and end_idx > start_idx:
            break

        end_idx = i

        if span_dur >= effective_min and s_end >= (target_end_floor - 3.0) and s["text"].rstrip().endswith((".", "!", "?", '"')):
            break
        if span_dur >= 24.0 and s["text"].rstrip().endswith((".", "!", "?")) and s_end >= raw_end - 2.0:
            break

    end_sentence = sentences[end_idx]
    word_timings_end = end_sentence.get("word_timings") or []
    refined_end = float(word_timings_end[-1]["end"]) if word_timings_end else float(end_sentence["end"])

    # 3. Pre/post-roll nudged to nearest silence midpoint (core tight bounds)
    silence_intervals = (audio_features or {}).get("silence_intervals") or []
    sil_start = _nearest_silence_boundary(refined_start - pre_roll_sec, silence_intervals, max_delta=0.35)
    sil_end = _nearest_silence_boundary(refined_end + post_roll_sec, silence_intervals, max_delta=0.35)

    core_start = max(0.0, sil_start if sil_start is not None and sil_start <= refined_start else refined_start - pre_roll_sec)
    core_end = min(duration, sil_end if sil_end is not None and sil_end >= refined_end else refined_end + post_roll_sec)

    if core_end - core_start > hard_ceiling_sec:
        core_end = core_start + hard_ceiling_sec

    # 3b. Editorial context padding (snapped cleanly to sentence boundaries; don't over-pad if antecedent already expanded)
    eff_pad_before = min(1.5, float(context_pad_before_sec)) if context_expanded else max(0.0, float(context_pad_before_sec))
    final_start, final_end = _expand_context_bounds(
        core_start=core_start,
        core_end=core_end,
        start_idx=start_idx,
        end_idx=end_idx,
        sentences=sentences,
        duration=duration,
        pad_before_sec=eff_pad_before,
        pad_after_sec=max(0.0, float(context_pad_after_sec)),
        silence_intervals=silence_intervals,
        pre_roll_sec=pre_roll_sec,
        post_roll_sec=post_roll_sec,
    )

    # Collect sentences in core clip span
    clip_sentences = sentences[start_idx:end_idx + 1]
    clip_silences = internal_silences if internal_silences is not None else extract_internal_silences(clip_sentences, audio_features=audio_features, min_gap_sec=0.55)

    # 4. Short-Form Tightener: internal silences >0.55s + repeated sentences + optional LLM fluff scan (inside core bounds only)
    cut_spans: List[Dict[str, Any]] = []
    for iv in clip_silences:
        if float(iv["start"]) >= core_start and float(iv["end"]) <= core_end and float(iv["duration"]) > 0.55:
            cut_spans.append({"start": iv["start"], "end": iv["end"], "reason": "silence"})

    for local_i, cs in enumerate(clip_sentences):
        if local_i == 0 or local_i == len(clip_sentences) - 1:
            continue  # Never jump-cut hook opener or closing payoff via heuristic alone
        if cs.get("is_redundant_repeat"):
            cut_spans.append({"start": cs["start"], "end": cs["end"], "reason": "repetition"})

    # Lightweight Groq tightener pass only when core span > 36s and enough sentences to trim
    if client is not None and (core_end - core_start) > 36.0 and len(clip_sentences) >= 5:
        try:
            miner_cfg = (config or {}).get("pipeline", {}).get("miner", {})
            model = miner_cfg.get("model", "openai/gpt-oss-20b")
            numbered = "\n".join(
                f"{idx_s}: [{cs['start']:.2f}-{cs['end']:.2f}] {cs['text']}"
                for idx_s, cs in enumerate(clip_sentences)
            )
            prompt = f"Trim filler/tangents inside this clip:\n{numbered}"
            est_tok = estimate_tokens(TIGHTENER_SYSTEM_PROMPT + "\n" + prompt)
            wait_for_rate_budget(est_tok)
            t0 = time.time()
            resp = client.chat.completions.create(
                model=model,
                temperature=0.1,
                max_tokens=400,
                response_format={"type": "json_object"},
                messages=[
                    {"role": "system", "content": TIGHTENER_SYSTEM_PROMPT},
                    {"role": "user", "content": prompt},
                ],
            )
            parsed = json.loads(resp.choices[0].message.content or "{}")
            rem_indices = parsed.get("remove_indices") or []
            if isinstance(rem_indices, list):
                for r_idx in rem_indices:
                    if isinstance(r_idx, int) and 0 < r_idx < len(clip_sentences) - 1:
                        cs = clip_sentences[r_idx]
                        cut_spans.append({"start": cs["start"], "end": cs["end"], "reason": "fluff"})
            log_llm_call(
                model=model, stage="tightener", prompt_tokens=est_tok, completion_tokens=50,
                duration_ms=int((time.time() - t0) * 1000), status_code=200,
                job_id=job_id, video_id=video_id,
            )
        except Exception:
            pass

    edit_segments, excised_spans = _subtract_cuts_into_edl(
        final_start, final_end, cut_spans, cushion_sec=0.08
    )
    net_duration = compute_net_duration(edit_segments, final_start, final_end)

    # Gather enumeration timestamps for zoom-cuts & list inspection
    enum_points: List[Dict[str, Any]] = []
    for cs in clip_sentences:
        if cs.get("is_enumeration"):
            enum_points.append({
                "label": cs.get("enum_label", "point"),
                "index": cs.get("enum_index", len(enum_points) + 1),
                "timestamp": float(cs.get("enum_timestamp", cs["start"])),
            })

    # Recompute text covering full [final_start, final_end] kept span so Judge sees actual context + hook
    full_span_sentences = [
        s for s in sentences
        if float(s["end"]) > final_start + 0.05 and float(s["start"]) < final_end - 0.05
    ] or clip_sentences
    kept_sentences = [
        cs for cs in full_span_sentences
        if not any(float(ex["start"]) <= cs["start"] and float(ex["end"]) >= cs["end"] for ex in excised_spans)
    ] or full_span_sentences

    full_text = " ".join(s["text"] for s in kept_sentences)
    avg_wpm = round(sum(float(s.get("wpm", 140.0)) for s in kept_sentences) / max(1, len(kept_sentences)), 1)
    energy_vals = [float(s.get("energy_zscore", 0.0)) for s in kept_sentences]
    peak_energy = max(energy_vals) if energy_vals else 0.0
    opening_energy = float(hook_sentence.get("energy_zscore", 0.0))

    raw_hook = str(candidate.get("hook") or "").strip()
    hook_is_bad = (not raw_hook) or raw_hook[0].islower() or len(raw_hook.split()) < 4
    resolved_hook = (
        hook_sentence["text"].strip()
        if (context_expanded or hook_is_bad)
        else raw_hook
    )

    refined = dict(candidate)
    refined["core_start"] = round(core_start, 2)
    refined["core_end"] = round(core_end, 2)
    refined["context_lead_in"] = round(max(0.0, core_start - final_start), 2)
    refined["context_lead_out"] = round(max(0.0, final_end - core_end), 2)
    refined["start"] = round(final_start, 2)
    refined["end"] = round(final_end, 2)
    refined["hook"] = resolved_hook
    refined["native_hook"] = resolved_hook
    refined["transcript_text"] = full_text
    refined["sentence_count"] = len(kept_sentences)
    refined["avg_wpm"] = avg_wpm
    refined["opening_energy_zscore"] = round(opening_energy, 3)
    refined["peak_energy_zscore"] = round(peak_energy, 3)
    refined["has_question"] = any(s.get("has_question") for s in kept_sentences[:2])
    refined["has_exclamation"] = any(s.get("has_exclamation") for s in kept_sentences)
    refined["duration"] = round(final_end - final_start, 1)
    refined["net_duration"] = net_duration
    refined["edit_segments"] = edit_segments
    refined["excised_spans"] = excised_spans
    refined["enum_points"] = enum_points
    if enum_points and not refined.get("zoom_cut_timestamps"):
        refined["zoom_cut_timestamps"] = [p["timestamp"] for p in enum_points]
    refined["is_dense_list"] = bool(refined.get("is_dense_list", False)) or (len(enum_points) >= 3)
    refined["context_expanded"] = context_expanded
    refined.setdefault("is_stitched", False)
    return refined


def apply_hook_stitch_to_clip(clip: Dict[str, Any], hook_entry: Dict[str, Any]) -> Dict[str, Any]:
    """Prepends a standalone Hook Bank segment onto clip.edit_segments cleanly."""
    out = dict(clip)
    h_start = round(float(hook_entry["start"]), 2)
    h_end = round(float(hook_entry["end"]), 2)
    body_segments = [
        dict(s) for s in (clip.get("edit_segments") or [{"start": clip["start"], "end": clip["end"], "role": "body"}])
        if s.get("role") != "hook"
    ]
    hook_seg = {
        "start": h_start,
        "end": h_end,
        "role": "hook",
        "cut_reason": "stitched_hook",
    }
    edl = [hook_seg] + body_segments
    out["edit_segments"] = edl
    out["is_stitched"] = True
    out["stitched_hook_source_time"] = h_start
    out["stitched_hook_id"] = hook_entry.get("id")
    out["stitched_hook_text"] = hook_entry.get("hook_text", "")
    if hook_entry.get("hook_text"):
        out.setdefault("native_hook", out.get("hook", ""))
        out["hook"] = hook_entry["hook_text"]
        out["transcript_text"] = f"{hook_entry['hook_text']} {out.get('transcript_text', '')}".strip()
    out["net_duration"] = compute_net_duration(edl, out["start"], out["end"])
    out["has_native_hook"] = True
    return out


def stitch_hooks_with_llm(
    candidates: List[Dict[str, Any]],
    hook_bank: List[Dict[str, Any]],
    client: Optional[Any] = None,
    config: Optional[Dict[str, Any]] = None,
    job_id: Optional[str] = None,
    video_id: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """
    For high-value bodies with weak/non-native openings (has_native_hook == False or
    opening_energy_zscore < -0.2), runs a single batch match against hook_bank using
    openai/gpt-oss-120b. Never forces artificial stitches.
    """
    if not candidates or not hook_bank:
        return candidates

    needs_hook: List[Tuple[int, Dict[str, Any]]] = []
    for idx, c in enumerate(candidates):
        weak_native = not bool(c.get("has_native_hook", True))
        low_energy = float(c.get("opening_energy_zscore", 0.0)) < -0.2
        if weak_native or low_energy:
            needs_hook.append((idx, c))

    if not needs_hook:
        return candidates

    # Filter hook_bank to exclude overlaps inside the candidate itself
    hook_payload = [
        {
            "hook_id": hk["id"],
            "start": hk["start"],
            "end": hk["end"],
            "hook_text": hk["hook_text"],
            "topic_tags": hk.get("topic_tags", []),
            "viral_pillars": hk.get("viral_pillars", []),
        }
        for hk in hook_bank[:20]
    ]
    hooks_by_id = {hk["id"]: hk for hk in hook_bank}

    result = [dict(c) for c in candidates]
    if client is None:
        return result

    clips_payload = [
        {
            "clip_idx": idx,
            "title": c.get("title", ""),
            "current_opening": c.get("hook", ""),
            "body_summary": (c.get("transcript_text") or "")[:500],
            "viral_pillars": c.get("viral_pillars", []),
            "body_start": c.get("start"),
            "body_end": c.get("end"),
        }
        for idx, c in needs_hook[:12]
    ]

    user_prompt = (
        f"CLIP BODIES NEEDING STRONG COLD OPENS:\n{json.dumps(clips_payload, ensure_ascii=False)}\n\n"
        f"AVAILABLE HOOK BANK FROM SAME VIDEO:\n{json.dumps(hook_payload, ensure_ascii=False)}\n\n"
        f"Return natural stitches ONLY where the hook genuinely leads into the body."
    )

    judge_cfg = (config or {}).get("pipeline", {}).get("judge", {})
    primary_model = judge_cfg.get("model", "openai/gpt-oss-120b")
    fallback_model = judge_cfg.get("fallback_model", "qwen/qwen3.8-27b")
    est_tokens = estimate_tokens(HOOK_STITCH_SYSTEM_PROMPT + "\n" + user_prompt)

    for model in (primary_model, fallback_model):
        t0 = time.time()
        try:
            wait_for_rate_budget(est_tokens)
            resp = client.chat.completions.create(
                model=model,
                temperature=0.1,
                max_tokens=1200,
                response_format={"type": "json_object"},
                messages=[
                    {"role": "system", "content": HOOK_STITCH_SYSTEM_PROMPT},
                    {"role": "user", "content": user_prompt},
                ],
            )
            parsed = json.loads(resp.choices[0].message.content or "{}")
            matches = parsed.get("matches") or []
            if isinstance(matches, list):
                for m in matches:
                    if not isinstance(m, dict):
                        continue
                    c_idx = m.get("clip_idx")
                    h_id = m.get("hook_id")
                    if c_idx is None or not h_id or h_id not in hooks_by_id:
                        continue
                    if not (0 <= int(c_idx) < len(result)):
                        continue
                    hk = hooks_by_id[h_id]
                    cand = result[int(c_idx)]
                    # Avoid self-stitching overlapping source audio
                    if hk["end"] >= float(cand["start"]) - 2.0 and hk["start"] <= float(cand["end"]) + 2.0:
                        continue
                    # Cap total stitched net_duration <= 58s
                    hook_dur = float(hk["end"]) - float(hk["start"])
                    if float(cand.get("net_duration", cand.get("duration", 30.0))) + hook_dur > 58.0:
                        continue
                    result[int(c_idx)] = apply_hook_stitch_to_clip(cand, hk)

            log_llm_call(
                model=model, stage="hook_stitch", prompt_tokens=est_tokens, completion_tokens=120,
                duration_ms=int((time.time() - t0) * 1000), status_code=200,
                job_id=job_id, video_id=video_id,
            )
            break
        except Exception as e:
            log_llm_call(
                model=model, stage="hook_stitch", prompt_tokens=est_tok if False else est_tokens,
                completion_tokens=0, duration_ms=int((time.time() - t0) * 1000), status_code=500,
                job_id=job_id, video_id=video_id, error=str(e)[:200],
            )
            continue

    return result


def split_dense_series_candidates(
    candidates: List[Dict[str, Any]],
    sentences: List[Dict[str, Any]],
    duration: float,
) -> List[Dict[str, Any]]:
    """
    Part-Series Auto-Splitter:
    If a mined segment enumerates 3+ distinct tools/tips/steps and exceeds 40s,
    proposes focused ~22-35s Part 1 / Part 2 / Part 3 sub-clips tagged with series_group_id.
    Keeps shorter parts clean and standalone.
    """
    output: List[Dict[str, Any]] = []
    for c_idx, cand in enumerate(candidates):
        raw_dur = float(cand.get("end", 0.0)) - float(cand.get("start", 0.0))
        list_items = cand.get("list_items") or []
        enum_points = cand.get("enum_points") or []

        split_anchors: List[Dict[str, Any]] = []
        if isinstance(list_items, list) and len(list_items) >= 3:
            split_anchors = [
                {
                    "label": str(it.get("label") or f"Part {i+1}"),
                    "start": float(it.get("start", cand["start"])),
                    "end": float(it.get("end", cand["end"])),
                }
                for i, it in enumerate(list_items)
                if isinstance(it, dict)
            ]
        elif len(enum_points) >= 3:
            sorted_pts = sorted(enum_points, key=lambda p: float(p["timestamp"]))
            for i, pt in enumerate(sorted_pts):
                next_t = float(sorted_pts[i + 1]["timestamp"]) if i + 1 < len(sorted_pts) else float(cand["end"])
                split_anchors.append({
                    "label": str(pt.get("label") or f"Part {i+1}"),
                    "start": float(pt["timestamp"]),
                    "end": min(float(cand["end"]), next_t),
                })

        if raw_dur > 40.0 and len(split_anchors) >= 3:
            # Group anchors into chunks targeting ~22-35s each (1-2 list items per part)
            group_id = f"series_{uuid.uuid4().hex[:8]}"
            part_spans: List[Tuple[float, float, str]] = []
            cur_s = max(float(cand["start"]), split_anchors[0]["start"] - 0.15)
            cur_label = split_anchors[0]["label"]
            for i, anc in enumerate(split_anchors):
                anc_end = float(anc["end"])
                is_last = (i == len(split_anchors) - 1)
                if (anc_end - cur_s >= 18.0) or is_last:
                    clamped_end = min(duration, max(cur_s + 18.0, min(cur_s + 36.0, anc_end + 0.2)))
                    part_spans.append((round(cur_s, 2), round(clamped_end, 2), cur_label))
                    if not is_last:
                        cur_s = split_anchors[i + 1]["start"] - 0.15
                        cur_label = split_anchors[i + 1]["label"]

            if len(part_spans) >= 2:
                base_title = str(cand.get("title") or "Series").split("— Part")[0].strip()
                total_parts = len(part_spans)
                # Keep original dense list clip as option ONLY if net_duration <= 55s
                if float(cand.get("net_duration", raw_dur)) <= 55.0:
                    output.append(cand)
                for p_num, (ps, pe, plabel) in enumerate(part_spans, start=1):
                    part_sents = [s for s in sentences if s["end"] >= ps and s["start"] <= pe]
                    part_text = " ".join(s["text"] for s in part_sents) or cand.get("transcript_text", "")
                    part_clip = dict(cand)
                    part_clip["start"] = ps
                    part_clip["end"] = pe
                    part_clip["duration"] = round(pe - ps, 1)
                    part_clip["net_duration"] = round(pe - ps, 2)
                    part_clip["edit_segments"] = [{"start": ps, "end": pe, "role": "body"}]
                    part_clip["excised_spans"] = []
                    part_clip["series_group_id"] = group_id
                    part_clip["series_part"] = p_num
                    part_clip["series_total"] = total_parts
                    part_clip["title"] = f"{base_title[:46]} — Part {p_num}"
                    part_clip["hook"] = part_sents[0]["text"] if part_sents else cand.get("hook", "")
                    part_clip["transcript_text"] = part_text
                    part_clip["is_dense_list"] = False
                    output.append(part_clip)
                continue

        output.append(cand)

    return output
