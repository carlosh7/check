# Migraciones — estado real (v12.44.859)

- `001_baseline_schema.sql` es SOLO documentación: todo su contenido está comentado y
  describe el esquema base que de verdad crea `src/utils/schema.js` en el arranque.
- `002_f4_features.js` se jubiló el 2026-12-30 (auditoría 2026-12-28, M6) moviéndolo a
  `docs/legacy/migrations/002_f4_features.js`: duplicaba DDL que ya vive en `schema.js`
  y su única diferencia (añadir `parent_guest_id` con `REFERENCES guests(id)`) es justo
  la clave foránea que el sistema elimina hoy con `rebuildGuestFkTables`.
- El mecanismo real: `schema.js` (esquema idempotente en cada arranque) + `user_version`
  como sello + `src/utils/migrate.js` (llamado por `server.js`) para futuros `.sql`/`.js`
  que se suelten aquí y no estén registrados en `_migrations`. NO editar `001` como si
  fuera ejecutable: es referencia.
