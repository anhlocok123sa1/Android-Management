@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ===============================================================
echo   DONG BO DU LIEU TU GOOGLE SHEET LEN SUPABASE CLOUD
echo ===============================================================
python backend\import_sheets_to_supabase.py
pause
