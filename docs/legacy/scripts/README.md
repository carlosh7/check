# Scripts jubilados (v12.44.859, auditoría 2026-12-28, M6)

Estos tres scripts trabajaban sobre `<repo>/check_app.db`, una base que la aplicación NUNCA
usa (esa ruta no existe) y que nadie llamaba (ni `package.json`, ni Docker, ni hooks). Se
jubilaron el 2026-12-30 moviéndolos aquí sin modificarlos.

- `run_migrations.js` — sistema de migraciones propio con tabla `schema_migrations` sobre
  `check_app.db`. Nunca se aplicó a datos reales.
- `migrations_catchup.js` — registraba como «aplicadas» esas mismas migraciones fantasma.
- `create_indexes.js` — creaba índices sobre la misma base inexistente.

El mecanismo real de esquema/migraciones hoy es otro y vive en el arranque de la app:
`src/utils/schema.js` crea/actualiza el esquema de forma idempotente (`CREATE TABLE IF NOT
EXISTS` + columnas añadidas con `addColumnIfMissing`), `database.js` fija `user_version`
como sello informativo y `src/utils/migrate.js` (al que llama `server.js`) aplica lo que
hubiera en `migrations/`. No ejecutar estos archivos: operan sobre una base que no existe.
