@echo off
chcp 932 >nul
title keiba-ev
rem One line, because update.ps1 may replace this file while it is running.
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0windows\update.ps1" %* || pause & exit /b
