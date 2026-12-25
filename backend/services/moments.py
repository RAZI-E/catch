import json
import re
import time
from typing import List, Dict, Any, Optional, Tuple
from groq import Groq, RateLimitError, APIStatusError, NotFoundError
from backend.services.feedback import get_llm_guidance, get_learning_profile
from backend.services.ranking import apply_learned_ranking
from backend.services.rate_limiter import (
    estimate_tokens,
    wait_for_rate_budget,
    handle_rate_limit_error,
    tracker,
)
from backend.services.logger import log_llm_call

PRIMARY_MODELS = [
    "openai/gpt-oss-120b",
    "openai/gpt-oss-20b",
    "qwen/qwen3.8-27b",
]

SYSTEM_PROMPT = """You are an elite viral video editor, content strategist, and media analyst.
Your task is to analyze a timestamped transcript of a video/podcast and identify 5 to 10 moments that will perform exceptionally well as standalone short-form videos (TikTok, Shorts, Reels).

WHAT MAKES A VIRAL SHORT:
1. Strong Hook in the First 3 Seconds: The speaker immediately makes a provocative claim, shares an unexpected stat, tells a story opener, or drops a punchline. No filler greetings or throat clearing.
2. Self-Contained: A viewer who has not seen the rest of the video understands the idea, context, or emotion.
3. One Clear Idea or Emotion: Covers a single thought, concept, joke, or breakdown.
4. Natural Timing: Length must be between 20 and 90 seconds. Start at the beginning of a complete thought and end on a natural stop (never mid-sentence).
5. Categories (Choose the most fitting for each clip):
   - story: Personal narrative, journey, struggle, or compelling experience.
   - insight: Mindset shift, counter-intuitive revelation, or surprising truth.
   - opinion: Bold take, controversial stance, spicy prediction, or debate.
   - lesson: Practical life principle, philosophy, or rule of thumb.
   - funny: Humorous moment, banter, witty comeback, or comedic exchange.
   - roast: Sharp critiques, playful burns, savage teardowns, calling out bad habits/brands/people, brutal honesty, or hilarious reality checks.
   - teaching: Direct teaching, masterclass breakdowns, actionable frameworks, or step-by-step principles—especially deep dives on branding, marketing, copywriting, audience growth, positioning, business strategy, or product design.

CRITICAL DISCOVERY MANDATE (DO NOT MISS THESE MOMENTS):
Actively search for and extract moments featuring:
- ROASTS & TEARDOWNS: When a speaker roasts an idea, calls out a bad brand or marketing fail, delivers ruthless feedback, or roasts a guest/host with humor or blunt truth.
- TEACHING & BRANDING/MARKETING PLAYBOOKS: When a speaker breaks down how branding works, teaches a concrete marketing tactic, reveals a growth framework, explains positioning, or teaches a masterclass lesson viewers can implement immediately.
- TOPIC DIVERSITY: Do NOT extract multiple micro-slices of the exact same 60 seconds. Choose distinct, punchy moments that showcase different insights, jokes, debates, or revelations across this transcript section.

OUTPUT FORMAT (STRICT JSON ONLY):
Respond with a valid JSON object in this exact structure:
{
  "clips": [
    {
      "start": 142.5,
      "end": 184.2,
      "title": "Short Catchy Title (max 60 chars)",
      "hook": "Exact opening hook quote (under 20 words)",
      "type": "teaching",
      "reason": "Why this works as a short (under 25 words)",
      "virality_score": 8.5
    }
  ]
}
Be concise to prevent token overflow. Output valid JSON only.
"""

def detect_moments(
    segments: List[Dict[str, Any]],
    duration: float,
    api_key: str,
    audio_path: Optional[Any] = None,
    video_id: Optional[str] = None,
    job_id: Optional[str] = None,
    audience_niche: Optional[str] = None,
    video_title: Optional[str] = None,
    video_description: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """
    Finds viral clip moments using the 5-stage Clip Engine across the entire video,
    falling back to single-pass resilient detection if needed.
    """
    if not api_key:
        raise ValueError("GROQ_API_KEY is missing.")

    client = Groq(api_key=api_key)

    try:
        from backend.services.engine.pipeline import run_staged_engine
        staged_clips = run_staged_engine(
            segments=segments,
            duration=duration,
            api_key=api_key,
            audio_path=audio_path,
            job_id=job_id,
            video_id=video_id,
            max_clips=35,
            client=client,
            audience_niche=audience_niche,
            video_title=video_title,
            video_description=video_description,
        )
        if staged_clips:
            return staged_clips[:35]
    except Exception as ex:
        print(f"[StagedEngine] Full-video fallback due to: {ex}")

    chunks = split_transcript_into_chunks(segments, max_chars=11000)

    # Determine which models are actually available in user's Groq account
    active_models, model_contexts = _get_candidate_models(client)

    raw_clips: List[Dict[str, Any]] = []

    for c in chunks:
        clips = _call_groq_resilient(client, active_models, model_contexts, c["text"], duration, job_id=job_id, video_id=video_id)
        raw_clips.extend(clips)
        if len(chunks) > 1:
            time.sleep(0.3)

    if not raw_clips:
        raise RuntimeError("No moments were detected by the model. Please retry.")

    # Validate and snap to transcript segment boundaries
    snapped = [
        _snap_clip_to_segments(clip, segments, duration, idx)
        for idx, clip in enumerate(raw_clips)
    ]
    valid_clips = [c for c in snapped if c is not None]

    # Deduplicate overlapping clips & prevent same-section clustering
    deduped = deduplicate_and_declutter_clips(valid_clips, duration=duration, max_clips=35)
    
    # Re-rank candidate clips with continuous learning feedback score multipliers
    final_clips = apply_learned_ranking(deduped)
    return final_clips[:35]

def split_transcript_into_chunks(
    segments: List[Dict[str, Any]],
    max_chars: int = 11000,
) -> List[Dict[str, Any]]:
    """
    Groups timestamped transcript segments into chronological chunks (typically ~10-15 minutes each).
    Maintains a 2-3 segment overlap at chunk boundaries so moments bridging chunks are preserved.
    """
    if not segments:
        return []

    chunks: List[Dict[str, Any]] = []
    current_segs: List[Dict[str, Any]] = []
    current_lines: List[str] = []
    curr_len = 0

    for seg in segments:
        line = f"[{seg['start']:.2f}s - {seg['end']:.2f}s] {seg['text']}"
        line_len = len(line) + 1

        if curr_len + line_len > max_chars and current_segs:
            chunk_start = current_segs[0]["start"]
            chunk_end = current_segs[-1]["end"]
            chunks.append({
                "index": len(chunks),
                "start": chunk_start,
                "end": chunk_end,
                "text": "\n".join(current_lines),
                "segments": list(current_segs),
            })
            # Overlap: keep the last 3 segments for context continuity
            current_segs = current_segs[-3:]
            current_lines = current_lines[-3:]
            curr_len = sum(len(f"[{s['start']:.2f}s - {s['end']:.2f}s] {s['text']}") + 1 for s in current_segs)

        current_segs.append(seg)
        current_lines.append(line)
        curr_len += line_len

    if current_segs:
        chunks.append({
            "index": len(chunks),
            "start": current_segs[0]["start"],
            "end": current_segs[-1]["end"],
            "text": "\n".join(current_lines),
            "segments": list(current_segs),
        })

    return chunks

def detect_initial_moments(
    segments: List[Dict[str, Any]],
    duration: float,
    api_key: str,
    initial_max_sec: float = 1500.0,
    audio_path: Optional[Any] = None,
    video_id: Optional[str] = None,
    job_id: Optional[str] = None,
    audience_niche: Optional[str] = None,
    video_title: Optional[str] = None,
    video_description: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Rapid Initial Moment Detection:
    Runs the 5-stage Staged Clip Engine on the initial window (~25 mins)
    so the user gets calibrated clips quickly while remaining windows continue
    through the same staged pipeline in the background.
    """
    if not api_key:
        raise ValueError("GROQ_API_KEY is missing.")

    client = Groq(api_key=api_key)
    all_chunks = split_transcript_into_chunks(segments, max_chars=11000)
    active_models, model_contexts = _get_candidate_models(client)

    if not all_chunks:
        return {
            "clips": [],
            "hook_bank": [],
            "audience_niche": audience_niche,
            "remaining_chunks": [],
            "total_chunks": 0,
            "chunks_done": 0,
            "scanned_duration": duration,
            "client": client,
            "active_models": active_models,
            "model_contexts": model_contexts,
            "sentences": [],
            "audio_features": {"has_audio": False},
            "api_key": api_key,
        }

    # Pick initial chunks (covering up to ~25 mins, or at least the first chunk)
    initial_chunks = []
    for c in all_chunks:
        if c["start"] < initial_max_sec or len(initial_chunks) < 1:
            initial_chunks.append(c)
        else:
            break

    remaining_chunks = all_chunks[len(initial_chunks):]
    scanned_dur = min(duration, initial_chunks[-1]["end"]) if initial_chunks else duration

    # Compute Stage 0 once (audio first so energy peaks attach to sentences) and share with background scan
    from backend.services.engine.stage0_features import split_segments_into_sentences, extract_audio_features
    from backend.services.engine.pipeline import run_staged_engine_detailed

    audio_features = extract_audio_features(audio_path) if audio_path else {"has_audio": False}
    sentences = split_segments_into_sentences(segments, audio_features=audio_features)

    initial_clips = []
    hook_bank: List[Dict[str, Any]] = []
    resolved_niche = audience_niche
    try:
        detailed = run_staged_engine_detailed(
            segments=segments,
            duration=duration,
            api_key=api_key,
            audio_path=audio_path,
            job_id=job_id,
            video_id=video_id,
            window_start_sec=0.0,
            window_end_sec=scanned_dur,
            max_clips=20 if remaining_chunks else 30,
            client=client,
            sentences=sentences,
            audio_features=audio_features,
            audience_niche=audience_niche,
            video_title=video_title,
            video_description=video_description,
        )
        initial_clips = detailed.get("clips") or []
        hook_bank = detailed.get("hook_bank") or []
        resolved_niche = detailed.get("audience_niche") or resolved_niche
    except Exception as ex:
        print(f"[StagedEngine] Initial staged pipeline fallback due to: {ex}")

    if not initial_clips:
        raw_clips: List[Dict[str, Any]] = []
        for c in initial_chunks:
            clips = _call_groq_resilient(
                client, active_models, model_contexts, c["text"], duration,
                job_id=job_id, video_id=video_id,
            )
            raw_clips.extend(clips)
            if len(initial_chunks) > 1:
                time.sleep(0.3)

        snapped = [
            _snap_clip_to_segments(clip, segments, duration, idx)
            for idx, clip in enumerate(raw_clips)
        ]
        valid_clips = [c for c in snapped if c is not None]

        # Smart de-clustering and continuous learning ranking
        deduped = deduplicate_and_declutter_clips(valid_clips, duration=duration, max_clips=20)
        initial_clips = apply_learned_ranking(deduped)

    return {
        "clips": initial_clips,
        "hook_bank": hook_bank,
        "audience_niche": resolved_niche,
        "remaining_chunks": remaining_chunks,
        "total_chunks": len(all_chunks),
        "chunks_done": len(initial_chunks),
        "scanned_duration": scanned_dur,
        "client": client,
        "active_models": active_models,
        "model_contexts": model_contexts,
        "sentences": sentences,
        "audio_features": audio_features,
        "api_key": api_key,
    }

def detect_moments_for_single_chunk(
    chunk: Dict[str, Any],
    duration: float,
    client: Groq,
    active_models: List[str],
    model_contexts: Dict[str, int],
    all_segments: List[Dict[str, Any]],
    chunk_index_offset: int = 0,
    video_id: Optional[str] = None,
    job_id: Optional[str] = None,
    sentences: Optional[List[Dict[str, Any]]] = None,
    audio_features: Optional[Dict[str, Any]] = None,
    api_key: Optional[str] = None,
    audience_niche: Optional[str] = None,
    video_title: Optional[str] = None,
    video_description: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """
    Scans a single remaining window using the 5-stage Clip Engine (falling back to
    single-pass segment snapping if the staged pipeline yields no candidates).
    """
    try:
        from backend.services.engine.pipeline import run_staged_engine
        staged = run_staged_engine(
            segments=all_segments,
            duration=duration,
            api_key=api_key or "",
            job_id=job_id,
            video_id=video_id,
            window_start_sec=float(chunk.get("start", 0.0)),
            window_end_sec=float(chunk.get("end", duration)),
            max_clips=12,
            client=client,
            sentences=sentences,
            audio_features=audio_features,
            audience_niche=audience_niche,
            video_title=video_title,
            video_description=video_description,
        )
        if staged:
            return staged
    except Exception as ex:
        print(f"[StagedEngine] Background chunk fallback due to: {ex}")

    raw_clips = _call_groq_resilient(
        client, active_models, model_contexts, chunk["text"], duration,
        job_id=job_id, video_id=video_id,
    )
    snapped = [
        _snap_clip_to_segments(clip, all_segments, duration, idx + chunk_index_offset)
        for idx, clip in enumerate(raw_clips)
    ]
    return [c for c in snapped if c is not None]

def deduplicate_and_declutter_clips(
    clips: List[Dict[str, Any]],
    duration: float = 0.0,
    max_clips: int = 35,
    min_separation_same_section: float = 85.0,
) -> List[Dict[str, Any]]:
    """
    Smart Temporal Distribution & Anti-Clustering:
    1. Removes heavy overlap (IoU > 0.20 or overlap > 25% of shorter clip).
    2. Prevents 3-4 clips from cramping into the exact same 2-3 minute window.
    3. Handles long sections: If an interesting topic spans 6-15 minutes, allows up to 2 clips
       as long as they start at least 85-90 seconds apart and have distinct hooks/topics.
    4. Stratifies clips across the entire video so deep moments throughout the complete video are surfaced.
    """
    if not clips:
        return []

    # Sort candidates by virality score descending
    candidates = sorted(clips, key=lambda c: float(c.get("virality_score", 0)), reverse=True)
    kept: List[Dict[str, Any]] = []

    for c in candidates:
        c_start = float(c["start"])
        c_end = float(c["end"])
        c_dur = c_end - c_start
        c_hook = str(c.get("hook", "")).lower()
        c_words = set(re.findall(r"\w{4,}", c_hook))

        too_close = False
        same_section_count = 0

        for k in kept:
            k_start = float(k["start"])
            k_end = float(k["end"])
            k_dur = k_end - k_start
            k_hook = str(k.get("hook", "")).lower()

            # Rule 1: Direct Overlap Check (IoU > 0.20 or overlap > 25% of shorter clip)
            inter = max(0.0, min(c_end, k_end) - max(c_start, k_start))
            union = c_dur + k_dur - inter
            if union > 0 and (inter / union > 0.20):
                too_close = True
                break
            min_len = min(c_dur, k_dur)
            if min_len > 0 and (inter / min_len > 0.25):
                too_close = True
                break

            # Rule 2: Anti-Clustering (within ~85 seconds)
            dist = abs(c_start - k_start)
            if dist < min_separation_same_section:
                too_close = True
                break

            # Rule 3: Extended Section Guard (max 2 clips in any 5-minute / 300s window)
            if dist < 300.0:
                same_section_count += 1
                if same_section_count >= 2:
                    too_close = True
                    break

            # Rule 4: Hook repetition check
            k_words = set(re.findall(r"\w{4,}", k_hook))
            if c_words and k_words:
                common = c_words.intersection(k_words)
                if len(common) / min(len(c_words), len(k_words)) > 0.6:
                    too_close = True
                    break

        if not too_close:
            kept.append(c)

    return kept[:max_clips]

_deduplicate_clips = deduplicate_and_declutter_clips

def _extract_max_tokens_from_error(err_str: str) -> Optional[int]:
    """Extracts required max_tokens ceiling if Groq rejected request due to max_tokens limit."""
    m = re.search(r"less than or equal to\s*[`']?(\d+)[`']?", err_str, re.IGNORECASE)
    if m:
        try:
            return int(m.group(1))
        except ValueError:
            pass
    return None

def _get_candidate_models(client: Groq) -> Tuple[List[str], Dict[str, int]]:
    """Queries Groq for accessible models, records context windows, and orders them by priority."""
    model_contexts: Dict[str, int] = {}
    try:
        remote_models = client.models.list()
        for m in remote_models.data:
            model_contexts[m.id] = getattr(m, "context_window", 8192) or 8192
        available_ids = set(model_contexts.keys())
    except Exception:
        available_ids = set()

    candidates = []
    # Preferred order
    for m in PRIMARY_MODELS:
        if not available_ids or m in available_ids:
            candidates.append(m)

    # If none matched, take any available general LLM
    if not candidates and available_ids:
        for m in sorted(available_ids):
            low = m.lower()
            if not any(skip in low for skip in ["whisper", "guard", "orpheus", "safeguard", "vision", "embed"]):
                candidates.append(m)

    return (candidates or PRIMARY_MODELS, model_contexts)

def _call_groq_resilient(
    client: Groq,
    candidate_models: List[str],
    model_contexts: Dict[str, int],
    transcript_text: str,
    duration: float,
    job_id: Optional[str] = None,
    video_id: Optional[str] = None,
    system_prompt: Optional[str] = None,
    user_prompt_override: Optional[str] = None,
    stage: str = "mining",
    temperature: float = 0.2,
) -> List[Dict[str, Any]]:
    """
    Robust Groq completion handler with:
    - Pre-flight token budgeting (tiktoken-style estimate with 15% safety margin)
    - Rate limiter gating and header telemetry tracking
    - Exponential backoff with jitter on 429
    - Structured outputs with generous max_completion_tokens
    - Repair prompt on invalid / truncated JSON
    - Window subdivision fallback if large window fails
    - Structured observability logging (never exposing raw failures to UI)
    """
    last_err: Optional[Exception] = None

    active_system_prompt = system_prompt or SYSTEM_PROMPT
    if user_prompt_override:
        user_prompt = user_prompt_override
    else:
        creator_guidance = get_llm_guidance()
        user_prompt = (
            f"Total video duration: {duration:.1f} seconds.\n\n"
            f"Transcript:\n{transcript_text}\n\n"
            f"{creator_guidance}"
            f"Identify 5 to 15 top standalone moments (including any roasts, sharp critiques, or teaching on branding/marketing alongside stories, insights, opinions, lessons, and funny moments). Return a JSON object with key 'clips'."
        )

    estimated_prompt_tokens = estimate_tokens(active_system_prompt + "\n" + user_prompt)

    for model in candidate_models:
        ctx = model_contexts.get(model, 131072)
        # Allocate generous completion tokens (reasoning models consume tokens for internal chain-of-thought)
        if ctx <= 4096:
            target_tokens = min(2048, max(512, ctx - 1000))
        elif ctx <= 8192:
            target_tokens = 2800
        else:
            # Keep generous headroom without letting reasoning models burn 7,500 TPM per window
            target_tokens = 3200

        # Enforce rate limiter gating before dispatching call
        wait_for_rate_budget(estimated_prompt_tokens)

        # Retry loop per model
        for attempt in range(3):
            t_start = time.time()
            prompt_tokens_used = estimated_prompt_tokens
            cached_tokens_used = 0
            comp_tokens_used = 0
            status_code = 200

            try:
                create_kwargs: Dict[str, Any] = {
                    "model": model,
                    "temperature": temperature,
                    "max_tokens": target_tokens,
                    "response_format": {"type": "json_object"},
                    "messages": [
                        {"role": "system", "content": active_system_prompt},
                        {"role": "user", "content": user_prompt},
                    ],
                }
                # Dramatically cut latency & 400 JSON-truncation errors on Groq gpt-oss reasoning models
                if model.startswith("openai/gpt-oss"):
                    create_kwargs["reasoning_effort"] = "low"

                response = client.chat.completions.create(**create_kwargs)

                duration_ms = int((time.time() - t_start) * 1000)

                # Capture usage statistics (including cached_tokens for cost telemetry)
                if hasattr(response, "usage") and response.usage:
                    prompt_tokens_used = getattr(response.usage, "prompt_tokens", prompt_tokens_used)
                    comp_tokens_used = getattr(response.usage, "completion_tokens", 0)
                    details = getattr(response.usage, "prompt_tokens_details", None)
                    if details is not None:
                        cached_tokens_used = int(getattr(details, "cached_tokens", 0) or 0)

                content = response.choices[0].message.content or "{}"
                clips = _extract_clips_from_json_string(content)

                if clips and len(clips) > 0:
                    log_llm_call(
                        model=model,
                        stage=stage,
                        prompt_tokens=prompt_tokens_used,
                        cached_tokens=cached_tokens_used,
                        completion_tokens=comp_tokens_used,
                        duration_ms=duration_ms,
                        status_code=200,
                        retry_count=attempt,
                        job_id=job_id,
                        video_id=video_id,
                    )
                    return clips

                # If clips could not be extracted (truncated or invalid JSON), attempt repair prompt
                if content and len(content) > 10:
                    repair_prompt = (
                        "The previous output had invalid, truncated, or unparseable JSON. "
                        "Repair it and return ONLY valid JSON preserving its top-level key ('clips' or 'body_candidates'/'hook_bank'): \n"
                        f"{content[:3500]}"
                    )
                    try:
                        rep_start = time.time()
                        rep_response = client.chat.completions.create(
                            model=model,
                            temperature=0.1,
                            max_tokens=target_tokens,
                            response_format={"type": "json_object"},
                            messages=[
                                {"role": "system", "content": "You are a JSON repair tool. Output only valid JSON preserving the schema."},
                                {"role": "user", "content": repair_prompt},
                            ],
                        )
                        rep_ms = int((time.time() - rep_start) * 1000)
                        rep_content = rep_response.choices[0].message.content or "{}"
                        repaired_clips = _extract_clips_from_json_string(rep_content)
                        if repaired_clips:
                            log_llm_call(
                                model=model,
                                stage="repair",
                                prompt_tokens=estimate_tokens(repair_prompt),
                                completion_tokens=estimate_tokens(rep_content),
                                duration_ms=rep_ms,
                                status_code=200,
                                retry_count=attempt + 1,
                                job_id=job_id,
                                video_id=video_id,
                            )
                            return repaired_clips
                    except Exception as rep_err:
                        print(f"[Moments] Repair attempt failed: {rep_err}")

                break  # Next attempt or model

            except NotFoundError:
                break
            except (RateLimitError, APIStatusError) as e:
                status_code = getattr(e, "status_code", 400)
                err_str = str(e)
                duration_ms = int((time.time() - t_start) * 1000)

                # Check if Groq gave max_tokens ceiling
                ceiling = _extract_max_tokens_from_error(err_str)
                if ceiling and ceiling < target_tokens and attempt == 0:
                    target_tokens = ceiling
                    continue

                # Rate limited (429) -> apply exponential backoff + jitter
                if status_code == 429:
                    handle_rate_limit_error(e, attempt)
                    log_llm_call(
                        model=model,
                        stage="mining",
                        prompt_tokens=prompt_tokens_used,
                        completion_tokens=0,
                        duration_ms=duration_ms,
                        status_code=429,
                        retry_count=attempt + 1,
                        job_id=job_id,
                        video_id=video_id,
                        error=f"429 RateLimit: {err_str[:200]}",
                    )
                    continue

                # Token budget too large (413) -> split window and recurse
                if status_code == 413 or "too large" in err_str.lower():
                    log_llm_call(
                        model=model,
                        stage="mining",
                        prompt_tokens=prompt_tokens_used,
                        completion_tokens=0,
                        duration_ms=duration_ms,
                        status_code=413,
                        retry_count=attempt,
                        job_id=job_id,
                        video_id=video_id,
                        error="413 Request too large; splitting window.",
                    )
                    # Split transcript into 2 halves
                    lines = transcript_text.strip().split("\n")
                    if len(lines) >= 4:
                        mid = len(lines) // 2
                        left = "\n".join(lines[:mid])
                        right = "\n".join(lines[mid:])
                        c1 = _call_groq_resilient(
                            client, candidate_models, model_contexts, left, duration, job_id, video_id,
                            system_prompt=active_system_prompt, stage=stage, temperature=temperature,
                        )
                        c2 = _call_groq_resilient(
                            client, candidate_models, model_contexts, right, duration, job_id, video_id,
                            system_prompt=active_system_prompt, stage=stage, temperature=temperature,
                        )
                        return c1 + c2

                # Recover clips directly from Groq's failed_generation payload on 400 json_validate_failed
                if status_code == 400 and "failed_generation" in err_str:
                    try:
                        body = getattr(e, "body", None) or {}
                        failed_gen = ((body.get("error") or {}).get("failed_generation") or "") if isinstance(body, dict) else ""
                        if failed_gen:
                            recovered = _extract_clips_from_json_string(failed_gen)
                            if recovered:
                                log_llm_call(
                                    model=model,
                                    stage=stage,
                                    prompt_tokens=prompt_tokens_used,
                                    completion_tokens=0,
                                    duration_ms=duration_ms,
                                    status_code=200,
                                    retry_count=attempt,
                                    job_id=job_id,
                                    video_id=video_id,
                                )
                                return recovered
                    except Exception:
                        pass

                last_err = e
                log_llm_call(
                    model=model,
                    stage="mining",
                    prompt_tokens=prompt_tokens_used,
                    completion_tokens=0,
                    duration_ms=duration_ms,
                    status_code=status_code,
                    retry_count=attempt,
                    job_id=job_id,
                    video_id=video_id,
                    error=str(e)[:300],
                )
                break
            except Exception as e:
                last_err = e
                duration_ms = int((time.time() - t_start) * 1000)
                log_llm_call(
                    model=model,
                    stage="mining",
                    prompt_tokens=prompt_tokens_used,
                    completion_tokens=0,
                    duration_ms=duration_ms,
                    status_code=500,
                    retry_count=attempt,
                    job_id=job_id,
                    video_id=video_id,
                    error=str(e)[:300],
                )
                break

    if last_err:
        raise RuntimeError(f"Groq LLM error: {str(last_err)}")
    return []


def call_groq_json_resilient(
    client: Groq,
    system_prompt: str,
    user_prompt: str,
    preferred_models: Optional[List[str]] = None,
    stage: str = "poster_text",
    temperature: float = 0.2,
    job_id: Optional[str] = None,
    video_id: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    """
    Generic resilient JSON object caller routed through Groq's RateLimitTracker,
    structured response_format, 429 retry/backoff, and model fallback chain.
    """
    candidates, model_contexts = _get_candidate_models(client)
    ordered: List[str] = []
    for m in (preferred_models or ["openai/gpt-oss-120b", "openai/gpt-oss-20b"]):
        if m not in ordered:
            ordered.append(m)
    for m in candidates:
        if m not in ordered:
            ordered.append(m)

    estimated_prompt_tokens = estimate_tokens((system_prompt or "") + "\n" + (user_prompt or ""))
    for model in ordered:
        ctx = model_contexts.get(model, 131072)
        target_tokens = 2048 if ctx <= 4096 else (3500 if ctx <= 8192 else 4096)
        wait_for_rate_budget(estimated_prompt_tokens)
        for attempt in range(3):
            t_start = time.time()
            prompt_tokens_used = estimated_prompt_tokens
            comp_tokens_used = 0
            try:
                response = client.chat.completions.create(
                    model=model,
                    temperature=temperature,
                    max_tokens=target_tokens,
                    response_format={"type": "json_object"},
                    messages=[
                        {"role": "system", "content": system_prompt},
                        {"role": "user", "content": user_prompt},
                    ],
                )
                duration_ms = int((time.time() - t_start) * 1000)
                if hasattr(response, "usage") and response.usage:
                    prompt_tokens_used = getattr(response.usage, "prompt_tokens", prompt_tokens_used)
                    comp_tokens_used = getattr(response.usage, "completion_tokens", 0)
                raw = response.choices[0].message.content or "{}"
                cleaned = raw.strip()
                if cleaned.startswith("```"):
                    cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", cleaned, flags=re.IGNORECASE | re.DOTALL).strip()
                parsed = json.loads(cleaned)
                if isinstance(parsed, dict):
                    log_llm_call(
                        model=model,
                        stage=stage,
                        prompt_tokens=prompt_tokens_used,
                        completion_tokens=comp_tokens_used,
                        duration_ms=duration_ms,
                        status_code=200,
                        retry_count=attempt,
                        job_id=job_id,
                        video_id=video_id,
                    )
                    return parsed
                break
            except NotFoundError:
                break
            except (RateLimitError, APIStatusError) as e:
                status_code = getattr(e, "status_code", 400)
                duration_ms = int((time.time() - t_start) * 1000)
                ceiling = _extract_max_tokens_from_error(str(e))
                if ceiling and ceiling < target_tokens and attempt == 0:
                    target_tokens = ceiling
                    continue
                if status_code == 429:
                    handle_rate_limit_error(e, attempt)
                    log_llm_call(
                        model=model,
                        stage=stage,
                        prompt_tokens=prompt_tokens_used,
                        completion_tokens=0,
                        duration_ms=duration_ms,
                        status_code=429,
                        retry_count=attempt + 1,
                        job_id=job_id,
                        video_id=video_id,
                        error=str(e)[:200],
                    )
                    continue
                log_llm_call(
                    model=model,
                    stage=stage,
                    prompt_tokens=prompt_tokens_used,
                    completion_tokens=0,
                    duration_ms=duration_ms,
                    status_code=status_code,
                    retry_count=attempt,
                    job_id=job_id,
                    video_id=video_id,
                    error=str(e)[:300],
                )
                break
            except Exception as e:
                duration_ms = int((time.time() - t_start) * 1000)
                log_llm_call(
                    model=model,
                    stage=stage,
                    prompt_tokens=prompt_tokens_used,
                    completion_tokens=0,
                    duration_ms=duration_ms,
                    status_code=500,
                    retry_count=attempt,
                    job_id=job_id,
                    video_id=video_id,
                    error=str(e)[:300],
                )
                break
    return None

def _extract_clips_from_json_string(raw: str) -> List[Dict[str, Any]]:
    """Safely extracts clips/candidates/hook_bank list from raw model text (handles markdown, preamble, truncated JSON, etc.)."""
    t = raw.strip()
    # Strip markdown fences if present
    t = re.sub(r"^```(?:json)?\s*", "", t, flags=re.IGNORECASE)
    t = re.sub(r"\s*```$", "", t)

    # 1. Full JSON object match
    match = re.search(r"\{[\s\S]*\}", t)
    if match:
        try:
            data = json.loads(match.group(0))
            if isinstance(data, list):
                return data
            if isinstance(data, dict):
                if "body_candidates" in data or "hook_bank" in data:
                    merged: List[Dict[str, Any]] = []
                    for item in (data.get("body_candidates") or []):
                        if isinstance(item, dict):
                            item.setdefault("_mining_role", "body")
                            merged.append(item)
                    for item in (data.get("hook_bank") or []):
                        if isinstance(item, dict):
                            item["_mining_role"] = "hook_bank"
                            merged.append(item)
                    if merged:
                        return merged
                clips = data.get("clips") or data.get("candidates") or data.get("moments") or []
                if isinstance(clips, list) and clips:
                    return clips
        except Exception:
            pass

    # 2. Direct array match
    match_list = re.search(r"\[[\s\S]*\]", t)
    if match_list:
        try:
            data = json.loads(match_list.group(0))
            if isinstance(data, list) and data:
                return data
        except Exception:
            pass

    # 3. Truncated recovery: regex parse individual valid clip blocks { ... "start" ... "end" ... }
    recovered = []
    blocks = re.findall(r"\{[^{}]*\"start\"\s*:\s*[\d.]+[^{}]*\"end\"\s*:\s*[\d.]+[^{}]*\}", t)
    for b in blocks:
        try:
            item = json.loads(b)
            if isinstance(item, dict) and "start" in item and "end" in item:
                recovered.append(item)
        except Exception:
            continue

    return recovered

def _chunk_transcript_lines(lines: List[str], max_chars: int = 8000) -> List[str]:
    joined = "\n".join(lines)
    if len(joined) <= max_chars:
        return [joined]
    
    chunks = []
    current = []
    curr_len = 0
    for line in lines:
        if curr_len + len(line) + 1 > max_chars and current:
            chunks.append("\n".join(current))
            current = current[-3:] # keep small overlap
            curr_len = sum(len(c) + 1 for c in current)
        current.append(line)
        curr_len += len(line) + 1
    
    if current:
        chunks.append("\n".join(current))
    return chunks

def _snap_clip_to_segments(
    raw: Dict[str, Any],
    segments: List[Dict[str, Any]],
    duration: float,
    idx: int,
) -> Optional[Dict[str, Any]]:
    """Snaps LLM-suggested timestamps to actual spoken transcript boundaries."""
    try:
        raw_start = float(raw.get("start", 0))
        raw_end = float(raw.get("end", 0))
    except (ValueError, TypeError):
        return None

    if not segments or raw_end <= raw_start:
        return None

    prof = get_learning_profile()

    # Apply learned lead-in buffer to capture conversational hook setup
    lead_in = float(prof.get("hook_lead_in", 0.0) or 0.0)
    if lead_in > 1.2:
        # Shift start earlier to capture conversational context user always expands
        adjusted_raw_start = max(0.0, raw_start - min(5.0, lead_in))
        best_start_seg = min(segments, key=lambda s: abs(s["start"] - adjusted_raw_start))
    else:
        best_start_seg = min(segments, key=lambda s: abs(s["start"] - raw_start))

    best_end_seg = min(segments, key=lambda s: abs(s["end"] - raw_end))

    start = best_start_seg["start"]
    end = best_end_seg["end"]

    # Enforce adaptive minimum and maximum duration based on learned creator preferences
    raw_target = prof.get("preferred_duration", 45.0)
    if isinstance(raw_target, dict):
        target_dur = float(raw_target.get("seconds", 45.0) or 45.0)
    else:
        try:
            target_dur = float(raw_target or 45.0)
        except (ValueError, TypeError):
            target_dur = 45.0

    max_bound = 180 if target_dur > 75.0 else (120 if target_dur > 55.0 else 90)
    min_bound = 12 if target_dur < 30.0 else 18

    # If the user has a learned preference for in-depth clips, expand to encompass the complete explanation
    if target_dur > 55.0 and (end - start) < (target_dur * 0.65):
        for s in segments:
            if s["end"] > end and (s["end"] - start) <= min(max_bound, target_dur + 15):
                end = s["end"]
                if (end - start) >= (target_dur * 0.85) and any(s["text"].rstrip().endswith(p) for p in [".", "!", "?"]):
                    break

    if end - start < min_bound:
        for s in segments:
            if s["end"] > end and s["end"] - start <= max_bound:
                end = s["end"]
                if end - start >= min_bound + 5:
                    break

    if end - start > max_bound + 2:
        for s in reversed(segments):
            if s["end"] > start and s["end"] - start <= max_bound:
                end = s["end"]
                break

    core_start = max(0.0, round(start, 2))
    core_end = min(duration or end, round(end, 2))
    core_dur = core_end - core_start

    if core_dur < 10 or core_dur > (max_bound + 5):
        return None

    # Add ~5s editorial context buffer before & after (snapped to nearby segments)
    pad_before_sec = 5.0
    pad_after_sec = 5.0
    padded_start = max(0.0, core_start - pad_before_sec)
    for s in reversed(segments):
        if s["start"] <= core_start and s["start"] >= max(0.0, core_start - pad_before_sec - 4.0):
            padded_start = s["start"]
            if s["start"] <= core_start - pad_before_sec + 0.75:
                break

    max_dur = duration or (core_end + pad_after_sec + 10.0)
    padded_end = min(max_dur, core_end + pad_after_sec)
    for s in segments:
        if s["end"] >= core_end and s["end"] <= min(max_dur, core_end + pad_after_sec + 4.0):
            padded_end = s["end"]
            if s["end"] >= core_end + pad_after_sec - 0.75:
                break

    start = max(0.0, round(min(padded_start, core_start), 2))
    end = min(max_dur, round(max(padded_end, core_end), 2))
    clip_dur = end - start

    valid_types = {"story", "insight", "opinion", "lesson", "funny", "roast", "teaching"}
    raw_type = str(raw.get("type", "insight")).lower().strip()
    if raw_type in ("roast", "burn", "critique", "teardown"):
        clip_type = "roast"
    elif raw_type in ("teaching", "marketing", "branding", "masterclass", "tutorial"):
        clip_type = "teaching"
    elif raw_type in valid_types:
        clip_type = raw_type
    else:
        clip_type = "insight"

    score = float(raw.get("virality_score", 7.0))
    score = round(max(1.0, min(10.0, score)), 1)

    title = str(raw.get("title", "")).strip().replace("\n", " ")[:80]
    hook = str(raw.get("hook", "")).strip().replace("\n", " ")[:150]
    reason = str(raw.get("reason", "Engaging standalone moment.")).strip().replace("\n", " ")[:300]

    if not title:
        title = f"Clip at {int(start)}s"

    return {
        "id": f"clip_{idx}_{int(start)}_{int(end)}",
        "start": start,
        "end": end,
        "core_start": core_start,
        "core_end": core_end,
        "context_lead_in": round(max(0.0, core_start - start), 2),
        "context_lead_out": round(max(0.0, end - core_end), 2),
        "duration": round(clip_dur, 2),
        "title": title,
        "hook": hook,
        "type": clip_type,
        "reason": reason,
        "virality_score": score,
    }

def _deduplicate_clips(clips: List[Dict[str, Any]], iou_thresh: float = 0.55) -> List[Dict[str, Any]]:
    """Removes heavily overlapping moments, favoring higher virality score."""
    sorted_clips = sorted(clips, key=lambda c: c.get("virality_score", 0), reverse=True)
    kept: List[Dict[str, Any]] = []

    for clip in sorted_clips:
        overlap = False
        for k in kept:
            inter = max(0.0, min(clip["end"], k["end"]) - max(clip["start"], k["start"]))
            union = (clip["end"] - clip["start"]) + (k["end"] - k["start"]) - inter
            if union > 0 and (inter / union) > iou_thresh:
                overlap = True
                break
        if not overlap:
            kept.append(clip)

    return kept
