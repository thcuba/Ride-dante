<#
.SYNOPSIS
  Launcher locale per Dante Control Linux su Windows 10/11.
  Verifica se il server e gia attivo sulla porta configurata; in caso contrario avvia
  Node.js 22 in background, attende /api/health e apre il browser predefinito.
#>
param(
  [int]$Port = 3000,
  [switch]$NoBrowser,
  [switch]$Stop
)

$ErrorActionPreference = 'Stop'

if ($Port -lt 1024 -or $Port -gt 65535) {
  throw "Porta non valida: $Port (intervallo consentito 1024-65535)."
}

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$AppDir = Resolve-Path (Join-Path $ScriptDir '..\..')
# When installed via Inno Setup, launcher.ps1 sits inside <InstallDir>\launcher.ps1
if (Test-Path (Join-Path $ScriptDir 'server.ts')) {
  $AppDir = $ScriptDir
}

$DataDir = Join-Path $env:LOCALAPPDATA 'DanteControlLinux'
if (-not (Test-Path $DataDir)) {
  New-Item -ItemType Directory -Path $DataDir -Force | Out-Null
}
$PidFile = Join-Path $DataDir 'server.pid'
$LogOut = Join-Path $DataDir 'server.log'
$LogErr = Join-Path $DataDir 'server.err.log'
$BaseUrl = "http://127.0.0.1:$Port"
$HealthUrl = "$BaseUrl/api/health"

function Test-ServerReady {
  try {
    $resp = Invoke-RestMethod -Uri $HealthUrl -TimeoutSec 2 -Method Get
    return ($null -ne $resp -and $resp.ok -eq $true)
  } catch {
    return $false
  }
}

if ($Stop) {
  if (Test-Path $PidFile) {
    $savedPid = (Get-Content -Path $PidFile -ErrorAction SilentlyContinue | Select-Object -First 1).Trim()
    if ($savedPid -match '^\d+$') {
      $targetProc = Get-Process -Id ([int]$savedPid) -ErrorAction SilentlyContinue
      if ($targetProc -and $targetProc.ProcessName -eq 'node') {
        Stop-Process -Id $targetProc.Id -Force -ErrorAction SilentlyContinue
      }
    }
    Remove-Item -Path $PidFile -Force -ErrorAction SilentlyContinue
  }
  exit 0
}

# If the local server is already responding, just reopen the browser.
if (Test-ServerReady) {
  if (-not $NoBrowser) {
    Start-Process $BaseUrl | Out-Null
  }
  exit 0
}

# Prefer bundled portable Node.js 22 runtime, fallback to system PATH node.
$BundledNode = Join-Path $AppDir 'runtime\node.exe'
if (Test-Path $BundledNode) {
  $NodeExe = $BundledNode
} else {
  $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
  if (-not $nodeCmd) {
    Add-Type -AssemblyName PresentationFramework
    [System.Windows.MessageBox]::Show(
      "Node.js >= 22 non trovato. Reinstalla Dante Control oppure installa Node.js 22 LTS.",
      "Dante Control Linux",
      'OK',
      'Error'
    ) | Out-Null
    exit 1
  }
  $NodeExe = $nodeCmd.Source
}

$env:NODE_ENV = 'production'
$env:PORT = "$Port"
$env:DANTE_DATA_DIR = $DataDir

$proc = Start-Process `
  -FilePath $NodeExe `
  -ArgumentList @('server.ts') `
  -WorkingDirectory $AppDir `
  -WindowStyle Hidden `
  -RedirectStandardOutput $LogOut `
  -RedirectStandardError $LogErr `
  -PassThru

Set-Content -Path $PidFile -Value $proc.Id -Encoding ASCII

$ready = $false
for ($i = 0; $i -lt 30; $i++) {
  if ($proc.HasExited) {
    break
  }
  if (Test-ServerReady) {
    $ready = $true
    break
  }
  Start-Sleep -Milliseconds 500
}

if (-not $ready) {
  Add-Type -AssemblyName PresentationFramework
  [System.Windows.MessageBox]::Show(
    "Impossibile avviare il server locale su $BaseUrl.`nControlla il log in: $LogErr",
    "Dante Control Linux",
    'OK',
    'Warning'
  ) | Out-Null
  exit 1
}

if (-not $NoBrowser) {
  Start-Process $BaseUrl | Out-Null
}
