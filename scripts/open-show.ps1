# Opens the host panel and the TV display once the show server is up.
# Used by "Start The Makster Game Show.bat". With -CheckOnly it just reports (exit code 0)
# whether a show server is already running.
param([switch]$CheckOnly)

$root = Split-Path -Parent $PSScriptRoot
$port = 3000
$cfg = Join-Path $root 'config.json'
if (Test-Path $cfg) {
  try { $p = (Get-Content $cfg -Raw | ConvertFrom-Json).port; if ($p) { $port = [int]$p } } catch {}
}
$base = "http://localhost:$port"

# Direct request to 127.0.0.1 with no proxy: VPN/proxy software and IPv6 "localhost" lookups
# can make normal web requests to localhost hang.
function Test-Show {
  try {
    $req = [System.Net.HttpWebRequest]::Create("http://127.0.0.1:$port/api/join")
    $req.Proxy = $null
    $req.Timeout = 1500
    $res = $req.GetResponse()
    $ok = [int]$res.StatusCode -eq 200
    $res.Close()
    return $ok
  } catch { return $false }
}

if ($CheckOnly) { if (Test-Show) { exit 0 } else { exit 1 } }

# Wait up to 60 seconds for the server to start.
$up = $false
for ($i = 0; $i -lt 120; $i++) {
  if (Test-Show) { $up = $true; break }
  Start-Sleep -Milliseconds 500
}
if (-not $up) { exit 1 }
if ($env:MAKSTER_NO_BROWSER) { exit 0 }

$browser = @(
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
  "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe"
) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1

if ($browser) {
  # Host panel: a normal window in your usual browser profile.
  Start-Process $browser -ArgumentList @('--new-window', "$base/host")
  # TV display: its own app window (no address bar) in a separate profile that is allowed to
  # play sound without a click, so a reloaded display keeps working with no one touching it.
  $profileDir = Join-Path $env:LOCALAPPDATA 'MaksterShowDisplay'
  Start-Process $browser -ArgumentList @("--user-data-dir=`"$profileDir`"", '--no-first-run', '--no-default-browser-check', '--autoplay-policy=no-user-gesture-required', "--app=$base/display")
} else {
  Start-Process "$base/host"
  Start-Process "$base/display"
}
