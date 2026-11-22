# 结束 LiMus 的所有测试/开发进程（含 Electron 子进程、调试端口占用）
# 用法：pwsh -NoProfile -File scripts/dev-stop.ps1
$ErrorActionPreference = 'SilentlyContinue'

$killed = @()
foreach ($name in 'electron', 'LiMus', 'BiliMusic') {
  Get-Process -Name $name | ForEach-Object {
    $killed += "$($_.ProcessName)($($_.Id))"
    Stop-Process -Id $_.Id -Force
  }
}

# 只清理路径指向本项目开发副本的残留进程，避免误杀系统里的其它 Electron 应用
$projRoots = @('D:\LiMusDev', 'D:\BiliMusicDev')
Get-Process | Where-Object {
  $_.Path -and ($projRoots | Where-Object { $_.Path -like "*$_*" })
} | ForEach-Object {
  $killed += "$($_.ProcessName)($($_.Id))"
  Stop-Process -Id $_.Id -Force
}

Start-Sleep -Milliseconds 600

# 复查调试端口（9223/9224 是 LiMus 测试端口；9222 若被 msedgewebview2 等其它程序占用则不动）
foreach ($port in 9223, 9224) {
  try {
    $c = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction Stop
    if ($c) { Write-Host "port $port 仍被占用 pid=$($c.OwningProcess)" } else { Write-Host "port $port free" }
  } catch {
    # CIM 查询偶发不可用（WMI 服务繁忙）时忽略，不影响结束进程
    Write-Host "port $port 状态未知（CIM 不可用），已跳过检查"
  }
}

if ($killed.Count) { Write-Host ("已关闭: " + ($killed -join ', ')) } else { Write-Host '没有需要关闭的进程' }
