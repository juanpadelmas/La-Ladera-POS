#!/bin/bash
# La Ladera POS v7.5.0 con boletas y ERP · iniciador para macOS (pruebas). Requiere Node.js 18+.
# Uso: ./iniciar-caja-mac.command [privado/config-prueba.json] [--impresion-directa]
#   --impresion-directa abre Chrome con un perfil propio y --kiosk-printing: imprime en la
#   impresora predeterminada del Mac sin mostrar el diálogo.
cd "$(dirname "$0")" || exit 1
CONFIG=""; DIRECTA=0
for a in "$@"; do case "$a" in --impresion-directa) DIRECTA=1 ;; *) CONFIG="$a" ;; esac; done
if ! command -v node >/dev/null 2>&1; then echo "Necesitas Node.js 18 o superior."; read -r; exit 1; fi
# Sin argumento: configuración persistente (~/Library/Application Support/LaLaderaPOS). Se crea apagada.
if [ -z "$CONFIG" ]; then CONFIG=$(node servidor/servidor.mjs ruta-config); else CONFIG=$(node servidor/servidor.mjs --config "$CONFIG" ruta-config); fi
echo "Configuración: $CONFIG"
PUERTO=$(node -p "require(process.argv[1]).puerto" "$CONFIG")
ORIGEN=$(node -p "require(process.argv[1]).origenCaja" "$CONFIG")
node -p "const c=require(process.argv[1]);c.emision.activa?'Boletas: ACTIVAS ('+c.ambiente+', RUT '+c.emisor.rut+')':'Boletas: APAGADAS. Para activarlas: ./configurar-boletas.command'" "$CONFIG"
if curl --silent --max-time 1 "http://127.0.0.1:${PUERTO}/" >/dev/null 2>&1; then
  echo "ATENCIÓN: el puerto ${PUERTO} ya está en uso. Cierra el POS anterior."; read -r -p "ENTER para salir..."; exit 1
fi
# Perfil del botón del POS «Abrir la caja con impresión directa» (el mismo que abre --impresion-directa).
export LADERA_PERFIL_NAVEGADOR="$PWD/datos/navegador-prueba-mac"
node servidor/servidor.mjs --config "$CONFIG" &
PID=$!
trap 'kill "$PID" 2>/dev/null || true' EXIT
for _ in $(seq 1 30); do curl --silent --fail "$ORIGEN/api/salud" >/dev/null 2>&1 && break; sleep 0.2; done
URL="$ORIGEN/la-ladera-pos-mvp.html"
echo "POS: $URL"
if [ "$DIRECTA" = 1 ] && [ -d "/Applications/Google Chrome.app" ]; then
  open -na "Google Chrome" --args --user-data-dir="$PWD/datos/navegador-prueba-mac" --kiosk-printing --no-first-run --no-default-browser-check "$ORIGEN/caja/abrir?impresion=directa"
  echo "Chrome con perfil propio e impresión directa (datos/navegador-prueba-mac)."
else
  open "$ORIGEN/caja/abrir?impresion=dialogo"
fi
read -r -p "Presiona ENTER para detener el servidor..."
