@echo off
rem Permite (o apaga) que telefonos y tablets de la red WiFi usen el POS. Luego reinicia el POS.
set "NODE=%~dp0runtime\node.exe"
if not exist "%NODE%" set "NODE=node"
pushd "%~dp0"
"%NODE%" servidor\servidor.mjs red
popd
echo.
pause
