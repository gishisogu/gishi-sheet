@echo off
chcp 932 >nul
title keiba-ev
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0windows\server.ps1" %*
if errorlevel 1 pause
