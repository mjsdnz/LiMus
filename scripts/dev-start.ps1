# 启动 LiMus 测试版
# 作用：把源码同步到工作区外的 D:\LiMusDev（工作区内路径带低完整性标签，
#       Electron 会启动崩溃），然后启动应用。可重复执行，会先关掉旧实例。
param(
  [switch]$NoSync,     # 只启动，不同步源码
  [int]$DebugPort = 0  # >0 时打开 CDP 调试端口（自动化测试用）
)

$ErrorActionPreference = 'Stop'
$src = Split-Path -Parent $PSScriptRoot      # scripts/ 的上级 = 仓库根
$dev = 'D:\LiMusDev'

# 1) 关掉已在运行的实例
& (Join-Path $PSScriptRoot 'dev-stop.ps1') | Out-Null

# 2) 同步源码到工作区外
if (-not $NoSync) {
  Write-Host '同步源码 -> ' $dev
  # fonts 必须一起同步：界面依赖 Departure Mono / GNU Unifont，缺了会退回系统字体
  $files = @('electron-main.js', 'electron-preload.js', 'index.html', 'css', 'js', 'fonts', 'build')
  foreach ($f in $files) {
    $target = Join-Path $dev $f
    if (Test-Path $target) { Remove-Item $target -Recurse -Force }
    Copy-Item (Join-Path $src $f) $target -Recurse -Force
  }
  Copy-Item (Join-Path $src 'package.json') $dev -Force
}

# 3) 确保应用目录不是低完整性标签（否则 Chromium 沙盒初始化失败）
$exe = Join-Path $dev 'node_modules\electron\dist\electron.exe'
if (-not (Test-Path $exe)) { throw "缺少 electron：$exe（先在仓库根执行 npm install）" }
& icacls $dev /setintegritylevel '(OI)(CI)M' /T /C 2>&1 | Out-Null

# 4) 启动（detached：关掉这个窗口不影响应用）
$env:ELECTRON_RUN_AS_NODE = $null
$args = @('--no-sandbox', '--disable-gpu', '.')
if ($DebugPort -gt 0) { $args += "--remote-debugging-port=$DebugPort" }
Start-Process -FilePath $exe -ArgumentList $args -WorkingDirectory $dev -WindowStyle Normal

Write-Host ''
Write-Host '✅ LiMus 已启动。关闭方式：'
Write-Host '   - 直接点应用窗口右上角关闭'
Write-Host '   - 或在任何终端执行: pwsh -NoProfile -File scripts\dev-stop.ps1'
