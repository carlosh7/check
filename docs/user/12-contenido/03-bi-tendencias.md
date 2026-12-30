# BI: tendencias y exportación

**Sistema → BI**
- Las tarjetas de **tendencia** comparan el periodo actual vs el anterior (crecimiento de invitados y check-ins).
- **⬇ JSON / ⬇ CSV**: exporta el dashboard completo con los datos del periodo seleccionado.

## Qué cuentan las cifras (v12.44.859)

- Todas las cifras de invitados y check-ins (tarjetas, gráficas, tendencias y export) suman la base
  general **y** la base de datos propia de cada evento, contando a cada persona una sola vez.
- Si al calcular una cifra una base de datos de evento no puede abrirse o consultarse, la estadística
  no se rompe: esa base se omite, el aviso queda en el registro del sistema y la respuesta se marca
  con `parcial: true` (indicador técnico; en pantalla la cifra sigue siendo la de las bases sanas).
- El **CSV** del export incluye ahora, además de las métricas y la serie por fecha: la tabla de
  eventos con más invitados y el listado de registros del periodo (hasta 200 filas). Los nombres de
  evento e invitado se neutralizan al exportar para que Excel no los ejecute como fórmulas (un
  nombre que empiece por `=`, `+`, `-` o `@` sale con un apóstrofo delante).
