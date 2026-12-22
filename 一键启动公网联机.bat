@echo off
chcp 65001 >nul
cd /d "%~dp0"
node start-public.js
pause
