FROM python:3.11-slim

# Install FFmpeg (includes ffprobe) and minimal system tools
RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    ca-certificates \
    curl \
    && rm -rf /var/lib/apt/lists/*

# Create non-root user required by Hugging Face Spaces (uid 1000)
RUN useradd -m -u 1000 user
WORKDIR /app

# Install Python dependencies and always pull the newest yt-dlp release
COPY --chown=user:user requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r /app/requirements.txt && \
    pip install --no-cache-dir -U yt-dlp

# Copy Catch Studio backend & config (no frontend needed for API-only Space)
COPY --chown=user:user backend /app/backend
COPY --chown=user:user models.yaml /app/models.yaml

# Prepare writable data dir
RUN mkdir -p /home/user/.local/share/Catch && chown -R user:user /home/user /app

USER user
ENV HOME=/home/user \
    PATH=/home/user/.local/bin:$PATH \
    PYTHONUNBUFFERED=1 \
    CATCH_DATA_DIR=/home/user/.local/share/Catch \
    CATCH_STUDIO_MAX_CONCURRENT=1 \
    MALLOC_ARENA_MAX=2 \
    PORT=7860

EXPOSE 7860

CMD ["sh", "-c", "uvicorn backend.main:app --host 0.0.0.0 --port ${PORT:-7860}"]
