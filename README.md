# Catch Studio

Standalone AI viral clip finder extracted from Catch — focused purely on finding, ranking, trimming, and exporting viral clips from **one or multiple videos at once**.

- **Zero captions code**: no `/captions` route, no `components/captions`, no `lib/captions`, no `captions_ass` backend.
- **No Import/Open Folder buttons**: use the single **`Upload Videos`** button (supports multi-file select and drag & drop) or paste multiple YouTube URLs separated by spaces, commas, or newlines.
- **Concurrent batch processing**: up to `3` videos analyze in parallel (`CATCH_STUDIO_MAX_CONCURRENT=3`).
- **Default port**: `8002` (so it can run alongside the combined Catch app on `8000`).

## Run
```bat
run.bat
```
Then open `http://127.0.0.1:8002`.
