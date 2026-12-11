@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Naver Blog AI Studio
echo ============================================
echo  Naver Blog AI Studio (http://127.0.0.1:8788)
echo  Close this window to stop the server.
echo ============================================
echo.
where py >nul 2>nul
if %errorlevel%==0 (
  py server.py
  goto end
)
where python >nul 2>nul
if %errorlevel%==0 (
  python server.py
  goto end
)
echo.
echo [ERROR] Python 3 is not installed.
echo  1. Download Python 3 from https://www.python.org/downloads/windows/
echo  2. Check "Add python.exe to PATH" during installation.
echo  3. Run this file again.
echo.
:end
echo.
pause
