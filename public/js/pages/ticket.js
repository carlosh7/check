// v12.44.863 (auditoría 2026-12-28, A39): COPIA LOCAL de las canónicas en /js/src/frontend/utils.js.
// Este guion es un guion clásico (no módulo ES) y no puede importarlas; el cuerpo debe mantenerse
// idéntico y la prueba hardening-fecha-evento-2026-12-30.test.js compara los textos. Las fechas sin
// hora («AAAA-MM-DD») son un día de calendario: JavaScript las lee como medianoche UTC y en Colombia
// salían un día antes; se interpretan como medianoche LOCAL.
function esFechaSoloDia(valor) {
    return typeof valor === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(valor);
}

function fechaDeEvento(valor) {
    if (esFechaSoloDia(valor)) {
        const partes = valor.split('-').map(Number);
        return new Date(partes[0], partes[1] - 1, partes[2]);
    }
    return new Date(valor);
}

        const API_URL = '/api';
        const urlParams = new URLSearchParams(window.location.search);
        const guestId = urlParams.get('g');
        const eventId = urlParams.get('e');
        
        let ticketData = null;

        async function loadTicket() {
            if (!guestId || !eventId) {
                showError('Boleto no válido. Faltan parámetros.');
                return;
            }

            try {
                // // v12.44.850 (auditoría 2026-11-25, F11): /api/events/:id exige sesión (401 para el invitado); la ruta pública es /api/event/:id
                const [eventRes, guestRes] = await Promise.all([
                    fetch(`${API_URL}/event/${eventId}`),
                    fetch(`${API_URL}/guests/by-id/${guestId}`)
                ]);

                if (!eventRes.ok || !guestRes.ok) {
                    showError('No se encontró el boleto solicitado.');
                    return;
                }
                const eventData = await eventRes.json();
                const guestData = await guestRes.json();

                ticketData = { event: eventData, guest: guestData };
                renderTicket();
                
                document.getElementById('loading').classList.add('hidden');
                document.getElementById('main-content').classList.remove('hidden');
                
            } catch (error) {
                console.error('Error cargando boleto:', error);
                showError('Error al cargar el boleto. Intenta nuevamente.');
            }
        }

        function renderTicket() {
            if (!ticketData) return;
            
            const { event, guest } = ticketData;
            
            document.getElementById('ticket-event-name').textContent = event.name;
            document.getElementById('ticket-guest-name').textContent = guest.name;
            // BLOQUE RETIRADO (v12.44.863, A39): new Date(event.date).toLocaleDateString(...) — la fecha sin hora del billete se pintaba un día antes al oeste de Greenwich.
            document.getElementById('ticket-date').textContent = fechaDeEvento(event.date).toLocaleDateString('es-ES', { 
                weekday: 'long', 
                year: 'numeric', 
                month: 'long', 
                day: 'numeric' 
            });
            document.getElementById('ticket-location').textContent = event.location;
            document.getElementById('ticket-guest-id').textContent = guest.id.substring(0, 8) + '...';
            
            // // v12.44.850 (auditoría 2026-11-25, F11): #ticket-logo es un <div> con un <img> dentro; se le asignaba .src al div
            const logoBox = document.getElementById('ticket-logo');
            const logoImg = logoBox ? logoBox.querySelector('img') : null;
            if (event.logo_url && logoImg) {
                logoImg.src = event.logo_url;
                logoImg.alt = `Logo ${event.name}`;
            } else if (logoBox) {
                logoBox.innerHTML = '<span class="material-symbols-outlined">event</span>';
            }
            
            const accent = event.ticket_accent_color || '#7c3aed';
            document.getElementById('ticket-header-bg').style.backgroundColor = `${accent}20`;
            
            generateQRCode();
        }

        async function generateQRCode() {
            if (!ticketData) return;
            
            const { event, guest } = ticketData;
            const qrContent = JSON.stringify({ g: guest.id, e: event.id });
            const canvas = document.getElementById('ticket-qr-canvas');
            const dark = event.qr_color_dark || '#000000';
            const light = event.qr_color_light || '#ffffff';
            const logoUrl = event.qr_logo_url;
            
            // v12.44.858 (auditoría 2026-12-28, A27): la rama de abajo era la que se ejecutaba SIEMPRE, porque la librería que
            // pedía ticket.html no existe en el CDN (404). Enviaba la imagen a buscar a api.qrserver.com —un servicio de
            // terceros— con el identificador del asistente dentro de la dirección. Queda retirada (comentada) y en su lugar
            // un aviso: el generador va ahora con el propio proyecto y nada sale del equipo.
            if (typeof qrcode === 'undefined') {
                /* BLOQUE RETIRADO (v12.44.858, A27) — pedía el código a un tercero:
                const qrImg = document.createElement('img');
                qrImg.src = `https://api.qrserver.com/v1/create-qr-code/?size=400x400&data=${encodeURIComponent(qrContent)}&color=${dark.replace('#','')}&bgcolor=${light.replace('#','')}`;
                qrImg.className = 'ticket-qr-img';
                canvas.parentElement.appendChild(qrImg);
                canvas.remove();
                return;
                */
                avisoQr(canvas, 'El código QR no se pudo generar. Recarga la página.');
                return;
            }
            
            try {
                const qrDataUrl = await qrcode.toDataURL(qrContent, { 
                    width: 400, 
                    margin: 1,
                    color: { dark, light },
                    errorCorrectionLevel: logoUrl ? 'H' : 'M'
                });
                
                if (logoUrl) {
                    const img = new Image();
                    img.onload = () => {
                        const ctx = canvas.getContext('2d');
                        const qrImg = new Image();
                        qrImg.onload = () => {
                            canvas.width = qrImg.width;
                            canvas.height = qrImg.height;
                            ctx.drawImage(qrImg, 0, 0);
                            
                            const logoImg = new Image();
                            logoImg.crossOrigin = "Anonymous";
                            logoImg.onload = () => {
                                const size = canvas.width * 0.2;
                                const x = (canvas.width - size) / 2;
                                const y = (canvas.height - size) / 2;
                                ctx.fillStyle = light;
                                ctx.fillRect(x-5, y-5, size+10, size+10);
                                ctx.drawImage(logoImg, x, y, size, size);
                            };
                            logoImg.src = logoUrl;
                        };
                        qrImg.src = qrDataUrl;
                    };
                    img.src = qrDataUrl;
                } else {
                    const img = new Image();
                    img.onload = () => {
                        canvas.width = img.width;
                        canvas.height = img.height;
                        const ctx = canvas.getContext('2d');
                        ctx.drawImage(img, 0, 0);
                    };
                    img.src = qrDataUrl;
                }
            } catch (error) {
                console.error('Error generando QR:', error);
                avisoQr(canvas, 'El código QR no se pudo generar. Recarga la página.');
            }
        }

        // v12.44.858 (auditoría 2026-12-28, A27): reemplaza el hueco del código por un aviso legible (antes quedaba en blanco)
        function avisoQr(canvas, mensaje) {
            if (!canvas || !canvas.parentElement) return;
            const aviso = document.createElement('div');
            aviso.className = 'ticket-qr-img';
            aviso.setAttribute('role', 'alert');
            aviso.style.cssText = 'display:flex;align-items:center;justify-content:center;min-height:180px;padding:1rem;text-align:center;font-size:.85rem';
            aviso.textContent = mensaje;
            canvas.parentElement.appendChild(aviso);
            canvas.remove();
        }

        function downloadTicket() {
            const container = document.getElementById('ticket-container');
            if (!container || typeof html2canvas === 'undefined') {
                alert("Error: Motor de captura no disponible.");
                return;
            }
            
            html2canvas(container, {
                useCORS: true,
                scale: 2,
                backgroundColor: null,
                logging: false
            }).then(canvas => {
                const link = document.createElement('a');
                const guestName = ticketData?.guest?.name?.replace(/\s+/g, '_') || 'ticket';
                link.download = `Boleto_${guestName}.png`;
                link.href = canvas.toDataURL('image/png');
                link.click();
            }).catch(error => {
                console.error('Error descargando boleto:', error);
                alert("Error al generar la imagen del boleto.");
            });
        }

        function shareTicket() {
            if (!ticketData) return;
            
            const { guest, event } = ticketData;
            const url = window.location.href;
            const text = encodeURIComponent(`¡Hola ${guest.name}! Aquí tienes tu boleto para ${event.name}: ${url}`);
            
            if (navigator.share) {
                navigator.share({
                    title: `Boleto para ${event.name}`,
                    text: `¡Hola ${guest.name}! Aquí tienes tu boleto para ${event.name}`,
                    url: url
                });
            } else {
                window.open(`https://wa.me/?text=${text}`, '_blank');
            }
        }

        function showError(message) {
            document.getElementById('loading').innerHTML = `
                <div class="ticket-error">
                    <div class="ticket-error-icon">
                        <span class="material-symbols-outlined">error</span>
                    </div>
                    <p class="ticket-error-message">${message}</p>
                    <p class="ticket-error-hint">Verifica el enlace o contacta al organizador.</p>
                </div>
            `;
        }

        document.getElementById('btn-download').addEventListener('click', downloadTicket);
        document.getElementById('btn-share').addEventListener('click', shareTicket);

        loadTicket();
