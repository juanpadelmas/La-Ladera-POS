# Piloto de boletas 39 en la caja Windows

Este documento prepara un piloto futuro. Esta entrega no activó la emisión en la caja, no usó Production y no tocó la instalación en uso.

## Condiciones previas

- [ ] I2D corrigió el certificado de firma y se verificó en el ambiente de pruebas una boleta 39 **firmada**, con folio, timbre y PDF continuo (ver [PREGUNTAS-I2D.md](PREGUNTAS-I2D.md), puntos 1–3).
- [ ] Se decidió el modelo de emisión declarado ante el SII para débito y crédito. Si el voucher vale como boleta, esos medios se agregan a `mediosOtroCanal`.
- [ ] Se fijó el **momento de traspaso** desde el canal tributario que opera hoy. Antes de ese instante documenta el canal actual. Desde ese instante documenta este POS. Ningún cobro se documenta en ambos.
- [ ] La JP80H UB imprime la [muestra de 80 mm](muestra-boleta-80mm.pdf) correctamente (paso 4).

## 1. Traslado de los datos al servidor de la caja

En v7.4.3 los datos del POS (mesas, cobros, comandas y caja) viven en la IndexedDB del navegador que se usa. Con esta versión viven en el **servidor de la caja** (`%LOCALAPPDATA%\LaLaderaPOS\datos\servicio`, con un respaldo diario). Así los ven en vivo la caja, los teléfonos y los KDS. Se trasladan **una vez**:

1. En el POS actual, descarga «Guardar respaldo completo» al cierre de un turno, sin mesas abiertas.
2. Con el iniciador nuevo, usa «Restaurar respaldo» con ese archivo. Comprueba mesas cerradas, carta y caja. Si el navegador que abre el iniciador ya tenía datos propios, el POS ofrece subirlos al servidor: elige una sola de las dos vías.
3. Desde ese momento opera **sólo** con `iniciar-caja-windows.cmd`. No vuelvas a abrir el POS anterior: serían dos bases distintas.

Para imprimir sin diálogo, el iniciador abre Edge (o Chrome) con un **perfil dedicado a la caja** (`%LOCALAPPDATA%\LaLaderaPOS\navegador-caja`) y `--kiosk-printing`. Ese perfil ya no guarda los datos del POS; sólo define cómo se imprime.
4. La configuración (`%LOCALAPPDATA%\LaLaderaPOS\config.json`) usa el origen `http://localhost:8765`. El servidor sólo acepta operaciones fiscales desde ese origen.

Configuración, credenciales, libro de boletas, PDF y perfil del navegador quedan en `%LOCALAPPDATA%\LaLaderaPOS`, fuera de la carpeta del programa. Instalar una versión nueva en otra carpeta conserva todo.

Para conservar el perfil de siempre (con diálogo de impresión), usa `iniciar-caja-windows.cmd -NavegadorPredeterminado`.

## 2. Instalación lado a lado (emisión apagada)

1. En el POS actual, descarga «Guardar respaldo completo» y «Exportar reporte». Guárdalos en un lugar privado.
2. Cierra las pestañas del POS, Cocina, Bar y Caja. Cierra también la ventana del servidor anterior: el puerto 8765 debe quedar libre.
3. Extrae la carpeta de esta entrega junto a la anterior, sin sobrescribirla. Incluye Node.js (`runtime\node.exe`).
4. Ejecuta `iniciar-caja-windows.cmd`. La primera vez crea `%LOCALAPPDATA%\LaLaderaPOS\config.json` con la **emisión apagada**. El POS se abre en Edge con el perfil de la caja y la impresión directa. Traslada los datos como indica el punto 1.
5. Abre el **turno del día** en ☰ → «Cajas y turnos» y luego una caja: sin turno el POS no abre mesas ni comanda, y sin caja no cobra. Una caja que quedó abierta con la versión anterior pasa al primer turno que abras. Al terminar, cierra la caja y luego el turno: el **PDF de cierre** aparece en pantalla y queda guardado en `%LOCALAPPDATA%\LaLaderaPOS\datos\cierres`.
6. Comprueba que aparecen las mesas, la carta y la caja de siempre. Con la emisión apagada no se muestra ninguna sección de boletas y el POS guarda los cobros igual que v7.4.3. Opera así hasta confirmar que todo coincide.

## 3. Cuenta de eFactura (asistente)

Ejecuta `configurar-boletas.cmd`. El asistente pregunta:

- el ambiente: 1 = eFactura pruebas;
- el RUT de la empresa y el código del local (por ejemplo `concon`);
- el nombre de la caja;
- el usuario y la contraseña de eFactura. La contraseña se muestra con asteriscos.

Guarda la contraseña en `%LOCALAPPDATA%\LaLaderaPOS\credenciales.json`, aparte de la configuración. Luego **prueba el inicio de sesión** con eFactura; esa prueba no emite. Si falla, la emisión sigue apagada. `produccion` está disponible desde v7.5.1; para pasar a real, seguir ACTUALIZAR-A-v7.5.1-PRODUCCION.txt.

`caja-emision.cmd estado` muestra la configuración sin secretos. Para excluir medios documentados por el voucher, agrega `mediosOtroCanal` en `config.json`.

## 4. Impresora JP80H UB (80 mm, USB)

1. En Windows, en las preferencias de la cola de la JP80H, elige el rollo de 80 mm y el corte automático al terminar (I2D indica que sus clientes configuran el corte cuando no llega más información). Márcala como **impresora predeterminada**: la impresión directa usa esa impresora.
2. Configura una vez la impresión del perfil de la caja: inicia con `iniciar-caja-windows.cmd -SinImpresionDirecta`, abre `docs\muestra-boleta-80mm.pdf` en esa ventana e imprime hacia la JP80H, sin márgenes y a escala 100 %. Edge recuerda esa elección. Cierra todas sus ventanas y vuelve a iniciar sin la opción. En el papel deben leerse los acentos, la línea de 42 caracteres y la última línea. La regla debe medir **50 mm** entre las marcas.
3. El PDF continuo de eFactura mide 80 × 2000 mm. El POS imprime una copia ajustada al contenido (unos 14 cm en el borrador de prueba). Con la primera boleta firmada, comprueba que:
   - sale una sola copia,
   - el folio, el detalle y el timbre se leen completos,
   - el corte no alimenta papel en blanco.

   Si no imprime, usa «abre el PDF del folio» desde el aviso de impresión.
4. La impresión directa (`--kiosk-printing`) sólo rige si el perfil de la caja no estaba abierto al iniciar. El iniciador cierra y vuelve a abrir una ventana de la caja que quedó abierta sin impresión directa. Abre siempre el POS con el iniciador: en otro navegador o perfil aparece el aviso «Esta ventana no es la de la caja» (imprime con diálogo y no imprime comandas) con el botón «Abrir la caja con impresión directa». Si en la ventana de la caja imprimir igual pide confirmar, el POS avisa «La impresión pidió confirmación»: cierra todas las ventanas de Edge de la caja (también en el Administrador de tareas) y vuelve a ejecutar el iniciador.
   - **Papel en blanco al final.** El POS deja 1 mm (comanda y precuenta) o 2 mm (boleta) bajo la última línea. El resto lo agrega la impresora al avanzar hasta la cuchilla: en Windows → Impresoras → JP80H → Preferencias de impresión, revisa el avance antes del corte («Feed before cut», «Paper feed», «Cut position» o «Bottom margin», según el controlador) y el tamaño de papel (rollo de 80 mm, no una hoja fija). Una parte (la distancia del cabezal a la cuchilla, ~1–1,5 cm) no se puede quitar.
   - **Bordes.** Comanda y precuenta dejan 7 mm por lado; la boleta se centra. Si aún se corta un borde, revisa que el ancho de papel del controlador sea 80 mm (no 58 mm) y la escala 100 %.
5. Enviar a la impresora **no** confirma la salida del papel. El aviso permite «✓ Salió bien» o «Reimprimir», que vuelve a enviar **el mismo folio**.

## 5. Activación controlada

1. Elige un momento sin mesas abiertas, o con mesas cuyos abonos anteriores ya estén documentados por el canal actual.
2. En el asistente (`configurar-boletas.cmd`) responde **s** a «¿Activar la emisión de boletas ahora en este equipo?». También sirve `caja-emision.cmd activar --confirmar`. La activación queda ligada a este equipo (`equipo`) y vale **desde ese instante** (`activadaDesde`). No se emiten cobros anteriores, ni cobros con más de `ventanaHoras` (6 h), ni cobros restaurados de días operados.
3. Reinicia `iniciar-caja-windows.cmd`. La franja debe decir «Boletas 39 activas · eFactura pruebas · RUT … · local … · CAJA-1».
4. Haz estas ventas controladas y revisa cada una en el portal de eFactura (ID, folio, monto y fecha). Registrar el cobro no emite: la boleta sale al pulsar **«🧾 Emitir e imprimir boleta»** en la cuenta.
   - dos cobros por productos con medios distintos (una boleta por cobro);
   - abono por monto libre con propina, con la mesa abierta: sin boleta; luego otro cobro que salda la cuenta, que debe emitir **una** boleta por el total de los abonos;
   - división en partes iguales: una boleta al pagar la última parte;
   - un cobro marcado «El cliente pide factura 33»: sin boleta.
5. En «▧ Boletas» revisa estados e incidencias, reimprime un folio y exporta «Boletas (CSV)».

## 6. Operación diaria y recuperación

- **Incidencias.** Una creación o firma incierta nunca se repite sola. En «▧ Boletas»:
  - creación incierta: busca en el portal el documento con «Ref. POS …» o con fecha y monto. Usa «Usar ese ID» o, tras revisar, «Confirmo que no existe: crear»;
  - firma incierta o fallida: «Verificar firma en eFactura y continuar». Lee el XML y firma el mismo ID sólo si no tiene folio;
  - PDF pendiente: «Recuperar PDF del folio».
- **Reversas.** «Anular venta y registrar reversa» no genera notas de crédito. Los documentos quedan marcados «requiere conciliación tributaria» para resolverlos con el canal de NC.
- **Respaldos.** «Guardar respaldo completo» incluye las intenciones fiscales de cada pago y nada de credenciales ni tokens. Respalda además `datos\` (libro, auditoría y PDF), que es el registro tributario local. Mantenlo privado.
- **Pausar.** Ejecuta `caja-emision.cmd desactivar` y reinicia.
- **Actualizar el programa.** Cierra el POS, extrae el ZIP nuevo y abre su `iniciar-caja-windows.cmd`. La configuración, la activación, el libro y el perfil siguen en `%LOCALAPPDATA%\LaLaderaPOS`. Los cobros siguen registrándose sin documento y lo pendiente queda en el libro para conciliar.

## 6b. Teléfonos de garzones

1. Con la caja y los teléfonos en la misma red WiFi **del personal**, ejecuta `configurar-wifi.cmd` y responde «s». Reinicia el POS y permite a Node.js usar **redes privadas** si Windows lo pregunta.
2. En la caja: «Resumen y herramientas» → «📱 Teléfonos» → «Generar código». En el teléfono, abre la dirección mostrada e ingresa el código y el nombre del garzón.
3. Prueba controlada:
   - un garzón abre una mesa y comanda desde el teléfono;
   - la caja y el KDS la ven sin recargar;
   - la caja cobra y emite la boleta;
   - el teléfono ve la mesa cerrada.
4. Reserva la IP de la caja en el router para que la dirección no cambie. Para retirar un teléfono usa «Quitar acceso».

Si el servidor de la caja se detiene, ninguna pantalla guarda cambios: aparece «Sin conexión con el servidor de la caja» y nada queda a medias. Al reiniciar el iniciador, todas las pantallas se reconectan solas.

## 7. Traspaso al ERP sin doble emisión

Cada cobro se documenta en un solo sistema.

1. Fija el instante de corte. Cierra o liquida en el POS local las mesas con abonos documentados. El flujo del ERP que emite al cerrar la mesa emitiría por el total y duplicaría esos abonos.
2. Deja «▧ Boletas» sin incidencias. Exporta «Boletas (CSV)» y respalda `datos\`.
3. Ejecuta `caja-emision.cmd desactivar` **antes** de activar la emisión del ERP para el mismo emisor y local.
4. No vuelvas a ingresar en el ERP cobros ya documentados aquí. Si se migra historial, debe entrar como documentado, con su ID y folio de referencia. El ERP no importa la IndexedDB automáticamente.
5. El ERP y este POS usan la misma cuenta de eFactura. Los folios se asignan centralmente al firmar, así que no se reparten folios entre sistemas.
