# Check Pro | Sistema de Gestión de Eventos

Una aplicación web moderna y elegante para la gestión y registro de invitados en eventos. Diseñada con un enfoque en la estética premium y la facilidad de uso.

## ✨ Características

- **Diseño Premium**: Interfaz moderna con efectos de glassmorphism y animaciones sutiles.
- **Modo Oscuro/Claro**: Soporte completo para temas visuales.
- **Importación de Datos**: Capacidad para importar listas de invitados desde archivos Excel (.xlsx, .xls) y CSV.
- **Contenedorizado**: Listo para ser desplegado con Docker.
- **Responsive**: Totalmente adaptable a dispositivos móviles y escritorio.
- **Seguridad**: Contraseñas hasheadas con bcrypt, CORS configurable, rate limiting.

## 🚀 Tecnologías Utilizadas

- **Backend**: Node.js + Express
- **Base de datos**: SQLite (better-sqlite3)
- **Frontend**: HTML5, CSS3, JavaScript (ES6+)
- **Tiempo real**: Socket.io
- **Procesamiento Excel**: ExcelJS
- **Generación QR**: qrcode
- **Seguridad**: bcryptjs, helmet, express-rate-limit
- **Docker & Docker Compose**

## 🛠️ Cómo Ejecutar

### 🚀 Instalación Automática (Recomendada)

Para una instalación completamente automática, simplemente:

1. **Clona el repositorio:**
   ```bash
   git clone https://github.com/carlosh7/check.git
   cd check
   ```

2. **Ejecuta el script de configuración:**
   - **Windows:** Haz doble clic en `setup.bat`
   - **Linux/Mac:** Ejecuta `node setup.js`

El script automático hará todo por ti:
- ✅ Verificará que Node.js esté instalado
- ✅ Creará el archivo `.env` si no existe
- ✅ Instalará todas las dependencias
- ✅ Inicializará la base de datos
- ✅ Iniciará el servidor automáticamente
- 🧙 Al abrir la app por primera vez, el **asistente de primer arranque** te pedirá crear la cuenta de administrador (sin credenciales precargadas)

### 🔧 Instalación Manual

Si prefieres hacerlo manualmente:

```bash
# Clonar repositorio
git clone https://github.com/carlosh7/check.git
cd check

# Instalar dependencias
npm install

# Copiar variables de entorno
cp .env.example .env

# Iniciar servidor
npm start
```

### 🐳 Instalación con Docker (Recomendada)

Para una instalación con Docker (receta única, v12.44.858, auditoría 2026-12-28, B6/M12):

```bash
# 1. Clonar repositorio
git clone https://github.com/carlosh7/check.git
cd check

# 2. Crear el .env (OBLIGATORIO: sin él el arranque falla) y rellenar los secretos
cp .env.example .env

# 3. Construir y ejecutar
docker compose up -d --build
```

El contenedor hará el resto automáticamente:
- ✅ Construirá la imagen con todas las dependencias
- ✅ Inicializará la base de datos automáticamente
- ✅ Publicará la app SOLO en `127.0.0.1` del host, puerto 13000 por defecto (variable `HOST_PORT`; M12: nunca `3000:3000` abierto a todas las interfaces)

**Primer acceso (seguro por defecto):**
- **URL:** http://localhost:13000
- La app detecta que no hay usuarios y muestra el **asistente de primer arranque**: creas ahí tu cuenta de administrador con contraseña fuerte (mínimo 10 caracteres, mayúscula, minúscula y número).
- **No existen credenciales precargadas.** Las antiguas (`admin@check.com`/`admin123`) fueron retiradas en v12.44.802 y están prohibidas como contraseña nueva.
- Alternativa headless: define `ADMIN_EMAIL` y `ADMIN_PASSWORD` en el entorno y el primer arranque creará ese admin sin wizard.

Para más detalles, consulta [DOCKER_INSTALL.md](DOCKER_INSTALL.md).

### 🚀 Despliegue

Hay **una sola receta de despliegue** (v12.44.858, auditoría 2026-12-28, B6/M12):

- **Plantilla única:** el `docker-compose.yml` de la raíz del repositorio, fiel en forma
  al de producción (`/opt/check/docker-compose.yml` del servidor): el puerto solo se
  publica en `127.0.0.1` (default del host: 13000), mismos volúmenes, mismo usuario
  (`10001:10001`), healthcheck a `/api/health` y límites 1G / 1 CPU. Los secretos van en
  el `.env` (obligatorio, se copia de `.env.example`), nunca dentro del YAML.
- **Publicación del día a día:** `scripts/qa/deploy.sh` — respalda código y bases en el
  servidor, copia solo los archivos que cambiaron, compara huellas y reinicia el
  contenedor esperando a que esté sano.
- **Documento único de la receta** (arranque, ciclo de trabajo y reconstrucción de la
  imagen): [WORKFLOW.md](WORKFLOW.md).
- Las antiguas plantillas de Portainer (`portainer-stack.yml`, `portainer-stack-v2.yml`)
  y `nginx-stack.yml` **están retiradas**: quedan como referencia histórica en
  `docs/legacy/deploys/` y no deben usarse (publicaban `3000:3000` a todas las
  interfaces y usaban volúmenes y mecanismo distintos a producción).
- El endpoint de auto-deploy con webhook (`/api/deploy/webhook`) sigue existiendo en la
  aplicación, pero su flujo original (redeploy del stack de Portainer al llegar un push
  de GitHub) pertenecía a la receta retirada; hoy el despliegue oficial es
  `scripts/qa/deploy.sh`. La guía del endpoint está en
  [docs/user/07-administracion/08-auto-deploy.md](docs/user/07-administracion/08-auto-deploy.md).

### Acceso

Abre tu navegador en: `http://localhost:13000` (puerto del host por defecto de la plantilla única; cámbialo con `HOST_PORT` en el `.env`)

## 🔐 Seguridad

### Configuración de Variables de Entorno

Crea un archivo `.env` basado en `.env.example` (obligatorio para el despliegue con
Docker; sin `.env` el arranque falla):

```env
HOST_PORT=13000
PORT=3000
JWT_SECRET=genera_una_clave_unica
ALLOWED_ORIGINS=http://localhost:13000
```

`PORT` es el puerto INTERNO del contenedor (lo fija la plantilla en 3000, como
producción); `HOST_PORT` es el que se abre en el host, solo en `127.0.0.1`.
`ALLOWED_ORIGINS` debe incluir la URL con la que abres la app en el navegador.

### Credenciales de Administrador

> [!NOTE]
> Desde **v12.44.802 no existen credenciales por defecto**: en una instalación nueva, el **asistente de primer arranque** crea la cuenta de administrador con la contraseña que tú elijas (política: mínimo 10 caracteres, mayúscula, minúscula y número; las contraseñas públicas/conocidas se rechazan siempre).

Política aplicada en todos los flujos que fijan contraseña (wizard, registro, recuperación, cambio de contraseña, alta de usuarios):
- Mínimo **10 caracteres**, con al menos una **mayúscula**, una **minúscula** y un **número**.
- Las contraseñas expuestas en el repositorio (`admin123`, `changeme123`) están **prohibidas permanentemente** como contraseña nueva.

Para cambiar tu contraseña después:
1. Inicia sesión como administrador
2. Ve a Configuración > Mi Cuenta
3. Cambia la contraseña (debe cumplir la política)

## 📁 Estructura del Proyecto

```
├── index.html          # Página principal (login)
├── app-shell.html      # Aplicación principal (SPA)
├── registro.html       # Página de registro público
├── survey.html         # Página de encuestas QR
├── public/js/app.js    # Lógica de la aplicación (módulos en public/js/modules/)
├── public/css/         # Estilos modulares (css/modules/)
├── server.js          # Servidor Express (API)
├── database.js        # Esquema y operaciones de BD
├── sw.js              # Service Worker (PWA)
├── docs/              # Documentación

## 🐛 Solución de Problemas Comunes

### Error 400 al acceder a `/api/events`
**Síntoma:** Después del login, la aplicación muestra error 400 al intentar cargar eventos.

**Causas posibles:**
1. Base de datos no inicializada
2. Usuario admin no creado
3. Problemas de autenticación JWT

**Solución:**
1. Detén el servidor (Ctrl+C)
2. Ejecuta el script de configuración automática:
   - Windows: `setup.bat`
   - Linux/Mac: `node setup.js`
3. El script reinicializará todo automáticamente

### Error "Cannot find module"
**Solución:**
```bash
npm install
```

### Error de puerto en uso
**Solución:**
```bash
# Cambia el puerto del HOST en .env (solo escucha en 127.0.0.1; el interno PORT=3000 lo fija la plantilla)
HOST_PORT=13001
```

### Problemas con la base de datos
**Solución:**
1. Elimina el archivo `data/check_app.db`
2. Ejecuta `node setup.js` para recrear la base de datos

## 📞 Soporte

Si encuentras problemas:
1. Revisa la sección de solución de problemas arriba
2. Ejecuta el script de configuración automática
3. Si persiste el problema, crea un issue en GitHub
│   ├── AUDITORIA_*.md # Informe de auditoría
│   ├── CHANGELOG_*.md # Registro de cambios
│   └── EJECUCION_*.md # Plan de ejecución
├── scripts/           # Scripts auxiliares
│   └── migrate_passwords.js # Migración de contraseñas
├── .env.example       # Plantilla de configuración
├── .gitignore         # Archivos ignorados
├── package.json       # Dependencias
└── docker-compose.yml # Orquestación Docker
```

## 🔄 Migración de Contraseñas

Si necesitas migrar contraseñas legacy a bcrypt:

```bash
node scripts/migrate_passwords.js
```

## 📄 Licencia

Este proyecto está bajo la Licencia MIT. Consulta el archivo [LICENSE](LICENSE) para más detalles.

---

Desarrollado con ❤️ para la gestión de eventos de alto nivel.
