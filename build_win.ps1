# Builds the Windows app with PyInstaller (--windowed --onedir), then an installer with Inno Setup.
#
#   .\build_win.ps1                      # Man Bun Rip Advanced (downloader + Stem Studio)
#   .\build_win.ps1 -Edition basic       # Man Bun Rip (downloader only, much smaller)
#   .\build_win.ps1 -Version 1.2.0       # version shown in the installer / Apps list
#
# Needs Python 3.11+ (python.org) on PATH. The installer step needs Inno Setup 6 (iscc.exe);
# without it you still get the app folder in dist\.
param(
  [ValidateSet("basic", "advanced")] [string] $Edition = "advanced",
  [string] $Version = "0.0.0",
  [string] $Python = "python"
)
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
Set-Location $PSScriptRoot

if ($Edition -eq "basic") { $AppName = "Man Bun Rip" } else { $AppName = "Man Bun Rip Advanced" }
Write-Host "Building $AppName ($Edition) $Version"

function Invoke-Checked {
  param([string] $Exe, [string[]] $Arguments)
  & $Exe @Arguments
  if ($LASTEXITCODE -ne 0) { throw "$Exe failed ($LASTEXITCODE): $($Arguments -join ' ')" }
}

# 1. Virtualenv + dependencies -------------------------------------------------
$Venv = if ($env:MBR_VENV) { $env:MBR_VENV } else { ".venv-build-$Edition" }
if (-not (Test-Path "$Venv\Scripts\python.exe")) {
  Write-Host "-> Creating $Venv"
  Invoke-Checked $Python @("-m", "venv", $Venv)
}
$Py = (Resolve-Path "$Venv\Scripts\python.exe").Path
Invoke-Checked $Py @("-m", "pip", "install", "--upgrade", "pip", "--quiet")
Invoke-Checked $Py @("-m", "pip", "install", "-r", "requirements.txt", "pyinstaller", "pillow", "--quiet")
if ($Edition -eq "advanced") {
  # Stem Studio splits with PyTorch on Windows. The CPU build is a fraction of the size of the CUDA one
  # and works on every PC.
  Invoke-Checked $Py @("-m", "pip", "install", "torch", "torchaudio", "--index-url", "https://download.pytorch.org/whl/cpu", "--quiet")
  Invoke-Checked $Py @("-m", "pip", "install", "demucs>=4.0.1", "--quiet")
}

# 2. Bundled binaries ----------------------------------------------------------
New-Item -ItemType Directory -Force bin, build | Out-Null
$Tmp = Join-Path ([IO.Path]::GetTempPath()) ("mbr-bins-" + [guid]::NewGuid())
New-Item -ItemType Directory -Force $Tmp | Out-Null
try {
  if (-not ((Test-Path bin\ffmpeg.exe) -and (Test-Path bin\ffprobe.exe))) {
    Write-Host "-> Fetching ffmpeg / ffprobe"
    $src = if ($env:FFMPEG_SRC) { $env:FFMPEG_SRC } else { "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip" }
    Invoke-WebRequest $src -OutFile "$Tmp\ffmpeg.zip"
    Expand-Archive "$Tmp\ffmpeg.zip" "$Tmp\ffmpeg"
    foreach ($b in "ffmpeg.exe", "ffprobe.exe") {
      Copy-Item (Get-ChildItem "$Tmp\ffmpeg" -Recurse -Filter $b | Select-Object -First 1).FullName bin\
    }
  }
  if (-not (Test-Path bin\deno.exe)) {
    Write-Host "-> Fetching deno"
    Invoke-WebRequest "https://github.com/denoland/deno/releases/latest/download/deno-x86_64-pc-windows-msvc.zip" -OutFile "$Tmp\deno.zip"
    Expand-Archive "$Tmp\deno.zip" "$Tmp\deno"
    Copy-Item "$Tmp\deno\deno.exe" bin\
  }
} finally {
  Remove-Item -Recurse -Force $Tmp -ErrorAction SilentlyContinue
}
& bin\ffmpeg.exe -hide_banner -version | Select-Object -First 1
& bin\deno.exe --version | Select-Object -First 1

# 3. App icon from the bassist illustration ------------------------------------
$Icon = "build\AppIcon.ico"
if (-not (Test-Path $Icon)) {
  Write-Host "-> Generating app icon"
  Invoke-Checked $Py @("-c", @"
from PIL import Image
im = Image.open('static/img/bassist.jpg').convert('RGB')
side = min(im.size)
left, top = (im.width - side) // 2, (im.height - side) // 2
im = im.crop((left, top, left + side, top + side))
im.save('build/AppIcon.ico', sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
"@)
}

# 4. PyInstaller -----------------------------------------------------------------
Set-Content -Path build\EDITION -Value $Edition -Encoding ascii -NoNewline
$StemArgs = @()
if ($Edition -eq "basic") {
  foreach ($m in "torch", "torchaudio", "demucs", "mlx", "demucs_mlx") { $StemArgs += @("--exclude-module", $m) }
} else {
  $StemArgs += @("--collect-all", "demucs", "--collect-submodules", "torchaudio")
}

Write-Host "-> Running PyInstaller"
Remove-Item -Recurse -Force "dist\$AppName" -ErrorAction SilentlyContinue
$PyiArgs = @(
  "-m", "PyInstaller", "--noconfirm", "--clean", "--windowed", "--onedir",
  "--name", $AppName,
  "--icon", $Icon,
  "--add-data", "static;static",
  "--add-data", "build\EDITION;.",
  "--add-binary", "bin\ffmpeg.exe;bin",
  "--add-binary", "bin\ffprobe.exe;bin",
  "--add-binary", "bin\deno.exe;bin",
  "--collect-all", "yt_dlp",
  "--collect-all", "yt_dlp_ejs",
  "--collect-submodules", "uvicorn",
  "--collect-all", "webview",
  "--collect-all", "clr_loader",
  "--collect-data", "pythonnet",
  "--hidden-import", "backend.server",
  "--hidden-import", "backend.stems.worker",
  "--hidden-import", "backend.stems.engines"
) + $StemArgs + @("main.py")
Invoke-Checked $Py $PyiArgs
$Exe = "dist\$AppName\$AppName.exe"
if (-not (Test-Path $Exe)) { throw "PyInstaller didn't produce $Exe" }
Write-Host "Built: $Exe"

# 5. Installer -------------------------------------------------------------------
$Iscc = (Get-Command iscc.exe -ErrorAction SilentlyContinue).Source
if (-not $Iscc) {
  foreach ($c in "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe", "$env:ProgramFiles\Inno Setup 6\ISCC.exe", "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe") {
    if (Test-Path $c) { $Iscc = $c; break }
  }
}
if (-not $Iscc) {
  Write-Host "Inno Setup not found: skipping the installer. Run the app from dist\$AppName\."
  exit 0
}
$SetupName = if ($Edition -eq "basic") { "Man-Bun-Rip-Windows-Setup" } else { "Man-Bun-Rip-Advanced-Windows-Setup" }
Invoke-Checked $Iscc @("/Qp", "/DEdition=$Edition", "/DAppName=$AppName", "/DAppVersion=$Version",
  "/DSetupName=$SetupName", "installer\windows.iss")
Write-Host "Installer: dist\$SetupName.exe"
