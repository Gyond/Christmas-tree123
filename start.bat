@echo off
chcp 65001 >nul
title xmas-particle
cd /d "%~dp0"

set "PY=C:\Users\17492\AppData\Local\Programs\Python\Python314\python.exe"
if not exist "%PY%" set "PY=python"

echo.
echo   xmas-particle  ·  本地静态服务
echo   浏览器地址:  http://127.0.0.1:8188/
echo   摄像头必须在 127.0.0.1 / localhost 下使用, 双击 index.html 不行.
echo.

rem 1 秒后自动打开默认浏览器 (端口被占用时请看下面打印的真实地址)
start "" cmd /c "timeout /t 1 >nul & explorer http://127.0.0.1:8188/"

"%PY%" serve.py 8188

echo.
echo 服务已停止. 按任意键关闭窗口.
pause >nul
