<#
.SYNOPSIS
    Builds the Windows agent: dist\moni-agent-windows-amd64-<VERSION>.zip and the .sha256 file next to it.

.DESCRIPTION
    Needs Python 3.14 (x64) as "python" on the PATH. Installs only the pinned packages with verified hashes from
    backend\requirements-windows.txt into a fresh virtual environment and builds with PyInstaller (one folder, no
    single file: it does not unpack itself to %TEMP% on every start, which virus scanners like to block).
    Run from the repository root: powershell -ExecutionPolicy Bypass -File windows\build.ps1
#>
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$version = (Select-String -Path backend\moni\__init__.py -Pattern '__version__\s*=\s*"([^"]+)"').Matches[0].Groups[1].Value
if (-not $version) { throw 'Version not found in backend\moni\__init__.py' }
$name = "moni-agent-windows-amd64-$version"

function Invoke-Checked([string]$File, [string[]]$Arguments) {
    & $File @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$File failed with exit code $LASTEXITCODE" }
}

foreach ($d in 'build\win', 'dist') { if (Test-Path $d) { Remove-Item -Recurse -Force $d } }
Invoke-Checked python @('-m', 'venv', 'build\win\venv')
$py = Join-Path $root 'build\win\venv\Scripts\python.exe'
Invoke-Checked $py @('-m', 'pip', 'install', '--disable-pip-version-check', '--require-hashes', '--no-deps', '-r', 'backend\requirements-windows.txt')

# uvicorn loads its protocol, loop and lifespan modules by name; win32timezone is needed by pywin32 services.
Invoke-Checked $py @('-m', 'PyInstaller', '--noconfirm', '--clean', '--onedir', '--console', '--name', 'moni-agent',
    '--paths', 'backend', '--collect-submodules', 'moni', '--collect-submodules', 'uvicorn',
    '--hidden-import', 'win32timezone', '--exclude-module', 'tkinter',
    '--distpath', 'build\win\dist', '--workpath', 'build\win\work', '--specpath', 'build\win',
    'backend\moni\winagent.py')

$out = 'build\win\dist\moni-agent'
Copy-Item windows\install.ps1 $out
Copy-Item windows\update.ps1 $out
[IO.File]::WriteAllText("$root\$out\VERSION", "$version`n")  # update.ps1 compares against it
Copy-Item LICENSE $out
New-Item -ItemType Directory -Force dist | Out-Null
Compress-Archive -Path "$out\*" -DestinationPath "dist\$name.zip"
$hash = (Get-FileHash "dist\$name.zip" -Algorithm SHA256).Hash.ToLower()
[IO.File]::WriteAllText("$root\dist\$name.zip.sha256", "$hash  $name.zip`n")
Write-Host "Built dist\$name.zip ($hash)"
