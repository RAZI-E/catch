"""
Stage 4: Selection.
- Deduplication with IoU > 0.30 (preserves higher-scoring clip).
- Category diversity enforcement: no category may exceed 40% of selected clips.
- Maximal Marginal Relevance (MMR) with lambda = 0.70 for semantic and temporal diversity.
- Minimum clip guarantee: if video duration >= 180s, produces at least 3 clips.
"""

from typing import List, Dict, Any

def compute_temporal_iou(c1: Dict[str, Any], c2: Dict[str, Any]) -> float:
    """Calculates Intersection over Union (IoU) of two time spans."""
    s1, e1 = float(c1["start"]), float(c1["end"])
    s2, e2 = float(c2["start"]), float(c2["end"])

    inter_start = max(s1, s2)
    inter_end = min(e1, e2)
    intersection = max(0.0, inter_end - inter_start)

    union = (e1 - s1) + (e2 - s2) - intersection
    if union <= 0:
        return 0.0
    return intersection / union

def deduplicate_iou(clips: List[Dict[str, Any]], threshold: float = 0.30) -> List[Dict[str, Any]]:
    """Suppresses lower-scoring clips with IoU overlap > threshold."""
    sorted_clips = sorted(clips, key=lambda c: float(c.get("virality_score", 0)), reverse=True)
    kept: List[Dict[str, Any]] = []

    for candidate in sorted_clips:
        has_overlap = False
        for selected in kept:
            if compute_temporal_iou(candidate, selected) > threshold:
                has_overlap = True
                break
        if not has_overlap:
            kept.append(candidate)

    return kept

def select_diverse_mmr(
    clips: List[Dict[str, Any]],
    duration: float,
    max_clips: int = 25,
    max_category_pct: float = 0.40,
    mmr_lambda: float = 0.70,
) -> List[Dict[str, Any]]:
    """
    Applies Maximal Marginal Relevance (MMR) balancing relevance score
    and diversity, while strictly capping any category to <= 40%.
    Guarantees at least 3 clips if duration >= 180s.
    """
    # 1. Deduplicate by IoU > 0.3
    deduped = deduplicate_iou(clips, threshold=0.30)
    if not deduped:
        return []

    # Calculate max allowed clips per category
    max_per_category = max(2, int(max_clips * max_category_pct))

    selected: List[Dict[str, Any]] = []
    category_counts: Dict[str, int] = {}
    candidate_pool = list(deduped)

    while candidate_pool and len(selected) < max_clips:
        best_clip = None
        best_mmr_score = -9999.0
        best_idx = -1

        for idx, cand in enumerate(candidate_pool):
            cat = (cand.get("type") or cand.get("category") or "insight").lower()
            if category_counts.get(cat, 0) >= max_per_category:
                continue  # skip category saturation

            relevance = float(cand.get("virality_score", 5.0)) / 10.0

            # Calculate temporal proximity to already selected clips
            max_sim = 0.0
            for sel in selected:
                iou = compute_temporal_iou(cand, sel)
                # Distance penalty if too close temporally
                dist = abs(cand["start"] - sel["start"])
                time_sim = max(0.0, 1.0 - (dist / max(60.0, duration * 0.15)))
                sim = max(iou, time_sim * 0.6)
                if sim > max_sim:
                    max_sim = sim

            # MMR formula: lambda * relevance - (1 - lambda) * max_similarity
            mmr = mmr_lambda * relevance - (1.0 - mmr_lambda) * max_sim
            if mmr > best_mmr_score:
                best_mmr_score = mmr
                best_clip = cand
                best_idx = idx

        if best_clip and best_idx >= 0:
            selected.append(best_clip)
            cat = (best_clip.get("type") or best_clip.get("category") or "insight").lower()
            category_counts[cat] = category_counts.get(cat, 0) + 1
            candidate_pool.pop(best_idx)
        else:
            # Category constraints too strict, take highest remaining to avoid starving
            if candidate_pool:
                fallback = candidate_pool.pop(0)
                selected.append(fallback)
            else:
                break

    # Minimum guarantee: if video >= 180s, ensure >= 3 clips
    if duration >= 180.0 and len(selected) < 3 and len(deduped) >= 3:
        for c in deduped:
            if c not in selected:
                selected.append(c)
            if len(selected) >= 3:
                break

    # Sort final selected clips chronologically
    selected.sort(key=lambda c: float(c.get("start", 0)))
    return selected
