# Preguntas para I2D Technik (eFactura, DDI 2.6)

Contexto: el POS local de La Ladera emite una boleta 39 por cada cobro confirmado, sin datos del comprador, aunque la mesa siga abierta. La propina no forma parte del documento. Todo el consumo es afecto a IVA. Ambiente usado: pruebas (`testefactura.i2dtechnik.cl`), RUT emisor 78303915-K.

## Respuestas de I2D (30-11-2026)

- **1. Certificado:** resuelto. Se verificó la boleta firmada ID 2510889, folio 1000001. Los borradores sin firmar quedan sin efecto.
- **2. Monto libre y partes iguales:** se registran como abonos y la boleta se genera al terminar la venta. Los cobros por productos llevan una boleta por cobro con el detalle de los productos.
- **3. PDF continuo:** la impresora se configura para cortar cuando no llega más información, como hacen los clientes de ePOS. El POS mantiene además la copia ajustada al contenido.
- **Nuevo:** X.1 (XML) responde HTTP 500 para el documento firmado 2510889. Hay que consultarlo, porque se usa para conciliar firmas inciertas.

## Consultas originales

1. **Certificado de firma (F.2).** El 30-11-2026 se creó la boleta 39 de ensayo **ID 2510887** ($1.500). `boleta_electronica/generar_envio` respondió HTTP 500: «No se pudo obtener la información del certificado digital…». Es el mismo error de los ensayos del 26 y 29 de noviembre. No se repitió la firma. El XML del ID tiene `Folio` vacío y no incluye `TED`. Solicitamos corregir el certificado y confirmar qué hacer con los borradores sin firmar. ¿Se pueden firmar más tarde o deben quedar sin efecto?
2. **Detalle de un abono por monto libre.** Si un cliente paga una parte libre de la cuenta, enviamos los productos de la mesa con `cantidad_item` 1 y `precio_item` igual a la parte proporcional del cobro. El nombre lleva el sufijo «(abono parcial)». La suma de las líneas es exactamente el monto del cobro. La creación lo aceptó (ID 2510887). ¿Es aceptable ante el SII, o prefieren otra representación?
   - Cantidad fraccionaria con el precio unitario real. El DDI admite 6 decimales.
   - Una línea genérica, por ejemplo «Consumo restaurante».
   - Otra forma recomendada.
   ¿Hay un máximo de líneas por boleta? Una mesa grande puede generar muchas líneas parciales.
3. **PDF continuo (P.3).** `documento/pdf_continuo` entrega una página de **80 × 2000 mm**, mientras el contenido del borrador termina a unos 131 mm. Para no alimentar metros de papel, el POS imprime una copia con la página ajustada al contenido y conserva el original intacto. ¿Pueden entregar el continuo con el largo real? ¿El continuo de una boleta firmada incluye el timbre PDF417 y la leyenda de resolución? Para verificar la copia ajustada necesitamos un PDF firmado.

## Conciliación e idempotencia

4. **Respuesta perdida al crear.** La API no tiene clave de idempotencia ni búsqueda por referencia. Enviamos `boleta.texto_adicional = "Ref. POS XXXXXXXXXXXX"`. El ID de ensayo lo aceptó, pero el texto no aparece en el PDF continuo ni en el PDF carta. ¿Se puede buscar por ese texto en el portal? ¿Hay un campo o API para recuperar el ID de un documento cuya respuesta se perdió?
5. **Firma repetida.** ¿Qué responde `generar_envio` si se llama dos veces sobre un mismo ID ya firmado? ¿Devuelve el mismo folio, un error o un folio nuevo? Hoy verificamos el XML (X.1) antes de repetir una firma.
6. **Errores HTTP 500.** ¿Puede llegar un 500 con `response_error` después de que el documento ya se creó? Por ejemplo, «El documento que se intenta registrar ya existe». Tratamos un 500 con `response_error` en la creación como rechazo definitivo. Un 500 sin cuerpo o un corte de conexión se trata como resultado incierto.
7. **Token.** ¿Cuánto dura? ¿Con qué código y cuerpo responde un token vencido (401, 403 o 500)? Sólo renovamos y repetimos cuando la respuesta indica explícitamente que no se procesó.
8. **Tiempos.** ¿Qué tiempos de respuesta y límites de tasa esperan para crear, firmar y PDF en producción? El POS usa 25 s por llamada.

## Datos del documento

9. **Fecha.** El anexo D indica que la restricción de fecha no aplica a boletas. ¿Se puede crear una boleta con la fecha del día anterior, por ejemplo un cobro de las 23:58 procesado después de medianoche? El POS usa la fecha de Santiago del cobro y no emite cobros de más de 6 horas.
10. **Campo `local`.** ¿Conviene informarlo para separar el libro de ventas por local? Hay más de un local. ¿Qué configuración previa requiere?
11. **Modelo de emisión con tarjeta.** Si el voucher del terminal vale como boleta según el modelo declarado ante el SII, no debemos emitir otra 39 por débito o crédito. El POS permite excluir esos medios con `mediosOtroCanal`. ¿Cómo lo resuelven otros clientes con eFactura?
12. **Producción.** Necesitamos la URL, las credenciales y el proceso de certificación. También queremos saber si `consultar_estado_sii` es significativo en el ambiente de pruebas.
13. **Reversas.** Las anulaciones de venta en caja no generan notas de crédito automáticas: quedan marcadas para conciliación tributaria. ¿Qué procedimiento recomiendan: NC 61 desde el portal o por API C.3?
