# Branding del evento

> **Versión:** v12.44.859 | **Módulo:** Eventos

## ¿Para qué sirve?
Personalizar la apariencia visual de un evento específico: colores, logo, CSS y HTML personalizado.
Desde v12.44.859 la marca **se ve de verdad en el formulario de registro público** de ese evento
(antes los cinco valores se guardaban pero ninguna página los pintaba).

## Requisitos previos
- [ ] Evento creado
- [ ] Rol **ADMIN** o **PRODUCTOR**

## Pasos
1. Ve a **Configuración del Evento** > pestaña **"Branding"**
2. Configura las opciones:
   - **Color primario** — color principal del evento, en formato hexadecimal (`#7c3aed` o el corto
     `#7c3`). En el registro público tiñe el botón «Confirmar Registro», el nombre del evento, el
     contador, las casillas y los enlaces. Si el formato no es válido, la página usa su morado de siempre.
   - **Logo URL** — ruta **de este mismo servidor** (por ejemplo `/uploads/logos/mi-logo.png`, subida
     desde el panel). Una dirección de otro sitio web se ignora a propósito: cargaría recursos ajenos
     y delataría la dirección IP de cada visitante. Si hay logo de marca, este aparece en el hueco de
     logo del registro (tiene prioridad sobre el logo del formulario de la pestaña Registro).
   - **CSS Personalizado** — hoja de estilos propia del evento. Se sirve por
     `/api/brand/<evento>/custom.css` como hoja aparte (caché de 5 minutos). Si trama cargar cosas de
     otros servidores (`@import`, `url(...)` externas) o código (`javascript:`, `expression(`,
     `-moz-binding`, `behavior:`), o pasa de 50 KB, el servidor la retira entera por seguridad.
   - **Header / Footer HTML** — textos con formato que se ven **encima y debajo del formulario** de
     registro (ver «Qué admiten» abajo).
3. Haz clic en **"Guardar Branding"**
4. Abre el registro público del evento (`/registro.html?event=<id>` o el enlace de siempre) para verlo.

## Qué se ve y dónde (registro público)

| Valor de la pestaña | Dónde aparece en el registro público |
|---------------------|--------------------------------------|
| Color primario      | Botón de confirmación, nombre del evento, contador, casillas (vegan, política), enlaces y tinte de la cabecera de la tarjeta |
| Logo URL            | Hueco de logo encima del título del formulario |
| CSS Personalizado   | Toda la tarjeta (hoja cargada aparte, sin mezclarse con el CSS del sistema) |
| Header HTML         | Bloque propio entre el contador y el formulario |
| Footer HTML         | Bloque propio al final de la tarjeta, debajo del formulario |

## Qué admiten la cabecera y el pie (y qué se retira)

La cabecera y el pie admiten **etiquetas de formato sencillas**: `p`, `h1`–`h6`, `span`, `div`,
`strong`/`b`, `em`/`i`, `u`, `s`, `small`, `ul`/`ol`/`li`, `br`, `hr`, `blockquote`, `a` e `img`.
En los enlaces se aceptan direcciones `http:`, `https:` o `mailto:`; en las imágenes, solo rutas de
este mismo servidor (`/uploads/...`). Los estilos en línea admiten propiedades inofensivas de texto
y caja (color, fondo, tamaño/tipo de letra, alineación, márgenes, anchos…) y se aplican por la vía
segura del navegador; propiedades que podrían tapar o manipular la página (`position`, `z-index`,
`transform`, `background-image`, `opacity`…) se descartan.

**Se retira por seguridad, sin excepción:** `<script>`, `<style>`, `<iframe>`, `<object>`, `<embed>`,
`<form>`, `<input>`, `<button>`, `<svg>`, `<math>`, comentarios HTML y cualquier atributo de eventos
(`onclick`, `onerror`…). Un enlace con `javascript:` pierde el enlace (queda el texto). Todo lo que
llegue al visitante pasa primero por el saneado del servidor (colores y rutas válidos, tamaños
acotados) y luego por la lista blanca del navegador (`SafeHtml`): lo que no esté en la lista no
existe. Si la marca de un evento no carga o está vacía, el registro se ve exactamente como siempre.

## Notas
- Los cambios solo afectan a este evento, no al sistema completo
- El CSS personalizado se sirve por su propia ruta (`/api/brand/<evento>/custom.css`), saneado y con
  caché pública de 5 minutos; los cambios pueden tardar ese minuto en verse
- El header y el footer aparecen en el formulario de registro público
- Si algo de la marca no pasa el filtro (un color mal escrito, un logo externo, una hoja peligrosa),
  **no se rompe nada**: ese valor se ignora y el resto de la marca se aplica igual

## Ver también
- [Configurar evento](../01-eventos/02-configurar-evento.md)
- [Landing invitación](../08-integraciones/02-landing-qr.md)
