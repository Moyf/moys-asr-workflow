@echo off
setlocal
cd /d "%~dp0"
if exist "..\..\.venv\Scripts\python.exe" (
  "..\..\.venv\Scripts\python.exe" -B serve.py
) else (
  python -B serve.py
)
if errorlevel 1 pause
