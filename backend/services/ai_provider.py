"""
AI Provider abstraction layer for Catch.
Wraps transcription and LLM moment-detection calls so providers (Groq, local Whisper, etc.)
can be swapped or extended without altering core application logic.
"""

import abc
import os
from typing import List, Dict, Any, Optional
from pathlib import Path


class BaseTranscriptionProvider(abc.ABC):
    @abc.abstractmethod
    def transcribe(
        self,
        audio_path: Path,
        work_dir: Path,
        api_key: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        """Transcribe an audio file and return timestamped segments with optional word timings."""
        pass


class BaseMomentsProvider(abc.ABC):
    @abc.abstractmethod
    def detect_moments(
        self,
        transcript_chunk: str,
        guidance_context: str,
        api_key: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        """Analyze a transcript segment and return suggested viral clips in standard schema."""
        pass


from backend.config import resolve_groq_api_key


class GroqTranscriptionProvider(BaseTranscriptionProvider):
    """Transcription provider powered by Groq's whisper-large-v3-turbo."""

    def transcribe(
        self,
        audio_path: Path,
        work_dir: Path,
        api_key: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        from backend.services.transcription import transcribe_audio_file
        effective_key = resolve_groq_api_key(api_key)
        if not effective_key:
            raise ValueError("GROQ_API_KEY is missing. Please add your Groq API key in Settings.")
        return transcribe_audio_file(audio_path, effective_key, work_dir)


class GroqMomentsProvider(BaseMomentsProvider):
    """Moment detection provider powered by Groq LLMs (openai/gpt-oss-120b / openai/gpt-oss-20b)."""

    def detect_moments(
        self,
        transcript_chunk: str,
        guidance_context: str,
        api_key: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        from backend.services.moments import call_groq_moment_detection
        effective_key = resolve_groq_api_key(api_key)
        if not effective_key:
            raise ValueError("GROQ_API_KEY is missing. Please add your Groq API key in Settings.")
        return call_groq_moment_detection(transcript_chunk, guidance_context, effective_key)


# Default provider singletons
_transcription_provider: BaseTranscriptionProvider = GroqTranscriptionProvider()
_moments_provider: BaseMomentsProvider = GroqMomentsProvider()


def get_transcription_provider() -> BaseTranscriptionProvider:
    return _transcription_provider


def set_transcription_provider(provider: BaseTranscriptionProvider):
    global _transcription_provider
    _transcription_provider = provider


def get_moments_provider() -> BaseMomentsProvider:
    return _moments_provider


def set_moments_provider(provider: BaseMomentsProvider):
    global _moments_provider
    _moments_provider = provider
