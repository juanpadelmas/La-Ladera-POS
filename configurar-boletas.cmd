@echo off
rem Asistente de boletas: RUT, local, cuenta de eFactura, prueba de conexion y activacion.
rem La configuracion se guarda en %LOCALAPPDATA%\LaLaderaPOS y se conserva al actualizar el programa.
set "NODE=%~dp0runtime\node.exe"
if not exist "%NODE%" set "NODE=node"
pushd "%~dp0"
"%NODE%" servidor\servidor.mjs configurar
popd
echo.
pause
