@echo off
setlocal

set "QUEUE_DIR=%~1"
if "%QUEUE_DIR%"=="" set "QUEUE_DIR=D:\tmp\gemini-refill-queue"

set "CDP_PORT=%~2"
if "%CDP_PORT%"=="" set "CDP_PORT=9222"

set "LOG_LEVEL=%~3"
if "%LOG_LEVEL%"=="" set "LOG_LEVEL=info"

set "RESTART_MODE=%~4"
if "%RESTART_MODE%"=="" set "RESTART_MODE=connector"

set "WATCH_MODE=%~5"
if "%WATCH_MODE%"=="" set "WATCH_MODE=vm"

set "REGISTER_URL=%~6"

set "LOG_FILE=%QUEUE_DIR%\watcher.log"
set "STATE_FILE=%QUEUE_DIR%\.connector-state.json"

if not exist "%QUEUE_DIR%" mkdir "%QUEUE_DIR%"

echo [Gemini Refill Watcher]
echo   Queue Dir    : %QUEUE_DIR%
echo   CDP Port     : %CDP_PORT%
echo   Watch Mode   : %WATCH_MODE% (vm^|local^|auto)
if /i not "%WATCH_MODE%"=="vm" echo   Restart Mode : %RESTART_MODE% (app^|connector)
if not "%REGISTER_URL%"=="" echo   Register URL : %REGISTER_URL%
echo   Log Level    : %LOG_LEVEL% (file captures debug+)
echo   Log File     : %LOG_FILE%
echo   State File   : %STATE_FILE%
echo.

if not "%REGISTER_URL%"=="" (
  node "%~dp0refill-watcher.mjs" --dir "%QUEUE_DIR%" --watch-mode "%WATCH_MODE%" --register-url "%REGISTER_URL%" --register-only
  if errorlevel 1 (
    set "EXIT_CODE=%ERRORLEVEL%"
    echo.
    echo Session registration failed with code %EXIT_CODE%.
    pause
    exit /b %EXIT_CODE%
  )
)

node --watch --watch-preserve-output "%~dp0refill-watcher.mjs" --dir "%QUEUE_DIR%" --port %CDP_PORT% --watch-mode "%WATCH_MODE%" --restart-mode "%RESTART_MODE%" --log-level "%LOG_LEVEL%" --log-file "%LOG_FILE%"
set "EXIT_CODE=%ERRORLEVEL%"

echo.
echo Watcher exited with code %EXIT_CODE%.
pause
exit /b %EXIT_CODE%
