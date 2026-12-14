# 빠른 메모 - 빌드해서 로컬 프로그램 폴더에 설치하고 바로가기를 만드는 스크립트.
#
# 기존 단일 파일 portable(NSIS 최대 압축) 방식은 실행할 때마다 100MB가 넘는 압축을
# 임시 폴더(%TEMP%)에 푸느라 수십 초 동안 아무 반응이 없거나 보안 프로그램에 막혔다.
# 그래서 압축 없는 실행 폴더(win-unpacked)를 %LOCALAPPDATA%\Programs\빠른메모 에 복사하고,
# 바탕화면과 시작프로그램에는 가벼운 바로가기(.lnk)만 두어 누르자마자 즉시 켜지게 한다.

$root = $PSScriptRoot
Set-Location -LiteralPath $root

function Write-Step($text) {
    Write-Host "  $text" -ForegroundColor Cyan
}

function Fail($text, $detail) {
    Write-Host ''
    Write-Host "  [실패] $text" -ForegroundColor Red
    if ($detail) { Write-Host "  $detail" -ForegroundColor DarkGray }
    Write-Host ''
    Read-Host '  Enter를 누르면 닫습니다'
    exit 1
}

Write-Host ''
Write-Host '  ==========================================' -ForegroundColor Cyan
Write-Host '    빠른 메모 - 빌드 및 로컬 배포' -ForegroundColor Cyan
Write-Host '  ==========================================' -ForegroundColor Cyan
Write-Host ''
Write-Host '  실행 중인 빠른 메모를 종료하고 새로 빌드해 배포합니다.'
Write-Host '  작성 중인 메모가 있다면 다른 창을 한 번 클릭해'
Write-Host '  저장되게 한 뒤 진행해 주세요.'
Write-Host ''
Read-Host '  계속하려면 Enter' | Out-Null

# --- 1. 실행 중인 앱 종료 -------------------------------------------------
Write-Host ''
Write-Step '[1/4] 실행 중인 빠른 메모 종료'

$rootMatch = $root.ToLower()

$running = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
    Where-Object {
        $_.Name -eq '빠른메모.exe' -or $_.Name -eq '빠른 메모.exe' -or
        ($_.Name -eq 'electron.exe' -and $_.CommandLine -and
         ($_.CommandLine.ToLower().Contains($rootMatch) -or $_.CommandLine -like '*quick-note*') -and
         $_.CommandLine -notlike '*--type=*')
    })

foreach ($proc in $running) {
    Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
}
if ($running.Count -gt 0) {
    Write-Host "        $($running.Count)개 종료했습니다. 파일 잠금이 풀리기를 기다립니다."
    Start-Sleep -Seconds 2
} else {
    Write-Host '        실행 중인 앱이 없습니다.'
}

# --- 2. 빌드 --------------------------------------------------------------
Write-Step '[2/4] 빌드 (언패키지 디렉터리 빌드)'

& npm run build
if ($LASTEXITCODE -ne 0) {
    Fail '빌드 중 오류가 났습니다.' '위에 표시된 메시지를 확인해 주세요.'
}

$unpackedDir = Join-Path $root 'dist\win-unpacked'
$builtExe = Join-Path $unpackedDir '빠른 메모.exe'
if (-not (Test-Path -LiteralPath $builtExe)) {
    Fail '빌드는 끝났지만 실행 파일을 찾지 못했습니다.' $builtExe
}

# --- 3. 로컬 프로그램 폴더로 배포 및 구버전 바탕화면 단일 exe 정리 ----------
Write-Step '[3/4] 프로그램 폴더 배포 및 바탕화면 바로가기 갱신'

$installDir = Join-Path $env:LOCALAPPDATA 'Programs\빠른메모'
$installedExe = Join-Path $installDir '빠른 메모.exe'

try {
    if (Test-Path -LiteralPath $installDir) {
        Remove-Item -LiteralPath $installDir -Recurse -Force -ErrorAction Stop
    }
    New-Item -ItemType Directory -Path $installDir -Force | Out-Null
    Copy-Item -Path (Join-Path $unpackedDir '*') -Destination $installDir -Recurse -Force -ErrorAction Stop
    # 설치 폴더로 복사를 마쳤으므로 소스 폴더에 남은 중복 빌드 산출물(dist, 약 370MB)은 바로 비운다.
    Remove-Item -LiteralPath (Join-Path $root 'dist') -Recurse -Force -ErrorAction SilentlyContinue
} catch {
    Fail '프로그램 폴더에 복사하지 못했습니다.' "실행 중인 빠른 메모가 남아 있는지 확인해 주세요. ($installDir)"
}

# 예전에 바탕화면에 복사해 두었던 먹통 단일 압축 파일(빠른메모.exe)이 남아 있으면 치운다.
$desktop = [Environment]::GetFolderPath('Desktop')
$legacyDesktopExe = Join-Path $desktop '빠른메모.exe'
if (Test-Path -LiteralPath $legacyDesktopExe) {
    Remove-Item -LiteralPath $legacyDesktopExe -Force -ErrorAction SilentlyContinue
    Write-Host '        바탕화면의 구버전 단일 파일(빠른메모.exe)을 정리했습니다.'
}

$desktopLink = Join-Path $desktop '빠른 메모.lnk'
$desktopOk = $false
try {
    $shell = New-Object -ComObject WScript.Shell
    $dShortcut = $shell.CreateShortcut($desktopLink)
    $dShortcut.TargetPath = $installedExe
    $dShortcut.WorkingDirectory = $installDir
    $dShortcut.IconLocation = $installedExe
    $dShortcut.Description = '빠른 메모 실행'
    $dShortcut.Save()
    $desktopOk = $true
} catch {
    Write-Host '        [참고] 바탕화면 바로가기를 만들지 못했습니다.' -ForegroundColor Yellow
}

# --- 4. 시작프로그램 등록 --------------------------------------------------
Write-Step '[4/4] 시작프로그램 등록'

$startup = [Environment]::GetFolderPath('Startup')
$startupLink = Join-Path $startup '빠른메모.lnk'
$autostartOk = $false

try {
    $shell = New-Object -ComObject WScript.Shell
    $shortcut = $shell.CreateShortcut($startupLink)
    $shortcut.TargetPath = $installedExe
    $shortcut.Arguments = '--autostart'
    $shortcut.WorkingDirectory = $installDir
    $shortcut.IconLocation = $installedExe
    $shortcut.Description = '빠른 메모 - 로그인할 때 트레이에 올린다'
    $shortcut.Save()
    $autostartOk = $true
    Write-Host '        등록했습니다.'
} catch {
    Write-Host '        [실패] 시작프로그램 바로가기를 만들지 못했습니다.' -ForegroundColor Yellow
    Write-Host "        $($_.Exception.Message)" -ForegroundColor DarkGray
}

Write-Host ''
Write-Host '  완료했습니다.' -ForegroundColor Green
Write-Host "  설치 위치: $installedExe"
if ($desktopOk) {
    Write-Host "  바탕화면 바로가기: $desktopLink (불필요하면 바로가기만 지워도 앱은 정상 동작합니다)"
}
Write-Host ''
if ($autostartOk) {
    Write-Host '  다음 로그인부터는 트레이에 저절로 올라갑니다.'
}
Write-Host ''
Read-Host '  Enter를 누르면 빠른 메모를 실행하고 창을 닫습니다' | Out-Null
Start-Process -FilePath $installedExe -WorkingDirectory $installDir
