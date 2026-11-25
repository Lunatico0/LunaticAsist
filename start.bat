@echo off
rem --- Lunatic: levanta el server oculto si no corre y abre el navegador.
rem     start.bat            abre el asistente
rem     start.bat --morning  arranque automatico: si esta apagado, de vacaciones
rem                          o no es dia habil, sale sin hacer nada ---
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   Node.js no esta instalado ^(o no esta en el PATH^).
  echo   Instalalo una vez desde:  https://nodejs.org   ^(version LTS^)
  echo.
  if /i not "%~1"=="--morning" pause
  exit /b 1
)

node launcher.mjs %*
