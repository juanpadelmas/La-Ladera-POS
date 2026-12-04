# Resultados de verificación — 30-11-2026

Equipo de desarrollo macOS 26 con Node.js 20.20.2 y Chromium headless de Playwright 1.62.1. Base: ZIP `LaLadera_POS_KDS_v7_4_3_completo.zip`, idéntico a la carpeta instalada en `~/Downloads/LaLadera_POS_KDS_v7_4_3`.

No se modificaron el ZIP, la carpeta instalada, su servidor (Python en `127.0.0.1:8765`, que siguió activo), ni el perfil del navegador o sus datos. Las pruebas usan puertos libres distintos de 8765, perfiles temporales y datos sintéticos (RUT 76086428-5).

## 1. Resultados locales (proveedor simulado)

Reproducir:

```bash
npm ci
npm test
npm run test:e2e
```

| Suite | Resultado |
| --- | --- |
| `npm test`: cálculo, servidor, PDF, CLI, asistente y teléfonos | **44/44** (≈6 s) |
| `npm run test:e2e`: Chromium con servidor como proceso | **29/29** (≈2 min) |

### Escenarios pedidos

| Escenario | Prueba | Resultado verificado |
| --- | --- | --- |
| Abono con propina que deja la mesa abierta | e2e 1, cálculo 10 | Abono de $10.000 (propina $1.000 fuera): **sin boleta** y la mesa sigue abierta. Al saldar con débito sale **una** boleta de $28.480 con los productos completos (2 × pizza, 3 × cerveza). |
| Dos cobros con medios distintos y dos boletas | e2e 2 | Por productos: efectivo $17.980 y débito $10.500, folios 1001 y 1002. Sin boleta de cierre adicional. |
| Venta rápida | e2e 4, cálculo 6 | Detalle completo (2 × $3.500 y 1 × $8.990). La comanda llega al KDS. En v7.4.3 el botón no está en la cabecera; se probó la acción existente `new-quick`. |
| Reparto por productos, partes y monto, con redondeo | e2e 3, cálculo 10–13 | Por productos (1 pizza) sale una boleta; el abono de $7.777 y las 3 partes, en una boleta de cierre de $32.480. Las dos suman exactamente $41.470. Cada línea queda documentada por su valor exacto, sin líneas parciales. Las partes difieren a lo más en $1. |
| Doble clic | e2e 5, servidor 2 | Un solo pago y un solo documento. |
| Concurrencia (dos pestañas) | e2e 5, servidor 2 | Seis envíos simultáneos de la misma clave producen un documento (folio 1001). Sólo imprime la pestaña que cobró. |
| Reinicio | e2e 7 y 8, servidor 8 | Servidor detenido durante la firma: la firma queda incierta y se recupera el folio desde el XML sin volver a firmar. Servidor caído al cobrar: con los datos en el servidor, el cobro **no** se registra («Sin conexión con el servidor de la caja») y no queda a medias. Al volver se cobra una vez y se emite la boleta. |
| Tablero y cuenta compactos | e2e 14 y 22 | ☰ en la esquina superior derecha. Ficha con garzón arriba a la derecha, iniciales **C/B** (preparación y listo para retirar) y tiempo abierta hh:mm. El ＋ de Comedor abre la mesa temporal C7: cuenta en el sector («2 / 7»), no es virtual y al cobrarla deja el plano y queda en «Cerradas». La cuenta muestra mesa, nombre ✎, hora, tiempo y quién abrió en la barra superior, sin repetir el nombre ni «Unir mesas» / «＋ Carta»; la nota es un ícono. |
| Comensales, garzón y envío | e2e 23, 17; teléfonos 3 | Al abrir C3 sólo se pide el nombre. En la barra de la cuenta se eligen 4 comensales y, con «Otro…», el garzón Pedro: se ven en la ficha y en la comanda del KDS («Rojas · Pedro»). La caja los cambia con la mesa abierta (5, Camila) y la comanda se actualiza; en la siguiente mesa propone el último garzón. En el teléfono la lista de garzón está bloqueada y el servidor rechaza que un teléfono cambie el garzón o abra una mesa a nombre de otro. Enviar cierra la cuenta y avisa en el plano. «Confirmar y cobrar» abre el cobro con la cuenta abierta; tras cobrar el total, la pizza sigue pendiente en Cocina y la cerveza en Bar, sin marcarse listas, y «Cerradas» muestra C y B. |
| Zoom de fichas | e2e 24 | − / ＋ de 70 % a 140 %: más o menos fichas por fila, y se recuerda al recargar. |
| Iniciales sólo en preparación | e2e 22 | C y B con colores distintos. Al marcar Cocina lista, la C desaparece y queda sólo la B. La cuenta no muestra botones «Entregar Cocina/Bar». |
| PDF de cierre de turno | e2e 25; PDF 5–6; teléfonos 9 | Al cerrar el turno se genera y se muestra el PDF A4 (2 páginas): indicadores ($12.490, propinas $1.249, diferencia $0), medios de pago, caja con fondo $10.000 y cuadratura $23.739, propinas, venta por categoría, 3 productos, boleta 39 emitida con su folio, Mesa C2 transferida con saldo $12.990, el cobro y las firmas. Queda en `datos/cierres` y se vuelve a abrir con «Ver PDF». Una segunda copia no reemplaza la primera. Los teléfonos, otros sitios y las rutas fuera de la carpeta reciben 403/404. Ningún texto sale de los márgenes; acentos, raya y comillas en WinAnsi. |
| Comandas impresas y categorías | e2e 27; teléfonos 2 | Se agrega «Pizzería» (KDS Cocina) y la pizza pasa a ella: la carta se agrupa en Comida, Bebida y Pizzería. Con Pizzería y Bebida activadas, un pedido de 2 pizzas, 1 cerveza y 1 tabla imprime **dos** comandas (Pizzería y Bebida, en ese orden) y ninguna de Comida; el KDS Cocina recibe la pizza y la tabla. Un pedido confirmado en una segunda pestaña del POS se imprime una sola vez (en la primera). Al apagar Pizzería, un pedido de pizza no imprime. «Reimprimir» y «Imprimir prueba» funcionan. Un teléfono no puede cambiar categorías ni impresoras (403). |
| KDS propio (Pizzería) | e2e 28 | «Pizzería» con «Tiene su propio KDS»: Comida y Bebida pasan a ofrecer «Va al KDS Pizzería» y el producto muestra «Pizzería · KDS Pizzería». ☰ → Pantallas KDS suma «▣ KDS Pizzería ↗», que abre `la-ladera-kds-mvp.html?estacion=pizzeria` («Pantalla de Pizzería»). Un pedido de 2 pizzas, 1 cerveza y 1 tabla avisa «Enviado a Cocina, Bar y Pizzería»; cada KDS muestra sólo lo suyo y enlaza a los otros dos; la ficha muestra C, B y P. Con Pizzería lista el pedido sigue pendiente; con las tres, listo. Reabrir en Pizzería lo vuelve a pendiente. Al quitarle el KDS propio, la pizza vuelve a Cocina, el pedido pendiente aparece en el KDS Cocina, el KDS Pizzería avisa que no está configurado y su botón sale del menú. |
| Ventana de la caja e impresión directa | e2e 29; teléfonos 8 | `/caja/abrir` marca el navegador (cookie `ladera_caja`, sólo desde la caja y sin sitios ajenos) y abre el POS. En otra ventana aparece «Esta ventana no es la de la caja»: un pedido con Comida activada no imprime comanda. «Abrir la caja con impresión directa» lanza el navegador configurado con `--user-data-dir` del perfil de la caja, `--kiosk-printing` y `/caja/abrir?impresion=directa`; la ventana nueva imprime la comanda pendiente y no avisa. Si imprimir tarda más de 4 s en la ventana de la caja, avisa «La impresión pidió confirmación». Un teléfono o un sitio ajeno no abren el navegador (403). |
| Márgenes del rollo de 80 mm | e2e 29; PDF 3 | Comanda y precuenta: 7 mm a cada lado y 1 mm abajo (medido en modo impresión; PDF de 80 mm con texto de 7 a 73 mm). Boleta: un contenido corrido a la izquierda se centra corriendo la caja de página (3,5 mm en la prueba), sin cambiar el ancho ni escalar; con el PDF firmado de prueba de I2D queda a 6,7 mm y 5,6 mm de los bordes y 2 mm bajo el pie. |
| Conexiones con el servidor | e2e 15, 27 | Las páginas que sólo imprimen (comanda y precuenta) leen los datos una vez y no dejan abierta la conexión de eventos; antes, varias impresiones seguidas agotaban las 6 conexiones que el navegador permite por servidor. |
| Menú por secciones | e2e 17, 19 | Turno y caja, Boletas, Pantallas KDS, Reportes, Carta, y Equipos y respaldos, en ese orden y con sus botones. Sin botones repetidos en las franjas de estado. El teléfono sólo ve «Cocina y bar». |
| Turnos y cajas | e2e 25; teléfonos 2, 5 | Sin turno: aviso y no se abre la mesa (el servidor rechaza mesas nuevas desde un teléfono). Con turno y sin caja: se comanda, pero «Registrar cobro» queda deshabilitado. Con caja: cobro en efectivo de $12.490 + propina $1.249; cuadratura esperada $23.739 y diferencia $0 al cerrar. Cerrar el turno con la caja abierta no se puede; con C2 abierta advierte que se transfiere (saldo $12.990). Sin turno no se comanda ni en la mesa transferida. El turno siguiente la recibe y «Cerradas» ya no muestra la C1 del turno anterior. El resumen por turno lista ambos. |
| Reportes de venta | e2e 26 | Turno abierto por defecto: venta $44.970, 7 u., 2 cuentas, ticket $22.485. Mix comida $30.970 (3 u.) y bebida $14.000 (4 u.). Productos ordenados por monto y por unidades, columnas por hora con tooltip, tabla con subtotales por categoría y clase ABC. Un rango sin ventas queda vacío. |
| Cierre con boleta emitida | e2e 8, 17, 22, 23, 25 | Cobrar el total deja la mesa «cobrada» (sin `paidAt`), con «🧾 Falta boleta» y el aviso «La mesa se cierra al emitir su boleta»; sin botón para cerrarla. Al emitir (folio 1001) se cierra sola. Con la emisión apagada se cierra al cobrar (e2e 13). «Confirmar» es el botón verde y más ancho; «Confirmar y cobrar», el rojo. |
| Interfaz de pantalla completa | e2e 19–21 | Sin cabecera; menú ☰ con resumen, caja y boletas, y aviso numérico de boletas pendientes. Productos por confirmar arriba (lo último primero) y confirmados en orden cronológico. Pestañas Todas (virtuales primero), por sector y Cerradas, como fichas o lista; el formato se recuerda al recargar. Quién abrió la mesa: «Caja» en la caja y el nombre del garzón en el teléfono. |
| Teléfonos por WiFi | e2e 17, teléfonos 4–6 | El teléfono se vincula con el código de la caja, ve las mesas de la caja y comanda; la caja y el KDS lo reciben en vivo. No ve el cobro y el servidor rechaza un cobro forzado. Las boletas, la caja y el arqueo no responden al teléfono. Quitar el acceso lo devuelve a la página de código. Sin WiFi habilitado, sólo localhost. |
| Datos compartidos | teléfonos 1–3, e2e 18 | Revisiones esperadas, conflicto 409, persistencia y respaldo diario. Permisos del garzón. Código de un uso con 8 intentos y 10 minutos; sólo se guarda el hash del token. La IndexedDB previa de la caja se sube una vez al servidor vacío. |
| Respuesta ambigua | e2e 6, servidor 3, 4 y 5 | Creación con respuesta perdida: incidencia visible, sin repetición; se concilia con el ID existente o se confirma su inexistencia. |
| Reimpresión | e2e 9, servidor 7 | Tras una falla de descarga, el PDF se recupera del mismo documento. Tres impresiones del folio 1001, con una sola firma. |
| Restauración sin emisión retroactiva | e2e 12, servidor 9 y 10 | Un cobro anterior a la activación no se emite. Tras la activación sólo se documentó el saldo de $10.990. Un respaldo con un cobro de ayer se restauró con el historial, sin emitir: «fuera de plazo». |
| Factura y reversa | e2e 10, servidor 11 | El cobro para factura 33 no genera boleta ni la duplica. La reversa de caja no crea una NC y marca «requiere conciliación tributaria». |
| Consumo documentado protegido | e2e 11 | No se puede anular la parte de un producto incluida en una boleta. Sí se puede anular la parte no documentada. |
| KDS y arqueo | e2e 13 | El mismo recorrido con la emisión apagada y encendida produce idénticos los indicadores de Caja (`.stat`), las comandas de Cocina y Bar y los pedidos guardados. |
| Seguridad y secretos | servidor 13 y 14 | Se rechazan otros orígenes, la falta de cabecera de caja, el Host ajeno (DNS rebinding) y el recorrido de rutas. No hay credenciales ni token en el libro, la auditoría, los PDF ni `/config`. |
| Emisión en dos pasos | e2e 1, 2 y 8 | Registrar el cobro no emite: aparece «🧾 Emitir e imprimir boleta · $monto» fijo al pie de la cuenta. Al recargar o reiniciar, una boleta sin emitir no se envía sola. |
| Nombre al abrir una mesa | e2e 14 | Toda mesa (sector, temporal o virtual) pide un nombre opcional. Se edita con ✎ en la barra superior y el KDS ve el cambio. Cancelar no abre la mesa. |
| Cobro simplificado e imprimir cuenta | e2e 15 | La boleta 39 viene por defecto y la factura queda plegada. «▤ Imprimir cuenta» desde la cuenta y desde el cobro imprime la precuenta en un marco oculto, sin abrir ventanas. |
| KDS: orden de listos y reabrir | e2e 16 | Los listos se ordenan del más reciente al más antiguo. Reabrir pide confirmación y cancelar no cambia nada. |
| Apagado por defecto y activación | CLI, e2e 12 | `activar` exige `--confirmar`, emisor válido y registra el equipo y la hora. Producción se rechaza. Con la emisión apagada, el pago es idéntico a v7.4.3. |

Capturas en [`capturas/`](capturas/):

- [abono con propina](capturas/01-abono-con-propina.png),
- [botón «Emitir e imprimir boleta» al pie de la cuenta](capturas/02a-emitir-boleta.png),
- [diálogo de cobro simplificado](capturas/07-dialogo-cobro.png),
- [«📱 Teléfonos» en la caja](capturas/08-telefonos-caja.png),
- [teléfono de garzón](capturas/09-telefono-garzon.png),
- [tablero en el teléfono](capturas/09a-telefono-tablero.png),
- [menú ☰](capturas/10-menu.png),
- [productos por confirmar arriba](capturas/11-por-confirmar-arriba.png),
- [tablero como lista](capturas/12-tablero-lista.png),
- [tablero «Todas»](capturas/13-tablero-todas.png),
- [mesa temporal C7 e iniciales C/B](capturas/14-tablero-temporal.png),
- [zoom de fichas al 140 %](capturas/15-zoom-fichas.png),
- [comensales y garzón en la cuenta](capturas/16-comensales-garzon.png),
- [«Confirmar y cobrar»](capturas/17-confirmar-y-cobrar.png),
- [cajas y turnos](capturas/18-cajas-y-turnos.png),
- [reportes de venta](capturas/19-reportes-venta.png),
- [impresoras y comandas por categoría](capturas/21-impresoras.png), [comanda de Pizzería](capturas/22-comanda-pizzeria.png), [categorías de la carta](capturas/23-categorias.png), [categoría con KDS propio](capturas/24-categorias-kds-propio.png) y [KDS Pizzería](capturas/25-kds-pizzeria.png), [aviso «Esta ventana no es la de la caja»](capturas/26-aviso-impresion.png),
- [PDF de cierre de turno, página 1](capturas/20-pdf-cierre-turno-1.png) y [página 2](capturas/20-pdf-cierre-turno-2.png),
- dos boletas,
- incidencia,
- panel de conciliación,
- restauración,
- arqueo.

### Ticket de 80 mm

| PDF | Página | Texto | Márgenes |
| --- | --- | --- | --- |
| `docs/muestra-boleta-80mm.pdf` (prueba física) | 80 × 91 mm | 71,1 mm | 4,4 mm / 4,4 mm |
| Boleta del simulador con nombre de 80 caracteres, copia de impresión | 80 × 123 mm (original 80 × 2000) | 71,1 mm | 4,4 mm / 4,4 mm |

Medido con `pdf80.medirPDF` y con PDFKit (`osascript -l JavaScript pruebas/pdf-a-png.js`). La muestra trae una regla vectorial de 50,00 mm (141,73 pt) para controlar la escala en papel.

## 2. Ensayo separado con I2D (ambiente de pruebas)

Reproducir: `pruebas/ensayo-i2d-pruebas.mjs`. Hubo una ejecución, con credenciales por variables de entorno. El informe y los PDF quedan en `datos-ensayo-i2d/`, fuera de Git.

| Paso | Resultado |
| --- | --- |
| A.1 login | OK |
| C.6 crear boleta 39: abono de $1.500 sobre $2.190, propina $200 excluida, 2 líneas «(abono parcial)» y `texto_adicional` | **Aceptada, ID 2510887** |
| F.2 firmar ese ID | **HTTP 500**: «No se pudo obtener la información del certificado digital…». Estado `firma_fallida`. **No se repitió.** |
| X.1 XML (lectura) | Tipo 39, total 1500, fecha 2026-11-30, RUTEmisor 78303915-K, **sin folio ni TED** |
| P.3 PDF continuo del borrador (lectura) | **80 × 2000 mm.** Texto entre 5,0 y 70,4 mm (ancho 65,4 mm); el contenido termina a 131 mm. Copia ajustada: **80 × 139 mm**, contenido íntegro. |
| P.1 PDF carta (lectura) | A4 (210 × 297 mm), no apto para el rollo. |
| `texto_adicional` | No aparece en ninguno de los dos PDF |

Los borradores sin firmar (ID 2510887 y los dos del 26-11) quedan sin efecto, según lo acordado con I2D.

### Segundo ensayo, tras la corrección del certificado (30-11-2026, 15:10 UTC)

I2D informó que el certificado quedó corregido. Se ejecutó una vez `ensayo-i2d-pruebas.mjs` en modo por productos: 2 líneas completas por $2.190, con la propina de $200 excluida.

| Paso | Resultado |
| --- | --- |
| C.6 crear | OK, **ID 2510889** (3 s) |
| F.2 firmar el mismo ID | OK, **folio 1000001** (3 s) |
| P.3 PDF continuo | 80 × 2000 mm, con **timbre PDF417**, «Resolución Ex. SII N° 80 del 2026» y la leyenda de verificación. Texto entre 5,0 y 70,4 mm. |
| Copia de impresión ajustada | 80 × 178 mm, con timbre y pie completos |
| X.1 XML del documento firmado | **HTTP 500 sin detalle** (dos lecturas). En el borrador sin firmar sí había respondido. |

Consecuencia del XML: si una firma queda incierta, el servidor no puede confirmar el folio por XML. La deja en incidencia y **no vuelve a firmar** (comportamiento seguro), pero la conciliación requiere revisar el portal mientras X.1 no responda para documentos firmados.

## 3. Límites de esta verificación

- **Impresión física no verificada.** No hubo caja Windows ni JP80H. Los márgenes se midieron en PDF; el papel en blanco tras la última línea depende además del avance de corte del controlador. En headless la impresión se reemplazó por un registro del PDF y de la precuenta enviados. La impresión directa (`--kiosk-printing`, perfil dedicado de la caja) y el corte de la JP80H deben comprobarse en la caja (PILOTO, paso 4).
- **Iniciador Windows no ejecutado.** No hubo PowerShell en este equipo. `iniciar-caja.ps1` es ASCII, compatible con PowerShell 5.1, y el `.cmd` usa CRLF. El servidor Node no tiene dependencias y se probó en macOS.
- **El recorte del PDF continuo** se probó con el borrador real de I2D y con el simulador. Falta probarlo con un PDF firmado que incluya el timbre. Si el contenido no se puede verificar, se imprime el original y el aviso indica el alto.
- **Monto libre y partes iguales:** aplicado el criterio de I2D (abono y boleta al terminar la venta). Un abono marcado «Factura 33» u «Otro canal» queda fuera de la boleta de cierre; su detalle se reparte en proporción, como antes.
- Sin Production, sin boletas reales y sin cambios en instalaciones o bases en uso.
