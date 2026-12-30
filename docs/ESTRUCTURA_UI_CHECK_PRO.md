# 📊 ESTRUCTURA COMPLETA DEL SITIO CHECK PRO - FLUJO UI

> **Nota de estado (v12.44.863, 2026-12-30).** Este documento se escribió con la **v12.28.3**
> (marzo de 2026) y describe el panel de aquella época. No se ha reescrito: lo que sigue al
> apartado de abajo es el original, útil como instantánea histórica. Para la estructura de HOY,
> lee **«Vistas añadidas o cambiadas desde que se escribió este documento»** justo debajo.

## Vistas añadidas o cambiadas desde que se escribió este documento

Inventario sacado del código actual: `public/html/app-shell.html` (vistas y sub-pestañas),
`public/html/pages/` (páginas públicas) y `public/js/app.js`.

### Lo que NO cambió

- Sigue siendo una sola aplicación de página única: `index.html` (acceso) + `app-shell.html`
  (panel). Las cuatro vistas del shell son las mismas cuatro: `view-my-events`,
  `view-admin`, `view-event-config` y `view-system`.

### Cambios de organización

- **El menú lateral ya no tiene «Pre-Registros» ni «Encuestas» como secciones propias.** Hoy
  es: **Mis Eventos, Dashboard, Configuración, Juegos y Sistema**. Lo que el documento original
  describía como vistas 5 (Pre-Registros) y 6 (Encuestas) vive ahora como sub-pestañas de la
  **Configuración del evento**: «Pre-Reg» y «Encuestas».
- **Las sub-pestañas de Configuración y Sistema se organizan en grupos** (botones de grupo que
  abren su fila de pestañas: «👥 Participantes», «✨ Experiencia», … en Configuración;
  «👥 Equipo y Acceso», «🗂️ Datos y Legal», … en Sistema).

### Configuración del evento — sub-pestañas actuales (6 grupos)

| Grupo | Sub-pestañas (`data-tab`) |
|-------|---------------------------|
| 👥 Participantes | Personal (`staff`), Pre-Reg (`pre-registrations`), Categorías (`categories`), Formulario (`reg-fields`), Networking (`network`) |
| ✨ Experiencia | Agenda (`agenda`), Encuestas (`surveys`), Sorteos (`wheel`), Quiz (`quiz`), Promociones (`promos`), Juegos (`gamification`), Álbum (`album`), Certificados (`certificates`) |
| 🏛️ Formato | Sesiones (`sessions`), Planos (`seatmaps`), Gafete (`badge`), Ponentes (`speakers`), Branding (`branding`) |
| 📣 Comunicación | Mailing (`email`), Automatizaciones (`automation`) |
| 💼 Negocio | Presupuesto (`budget`), Cupones (`coupons`), Sponsors (`sponsors`), Google Sheets (`google`), Propuestas (`proposals`) |
| ⚙️ Avanzado | Ajustes (`settings`), Inteligencia (`intelligence`), Plugins (`plugins`) |

### Sistema — sub-pestañas actuales (6 grupos)

| Grupo | Sub-pestañas (`data-tab`) |
|-------|---------------------------|
| 👥 Equipo y Acceso | Equipo (`users`), Empresas (`groups`), Clientes (`clients`), Tenants (`tenants`), Perfil (`account`) |
| 🗂️ Datos y Legal | DB (`db`), Legales (`legal`), Compliance (`compliance`), Actividad (`activity`) |
| 📣 Comunicación | Email (`email`), Push (`push-adv`), SMS (`sms`), WhatsApp (`whatsapp`) |
| 🔗 Integraciones | Google Sheets (`google`), Espacios (`venues`), Webhooks (`webhooks`), API Keys (`api-keys`), Tienda (`ecommerce`), CRM (`crm-sync`) |
| 📊 Inteligencia | BI (`bi`), Seguridad IA (`ai-security`) |
| 🛠️ Operaciones | Salud & Ops (`ops`), Marketplace (`marketplace`) |

### Páginas públicas (carpeta `public/html/pages/` — no existían en marzo)

20 páginas servidas fuera del panel: `landing.html`, `registro.html`, `kiosk.html`,
`portal.html`, `ticket.html`, `calendar.html`, `survey.html`, `quiz.html`, `trivia.html` (+ su
variante `-play`), `slot.html` (+ `-play`), `raspa.html` (+ `-play`), `fortuna.html` (+
`-play`), `wheel.html` y las tres legales `legal-terminos.html`, `legal-privacidad.html`,
`legal-cookies.html`. Las librerías que usan van auto-alojadas en `public/vendor/` (desde la
v12.44.858 no se carga nada de CDN).

### Estructura técnica (datos que quedaron viejos en el original)

- `public/js/app.js` tiene hoy **≈22.600 líneas** (el original decía 8.244) y hay módulos en
  `public/js/modules/` y `public/js/pages/`.
- La versión del `package.json` hoy es **12.44.863** (el original decía 12.28.3).
- El panel carga sus iconos con la fuente *Material Symbols* auto-alojada (sin Google Fonts).

---

## 🏠 PANTALLA DE LOGIN
```
📱 Login (index.html)
├── Email: admin@check.com
├── Password: admin123
└── Botón: "Entrar al Panel"
```

---

## 🎯 DASHBOARD PRINCIPAL (app-shell.html)

### 🔷 SIDEBAR (Navegación Principal)
```
📊 SIDEBAR IZQUIERDO
├── 🏠 Mis Eventos
├── 📊 Panel Admin
├── ⚙️ Config. Evento
├── 🔧 Sistema
├── 📝 Pre-Registros
└── 📋 Encuestas
```

---

## 📋 VISTAS PRINCIPALES

### 1. 🏠 MIS EVENTOS (`view-my-events`)
```
📋 LISTA DE EVENTOS
├── Header: "Mis Eventos" + Botón "Nuevo Evento"
├── Grid de tarjetas de eventos (3 columnas)
│   ├── 🎯 Evento 1
│   ├── 🎯 Evento 2
│   └── 🎯 Evento 3...
└── Cada tarjeta:
    ├── Nombre del evento
    ├── Fecha y ubicación
    ├── Botón "Editar"
    └── Botón "Ver Panel"
```

### 2. 📊 PANEL ADMIN (`view-admin`) - **PARA EVENTO ESPECÍFICO**
```
🎯 PANEL DE CONTROL DEL EVENTO
├── Header:
│   ├── Logo + Nombre del evento
│   ├📍 Ubicación
│   ├── 🕐 Hora Local
│   └── ⏱️ Countdown
├── NAVEGACIÓN:
│   └── 👥 Invitados (única pestaña visible)
└── CONTENIDO:
    └── 👥 LISTA DE ASISTENTES
        ├── Barra de búsqueda
        ├── Tabla con columnas:
        │   ├── Invitado/Información
        │   ├── Organización
        │   ├── Estado (centro)
        │   └── Acciones (derecha)
        └── Datos cargados dinámicamente
```

### 3. ⚙️ CONFIGURACIÓN DEL EVENTO (`view-event-config`) - **PARA EVENTO ESPECÍFICO**
```
⚙️ CONFIGURACIÓN COMPLETA
├── Header:
│   ├── Logo + Nombre del evento
│   └── "Configuración del Evento"
├── NAVEGACIÓN HORIZONTAL:
│   ├── 👥 Personal Asignado
│   ├── 📧 Email del Evento
│   ├── 📋 Agenda
│   ├── 🎰 Ruleta de Sorteos
│   └── ⚙️ Configuración
└── CONTENIDO POR PESTAÑA:

    A. 👥 PERSONAL ASIGNADO
    ├── Header: "Personal Asignado" + Botones "Vincular Existente" y "Registro Rápido"
    ├── Tabla de staff con:
    │   ├── Colaborador
    │   ├── Rol en Sistema (centro)
    │   └── Acciones (derecha)
    └── Barra de búsqueda

    B. 📧 EMAIL DEL EVENTO
    ├── Header: "Email del Evento" + Botón "Guardar Configuración"
    ├── Configuración SMTP:
    │   ├── Habilitar emails automáticos (checkbox)
    │   ├── Servidor SMTP, Puerto, Usuario, Contraseña
    │   ├── Nombre Remitente, Email Remitente
    └── Plantillas de Email:
        ├── Lista de plantillas
        └── Botón "Nueva Plantilla"

    C. 📋 AGENDA
    ├── Header: "Agenda del Evento" + Botón "Agregar Punto"
    └── Lista de la Agenda:
        └── "Cargando agenda..."

    D. 🎰 RULETA DE SORTEOS
    ├── Header: "Ruleta de Sorteos" + Botón "Nueva Ruleta"
    ├── Lista de ruletas:
    │   └── "Cargando ruletas..."
    └── EDITOR DE RULETA (oculto):
        ├── Configuración (tipo, segmentos, color)
        ├── Vista previa
        ├── Segmentos (lista editable)
        └── Botones "Cancelar" / "Guardar Ruleta"

    E. ⚙️ CONFIGURACIÓN
    ├── Header: "Configuración del Evento" + Botón "Guardar Cambios"
    ├── Formulario completo:
    │   ├── DATOS BÁSICOS:
    │   │   ├── Nombre del Evento *
    │   │   ├── Ubicación
    │   │   ├── Fecha Inicio *
    │   │   ├── Fecha Fin
    │   │   └── Descripción
    │   ├── REGISTRO DE INVITADOS:
    │   │   ├── Título de Registro
    │   │   ├── Mensaje de Bienvenida
    │   │   ├── Mensaje de Éxito
    │   │   ├── Política de Privacidad
    │   │   └── Campos requeridos (Teléfono, Organización, Cargo)
    │   └── Botones: "Cancelar" / "Guardar Cambios"
```

### 4. 🔧 SISTEMA (`view-system`)
```
🔧 SISTEMA GENERAL
├── NAVEGACIÓN VERTICAL:
│   ├── 👥 Equipo
│   ├── 🏢 Empresas
│   ├── ⚖️ Legales
│   ├── 📧 Emails
│   └── 👤 Mi Perfil
└── CONTENIDO POR PESTAÑA:

    A. 👥 EQUIPO
    ├── Header: "Gestión de Equipo" + Botón "Añadir Colaborador"
    └── Tabla de usuarios:
        ├── Colaborador
        ├── Rol
        ├── Estado (centro)
        └── Acciones (derecha)

    B. 🏢 EMPRESAS
    ├── Header: "Gestión de Empresas" + Botón "Registrar Empresa"
    └── Tabla de organizaciones:
        ├── Organización
        ├── Contacto
        ├── Estado (centro)
        └── Acciones (derecha)

    C. ⚖️ LEGALES
    ├── Política de Privacidad (editor)
    │   └── Botón "Guardar Política"
    └── Términos del Servicio (editor)
        └── Botón "Guardar Términos"

    D. 📧 EMAILS
    ├── NAVEGACIÓN HORIZONTAL:
    │   ├── Configuración
    │   ├── 📧 Cuentas
    │   ├── 📢 Campañas
    │   ├── Buzón
    │   ├── Mailing
    │   └── Plantillas
    └── CONTENIDO:
        • Configuración SMTP/IMAP
        • Guía Anti-Spam (SPF, DKIM, DMARC)
        • Cuentas de Email
        • Campañas de Email
        • Buzón de Entrada
        • Mailing (envío masivo)
        • Plantillas de Email

    E. 👤 MI PERFIL
    ├── Notificaciones Push
    ├── Información Personal:
    │   ├── Nombre, Teléfono, Email
    │   ├── Empresa asignada
    │   └── Botón "Actualizar Perfil"
    └── Seguridad:
        ├── Contraseña actual
        ├── Nueva contraseña
        └── Botón "Cambiar Contraseña"
```

### 5. 📝 PRE-REGISTROS (`view-pre-registrations`)
```
📝 PRE-INSCRIPCIONES
├── Header: "Pre-registros"
└── Tabla de pre-inscripciones:
    ├── Nombre
    ├── Email
    ├── Estado (centro)
    └── Acciones (derecha)
```

### 6. 📋 ENCUESTAS (`view-survey-manager`)
```
📋 ENCUESTA QR
├── Header: "Encuesta QR"
└── Lista de preguntas:
    └── (Cargando preguntas...)
```

---

## 🎭 MODALES (Fuera del app-container)

### 1. 📋 MODAL EVENTO COMPLETO (`modal-event-full`)
```
🎯 CREAR/EDITAR EVENTO
├── Header: "Nuevo Evento - Configuración Completa"
├── Formulario completo (igual que pestaña ⚙️ Configuración)
└── Botones: "Cancelar" / "Guardar"
```

### 2. 🏢 MODAL EMPRESA (`modal-company`) - **NUEVO**
```
🏢 GESTIÓN DE EMPRESA
├── Header: "Gestión de Empresa"
├── Formulario:
│   ├── Nombre de la empresa *
│   ├── Descripción
│   ├── Email
│   ├── Teléfono
│   └── Estado (Activo/Inactivo)
└── Botón: "Guardar"
```

---

## 🔗 FLUJO DE NAVEGACIÓN TÍPICO

```
1. LOGIN → MIS EVENTOS (automático)
   ↓
2. MIS EVENTOS → PANEL ADMIN (clic en "Ver Panel" de un evento)
   ↓
3. PANEL ADMIN → CONFIGURACIÓN DEL EVENTO (sidebar)
   ↓
4. CONFIGURACIÓN DEL EVENTO → Navegar entre pestañas:
   ├── 👥 Personal Asignado
   ├── 📧 Email del Evento
   ├── 📋 Agenda
   ├── 🎰 Ruleta de Sorteos
   └── ⚙️ Configuración
   ↓
5. CONFIGURACIÓN DEL EVENTO → SISTEMA (sidebar)
   ↓
6. SISTEMA → Navegar entre pestañas:
   ├── 👥 Equipo
   ├── 🏢 Empresas
   ├── ⚖️ Legales
   ├── 📧 Emails
   └── 👤 Mi Perfil
   ↓
7. SISTEMA → PRE-REGISTROS (sidebar)
   ↓
8. PRE-REGISTROS → ENCUESTAS (sidebar)
   ↓
9. Cualquier vista → MIS EVENTOS (sidebar)
```

---

## 🎨 ESTRUCTURA TÉCNICA

```
📁 PUBLIC/
├── 📁 html/
│   └── app-shell.html (ESTRUCTURA COMPLETA)
├── 📁 js/
│   ├── app.js (LÓGICA PRINCIPAL - 8244 líneas)
│   └── 📁 src/frontend/
│       ├── utils.js
│       └── api.js
├── 📁 css/
│   ├── styles.css
│   └── modern.css
└── 📁 uploads/ (imágenes)

📁 SRC/ (backend)
📁 NODE_MODULES/
📄 package.json (v12.28.3)
📄 server.js
📄 index.html (LOGIN)
```

---

## 🔧 FUNCIONALIDADES CLAVE IMPLEMENTADAS

1. **✅ Autenticación JWT** - Token persistente en localStorage
2. **✅ Navegación SPA** - Sin recargas de página
3. **✅ Carga dinámica** - Datos en tiempo real para cada vista
4. **✅ Sidebar responsive** - Expandible/colapsable
5. **✅ Tema oscuro** - Configurable
6. **✅ Versionado** - Cache busting con query strings
7. **✅ Event delegation** - Para elementos dinámicos
8. **✅ Modales** - Para formularios complejos
9. **✅ Validación** - Formularios con feedback
10. **✅ Logs detallados** - Para debugging

---

## 🚀 ESTADO ACTUAL

**✅ COMPLETADO:**
- Todas las vistas tienen contenido completo
- Navegación funcional entre todas las secciones
- Botones de Configuración del Evento funcionando
- Modal de empresa agregado (fix error openCompanyModal)
- Cache busting implementado

**🔍 PARA VERIFICAR:**
- Carga de datos dinámicos en cada vista
- Funcionalidad específica de cada módulo
- Integración con backend API
- Edge browser compatibility (localStorage wrapper existe)

**📱 RESPONSIVE:** Todas las vistas usan Tailwind CSS con diseño responsive

---

## 📝 VERSIONES

- **v12.28.3** - Fix caché y error openCompanyModal + agregar modal de empresa
- **v12.28.2** - Fix botones de navegación en Configuración del Evento + restaurar contenido completo
- **v12.28.1** - Restaurar contenido completo de vistas desde backup
- **v12.28.0** - Fix crítico - estructura HTML rota en app-shell.html

---

**Última actualización:** 27 de marzo de 2026  
**Estado:** ✅ Completamente funcional con estructura UI coherente y flujo de navegación intuitivo.