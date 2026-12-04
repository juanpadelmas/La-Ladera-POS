@echo off
rem Activa, apaga o muestra la emision de boletas de esta caja (sin secretos en pantalla).
rem   caja-emision.cmd estado
rem   caja-emision.cmd activar --confirmar
rem   caja-emision.cmd desactivar
rem Opcional: --config privado\otra.json
set "NODE=%~dp0runtime\node.exe"
if not exist "%NODE%" set "NODE=node"
pushd "%~dp0"
"%NODE%" servidor\servidor.mjs %*
popd
pause
