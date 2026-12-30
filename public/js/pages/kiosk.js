const API = '/api';
let eventId = null;
let selectedGuest = null;
let resetTimeout = null;
let html5QrCode = null;

// L-2.1 (v12.44.818): token de kiosco — se lee de la URL (?kt=) o del localStorage
// (recordado tras el primer uso). Va en el header x-kiosk-token de las llamadas
// protegidas (search / qr-token / checkin) cuando el evento lo tiene configurado.
let kioskToken = new URLSearchParams(window.location.search).get('kt') || '';
try { if (!kioskToken) kioskToken = localStorage.getItem('kiosk_token_' + window.location.search) || localStorage.getItem('kiosk_token') || ''; } catch(_) {}

function kioskHeaders(extra) {
  const h = Object.assign({ 'Content-Type': 'application/json' }, extra || {});
  if (kioskToken) h['x-kiosk-token'] = kioskToken;
  return h;
}

function getEventFromUrl() {
  const path = window.location.pathname.split('/');
  const slug = path[1];
  if (!slug) return;
  const params = new URLSearchParams(window.location.search);
  const eid = params.get('eid');
  if (eid) { loadEvent(eid); return; }
  // Try to get event by slug
  fetch(API + '/event-by-slug/' + slug).then(function(r) { return r.json(); }).then(function(ev) {
    if (ev && ev.id) loadEvent(ev.id);
    else document.getElementById('event-name').textContent = 'Evento no encontrado';
  }).catch(function() { document.getElementById('event-name').textContent = 'Error cargando evento'; });
}

function loadEvent(eId) {
  eventId = eId;
  fetch(API + '/kiosk/' + eId + '/event').then(function(r) { return r.json(); }).then(function(ev) {
    if (ev && ev.name) {
      document.getElementById('event-name').textContent = ev.name;
      document.title = 'Kiosko | ' + ev.name;
      if (ev.primary_color) {
        document.querySelector('.checkin-btn').style.background = 'linear-gradient(135deg,' + ev.primary_color + ', #a78bfa)';
      }
    }
    updateStats();
  }).catch(function() { document.getElementById('event-name').textContent = 'Error cargando evento'; });
}

function updateStats() {
  if (!eventId) return;
  fetch(API + '/kiosk/' + eventId + '/event').then(function(r) { return r.json(); }).then(function(ev) {
    if (ev && ev.stats) {
      document.getElementById('stat-total').textContent = ev.stats.total || 0;
      document.getElementById('stat-checked').textContent = ev.stats.checkedIn || 0;
    }
  }).catch(function() {});
}

// Search
let searchTimer = null;
document.getElementById('search-input').addEventListener('input', function() {
  clearTimeout(searchTimer);
  const q = this.value.trim();
  if (q.length < 2) { document.getElementById('results').innerHTML = ''; return; }
  searchTimer = setTimeout(function() { searchGuests(q); }, 300);
});

function searchGuests(q) {
  if (!eventId) return;
  hideError();
  fetch(API + '/kiosk/' + eventId + '/search?q=' + encodeURIComponent(q), { headers: kioskHeaders() }).then(function(r) { return r.json(); }).then(function(guests) {
    const c = document.getElementById('results');
    if (!guests || guests.length === 0) {
      c.innerHTML = '<div data-style="text-align:center;padding:20px;color:rgba(255,255,255,0.3);font-size:13px">Sin resultados</div>';
      return;
    }
    c.innerHTML = guests.map(function(g) {
      const statusClass = g.checked_in ? 'done' : 'pending';
      const statusText = g.checked_in ? '✅ Ingresó' : '⏳ Pendiente';
      const disabledClass = g.checked_in ? 'disabled' : '';
      return '<div class="result-item ' + disabledClass + '"' + (g.checked_in ? '' : ' data-act="call" data-call="selectGuest" data-a1="' + g.id + '" data-a2="' + escJs(g.name) + '" data-a3="' + escJs(g.email || '') + '" data-a4="' + escJs(g.organization || '') + '"')  + '">'
        + '<div class="info"><div class="name">' + escHtml(g.name) + '</div>'
        + '<div class="detail">' + escHtml(g.email || g.organization || '') + '</div></div>'
        + '<div class="status ' + statusClass + '">' + statusText + '</div></div>';
    }).join('');
  }).catch(function() { showError('Error al buscar'); });
}

function selectGuest(id, name, email, org) {
  selectedGuest = { id: id, name: name, email: email, organization: org };
  document.getElementById('confirm-screen').style.display = 'block';
  document.getElementById('main-screen').style.display = 'none';
  document.getElementById('confirm-name').textContent = name;
  document.getElementById('confirm-detail').textContent = [email, org].filter(Boolean).join(' · ');
  document.getElementById('search-input').value = '';
  document.getElementById('results').innerHTML = '';
}

function confirmCheckin() {
  if (!selectedGuest) return;
  // Get guest token from API
  fetch(API + '/guests/qr/' + selectedGuest.id + '/token', { headers: kioskHeaders() }).then(function(r) { return r.json(); }).then(function(data) {
    if (!data || !data.token) { showError('Error al obtener token'); return; }
    try { localStorage.setItem('kiosk_token', kioskToken); } catch(_) {}
    return fetch(API + '/kiosk/checkin', { method: 'POST', headers: kioskHeaders(), body: JSON.stringify({ guest_token: data.token }) });
  }).then(function(r) { return r.json(); }).then(function(res) {
    if (res && res.success) {
      if (res.alreadyCheckedIn) {
        showAlready(res.guest.name);
      } else {
        showSuccess(selectedGuest.name);
      }
      updateStats();
    } else {
      showError(res && res.error ? res.error : 'Error al registrar');
    }
  }).catch(function() { showError('Error de conexión'); });
}

function showSuccess(name) {
  document.getElementById('confirm-screen').style.display = 'none';
  document.getElementById('success-screen').style.display = 'block';
  document.getElementById('success-name').textContent = '¡Bienvenido, ' + name + '!';
  document.getElementById('reset-timer').style.display = 'block';
  startResetTimer('reset-timer-display');
}

function showAlready(name) {
  document.getElementById('confirm-screen').style.display = 'none';
  document.getElementById('already-screen').style.display = 'block';
  document.getElementById('already-detail').textContent = name + ' ya había registrado su ingreso anteriormente.';
  document.getElementById('reset-timer').style.display = 'block';
  startResetTimer('already-timer-display');
}

function cancelCheckin() {
  selectedGuest = null;
  document.getElementById('confirm-screen').style.display = 'none';
  document.getElementById('main-screen').style.display = 'block';
  document.getElementById('search-input').focus();
}

function startResetTimer(displayId) {
  let seconds = 5;
  const el = document.getElementById(displayId);
  el.textContent = seconds;
  clearInterval(resetTimeout);
  resetTimeout = setInterval(function() {
    seconds--;
    el.textContent = seconds;
    if (seconds <= 0) {
      clearInterval(resetTimeout);
      resetKiosk();
    }
  }, 1000);
}

function resetKiosk() {
  clearInterval(resetTimeout);
  selectedGuest = null;
  document.getElementById('success-screen').style.display = 'none';
  document.getElementById('already-screen').style.display = 'none';
  document.getElementById('confirm-screen').style.display = 'none';
  document.getElementById('main-screen').style.display = 'block';
  document.getElementById('reset-timer').style.display = 'none';
  document.getElementById('search-input').value = '';
  document.getElementById('search-input').focus();
  document.getElementById('results').innerHTML = '';
}

function toggleQR() {
  const reader = document.getElementById('reader');
  if (reader.style.display === 'block') {
    reader.style.display = 'none';
    if (html5QrCode) { html5QrCode.stop(); html5QrCode = null; }
    return;
  }
  reader.style.display = 'block';
  // v12.44.858 (auditoría 2026-12-28, A27): avisos propios de este archivo (si la librería no cargó o la cámara no abre).
  // Se retiran los de la vez anterior para que no se acumulen; la librería gestiona lo demás que hay dentro.
  reader.querySelectorAll('[data-aviso-kiosco]').forEach(function(n) { n.remove(); });
  if (typeof Html5Qrcode === 'undefined') {
    // Antes la etiqueta <script> pedía a jsDelivr una ruta que no existe (404): la librería nunca cargaba y este
    // recuadro se abría vacío, sin decir nada. Ahora va con el propio proyecto; esto solo salta si tampoco carga.
    avisoLector(reader, 'El lector de códigos no está disponible. Recarga la página o usa la búsqueda.');
    return;
  }
  html5QrCode = new Html5Qrcode('reader');
    html5QrCode.start({ facingMode: 'environment' }, { fps: 10, qrbox: 250 },
      function(qrText) {
        // A28 (v12.44.859): el lector reconoce los tres códigos que genera la aplicación
        // (credencial impresa, billete digital, código del portal) en vez de recortar a ciegas.
        handleCodigoQr(normalizarCodigoQr(qrText));
        if (html5QrCode) { html5QrCode.stop(); html5QrCode = null; }
        reader.style.display = 'none';
      },
      function() {}
    ).catch(function(e) {
      console.error('QR error:', e);
      // v12.44.858 (A27): sin cámara o sin permiso, el recuadro se quedaba abierto y mudo
      avisoLector(reader, 'No se pudo abrir la cámara. Revisa el permiso o usa la búsqueda.');
    });
}

// v12.44.858 (auditoría 2026-12-28, A27): mensaje legible dentro del recuadro del lector
function avisoLector(reader, mensaje) {
  const aviso = document.createElement('p');
  aviso.setAttribute('data-aviso-kiosco', '1');
  aviso.setAttribute('role', 'alert');
  aviso.style.cssText = 'padding:16px;text-align:center;font-size:16px;line-height:1.4';
  aviso.textContent = mensaje;
  reader.appendChild(aviso);
}

// A28 (v12.44.859): los tres códigos QR que la aplicación genera y lo que traen dentro.
// Devuelve { tipo:'token', token } para el secreto de la credencial y del portal,
// { tipo:'billete', guestId, eventId } para el JSON del billete digital,
// { tipo:'por-id', guestId } para la URL …/api/guests/by-id/<id> del QR antiguo del portal,
// o null si el texto no es ninguno (para avisar al operador en vez de mandar basura al servidor).
function normalizarCodigoQr(texto) {
  const t = String(texto || '').trim();
  if (!t) return null;
  if (t.charAt(0) === '{') {
    try {
      const j = JSON.parse(t);
      const g = j && typeof j.g === 'string' && j.g.trim();
      if (!g) return null;
      return { tipo: 'billete', guestId: g, eventId: (typeof j.e === 'string' && j.e.trim()) || null };
    } catch (_) { return null; }
  }
  const marcador = '/api/guests/by-id/';
  const pos = t.indexOf(marcador);
  if (pos !== -1) {
    const id = t.slice(pos + marcador.length).split('?')[0].split('#')[0].replace(/\/+$/, '');
    if (!id || id.indexOf('/') !== -1) return null;
    return { tipo: 'por-id', guestId: id };
  }
  // El secreto va desnudo: cualquier URL, data: o esquema extraño no es un código de la aplicación
  if (t.indexOf('/') !== -1 || /^data:/i.test(t) || /^[a-z][a-z0-9+.-]*:\/\//i.test(t)) return null;
  if (t.length < 6) return null;
  return { tipo: 'token', token: t };
}

function handleCodigoQr(codigo) {
  if (!codigo) { showError('Código no reconocido. Usa la credencial, el billete o el código del portal.'); return; }
  // Billete de otro evento: se avisa en el sitio, sin llamada al servidor
  if (codigo.tipo === 'billete' && eventId && codigo.eventId && String(codigo.eventId) !== String(eventId)) {
    showError('Ese código no es de este evento');
    return;
  }
  const body = {};
  if (codigo.tipo === 'token') {
    body.guest_token = codigo.token;
  } else {
    // Identificación por id: el servidor solo la acepta con la clave de kiosco de este evento
    body.guest_id = codigo.guestId;
    if (eventId) body.event_id = eventId;
  }
  fetch(API + '/kiosk/checkin', { method: 'POST', headers: kioskHeaders(), body: JSON.stringify(body) })
  .then(function(r) { return r.json(); })
  .then(function(res) {
    if (res && res.success) {
      if (res.alreadyCheckedIn) showAlready(res.guest.name);
      else showSuccess(res.guest.name);
      updateStats();
    } else {
      showError(res && res.error ? res.error : 'QR no válido');
    }
  }).catch(function() { showError('Error al procesar QR'); });
}

// BLOQUE RETIRADO (v12.44.859, A28): recortaba cualquier QR a ciegas con split('/').pop() y solo
// entendía el token crudo de la credencial impresa — el billete digital (JSON {g,e}) y el QR del
// portal (URL by-id) llegaban al servidor como texto ajeno y respondían 404 «Invitado no encontrado».
// Su trabajo lo hacen normalizarCodigoQr() y handleCodigoQr() de arriba.
// function handleQRToken(token) {
// fetch(API + '/kiosk/checkin', { method: 'POST', headers: kioskHeaders(), body: JSON.stringify({ guest_token: token }) })
// .then(function(r) { return r.json(); })
// .then(function(res) {
// if (res && res.success) {
// if (res.alreadyCheckedIn) showAlready(res.guest.name);
// else showSuccess(res.guest.name);
// updateStats();
// } else {
// showError(res && res.error ? res.error : 'QR no válido');
// }
// }).catch(function() { showError('Error al procesar QR'); });
// }


function showError(msg) {
  const el = document.getElementById('error-msg');
  el.textContent = msg;
  el.style.display = 'block';
  setTimeout(function() { el.style.display = 'none'; }, 4000);
}

function hideError() { document.getElementById('error-msg').style.display = 'none'; }

function escHtml(s) { return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }
function escJs(s) { return String(s||'').replace(/'/g,"\\'").replace(/"/g,'&quot;'); }

// Init
getEventFromUrl();
setInterval(updateStats, 15000); // Refresh stats every 15s
document.getElementById('search-input').focus();
