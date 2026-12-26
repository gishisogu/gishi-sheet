# 画面の「Windows の許可を付ける」から、管理者として呼ばれる。Tailscale を通って来る、このソフトへの通信だけを許可する。
param(
  [Parameter(Mandatory)][string]$Program, # 期待値ボードを動かしている PowerShell
  [Parameter(Mandatory)][int]$Port,
  [Parameter(Mandatory)][string]$Interface
)
$ErrorActionPreference = 'Stop'
# はじめて起動したときの確認で「キャンセル」を選ぶと、通信を止める決まりができ、許可より優先される。消さずにオフにする
(New-Object -ComObject HNetCfg.FwPolicy2).Rules |
  Where-Object { $_.ApplicationName -eq $Program -and $_.Direction -eq 1 -and $_.Action -eq 0 } |
  ForEach-Object { $_.Enabled = $false }
$name = 'keiba-ev (Tailscale)'
Remove-NetFirewallRule -DisplayName $name -ErrorAction SilentlyContinue
[void](New-NetFirewallRule -DisplayName $name -Direction Inbound -Action Allow -Protocol TCP -LocalPort $Port -Program $Program -InterfaceAlias $Interface -RemoteAddress 100.64.0.0/10)
