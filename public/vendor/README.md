# Vendor auto-alojado (auditoría 2026-12-28, hallazgo M6 — paquete v12.44.858)

Copias exactas, sin modificar, de las librerías que antes venían de jsDelivr. Mismas versiones
que cargaba el CDN: solo se mueven de sitio. Si alguna vez hay que renovar una, descarga la
nueva versión en su propia carpeta de versión, actualiza la tabla y NO toques la antigua.

| Librería | Versión | Ficheros | Origen (jsDelivr) | SHA-256 |
|----------|---------|----------|-------------------|---------|
| SweetAlert2 | 11.14.5 | `sweetalert2/11.14.5/sweetalert2.min.js` (variante SIN CSS embebido) · `sweetalert2.min.css` · `LICENSE.md` | `npm/sweetalert2@11.14.5/dist/sweetalert2.min.js`, `…/dist/sweetalert2.min.css`; licencia de `raw.githubusercontent.com/sweetalert2/sweetalert2/v11.14.5/LICENSE` | `53d2de84…58e42b6` · `a9654cdf…a69bdf9e` |
| jsPDF | 2.5.2 | `jspdf/2.5.2/jspdf.umd.min.js` · `LICENSE` | `npm/jspdf@2.5.2/dist/jspdf.umd.min.js`, `npm/jspdf@2.5.2/LICENSE` | `85ba2cc3…62f6f61a4` |
| jsPDF-AutoTable | 3.8.2 | `jspdf-autotable/3.8.2/jspdf.plugin.autotable.min.js` · `LICENSE.txt` | `npm/jspdf-autotable@3.8.2/dist/jspdf.plugin.autotable.min.js`, `npm/jspdf-autotable@3.8.2/LICENSE.txt` | `27a9c3b6…3322859c` |

- **SweetAlert2**: el JS es la variante normal (`sweetalert2.min.js`), NO `sweetalert2.all.min.js`.
  La variante `all` lleva el CSS embebido y lo inyecta con un `<style>` en línea que la CSP
  bloquea (avisos `Applying inline style violates … "style-src"` en cada prueba de navegador).
  Aquí el CSS va siempre por `<link>`; nunca reemplazar por la variante `all`.
- Las referencias en HTML/JS llevan `?v=<versión de la app>` (cachea y se refresca con el bump,
  no con la versión de la librería, que ya está en la carpeta).
- Licencias: SweetAlert2 MIT (Tristan Edwards & Limon Monte); jsPDF MIT (James Hall);
  jsPDF-AutoTable MIT (Simon Bengtsson).
