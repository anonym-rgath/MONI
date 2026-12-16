<#
.SYNOPSIS
    CI only: installs the built zip as a service on the Windows runner and checks it end to end.
    Expects dist\moni-agent-windows-amd64-<VERSION>.zip from build.ps1 and python on the PATH.
#>
$ErrorActionPreference = 'Stop'
$base = 'https://127.0.0.1:9810'
$exe = Join-Path $env:ProgramFiles 'Moni Agent\moni-agent.exe'
$log = Join-Path $env:ProgramData 'Moni\agent\logs\agent.log'

function Assert([bool]$ok, [string]$what) {
    if (-not $ok) {
        if (Test-Path $log) { Get-Content $log -Tail 50 }
        throw "FAIL: $what"
    }
    Write-Host "OK $what"
}

function Wait-Health {
    for ($i = 0; $i -lt 60; $i++) {
        $body = curl.exe -fsSk "$base/api/v1/health" 2>$null
        if ($LASTEXITCODE -eq 0 -and $body -match '"ok"') { return $true }
        Start-Sleep -Seconds 1
    }
    return $false
}

# Checksum file as published
$zip = Get-ChildItem dist\moni-agent-windows-amd64-*.zip | Select-Object -First 1
$expected = (Get-Content "$($zip.FullName).sha256").Split(' ')[0]
Assert ($expected -eq (Get-FileHash $zip.FullName -Algorithm SHA256).Hash.ToLower()) 'checksum matches the zip'
$unpacked = Join-Path $env:RUNNER_TEMP 'moni-agent'
Expand-Archive $zip.FullName -DestinationPath $unpacked -Force

# Installation; an extra variable through -EnvFile, as the manager's install script does
$envFile = Join-Path $env:RUNNER_TEMP 'extra.env'
Set-Content -Path $envFile -Value @('MONI_COLLECT_INTERVAL=5', 'MONI_PORT="9810"', 'MONI_CHECKS_TIMEOUT=30') -Encoding UTF8
try {
    & (Join-Path $unpacked 'install.ps1') -AllowFrom 127.0.0.1 -PublicUrl 'https://127.0.0.1:9810' -EnvFile $envFile
} catch {
    Write-Host '--- Application event log (newest 15 errors and warnings) ---'
    Get-WinEvent -FilterHashtable @{ LogName = 'Application'; Level = 1, 2, 3; StartTime = (Get-Date).AddMinutes(-10) } -MaxEvents 15 -ErrorAction SilentlyContinue |
        Format-List TimeCreated, ProviderName, Message | Out-String -Width 300 | Write-Host
    Write-Host '--- System event log (service control manager) ---'
    Get-WinEvent -FilterHashtable @{ LogName = 'System'; ProviderName = 'Service Control Manager'; StartTime = (Get-Date).AddMinutes(-10) } -MaxEvents 10 -ErrorAction SilentlyContinue |
        Format-List TimeCreated, Message | Out-String -Width 300 | Write-Host
    Write-Host '--- moni-agent.exe run in the console for 15 s ---'
    Stop-Service MoniAgent -ErrorAction SilentlyContinue
    $p = Start-Process -FilePath $exe -ArgumentList 'run' -NoNewWindow -PassThru -RedirectStandardError (Join-Path $env:RUNNER_TEMP 'run.err')
    Start-Sleep -Seconds 15
    if (-not $p.HasExited) { Stop-Process $p -Force }
    Get-Content (Join-Path $env:RUNNER_TEMP 'run.err') -Tail 40 | Write-Host
    throw
}
Assert ((Get-Service MoniAgent).Status -eq 'Running') 'service is running'
Assert ((Get-CimInstance Win32_Service -Filter "Name='MoniAgent'").StartName -eq 'NT SERVICE\MoniAgent') 'service runs under its virtual account'
Assert ($null -ne (Get-NetFirewallRule -DisplayName 'Moni Agent' -ErrorAction SilentlyContinue)) 'firewall rule exists'
$acl = (Get-Acl (Join-Path $env:ProgramData 'Moni\agent')).Access | ForEach-Object { $_.IdentityReference.Value }
Assert (-not ($acl -match 'Users$|Everyone')) 'data directory is not readable for users'
$checksDir = Join-Path $env:ProgramData 'Moni\checks'
$acl = (Get-Acl $checksDir).Access | Where-Object { $_.FileSystemRights -match 'Write|Modify|FullControl' } | ForEach-Object { $_.IdentityReference.Value }
Assert (-not ($acl -match 'Users$|Everyone|MoniAgent')) 'only administrators may change check scripts'
Set-Content -LiteralPath (Join-Path $checksDir 'ci.ps1') -Value "Write-Output 'CI check|x=1'; exit 1" -Encoding ASCII
Restart-Service MoniAgent  # the scripts run at the start and every MONI_CHECKS_INTERVAL
Assert (Wait-Health) 'health answers over HTTPS'
Assert ((curl.exe -sk -o NUL -w '%{http_code}' "$base/api/v1/snapshot") -eq '401') 'snapshot needs a token'

# CLI in the administrator console, same data directory as the service
$token = (& $exe token create --name ci | Select-Object -Last 1).Trim()
Assert ($token.Length -gt 20) 'token create works'
Start-Sleep -Seconds 12  # two measurements at 5 s interval
curl.exe -fsSk -H "Authorization: Bearer $token" -o snap.json "$base/api/v1/snapshot"
Assert ($LASTEXITCODE -eq 0) 'snapshot with token'
python -c @'
import json
s = json.load(open("snap.json"))
h = s["host"]
assert h["os"]["family"] == "windows" and h["os"]["name"], h["os"]
assert h["cpu"]["available"] and h["memory"]["available"], s["warnings"]
assert any(f["mountpoint"].upper().startswith("C:") for f in h["filesystems"]), h["filesystems"]
assert h["network"] and h["tcp"] and h["process_count"] > 10 and h["uptime_seconds"] > 0, h
assert s["docker"] is None and s["containers"] == [], s["docker"]
assert s["warnings"] == [], s["warnings"]
print("OK", h["os"]["name"], len(h["filesystems"]), "drives,", len(h["network"]), "adapters")
'@
Assert ($LASTEXITCODE -eq 0) 'snapshot content'
# The first run of a PowerShell script under a new service account can take a while: wait up to 60 s
$scriptOk = $false
foreach ($i in 1..12) {
    curl.exe -fsSk -H "Authorization: Bearer $token" -o snap.json "$base/api/v1/snapshot"
    python -c "import json,sys; c=json.load(open('snap.json'))['host']['script_checks']; print(c); sys.exit(0 if [(x['name'], x['status'], x['text']) for x in c] == [('ci', 'warning', 'CI check')] else 1)"
    if ($LASTEXITCODE -eq 0) { $scriptOk = $true; break }
    Start-Sleep -Seconds 5
}
Assert $scriptOk 'check script result in the snapshot'
curl.exe -fsSk -H "Authorization: Bearer $token" -o metrics.txt "$base/metrics"
Assert ((Select-String -Path metrics.txt -Pattern '^moni_host_memory_usage_percent ' -Quiet)) 'metrics'
Assert (-not (Select-String -Path metrics.txt -Pattern '^moni_docker_up' -Quiet)) 'no Docker metric with Docker off'
$code = (& $exe pair code | Select-Object -Last 1)
Assert ($code -match '^moni-pair-v1:.+:https://127\.0\.0\.1:9810$') 'pair code with the public URL'
Assert (-not (Select-String -Path $log -SimpleMatch $token -Quiet)) 'token not in the log'

# Automatic update: the task exists; update.ps1 installs from the local dist folder instead of GitHub
Assert ($null -ne (Get-ScheduledTask -TaskName 'Moni Agent Update' -ErrorAction SilentlyContinue)) 'update task exists'
Disable-ScheduledTask -TaskName 'Moni Agent Update' | Out-Null  # runs below are by hand; the task would take the requests
$programDir = Join-Path $env:ProgramFiles 'Moni Agent'
$installed = (Get-Content (Join-Path $programDir 'VERSION') -Raw).Trim()
$updateDir = Join-Path $env:ProgramData 'Moni\agent\update'
$requestFile = Join-Path $updateDir 'request.json'
$resultFile = Join-Path $env:ProgramData 'Moni\update-status\result.json'
$dist = (Resolve-Path dist).Path
function Invoke-Update([string]$Version) {
    New-Item -ItemType Directory -Force $updateDir | Out-Null
    Set-Content -LiteralPath $requestFile -Value "{`"version`": `"$Version`"}" -Encoding ASCII
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $programDir 'update.ps1') -Source $dist
}
Invoke-Update $installed
Assert (-not (Test-Path $requestFile) -and -not (Test-Path $resultFile)) 'update request ignored without MONI_AUTO_UPDATE'
Add-Content -LiteralPath (Join-Path $env:ProgramData 'Moni\agent\agent.env') -Value 'MONI_AUTO_UPDATE=1'
Invoke-Update '0.0.1'
$res = Get-Content $resultFile -Raw | ConvertFrom-Json
Assert ($res.ok -and $res.message -match 'Nothing to do') 'an older version is never installed'
Set-Content -LiteralPath (Join-Path $programDir 'VERSION') -Value '0.0.1'  # pretend an old installation
Invoke-Update $installed
$res = Get-Content $resultFile -Raw | ConvertFrom-Json
Assert ($res.ok -and $res.version -eq $installed) "automatic update installs $installed ($($res.message))"
Assert ((Get-Content (Join-Path $programDir 'VERSION') -Raw).Trim() -eq $installed) 'VERSION after the update'
Assert (Wait-Health) 'agent answers after the automatic update'
Assert ((Get-NetFirewallRule -DisplayName 'Moni Agent' | Get-NetFirewallAddressFilter).RemoteAddress -contains '127.0.0.1') 'update keeps the firewall addresses'

# Stop, update in place, removal
Restart-Service MoniAgent
Assert (Wait-Health) 'restart'
& (Join-Path $unpacked 'install.ps1') -AllowFrom 127.0.0.1 -Port 9811
$base = 'https://127.0.0.1:9811'
Assert (Wait-Health) 'update with -Port moves the agent'
& (Join-Path $unpacked 'install.ps1') -AllowFrom 127.0.0.1
Assert (Wait-Health) 'update without -Port keeps the port'
Assert ((Get-NetFirewallRule -DisplayName 'Moni Agent' | Get-NetFirewallPortFilter).LocalPort -eq '9811') 'firewall rule keeps the port'
Assert ((Get-Content (Join-Path $env:ProgramData 'Moni\agent\agent.env')) -contains 'MONI_COLLECT_INTERVAL=5') 'update keeps agent.env'
$after = (& $exe pair code | Select-Object -Last 1)
Assert ($after -eq $code) 'update keeps the pairing state'
& (Join-Path $unpacked 'install.ps1') -Uninstall
Assert ($null -eq (Get-Service MoniAgent -ErrorAction SilentlyContinue)) 'service removed'
Assert ($null -eq (Get-NetFirewallRule -DisplayName 'Moni Agent' -ErrorAction SilentlyContinue)) 'firewall rule removed'
Assert (-not (Test-Path $exe)) 'program removed'
Assert ($null -eq (Get-ScheduledTask -TaskName 'Moni Agent Update' -ErrorAction SilentlyContinue)) 'update task removed'
