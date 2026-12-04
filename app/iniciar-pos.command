#!/bin/bash
# La Ladera POS v7.4.3 · servidor local para POS y KDS
cd "$(dirname "$0")" || exit 1
PORT=8765
if ! command -v python3 >/dev/null 2>&1; then
  echo "Necesitas Python 3 para iniciar el sistema."; read -r; exit 1
fi
# Si el puerto ya está ocupado, no mostrar en silencio una versión anterior.
if curl --silent --fail "http://127.0.0.1:${PORT}/la-ladera-pos-mvp.html" >/dev/null 2>&1; then
  echo "ATENCIÓN: ya hay un POS abierto en el puerto ${PORT}."
  echo "Cierra la Terminal del POS anterior y vuelve a ejecutar este iniciador."
  read -r -p "Presiona ENTER para salir..."
  exit 1
fi
python3 -m http.server "$PORT" --bind 127.0.0.1 >/dev/null 2>&1 &
SERVER_PID=$!
trap 'kill "$SERVER_PID" 2>/dev/null || true' EXIT
for _ in 1 2 3 4 5 6 7 8 9 10; do
  if curl --silent --fail "http://127.0.0.1:${PORT}/la-ladera-pos-mvp.html" >/dev/null 2>&1; then break; fi
  sleep 0.3
done
if ! curl --silent --fail "http://127.0.0.1:${PORT}/la-ladera-pos-mvp.html" >/dev/null 2>&1; then
  echo "No se pudo iniciar el servidor local en el puerto ${PORT}."
  read -r -p "Presiona ENTER para salir..."
  exit 1
fi
URL="http://localhost:${PORT}/la-ladera-pos-mvp.html"
echo "POS: $URL"
echo "KDS Cocina: http://localhost:${PORT}/la-ladera-kds-mvp.html"
echo "KDS Bar: http://localhost:${PORT}/la-ladera-kds-bar.html"
echo "Otros KDS (p. ej. Pizzería): desde el menú del POS → Pantallas KDS"
echo "Caja: http://localhost:${PORT}/caja.html"
open "$URL"
echo "Mantén esta Terminal abierta durante el servicio."
read -r -p "Presiona ENTER para detener el servidor (si se inició aquí)..."
