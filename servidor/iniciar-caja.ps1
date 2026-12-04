# La Ladera POS v7.6.0 con boletas y ERP - iniciador para la caja Windows.
# Sirve el POS y la API fiscal en el mismo origen de loopback (http://localhost:PUERTO).
# Uso: iniciar-caja-windows.cmd [-Config privado\config.json] [-PerfilPrueba] [-SinImpresionDirecta] [-NavegadorPredeterminado]
# Por defecto abre Edge (o Chrome) con un perfil dedicado a la caja y --kiosk-printing:
# la cuenta y la boleta van directo a la impresora predeterminada, sin dialogo.
param(
  [string]$Config = "",
  [switch]$PerfilPrueba,
  [switch]$SinImpresionDirecta,
  [switch]$NavegadorPredeterminado
)
$ErrorActionPreference = "Stop"
$Raiz = Split-Path -Parent $PSScriptRoot
Set-Location $Raiz

function Fin([string]$mensaje, [int]$codigo = 1) {
  if ($mensaje) { Write-Host $mensaje }
  Read-Host "Presiona ENTER para cerrar" | Out-Null
  exit $codigo
}

# 1. Node.js 18 o superior: runtime\node.exe (portable, sin instalar) o el del sistema.
$node = Join-Path $Raiz "runtime\node.exe"
if (-not (Test-Path $node)) {
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if (-not $cmd) { Fin "Falta Node.js 18 o superior. Copia node.exe en la carpeta runtime\ o instala Node.js LTS." }
  $node = $cmd.Source
}
$version = (& $node -p "process.versions.node").Trim()
if ([version]$version -lt [version]"18.17.0") { Fin "Node.js $version es antiguo. Se requiere 18.17 o superior." }

# 2. Configuracion: por defecto en %LOCALAPPDATA%\LaLaderaPOS (se conserva al actualizar el
#    programa). Si no existe se crea con la emision APAGADA. Para activar: configurar-boletas.cmd
# (La ruta se calcula aqui y se entrega a Node como argumento: evita problemas de codificacion
#  con nombres de usuario con tildes.)
if ($Config) {
  if ([System.IO.Path]::IsPathRooted($Config)) { $rutaConfig = $Config } else { $rutaConfig = Join-Path $Raiz $Config }
} elseif (Test-Path (Join-Path $Raiz "privado\config.json")) {
  $rutaConfig = Join-Path $Raiz "privado\config.json"
} else {
  $rutaConfig = Join-Path $env:LOCALAPPDATA "LaLaderaPOS\config.json"
}
if (-not (Test-Path $rutaConfig)) { & $node (Join-Path $Raiz "servidor\servidor.mjs") --config "$rutaConfig" ruta-config | Out-Null }
if (-not (Test-Path $rutaConfig)) { Fin "No se pudo preparar la configuracion en $rutaConfig" }
Write-Host "Configuracion: $rutaConfig"
$cfg = Get-Content $rutaConfig -Raw -Encoding UTF8 | ConvertFrom-Json
$puerto = [int]$cfg.puerto
$origen = [string]$cfg.origenCaja
if ($cfg.emision.activa) { Write-Host "Boletas: ACTIVAS ($($cfg.ambiente), RUT $($cfg.emisor.rut), local $($cfg.emisor.local))" }
else { Write-Host "Boletas: APAGADAS. Para configurarlas y activarlas ejecuta configurar-boletas.cmd" }

# 3. No mostrar en silencio un POS anterior: el puerto debe estar libre.
$ocupado = $false
try { $c = New-Object Net.Sockets.TcpClient; $c.Connect("127.0.0.1", $puerto); $ocupado = $c.Connected; $c.Close() } catch { $ocupado = $false }
if ($ocupado) { Fin "ATENCION: el puerto $puerto ya esta en uso (otro POS o servidor). Cierralo antes de iniciar este." }

# 4. Navegador y perfil de la caja. El servidor los recibe para el boton del POS
#    "Abrir la caja con impresion directa".
$nav = $cfg.navegador
$directa = (-not $SinImpresionDirecta) -and (($null -eq $nav) -or ($nav.impresionDirecta -ne $false))
if ($PerfilPrueba) { $perfilRel = "datos\perfil-prueba" }
elseif ($nav -and $nav.perfil) { $perfilRel = [string]$nav.perfil }
else { $perfilRel = "datos\navegador-caja" }
$perfilRel = $perfilRel -replace '/', '\'
if ([System.IO.Path]::IsPathRooted($perfilRel)) { $perfil = $perfilRel } else { $perfil = Join-Path $Raiz $perfilRel }
$candidatos = @(
  "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
  "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
)
$navegador = $candidatos | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
if ($navegador) { $env:LADERA_NAVEGADOR = $navegador }
$env:LADERA_PERFIL_NAVEGADOR = $perfil

# 5. Servidor en esta misma ventana.
Write-Host "Iniciando La Ladera POS en $origen ..."
$proc = Start-Process -FilePath $node -ArgumentList @("servidor\servidor.mjs", "--config", "`"$rutaConfig`"") -NoNewWindow -PassThru
$listo = $false
for ($i = 0; $i -lt 50; $i++) {
  Start-Sleep -Milliseconds 200
  if ($proc.HasExited) { break }
  try { $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 -Uri "$origen/api/salud"; if ($r.StatusCode -eq 200) { $listo = $true; break } } catch { }
}
if (-not $listo) { Fin "No se pudo iniciar el servidor local. Revisa los mensajes anteriores." }

# 6. Ventana de la caja. /caja/abrir marca el navegador como la ventana de la caja (la que
#    imprime las comandas) y abre el POS.
$url = "$origen/la-ladera-pos-mvp.html"
if ($NavegadorPredeterminado -or -not $navegador) {
  if (-not $navegador) { Write-Host "No se encontro Edge ni Chrome: se abre el navegador predeterminado." }
  Write-Host "Navegador predeterminado: imprimir mostrara el dialogo de impresion."
  Start-Process "$origen/caja/abrir?impresion=dialogo"
} else {
  # Perfil dedicado de la caja. --kiosk-printing solo rige si este perfil no estaba abierto:
  # si quedo una ventana suya abierta sin impresion directa, se cierra y se abre de nuevo.
  if ($directa) {
    $exe = [System.IO.Path]::GetFileName($navegador)
    $abiertos = @(Get-CimInstance Win32_Process -Filter "Name='$exe'" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($perfil) })
    $principales = @($abiertos | Where-Object { -not $_.CommandLine.Contains("--type=") })
    if (@($principales | Where-Object { -not $_.CommandLine.Contains("--kiosk-printing") }).Count -gt 0) {
      Write-Host "La ventana de la caja estaba abierta sin impresion directa: se cierra y se abre de nuevo."
      foreach ($p in $abiertos) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
      Start-Sleep -Seconds 2
    }
  }
  $modoUrl = "dialogo"
  if ($directa) { $modoUrl = "directa" }
  $argumentos = @("--user-data-dir=`"$perfil`"", "--no-first-run", "--no-default-browser-check")
  if ($directa) { $argumentos += "--kiosk-printing" }
  $argumentos += "$origen/caja/abrir?impresion=$modoUrl"
  Start-Process -FilePath $navegador -ArgumentList $argumentos
  $modo = "dialogo de impresion"
  if ($directa) { $modo = "impresion directa a la impresora predeterminada" }
  Write-Host "Navegador de la caja: $navegador"
  Write-Host "Perfil: $perfil ($modo)"
}
Write-Host ""
Write-Host "POS:        $url"
Write-Host "Caja:       $origen/caja.html"
Write-Host "KDS Cocina: $origen/la-ladera-kds-mvp.html"
Write-Host "KDS Bar:    $origen/la-ladera-kds-bar.html"
Write-Host "Otros KDS:  se abren desde el menu del POS (Pantallas KDS)"
Write-Host ""
Write-Host "Manten esta ventana abierta durante el servicio. Ctrl+C detiene el servidor."
Wait-Process -Id $proc.Id
