# LiMus 构建脚本
# 绕坑清单（沿用浮岛音乐 build.ps1 的实测结论）：
#   1. 华为云镜像（国内网络必需）
#   2. 缓存目录重定向（系统 AppData 对 app-builder.exe 拒绝写入）
#   3. TMP/TEMP 重定向（WiX light.exe 需要可写临时目录）
#   4. winCodeSign 含 macOS 符号链接，非管理员解压部分失败属预期（退出码 2）
param([switch]$SkipZip)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot

# --- 坑 1: 镜像 ---
$env:ELECTRON_MIRROR                  = 'https://mirrors.huaweicloud.com/electron/'
$env:ELECTRON_BUILDER_BINARIES_MIRROR = 'https://mirrors.huaweicloud.com/electron-builder-binaries/'

# --- 坑 2: 缓存重定向（仓库内 .cache，已 gitignore） ---
$cache = Join-Path $repo '.cache'
$env:ELECTRON_CACHE         = Join-Path $cache 'electron'
$env:ELECTRON_BUILDER_CACHE = Join-Path $cache 'electron-builder'
$env:electron_config_cache  = $env:ELECTRON_CACHE

# --- 坑 3: TEMP 重定向 ---
$tempDir = Join-Path $cache 'temp'
New-Item -ItemType Directory -Force $tempDir | Out-Null
$env:TMP  = $tempDir
$env:TEMP = $tempDir

# --- 坑 4: winCodeSign 手工解压（darwin 符号链接解压失败属预期） ---
$wcs = Join-Path $env:ELECTRON_BUILDER_CACHE 'winCodeSign\winCodeSign-2.6.0'
if (-not (Test-Path (Join-Path $wcs 'windows-10\x64\signtool.exe'))) {
  Write-Host '== 首次运行: 手工解压 winCodeSign =='
  $wcsDir = Join-Path $env:ELECTRON_BUILDER_CACHE 'winCodeSign'
  New-Item -ItemType Directory -Force $wcsDir | Out-Null
  $arc = Join-Path $wcsDir 'winCodeSign-2.6.0.7z'
  if (-not (Test-Path $arc)) {
    Invoke-WebRequest 'https://mirrors.huaweicloud.com/electron-builder-binaries/winCodeSign-2.6.0/winCodeSign-2.6.0.7z' -OutFile $arc
  }
  $sevenZip = Join-Path $repo 'node_modules\7zip-bin\win\x64\7za.exe'
  if (-not (Test-Path $sevenZip)) { throw '找不到 7za.exe，请先 npm install' }
  & $sevenZip x -y "-o$wcs" $arc | Out-Null
  if (-not (Test-Path (Join-Path $wcs 'windows-10\x64\signtool.exe'))) { throw 'winCodeSign 解压失败' }
}

# --- electronDist 校验（package.json 里 electronDist 指向本地 dist，绕过下载） ---
$edist = Join-Path $repo 'node_modules\electron\dist\electron.exe'
if (-not (Test-Path $edist)) { throw 'node_modules/electron/dist 缺失，请先 npm install' }

# --- 版本号 ---
$pkg = Get-Content (Join-Path $repo 'package.json') -Raw | ConvertFrom-Json
$ver = $pkg.version
Write-Host "== 构建 v$ver =="

Push-Location $repo
try {
  if (-not $SkipZip) {
    & npx electron-builder --win --publish never
  } else {
    & npx electron-builder --win msi --publish never
  }
  if ($LASTEXITCODE -ne 0) { throw "electron-builder 退出码：$LASTEXITCODE" }
} finally { Pop-Location }

# --- 产物校验 ---
$msi = Join-Path $repo "dist\LiMus-$ver.msi"
if (-not (Test-Path -LiteralPath $msi)) { $msi = Join-Path $repo "dist\LiMus $ver.msi" }
if (-not (Test-Path -LiteralPath $msi)) { throw "未找到 v$ver 的 MSI 产物" }
Write-Host ("== 产物: {0} ({1:N1} MB) ==" -f $msi, ((Get-Item $msi).Length / 1MB))

# checksums
$dist = Join-Path $repo 'dist'
$hash = (Get-FileHash -LiteralPath $msi -Algorithm SHA256).Hash.ToLowerInvariant()
Set-Content -LiteralPath (Join-Path $dist 'checksums.sha256') "$hash  $(Split-Path -Leaf $msi)" -Encoding ascii
Write-Host '== checksums.sha256 已更新 =='
