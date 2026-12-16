#Requires -RunAsAdministrator
<#
.SYNOPSIS
    Installs, updates or removes the Moni agent as the Windows service MoniAgent.

.DESCRIPTION
    Run from the unpacked release zip in an administrator PowerShell. Copies the program to
    "C:\Program Files\Moni Agent", keeps certificates, tokens and settings in "C:\ProgramData\Moni\agent"
    (only SYSTEM, administrators and the service account may read it), creates the service with its own virtual
    account "NT SERVICE\MoniAgent", allows the port in the Windows firewall and starts the service.
    Running it again updates the program; agent.env, the pairing and (without -AllowFrom) the firewall addresses are
    kept. Also registers the scheduled task "Moni Agent Update" (SYSTEM, every 15 minutes, update.ps1), which only
    acts when MONI_AUTO_UPDATE=1 is set in agent.env.

.PARAMETER Port
    TCP port of the agent API. Without it the port stays as it is in agent.env (9810 on a new installation).

.PARAMETER AllowFrom
    Who may connect through the firewall: IP addresses or networks of the manager, comma-separated
    (e.g. 192.0.2.10 or 192.0.2.0/24). Default LocalSubnet, or on an update the addresses of the existing rule.
    Enter the manager's address if you can.

.PARAMETER PublicUrl
    Address under which the manager reaches this agent (https://host:9810); it ends up in the pairing code.

.PARAMETER EnvFile
    File with further KEY=VALUE lines that are written to agent.env (e.g. a secret that must not be on the
    command line). The file itself is not changed.

.PARAMETER Uninstall
    Stops and removes service, firewall rule and program. The data directory stays.

.EXAMPLE
    .\install.ps1 -AllowFrom 192.0.2.10 -PublicUrl https://winsrv1.example.org:9810
#>
[CmdletBinding()]
param(
    [ValidateRange(1, 65535)][int]$Port = 9810,
    [string]$AllowFrom = 'LocalSubnet',
    [string]$PublicUrl = '',
    [string]$EnvFile = '',
    [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'
$ServiceName = 'MoniAgent'
$Account = "NT SERVICE\$ServiceName"
$RuleName = 'Moni Agent'
$InstallDir = Join-Path $env:ProgramFiles 'Moni Agent'
$DataDir = Join-Path $env:ProgramData 'Moni\agent'
$Exe = Join-Path $InstallDir 'moni-agent.exe'
$KeyPattern = '^[A-Za-z_][A-Za-z0-9_]*$'
$TaskName = 'Moni Agent Update'

function Invoke-Native([string]$File, [string[]]$Arguments) {
    & $File @Arguments | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "$File $($Arguments -join ' ') failed with exit code $LASTEXITCODE" }
}

function Stop-Agent {
    $svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
    if ($svc -and $svc.Status -ne 'Stopped') {
        Stop-Service -Name $ServiceName -Force
        $svc.WaitForStatus('Stopped', [TimeSpan]::FromSeconds(30))
    }
    # "Stopped" comes before the process has exited and released its files (the PyInstaller starter waits for its
    # child); replacing _internal right away fails with "access denied".
    # Path is read anew on every access: a process that exits in between returns $null the second time, so read once.
    $deadline = (Get-Date).AddSeconds(30)
    while ($running = @(Get-Process -Name 'moni-agent' -ErrorAction SilentlyContinue |
            Where-Object { $exePath = $_.Path; $exePath -and $exePath.StartsWith($InstallDir, [StringComparison]::OrdinalIgnoreCase) })) {
        if ((Get-Date) -gt $deadline) { $running | Stop-Process -Force; Start-Sleep -Seconds 2; break }
        Start-Sleep -Milliseconds 500
    }
}

function Remove-FirewallRule {
    Get-NetFirewallRule -DisplayName $RuleName -ErrorAction SilentlyContinue | Remove-NetFirewallRule
}

if ($Uninstall) {
    Stop-Agent
    if (Get-Service -Name $ServiceName -ErrorAction SilentlyContinue) { Invoke-Native sc.exe @('delete', $ServiceName) }
    Remove-FirewallRule
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
    if (Test-Path $InstallDir) { Remove-Item -LiteralPath $InstallDir -Recurse -Force }
    Write-Host "Moni agent removed. The data in $DataDir (certificates, tokens, agent.env) was kept;"
    Write-Host 'delete it by hand if you do not want to install the agent again.'
    return
}

# --- Check the input before anything changes ---------------------------------------------------------------
$source = $PSScriptRoot
if (-not (Test-Path (Join-Path $source 'moni-agent.exe')) -or -not (Test-Path (Join-Path $source '_internal'))) {
    throw 'moni-agent.exe and _internal must be next to install.ps1 (unpack the whole release zip).'
}
if ($PublicUrl -and $PublicUrl -notmatch '^https://[^/\s]+(:\d+)?/?$') {
    throw 'PublicUrl must look like https://host:9810'
}
if (-not $PSBoundParameters.ContainsKey('AllowFrom')) {  # an update (also the automatic one) keeps the addresses
    $old = Get-NetFirewallRule -DisplayName $RuleName -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($old) { $AllowFrom = (@(($old | Get-NetFirewallAddressFilter).RemoteAddress) -join ',') }
}
$remote = @($AllowFrom -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ })
if ($remote.Count -eq 0) { throw 'AllowFrom must not be empty' }
$extra = [ordered]@{}
if ($EnvFile) {
    if (-not (Test-Path -LiteralPath $EnvFile -PathType Leaf)) { throw "EnvFile $EnvFile not found" }
    $n = 0
    foreach ($line in Get-Content -LiteralPath $EnvFile -Encoding UTF8) {
        $n++
        $line = $line.Trim()
        if (-not $line -or $line.StartsWith('#')) { continue }
        $key, $value = $line -split '=', 2
        if ($null -eq $value -or $key.Trim() -notmatch $KeyPattern) { throw "EnvFile line $n is not KEY=VALUE" }
        $extra[$key.Trim()] = $value.Trim()
    }
}

# Port: -Port if given, else MONI_PORT from -EnvFile, else the one already in agent.env (an update without -Port must
# not move an agent on another port back to 9810), else the default. Checked before the service is stopped.
if (-not $PSBoundParameters.ContainsKey('Port')) {
    $known = $null
    if ($extra.Contains('MONI_PORT')) { $known = $extra['MONI_PORT'] }
    else {
        $existing = Join-Path $DataDir 'agent.env'
        if (Test-Path -LiteralPath $existing) {
            foreach ($l in [IO.File]::ReadAllLines($existing)) {
                if ($l.TrimStart([char]0xFEFF) -match '^\s*MONI_PORT\s*=(.*)$') { $known = $Matches[1] }
            }
        }
    }
    if ($null -ne $known) {
        $known = $known.Trim()
        if ($known.Length -ge 2 -and $known[0] -eq $known[-1] -and '"', "'" -contains [string]$known[0]) {
            $known = $known.Substring(1, $known.Length - 2)  # like winagent.parse_env_file
        }
        $p = 0
        if (-not [int]::TryParse($known, [ref]$p) -or $p -lt 1 -or $p -gt 65535) { throw "MONI_PORT=$known is not a port" }
        $Port = $p
    }
}

# --- Program ---------------------------------------------------------------------------------------------------
Stop-Agent
New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
$internal = Join-Path $InstallDir '_internal'
if (Test-Path $internal) { Remove-Item -LiteralPath $internal -Recurse -Force }  # no files of the old version left
Copy-Item -LiteralPath (Join-Path $source 'moni-agent.exe') -Destination $InstallDir -Force
Copy-Item -LiteralPath (Join-Path $source '_internal') -Destination $InstallDir -Recurse -Force
foreach ($f in 'VERSION', 'update.ps1') {
    if (Test-Path -LiteralPath (Join-Path $source $f)) { Copy-Item -LiteralPath (Join-Path $source $f) -Destination $InstallDir -Force }
}

# --- Service with its own virtual account (no password, no rights beyond those of a normal user) ---------------
$binPath = "`"$Exe`""
if (-not (Get-Service -Name $ServiceName -ErrorAction SilentlyContinue)) {
    New-Service -Name $ServiceName -BinaryPathName $binPath -DisplayName 'Moni Agent' -StartupType Automatic `
        -Description 'Measures this Windows host and provides the data to the Moni manager through an encrypted API.' | Out-Null
}
Invoke-Native sc.exe @('config', $ServiceName, 'binPath=', $binPath, 'start=', 'auto', 'obj=', $Account)
Invoke-Native sc.exe @('sidtype', $ServiceName, 'unrestricted')
Invoke-Native sc.exe @('failure', $ServiceName, 'reset=', '86400', 'actions=', 'restart/5000/restart/5000/restart/60000')

# --- Data directory: SYSTEM and administrators full access, the service may change, nobody else reads -------------
New-Item -ItemType Directory -Force -Path $DataDir | Out-Null
Invoke-Native icacls.exe @($DataDir, '/inheritance:r', '/grant:r', '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F',
    "${Account}:(OI)(CI)M")
if (Get-ChildItem -LiteralPath $DataDir -Force) {  # files of an earlier installation take over the new rights
    Invoke-Native icacls.exe @((Join-Path $DataDir '*'), '/reset', '/T', '/C', '/Q')
}

# --- Folder for custom check scripts: only SYSTEM and administrators write, the service reads and runs -----------
$ChecksDir = Join-Path $env:ProgramData 'Moni\checks'
New-Item -ItemType Directory -Force -Path $ChecksDir | Out-Null
Invoke-Native icacls.exe @($ChecksDir, '/inheritance:r', '/grant:r', '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F',
    "${Account}:(OI)(CI)RX")

# --- agent.env: change only the given keys, keep everything else ------------------------------------------------
$envPath = Join-Path $DataDir 'agent.env'
$lines = New-Object System.Collections.Generic.List[string]
if (Test-Path -LiteralPath $envPath) {
    foreach ($l in [IO.File]::ReadAllLines($envPath)) { $lines.Add($l.TrimStart([char]0xFEFF)) }
} else {
    $lines.Add('# Settings of the Moni agent (KEY=VALUE). After a change: Restart-Service MoniAgent')
}
$set = [ordered]@{ 'MONI_PORT' = "$Port" }
if ($PublicUrl) { $set['MONI_PUBLIC_URL'] = $PublicUrl.TrimEnd('/') }
foreach ($k in $extra.Keys) { if ($k -ne 'MONI_PORT') { $set[$k] = $extra[$k] } }
foreach ($k in $set.Keys) {
    $i = -1
    for ($j = 0; $j -lt $lines.Count; $j++) { if ($lines[$j] -match "^\s*$([regex]::Escape($k))\s*=") { $i = $j } }
    if ($i -ge 0) { $lines[$i] = "$k=$($set[$k])" } else { $lines.Add("$k=$($set[$k])") }
}
[IO.File]::WriteAllLines($envPath, $lines, (New-Object System.Text.UTF8Encoding $false))

# --- Firewall: only the port, only for this program, only from the given addresses ---------------------------
Remove-FirewallRule
New-NetFirewallRule -DisplayName $RuleName -Direction Inbound -Action Allow -Protocol TCP -LocalPort $Port `
    -RemoteAddress $remote -Program $Exe -Profile Any | Out-Null

# --- Automatic update: task as SYSTEM, acts only with MONI_AUTO_UPDATE=1 and a request from the agent (update.ps1) -
$updater = Join-Path $InstallDir 'update.ps1'
if (Test-Path -LiteralPath $updater) {
    $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$updater`""
    $trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 15) `
        -RepetitionDuration (New-TimeSpan -Days 3650)
    $principal = New-ScheduledTaskPrincipal -UserId 'S-1-5-18' -LogonType ServiceAccount -RunLevel Highest
    $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew `
        -ExecutionTimeLimit (New-TimeSpan -Minutes 30)
    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings `
        -Description 'Installs a newer Moni agent when the manager runs one and MONI_AUTO_UPDATE=1 is set in agent.env.' `
        -Force | Out-Null
}

# --- Start and wait until the port answers ------------------------------------------------------------------------
Start-Service -Name $ServiceName
$deadline = (Get-Date).AddSeconds(60)
$up = $false
while (-not $up -and (Get-Date) -lt $deadline) {
    Start-Sleep -Seconds 1
    $tcp = New-Object System.Net.Sockets.TcpClient
    try { $tcp.Connect('127.0.0.1', $Port); $up = $true } catch { } finally { $tcp.Close() }
    if ((Get-Service -Name $ServiceName).Status -eq 'Stopped') { break }
}
if (-not $up) {
    $logFile = Join-Path $DataDir 'logs\agent.log'
    Write-Host "Service state: $((Get-Service -Name $ServiceName).Status)"
    if (Test-Path $logFile) { Write-Host 'Last lines of the log:'; Get-Content $logFile -Tail 20 | Write-Host }
    throw "The service does not answer on port $Port. Log: $logFile, Windows event log: Application"
}

Write-Host "Moni agent is running on port $Port (service $ServiceName)."
Write-Host 'Next step, the pairing code for the manager (contains a secret, pass it on only through a secure channel):'
Write-Host "  & `"$Exe`" pair code"
