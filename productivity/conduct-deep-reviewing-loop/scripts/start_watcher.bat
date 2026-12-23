@echo off
setlocal

set "QUEUE_DIR=%~1"
if "%QUEUE_DIR%"=="" set "QUEUE_DIR=D:\tmp\gemini-refill-queue"

set "CDP_PORT=%~2"
if "%CDP_PORT%"=="" set "CDP_PORT=9222"

if not exist "%QUEUE_DIR%" mkdir "%QUEUE_DIR%"

echo [Gemini Refill Watcher]
echo   Queue Dir : %QUEUE_DIR%
echo   CDP Port  : %CDP_PORT%
echo.

node "%~dp0refill-watcher.mjs" --dir "%QUEUE_DIR%" --port %CDP_PORT%
set "EXIT_CODE=%ERRORLEVEL%"

echo.
echo Watcher exited with code %EXIT_CODE%.
pause
exit /b %EXIT_CODE%
