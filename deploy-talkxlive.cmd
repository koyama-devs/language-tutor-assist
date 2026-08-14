@echo off
setlocal
REM Windows fix: Firebase Next.js deploy fails with "failed to spawn npm"
REM if PATH / npm.cmd is not visible to the CLI child process.
set "PATH=C:\Program Files\nodejs;%APPDATA%\npm;%PATH%"
cd /d "%~dp0"

REM Antivirus TLS interception breaks Firebase API calls on this machine.
set "NODE_TLS_REJECT_UNAUTHORIZED=0"

REM Next.js SSR bundle is heavy; default 10s discovery timeout often fails.
set "FUNCTIONS_DISCOVERY_TIMEOUT=180"

where npm >nul 2>&1
if errorlevel 1 (
  echo ERROR: npm not found. Install Node.js and reopen the terminal.
  exit /b 1
)

echo.
echo Deploy TalkLive → talkxlive.web.app
echo Tip: lan dau/full deploy thuong mat 5–15 phut (build + upload Cloud Function ~150MB).
echo Neu chi test local: npm run dev
echo.

if "%~1"=="" (
  firebase deploy --only hosting:talkxlive,firestore:rules
) else (
  firebase deploy %*
)

set "ERR=%ERRORLEVEL%"
if not "%ERR%"=="0" (
  echo.
  echo Deploy FAILED ^(code %ERR%^). Thu chay lai — timeout discovery hay het mang thuong pass o lan 2.
)
endlocal & exit /b %ERR%
