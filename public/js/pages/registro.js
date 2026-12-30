        // v12.44.859 (auditoría 2026-12-28, Fase 4): esta página es PÚBLICA y varios de sus textos los
        // escribe el organizador (logo del formulario, política del registro, categorías, campos
        // personalizados). Antes se pintaban como marcado tal cual: un logo o una etiqueta con comillas
        // rompían la página o colocaban contenido ajeno delante de cualquier visitante. Se escapan al
        // pintarlos, el logo solo se acepta como ruta del propio servidor y el HTML del organizador
        // (política) pasa por el saneador con lista blanca (js/modules/safe-html.js).
        function _escHtml(v) {
            return String(v == null ? '' : v).replace(/[&<>"']/g, function(ch) {
                return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
            });
        }
        function _rutaPropia(url) {
            const t = String(url == null ? '' : url).trim();
            if (!t) return null;
            if (t.charAt(0) === '/' && t.charAt(1) !== '/' && t.indexOf('..') === -1 && t.indexOf('\\') === -1) return t;
            try {
                const u = new URL(t);
                return (u.protocol === 'http:' || u.protocol === 'https:') && u.host === location.host ? t : null;
            } catch (e) { return null; }
        }
        function _pintarSaneado(el, html) {
            if (!el) return;
            if (window.SafeHtml && typeof window.SafeHtml.limpiar === 'function') el.replaceChildren(window.SafeHtml.limpiar(html));
            else el.textContent = String(html == null ? '' : html).replace(/<[^>]*>/g, ''); // sin saneador: texto plano
        }

        const API_URL = '/api';
        let eventData = null;
        let categories = [];
        const cart = {};
        // v12.44.854 (auditoría 2026-12-28, hallazgo de la validación con navegador): la edad solo es
        // obligatoria cuando el evento define una edad mínima. Antes se miraba el style inline del campo,
        // pero el campo se oculta por CLASE: en eventos sin mínimo la condición daba verdadera y el
        // registro se rechazaba pidiendo una edad que no se veía en ninguna parte.
        let edadRequerida = false;

        // N-5 (v12.44.819): captcha anti-bots de un solo uso para el registro público.
        let _captchaToken = null;
        async function loadCaptcha() {
            try {
                const r = await fetch(API_URL + '/captcha');
                const d = await r.json();
                if (d.token && d.question) {
                    _captchaToken = d.token;
                    const q = document.getElementById('reg-captcha-question');
                    if (q) q.textContent = d.question + ' = ?';
                }
            } catch (_) { /* al enviar se valida; el usuario puede reintentar */ }
        }

        function updateCart(catId, delta) {
            cart[catId] = Math.max(0, (cart[catId] || 0) + delta);
            const el = document.getElementById('qty-' + catId);
            if (el) el.textContent = cart[catId] || 0;
            updateCartTotal();
        }
        let _appliedCoupon = null;
        function updateCartTotal() {
            let total = 0; let hasItems = false;
            categories.forEach(function(c) {
                const qty = cart[c.id] || 0;
                if (qty > 0) { total += c.price * qty; hasItems = true; }
            });
            document.getElementById('coupon-section').classList.toggle('hidden', !hasItems);
            const totalEl = document.getElementById('cart-total');
            const summaryEl = document.getElementById('payment-summary');
            const btn = document.getElementById('submit-btn');
            if (totalEl) { totalEl.classList.toggle('hidden', !hasItems); totalEl.textContent = 'Total: $' + total.toFixed(2) + ' ' + (eventData?.currency || 'USD'); }
            if (summaryEl) summaryEl.classList.toggle('hidden', !hasItems);
            if (btn) btn.textContent = hasItems ? 'Pagar con Stripe' : 'Confirmar Registro';
            _appliedCoupon = null; document.getElementById('coupon-result').classList.add('hidden');
        }
        async function applyCoupon() {
            const code = document.getElementById('coupon-input')?.value.trim();
            if (!code) return;
            const items = []; categories.forEach(function(c) { const q = cart[c.id] || 0; if (q > 0) items.push({ category_id: c.id, quantity: q }); });
            try {
                const r = await fetch(API_URL + '/events/' + eventData.id + '/coupons/validate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: code, items: items }) });
                const d = await r.json();
                const el = document.getElementById('coupon-result');
                if (d.valid) {
                    _appliedCoupon = code;
                    el.className = 'text-xs mt-1 text-green-400';
                    el.textContent = '✅ Cupón aplicado: -$' + d.discount.toFixed(2) + ' (Total: $' + d.finalTotal.toFixed(2) + ')';
                } else { el.className = 'text-xs mt-1 text-red-400'; el.textContent = '❌ ' + (d.error || 'Cupón inválido'); }
                el.classList.remove('hidden');
            } catch(e) {}
        }

        // Check if returning from payment
        (function() {
            const params = new URLSearchParams(window.location.search);
            if (params.get('success') === '1') {
                document.getElementById('loading').classList.add('hidden');
                document.getElementById('main-content').classList.remove('hidden');
                document.getElementById('event-registration-form').style.display = 'none';
                document.getElementById('success-message').classList.remove('hidden');
                document.getElementById('success-text').innerText = '¡Pago exitoso! Tu registro ha sido confirmado.';
                return;
            }
            if (params.get('cancel') === '1') {
                alert('El pago fue cancelado. Puedes intentar de nuevo.');
            }
        })();

        async function loadEvent() {
            const params = new URLSearchParams(window.location.search);
            const eventId = params.get('event');

            if (!eventId) {
                document.getElementById('loading').classList.add('hidden');
                document.getElementById('error-content').classList.remove('hidden');
                return;
            }

            try {
                const res = await fetch(`${API_URL}/event/${eventId}`);
                if (!res.ok) throw new Error('Evento no encontrado');

                eventData = await res.json();
                document.getElementById('loading').classList.add('hidden');
                document.getElementById('main-content').classList.remove('hidden');

                document.getElementById('page-title').innerText = eventData.reg_title || 'Registro de Invitados';
                document.getElementById('event-name').innerText = eventData.name || 'Evento';
                
                if (eventData.reg_logo_url && eventData.reg_logo_url.trim() !== "") {
                    const logoContainer = document.getElementById('event-logo');
                    logoContainer.classList.remove('hidden');
                    // v12.44.859: la URL del logo se asigna por propiedad (nunca como marcado) y solo si es
                    // una ruta del propio servidor.
                    // BLOQUE RETIRADO (v12.44.859): logoContainer.innerHTML = `<img src="${eventData.reg_logo_url}" alt="Logo">`;
                    const urlLogo = _rutaPropia(eventData.reg_logo_url);
                    if (urlLogo) {
                        const img = document.createElement('img');
                        img.src = urlLogo;
                        img.alt = 'Logo';
                        logoContainer.textContent = '';
                        logoContainer.appendChild(img);
                    }
                }

                if (eventData.location && eventData.location.trim() !== "" && eventData.location !== "Por definir") {
                    document.getElementById('event-location').innerText = eventData.location;
                } else {
                    document.getElementById('event-location-container').style.display = 'none';
                }

                if (eventData.description) {
                    document.getElementById('event-description').classList.remove('hidden');
                    document.getElementById('event-description').innerText = eventData.description;
                }

                if (eventData.reg_welcome_text) {
                    document.getElementById('welcome-text').classList.remove('hidden');
                    document.getElementById('welcome-text').innerText = eventData.reg_welcome_text;
                }

                if (eventData.reg_success_message) {
                    document.getElementById('success-text').innerText = eventData.reg_success_message;
                }

                // F4: campos personalizados + acompañantes
                loadDynamicFields();

                // Load categories and check payment
                if (eventData.payment_required) {
                    try {
                        // // v12.44.850 (auditoría 2026-11-25, F12): /api/guests/:id/categories exige sesión (401 para el visitante); se usa la
                        // ruta pública del evento
                        const catRes = await fetch(API_URL + '/event/' + eventData.id + '/categories');
                        if (catRes.ok) {
                            categories = await catRes.json();
                            const catContainer = document.getElementById('field-category');
                            const cartDiv = document.getElementById('cart-items');
                            if (categories && categories.length > 0 && cartDiv) {
                                catContainer.classList.remove('hidden');
                                cartDiv.innerHTML = categories
                                    .filter(function(c) { return c.price > 0; })
                                    .map(function(c) {
                                        const idCat = _escHtml(c.id); // v12.44.859: identificador y nombre del organizador, escapados
                                        return '<div class="flex items-center justify-between p-2 rounded-lg bg-white/5">' +
                                            '<span class="text-sm">' + _escHtml(c.name) + ' — <span class="text-[var(--primary)] font-bold">$' + parseFloat(c.price).toFixed(2) + '</span></span>' +
                                            '<div class="flex items-center gap-2"><button class="w-7 h-7 rounded-full bg-white/10 text-white font-bold text-sm" data-act="call" type="button" data-call="updateCart" data-a1="' + idCat + '" data-a2="-1">−</button>' +
                                            '<span id="qty-' + idCat + '" class="w-6 text-center text-sm font-bold">0</span>' +
                                            '<button class="w-7 h-7 rounded-full bg-white/10 text-white font-bold text-sm" data-act="call" type="button" data-call="updateCart" data-a1="' + idCat + '" data-a2="1">+</button></div></div>';
                                    }).join('');
                            }
                        }
                    } catch(e) { console.error('Error loading categories:', e); }
                }

                // v12.44.859: la política del registro la escribe el organizador; se pinta saneada (lista
                // blanca), nunca como marcado tal cual en una página pública.
                // BLOQUE RETIRADO (v12.44.859): document.getElementById('policy-text').innerHTML = eventData.reg_policy;
                if (eventData.reg_policy) {
                    _pintarSaneado(document.getElementById('policy-text'), eventData.reg_policy);
                } else {
                    document.getElementById('policy-text').innerHTML = 'Al registrarse, acepta que sus datos sean utilizados únicamente para la gestión del evento.';
                }

                document.getElementById('reg-agreement').required = eventData.reg_require_agreement !== 0;

                document.getElementById('field-phone').style.display = eventData.reg_show_phone !== 0 ? 'block' : 'none';
                document.getElementById('field-org').style.display = eventData.reg_show_org !== 0 ? 'grid' : 'none';
                document.getElementById('field-position').style.display = eventData.reg_show_position === 1 ? 'block' : 'none';
                document.getElementById('field-vegan').style.display = eventData.reg_show_vegan !== 0 ? 'block' : 'none';
                document.getElementById('field-gender').style.display = eventData.reg_show_gender === 1 ? 'block' : 'none';
                document.getElementById('field-dietary').style.display = eventData.reg_show_dietary !== 0 ? 'block' : 'none';

                // C-11 (v12.44.820): edad mínima por evento
                const minAge = parseInt(eventData.reg_min_age, 10) || 0;
                const ageField = document.getElementById('field-age');
                if (minAge > 0) {
                    edadRequerida = true; // v12.44.854: véase el uso en el envío del formulario
                    ageField.classList.remove('hidden');
                    ageField.style.display = 'block';
                    document.getElementById('age-label').innerText = 'Edad (evento para mayores de ' + minAge + ' a\u00f1os)';
                    document.getElementById('reg-age').required = true;
                }

                if (eventData.date) {
                    const eventDate = new Date(eventData.date);
                    const countdownSection = document.getElementById('countdown-section');
                    const now = new Date();
                    const initialDiff = eventDate - now;

                    if (initialDiff <= 0) {
                        countdownSection.style.display = 'none';
                    } else {
                        const countdownInterval = setInterval(() => {
                            const now = new Date();
                            const diff = eventDate - now;
                            if (diff > 0) {
                                const d = Math.floor(diff / (1000 * 60 * 60 * 24));
                                const h = Math.floor((diff % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
                                const m = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));
                                const s = Math.floor((diff % (1000 * 60)) / 1000);
                                document.getElementById('countdown-timer').innerText =
                                    `${d > 0 ? d + 'd ' : ''}${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
                            } else {
                                countdownSection.style.display = 'none';
                                clearInterval(countdownInterval);
                            }
                        }, 1000);
                    }
                } else {
                    document.getElementById('countdown-section').style.display = 'none';
                }

            } catch (e) {
                document.getElementById('loading').classList.add('hidden');
                document.getElementById('error-content').classList.remove('hidden');
            }
        }

        // ═══ F4: Campos personalizados dinámicos + lógica condicional + acompañantes ═══
        let _regFields = [];
        let _plusOneQuota = 0;

        async function loadDynamicFields() {
            try {
                const res = await fetch(`${API_URL}/events/${eventData.id}/public/registration-form`);
                if (!res.ok) return;
                const data = await res.json();
                _regFields = data.fields || [];
                _plusOneQuota = data.plusOneQuota || 0;
                renderDynamicFields();
                renderPlusOnes();
                document.getElementById('event-registration-form').addEventListener('change', applyConditionalLogic);
            } catch (e) { console.warn('[F4] dynamic fields:', e); }
        }

        // v12.44.859: los campos los define el organizador y se pintan en una página pública: etiqueta,
        // opciones e identificador se escapan (lo que se guarda al registrarse no cambia).
        // BLOQUE RETIRADO (v12.44.859): pintaba f.label, f.options y f.id sin escapar
        // function fieldInputHtml(f) {
        //     const req = f.required ? 'required' : '';
        //     const name = `cf-${f.id}`;
        //     if (f.field_type === 'textarea') return `<textarea name="${name}" class="input-field" rows="2" placeholder="${f.label}${f.required ? ' *' : ''}" ${req}></textarea>`;
        //     if (f.field_type === 'select' || f.field_type === 'radio') {
        //         const opts = (f.options || []).map(o => `<option value="${o}">${o}</option>`).join('');
        //         return `<select name="${name}" class="input-field" ${req}><option value="">${f.label}...</option>${opts}</select>`;
        //     }
        //     if (f.field_type === 'checkbox') return `<label data-style="display:flex;gap:8px;align-items:center;font-size:13px;cursor:pointer;"><input type="checkbox" name="${name}" value="true" ${req}> ${f.label}${f.required ? ' *' : ''}</label>`;
        //     const type = f.field_type === 'number' ? 'number' : f.field_type === 'email' ? 'email' : f.field_type === 'phone' ? 'tel' : 'text';
        //     return `<input type="${type}" name="${name}" class="input-field" placeholder="${f.label}${f.required ? ' *' : ''}" ${req}>`;
        // }
        function fieldInputHtml(f) {
            const req = f.required ? 'required' : '';
            const name = `cf-${_escHtml(f.id)}`;
            const label = _escHtml(f.label);
            if (f.field_type === 'textarea') return `<textarea name="${name}" class="input-field" rows="2" placeholder="${label}${f.required ? ' *' : ''}" ${req}></textarea>`;
            if (f.field_type === 'select' || f.field_type === 'radio') {
                const opts = (f.options || []).map(o => `<option value="${_escHtml(o)}">${_escHtml(o)}</option>`).join('');
                return `<select name="${name}" class="input-field" ${req}><option value="">${label}...</option>${opts}</select>`;
            }
            if (f.field_type === 'checkbox') return `<label data-style="display:flex;gap:8px;align-items:center;font-size:13px;cursor:pointer;"><input type="checkbox" name="${name}" value="true" ${req}> ${label}${f.required ? ' *' : ''}</label>`;
            const type = f.field_type === 'number' ? 'number' : f.field_type === 'email' ? 'email' : f.field_type === 'phone' ? 'tel' : 'text';
            return `<input type="${type}" name="${name}" class="input-field" placeholder="${label}${f.required ? ' *' : ''}" ${req}>`;
        }

        function renderDynamicFields() {
            const wrap = document.getElementById('dynamic-fields');
            if (!wrap) return;
            // v12.44.859: identificador, condiciones y etiqueta del organizador, escapados
            wrap.innerHTML = _regFields.map(f => `
                <div class="registro-form-group" data-field-id="${_escHtml(f.id)}"
                     data-cond-field="${_escHtml(f.show_if_field_id || '')}" data-cond-value="${_escHtml(f.show_if_value || '')}">
                    ${['checkbox'].includes(f.field_type) ? '' : `<label class="form-label">${_escHtml(f.label)}${f.required ? ' *' : ''}</label>`}
                    ${fieldInputHtml(f)}
                </div>`).join('');
            applyConditionalLogic();
        }

        function applyConditionalLogic() {
            _regFields.forEach(f => {
                if (!f.show_if_field_id) return;
                const depEl = document.querySelector(`[name="cf-${f.show_if_field_id}"]`);
                const wrapEl = document.querySelector(`[data-field-id="${f.id}"]`);
                if (!depEl || !wrapEl) return;
                const val = depEl.type === 'checkbox' ? (depEl.checked ? 'true' : '') : (depEl.value || '');
                const show = f.show_if_value === '*' ? !!val : val === f.show_if_value;
                wrapEl.classList.toggle('hidden', !show);
                // // v12.44.850 (auditoría 2026-11-25, F12): al ocultar el campo condicional se limpiaba el campo PADRE (depEl), borrando
                // lo que el visitante acaba de elegir. Se limpian los campos del propio bloque oculto.
                if (!show) {
                    wrapEl.querySelectorAll('input, select, textarea').forEach(function(inner) {
                        if (inner.type === 'checkbox' || inner.type === 'radio') inner.checked = false;
                        else inner.value = '';
                    });
                }
            });
        }

        function collectCustomFields() {
            const out = {};
            _regFields.forEach(f => {
                const el = document.querySelector(`[name="cf-${f.id}"]`);
                if (!el) return;
                const wrapEl = document.querySelector(`[data-field-id="${f.id}"]`);
                if (wrapEl && wrapEl.classList.contains('hidden')) return; // condición oculta → no enviar
                out[f.id] = el.type === 'checkbox' ? (el.checked ? 'true' : '') : el.value.trim();
            });
            return out;
        }

        function renderPlusOnes() {
            if (_plusOneQuota <= 0) return;
            document.getElementById('plusones-section').classList.remove('hidden');
            document.getElementById('plusones-quota-label').innerText = `(máximo ${_plusOneQuota})`;
            const list = document.getElementById('plusones-list');
            const btnAdd = document.getElementById('btn-add-plusone');
            function addRow() {
                const count = list.querySelectorAll('input').length;
                if (count >= _plusOneQuota) { btnAdd.disabled = true; btnAdd.innerText = `Máximo ${_plusOneQuota} acompañantes`; return; }
                const row = document.createElement('div');
                row.className = 'flex gap-2';
                row.innerHTML = `<input type="text" class="input-field flex-1 plusone-name" placeholder="Nombre del acompañante">`;
                list.appendChild(row);
                if (count + 1 >= _plusOneQuota) { btnAdd.disabled = true; btnAdd.innerText = `Máximo ${_plusOneQuota} acompañantes`; }
            }
            btnAdd.onclick = addRow;
        }

        function collectPlusOnes() {
            return Array.from(document.querySelectorAll('.plusone-name'))
                .map(i => ({ name: i.value.trim() }))
                .filter(p => p.name);
        }

        document.getElementById('event-registration-form').addEventListener('submit', async (e) => {
            e.preventDefault();
            if (!eventData) return alert("Error: Evento no identificado");

            const btn = document.getElementById('submit-btn');
            const orig = btn.innerText;
            btn.innerText = "Procesando...";
            btn.disabled = true;

            const body = {
                event_id: eventData.id,
                name: document.getElementById('reg-name').value.trim(),
                email: document.getElementById('reg-email').value.trim().toLowerCase(),
                phone: document.getElementById('reg-phone').value.trim(),
                organization: document.getElementById('reg-org').value.trim(),
                position: document.getElementById('reg-position').value.trim(),
                gender: document.getElementById('reg-gender').value
            };

            const vegan = document.querySelector('input[name="vegan"]:checked')?.value || 'no';
            const dietary = document.getElementById('reg-diet').value;
            body.dietary_notes = vegan === 'si' ? 'Vegano' + (dietary ? ', ' + dietary : '') : dietary;

            // F4: campos personalizados + acompañantes
            body.custom_fields = collectCustomFields();
            const _pos = collectPlusOnes();
            if (_pos.length > 0) body.plus_ones = _pos;

            // L-1A (v12.44.818): la autorización de tratamiento viaja al servidor y queda
            // registrada con texto+hash de la política, IP y fecha (Ley 1581 arts. 8-9).
            body.agreement = !!(document.getElementById('reg-agreement') || {}).checked;

            // C-11 (v12.44.820): edad declarada (obligatoria si el evento define mínima)
            // v12.44.854: condición anterior (conservada como referencia, era la que rechazaba en eventos sin mínimo):
            //   ageInput.closest('#field-age').style.display !== 'none'
            const ageInput = document.getElementById('reg-age');
            if (ageInput && edadRequerida) {
                const ageVal = parseInt(ageInput.value, 10);
                if (!ageVal || ageVal < 1 || ageVal > 120) {
                    alert('Debes declarar tu edad para registrarte en este evento.');
                    btn.innerText = orig;
                    btn.disabled = false;
                    return;
                }
                body.age = ageVal;
            }

            // N-5 (v12.44.819): la verificación anti-robots viaja al servidor (obligatoria).
            body.captcha_token = _captchaToken || '';
            body.captcha_answer = (document.getElementById('reg-captcha')?.value || '').trim();
            if (!body.captcha_answer) {
                alert('Resuelve la verificación anti-robots para continuar.');
                btn.innerText = orig;
                btn.disabled = false;
                return;
            }
            if (body.plus_ones && body.plus_ones.length > 0) {
                const decl = document.getElementById('plusone-declaration');
                if (!decl || !decl.checked) {
                    alert('Debes declarar que cuentas con la autorización de tus acompañantes para registrar sus datos.');
                    btn.innerText = orig;
                    btn.disabled = false;
                    return;
                }
                body.plusone_declaration = true;
            }

            // Payment flow (cart)
            const cartItems = [];
            categories.forEach(function(c) {
                const qty = cart[c.id] || 0;
                if (qty > 0) cartItems.push({ category_id: c.id, quantity: qty });
            });
            // v12.44.854 (auditoría 2026-12-28, C1): el servidor ya no acepta el registro directo en un
            // evento de pago (hasta aquí entraba gratis quien no añadiera entradas al carrito). Se avisa
            // en el formulario, en claro, antes de llamar a la API.
            if (eventData.payment_required && cartItems.length === 0) {
                const hayEntradas = (categories || []).some(function(c) { return c.price > 0; });
                alert(hayEntradas
                    ? 'Este evento requiere pago: elige al menos una entrada para continuar.'
                    : 'Este evento requiere pago, pero todavía no tiene entradas a la venta. Avísale al organizador.');
                btn.innerText = orig;
                btn.disabled = false;
                return;
            }
            if (eventData.payment_required && cartItems.length > 0) {
                try {
                    const checkoutBody = { name: body.name, email: body.email, items: cartItems };
                    if (_appliedCoupon) checkoutBody.coupon_code = _appliedCoupon;
                    const checkoutRes = await fetch(API_URL + '/events/' + eventData.id + '/checkout-session', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify(checkoutBody)
                    });
                    // Fix v12.44.804: este bloque tenía una llave de cierre sobrante
                    // (presente desde v12.44.712) que cerraba la arrow del submit
                    // antes de tiempo y dejaba TODO el script sin parsear: el
                    // formulario público de registro quedaba muerto en "loading".
                    const checkoutData = await checkoutRes.json();
                    if (checkoutData.success && checkoutData.url) {
                        window.location.href = checkoutData.url;
                        return;
                    } else {
                        alert("Error al iniciar pago: " + (checkoutData.error || 'Error desconocido'));
                        btn.innerText = orig;
                        btn.disabled = false;
                        return;
                    }
                } catch(e) {
                    alert("Error de conexión al procesar pago. Intenta de nuevo.");
                    btn.innerText = orig;
                    btn.disabled = false;
                    return;
                }
            }

            // Free registration
            try {
                const res = await fetch(`${API_URL}/public-register`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(body)
                });
                const d = await res.json();
                if (d.success) {
                    // v12.44.856 (auditoría 2026-12-28, A3): con la revisión de pre-inscripciones
                    // activada, el servidor responde { success:true, pending:true, message } y NO crea
                    // el invitado todavía. Se muestra ese mensaje en el MISMO bloque de éxito
                    // (#success-message / #success-text), sin alert; en ese caso no se programa la
                    // recarga de los 4 s para que el visitante pueda leer la indicación (un clic
                    // recarga igualmente, como ya hacía el flujo normal).
                    const quedoPendiente = !!(d.pending && d.message);
                    if (quedoPendiente) {
                        document.getElementById('success-text').innerText = d.message;
                    }
                    e.target.style.display = 'none';
                    document.getElementById('success-message').classList.remove('hidden');
                    if (!quedoPendiente) setTimeout(() => window.location.reload(), 4000);
                    document.body.onclick = () => window.location.reload();
                } else {
                    alert("Error: " + (d.error || 'No se pudo completar el registro'));
                    loadCaptcha(); // el token del captcha es de un solo uso: se renueva tras cada intento
                }
            } catch (e) {
                alert("Error de conexión. Intenta de nuevo.");
            } finally {
                btn.innerText = orig;
                btn.disabled = false;
            }
        });

        // ═══ v12.44.859 (Fase 4, ítem 4): la MARCA del evento se pinta en su registro público ═══
        // La pestaña Marca guarda color, logo, CSS propio, cabecera y pie que ninguna página
        // aplicaba. Aquí se piden ya saneados a /api/brand/<evento> (router público) y se aplican:
        //   - color    → variables CSS del documento (el CSS de la página las consume con su
        //                valor de siempre como respaldo)
        //   - logo     → el hueco #event-logo de la tarjeta (si la marca trae logo)
        //   - CSS      → <link> a /api/brand/<evento>/custom.css (hoja saneada y cacheada en servidor)
        //   - header/footer → insertados con SafeHtml.limpiar (lista blanca en el navegador)
        // Si la petición falla o el evento no existe, no se toca nada: la página queda EXACTA-
        // MENTE como hoy. Se ejecuta tras loadEvent para no pisar su decisión sobre el logo.
        async function aplicarMarcaEvento(cargaEvento) {
            const eventId = new URLSearchParams(window.location.search).get('event');
            if (!eventId || !window.SafeHtml) return; // sin evento no hay marca que pedir
            let marca; // el catch y el !ok cortan antes de usarla: null solo cuando no hay marca
            try {
                const r = await fetch('/api/brand/' + encodeURIComponent(eventId));
                marca = r.ok ? await r.json() : null;
            } catch (_) { return; }
            if (!marca) return;

            // Color: el servidor ya lo validó (#RGB/#RRGGBB); doble comprobación barata en cliente
            const color = window.SafeHtml.colorValido(marca.primary_color || '');
            if (color) {
                const estiloRaiz = document.documentElement.style;
                estiloRaiz.setProperty('--brand-primary', color);
                estiloRaiz.setProperty('--brand-primary-rgb', hexARgbTripleta(color));
            }

            // Logo de marca: pisa al del formulario (reg_logo_url) porque es la identidad del
            // evento; sin logo de marca no se toca nada de lo que loadEvent ya haya pintado.
            if (marca.logo_url) {
                try { if (cargaEvento) await cargaEvento; } catch (_) { /* la marca se pinta igual */ }
                    const cont = document.getElementById('event-logo');
                    if (cont) {
                        const img = cont.querySelector('img') || document.createElement('img');
                        img.src = marca.logo_url; // asignación por propiedad: nunca innerHTML con la URL
                        img.alt = 'Logo del evento';
                        if (!img.parentNode) cont.appendChild(img);
                        cont.classList.remove('hidden');
                    }
            }

            // Hoja de estilos propia del evento (el servidor ya la saneó y sirve como text/css)
            if (marca.has_custom_css && marca.custom_css_url) {
                const link = document.createElement('link');
                link.rel = 'stylesheet';
                link.href = marca.custom_css_url;
                document.head.appendChild(link);
            }

            // Cabecera y pie del organizador: SOLO pasa lo que la lista blanca de SafeHtml deje
            function llenarBloque(id, html) {
                if (!html) return;
                const bloque = document.getElementById(id);
                if (!bloque) return;
                const frag = window.SafeHtml.limpiar(html); // solo pasa lo de la lista blanca
                if (!frag.childNodes.length) return;
                bloque.appendChild(frag);
                bloque.classList.remove('hidden');
            }
            llenarBloque('brand-header', marca.header_html);
            llenarBloque('brand-footer', marca.footer_html);
        }

        // '#RRGGBB' o '#RGB' → 'r, g, b' (para rgba() en sombras y gradientes del CSS de la página)
        function hexARgbTripleta(color) {
            let hex = color.slice(1);
            if (hex.length === 3) hex = hex.split('').map(function (c) { return c + c; }).join('');
            const n = parseInt(hex, 16);
            return ((n >> 16) & 255) + ', ' + ((n >> 8) & 255) + ', ' + (n & 255);
        }

        const _cargaEvento = loadEvent(); // v12.44.859: la promesa la espera aplicarMarcaEvento antes de tocar el logo
        loadCaptcha();
        aplicarMarcaEvento(_cargaEvento);
