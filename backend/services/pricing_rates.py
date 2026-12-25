"""
Configurable reference Groq Developer-tier pricing rates (Dec 2026 defaults)
and cost estimation helpers for per-video StructuredLogRecord telemetry.
"""

from typing import Dict

# Audio STT rates ($ per audio hour)
WHISPER_RATES_PER_HOUR_USD: Dict[str, float] = {
    "whisper-large-v3-turbo": 0.04,
}

# LLM token rates ($ per 1,000,000 tokens)
LLM_RATES_PER_1M_USD: Dict[str, Dict[str, float]] = {
    "openai/gpt-oss-20b": {
        "input": 0.17,
        "cached_input": 0.09,
        "output": 0.36,
    },
    "openai/gpt-oss-120b": {
        "input": 0.33,
        "cached_input": 0.165,
        "output": 0.71,
    },
}

ALLOWED_CHAT_MODELS = frozenset(LLM_RATES_PER_1M_USD.keys())
ALLOWED_TRANSCRIPTION_MODELS = frozenset(WHISPER_RATES_PER_HOUR_USD.keys())


def estimate_call_cost_usd(
    model: str,
    prompt_tokens: int = 0,
    cached_tokens: int = 0,
    completion_tokens: int = 0,
    audio_seconds: float = 0.0,
) -> float:
    """Computes estimated USD cost for a single Groq STT or LLM call."""
    m = (model or "").strip()
    cost = 0.0

    if audio_seconds and audio_seconds > 0:
        hr_rate = WHISPER_RATES_PER_HOUR_USD.get(m, WHISPER_RATES_PER_HOUR_USD["whisper-large-v3-turbo"])
        cost += (float(audio_seconds) / 3600.0) * hr_rate

    if prompt_tokens or cached_tokens or completion_tokens:
        rates = LLM_RATES_PER_1M_USD.get(m)
        if rates:
            non_cached = max(0, int(prompt_tokens) - int(cached_tokens))
            cost += (non_cached / 1_000_000.0) * rates["input"]
            cost += (max(0, int(cached_tokens)) / 1_000_000.0) * rates["cached_input"]
            cost += (max(0, int(completion_tokens)) / 1_000_000.0) * rates["output"]

    return round(cost, 6)
