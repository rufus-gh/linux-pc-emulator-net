@echo off
rem Double-click to start the Linux PC emulator with network on turbowarp.org (Windows, no WSL needed).
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0run.ps1"
if errorlevel 1 pause
