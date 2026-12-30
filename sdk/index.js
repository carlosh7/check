class CheckClient {
    constructor(options = {}) {
        if (!options.apiKey) throw new Error('apiKey es requerida');
        this.apiKey = options.apiKey;
        // v12.44.863: el default anterior ('https://check.app') era un marcador de posición
        // que no existe; el default real es una instalación local con la plantilla del repo
        // (puerto publicado solo en 127.0.0.1, HOST_PORT default 13000). Para producción,
        // pasa SIEMPRE tu baseUrl (p. ej. 'https://tudominio.com').
        this.baseUrl = options.baseUrl || 'http://127.0.0.1:13000';
        this.timeout = options.timeout || 15000;
    }

    async request(path) {
        const url = this.baseUrl.replace(/\/+$/, '') + path;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), this.timeout);
        try {
            const res = await fetch(url, {
                headers: { 'x-api-key': this.apiKey, 'Accept': 'application/json' },
                signal: controller.signal
            });
            if (!res.ok) {
                const err = await res.json().catch(() => ({ error: res.statusText }));
                throw new Error(err.error || `HTTP ${res.status}`);
            }
            return res.json();
        } finally {
            clearTimeout(timer);
        }
    }

    async getEvents() {
        return this.request('/api/v1/events');
    }

    async getEvent(id) {
        return this.request(`/api/v1/events/${encodeURIComponent(id)}`);
    }

    async getEventGuests(eventId) {
        return this.request(`/api/v1/events/${encodeURIComponent(eventId)}/guests`);
    }

    /**
     * Métricas globales de la plataforma (requiere scope analytics:read).
     * v12.44.852 (I12): la API v1 expone /api/v1/analytics.
     */
    async getAnalytics() {
        return this.request('/api/v1/analytics');
    }
}

module.exports = { CheckClient };
