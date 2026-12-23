@echo off
chcp 65001 >nul
cd /d "%~dp0"
title SGL - Phich Cam He Thong (Master Kill Switch)

where py >nul 2>&1
if %errorlevel%==0 (
    start "" pyw "scripts\system_kill_switch.py" gui
    if %errorlevel%==0 exit /b 0
    py "scripts\system_kill_switch.py" gui
    exit /b %errorlevel%
)

python "scripts\system_kill_switch.py" gui
if %errorlevel% neq 0 pause
