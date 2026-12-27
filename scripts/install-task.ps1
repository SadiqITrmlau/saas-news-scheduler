$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$node = (Get-Command node -ErrorAction Stop).Source
$taskName = 'SaaSNewsScheduler-' + $env:USERNAME
if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) {
  throw "Task $taskName already exists. Review it before replacing it."
}
$next = [DateTimeOffset]::FromUnixTimeSeconds(([math]::Floor([DateTimeOffset]::UtcNow.ToUnixTimeSeconds()/7200)+1)*7200).LocalDateTime
$action = New-ScheduledTaskAction -Execute $node -Argument '--env-file-if-exists=.env --import tsx src/tick.ts' -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -Once -At $next -RepetitionInterval (New-TimeSpan -Hours 2)
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 1)
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description 'Collect SaaS news and deliver the configured digest every two hours.'
Write-Output "Registered $taskName. Next run: $next"
