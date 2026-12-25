"""
Unified Staged Clip Engine Pipeline (Data-Driven Short-Form Packaging).
Executes:
Stage 0: Sentence splitting, word alignment, RMS energy peaks, silence map, repetition & enum cues
Stage 1: Dual mining (body_candidates across 6 viral pillars + hook_bank) & audience avatar lock
Stage 2: Boundary refinement, EDL jump-cut tightener, cross-video hook stitching & Part-Series splitter
Stage 3: 6-axis Viral Judge (openai/gpt-oss-120b), pillar compounding, green/orange tiers, tournament
Stage 4: Selection (IoU dedup, <= 40% per category, MMR diversity)
Stage 5: Anti-AI-slop 1-line headline, theme pick, editing cue sheet & learned ranking
"""

from pathlib import Path
from typing import List, Dict, Any, Optional
from groq import Groq

from backend.services.engine.config import load_models_config
from backend.services.engine.stage0_features import (
    split_segments_into_sentences,
    extract_audio_features,
    extract_internal_silences,
    enrich_sentences_with_signals,
)
from backend.services.engine.stage1_miner import mine_candidate_windows_dual
from backend.services.engine.stage2_refiner import (
    refine_clip_boundaries,
    stitch_hooks_with_llm,
    split_dense_series_candidates,
)
from backend.services.engine.stage3_judge import (
    judge_candidates_with_llm,
    score_candidate_rubric,
    run_pairwise_tournament,
)
from backend.services.engine.stage4_selector import select_diverse_mmr
from backend.services.engine.stage5_writer import write_clips_with_llm
from backend.services.feedback import get_learning_profile
from backend.services.learning import get_active_lessons
from backend.services.ranking import apply_learned_ranking


def run_staged_engine_detailed(
    segments: List[Dict[str, Any]],
    duration: float,
    api_key: str,
    audio_path: Optional[Path] = None,
    active_lessons: Optional[List[str]] = None,
    job_id: Optional[str] = None,
    video_id: Optional[str] = None,
    window_start_sec: float = 0.0,
    window_end_sec: Optional[float] = None,
    max_clips: int = 30,
    client: Optional[Any] = None,
    sentences: Optional[List[Dict[str, Any]]] = None,
    audio_features: Optional[Dict[str, Any]] = None,
    audience_niche: Optional[str] = None,
    video_title: Optional[str] = None,
    video_description: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Runs the complete 5-stage clip finding pipeline and returns
    {"clips": [...], "hook_bank": [...], "audience_niche": "..."}.
    """
    config = load_models_config()
    llm_client = client or Groq(api_key=api_key)

    lessons = active_lessons if active_lessons is not None else get_active_lessons(video_id=video_id)
    learned_profile = get_learning_profile()

    # Stage 0: Audio features (RMS energy + silence) first so sentences receive energy annotations
    resolved_audio_features = audio_features
    if resolved_audio_features is None and config["engine"].get("audio_features", True) and audio_path:
        resolved_audio_features = extract_audio_features(audio_path)

    if sentences is not None:
        resolved_sentences = enrich_sentences_with_signals(sentences, audio_features=resolved_audio_features)
    else:
        resolved_sentences = split_segments_into_sentences(segments, audio_features=resolved_audio_features)

    internal_silences = extract_internal_silences(
        resolved_sentences,
        audio_features=resolved_audio_features,
        min_gap_sec=0.45,
    )

    # Stage 1: Dual Mining (body_candidates + hook_bank) with Audience Lock
    mined = mine_candidate_windows_dual(
        sentences=resolved_sentences,
        duration=duration,
        client=llm_client,
        config=config,
        active_lessons=lessons,
        job_id=job_id,
        video_id=video_id,
        window_start_sec=window_start_sec,
        window_end_sec=window_end_sec,
        audience_niche=audience_niche,
        video_title=video_title,
        video_description=video_description,
    )
    candidates = mined.get("body_candidates") or []
    hook_bank = mined.get("hook_bank") or []
    resolved_niche = mined.get("audience_niche") or audience_niche

    if not candidates:
        return {"clips": [], "hook_bank": hook_bank, "audience_niche": resolved_niche}

    # Stage 2: Boundary refinement, EDL Tightener, Hook Stitching & Part-Series splitting
    refined_candidates = []
    min_dur = float(config["engine"].get("min_duration_sec", 20.0))
    max_dur = float(config["engine"].get("max_duration_sec", 42.0))
    dense_max = float(config["engine"].get("dense_list_max_duration_sec", 55.0))
    ctx_max = float(config["engine"].get("context_expanded_max_duration_sec", 65.0))
    ctx_hard_max = float(config["engine"].get("context_expanded_hard_max_duration_sec", 80.0))
    pre_roll_sec = float(config["engine"].get("pre_roll_ms", 150)) / 1000.0
    post_roll_sec = float(config["engine"].get("post_roll_ms", 200)) / 1000.0
    context_pad_before_sec = float(config["engine"].get("context_pad_before_sec", 5.0))
    context_pad_after_sec = float(config["engine"].get("context_pad_after_sec", 5.0))

    for c in candidates:
        refined = refine_clip_boundaries(
            candidate=c,
            sentences=resolved_sentences,
            duration=duration,
            min_duration=min_dur,
            max_duration=max_dur,
            dense_list_max_duration=dense_max,
            context_expanded_max_duration=ctx_max,
            context_expanded_hard_max_duration=ctx_hard_max,
            pre_roll_sec=pre_roll_sec,
            post_roll_sec=post_roll_sec,
            context_pad_before_sec=context_pad_before_sec,
            context_pad_after_sec=context_pad_after_sec,
            audio_features=resolved_audio_features,
            learned_profile=learned_profile,
            internal_silences=internal_silences,
            client=llm_client,
            config=config,
            job_id=job_id,
            video_id=video_id,
        )
        refined_candidates.append(refined)

    # Split 3+ point enumerations > 40s into focused Part-Series clips
    series_candidates = split_dense_series_candidates(refined_candidates, resolved_sentences, duration=duration)

    # Cross-video Hook-Body stitching (openai/gpt-oss-120b batch)
    stitched_candidates = stitch_hooks_with_llm(
        candidates=series_candidates,
        hook_bank=hook_bank,
        client=llm_client,
        config=config,
        job_id=job_id,
        video_id=video_id,
    )

    # Stage 3: 6-axis Viral Judge rubric scoring, deterministic penalties & quote verification
    judged_candidates = judge_candidates_with_llm(
        candidates=stitched_candidates,
        client=llm_client,
        config=config,
        active_lessons=lessons,
        job_id=job_id,
        video_id=video_id,
        audience_niche=resolved_niche,
    )

    scored_candidates = []
    weights = config["engine"].get("weights")
    for r in judged_candidates:
        scored = score_candidate_rubric(r, weights=weights)
        scored_candidates.append(scored)

    tournament_ranked = run_pairwise_tournament(scored_candidates, top_k=12)

    # Stage 4: Selection with IoU dedup and MMR diversity
    selected_clips = select_diverse_mmr(
        clips=tournament_ranked,
        duration=duration,
        max_clips=max_clips,
        max_category_pct=config["engine"].get("max_category_pct", 0.40),
        mmr_lambda=config["engine"].get("mmr_lambda", 0.70),
    )

    # Stage 5: Anti-slop 1-line headline, theme recommendation & editing cue sheet
    written_clips = write_clips_with_llm(
        clips=selected_clips,
        client=llm_client,
        config=config,
        job_id=job_id,
        video_id=video_id,
    )

    for idx, formatted in enumerate(written_clips):
        formatted["id"] = f"c_{idx}_{int(formatted['start'])}_{int(formatted['end'])}"
        # Catch Studio delivers full contiguous clips with no internal jump-cuts or stitched pre-hooks
        formatted["excised_spans"] = []
        formatted["edit_segments"] = []
        formatted["is_stitched"] = False
        formatted["stitched_hook_source_time"] = None
        formatted["net_duration"] = round(max(0.0, float(formatted["end"]) - float(formatted["start"])), 1)

    ranked_clips = apply_learned_ranking(written_clips, video_id=video_id)
    return {
        "clips": ranked_clips,
        "hook_bank": hook_bank,
        "audience_niche": resolved_niche,
    }


def run_staged_engine(
    segments: List[Dict[str, Any]],
    duration: float,
    api_key: str,
    audio_path: Optional[Path] = None,
    active_lessons: Optional[List[str]] = None,
    job_id: Optional[str] = None,
    video_id: Optional[str] = None,
    window_start_sec: float = 0.0,
    window_end_sec: Optional[float] = None,
    max_clips: int = 30,
    client: Optional[Any] = None,
    sentences: Optional[List[Dict[str, Any]]] = None,
    audio_features: Optional[Dict[str, Any]] = None,
    audience_niche: Optional[str] = None,
    video_title: Optional[str] = None,
    video_description: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """Backward-compatible entry point returning the finalized list of packaged clips."""
    res = run_staged_engine_detailed(
        segments=segments,
        duration=duration,
        api_key=api_key,
        audio_path=audio_path,
        active_lessons=active_lessons,
        job_id=job_id,
        video_id=video_id,
        window_start_sec=window_start_sec,
        window_end_sec=window_end_sec,
        max_clips=max_clips,
        client=client,
        sentences=sentences,
        audio_features=audio_features,
        audience_niche=audience_niche,
        video_title=video_title,
        video_description=video_description,
    )
    return res["clips"]
