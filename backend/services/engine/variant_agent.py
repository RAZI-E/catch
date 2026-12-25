"""
Dedicated A/B Hook Factory Agent (`VariantAgent`).
Generates 3 distinct visual and editorial hook variants for a given clip to enable
multi-variant testing (A/B/C) on TikTok/Reels/Shorts.
"""

import json
from typing import Any, Dict, List, Optional

from backend.services.moments import call_groq_json_resilient

VARIANT_AGENT_SYSTEM_PROMPT = """You are an elite short-form video growth hacker and creative director.
Your job is to take a clip's transcript and generate 3 completely distinct visual Hook Variations (A, B, and C) to A/B test on TikTok/Shorts/Reels.

The first 3 seconds dictate 90% of a short's success. 
Design 3 distinct strategies:
- Variant A: Fast & Kinetic (Aggressive zoom, rapid text, high energy).
- Variant B: Editorial & Visual (Heavy B-Roll, single-image poster text, cinematic).
- Variant C: Minimal & Direct (Clean typography, no b-roll, high contrast background).

For each variant, provide:
1. `id`: A unique variant ID (e.g., "var_a", "var_b", "var_c").
2. `name`: A catchy name for the strategy (e.g., "Kinetic Punch", "Editorial Story", "Minimal Hook").
3. `caption_style`: One of ["kinetic_lime", "cinematic_depth", "editorial_minimal", "swiss_impact", "organic_single_line"].
4. `broll_strategy`: How much B-roll to use (e.g., "heavy", "minimal", "none").
5. `zoom_strategy`: Camera movement style (e.g., "aggressive_punch", "slow_push", "static").
6. `reason`: 1-sentence explanation of why this hook variant will perform well.

Return ONLY valid JSON:
{
  "variants": [
    {
      "id": "var_a",
      "name": "Kinetic Punch",
      "caption_style": "kinetic_lime",
      "broll_strategy": "minimal",
      "zoom_strategy": "aggressive_punch",
      "reason": "Fast kinetic text combined with punch-ins retains ADHD viewers instantly."
    }
  ]
}"""

def generate_hook_variants(
    clip_id: str,
    hook_text: str,
    clip_duration: float,
    assets: Optional[List[Dict[str, Any]]] = None,
    client: Any = None,
    config: Optional[Dict[str, Any]] = None,
    video_id: Optional[str] = None,
) -> Dict[str, Any]:
    """Generates 3 distinct hook variants for a clip."""
    judge_cfg = (config or {}).get("pipeline", {}).get("judge", {})
    pref_models = [
        str(judge_cfg.get("model") or "openai/gpt-oss-120b"),
        str(judge_cfg.get("fallback_model") or "llama-3.3-70b-versatile"),
    ]

    has_broll = bool(assets and len(assets) > 0)
    
    # Deterministic fallback
    fallback_variants = [
        {
            "id": "var_a",
            "name": "Kinetic Punch",
            "caption_style": "kinetic_lime",
            "broll_strategy": "minimal" if has_broll else "none",
            "zoom_strategy": "aggressive_punch",
            "reason": "High energy typography and camera cuts designed for fast retention."
        },
        {
            "id": "var_b",
            "name": "Editorial Poster",
            "caption_style": "cinematic_depth",
            "broll_strategy": "heavy" if has_broll else "none",
            "zoom_strategy": "slow_push",
            "reason": "Cinematic visual storytelling using b-roll and elegant depth."
        },
        {
            "id": "var_c",
            "name": "Swiss Impact",
            "caption_style": "swiss_impact",
            "broll_strategy": "none",
            "zoom_strategy": "static",
            "reason": "Clean, distraction-free bold typography that immediately delivers value."
        }
    ]

    if client is not None:
        user_prompt = (
            f"Clip Duration: {clip_duration:.1f}s\n"
            f"Has B-Roll Available: {'Yes' if has_broll else 'No'}\n"
            f"Hook Transcript:\n\"{hook_text}\"\n"
        )
        parsed = call_groq_json_resilient(
            client=client,
            system_prompt=VARIANT_AGENT_SYSTEM_PROMPT,
            user_prompt=user_prompt,
            preferred_models=pref_models,
            stage="hook_variants",
            temperature=0.3,
            video_id=video_id,
        )
        if isinstance(parsed, dict) and parsed.get("variants") and len(parsed["variants"]) >= 2:
            return {"clip_id": clip_id, "variants": parsed["variants"][:3], "source": "groq"}

    return {"clip_id": clip_id, "variants": fallback_variants, "source": "deterministic"}
