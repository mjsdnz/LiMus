# 冒烟测试：启动测试实例 → 跑 scripts/smoke.mjs → 无论结果如何都关掉应用
param([int]$DebugPort = 9223)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot

& (Join-Path $PSScriptRoot 'dev-start.ps1') -DebugPort $DebugPort | Out-Null
$code = 1
try {
  # 等调试端口就绪
  $ready = $false
  foreach ($i in 1..30) {
    try { Invoke-RestMethod "http://127.0.0.1:$DebugPort/json" -TimeoutSec 1 | Out-Null; $ready = $true; break } catch { Start-Sleep -Milliseconds 500 }
  }
  if (-not $ready) { throw "调试端口 $DebugPort 未就绪" }
  Push-Location $repo
  try {
    node (Join-Path $PSScriptRoot 'smoke.mjs')
    $code = $LASTEXITCODE
  } finally { Pop-Location }
} finally {
  & (Join-Path $PSScriptRoot 'dev-stop.ps1') | Out-Null
}
exit $code
