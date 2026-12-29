# Google Sheets

> **Versión:** v12.44.631+ | **Módulo:** Integraciones

## ¿Para qué sirve?
Sincronizar los invitados de un evento con una hoja de cálculo de Google Sheets. Puedes exportar los datos para tenerlos en tu Google Drive o importar una lista desde Sheets.

## Requisitos previos
- [ ] Cuenta de Google con acceso a Google Sheets
- [ ] Credenciales OAuth configuradas en el sistema

## Pasos

### Exportar a Google Sheets
1. Ve a **Configuración del Evento** > pestaña **"Google"**
2. Haz clic en **"Autorizar Google"** para conectar tu cuenta
3. Selecciona **"Exportar a Sheets"**
4. Los invitados se copian a una hoja nueva en tu Google Drive

### Importar desde Google Sheets
1. Ve a **Configuración del Evento** > pestaña **"Invitados"**
2. Haz clic en **"Importar desde Sheets"**
3. Los datos se importan y los duplicados se omiten

### Sincronización automática
Puedes configurar la sincronización para que ocurra automáticamente cada cierto tiempo. Los cambios en Check Pro se reflejan en la hoja de Sheets.

## Ver también
- [Importar invitados](../02-invitados/01-importar.md)

## Novedades de la versión 12.44.857
- Las **cuentas de Google de una empresa** solo las ven, renombran o borran sus miembros y los administradores.
- Un evento solo se puede vincular a una cuenta de Google **propia** o de una de tus empresas.
- Si el permiso de la cuenta se vence, la app anula el permiso de **esa** cuenta (antes buscaba la cuenta equivocada y el permiso vencido quedaba dando errores).
