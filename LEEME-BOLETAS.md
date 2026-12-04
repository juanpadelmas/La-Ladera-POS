# La Ladera POS v7.5.0 · boletas 39 y ERP (copia de trabajo)

Copia de trabajo del POS local v7.4.3 (`LaLadera_POS_KDS_v7_4_3_completo.zip`). Emite **boletas electrónicas afectas 39** mediante eFactura de I2D Technik (DDI 2.6), según el criterio que indicó I2D el 30-11-2026:

- **Por productos y venta rápida:** una boleta en cada cobro, con el detalle de los productos pagados, aunque la mesa siga abierta.
- **Monto libre y partes iguales:** el cobro queda como **abono**. Al terminar la venta se emite **una boleta** por el total de los abonos, con los productos completos que faltaban documentar.

Es independiente del ERP Next.js. La emisión parte **apagada**.

- [Pasos del piloto](docs/PILOTO.md)
- [Resultados de pruebas](docs/RESULTADOS.md)
- [Preguntas para I2D](docs/PREGUNTAS-I2D.md)

## Funcionamiento

```
Caja (localhost:8765) ─┐                 Servidor local de la caja (Node)                      eFactura
Teléfonos (WiFi)  ─────┼── /api/datos ──► datos del servicio compartidos (mesas, cobros, KDS)
KDS / tablets     ─────┘   en vivo        /api/fiscal ─ sólo la caja ─► libro de boletas ── HTTPS ──► crear · firmar · PDF
```

**Datos compartidos.** Servido por este servidor, el POS guarda mesas, comandas, cobros, caja y sectores en el servidor de la caja (`datos/servicio/servicio.json`, con respaldo diario en `datos/servicio/respaldos/`). Todas las pantallas —caja, teléfonos de garzones y KDS— ven lo mismo en vivo. Si el servidor no responde, el POS avisa «Sin conexión con el servidor de la caja» y no guarda nada a medias. Con el iniciador estático anterior (Python) el POS sigue usando la IndexedDB del navegador, como en v7.4.3. La primera vez con el servidor, si el navegador de la caja tenía datos propios, el POS ofrece subirlos.

1. Al confirmar un cobro por productos, el POS calcula la **intención fiscal**: el consumo pagado sin propina, el detalle por línea, el neto e IVA al peso y la clave estable `ambiente:rut:local:pago`. La guarda **dentro del registro del pago**, en la misma transacción IndexedDB. Un abono guarda sólo una marca (emisor, monto y propina excluida). El cobro que termina la venta guarda la **boleta de cierre** (`fiscalCierre`, clave `…:cierre-<mesa>`) en la misma transacción que cierra la cuenta.
2. **Segundo paso:** registrado el cobro, la cuenta muestra **«🧾 Emitir e imprimir boleta»**. Al pulsarlo, el POS envía la intención al servidor local. El servidor registra cada paso **antes** de llamar a eFactura: crear, firmar ese mismo ID, verificar el folio y guardar el PDF. Una boleta sin emitir queda pendiente en la cuenta y en «▧ Boletas»; nunca se emite sola. Factura 33 y otro canal sólo se registran.
3. Con el folio y el PDF, la boleta va **directo a la impresora** (iniciador con perfil de caja y `--kiosk-printing`). Un aviso no bloqueante permite «✓ Salió bien» o «Reimprimir» (el mismo folio). Cobro, documento e impresión tienen estados separados.

- **La mesa se cierra sólo con la boleta emitida.** Cobrar el total no basta: la mesa queda abierta como «🧾 Falta boleta» (en el plano y en la cuenta) hasta emitir todas sus boletas, y entonces se cierra sola. Si una boleta queda con incidencia, se resuelve en «▧ Boletas» (emitida, o documentada por otro canal) y la mesa se cierra. Un cobro documentado con factura 33 u otro canal, o con la emisión apagada, cierra la mesa como antes. Las ventas rápidas se registran cobradas como antes y su boleta se emite desde la venta.
- **Confirmar el pedido:** «Confirmar · $monto» (verde, principal) envía a Cocina/Bar y cierra la cuenta; «Confirmar y cobrar» (rojo, secundario, sólo en la caja) envía y abre el cobro.

Turnos, cajas y reportes:
- **Cada día se abre primero un turno** en ☰ → «Cajas y turnos». Sin turno abierto el POS no abre mesas ni comanda (tampoco desde los teléfonos: el servidor lo rechaza) y el plano muestra el aviso «Sin turno abierto».
- **Cajas dentro del turno.** Con el turno abierto se abre una caja (nombre, cajero y fondo inicial); se abre una a la vez y se pueden abrir varias seguidas en el mismo turno. **Sin caja abierta no se cobra**: «Registrar cobro» y «Confirmar y cobrar» quedan deshabilitados y el plano avisa «Turno abierto sin caja».
- **Cerrar caja:** se cuenta el efectivo y queda la cuadratura (fondo + efectivo cobrado + ingresos − retiros = esperado; contado; diferencia).
- **Cerrar turno:** exige todas sus cajas cerradas. Si quedan mesas abiertas aparece la advertencia de que **serán transferidas al turno siguiente**; el turno siguiente las muestra como «Mesas recibidas».
- **PDF de cierre de turno:** al cerrar el turno se genera solo un PDF A4 y se muestra en pantalla (con «Abrir en otra ventana» y «Descargar» para imprimirlo o enviarlo). Incluye indicadores, medios de pago, cajas y cuadraturas, movimientos de efectivo, propinas por garzón, venta por categoría y por producto, anulaciones, documentos tributarios (boletas emitidas con sus folios y las pendientes), mesas que pasan al turno siguiente, el detalle de cobros y líneas de firma. Se guarda en `%LOCALAPPDATA%\LaLaderaPOS\datos\cierres` (macOS: `~/Library/Application Support/LaLaderaPOS/datos/cierres`) y nunca se sobrescribe. Desde el turno cerrado se vuelve a abrir con «Ver PDF»; un turno cerrado antes de esta versión lo genera con «Generar PDF de cierre». Si falla, el turno queda cerrado igual y aparece «Reintentar».
- **«Cerradas»** en el plano muestra sólo las cuentas cerradas del turno abierto.
- **Cajas y turnos** tiene sólo reportes de dinero: ventas cobradas, propinas (por medio y por garzón), medios de pago, cuadraturas y cierres de caja, cobros, movimientos de efectivo y un **resumen por turno**, con exportación CSV.
- **Reportes de venta** (página aparte): venta por producto en unidades y monto, mix por categoría (monto y unidades), productos ordenados por monto y por unidades, venta por hora y por día, ticket promedio, comensales, clasificación ABC y anulaciones. Período: turno abierto o cualquier turno, hoy, 7 o 30 días, este mes, todo o un rango de fechas. Los teléfonos no ven estas páginas.

Comandas impresas y categorías:
- **Categorías de la carta** (☰ → Carta → «▦ Categorías»): además de Comida y Bebida se pueden agregar otras, como **Pizzería**. Cada una dice a qué KDS va (Cocina, Bar o uno propio); los productos se asignan a su categoría al editarlos y la carta del POS se agrupa por categoría. Comida y Bebida no se eliminan; una categoría con productos tampoco.
- **Impresoras** (☰ → Equipos y respaldos → «🖨 Impresoras»): cada categoría se activa o desactiva para **imprimir su comanda** al confirmar un pedido (apagadas por defecto). El KDS recibe siempre todo, se imprima o no. Sale **una comanda por categoría** (mesa, cliente, pedido #, hora, garzón, comensales, cantidades y notas; «ADICIONAL» cuando la mesa ya tenía pedidos). Las bebidas marcadas como entregadas al momento no se imprimen.
- **Por ahora todas las comandas salen por la impresora de la caja** (la predeterminada de Windows, con la impresión directa del iniciador). La configuración ya guarda la impresora de cada categoría: cuando haya otras impresoras, cada categoría podrá usar la suya.
- **Imprime sólo el computador de la caja**, también los pedidos que llegan de los teléfonos, y una sola pestaña del POS aunque haya varias abiertas. Lo impreso se anota en ese navegador para no repetirlo. Una comanda que quedó sin imprimir más de 20 minutos (por ejemplo, con el POS cerrado) no sale sola: se reimprime desde «Comandas recientes». Ahí también está «Imprimir prueba».
- Los teléfonos no pueden cambiar categorías ni impresoras (el servidor lo rechaza).
- **KDS propio (p. ej. KDS Pizzería):** en «▦ Categorías», una categoría con «Tiene su propio KDS» crea una pantalla de preparación con su nombre, igual a las de Cocina y Bar: pedidos en preparación y listos, tiempo, tachado por unidad, «Marcar listo» y «Reabrir». Se abre desde ☰ → **Pantallas KDS** → «▣ KDS Pizzería ↗» (o en `la-ladera-kds-mvp.html?estacion=pizzeria`, también desde una tablet o un teléfono vinculado). Cada KDS enlaza a los demás. Otras categorías pueden enviar a esa misma pantalla («Va al KDS Pizzería»). Un pedido con pizza, cerveza y tabla se divide entre Cocina, Bar y Pizzería, y queda listo cuando las tres terminan; en la ficha de la mesa aparece la inicial **P** (terracota) mientras la pizza está en preparación.
- Si una categoría deja de tener su propio KDS (o se elimina), sus productos pasan al KDS que se elija y los pedidos pendientes se trasladan a esa pantalla sin perder el avance. Los pedidos ya enviados no cambian de pantalla cuando se crea un KDS nuevo; los siguientes sí.

Impresión en la térmica de 80 mm:
- **Ventana de la caja.** El iniciador abre el POS en el perfil propio de la caja con impresión directa (sin diálogo) y lo marca como «la ventana de la caja» (`/caja/abrir`). Sólo esa ventana imprime las comandas solas. Si el POS se abre en otro navegador o perfil (un acceso directo, el Edge de siempre), arriba aparece **«Esta ventana no es la de la caja»**: ahí cada impresión pide confirmar y no salen comandas (así no salen repetidas). Su botón **«Abrir la caja con impresión directa»** abre la ventana correcta; después se cierra la otra.
- Si la ventana de la caja quedó abierta de antes sin impresión directa, el iniciador la cierra y la vuelve a abrir. Si aun así imprimir pide confirmar, el POS lo avisa («La impresión pidió confirmación»): hay que cerrar todas las ventanas de la caja y volver a abrir con el iniciador.
- **Márgenes:** la comanda y la precuenta dejan **7 mm libres a cada lado** (la térmica no imprime en los bordes) y 1 mm bajo la última línea. La boleta de eFactura se **centra** en el rollo (venía a 4,7 mm del borde izquierdo; queda en ~6,7 mm y ~5,6 mm) sin escalar, para que el timbre conserve su tamaño, y deja 2 mm bajo la última línea (antes 6 mm).
- El papel en blanco que queda después de eso lo agrega la impresora al avanzar hasta la cuchilla. Se ajusta en las preferencias del controlador de Windows (ver docs/PILOTO.md, paso 4).

Otras funciones de la caja:
- **Pantalla completa:** sin cabecera ni logo. El botón **☰** queda siempre arriba a la derecha y muestra un número cuando hay boletas por emitir, imprimir o conciliar. El menú tiene arriba el resumen (abiertas, por cobrar, cerradas, cobrado) y luego secciones en orden de uso: **Turno y caja** (estado y «Cajas y turnos»), **Boletas** (estado y «▧ Boletas»), **Cocina y bar** (KDS), **Reportes** («Reportes de venta» y «Exportar mesas (CSV)»), **Carta** (nuevo producto, categorías, guardar y cargar maestro) y **Equipos y respaldos** (Teléfonos, Impresoras, guardar y restaurar respaldo). Un teléfono sólo ve el resumen y «Cocina y bar».
- **Tablero:** pestañas **Todas** (mesas virtuales primero y luego cada sector), **Virtuales**, una por sector y **Cerradas**. Cada pestaña se ve como **fichas o lista**, y **− / ＋** ajusta el tamaño de las fichas (70 % a 140 %); formato y tamaño se recuerdan en cada dispositivo.
- **Abrir una mesa:** sólo se pide el nombre (opcional). El número se asigna solo: la mesa del plano, la siguiente temporal del sector o la siguiente virtual, y aparece en el título.
- **Comensales y garzón:** son dos listas con ícono en la barra de la cuenta (👥 comensales 1–20, 🤵 garzón), antes o después de enviar el pedido. En el teléfono el garzón es el del teléfono y queda fijo: **sólo la caja lo cambia** (el servidor rechaza el cambio desde un teléfono). En la caja la lista trae «Caja», los teléfonos vinculados, los garzones anteriores y «Otro…» para escribir uno nuevo, y propone el último elegido.
- **Ficha de mesa:** arriba a la derecha, el garzón con su ícono (discreto) y, debajo, la inicial del KDS **mientras hay algo en preparación**: **C** (Cocina, ámbar), **B** (Bar, celeste) o la inicial de un KDS propio (terracota, p. ej. **P** de Pizzería). Cuando su KDS lo marca listo, la inicial desaparece; no hay botones «Entregar». Abajo, el tiempo que lleva abierta (**◷ hh:mm**, se actualiza solo) y los comensales.
- **Mesas temporales:** el **＋** al final de cada sector abre una mesa extra con el número siguiente (por ejemplo C7). Funciona como cualquier mesa y, al cerrarse, deja de aparecer en el plano (queda en «Cerradas»). El ＋ de «Mesas virtuales» abre una mesa virtual.
- **Cuenta de la mesa:** la barra superior muestra mesa y nombre con **✎**, la hora de apertura, el tiempo abierta y las listas de comensales y garzón. El garzón aparece también en las comandas de Cocina y Bar y en la cuenta impresa.
- **Enviar pedido:** al enviar los productos a Cocina/Bar la cuenta se cierra y vuelve al plano con un aviso. En la caja, **«Confirmar y cobrar»** envía el pedido y abre el cobro sin cerrar la cuenta.
- **Mesas cerradas con preparación pendiente:** cerrar o cobrar una mesa no borra ni marca como listas sus comandas: siguen en Cocina y Bar hasta prepararse y entregarse, y «Cerradas» muestra sus iniciales C/B mientras sigan en preparación. La nota de cada producto es un ícono. Para unir mesas se usa «⊕ Fusionar mesas» del tablero.
- **Productos nuevos arriba:** en una mesa abierta, «Por confirmar» aparece al inicio de la lista, con lo último agregado primero. Al confirmar, los productos pasan al final de «Confirmados», en orden cronológico.
- Al abrir cualquier mesa, sea de sector, temporal o virtual, se pide un nombre opcional, editable después con ✎.
- «▤ Imprimir cuenta» está en la cuenta y en el diálogo de cobro; imprime la precuenta sin abrir otra ventana.
- En el diálogo de cobro la boleta 39 viene por defecto. «¿El cliente pide factura?» está plegado.
- En los KDS, «Pedidos listos» muestra primero los recién cerrados. Reabrir un pedido pide confirmación.

**Teléfonos de garzones por WiFi** (apagado por defecto; se habilita con `configurar-wifi`):
- Cada teléfono se vincula en `http://<IP de la caja>:8765` con un código de 6 dígitos. La caja lo genera en «📱 Teléfonos»; vale 10 minutos y sirve para un solo teléfono. El teléfono queda con una cookie de sesión; la caja guarda sólo su hash y puede quitarle el acceso.
- Un teléfono abre mesas, comanda, anota, traslada, marca entregas y puede abrir los KDS.
- Cobros, cierre de cuentas, anulación de ventas, carta, caja, sectores, respaldos y boletas, sólo en la caja. El servidor lo impide aunque se intente desde el teléfono.
- El acceso se limita a redes privadas (192.168.x, 10.x, 172.16–31.x) y a las direcciones de este equipo. Las boletas sólo responden a la caja por localhost.
- La conexión con los teléfonos es HTTP sin cifrar dentro de la red local: usa una red WiFi sólo para el personal, no la de clientes.

«Cerrar cuenta saldada» también emite la boleta de cierre si hay abonos pendientes de documentar. Credenciales y token de eFactura existen sólo en el servidor: no llegan al navegador, al HTML, a IndexedDB, a los respaldos, a los registros ni a Git.

## Conexión con el ERP (v7.5.0)

Apagada por defecto. Se configura sin comandos en **☰ → Conexión ERP** (`app/conexion-erp.html`, sólo en el computador de la caja), en cuatro pasos: dirección (`https://erp.laladera.cl`), llave de este computador, «Probar conexión» y «Activar envío automático». La activación exige una prueba correcta con esa dirección y esa llave, y no requiere reiniciar el servidor. Actualizar desde v7.4.3: `ACTUALIZAR-A-v7.5.0.txt`.

Al cerrar un turno, el **servidor** de la caja (nunca el navegador) arma su envío con la fotografía de cierre de cada caja —la misma del PDF— y lo guarda en una bandeja en disco antes de enviarlo al ERP por HTTPS (contrato `laladera.pos.turno/1`, spec 14 del ERP). Si no hay internet, el turno se cierra igual y el envío se reintenta solo (de 1 a 30 minutos y al reiniciar). El ERP registra cada turno una sola vez: reenviar no duplica. El envío sólo **lee** el libro de boletas para informar folio y estado; nunca emite.

- **Qué viaja:** turno, cajas, movimientos, cobros (con su boleta, folio o estado) y órdenes con sus líneas y anulaciones. No viaja el nombre del cliente de la mesa.
- **Llave por equipo:** se crea en el ERP («Administración → Llaves del POS local», permisos «Registrar turnos» y, para la carta, «Leer la carta»). La pantalla la guarda en `credenciales-erp.json` junto a la configuración en uso (en Windows, `%LOCALAPPDATA%\LaLaderaPOS`), con permisos 0600; también puede venir de `LADERA_ERP_LLAVE`. La API sólo devuelve su identificador (`lpos_<16 hex>`): el secreto nunca llega al navegador, a los respaldos, a los registros ni a Git. Si el ERP la rechaza, la bandeja se detiene hasta guardar una válida.
- **Prueba de conexión:** `POST /api/pos/v1/turnos` con un cuerpo vacío (el ERP valida la llave antes que el contenido y responde 400 sin registrar nada) y `GET /api/pos/v1/carta`. Traduce los errores a mensajes para la caja: sin internet, dirección inexistente, certificado, redirección, llave revocada o sin permiso, ERP caído.
- **Turnos históricos:** «Turnos sin enviar» lista los turnos cerrados que no están en la bandeja, también los cerrados antes de activar, y los envía a pedido («Seleccionar todos»). Las cajas de versiones anteriores sin turno no se envían (el contrato exige un turno).
- **Dónde se ve:** «Cajas y turnos» muestra arriba el estado (activo, pendientes, avisos) y una marca por turno (ERP ✓, ⟳ pendiente, ⚠ conflicto o rechazo); el detalle del turno permite «Enviar al ERP» o «Reintentar». ☰ → Conexión ERP muestra un resumen.
- **Bandeja:** `datos/erp/<host del ERP>/salida/`: un archivo con el envío (no cambia) y otro con su estado por turno. Desactivar la conexión la conserva.
- **API local** (sólo la caja, mismo origen y `X-Ladera-Datos`): `GET /api/erp/estado`; `POST /api/erp/direccion`, `/llave`, `/llave/borrar`, `/probar`, `/activar`, `/desactivar`, `/enviar`, `/enviar-varios`, `/reintentar-pendientes`, `/carta`, `/carta/vista-previa`, `/carta/activar` y `/carta/desactivar`.

Los comandos de la versión anterior siguen disponibles:

```bash
node servidor/servidor.mjs --config privado/config.json erp-activar https://<ERP> --confirmar
node servidor/servidor.mjs --config privado/config.json erp-desactivar
```

### Carta del ERP (fase 2)

Se activa en ☰ → Conexión ERP → «Carta del ERP», después de «Ver la carta del ERP» (compara cuántos productos con precio trae el ERP con los del POS). Antes de reemplazar los productos, el servidor guarda una copia en formato «Cargar maestro» en `datos/erp/<host del ERP>/productos-antes-de-carta-erp-<fecha>.json`. Con la carta del ERP activa, los productos y precios del POS vienen de la Carta del ERP del local (productos `PROD-…` con precio vigente hoy). El servidor la pide al iniciar, al abrir cada turno, cada 15 minutos y con «⟳ Actualizar carta del ERP» (☰ → Carta). La guarda en `datos/erp/<host del ERP>/carta.json`: sin internet se sigue vendiendo con la última recibida. Las cuentas abiertas no cambian de precio.

- Cada sección de la carta del ERP llega como **categoría** del POS. Su pantalla (Cocina, Bar o un KDS propio) se elige en la caja en «▦ Categorías» y se conserva al actualizar. Una sección nueva parte en Bar si su nombre es de bebidas y en Cocina si no: revísala la primera vez.
- «Nuevo producto», editar productos y «Cargar maestro» desaparecen: los productos y precios se crean en el ERP. Para una venta puntual, la caja tiene **«＋ Producto libre»** (nombre, precio, categoría y motivo obligatorio). Llega al ERP sin `PROD-…` y con su motivo.
- El servidor rechaza cualquier cambio de productos o precios que no venga del ERP.
- Los productos sin precio en el ERP no se venden; el menú indica cuántos son.

```bash
node servidor/servidor.mjs --config privado/config.json erp-carta-activar --confirmar
node servidor/servidor.mjs --config privado/config.json erp-carta-desactivar
```

Requiere el envío al ERP activo y una llave con permiso «Leer la carta». Apagarla conserva los productos y devuelve la edición a la caja.

Activar contra el ERP real requiere la autorización del dueño. Las pruebas usan un ERP simulado (`pruebas/erp.test.mjs`, `pruebas/erp-carta.test.mjs`, `pruebas/erp-conexion.test.mjs` y los recorridos «carta del ERP» y «Conexión ERP» de `pruebas/e2e.test.mjs`).

## Estructura

| Ruta | Contenido |
| --- | --- |
| `app/` | POS, KDS, Caja y precuenta de v7.4.3. Cambian `la-ladera-pos-mvp.html` (ganchos de cobro, cuenta, anulación, traslado, reversa y respaldo) y se agregan `fiscal-calculo.js` (cálculo puro compartido), `fiscal.js` (cliente fiscal, panel e impresión), `telefonos.js` («📱 Teléfonos» en la caja), `vincular.html` (código en el teléfono), `comandas.js` y `comanda.html` (comandas impresas) y `estaciones.js` (KDS Cocina, Bar y los KDS propios; `estacion.js` lo usa para que `la-ladera-kds-mvp.html?estacion=<id>` sirva de KDS propio). `conexion-erp.html` es ☰ → Conexión ERP. `almacenamiento.js` usa el servidor de datos cuando existe. `iniciar-pos.command` original se conserva sin cambios. |
| `servidor/` | `servidor.mjs` (HTTP, API y comandos), `erp.mjs` (conexión con el ERP: envío de turnos, bandeja, prueba de conexión y carta), `servicio.mjs` (datos compartidos y permisos del garzón), `dispositivos.mjs` (vinculación de teléfonos), `asistente.mjs` (configurar boletas y WiFi), `emision.mjs` (ciclo idempotente), `registro.mjs` (libro atómico), `i2d.mjs` (cliente eFactura), `pdf-recorte.mjs` (copia de impresión ajustada), `pdf80.mjs`, `simulador-i2d.mjs`, `config.ejemplo.json`, `iniciar-caja.ps1`. |
| `privado/` | Configuración y credenciales locales. Excluida de Git y no se sirve. |
| `datos/` | Libro por `ambiente/rut/local`: un JSON por cobro, PDF y `auditoria.jsonl`. Excluida de Git. |
| `pruebas/` | Pruebas unitarias, de servidor, PDF, CLI y Chromium. `ensayo-i2d-pruebas.mjs` es el ensayo separado contra I2D. |
| `docs/` | Piloto, resultados, preguntas a I2D y muestra de impresión de 80 mm. |

## Uso

Windows (caja): sigue [INSTALAR-EN-WINDOWS.txt](INSTALAR-EN-WINDOWS.txt) y luego haz doble clic en `iniciar-caja-windows.cmd`. Abre Edge (o Chrome) con el perfil dedicado de la caja e impresión directa. **Para configurar y activar las boletas: `configurar-boletas.cmd`** (asistente). La configuración, las credenciales, el libro y el perfil viven en `%LOCALAPPDATA%\LaLaderaPOS` (macOS: `~/Library/Application Support/LaLaderaPOS`). Se conservan al instalar una versión nueva. Opciones: `-SinImpresionDirecta` (muestra el diálogo, útil para configurar la impresora una vez) y `-NavegadorPredeterminado` (perfil de siempre, con diálogo). El paquete para enviar se genera con `scripts/empaquetar.sh` (ver más abajo). Para un perfil de navegador de prueba separado: `iniciar-caja-windows.cmd -PerfilPrueba -Config privado\config-prueba.json`, con otro puerto en esa configuración.

macOS (pruebas): `./iniciar-caja-mac.command privado/config-prueba.json`. Agrega `--impresion-directa` para abrir Chrome con perfil propio e imprimir sin diálogo en la impresora predeterminada del Mac.

Para configurar y activar con preguntas: `node servidor/servidor.mjs configurar` (en Windows `configurar-boletas.cmd`; en macOS `configurar-boletas.command`). Para activar, apagar o revisar la emisión:

```bash
node servidor/servidor.mjs --config privado/config.json estado
node servidor/servidor.mjs --config privado/config.json activar --confirmar
node servidor/servidor.mjs --config privado/config.json desactivar
```

En Windows: `caja-emision.cmd estado|activar --confirmar|desactivar`.

### Configuración (`config.json` en la carpeta de La Ladera del usuario)

| Campo | Uso |
| --- | --- |
| `puerto`, `origenCaja` | Origen exacto del POS: debe ser el de la IndexedDB real (`http://localhost:8765`). Las pruebas usan otros puertos. |
| `puesto`, `equipo` | Identifican la caja autorizada. `activar` registra el equipo; otro equipo no emite. |
| `emision.activa`, `activadaDesde`, `ventanaHoras` | Apagada por defecto. No se emiten cobros anteriores a la activación ni de más de `ventanaHoras`. |
| `ambiente` | `simulado`, `pruebas` o `produccion` (sólo Concón, URL y credenciales separadas; activar con el asistente tras login y confirmación). |
| `emisor.rut`, `emisor.local` | Separan el libro y las claves por emisor y local. |
| `proveedor.*` | URL (fija para pruebas), archivo de credenciales en `privado/`, timeout, formato PDF (`continuo`) y referencia «Ref. POS». |
| `mediosOtroCanal` | Medios ya documentados por otro canal, por ejemplo el voucher si vale como boleta: el cobro queda sin boleta. |
| `erp.activo`, `erp.url`, `erp.activadoDesde`, `erp.credenciales` | Envío de turnos cerrados al ERP. Apagado por defecto; se activa con `erp-activar`. Sólo se envían solos los turnos cerrados desde la activación. |
| `erp.carta` | Productos y precios desde la Carta del ERP. Apagado por defecto; se activa con `erp-carta-activar`. |

Las credenciales también se pueden entregar con `LADERA_I2D_USUARIO` y `LADERA_I2D_PASSWORD`.

## Pruebas

```bash
npm ci
npm test
npm run test:e2e
```

`npm test` corre las pruebas de cálculo, servidor, PDF y CLI. `npm run test:e2e` corre Chromium headless con perfil temporal, simulador y servidor en un puerto libre, nunca el 8765. Requiere el Chromium de Playwright 1.62 (`npx playwright-core install chromium`).

Ensayo separado contra el ambiente de pruebas de I2D. Crea una boleta 39 sintética y no repite pasos inciertos:

```bash
LADERA_I2D_USUARIO=... LADERA_I2D_PASSWORD=... node pruebas/ensayo-i2d-pruebas.mjs 78303915-K
```

## Paquete para la caja

```bash
scripts/empaquetar.sh
```

Genera `dist/LaLadera_POS_KDS_v7_5_0_erp.zip` desde el último commit, sólo con archivos versionados: app, servidor, documentación, iniciadores y `runtime/`. Agrega `runtime/node.exe` (Node.js 24.22.3 LTS, Windows x64) si coincide con el SHA-256 de `runtime/node-version.txt`. Ese ejecutable no se versiona en Git; se obtiene y verifica con `scripts/descargar-node.sh`. No incluye `privado/`, `datos/`, ensayos con I2D, pruebas ni `node_modules`.
