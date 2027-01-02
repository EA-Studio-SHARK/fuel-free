@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0install-fuel.ps1" %*
set "FUEL_EXIT=%ERRORLEVEL%"
if "%~1"=="" pause
exit /b %FUEL_EXIT%
