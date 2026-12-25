@echo off
title Catch Studio
setlocal
set "ROOT=%~dp0"
set "VENV=G:\catch\.venv\Scripts"
if exist "%VENV%\python.exe" (
  set "PATH=%VENV%;%ROOT%binaries\win-x64;%PATH%"
) else (
  set "PATH=%ROOT%binaries\win-x64;%PATH%"
)
set "CATCH_FRONTEND_DIR=%ROOT%frontend\out"
set "CATCH_DEV_DIRECT_GROQ=1"
cd /d "%ROOT%"
echo Starting Catch Studio on http://127.0.0.1:8002 ...
python -m uvicorn backend.main:app --host 127.0.0.1 --port 8002
