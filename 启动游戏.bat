@echo off
chcp 65001 >nul
title 欢乐竞技斗地主 - 局域网联机服务端
cd /d "%~dp0"
node server/index.js
pause
