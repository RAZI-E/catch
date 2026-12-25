"""
Stage 0: Sentence Splitting, Word Timestamps, and Zero-Cost Feature Extraction.
- Splits transcript into clean sentences with word-level timings (or interpolation fallback).
- Single-pass FFmpeg audio RMS energy buckets (normalized energy_zscore: peaks z > 1.0, dead z < -0.8)
  combined with silencedetect (-32dB, > 0.45s).
- Internal silence map from Whisper word gaps (> 0.45s) cross-checked against FFmpeg silences.
- Adjacent repetition detector (content-word Jaccard + anchor overlap) to flag jump-cut candidates.
- Enumeration / list cue detector with exact word timestamps for Part-Series & auto zoom-cuts.
"""

import array
import math
import re
import subprocess
from pathlib import Path
from typing import List, Dict, Any, Optional, Set, Tuple

from backend.config import get_ffmpeg_command, get_subprocess_kwargs

_STOPWORDS: Set[str] = {
    "a", "an", "and", "are", "as", "at", "be", "been", "being", "but", "by",
    "can", "could", "did", "do", "does", "for", "from", "get", "got", "had",
    "has", "have", "he", "her", "here", "hers", "him", "his", "how", "i", "if",
    "in", "into", "is", "it", "its", "just", "like", "me", "more", "most", "my",
    "no", "not", "now", "of", "on", "one", "only", "or", "our", "out", "over",
    "really", "right", "said", "say", "says", "she", "so", "some", "such", "than",
    "that", "the", "their", "them", "then", "there", "these", "they", "this",
    "those", "to", "too", "up", "us", "very", "was", "we", "well", "were", "what",
    "when", "where", "which", "who", "why", "will", "with", "would", "you", "your",
}

_NUMBER_WORDS: Dict[str, int] = {
    "one": 1, "first": 1, "firstly": 1, "1": 1,
    "two": 2, "second": 2, "secondly": 2, "2": 2,
    "three": 3, "third": 3, "thirdly": 3, "3": 3,
    "four": 4, "fourth": 4, "4": 4,
    "five": 5, "fifth": 5, "5": 5,
    "six": 6, "sixth": 6, "6": 6,
    "seven": 7, "seventh": 7, "7": 7,
    "eight": 8, "eighth": 8, "8": 8,
    "nine": 9, "ninth": 9, "9": 9,
    "ten": 10, "tenth": 10, "10": 10,
}

_ENUM_PATTERN = re.compile(
    r"(?:^|\b)(?:(number|step|tip|point|tool|hack|mistake|reason|rule|way|part)\s*(?:#|no\.?)?\s*"
    r"(one|two|three|four|five|six|seven|eight|nine|ten|\d+)"
    r"|(first|firstly|second|secondly|third|thirdly|fourth|fifth|sixth|seventh)(?=\b|\s*,)"
    r"|(?:#(\d+)))\b",
    re.IGNORECASE,
)


def _content_tokens(text: str) -> List[str]:
    words = re.findall(r"[a-z0-9']+", text.lower())
    return [w.strip("'") for w in words if w.strip("'") and w.strip("'") not in _STOPWORDS and len(w.strip("'")) >= 3]


def detect_enumeration_cue(text: str, word_timings: Optional[List[Dict[str, Any]]] = None, fallback_start: float = 0.0) -> Optional[Dict[str, Any]]:
    """Detects ordinal/list cues (First, Step 2, Number 3, Tool #1, etc.) and resolves exact timestamp."""
    if not text:
        return None
    m = _ENUM_PATTERN.search(text.strip())
    if not m:
        return None

    label = m.group(0).strip(" ,.:;")
    num_token = (m.group(2) or m.group(3) or m.group(4) or "").lower()
    idx_val = _NUMBER_WORDS.get(num_token)
    if idx_val is None and num_token.isdigit():
        idx_val = int(num_token)

    cue_ts = fallback_start
    if word_timings:
        label_first_tok = re.sub(r"[^\w]", "", label.split()[0].lower())
        for wt in word_timings:
            clean_w = re.sub(r"[^\w]", "", str(wt.get("word", "")).lower())
            if clean_w and (clean_w == label_first_tok or clean_w.startswith(label_first_tok)):
                cue_ts = float(wt.get("start", fallback_start))
                break

    return {
        "label": label,
        "index": idx_val or 1,
        "timestamp": round(cue_ts, 2),
    }


def compute_rms_buckets_from_pcm(pcm_bytes: bytes, sample_rate: int = 2000) -> Dict[str, Any]:
    """Computes 1-second RMS dB buckets and normalized z-scores from raw signed 16-bit mono PCM."""
    if not pcm_bytes or len(pcm_bytes) < 4:
        return {"energy_buckets": [], "mean_db": -60.0, "std_db": 1.0, "peak_seconds": [], "dead_seconds": []}

    samples = array.array("h")
    usable_len = len(pcm_bytes) - (len(pcm_bytes) % 2)
    samples.frombytes(pcm_bytes[:usable_len])

    bucket_samples = max(1, sample_rate)
    bucket_dbs: List[float] = []
    for i in range(0, len(samples), bucket_samples):
        chunk = samples[i:i + bucket_samples]
        if not chunk:
            continue
        sq_sum = sum(float(s) * float(s) for s in chunk)
        rms = math.sqrt(sq_sum / len(chunk))
        db = 20.0 * math.log10(max(rms, 1.0) / 32768.0)
        bucket_dbs.append(db)

    if not bucket_dbs:
        return {"energy_buckets": [], "mean_db": -60.0, "std_db": 1.0, "peak_seconds": [], "dead_seconds": []}

    mean_db = sum(bucket_dbs) / len(bucket_dbs)
    variance = sum((d - mean_db) ** 2 for d in bucket_dbs) / max(1, len(bucket_dbs))
    std_db = max(0.5, math.sqrt(variance))

    energy_buckets: List[Dict[str, Any]] = []
    peak_seconds: List[int] = []
    dead_seconds: List[int] = []
    for sec, db in enumerate(bucket_dbs):
        z = (db - mean_db) / std_db
        is_peak = z > 1.0
        is_dead = z < -0.8
        if is_peak:
            peak_seconds.append(sec)
        elif is_dead:
            dead_seconds.append(sec)
        energy_buckets.append({
            "sec": sec,
            "rms_db": round(db, 2),
            "zscore": round(z, 3),
            "is_peak": is_peak,
            "is_dead": is_dead,
        })

    return {
        "energy_buckets": energy_buckets,
        "mean_db": round(mean_db, 2),
        "std_db": round(std_db, 3),
        "peak_seconds": peak_seconds,
        "dead_seconds": dead_seconds,
    }


def extract_internal_silences(
    sentences: List[Dict[str, Any]],
    audio_features: Optional[Dict[str, Any]] = None,
    min_gap_sec: float = 0.45,
) -> List[Dict[str, Any]]:
    """
    Combines Whisper word-to-word pauses > min_gap_sec (0.45s) and cross-checks
    against FFmpeg -32dB silencedetect intervals.
    """
    raw_words: List[Dict[str, float]] = []
    for s in sentences:
        wts = s.get("word_timings") or []
        for wt in wts:
            try:
                raw_words.append({"start": float(wt["start"]), "end": float(wt["end"])})
            except (KeyError, TypeError, ValueError):
                continue

    ffmpeg_silences = (audio_features or {}).get("silence_intervals") or []
    gaps: List[Dict[str, Any]] = []

    if len(raw_words) >= 2:
        raw_words.sort(key=lambda w: w["start"])
        for i in range(len(raw_words) - 1):
            g_start = raw_words[i]["end"]
            g_end = raw_words[i + 1]["start"]
            dur = g_end - g_start
            if dur >= min_gap_sec:
                acoustic_confirmed = any(
                    not (float(fs.get("end", 0)) < g_start or float(fs.get("start", 0)) > g_end)
                    for fs in ffmpeg_silences
                )
                gaps.append({
                    "start": round(g_start, 3),
                    "end": round(g_end, 3),
                    "duration": round(dur, 3),
                    "mid": round((g_start + g_end) / 2.0, 3),
                    "acoustic_confirmed": acoustic_confirmed,
                    "source": "whisper+ffmpeg" if acoustic_confirmed else "whisper_gap",
                })
    else:
        # Cross-sentence gap fallback when word timings are absent
        for i in range(len(sentences) - 1):
            g_start = float(sentences[i]["end"])
            g_end = float(sentences[i + 1]["start"])
            dur = g_end - g_start
            if dur >= min_gap_sec:
                acoustic_confirmed = any(
                    not (float(fs.get("end", 0)) < g_start or float(fs.get("start", 0)) > g_end)
                    for fs in ffmpeg_silences
                )
                gaps.append({
                    "start": round(g_start, 3),
                    "end": round(g_end, 3),
                    "duration": round(dur, 3),
                    "mid": round((g_start + g_end) / 2.0, 3),
                    "acoustic_confirmed": acoustic_confirmed,
                    "source": "sentence+ffmpeg" if acoustic_confirmed else "sentence_gap",
                })

    # Add FFmpeg-only silences > min_gap_sec that aren't already represented
    for fs in ffmpeg_silences:
        fs_s = float(fs.get("start", 0.0))
        fs_e = float(fs.get("end", 0.0))
        if (fs_e - fs_s) < min_gap_sec:
            continue
        overlaps = any(not (g["end"] < fs_s or g["start"] > fs_e) for g in gaps)
        if not overlaps:
            gaps.append({
                "start": round(fs_s, 3),
                "end": round(fs_e, 3),
                "duration": round(fs_e - fs_s, 3),
                "mid": round((fs_s + fs_e) / 2.0, 3),
                "acoustic_confirmed": True,
                "source": "ffmpeg_silencedetect",
            })

    gaps.sort(key=lambda g: g["start"])
    return gaps


def enrich_sentences_with_signals(
    sentences: List[Dict[str, Any]],
    audio_features: Optional[Dict[str, Any]] = None,
) -> List[Dict[str, Any]]:
    """
    Annotates sentence dicts in place (returning the list) with:
    - energy_zscore, is_energy_peak (z > 1.0), is_dead_zone (z < -0.8)
    - adjacent repetition flags (is_redundant_repeat, repeat_of_idx, repeat_overlap)
    - enumeration metadata (is_enumeration, enum_label, enum_index, enum_timestamp)
    """
    if not sentences:
        return sentences

    buckets = (audio_features or {}).get("energy_buckets") or []
    bucket_by_sec = {int(b["sec"]): b for b in buckets if "sec" in b}

    prev_tokens: Optional[Set[str]] = None
    for idx, s in enumerate(sentences):
        start_sec = int(max(0, math.floor(float(s.get("start", 0.0)))))
        end_sec = int(max(start_sec, math.floor(float(s.get("end", start_sec)))))
        overlapping_z = [
            float(bucket_by_sec[sec]["zscore"])
            for sec in range(start_sec, end_sec + 1)
            if sec in bucket_by_sec
        ]
        if overlapping_z:
            # Use max energy zscore so brief loud emphasis inside a line isn't washed out
            avg_z = sum(overlapping_z) / len(overlapping_z)
            peak_z = max(overlapping_z)
            z_val = round(peak_z if peak_z > 1.0 else avg_z, 3)
            s["energy_zscore"] = z_val
            s["is_energy_peak"] = z_val > 1.0
            s["is_dead_zone"] = avg_z < -0.8
        else:
            s.setdefault("energy_zscore", 0.0)
            s.setdefault("is_energy_peak", False)
            s.setdefault("is_dead_zone", False)

        # Adjacent repetition detection (content-word Jaccard + shared anchors)
        cur_tokens_list = _content_tokens(s.get("text", ""))
        cur_tokens = set(cur_tokens_list)
        if prev_tokens and cur_tokens and len(cur_tokens) >= 3:
            inter = cur_tokens & prev_tokens
            union = cur_tokens | prev_tokens
            jaccard = len(inter) / max(1, len(union))
            containment = len(inter) / max(1, min(len(cur_tokens), len(prev_tokens)))
            is_rep = (jaccard >= 0.42) or (len(inter) >= 2 and containment >= 0.55)
            s["is_redundant_repeat"] = bool(is_rep)
            if is_rep:
                s["repeat_of_idx"] = idx - 1
                s["repeat_overlap"] = round(jaccard, 3)
        else:
            s["is_redundant_repeat"] = False
        prev_tokens = cur_tokens if cur_tokens else prev_tokens

        # Enumeration / List cue detection
        enum_info = detect_enumeration_cue(
            s.get("text", ""),
            word_timings=s.get("word_timings"),
            fallback_start=float(s.get("start", 0.0)),
        )
        if enum_info:
            s["is_enumeration"] = True
            s["enum_label"] = enum_info["label"]
            s["enum_index"] = enum_info["index"]
            s["enum_timestamp"] = enum_info["timestamp"]
        else:
            s["is_enumeration"] = False

    return sentences


def split_segments_into_sentences(
    segments: List[Dict[str, Any]],
    audio_features: Optional[Dict[str, Any]] = None,
) -> List[Dict[str, Any]]:
    """
    Splits Whisper segments into discrete sentences while preserving
    word-aligned timestamps (falling back to character interpolation when
    word-level timings are absent), plus acoustic/structural Stage 0 annotations.
    """
    sentences = []
    sentence_idx = 0

    for seg in segments:
        text = seg.get("text", "").strip()
        if not text:
            continue

        seg_start = float(seg.get("start", 0.0))
        seg_end = float(seg.get("end", seg_start + 1.0))
        seg_duration = max(0.2, seg_end - seg_start)
        seg_words = seg.get("words") or []

        # Split text into sentence pieces based on sentence-ending punctuation
        parts = [p.strip() for p in re.split(r'(?<=[.!?])\s+', text) if p.strip()]
        total_chars = max(1, sum(len(p) for p in parts))

        word_cursor = 0
        cur_start = seg_start
        for part in parts:
            words = part.split()
            word_count = len(words)

            matched_timings: List[Dict[str, Any]] = []
            if seg_words and word_cursor < len(seg_words) and word_count > 0:
                end_cursor = min(len(seg_words), word_cursor + word_count)
                matched_timings = [
                    {
                        "word": str(w.get("word", "")).strip(),
                        "start": round(float(w.get("start", cur_start)), 2),
                        "end": round(float(w.get("end", cur_start)), 2),
                    }
                    for w in seg_words[word_cursor:end_cursor]
                ]
                word_cursor = end_cursor

            if matched_timings:
                part_start = matched_timings[0]["start"]
                part_end = max(part_start + 0.1, matched_timings[-1]["end"])
            else:
                part_ratio = len(part) / total_chars
                part_duration = seg_duration * part_ratio
                part_start = cur_start
                part_end = min(seg_end, cur_start + part_duration)

            part_duration = max(0.2, part_end - part_start)
            wpm = round((word_count / max(0.5, part_duration)) * 60, 1)

            has_question = "?" in part
            has_exclamation = "!" in part
            is_loud = has_exclamation or sum(1 for w in words if w.isupper() and len(w) > 1) >= 2

            sentence_obj: Dict[str, Any] = {
                "id": f"s_{sentence_idx}",
                "start": round(part_start, 2),
                "end": round(part_end, 2),
                "text": part,
                "words": words,
                "word_count": word_count,
                "wpm": wpm,
                "has_question": has_question,
                "has_exclamation": has_exclamation,
                "is_loud": is_loud,
            }
            if matched_timings:
                sentence_obj["word_timings"] = matched_timings

            sentences.append(sentence_obj)
            sentence_idx += 1
            cur_start = part_end

    return enrich_sentences_with_signals(sentences, audio_features=audio_features)


def extract_audio_features(audio_path: Optional[Path]) -> Dict[str, Any]:
    """
    Single-pass audio feature extraction via FFmpeg:
    1) silencedetect (-32dB, >=0.45s) on stderr
    2) 2kHz mono s16le PCM on stdout -> 1-second RMS energy buckets & normalized z-scores.
    Fails gracefully if audio is missing or ffmpeg is unavailable.
    """
    if not audio_path or not Path(audio_path).is_file():
        return {"has_audio": False}

    ffmpeg_cmd = get_ffmpeg_command()
    if not ffmpeg_cmd:
        return {"has_audio": False}

    try:
        cmd = [
            ffmpeg_cmd,
            "-hide_banner",
            "-i", str(audio_path),
            "-ac", "1",
            "-ar", "2000",
            "-af", "silencedetect=noise=-32dB:d=0.45",
            "-f", "s16le",
            "-",
        ]
        proc = subprocess.run(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=30,
            **get_subprocess_kwargs(),
        )
        stderr_text = proc.stderr.decode("utf-8", errors="replace") if isinstance(proc.stderr, bytes) else (proc.stderr or "")

        silences: List[float] = []
        silence_intervals: List[Dict[str, float]] = []
        pending_start: Optional[float] = None

        for line in stderr_text.splitlines():
            if "silence_start:" in line:
                m = re.search(r"silence_start:\s*([\d\.]+)", line)
                if m:
                    pending_start = float(m.group(1))
                    silences.append(pending_start)
            elif "silence_end:" in line:
                m = re.search(r"silence_end:\s*([\d\.]+)", line)
                if m:
                    s_end = float(m.group(1))
                    s_start = pending_start if pending_start is not None else max(0.0, s_end - 0.45)
                    silence_intervals.append({
                        "start": round(s_start, 3),
                        "end": round(s_end, 3),
                        "mid": round((s_start + s_end) / 2.0, 3),
                    })
                    pending_start = None

        pcm_data = proc.stdout if isinstance(proc.stdout, bytes) else b""
        energy_info = compute_rms_buckets_from_pcm(pcm_data, sample_rate=2000)

        return {
            "has_audio": True,
            "silence_count": len(silences),
            "silence_starts": silences,
            "silence_intervals": silence_intervals,
            **energy_info,
        }
    except Exception:
        return {"has_audio": False}
