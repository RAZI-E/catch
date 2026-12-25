"""
Stage 5: Anti-AI-Slop Short-Form Packaging & Editing Cue Sheet Writer.
- Uses configured Writer LLM (openai/gpt-oss-120b) to generate:
  1) Anti-AI-slop 1-line headline (<= 8-10 words, banning generic GPT cliches)
  2) headline_accent_words (1-2 high-impact words to highlight in warm amber/orange on dark theme)
  3) recommended_theme ("white_practical" | "dark_theory")
  4) Editing Cue Sheet:
     - music_guidance: {bpm_range, mood, mix_db}
     - broll_cues: 1-2 relatable pop-culture/movie or organic visual ideas (no generic stock!)
     - zoom_cut_timestamps: exact timestamps from Stage 0/2 enumerations
- Enforces <= 60 char title, normalized ClipType, and preserves EDL metadata.
"""

import json
import re
import time
from typing import Dict, Any, List, Optional

from backend.services.engine.zoom_beats import detect_zoom_beats_heuristic
from backend.services.logger import log_llm_call
from backend.services.rate_limiter import estimate_tokens, wait_for_rate_budget

VALID_CLIP_TYPES = {"story", "insight", "opinion", "lesson", "funny", "roast", "teaching"}

CATEGORY_ALIASES = {
    "debate": "opinion",
    "tutorial": "teaching",
    "marketing": "teaching",
    "branding": "teaching",
    "masterclass": "teaching",
    "humor": "funny",
    "comedy": "funny",
    "quote": "insight",
    "burn": "roast",
    "critique": "roast",
    "teardown": "roast",
}

BANNED_AI_SLOP_PATTERNS = (
    r"^boost your\b",
    r"^unlock the power of\b",
    r"^unlock the secret[s]? of\b",
    r"^elevate your\b",
    r"^supercharge your\b",
    r"^unleash your\b",
    r"^master the art of\b",
    r"^transform your\b",
    r"\bby following these tips\b",
    r"\bgame[- ]?changer\b",
)

PRACTICAL_PILLARS = {"steps", "tools", "content_ideas", "tips_tricks"}
THEORY_PILLARS = {"techniques", "money_business"}

WRITER_SYSTEM_PROMPT = """You are a razor-sharp short-form viral packaging director (Reels/Shorts/TikTok).
For each clip, output:
- title: Specific library card title (<= 55 chars, human tone).
- headline: Single-line on-screen hook headline rendered ABOVE the clip (MAX 8-10 words).
  STRICT ANTI-SLOP BAN: NEVER write generic AI cliches like "Boost your...", "Unlock the power of...", "Elevate your...", "Supercharge...", "Master the art of...", or "Increase X by following these tips".
  Target specific, human creator phrasing like: "Retention hack only top 1% editors know" or "Useful tools for editors — Part 1".
- on_screen_text: Short 4-8 word uppercase/punchy version of the headline.
- headline_accent_words: 1-2 key words from the headline to highlight in warm amber/orange.
- recommended_theme: "white_practical" (for tactical tips, tools, steps, tutorials) OR "dark_theory" (for stories, philosophy, opinions, mindset, money theory).
- music_guidance: {"bpm_range": "85-105 BPM", "mood": "specific mood e.g. tech/minimal or cinematic tension", "mix_db": -18}
- broll_cues: 1-2 concrete visual / movie / pop-culture cutaways (NEVER suggest generic stock footage like "person typing on laptop").

Output ONLY valid JSON:
{
  "clips": [
    {
      "idx": 0,
      "title": "Why 90% of Edits Lose Viewers",
      "headline": "Retention hack only top 1% editors know",
      "on_screen_text": "RETENTION HACK TOP 1% EDITORS KNOW",
      "headline_accent_words": ["top 1%", "know"],
      "recommended_theme": "dark_theory",
      "music_guidance": {"bpm_range": "92-108 BPM", "mood": "tech/minimal", "mix_db": -18},
      "broll_cues": ["Spider-Verse fast pacing whip-pan cut", "Minimal Premiere timeline waveform zoom"]
    }
  ]
}"""


def normalize_clip_type(raw_type: Optional[str]) -> str:
    val = str(raw_type or "insight").lower().strip()
    if val in VALID_CLIP_TYPES:
        return val
    return CATEGORY_ALIASES.get(val, "insight")


def sanitize_headline(raw_headline: str, fallback_title: str = "Why this works") -> str:
    text = re.sub(r"[\r\n\t]+", " ", str(raw_headline or "")).strip(" \"'")
    for pat in BANNED_AI_SLOP_PATTERNS:
        if re.search(pat, text, flags=re.IGNORECASE):
            cleaned = re.sub(pat, "", text, flags=re.IGNORECASE).strip(" :,-")
            if len(cleaned.split()) >= 3:
                text = cleaned[0].upper() + cleaned[1:]
            else:
                text = fallback_title
            break
    words = text.split()
    if len(words) > 10:
        text = " ".join(words[:10])
    if not text:
        text = " ".join(fallback_title.split()[:10])
    return text


def infer_recommended_theme(clip: Dict[str, Any]) -> str:
    explicit = str(clip.get("recommended_theme") or "").strip().lower()
    if explicit in ("white_practical", "dark_theory"):
        return explicit
    pillars = set(clip.get("viral_pillars") or [])
    if pillars & PRACTICAL_PILLARS:
        return "white_practical"
    cat = normalize_clip_type(clip.get("type") or clip.get("category"))
    if cat == "teaching":
        return "white_practical"
    if pillars & THEORY_PILLARS or cat in ("story", "opinion", "roast", "lesson"):
        return "dark_theory"
    return "white_practical"


def pick_accent_words(headline: str, explicit: Any = None) -> List[str]:
    if isinstance(explicit, list) and explicit:
        cleaned = [str(w).strip() for w in explicit if str(w).strip() and str(w).strip().lower() in headline.lower()]
        if cleaned:
            return cleaned[:2]
    tokens = [w.strip(".,!?\"'") for w in headline.split() if len(w.strip(".,!?\"'")) >= 4]
    # Prefer numeric tokens or high-salience words near the end of the headline
    nums = [w for w in headline.split() if any(ch.isdigit() or ch == "%" for ch in w)]
    if nums:
        out = nums[:1]
        if tokens and tokens[-1] not in out:
            out.append(tokens[-1])
        return out[:2]
    return tokens[-2:] if len(tokens) >= 2 else (tokens[:1] or headline.split()[:1])


def default_music_guidance(clip: Dict[str, Any]) -> Dict[str, Any]:
    existing = clip.get("music_guidance")
    if isinstance(existing, dict) and existing.get("mood"):
        mix_db = int(existing.get("mix_db", -18))
        return {
            "bpm_range": str(existing.get("bpm_range", "90-108 BPM")),
            "mood": str(existing.get("mood")),
            "mix_db": max(-22, min(-14, mix_db)),
        }
    cat = normalize_clip_type(clip.get("type") or clip.get("category"))
    peak_z = float(clip.get("peak_energy_zscore", 0.0))
    if cat in ("roast", "opinion") or peak_z > 1.2:
        return {"bpm_range": "100-115 BPM", "mood": "upbeat-tense / percussive drive", "mix_db": -15}
    if cat in ("story", "lesson"):
        return {"bpm_range": "80-95 BPM", "mood": "cinematic / subtle Hans Zimmer tension", "mix_db": -18}
    return {"bpm_range": "88-105 BPM", "mood": "tech / clean minimal groove", "mix_db": -18}


def write_clip_metadata(clip: Dict[str, Any]) -> Dict[str, Any]:
    """
    Enforces title <= 60 chars, anti-slop 1-line headline (<= 10 words), normalized ClipType,
    recommended_theme, accent words, editing cue sheet, and preserves EDL fields.
    """
    title = str(clip.get("title") or "Viral Highlight").strip()

    clean_title = re.sub(r"[\r\n\t]+", " ", title).strip("\"'")
    if len(clean_title) > 60:
        clean_title = clean_title[:57].rstrip() + "..."

    hook = (clip.get("hook") or "").strip()
    if not hook and clip.get("transcript_text"):
        sentences = clip["transcript_text"].split(".")
        hook = sentences[0].strip() if sentences else ""

    raw_headline = clip.get("headline") or clean_title
    headline = sanitize_headline(raw_headline, fallback_title=clean_title)
    if clip.get("series_part") and "part" not in headline.lower():
        part_num = clip["series_part"]
        base_words = headline.split()[:7]
        headline = f"{' '.join(base_words)} — Part {part_num}"

    accent_words = pick_accent_words(headline, clip.get("headline_accent_words"))
    recommended_theme = infer_recommended_theme(clip)

    on_screen_text = (clip.get("on_screen_text") or "").strip()
    if not on_screen_text:
        on_screen_text = headline.upper()

    norm_type = normalize_clip_type(clip.get("type") or clip.get("category"))
    start = float(clip.get("start", 0.0))
    end = float(clip.get("end", start))

    music = default_music_guidance(clip)
    raw_broll = clip.get("broll_cues")
    if isinstance(raw_broll, list) and raw_broll:
        broll_cues = [str(b).strip() for b in raw_broll if str(b).strip() and "stock" not in str(b).lower()][:2]
    else:
        broll_cues = [f"Quick screen-recording or UI close-up illustrating: {headline[:45]}"]

    zoom_ts = [round(float(t), 2) for t in (clip.get("zoom_cut_timestamps") or []) if t is not None]
    raw_beats = clip.get("zoom_beats")
    if isinstance(raw_beats, list) and raw_beats:
        zoom_beats = raw_beats
    else:
        synth_segs = [{"start": start, "end": end, "text": clip.get("transcript_text") or hook, "energy_zscore": clip.get("peak_energy_zscore", 0.0)}]
        zoom_beats = detect_zoom_beats_heuristic(start, end, segments=synth_segs, zoom_cut_timestamps=zoom_ts)

    out = dict(clip)
    out["title"] = clean_title
    out["headline"] = headline
    out["headline_accent_words"] = accent_words
    out["recommended_theme"] = recommended_theme
    out["hook"] = hook
    out["type"] = norm_type
    out["category"] = norm_type
    out["duration"] = round(max(0.0, end - start), 2)
    out["net_duration"] = round(float(clip.get("net_duration") or out["duration"]), 2)
    out["on_screen_text"] = on_screen_text
    out["music_guidance"] = music
    out["broll_cues"] = broll_cues
    out["zoom_cut_timestamps"] = zoom_ts
    out["zoom_beats"] = zoom_beats
    out.setdefault("tier", "orange")
    out.setdefault("viral_pillars", [])
    out.setdefault("pillar_count", len(out["viral_pillars"]))
    if not out.get("reason"):
        out["reason"] = "Strong standalone hook and high save/share utility."
    return out


def write_clips_with_llm(
    clips: List[Dict[str, Any]],
    client: Any,
    config: Dict[str, Any],
    job_id: Optional[str] = None,
    video_id: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """
    Uses the Writer LLM (openai/gpt-oss-120b) to craft anti-slop 1-line headlines,
    accent words, theme recommendations, music guidance, and pop-culture B-roll cues.
    """
    if not clips or client is None:
        return [write_clip_metadata(c) for c in clips]

    writer_cfg = config.get("pipeline", {}).get("writer", {})
    primary_model = writer_cfg.get("model", "openai/gpt-oss-120b")
    fallback_model = writer_cfg.get("fallback_model", "qwen/qwen3.8-27b")
    temperature = float(writer_cfg.get("temperature", 0.2))
    max_tokens = max(3500, int(writer_cfg.get("max_tokens", 4500)))
    models_to_try = [primary_model]
    if fallback_model and fallback_model != primary_model:
        models_to_try.append(fallback_model)

    enriched = [dict(c) for c in clips]
    batch_size = 6
    for b_start in range(0, len(enriched), batch_size):
        batch = enriched[b_start:b_start + batch_size]
        payload = [
            {
                "idx": local_idx,
                "title": c.get("title", ""),
                "hook": c.get("hook", ""),
                "type": normalize_clip_type(c.get("type") or c.get("category")),
                "viral_pillars": c.get("viral_pillars", []),
                "series_part": c.get("series_part"),
                "transcript": (c.get("transcript_text") or "")[:360],
                "reason": c.get("reason", ""),
            }
            for local_idx, c in enumerate(batch)
        ]

        user_prompt = (
            f"Package these {len(payload)} clips with human anti-slop 1-line headlines, "
            f"accent words, theme recommendations, and editing cues:\n{json.dumps(payload, ensure_ascii=False)}"
        )
        est_tokens = estimate_tokens(WRITER_SYSTEM_PROMPT + "\n" + user_prompt)

        for model in models_to_try:
            t_start = time.time()
            try:
                wait_for_rate_budget(est_tokens)
                kwargs: Dict[str, Any] = {
                    "model": model,
                    "temperature": temperature,
                    "max_tokens": max_tokens,
                    "response_format": {"type": "json_object"},
                    "messages": [
                        {"role": "system", "content": WRITER_SYSTEM_PROMPT},
                        {"role": "user", "content": user_prompt},
                    ],
                }
                if "gpt-oss" in model.lower():
                    try:
                        resp = client.chat.completions.create(**kwargs, reasoning_effort="low")
                    except TypeError:
                        resp = client.chat.completions.create(**kwargs)
                else:
                    resp = client.chat.completions.create(**kwargs)

                usage = getattr(resp, "usage", None)
                p_tok = getattr(usage, "prompt_tokens", est_tokens) if usage else est_tokens
                c_tok = getattr(usage, "completion_tokens", 0) if usage else 0

                raw_txt = re.sub(r"^```(?:json)?\s*|\s*```$", "", (resp.choices[0].message.content or "{}").strip(), flags=re.IGNORECASE)
                parsed = json.loads(raw_txt)
                items = parsed.get("clips") or []
                if isinstance(items, list) and items:
                    by_idx = {int(it["idx"]): it for it in items if isinstance(it, dict) and "idx" in it}
                    for local_idx, c in enumerate(batch):
                        it = by_idx.get(local_idx)
                        if it:
                            if it.get("title"):
                                c["title"] = str(it["title"]).strip()
                            if it.get("headline"):
                                c["headline"] = str(it["headline"]).strip()
                            if it.get("on_screen_text"):
                                c["on_screen_text"] = str(it["on_screen_text"]).strip()
                            if it.get("headline_accent_words"):
                                c["headline_accent_words"] = it["headline_accent_words"]
                            if it.get("recommended_theme"):
                                c["recommended_theme"] = it["recommended_theme"]
                            if it.get("music_guidance"):
                                c["music_guidance"] = it["music_guidance"]
                            if it.get("broll_cues"):
                                c["broll_cues"] = it["broll_cues"]

                    log_llm_call(
                        model=model,
                        stage="writer",
                        prompt_tokens=p_tok,
                        completion_tokens=c_tok,
                        duration_ms=int((time.time() - t_start) * 1000),
                        status_code=200,
                        job_id=job_id,
                        video_id=video_id,
                    )
                    break
            except Exception as e:
                log_llm_call(
                    model=model,
                    stage="writer",
                    prompt_tokens=est_tokens,
                    completion_tokens=0,
                    duration_ms=int((time.time() - t_start) * 1000),
                    status_code=500,
                    job_id=job_id,
                    video_id=video_id,
                    error=str(e)[:250],
                )
                continue

    return [write_clip_metadata(c) for c in enriched]
