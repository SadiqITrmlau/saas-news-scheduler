$ErrorActionPreference = 'Stop'
$taskName = 'SaaSNewsScheduler-' + $env:USERNAME
$task = Get-ScheduledTask -TaskName $taskName -ErrorAction Stop
if ($task.Description -ne 'Collect SaaS news and deliver the configured digest every two hours.') {
  throw "Task description does not match this project."
}
Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
Write-Output "Removed $taskName"
