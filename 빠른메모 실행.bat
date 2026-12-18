@echo off
rem This launcher stays ASCII-only and label-free on purpose (same reason as the deploy launcher).
rem cmd reads a batch file by byte offset using the console code page. Korean text plus a code page
rem switch (chcp 65001, or npm switching it mid-run) makes cmd resume at the wrong offset, so lines
rem run half-cut and goto jumps to the wrong place. Paths still work: %~dp0 is expanded at run time.
setlocal
cd /d "%~dp0"

if not exist "node_modules\electron\dist\electron.exe" (
  echo.
  echo   Packages are missing. Running npm install first...
  call npm install
  if errorlevel 1 (
    echo.
    echo   npm install failed. Check that Node.js is installed.
    pause
    exit /b 1
  )
)

rem Always rebuild the screen bundle. It takes well under a second, and a stale bundle
rem would launch the app without the latest source changes.
call node tools\bundle.js
if errorlevel 1 (
  echo.
  echo   Building the screen bundle failed.
  pause
  exit /b 1
)

start "" "node_modules\electron\dist\electron.exe" .
exit /b 0
