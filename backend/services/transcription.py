"""
Lossless Word-Level Transcription Pipeline via Groq Whisper (whisper-large-v3-turbo).
Preserves exact raw verbatim word timestamps `{id, word, start, end}` as the single source
of truth across chunk boundaries, storing a lightweight derived `segments[]` view solely
for Studio reading compatibility (zero SRT quantization or forced block re-bucketing).
"""

from concurrent.futures import ThreadPoolExecutor, as_completed
import re
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

from groq import APIStatusError, Groq, RateLimitError
from backend.services.media import split_audio_into_chunks

WHISPER_MODEL = "whisper-large-v3-turbo"
WHISPER_TIMEOUT_SEC = 90.0


def _field(obj: Any, name: str, default: Any = None) -> Any:
    if isinstance(obj, dict):
        return obj.get(name, default)
    return getattr(obj, name, default)


def _norm_word_token(word: str) -> str:
    return re.sub(r"[^a-z0-9]", "", str(word or "").lower())


def _derive_segments_from_words(
    canonical_words: List[Dict[str, Any]],
    shifted_raw_segments: List[Dict[str, Any]],
) -> List[Dict[str, Any]]:
    """
    Produces a lightweight segment view aligned strictly to the lossless canonical words[]
    for Studio reading & Moment Engine consumption, never modifying or quantizing word timestamps.
    """
    if not canonical_words:
        return []

    derived: List[Dict[str, Any]] = []
    w_idx = 0
    total_w = len(canonical_words)

    for seg in shifted_raw_segments:
        seg_end = float(seg.get("end", 0.0))
        bucket: List[Dict[str, Any]] = []
        while w_idx < total_w:
            w = canonical_words[w_idx]
            mid = 0.5 * (w["start"] + w["end"])
            if mid <= seg_end + 0.06 or not bucket:
                bucket.append(w)
                w_idx += 1
                if mid > seg_end + 0.06:
                    break
            else:
                break
        if bucket:
            derived.append({
                "start": bucket[0]["start"],
                "end": bucket[-1]["end"],
                "text": " ".join(x["word"].strip() for x in bucket if x["word"].strip()),
                "words": [
                    {"id": x["id"], "word": x["word"], "start": x["start"], "end": x["end"]}
                    for x in bucket
                ],
            })

    # Flush any trailing words cleanly in pause/sentence groups
    while w_idx < total_w:
        bucket = []
        while w_idx < total_w:
            w = canonical_words[w_idx]
            bucket.append(w)
            w_idx += 1
            if w["word"].strip().endswith((".", "!", "?")) or len(bucket) >= 16:
                break
        if bucket:
            derived.append({
                "start": bucket[0]["start"],
                "end": bucket[-1]["end"],
                "text": " ".join(x["word"].strip() for x in bucket if x["word"].strip()),
                "words": [
                    {"id": x["id"], "word": x["word"], "start": x["start"], "end": x["end"]}
                    for x in bucket
                ],
            })

    return derived


def _stitch_chunks_lossless(
    chunk_outputs: List[Dict[str, Any]],
) -> Dict[str, Any]:
    """
    Stitches multi-chunk Whisper raw word & segment outputs cleanly using exact probed offsets
    and word-level normalized token + midpoint deduplication across the overlap zone.
    """
    canonical_words: List[Dict[str, Any]] = []
    shifted_segments: List[Dict[str, Any]] = []

    for chunk in chunk_outputs:
        chunk_idx = int(chunk.get("index", 0))
        offset = float(chunk.get("offset", 0.0))
        overlap_sec = float(chunk.get("overlap_sec", 5.0 if chunk_idx > 0 else 0.0))
        raw_words = chunk.get("words") or []
        raw_segments = chunk.get("segments") or []

        prev_tail = [w for w in canonical_words[-48:] if w["end"] >= offset - 1.5]
        seam_end = canonical_words[-1]["end"] if canonical_words else 0.0
        past_seam = chunk_idx == 0

        for w in raw_words:
            text = str(w.get("word") or "").strip()
            if not text:
                continue
            ws = round(max(0.0, float(w.get("start", 0.0)) + offset), 3)
            we = round(max(ws + 0.02, float(w.get("end", ws)) + offset), 3)
            mid = 0.5 * (ws + we)
            norm = _norm_word_token(text)

            if not past_seam and ws < offset + overlap_sec + 1.5:
                is_dup = False
                if mid <= seam_end - 0.06:
                    is_dup = True
                elif norm:
                    for pw in prev_tail:
                        pw_mid = 0.5 * (pw["start"] + pw["end"])
                        if abs(mid - pw_mid) <= 0.45 and _norm_word_token(pw["word"]) == norm:
                            is_dup = True
                            break
                if is_dup:
                    continue
                if ws >= seam_end - 0.04:
                    past_seam = True

            word_obj = {
                "id": len(canonical_words),
                "word": text,
                "start": ws,
                "end": we,
            }
            canonical_words.append(word_obj)
            seam_end = max(seam_end, we)

        for seg in raw_segments:
            ss = round(max(0.0, float(seg.get("start", 0.0)) + offset), 3)
            se = round(max(ss + 0.05, float(seg.get("end", ss)) + offset), 3)
            txt = str(seg.get("text") or "").strip()
            if txt:
                shifted_segments.append({"start": ss, "end": se, "text": txt})

    if canonical_words:
        derived_segments = _derive_segments_from_words(canonical_words, shifted_segments)
    else:
        derived_segments = shifted_segments

    return {
        "words": canonical_words,
        "segments": derived_segments,
    }


def transcribe_audio_bundle(
    audio_path: Path,
    api_key: str,
    work_dir: Path,
) -> Dict[str, Any]:
    """
    Transcribes audio via Groq whisper-large-v3-turbo (verbose_json, word+segment granularities)
    and returns canonical raw `{ "words": [...], "segments": [...] }` with zero lossy quantization.
    """
    if not api_key:
        raise ValueError("GROQ_API_KEY is missing. Please add it to .env or settings.")

    client = Groq(api_key=api_key, timeout=WHISPER_TIMEOUT_SEC, max_retries=2)
    chunks = split_audio_into_chunks(audio_path, work_dir, max_chunk_sec=600, overlap_sec=5)

    def _run_chunk(chunk: Dict[str, Any]) -> Dict[str, Any]:
        single = _transcribe_single_file_with_retry(client, chunk["path"])
        return {
            "index": int(chunk["index"]),
            "offset": float(chunk["offset"]),
            "overlap_sec": float(chunk.get("overlap_sec", 5.0 if int(chunk["index"]) > 0 else 0.0)),
            "words": single["words"],
            "segments": single["segments"],
        }

    chunk_outputs: List[Dict[str, Any]] = []
    if len(chunks) <= 1:
        for ch in chunks:
            chunk_outputs.append(_run_chunk(ch))
    else:
        with ThreadPoolExecutor(max_workers=min(2, len(chunks))) as pool:
            futs = [pool.submit(_run_chunk, ch) for ch in chunks]
            for fut in as_completed(futs):
                chunk_outputs.append(fut.result())
        chunk_outputs.sort(key=lambda x: x["index"])

    bundle = _stitch_chunks_lossless(chunk_outputs)
    if not bundle["words"] and not bundle["segments"]:
        raise RuntimeError("No speech detected in the audio file.")
    return bundle


def transcribe_audio_file(
    audio_path: Path,
    api_key: str,
    work_dir: Path,
) -> List[Dict[str, Any]]:
    """
    Backward-compatible entry point returning segments populated with canonical verbatim `words`.
    """
    bundle = transcribe_audio_bundle(audio_path, api_key, work_dir)
    return bundle["segments"]


def _transcribe_single_file_with_retry(
    client: Groq,
    file_path: Path,
    max_retries: int = 5,
) -> Dict[str, List[Dict[str, Any]]]:
    """Calls Groq Whisper API with exponential backoff on 429 and preserves verbatim raw word timestamps."""
    delay = 1.5

    for attempt in range(max_retries):
        try:
            with open(file_path, "rb") as f:
                transcription = client.audio.transcriptions.create(
                    file=(file_path.name, f.read()),
                    model=WHISPER_MODEL,
                    response_format="verbose_json",
                    timestamp_granularities=["word", "segment"],
                )

            raw_segments = _field(transcription, "segments") or []
            raw_top_words = _field(transcription, "words") or []

            extracted_words: List[Dict[str, Any]] = []
            if raw_top_words:
                for w in raw_top_words:
                    w_txt = str(_field(w, "word", "")).strip()
                    if not w_txt:
                        continue
                    ws = round(float(_field(w, "start", 0.0) or 0.0), 3)
                    we = round(max(ws + 0.02, float(_field(w, "end", ws) or ws)), 3)
                    extracted_words.append({"word": w_txt, "start": ws, "end": we})

            extracted_segments: List[Dict[str, Any]] = []
            for s in raw_segments:
                start = round(float(_field(s, "start", 0.0) or 0.0), 3)
                end = round(float(_field(s, "end", start) or start), 3)
                text = str(_field(s, "text", "") or "").strip()
                s_words = _field(s, "words") or []
                if not raw_top_words and s_words:
                    for w in s_words:
                        w_txt = str(_field(w, "word", "")).strip()
                        if not w_txt:
                            continue
                        ws = round(float(_field(w, "start", start) or start), 3)
                        we = round(max(ws + 0.02, float(_field(w, "end", ws) or ws)), 3)
                        extracted_words.append({"word": w_txt, "start": ws, "end": we})
                if text:
                    extracted_segments.append({"start": start, "end": end, "text": text})

            if not extracted_words and not extracted_segments:
                full_text = str(_field(transcription, "text", "") or "").strip()
                if full_text:
                    extracted_segments.append({"start": 0.0, "end": 0.0, "text": full_text})

            return {"words": extracted_words, "segments": extracted_segments}

        except RateLimitError as e:
            if attempt == max_retries - 1:
                raise RuntimeError("Groq API rate limit reached after retries. Please wait a moment.") from e
            time.sleep(delay)
            delay *= 2
        except APIStatusError as e:
            if e.status_code == 429:
                if attempt == max_retries - 1:
                    raise RuntimeError("Groq rate limit (429). Please wait a moment.") from e
                time.sleep(delay)
                delay *= 2
            else:
                raise RuntimeError(f"Groq Whisper transcription failed: {e.message}") from e
        except Exception as e:
            raise RuntimeError(f"Transcription error: {str(e)}") from e

    return {"words": [], "segments": []}
