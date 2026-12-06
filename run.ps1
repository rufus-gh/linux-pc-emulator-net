# One-step start for Windows, without WSL: double-click run.cmd (which runs this script).
#   1. checks for Node.js (offers to install it with winget if it's missing)
#   2. downloads the project file from this repo's latest release (once)
#   3. starts the bridge on port 9082, or the next free port, with the Node.js network (no libslirp needed)
#   4. opens the project on turbowarp.org in Chrome (or Edge / your default browser)
# Options (set before running): $env:PORT = 9100 to start looking from another port, $env:NO_OPEN = 1 to skip
# opening the browser, $env:SB3 = 'path\to\file.sb3' to use your own project file.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'      # Invoke-WebRequest is far faster without its progress bar
Set-Location (Join-Path $PSScriptRoot 'bridge')

$Repo = 'rufus-gh/linux-pc-emulator-net'
$File = 'scratch486_debian_v2_login.sb3'
$Port = if ($env:PORT) { [int]$env:PORT } else { 9082 }
$Sb3 = if ($env:SB3) { $env:SB3 } else { $File }

function Say($m) { Write-Host "==> $m" -ForegroundColor Cyan }
function Die($m) { Write-Host "Error: $m" -ForegroundColor Red; Read-Host 'Press Enter to close'; exit 1 }
function PortInUse($p) {
  $c = New-Object System.Net.Sockets.TcpClient
  try { return $c.ConnectAsync('127.0.0.1', $p).Wait(300) -and $c.Connected } catch { return $false } finally { $c.Dispose() }
}

# --- 1. Node.js ---
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  if (Get-Command winget -ErrorAction SilentlyContinue) {
    $a = Read-Host 'Node.js is needed. Install it now with winget (Node.js LTS)? [y/N]'
    if ($a -notmatch '^[Yy]') { Die 'Install Node.js from https://nodejs.org/ and run this again.' }
    winget install --id OpenJS.NodeJS.LTS -e --accept-package-agreements --accept-source-agreements
    # pick up the new PATH without opening a new window
    $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
    if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Die 'Node.js was installed but not found yet. Close this window and run run.cmd again.' }
  } else {
    Die 'Node.js is needed: install it from https://nodejs.org/ and run this again.'
  }
}

# --- 2. project file ---
if (-not (Test-Path $Sb3)) {
  Say "Downloading $File (about 115 MB, only the first time)"
  try {
    Invoke-WebRequest -UseBasicParsing -Uri "https://github.com/$Repo/releases/latest/download/$File" -OutFile "$File.part"
    Move-Item -Force "$File.part" $File
  } catch {
    Remove-Item -ErrorAction SilentlyContinue "$File.part"
    Die "Couldn't download $File. Download it from https://github.com/$Repo/releases and put it in the bridge folder."
  }
}

# --- 3. a free port ---
$First = $Port
while (PortInUse $Port) {
  $Port++
  if ($Port -ge $First + 100) { Die "Ports $First to $($Port - 1) are all in use." }
}
if ($Port -ne $First) { Say "Port $First is in use, so using port $Port" }
$Url = "https://turbowarp.org/1?project_url=http://localhost:$Port/project.sb3&cloud_host=ws://localhost:$Port"

Say "Starting the bridge on port $Port (close this window or press Ctrl+C to stop)"
Write-Host @"

  In the browser:
    - if it asks to let turbowarp.org access your local network or this device, click Allow
    - wait for the project to load, click the green flag, then type root and press Enter (no password)
    - try: ping -c 3 example.com

  Browser didn't open? Go to:
    $Url

"@

$env:NET = 'node'
$bridge = Start-Process -FilePath (Get-Command node).Source -ArgumentList @('cloud_bridge.mjs', $Port, "`"$Sb3`"") -NoNewWindow -PassThru

# --- 4. browser, once the bridge answers ---
if (-not $env:NO_OPEN) {
  for ($i = 0; $i -lt 50 -and -not (PortInUse $Port); $i++) { Start-Sleep -Milliseconds 200 }
  if ($IsMacOS) { & open $Url }                             # (lets the script be tried on a Mac with PowerShell)
  else {
    $chrome = @("$env:ProgramFiles\Google\Chrome\Application\chrome.exe", "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
                "$env:LocalAppData\Google\Chrome\Application\chrome.exe") | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
    if ($chrome) { Start-Process $chrome $Url } else { Start-Process $Url }
  }
}
$bridge.WaitForExit()
