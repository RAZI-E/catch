import os
import re
from pathlib import Path
from typing import Generator
from fastapi import Request, HTTPException
from fastapi.responses import StreamingResponse, Response

RANGE_HEADER_REGEX = re.compile(r"bytes=(\d+)-(\d*)")

def range_requests_response(
    request: Request,
    file_path: Path,
    content_type: str = "video/mp4",
) -> Response:
    """
    Serves a local media file supporting HTTP 206 Partial Content Range Requests.
    Enables smooth scrubbing and native HTML5 video playback without buffering full files.
    """
    if not file_path.is_file():
        raise HTTPException(status_code=404, detail="Media file not found")

    file_size = file_path.stat().st_size
    range_header = request.headers.get("range")

    if request.method == "HEAD":
        return Response(
            status_code=200,
            media_type=content_type,
            headers={
                "Accept-Ranges": "bytes",
                "Content-Length": str(file_size),
                "Content-Disposition": f'inline; filename="{file_path.name}"',
            },
        )

    if not range_header:
        # Standard full response with Accept-Ranges declared
        def full_file_iterator() -> Generator[bytes, None, None]:
            with open(file_path, "rb") as f:
                while chunk := f.read(1024 * 1024):  # 1MB chunks
                    yield chunk

        return StreamingResponse(
            full_file_iterator(),
            status_code=200,
            media_type=content_type,
            headers={
                "Accept-Ranges": "bytes",
                "Content-Length": str(file_size),
                "Content-Disposition": f'inline; filename="{file_path.name}"',
            },
        )

    # Parse Range Header: e.g. "bytes=0-1048575" or "bytes=500000-"
    match = RANGE_HEADER_REGEX.match(range_header.strip())
    if not match:
        raise HTTPException(status_code=416, detail="Invalid Range header")

    start_str, end_str = match.groups()
    start = int(start_str)
    end = int(end_str) if end_str else file_size - 1

    if start >= file_size or end >= file_size or start > end:
        raise HTTPException(
            status_code=416,
            detail="Requested range not satisfiable",
            headers={"Content-Range": f"bytes */{file_size}"},
        )

    content_length = (end - start) + 1

    def ranged_file_iterator(offset: int, length: int) -> Generator[bytes, None, None]:
        with open(file_path, "rb") as f:
            f.seek(offset)
            remaining = length
            chunk_size = 512 * 1024  # 512KB chunks
            while remaining > 0:
                to_read = min(remaining, chunk_size)
                chunk = f.read(to_read)
                if not chunk:
                    break
                remaining -= len(chunk)
                yield chunk

    return StreamingResponse(
        ranged_file_iterator(start, content_length),
        status_code=206,
        media_type=content_type,
        headers={
            "Content-Range": f"bytes {start}-{end}/{file_size}",
            "Accept-Ranges": "bytes",
            "Content-Length": str(content_length),
            "Content-Disposition": f'inline; filename="{file_path.name}"',
        },
    )
