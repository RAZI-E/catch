from copy import deepcopy
from pathlib import Path
import yaml
from typing import Dict, Any

from backend.config import ROOT_DIR

VIRAL_PILLAR_DEFINITIONS: Dict[str, str] = {
    "steps": "Numbered frameworks, multi-step processes ('two advantages', 'step 1/2/3').",
    "tools": "Specific software, apps, AI stacks, hardware, or named resources.",
    "content_ideas": "Actionable creative formats, hooks, angles, or repeatable content archetypes.",
    "tips_tricks": "Tactical shortcuts, editing hacks, workflow tweaks, quick wins.",
    "money_business": "Revenue, clients, jobs, pricing, monetization, or career ROI (even without saying 'money').",
    "techniques": "Non-obvious methods, psychological principles, or counter-intuitive frameworks.",
}

DEFAULT_CONFIG: Dict[str, Any] = {
    "pipeline": {
        "miner": {
            "model": "openai/gpt-oss-20b",
            "fallback_model": "openai/gpt-oss-120b",
            "temperature": 0.2,
            "max_tokens": 4500,
        },
        "judge": {
            "model": "openai/gpt-oss-120b",
            "fallback_model": "openai/gpt-oss-20b",
            "temperature": 0.1,
            "max_tokens": 5000,
        },
        "writer": {
            "model": "openai/gpt-oss-120b",
            "fallback_model": "openai/gpt-oss-20b",
            "temperature": 0.2,
            "max_tokens": 4500,
        },
    },
    "engine": {
        "audio_features": True,
        "min_duration_sec": 20.0,
        "target_sweet_spot_sec": 32.0,
        "max_duration_sec": 42.0,
        "dense_list_max_duration_sec": 55.0,
        "context_expanded_max_duration_sec": 65.0,
        "context_expanded_hard_max_duration_sec": 80.0,
        "hard_min_duration_sec": 18.0,
        "hard_max_duration_sec": 60.0,
        "pre_roll_ms": 150,
        "post_roll_ms": 200,
        "context_pad_before_sec": 5.0,
        "context_pad_after_sec": 5.0,
        "max_category_pct": 0.40,
        "mmr_lambda": 0.70,
        "iou_threshold": 0.30,
        "viral_pillars": list(VIRAL_PILLAR_DEFINITIONS.keys()),
        "weights": {
            "hook_strength": 0.25,
            "pillar_compounding": 0.20,
            "shortform_tightness": 0.20,
            "standalone_clarity": 0.15,
            "audience_alignment": 0.10,
            "emotional_delivery": 0.10,
        },
    },
}


def load_models_config() -> Dict[str, Any]:
    cfg = deepcopy(DEFAULT_CONFIG)
    yaml_path = ROOT_DIR / "models.yaml"
    if yaml_path.is_file():
        try:
            with open(yaml_path, "r", encoding="utf-8") as f:
                data = yaml.safe_load(f)
                if isinstance(data, dict):
                    if isinstance(data.get("pipeline"), dict):
                        for k, v in data["pipeline"].items():
                            if isinstance(v, dict) and isinstance(cfg["pipeline"].get(k), dict):
                                cfg["pipeline"][k].update(v)
                            else:
                                cfg["pipeline"][k] = v
                    if isinstance(data.get("engine"), dict):
                        eng = dict(data["engine"])
                        if isinstance(eng.get("weights"), dict):
                            cfg["engine"]["weights"].update(eng.pop("weights"))
                        cfg["engine"].update(eng)
                    return cfg
        except Exception as e:
            print(f"[EngineConfig] Failed to parse models.yaml: {e}")
    return cfg
