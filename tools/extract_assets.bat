@echo off
rem Builds the 3D preview pack from YOUR installed Phasmophobia (read-only). Takes a few minutes.
cd /d "%~dp0extractor"
if not exist tools\uvenv\Scripts\uv.exe (
  echo Setting up a private Python 3.12 for the extractor...
  python -m venv tools\uvenv || (echo Python 3 is required: https://www.python.org/downloads/ & pause & exit /b 1)
  tools\uvenv\Scripts\python.exe -m pip install --disable-pip-version-check -q uv
)
if not exist py312\Scripts\python.exe tools\uvenv\Scripts\uv.exe venv --python 3.12 py312
tools\uvenv\Scripts\uv.exe pip install --python py312\Scripts\python.exe -q -r requirements.txt
echo Extracting (a few minutes)... progress is written to tools\extract_log.txt
py312\Scripts\python.exe extract_assets.py %* > ..\extract_log.txt 2>&1
type ..\extract_log.txt
pause
