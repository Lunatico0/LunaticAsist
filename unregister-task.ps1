# Borra la tarea "Lunatic-Arranque". El asistente se sigue pudiendo abrir a mano.
if (Get-ScheduledTask -TaskName "Lunatic-Arranque" -ErrorAction SilentlyContinue) {
  Unregister-ScheduledTask -TaskName "Lunatic-Arranque" -Confirm:$false
  Write-Output "OK: tarea 'Lunatic-Arranque' borrada."
} else {
  Write-Output "No habia ninguna tarea 'Lunatic-Arranque'."
}
