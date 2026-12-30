# Vendor auto-alojado (auditoría 2026-12-28, hallazgo M6 — paquete v12.44.858)

Copias exactas, sin modificar, de las librerías que antes venían de jsDelivr. Mismas versiones
que cargaba el CDN: solo se mueven de sitio. Si alguna vez hay que renovar una, descarga la
nueva versión en su propia carpeta de versión, actualiza la tabla y NO toques la antigua.

| Librería | Versión | Ficheros | Origen | SHA-256 |
|----------|---------|----------|--------|---------|
| SweetAlert2 | 11.14.5 | `sweetalert2/11.14.5/sweetalert2.min.js` (variante SIN CSS embebido) · `sweetalert2.min.css` · `LICENSE.md` | `npm/sweetalert2@11.14.5/dist/sweetalert2.min.js`, `…/dist/sweetalert2.min.css`; licencia de `raw.githubusercontent.com/sweetalert2/sweetalert2/v11.14.5/LICENSE` | `53d2de84…58e42b6` · `a9654cdf…a69bdf9e` |
| jsPDF | 2.5.2 | `jspdf/2.5.2/jspdf.umd.min.js` · `LICENSE` | `npm/jspdf@2.5.2/dist/jspdf.umd.min.js`, `npm/jspdf@2.5.2/LICENSE` | `85ba2cc3…62f6f61a4` |
| jsPDF-AutoTable | 3.8.2 | `jspdf-autotable/3.8.2/jspdf.plugin.autotable.min.js` · `LICENSE.txt` | `npm/jspdf-autotable@3.8.2/dist/jspdf.plugin.autotable.min.js`, `npm/jspdf-autotable@3.8.2/LICENSE.txt` | `27a9c3b6…3322859c` |
| Leaflet | 1.9.4 | `leaflet/1.9.4/leaflet.js` · `leaflet.css` · `images/` (completa, el CSS la refiere con rutas relativas) · `LICENSE` | Registro npm: paquete `leaflet@1.9.4` (`registry.npmjs.org/leaflet/-/leaflet-1.9.4.tgz`, sha512 del tarball verificado contra `dist.integrity`, 2026-12-29); ficheros de `package/dist/` + `package/LICENSE` | JS `db49d009…f4e5641a` · CSS `a7837102…147d04c6` |
| Quill | 2.0.2 | `quill/2.0.2/quill.js` · `quill.snow.css` · `LICENSE` | Registro npm: paquete `quill@2.0.2` (`registry.npmjs.org/quill/-/quill-2.0.2.tgz`, sha512 del tarball verificado contra `dist.integrity`, 2026-12-29); ficheros de `package/dist/` + `package/LICENSE` | JS `e6aeee50…b45aefe6` · CSS `6005ac52…b64282d7` |
| html2canvas | 1.4.1 | `html2canvas/1.4.1/html2canvas.min.js` · `LICENSE` | `node_modules/html2canvas/` (dependencia de jspdf, misma versión 1.4.1); md5 cotejado con `npm/html2canvas@1.4.1/dist/html2canvas.min.js` de jsDelivr — idénticos (`d7530aa0b7587e627484c49fdf8f13f2`), 2026-12-29 | `e87e5507…38eab8cb` |
| qrcode-generator | 1.4.4 | `qrcode-generator/1.4.4/qrcode.js` · `LICENSE.md` | Registro npm: paquete `qrcode-generator@1.4.4` (sha512 del tarball verificado contra `dist.integrity`, 2026-12-29). El paquete no trae archivo de licencia (la lleva en la cabecera); el `LICENSE.md` es el del repositorio oficial, tal cual. **Ojo:** `qrcode@1.5.3/build/qrcode.min.js`, la dirección que pedía el billete, no existe (404) — por eso se cambió de librería; la capa `/js/modules/check-qr.js` le pone la misma firma que espera el código | `18ae399f…f1bf1780` |
| ExcelJS (panel) | 4.4.0 | `exceljs/4.4.0/exceljs.min.js` · `LICENSE` | `node_modules/exceljs/dist/exceljs.min.js` (misma versión 4.4.0 que usa el servidor para sus Excel; md5 `cf7ea9b91df5c696fbaa98317aabdf46` idéntico en ambos), 2026-12-30. El panel la carga **bajo demanda**, solo la primera vez que se exporta a XLSX (~0,95 MB): hasta la v12.44.858 la exportación en Excel de la asistencia usaba esta librería sin cargarla y nunca funcionó | `7e49da68…4df742c9` |
| html5-qrcode | 2.3.8 | `html5-qrcode/2.3.8/html5-qrcode.min.js` · `LICENSE` | Registro npm: paquete `html5-qrcode@2.3.8` (sha512 del tarball verificado contra `dist.integrity`, 2026-12-29). El archivo es el mismo que ya cargaba el portal desde jsDelivr (md5 `d88d3200cb547c9e86ee972975561dcd` en ambos). **Ojo:** la ruta `dist/html5-qrcode.min.js`, la que pedía el kiosco, no existe (404): el archivo está en la raíz del paquete | `660b1243…6f8b1d8e` |
| qrcodejs | 1.0.0 | `qrcodejs/1.0.0/qrcode.min.js` · `LICENSE` | Registro npm: paquete `qrcodejs@1.0.0` (sha512 del tarball verificado contra `dist.integrity`, 2026-12-29). Mismo archivo que ya cargaba la página pública desde jsDelivr (md5 `517b55d3688ce9ef1085a3d9632bcb97` en ambos) | `c541ef06…e8484f36` |
| Inter (fuente) | Google Fonts v21, descargada 2026-12-29 | `fonts/inter/inter-variable-latin.woff2` · `inter-variable-latin-ext.woff2` · `LICENSE` | Hoja `css2?family=Inter:wght@300;400;500;600;700;800;900` de `fonts.googleapis.com` pedida con User-Agent de Chrome (sirve la fuente VARIABLE, un woff2 por subconjunto para todos los pesos); subconjuntos `latin` y `latin-ext` tal cual; licencia OFL-1.1 de `raw.githubusercontent.com/rsms/inter/master/LICENSE.txt` | latin `773c6eeb…f4762` · latin-ext `9513e5b3…4be16` |
| Plus Jakarta Sans (fuente) | Google Fonts, descargada 2026-12-29 | `fonts/plus-jakarta-sans/plus-jakarta-sans-variable-latin.woff2` · `…-latin-ext.woff2` · `LICENSE` | Hoja `css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800` (variable, un woff2 por subconjunto); subconjuntos `latin` y `latin-ext`; licencia OFL-1.1 de `raw.githubusercontent.com/tokotype/PlusJakartaSans/master/OFL.txt` | latin `7660bd99…1b7a` · latin-ext `341687ee…2c7e` |
| Manrope (fuente) | Google Fonts, descargada 2026-12-29 | `fonts/manrope/manrope-800-latin.woff2` · `manrope-800-latin-ext.woff2` · `LICENSE` | Hoja `css2?family=Manrope:wght@800` (peso 800, el único que usa el billete); subconjuntos `latin` y `latin-ext`; licencia OFL-1.1 de `raw.githubusercontent.com/google/fonts/main/ofl/manrope/OFL.txt` | latin `3b71630c…bcc42` · latin-ext `cc62c429…2cb5e` |
| Material Symbols Outlined (fuente) | Google Fonts v391, descargada 2026-12-29 (SUBCONJUNTOS generados aquí) | `fonts/material-symbols/material-symbols-outlined-pages.woff2` (solo ligaduras download, error, event, location_on, share, shield_checked — ticket + registro) · `material-symbols-outlined-app.woff2` (136 ligaduras del panel, preparada para index/app-shell) · `LICENSE` | Hoja `css2?family=Material+Symbols+Outlined:wght,FILL@100..700,0..1` (la variable de 1,1 MB que cargaba el billete); subconjunto recortado aquí con fontTools (GSUB solo con esas ligaduras); licencia Apache-2.0 de `raw.githubusercontent.com/google/material-design-icons/master/LICENSE` (NO es OFL) | pages `0927c056…3df6` · app `71173b59…05f3` |

- **SweetAlert2**: el JS es la variante normal (`sweetalert2.min.js`), NO `sweetalert2.all.min.js`.
  La variante `all` lleva el CSS embebido y lo inyecta con un `<style>` en línea que la CSP
  bloquea (avisos `Applying inline style violates … "style-src"` en cada prueba de navegador).
  Aquí el CSS va siempre por `<link>`; nunca reemplazar por la variante `all`.
- **Leaflet**: la carpeta `images/` es obligatoria junto al CSS — `leaflet.css` refiere
  `images/marker-icon.png`, `images/layers.png`, etc. con rutas relativas (iconos de marcador,
  capas y sombra); sin ella los marcadores del mapa salen rotos.
- **Quill**: `quill.snow.css` no refiere ningún recurso externo (sin `url(...)`, sin `@import`;
  la única URL es `https://quilljs.com` en el comentario de cabecera); se copia tal cual
  sin assets adicionales.
- **qrcode-generator** (A27): se carga con `<script src>` normal, y después `/js/modules/check-qr.js`,
  que deja `window.qrcode.toDataURL(…)` y `window.QRCode.toDataURL(…)` con las opciones de siempre
  (`width`, `margin`, `color`, `errorCorrectionLevel`). Nunca volver a pedir el código a
  `api.qrserver.com`: era un servicio de terceros y le viajaba el identificador del asistente.
- **html5-qrcode** (A27): el archivo válido es el de la raíz del paquete. Antes el kiosco pedía
  `dist/html5-qrcode.min.js` (404) y el lector de cámara se quedaba mudo.
- **Fuentes** (Fase 4, v12.44.859): Inter, Plus Jakarta Sans, Manrope y Material Symbols ya no se
  piden a `fonts.googleapis.com` / `fonts.gstatic.com`. Las páginas públicas de `public/html/pages/`
  cargan `/css/fonts.css`, que declara los `@font-face` sobre estos archivos (mismos `unicode-range`
  y `font-display: swap` que servía Google). Material Symbols de `…-outlined-pages.woff2` SOLO trae
  las ligaduras de ticket.html y registro.html: si una página nueva necesita otro icono, hay que
  regenerar el subconjunto (y su huella en tests/hardening-fuentes-2026-12-30.test.js). La variante
  `…-outlined-app.woff2` (136 ligaduras del panel) quedó preparada para `index.html` y
  `app-shell.html`, que aún cargan la fuente de Google (lo ajusta el coordinador). Las huellas md5
  de todos los woff2 están fijadas en ese test.
- **Renovar una fuente**: repetir la descarga con User-Agent de Chrome, guardar el woff2 en su
  carpeta, actualizar fila y huellas. Son archivos de datos: copiarlos, nunca ejecutarlos.
- Las referencias en HTML/JS llevan `?v=<versión de la app>` (cachea y se refresca con el bump,
  no con la versión de la librería, que ya está en la carpeta).
- Licencias: SweetAlert2 MIT (Tristan Edwards & Limon Monte); jsPDF MIT (James Hall);
  jsPDF-AutoTable MIT (Simon Bengtsson); Leaflet BSD-2-Clause (Vladimir Agafonkin);
  Quill BSD-3-Clause (Juraj Sukala & contributors); html2canvas MIT (Niklas von Hertzen);
  qrcode-generator MIT (Kazuhiko Arase); html5-qrcode Apache-2.0 (mebjas);
  qrcodejs MIT (davidshimjs, sobre qrcode-generator de Kazuhiko Arase).
