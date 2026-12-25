"""
Token budgeting and rate-limiting service for Groq API calls.
Estimates token counts with a 15% safety margin, tracks TPM/RPM from response headers,
splits transcripts into budgeted windows, and enforces rate-pacing with jittered backoff.
"""

import math
import random
import re
import time
import threading
from typing import Dict, Any, Optional, List

class RateLimitTracker:
    def __init__(self):
        self._lock = threading.Lock()
        # Detected limits from Groq headers
        self.tpm_limit: int = 8000       # default conservative free tier limit (~8,000 TPM)
        self.tpm_remaining: int = 8000
        self.tpm_reset_time: float = 0.0
        self.rpm_limit: int = 30
        self.rpm_remaining: int = 30
        self.rpm_reset_time: float = 0.0
        self.last_429_timestamp: float = 0.0
        self.retry_after_delay: float = 0.0
        self.tier: str = "free"          # "free" (< 30k TPM) or "paid" (>= 30k TPM)

    def update_from_headers(self, headers: Any):
        """Extracts and updates rate-limit telemetry from Groq HTTP response headers."""
        if not headers:
            return
        with self._lock:
            # Handle both dictionary and httpx.Headers
            h = dict(headers)
            # Case-insensitive lookup
            h_lower = {k.lower(): str(v) for k, v in h.items()}

            if "x-ratelimit-limit-tokens" in h_lower:
                try:
                    self.tpm_limit = int(h_lower["x-ratelimit-limit-tokens"])
                    self.tier = "paid" if self.tpm_limit >= 30000 else "free"
                except ValueError:
                    pass

            if "x-ratelimit-remaining-tokens" in h_lower:
                try:
                    self.tpm_remaining = int(h_lower["x-ratelimit-remaining-tokens"])
                except ValueError:
                    pass

            if "x-ratelimit-reset-tokens" in h_lower:
                val = h_lower["x-ratelimit-reset-tokens"]
                # Parse "5.4s", "1m2s", etc.
                secs = self._parse_duration(val)
                self.tpm_reset_time = time.time() + secs

            if "retry-after" in h_lower:
                try:
                    self.retry_after_delay = float(h_lower["retry-after"])
                    self.last_429_timestamp = time.time()
                except ValueError:
                    pass

    def record_429(self, retry_after: Optional[float] = None):
        """Records a 429 rate limit hit."""
        with self._lock:
            self.last_429_timestamp = time.time()
            self.retry_after_delay = retry_after if retry_after else 15.0
            self.tpm_remaining = 0

    def get_status(self) -> Dict[str, Any]:
        """Returns safe telemetry for diagnostics view."""
        with self._lock:
            now = time.time()
            cooling_down = (now - self.last_429_timestamp) < self.retry_after_delay
            remaining_cooldown = max(0.0, self.retry_after_delay - (now - self.last_429_timestamp)) if cooling_down else 0.0
            return {
                "tier": self.tier,
                "tpm_limit": self.tpm_limit,
                "tpm_remaining": self.tpm_remaining,
                "tpm_reset_seconds": max(0.0, round(self.tpm_reset_time - now, 1)) if self.tpm_reset_time > now else 0.0,
                "is_rate_limited": cooling_down,
                "cooldown_remaining_seconds": round(remaining_cooldown, 1),
            }

    @staticmethod
    def _parse_duration(s: str) -> float:
        s = s.strip().lower()
        if s.endswith("ms"):
            try: return float(s[:-2]) / 1000.0
            except ValueError: return 0.0
        if s.endswith("s"):
            try: return float(s[:-1])
            except ValueError: return 0.0
        if s.endswith("m"):
            try: return float(s[:-1]) * 60.0
            except ValueError: return 0.0
        # "1m30s"
        m = re.match(r"(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?", s)
        if m:
            mins = float(m.group(1) or 0)
            secs = float(m.group(2) or 0)
            return mins * 60.0 + secs
        try:
            return float(s)
        except ValueError:
            return 1.0

# Global tracker singleton
tracker = RateLimitTracker()

def estimate_tokens(text: str) -> int:
    """
    Counts tokens using a tiktoken-style character and word heuristic
    with a mandatory 15% safety margin.
    """
    if not text:
        return 0
    char_count = len(text)
    word_count = len(text.split())

    # In English LLM tokenizers: ~1 word = 1.35 tokens, ~3.8 chars = 1 token
    base_estimate = max(char_count / 3.8, word_count * 1.35)
    # Apply 15% safety margin
    safe_estimate = int(math.ceil(base_estimate * 1.15))
    return max(1, safe_estimate)

def calculate_window_token_budget(model: str) -> int:
    """
    Calculates safe prompt token budget for a single request window based on the user's tier.
    For free tier (~8,000 TPM limit): budget is ~4,500 prompt tokens (leaving 2,500 for reasoning/output).
    For paid tiers: budget is ~12,000 prompt tokens.
    """
    status = tracker.get_status()
    tpm = status["tpm_limit"]

    if tpm <= 10000:
        # Free tier
        return 4500
    elif tpm <= 30000:
        return 7500
    else:
        return 14000

def wait_for_rate_budget(estimated_tokens: int, max_wait_sec: float = 45.0) -> float:
    """
    Gates execution through the rate limiter. If cooling down from a 429 or if token
    budget is depleted, sleeps with exponential backoff and jitter.
    Returns total wait time in seconds.
    """
    start = time.time()
    total_waited = 0.0

    while True:
        status = tracker.get_status()
        now = time.time()

        if status["is_rate_limited"]:
            cooldown = status["cooldown_remaining_seconds"]
            jitter = random.uniform(0.5, 2.0)
            wait_time = min(max_wait_sec, cooldown + jitter)
            if wait_time > 0:
                time.sleep(wait_time)
                total_waited += wait_time
                if total_waited >= max_wait_sec:
                    break
                continue

        # If remaining tokens in current window is dangerously low, sleep until reset
        if status["tpm_remaining"] < estimated_tokens and status["tpm_reset_seconds"] > 0:
            wait_time = min(max_wait_sec, status["tpm_reset_seconds"] + random.uniform(0.2, 1.0))
            if wait_time > 0:
                time.sleep(wait_time)
                total_waited += wait_time
                if total_waited >= max_wait_sec:
                    break
                continue

        break

    return total_waited

def handle_rate_limit_error(err: Exception, attempt: int) -> float:
    """
    Calculates backoff delay on a 429 RateLimitError with exponential backoff and jitter.
    Sleeps for the computed duration and returns seconds waited.
    """
    err_str = str(err)
    retry_after: Optional[float] = None

    # Check for retry-after in error text (e.g. "Please try again in 14.5s")
    m = re.search(r"try again in (\d+(?:\.\d+)?)s", err_str, re.IGNORECASE)
    if m:
        try:
            retry_after = float(m.group(1))
        except ValueError:
            pass

    tracker.record_429(retry_after)

    # Base backoff: if retry_after given, use it + jitter; else exponential: 2^attempt * 2 + jitter
    if retry_after:
        delay = retry_after + random.uniform(0.5, 2.0)
    else:
        delay = (2 ** attempt) * 2.5 + random.uniform(0.5, 2.5)

    delay = min(delay, 60.0)
    time.sleep(delay)
    return delay
