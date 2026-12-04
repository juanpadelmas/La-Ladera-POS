#!/bin/bash
# Permite (o apaga) que teléfonos y tablets de la red WiFi usen el POS. Luego reinicia el POS.
cd "$(dirname "$0")" || exit 1
node servidor/servidor.mjs red
read -r -p "Presiona ENTER para cerrar..."
