# Google Sheets (sincronización del evento)

> **Versión:** v12.44.863 | **Módulo:** Configuración del evento → Negocio → Google Sheets

## ¿Para qué sirve?
Sincronizar los invitados de un evento con una hoja de cálculo de Google Sheets. Puedes exportar los datos para tenerlos en tu Google Drive o importar una lista desde Sheets.

## Requisitos previos
- [ ] Cuenta de Google **conectada** (por empresa en Sistema → Google Sheets, o tu cuenta personal en Sistema → Perfil): ver [Conectar Google](03-google-sheets.md)
- [ ] Credenciales OAuth configuradas en el sistema (las hace un administrador, también desde Sistema → Google Sheets)

## Pasos

> **v12.44.863:** los pasos de abajo estaban escritos con botones que hoy no existen
> («Autorizar Google», «Exportar a Sheets», pestaña "Google" y pestaña "Invitados").
> La conexión de cuentas y la exportación/importación viven en otras pantallas; estos
> son los pasos reales. El detalle completo está en [Conectar Google](03-google-sheets.md).

### Exportar a Google Sheets
1. Conecta primero una cuenta: **Sistema → Integraciones → Google Sheets** (cuenta de empresa) o **Sistema → Equipo y Acceso → Perfil → Mi cuenta Google** (cuenta personal). Ver [Conectar Google](03-google-sheets.md).
2. Abre el evento y ve a **Configuración del Evento** → grupo **Negocio** → pestaña **"Google Sheets"**.
3. Elige la cuenta en **Cuenta Google** y pulsa **Guardar configuración**.
4. Pulsa **"Exportar ahora"**: los invitados se copian a la hoja «Nombre del evento - Invitados», dentro de la carpeta del evento en tu Google Drive (junto a los PDF de reporte y gafetes).

### Importar desde Google Sheets
1. Exporta una vez si aún no existe la hoja del evento (la importación lee esa hoja).
2. En la misma pestaña **"Google Sheets"** del evento, pulsa **"Importar desde Sheets"** y confirma.
3. Los datos se importan y los duplicados se omiten. Requiere que el evento tenga asignada una **cuenta de empresa** (no la personal).

### Sincronización automática
En esa misma pestaña eliges el **Modo de sincronización**: *Manual*, *Por check-in* (exporta al registrar entradas) o *Programado* (cada cierto tiempo, de 5 a 1440 minutos). Los cambios en Check Pro se reflejan en la hoja de Sheets.

## Ver también
- [Conectar Google (cuenta, Sheets y Calendar)](03-google-sheets.md)
- [Importar invitados](../02-invitados/01-importar.md)

## Novedades de la versión 12.44.857
- Las **cuentas de Google de una empresa** solo las ven, renombran o borran sus miembros y los administradores.
- Un evento solo se puede vincular a una cuenta de Google **propia** o de una de tus empresas.
- Si el permiso de la cuenta se vence, la app anula el permiso de **esa** cuenta (antes buscaba la cuenta equivocada y el permiso vencido quedaba dando errores).
