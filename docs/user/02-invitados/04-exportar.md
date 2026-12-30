# Exportar invitados

> **Versión:** v12.44.0+ | **Módulo:** Invitados

## ¿Para qué sirve?
Descargar la lista de invitados en diferentes formatos para su uso externo.

## Requisitos previos
- [ ] Evento con invitados registrados

## Pasos
1. Ve a **Configuración del Evento** > pestaña **"Invitados"**
2. Haz clic en **"Exportar"**
3. Selecciona el formato deseado:

| Formato | Extensión | Para qué usarlo |
|---------|-----------|-----------------|
| **Excel** | .xlsx | Abrir en Excel, Google Sheets o LibreOffice |
| **CSV** | .csv | Importar a otros sistemas, CRM o bases de datos |
| **PDF** | .pdf | Imprimir listado físico o compartir |

4. El archivo se descarga automáticamente

## Datos incluidos
La exportación incluye: nombre, email, teléfono, empresa, categoría, estado, fecha de registro, y estado de check-in.

## Exportar gafetes
Además del listado, puedes generar **gafetes identificativos** con código QR:
1. Ve a la pestaña **"Badges"** del evento
2. Personaliza el diseño (elementos, fondo, tamaño)
3. Descarga en PDF

## Nota v12.44.859 — nombres que empiezan por `=`, `+`, `-` o `@`
Si un invitado (o un jugador de ruleta, trivia, quiz, encuesta, etc.) apunta su nombre empezando
por `=`, `+`, `-` o `@`, el archivo exportado le pone **un apóstrofo delante** (`'=...`). Eso evita
que Excel o LibreOffice lo interprete como una **fórmula** al abrir el archivo (antes, un nombre
como `=HYPERLINK(...)` se convertía en un enlace vivo). El texto se ve tal cual en Excel; si abres
el archivo con el Bloc de notas, verás el apóstrofo al principio de esa celda. Los importes
negativos reales (por ejemplo `-5` como número) no llevan apóstrofo: solo el texto que empieza por
esos caracteres. **Esto vale también para las exportaciones hechas desde el propio panel**
(botonera Exportar del evento, listado de asistentes en CSV y su versión Excel/XLSX): todas pasan
por la misma protección del navegador (`csv-safe.js`).

## Ver también
- [Importar invitados](01-importar.md)
- [Check-in](02-checkin.md)
