@echo off
setlocal
cd /d "%~dp0"
chcp 65001 >nul

if not exist "node_modules\electron\dist\electron.exe" (
  echo.
  echo   패키지가 설치되어 있지 않아 npm install 을 먼저 실행합니다...
  call npm install
  if errorlevel 1 (
    echo.
    echo   npm install 에 실패했습니다. Node.js 설치 여부를 확인해 주세요.
    pause
    exit /b 1
  )
)

if not exist "renderer\bundle\editor.js" goto bundle
if not exist "renderer\bundle\preload.js" goto bundle
goto launch

:bundle
call npm run bundle
if errorlevel 1 (
  echo.
  echo   화면 번들 생성에 실패했습니다.
  pause
  exit /b 1
)

:launch
start "" "node_modules\electron\dist\electron.exe" .
exit /b 0
