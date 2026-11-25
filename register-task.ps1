# Registra la tarea de usuario "Lunatic-Arranque" (no necesita admin).
# - Al iniciar sesion y a las 08:00 de lunes a viernes.
# - Corre start.bat --morning (via abrir-oculto.vbs, sin ventanas): si el asistente
#   esta apagado, de vacaciones o no es dia habil, no hace nada.
# - StartWhenAvailable: si la PC estaba apagada a las 8:00, corre apenas prende.
$dir = $PSScriptRoot
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$action = New-ScheduledTaskAction -Execute "wscript.exe" -Argument "`"$dir\abrir-oculto.vbs`" --morning" -WorkingDirectory $dir
$tWeek = New-ScheduledTaskTrigger -Weekly -DaysOfWeek Monday,Tuesday,Wednesday,Thursday,Friday -At 8:00am
$tLogon = New-ScheduledTaskTrigger -AtLogOn -User $user
$tLogon.Delay = "PT30S"
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 5) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName "Lunatic-Arranque" -Action $action -Trigger $tWeek, $tLogon -Principal $principal -Settings $settings -Description "Abre Lunatic al iniciar sesion y a las 8:00 de lunes a viernes (si esta activo, no esta de vacaciones y es dia habil)." -Force | Out-Null
Write-Output "OK: tarea 'Lunatic-Arranque' registrada para $user."
