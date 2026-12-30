# Quiz en vivo (estilo Kahoot)

> **Versión:** v12.44.829+ (avisos en vivo corregidos en v12.44.860) | **Módulo:** Quiz en vivo

## ¿Para qué sirve?
Lanzar trivias y quizzes en vivo durante tu evento, estilo Kahoot: los jugadores entran
con un **PIN de 7 dígitos** desde su celular (sin cuenta ni instalación), responden
tocando botones de colores, ganan **puntos por acertar y por rapidez** (con bonus por
racha), y la pantalla grande muestra sala de espera, preguntas con temporizador,
marcador y **podio final con confeti**.

## Requisitos previos
- [ ] Evento creado
- [ ] (Opcional) Quiz publicado si vas a controlar la partida desde otro equipo

## Cómo se usa (5 minutos)

### 1. Crear el quiz
1. Ve a **Configuración del Evento** > grupo **"✨ Experiencia"** > pestaña **"Quiz"**
2. Clic en **"Nuevo Quiz"** y ponle nombre (ej: "Trivia de Cierre")
3. Se abre el editor en una pestaña nueva

### 2. Agregar preguntas
En **"📝 Preguntas"** tienes dos botones:
- **＋ Quiz** — pregunta con hasta 4 opciones (marca con ✔ la(s) correcta(s))
- **＋ V/F** — pregunta de Verdadero o Falso (opciones fijas)

Por pregunta puedes ajustar:
- **Tiempo** — 5 a 120 segundos (por defecto 20s)
- **Puntos** — Estándar (máx 1000), Doble (máx 2000) o Sin puntos
- **Aplicar a todas** — copia tiempo y puntos al resto de preguntas

### 3. Opciones y diseño
- **⚙️ Opciones**: mostrar la pregunta en el celular del jugador (por defecto apagado,
  como Kahoot clásico), sonidos, reacciones de jugadores, título y descripción en pantalla
- **🎨 Diseño**: 8 temas de colores, color de fondo, colores de las 4 respuestas

### 4. Comenzar la partida
1. Pulsa **💾 Guardar** (al Comenzar el quiz se publica solo, para que el enlace funcione)
2. Pulsa **▶️ Comenzar** → aparece la **sala de espera** con:
   - **PIN de 7 dígitos** grande
   - **QR** para que los jugadores escaneen y entren directo
3. Los jugadores entran en `<tu-evento>/quiz/<id>/play` (o escanean el QR), escriben su
   **apodo** y ya están en la sala (verás los apodos aparecer en vivo)
4. Pulsa **▶️ Empezar** para lanzar la primera pregunta

### 5. Conducir la partida
- Durante la pregunta: **temporizador circular**, conteo de respuestas en vivo por opción
  y botón **👁️ Revelar** (también se revela solo al agotarse el tiempo)
- **📊 Marcador** — top 10 con barras de puntos y rachas 🔥
- **➡️ Siguiente pregunta** — avanza; al terminar la última, **🏆 Podio** con confeti
- **📥 Resultados CSV** — descarga todas las respuestas (con BOM para Excel)
- **🔁 Nueva partida** — abre una sala nueva con PIN nuevo

## Cómo puntúa (paridad Kahoot)
- **Respuesta correcta** → hasta 1000 puntos (2000 en modo Doble) escalados por rapidez:
  responder al instante da casi el máximo; al filo del tiempo da la mitad
- **Racha** 🔥 — desde la segunda correcta consecutiva suma +100 de bonus por nivel
  (máximo +500)
- **Incorrecto o sin responder** → 0 puntos

## Editar y conducir desde otro equipo (enlace con clave, v12.44.854)

El quiz tiene **dos enlaces distintos**:

| Enlace | Para qué sirve | quién puede abrirlo |
|---|---|---|
| **QR / enlace de juego** | que los jugadores entren con su celular | cualquiera: solo sirve para jugar |
| **Enlace de edición** | editar las preguntas y controlar la partida desde otro equipo (p. ej. la PC conectada al proyector) | solo quien tenga el enlace, porque lleva una **clave** dentro |

**Cómo se consigue el enlace de edición:** en la lista de quizzes del evento
(Configuración → pestaña Quiz), pulsa el botón **🔑** de la fila. Se copia un enlace
terminado en `?k=…`; pégalo en el navegador del equipo que va a conducir. Compártelo
solo con quien deba editar.

**Qué pasa sin la clave:** si alguien abre la dirección del quiz sin sesión y sin clave
(por ejemplo el enlace de juego), ve los datos pero no puede guardar ni cambiar nada,
y aparece el aviso *"Este enlace no permite editar: pide el enlace de edición al
organizador"*. Hasta la v12.44.853 cualquiera con el enlace podía reescribir las
preguntas y respuestas.

Con sesión iniciada en la app (dueño del evento o administrador) el editor funciona
como siempre. Puedes publicar o despublicar con el botón 🌐 de la lista. Toda acción
queda registrada en la bitácora.

## Preguntas frecuentes

**¿Los jugadores necesitan instalar algo?** No. Solo el navegador del celular y el PIN.

**¿Se pueden trampar viendo la respuesta correcta?** No: mientras la pregunta está abierta,
el servidor **nunca envía** cuál es la correcta a los celulares; solo la revela al
revelar. La puntuación se calcula en el servidor con el reloj del servidor.

**¿Puedo unir jugadores a mitad de partida?** Sí — entran con 0 puntos y juegan desde la
siguiente pregunta.

**¿Qué pasa si se cae mi conexión durante la partida?** La partida vive en el servidor:
al recargar la página del quiz y pulsar ▶️ Comenzar se crea una sala nueva (el PIN
anterior deja de usarse). Los jugadores deben entrar con el PIN nuevo.

**¿Cómo vinculo jugadores con invitados del evento?** (Para reportes por invitado) — la
unión acepta opcionalmente el token QR del invitado (`guestToken`), que el portal del
asistente puede pasar automáticamente.

**¿Por qué ahora la pregunta aparece en los celulares al instante?** (v12.44.860) Hasta esa
versión el aviso en vivo del quiz no llegaba a los celulares (un error de ruta en el
servidor) y la partida «parecía» en vivo porque cada jugador preguntaba al servidor cada
1,2 segundos. Ahora el aviso llega de verdad y la pregunta aparece en décimas de segundo.
**¿Y si la red del recinto bloquea el canal en vivo?** No pasa nada: cada celular lo detecta y
vuelve a preguntar cada 1,2 segundos, como antes (con ~1 segundo de retraso).

## Detalles técnicos rápidos
- Tablas: `quizzes`, `quiz_questions`, `quiz_sessions`, `quiz_players`,
  `quiz_responses`, `quiz_reactions` (BD maestra, con índices)
- Sincronización en vivo: **socket.io** (sala `quiz:{sessionId}`): el servidor avisa
  `quiz_state` en cada cambio y la página consulta el estado — **reserva por sondeo**:
  con el canal conectado, una consulta de seguridad cada 15 s; si el canal se cae (o un
  proxy bloquea websocket), sondeo cada 1,2 s usando un número de versión
- PIN único entre sesiones vivas de las últimas 24 horas
- Anti-trampa: correctas ocultas en estado público + ventana de respuesta
  tiempo límite + 1,5 s de gracia + una sola respuesta por jugador y pregunta
- Reacciones limitadas a 1 cada 3 s por jugador
- Pruebas: `tests/quiz.test.js` (32 pruebas) y el sondeo del jugador en
  `tests/hardening-trust-proxy-2026-12-30.test.js`; partida real con navegador en
  `scripts/qa/validate-browser-quiz.js`
