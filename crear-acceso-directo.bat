@echo off
rem --- Crea el acceso directo "Lunatic" del Escritorio, con su icono. Abre el asistente.
rem     Un dia no habil o de vacaciones se prende desde la app con el boton "Trabajo hoy"
rem     (o con abrir-oculto.vbs --work-today). Borra el viejo "Lunatic (trabajo hoy)" si esta.
rem     Se corre UNA vez por maquina. Toma la ruta real de esta carpeta. ---
setlocal
set "NAME=Lunatic"
set "OLD=Lunatic (trabajo hoy)"
set "DIR=%~dp0"
set "DIR=%DIR:~0,-1%"

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$d=[Environment]::GetFolderPath('Desktop');" ^
  "$old=(Join-Path $d '%OLD%.lnk'); if (Test-Path -LiteralPath $old) { Remove-Item -LiteralPath $old };" ^
  "$s=(New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $d '%NAME%.lnk'));" ^
  "$s.TargetPath=(Join-Path $env:WINDIR 'System32\wscript.exe');" ^
  "$s.Arguments=('\"' + (Join-Path '%DIR%' 'abrir-oculto.vbs') + '\"');" ^
  "$s.WorkingDirectory='%DIR%';" ^
  "$s.IconLocation=((Join-Path '%DIR%' 'lunatic-escritorio.ico') + ',0');" ^
  "$s.Description='Lunatic: plan del dia, calendario, chat y agentes';" ^
  "$s.Save()"

echo.
echo   Listo. Cree el acceso directo "%NAME%" en tu Escritorio.
echo.
if /i not "%~1"=="--quiet" pause
endlocal
