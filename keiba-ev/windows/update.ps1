# start.bat から呼ばれる。新しい版があればこのフォルダーの中身を入れ替えてから、本体(server.ps1)を起動する。
# 本体が動かない版を配ってしまっても次の版で直せるよう、本体とは別のファイルにしてある。
param(
  [int]$Port = 8787,
  [switch]$NoBrowser,
  [switch]$NoUpdate,
  # 配布元。{0} には枝の名前か、版のコミットが入る
  [string]$Release = 'https://raw.githubusercontent.com/gishisogu/gishi-sheet/{0}/keiba-ev/release.txt',
  [string]$Archive = 'https://codeload.github.com/gishisogu/gishi-sheet/zip/{0}'
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue' # 進み具合の表示があると、ダウンロードがとても遅くなる
$app = Split-Path $PSScriptRoot
$versionFile = Join-Path $PSScriptRoot 'version.txt' # いま入っている版。1 行目は release.txt と同じ「番号 コミット」、2 行目からは入れたファイル

function Read-Version([string]$text) {
  if ($text -match '^\s*(\d+) ([0-9a-f]{40})\s*$') { [pscustomobject]@{ Number = [int]$Matches[1]; Commit = $Matches[2] } }
}

# 配布されているいちばん新しい版。release.txt は、確認の済んだ版だけを指すように人が書き換える
function Get-Latest {
  foreach ($branch in 'claude/focused-goldberg-qicmpe', 'main') {
    try { $text = (Invoke-WebRequest -UseBasicParsing -TimeoutSec 10 -Uri ($Release -f $branch)).Content }
    catch {
      if ([int]$_.Exception.Response.StatusCode -eq 404) { continue } # その枝には無い
      throw
    }
    if ($text -is [byte[]]) { $text = [Text.Encoding]::ASCII.GetString($text) }
    Read-Version $text
  }
}

# 新しい版を temp に取り出し、フォルダーからの相対パスの一覧を返す
function Expand-Version([string]$commit, [string]$temp) {
  $zip = Join-Path $temp 'new.zip'
  Invoke-WebRequest -UseBasicParsing -TimeoutSec 60 -Uri ($Archive -f $commit) -OutFile $zip
  Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
  $opened = [IO.Compression.ZipFile]::OpenRead($zip)
  try {
    foreach ($entry in $opened.Entries) {
      if ($entry.FullName -notmatch '^[^/]+/keiba-ev/((?:start\.bat|README\.md|public/.+|windows/.+))(?<!/)$' -or $entry.FullName -match '\.\.|[:\\]') { continue }
      $name = $Matches[1]
      $path = Join-Path $temp $name
      [void][IO.Directory]::CreateDirectory((Split-Path $path))
      [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $path, $true)
      $name
    }
  }
  finally { $opened.Dispose() }
}

function Test-Same([string]$a, [string]$b) {
  (Test-Path -LiteralPath $b) -and [Convert]::ToBase64String([IO.File]::ReadAllBytes($a)) -ceq [Convert]::ToBase64String([IO.File]::ReadAllBytes($b))
}

# 中身の違うファイルだけを入れ替える。消すのは、前の版で入れて($old)、新しい版で無くなったファイルだけ
function Install-Files([string]$temp, [string[]]$names, [string[]]$old) {
  foreach ($name in $names) {
    $from = Join-Path $temp $name
    $to = Join-Path $app $name
    if (Test-Same $from $to) { continue }
    [void][IO.Directory]::CreateDirectory((Split-Path $to))
    for ($i = 0; ; $i++) {
      try { [IO.File]::Copy($from, $to, $true); break }
      catch { if ($i -ge 5) { throw }; Start-Sleep -Milliseconds 500 } # ウイルス対策ソフトなどが開いている間は待つ
    }
  }
  foreach ($name in $old) {
    $gone = Join-Path $app $name
    if ($name -and $names -notcontains $name -and (Test-Path -LiteralPath $gone -PathType Leaf)) { Remove-Item -LiteralPath $gone -Force }
  }
}

function Update-App {
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor 3072 # TLS 1.2
  $latest = Get-Latest | Sort-Object Number | Select-Object -Last 1
  $lines = @(if (Test-Path -LiteralPath $versionFile) { [IO.File]::ReadAllLines($versionFile) })
  $now = Read-Version "$($lines | Select-Object -First 1)"
  if (-not $latest -or ($now -and $latest.Number -le $now.Number)) { return }
  Write-Host "新しい版(版$($latest.Number))を受け取っています..."
  $temp = Join-Path ([IO.Path]::GetTempPath()) ('keiba-ev-' + [Guid]::NewGuid().ToString('N'))
  [void][IO.Directory]::CreateDirectory($temp)
  try {
    $names = @(Expand-Version $latest.Commit $temp)
    foreach ($need in 'start.bat', 'windows/update.ps1', 'windows/server.ps1', 'windows/Server.cs', 'public/index.html', 'public/app.js') {
      if ($names -notcontains $need) { throw "$need がありません" }
    }
    # 前の版が動いたままなら終わらせ、返事が無くなるまで待ってから入れ替える
    try {
      [void](Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 -Method Post -Uri "http://127.0.0.1:$Port/api/quit")
      for ($i = 0; $i -lt 20; $i++) { Start-Sleep -Milliseconds 500; [void](Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 -Uri "http://127.0.0.1:$Port/api/status") }
    } catch { }
    Install-Files $temp $names @($lines | Select-Object -Skip 1)
    [IO.File]::WriteAllLines($versionFile, [string[]](@("$($latest.Number) $($latest.Commit)") + $names))
    Write-Host "版$($latest.Number)に入れ替えました。"
  }
  finally { Remove-Item -LiteralPath $temp -Recurse -Force -ErrorAction SilentlyContinue }
}

if (-not $NoUpdate) {
  try { Update-App }
  catch { Write-Host "新しい版への入れ替えはできませんでした。いまの版で起動します。($($_.Exception.Message))" }
}
& (Join-Path $PSScriptRoot 'server.ps1') -Port $Port -NoBrowser:$NoBrowser
