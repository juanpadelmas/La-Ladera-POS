@echo off
rem La Ladera POS v7.5.0 con boletas y ERP - doble clic para iniciar la caja.
rem Opciones: -SinImpresionDirecta  -NavegadorPredeterminado  -PerfilPrueba  -Config privado\config-prueba.json
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0servidor\iniciar-caja.ps1" %*
