@echo off
rem --- Crea los accesos directos del Escritorio, con su icono:
rem       "Lunatic"               abre el asistente.
rem       "Lunatic (trabajo hoy)" marca hoy como dia de trabajo (gana sobre
rem                                 vacaciones y dia no habil hasta las 00:00) y abre.
rem     Se corre UNA vez por maquina. Toma la ruta real de esta carpeta. ---
setlocal
set "NAME=Lunatic"
set "NAME2=Lunatic (trabajo hoy)"
set "DIR=%~dp0"
set "DIR=%DIR:~0,-1%"

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$d=[Environment]::GetFolderPath('Desktop');" ^
  "$s=(New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $d '%NAME%.lnk'));" ^
  "$s.TargetPath=(Join-Path $env:WINDIR 'System32\wscript.exe');" ^
  "$s.Arguments=('\"' + (Join-Path '%DIR%' 'abrir-oculto.vbs') + '\"');" ^
  "$s.WorkingDirectory='%DIR%';" ^
  "$s.IconLocation=((Join-Path '%DIR%' 'asistente.ico') + ',0');" ^
  "$s.Description='Lunatic: plan del dia, calendario, chat y agentes';" ^
  "$s.Save()"

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$d=[Environment]::GetFolderPath('Desktop');" ^
  "$s=(New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $d '%NAME2%.lnk'));" ^
  "$s.TargetPath=(Join-Path $env:WINDIR 'System32\wscript.exe');" ^
  "$s.Arguments=('\"' + (Join-Path '%DIR%' 'abrir-oculto.vbs') + '\" --work-today');" ^
  "$s.WorkingDirectory='%DIR%';" ^
  "$s.IconLocation=((Join-Path '%DIR%' 'asistente.ico') + ',0');" ^
  "$s.Description='Lunatic: hoy trabajo (dia no habil o vacaciones), abre como un dia normal';" ^
  "$s.Save()"

echo.
echo   Listo. Cree los accesos directos "%NAME%" y "%NAME2%" en tu Escritorio.
echo.
if /i not "%~1"=="--quiet" pause
endlocal
