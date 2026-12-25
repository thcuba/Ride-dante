<#
.SYNOPSIS
  Prepara lo stage di produzione e compila l'installer grafico Windows (.exe) con Inno Setup 6.

.EXAMPLE
  pwsh -File scripts/build-windows-installer.ps1 -Version 1.0.0

.EXAMPLE
  pwsh -File scripts/build-windows-installer.ps1 -Version 1.0.0 -NodeExePath "C:\Program Files\nodejs\node.exe"
#>
param(
  [string]$Version = '1.0.0',
  [string]$NodeVersion = '22.24.0',
  [string]$NodeExePath = '',
  [int]$Port = 3000,
  [switch]$SkipBundledNode,
  [switch]$SkipNpmBuild,
  [string]$SignCertPath = '',
  [string]$SignCertPassword = ''
)

$ErrorActionPreference = 'Stop'

if ($Version -notmatch '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$') {
  throw "Versione non valida: $Version"
}
if ($Port -lt 1024 -or $Port -gt 65535) {
  throw "Porta non valida: $Port"
}
if ($NodeVersion -notmatch '^[0-9]+\.[0-9]+\.[0-9]+$') {
  throw "Versione Node non valida: $NodeVersion"
}
$parsedNodeVer = [version]$NodeVersion
if ($parsedNodeVer -lt [version]'22.18.0') {
  throw "Versione Node troppo vecchia ($NodeVersion): usare Node.js >= 22.18.0 per eseguire server.ts nativamente senza flag."
}

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot = Resolve-Path (Join-Path $ScriptDir '..')
$BuildRoot = Join-Path $RepoRoot 'build-win'
$StageDir = Join-Path $BuildRoot 'stage'
$OutDir = Join-Path $BuildRoot 'out'
$IssPath = Join-Path $RepoRoot 'deploy\windows\dante-control.iss'

Write-Host "[INFO] Repository: $RepoRoot" -ForegroundColor Cyan
Write-Host "[INFO] Versione installer: $Version (porta $Port)" -ForegroundColor Cyan

# 1. Build frontend e verifica TypeScript
if (-not $SkipNpmBuild) {
  Push-Location $RepoRoot
  try {
    if (Test-Path (Join-Path $RepoRoot 'package-lock.json')) {
      npm ci
    } else {
      npm install --no-audit --no-fund
    }
    npm run build
  } finally {
    Pop-Location
  }
}

if (-not (Test-Path (Join-Path $RepoRoot 'dist\index.html'))) {
  throw "Build frontend mancante (dist\index.html non trovato)."
}

# 2. Preparazione directory di staging pulita
if (Test-Path $StageDir) {
  Remove-Item -Path $StageDir -Recurse -Force
}
New-Item -ItemType Directory -Path $StageDir -Force | Out-Null
New-Item -ItemType Directory -Path $OutDir -Force | Out-Null

# Copia solo gli artefatti necessari al runtime produzione
Copy-Item -Path (Join-Path $RepoRoot 'dist') -Destination (Join-Path $StageDir 'dist') -Recurse
Copy-Item -Path (Join-Path $RepoRoot 'server.ts') -Destination (Join-Path $StageDir 'server.ts')
Copy-Item -Path (Join-Path $RepoRoot 'package.json') -Destination (Join-Path $StageDir 'package.json')
Copy-Item -Path (Join-Path $RepoRoot 'src\server') -Destination (Join-Path $StageDir 'src\server') -Recurse
Copy-Item -Path (Join-Path $RepoRoot 'src\utils') -Destination (Join-Path $StageDir 'src\utils') -Recurse
Copy-Item -Path (Join-Path $RepoRoot 'src\types') -Destination (Join-Path $StageDir 'src\types') -Recurse
New-Item -ItemType Directory -Path (Join-Path $StageDir 'packages\virtual-soundcard') -Force | Out-Null
Copy-Item -Path (Join-Path $RepoRoot 'packages\virtual-soundcard\package.json') -Destination (Join-Path $StageDir 'packages\virtual-soundcard\package.json')
Copy-Item -Path (Join-Path $RepoRoot 'packages\virtual-soundcard\src') -Destination (Join-Path $StageDir 'packages\virtual-soundcard\src') -Recurse
Copy-Item -Path (Join-Path $RepoRoot 'deploy\windows\launcher.ps1') -Destination (Join-Path $StageDir 'launcher.ps1')
Copy-Item -Path (Join-Path $RepoRoot 'deploy\windows\start-dante-control.vbs') -Destination (Join-Path $StageDir 'start-dante-control.vbs')

# Rimuovi file di test dallo stage di produzione
Get-ChildItem -Path $StageDir -Recurse -Filter '*.test.ts' | Remove-Item -Force

# Installa solo dipendenze di produzione nello stage
Push-Location $StageDir
try {
  npm install --omit=dev --no-audit --no-fund
} finally {
  Pop-Location
}

# 3. Runtime Node.js 22 portatile (con verifica SHA-256 ufficiale)
if (-not $SkipBundledNode) {
  $RuntimeDir = Join-Path $StageDir 'runtime'
  New-Item -ItemType Directory -Path $RuntimeDir -Force | Out-Null

  if ($NodeExePath) {
    if (-not (Test-Path $NodeExePath)) {
      throw "NodeExePath non trovato: $NodeExePath"
    }
    Write-Host "[INFO] Inclusione runtime Node.js locale: $NodeExePath" -ForegroundColor Cyan
    $localNodeVerText = (& $NodeExePath -v).Trim().TrimStart('v')
    if ([version]$localNodeVerText -lt [version]'22.18.0') {
      throw "NodeExePath ha versione ${localNodeVerText}: usare Node.js >= 22.18.0 per eseguire server.ts nativamente."
    }
    Copy-Item -Path $NodeExePath -Destination (Join-Path $RuntimeDir 'node.exe') -Force
  } else {
    $nodeZipName = "node-v$NodeVersion-win-x64.zip"
    $nodeBaseUrl = "https://nodejs.org/dist/v$NodeVersion"
    $tmpZip = Join-Path $BuildRoot $nodeZipName
    $tmpSums = Join-Path $BuildRoot 'SHASUMS256.txt'
    $tmpExtract = Join-Path $BuildRoot 'node-extract'

    Write-Host "[INFO] Download Node.js $NodeVersion portatile da nodejs.org..." -ForegroundColor Cyan
    Invoke-WebRequest -Uri "$nodeBaseUrl/$nodeZipName" -OutFile $tmpZip
    Invoke-WebRequest -Uri "$nodeBaseUrl/SHASUMS256.txt" -OutFile $tmpSums

    $expectedLine = Get-Content $tmpSums | Where-Object { $_ -match "\s$([regex]::Escape($nodeZipName))$" } | Select-Object -First 1
    if (-not $expectedLine) {
      throw "Checksum SHA-256 per $nodeZipName non trovato in SHASUMS256.txt."
    }
    $expectedHash = ($expectedLine -split '\s+')[0].ToLowerInvariant()
    $actualHash = (Get-FileHash -Path $tmpZip -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($expectedHash -ne $actualHash) {
      throw "Verifica SHA-256 fallita per $nodeZipName (atteso $expectedHash, ottenuto $actualHash)."
    }
    Write-Host "[INFO] Verifica SHA-256 Node.js OK." -ForegroundColor Green

    if (Test-Path $tmpExtract) {
      Remove-Item -Path $tmpExtract -Recurse -Force
    }
    Expand-Archive -Path $tmpZip -DestinationPath $tmpExtract -Force
    $extractedNode = Join-Path $tmpExtract "node-v$NodeVersion-win-x64\node.exe"
    Copy-Item -Path $extractedNode -Destination (Join-Path $RuntimeDir 'node.exe') -Force
  }
}

# 4. Compilazione installer con Inno Setup 6 (ISCC.exe)
$isccCandidates = @(
  (Get-Command ISCC.exe -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source -ErrorAction SilentlyContinue),
  "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe",
  "${env:ProgramFiles}\Inno Setup 6\ISCC.exe"
) | Where-Object { $_ -and (Test-Path $_) }

$IsccExe = $isccCandidates | Select-Object -First 1
if (-not $IsccExe) {
  throw "Inno Setup 6 (ISCC.exe) non trovato. Installalo da https://jrsoftware.org/isinfo.php oppure tramite 'choco install innosetup'."
}

Write-Host "[INFO] Compilazione installer con $IsccExe..." -ForegroundColor Cyan
& $IsccExe `
  "/DMyAppVersion=$Version" `
  "/DStageDir=$StageDir" `
  "/DOutputDir=$OutDir" `
  "/DAppPort=$Port" `
  $IssPath

if ($LASTEXITCODE -ne 0) {
  throw "ISCC.exe terminato con errore (codice $LASTEXITCODE)."
}

$InstallerExe = Get-ChildItem -Path $OutDir -Filter "DanteControlLinux-Setup-$Version-x64.exe" | Select-Object -First 1
if (-not $InstallerExe) {
  throw "Installer generato non trovato in $OutDir."
}

# 5. Firma Authenticode opzionale (evita avvisi Windows SmartScreen)
if ($SignCertPath) {
  $signtool = Get-Command signtool.exe -ErrorAction SilentlyContinue
  if (-not $signtool) {
    Write-Warning "signtool.exe non trovato: salto la firma digitale."
  } else {
    Write-Host "[INFO] Firma Authenticode in corso..." -ForegroundColor Cyan
    $signArgs = @('sign', '/fd', 'SHA256', '/tr', 'http://timestamp.digicert.com', '/td', 'SHA256', '/f', $SignCertPath)
    if ($SignCertPassword) {
      $signArgs += @('/p', $SignCertPassword)
    }
    $signArgs += $InstallerExe.FullName
    & $signtool.Source @signArgs
    if ($LASTEXITCODE -ne 0) {
      throw "Firma digitale fallita (codice $LASTEXITCODE)."
    }
  }
}

Write-Host "[OK] Installer Windows creato: $($InstallerExe.FullName)" -ForegroundColor Green
