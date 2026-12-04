#!/bin/bash
# Asistente de boletas (macOS): RUT, local, cuenta de eFactura, prueba de conexión y activación.
# La configuración queda en ~/Library/Application Support/LaLaderaPOS y se conserva al actualizar.
cd "$(dirname "$0")" || exit 1
node servidor/servidor.mjs configurar
read -r -p "Presiona ENTER para cerrar..."
