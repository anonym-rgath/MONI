<#
.SYNOPSIS
    Automatic update of the Moni agent. Run by the scheduled task "Moni Agent Update" as SYSTEM every 15 minutes.

.DESCRIPTION
    Does nothing unless MONI_AUTO_UPDATE=1 is in agent.env and the agent asked for a newer version in
    update\request.json (it does so when the manager runs a newer one). Of the request only the version number is used:
    the release zip and its .sha256 file come from the fixed GitHub release address, the hash must match, and the
    version must be newer than the installed one (VERSION next to moni-agent.exe), so an older release is never
    installed. Installation runs the install.ps1 of the new release, which keeps agent.env, the pairing, the port and
    the firewall rule. The result goes to %ProgramData%\Moni\update-status\result.json (shown in the manager) and
    update.log next to it. That folder and the work folder belong to SYSTEM and administrators; the agent's account
    can only read the status, so it cannot steer where this task writes.

.PARAMETER Source
    CI only: folder with the zip and .sha256 file instead of the GitHub release.
#>
[CmdletBinding()]
param([string]$Source = '')

$ErrorActionPreference = 'Stop'
$InstallDir = Join-Path $env:ProgramFiles 'Moni Agent'
$DataDir = Join-Path $env:ProgramData 'Moni\agent'
$Request = Join-Path $DataDir 'update\request.json'
$Status = Join-Path $env:ProgramData 'Moni\update-status'  # SYSTEM and administrators write, the agent reads
$Result = Join-Path $Status 'result.json'
$LogFile = Join-Path $Status 'update.log'
$Work = Join-Path $env:ProgramData 'Moni\update-work'  # SYSTEM and administrators only, not the agent's account
$Releases = 'https://github.com/anonym-rgath/MONI/releases/download'
$VersionPattern = '^(\d{1,9})\.(\d{1,9})\.(\d{1,9})(-rc\.(\d{1,9}))?$'

function Write-Log([string]$Text) {
    Add-Content -LiteralPath $LogFile -Value "$((Get-Date).ToUniversalTime().ToString('s'))Z $Text" -Encoding UTF8
}

function Write-Result([string]$Version, [bool]$Ok, [string]$Message) {
    $json = @{ version = $Version; ok = $Ok; message = $Message; at = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds() } |
        ConvertTo-Json -Compress
    [IO.File]::WriteAllText($Result, $json, (New-Object System.Text.UTF8Encoding $false))
    Write-Log "$Version $(if ($Ok) { 'ok' } else { 'failed' }): $Message"
}

# 3.1.0-rc.2 -> 3, 1, 0, 2; a final version sorts after its release candidates (like moni/versions.py)
function ConvertTo-VersionKey([string]$Version) {
    if ($Version -notmatch $VersionPattern) { return $null }
    $rc = if ($Matches[5]) { [long]$Matches[5] } else { [long]::MaxValue }
    return @([long]$Matches[1], [long]$Matches[2], [long]$Matches[3], $rc)
}

function Test-Newer([string]$A, [string]$B) {  # true if A is newer than B
    $ka, $kb = (ConvertTo-VersionKey $A), (ConvertTo-VersionKey $B)
    for ($i = 0; $i -lt 4; $i++) { if ($ka[$i] -ne $kb[$i]) { return $ka[$i] -gt $kb[$i] } }
    return $false
}

function Get-Setting([string]$Key) {
    $file = Join-Path $DataDir 'agent.env'
    $value = $null
    if (Test-Path -LiteralPath $file) {
        foreach ($l in [IO.File]::ReadAllLines($file)) {
            if ($l.TrimStart([char]0xFEFF) -match "^\s*$([regex]::Escape($Key))\s*=(.*)$") { $value = $Matches[1].Trim().Trim('"', "'") }
        }
    }
    return $value
}

if (-not (Test-Path -LiteralPath $Request)) { return }
# One run at a time: the task and a run by hand would otherwise clear each other's work folder.
$mutex = New-Object System.Threading.Mutex($false, 'Global\MoniAgentUpdate')
try { $owned = $mutex.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $owned = $true }
if (-not $owned) { return }
if (-not (Test-Path -LiteralPath $Status)) {
    New-Item -ItemType Directory -Force -Path $Status | Out-Null
    & icacls.exe $Status /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' `
        'NT SERVICE\MoniAgent:(OI)(CI)RX' | Out-Null
}
# The agent's account may write the data folder: never follow a junction or link it placed there.
foreach ($p in (Split-Path $Request), $Request) {
    if ((Get-Item -LiteralPath $p -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
        Write-Log "Request ignored: $p is a link"
        return
    }
}
$target = ''
try {
    if ((Get-Setting 'MONI_AUTO_UPDATE') -notin @('1', 'true')) {
        Remove-Item -LiteralPath $Request -Force
        Write-Log 'Request ignored: MONI_AUTO_UPDATE is not on'
        return
    }
    $target = [string]((Get-Content -LiteralPath $Request -Raw -Encoding UTF8 | ConvertFrom-Json).version)
    if (-not (ConvertTo-VersionKey $target)) { $target = ''; throw 'The requested version is not a release version' }
    $versionFile = Join-Path $InstallDir 'VERSION'
    if (-not (Test-Path -LiteralPath $versionFile)) {
        throw 'The installed version is unknown (no VERSION file): install this release once by hand'
    }
    $current = (Get-Content -LiteralPath $versionFile -Raw).Trim()
    if (-not (ConvertTo-VersionKey $current)) { throw "The installed version $current cannot be compared" }
    if (-not (Test-Newer $target $current)) {
        Remove-Item -LiteralPath $Request -Force
        Write-Result $target $true "Nothing to do, $current is installed"
        return
    }

    if (Test-Path -LiteralPath $Work) { Remove-Item -LiteralPath $Work -Recurse -Force }
    New-Item -ItemType Directory -Force -Path $Work | Out-Null
    & icacls.exe $Work /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'The work folder cannot be protected' }
    $name = "moni-agent-windows-amd64-$target"
    $zip = Join-Path $Work "$name.zip"
    $sum = "$zip.sha256"
    if ($Source) {
        Copy-Item -LiteralPath (Join-Path $Source "$name.zip") -Destination $zip
        Copy-Item -LiteralPath (Join-Path $Source "$name.zip.sha256") -Destination $sum
    } else {
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        $ProgressPreference = 'SilentlyContinue'  # the progress bar makes Invoke-WebRequest very slow in PowerShell 5.1
        Invoke-WebRequest -UseBasicParsing -Uri "$Releases/v$target/$name.zip" -OutFile $zip
        Invoke-WebRequest -UseBasicParsing -Uri "$Releases/v$target/$name.zip.sha256" -OutFile $sum
    }
    $expected = ((Get-Content -LiteralPath $sum -Raw).Trim() -split '\s+')[0].ToLower()
    if ($expected -notmatch '^[0-9a-f]{64}$') { throw 'The checksum file of the release is not valid' }
    if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLower() -ne $expected) {
        throw 'The downloaded zip does not match the checksum of the release'
    }
    $new = Join-Path $Work 'new'
    Expand-Archive -LiteralPath $zip -DestinationPath $new
    if ((Get-Content -LiteralPath (Join-Path $new 'VERSION') -Raw).Trim() -ne $target) {
        throw 'The release zip carries another version'
    }
    Write-Log "Installing $target over $current"
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $new 'install.ps1') 2>&1 |
        ForEach-Object { Write-Log "  $_" }
    if ($LASTEXITCODE -ne 0) { throw "install.ps1 of $target failed with exit code $LASTEXITCODE" }
    Remove-Item -LiteralPath $Request -Force
    Write-Result $target $true "Updated from $current"
} catch {
    # No retry loop: the agent asks again after a while or when the manager's version changes.
    Remove-Item -LiteralPath $Request -Force -ErrorAction SilentlyContinue
    Write-Result $target $false $_.Exception.Message
} finally {
    if (Test-Path -LiteralPath $Work) { Remove-Item -LiteralPath $Work -Recurse -Force -ErrorAction SilentlyContinue }
    $mutex.ReleaseMutex()
}
