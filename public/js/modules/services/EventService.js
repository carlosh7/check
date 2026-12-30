/**
 * modules/services/EventService.js
 * Servicio de gestión de eventos
 */

// v12.44.863 (auditoría 2026-12-28, A39): la fecha de un evento sin hora («AAAA-MM-DD») se interpreta
// como medianoche LOCAL, no UTC (en Colombia se pintaba un día antes). Canónica en /js/src/frontend/utils.js.
import { fechaDeEvento } from '../../src/frontend/utils.js?v=12.44.864';
import { ApiServiceInstance } from './ApiService.js?v=12.44.864';
import { AppStateManager } from '../core/State.js?v=12.44.864';
import { ToastManager } from '../components/Toast.js?v=12.44.864';

// v12.44.859 (auditoría 2026-12-28, M8): neutralización de fórmulas CSV. Una celda que empieza por
// "=", "+", "-" o "@" (o tabulador/salto de línea tras espacios) se ejecuta como fórmula en Excel;
// se neutraliza anteponiendo un apóstrofo y se entrecomilla si toca. Este servicio es módulo ES y
// `public/js/modules/csv-safe.js` es un script clásico (sin `export`, lo usará app.js como
// window.CsvSafe), así que NO se puede importar desde aquí: se duplica la MISMA lógica.
// Fuentes de verdad (mantener sincronizadas):
//   - public/js/modules/csv-safe.js  (navegador, script clásico → window.CsvSafe)
//   - src/utils/csv-safe.js          (servidor, CommonJS → csvCell/csvField/csvRow)
function csvField(value, separador) {
    const sep = separador || ',';
    // Un número de verdad (un importe negativo, p. ej.) no es una fórmula: tal cual, sin apóstrofo.
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    const text = (value === null || value === undefined) ? '' : String(value);
    const safe = /^\s*[=+\-@\t\r\n]/.test(text) ? "'" + text : text;
    return /["\r\n]/.test(safe) || safe.indexOf(sep) > -1 ? '"' + safe.replace(/"/g, '""') + '"' : safe;
}

// v12.44.859 (auditoría 2026-12-28, hallado en el ensayo de la Fase 4): la lista completa se guardaba aquí SIN
// caducar. El panel deja pasar 30 s su propia copia y después vuelve a pedir ésta: un evento borrado desde el
// panel reaparecía en la lista (fantasma hasta pulsar F5) y lo cambiado desde otro equipo no aparecía nunca.
// El panel ya pide siempre al servidor (app.js, _loadEventsWithService); por si otro código usa esta copia,
// ahora caduca a los 30 s, igual que la del panel.
const TTL_LISTA_COMPLETA_MS = 30000;

class EventService {
    constructor() {
        this.cache = new Map();
        this._listaCargoEn = 0; // cuándo se trajo del servidor la lista completa
    }
    
    // Obtener todos los eventos
    async getAll(force = false) {
        try {
            // BLOQUE RETIRADO (v12.44.859, lista fantasma): la copia se devolvía sin mirar su edad.
            // if (!force && this.cache.has('all')) {
            //     return this.cache.get('all');
            // }
            if (!force && this.cache.has('all') && (Date.now() - this._listaCargoEn) < TTL_LISTA_COMPLETA_MS) {
                return this.cache.get('all');
            }
            
            const response = await ApiServiceInstance.getEvents();
            
            // fetchAPI devuelve array directamente o {success, events}
            const events = Array.isArray(response) ? response : (response.events || []);
            
            // BLOQUE RETIRADO (v12.44.859): una lista vacía no se guardaba, así que la copia vieja seguía dentro
            // y podía devolverse como válida en la llamada siguiente. Ahora la lista vacía también se guarda.
            // if (events.length > 0) {
            //     this.cache.set('all', events);
            //     AppStateManager.set('events', events);
            //     return events;
            // } else {
            //     return [];
            // }
            this.cache.set('all', events);
            this._listaCargoEn = Date.now();
            AppStateManager.set('events', events);
            return events;
        } catch (error) {
            console.error('[EVENTS] Error:', error);
            return [];
        }
    }
    
    // Limpiar cache
    clearCache() {
        this.cache.clear();
        this._listaCargoEn = 0;
    }
    
    // Obtener evento por ID
    async getById(eventId) {
        // Check cache first
        if (this.cache.has(eventId)) {
            return this.cache.get(eventId);
        }
        
        try {
            const response = await ApiServiceInstance.getEvent(eventId);
            
            if (response.success) {
                this.cache.set(eventId, response.event);
                AppStateManager.set('event', response.event);
                return response.event;
            } else {
                ToastManager.error('Error', response.error || 'No se pudo cargar el evento');
                return null;
            }
        } catch (error) {
            console.error('[EVENTS] Error:', error);
            return null;
        }
    }
    
    // Crear evento
    async create(eventData) {
        try {
            const response = await ApiServiceInstance.createEvent(eventData);
            
            if (response.success) {
                ToastManager.success('Éxito', 'Evento creado correctamente');
                
                // Add to cache and state
                const events = AppStateManager.get('events') || [];
                events.unshift(response.event);
                AppStateManager.set('events', events);
                
                return response.event;
            } else {
                ToastManager.error('Error', response.error || 'No se pudo crear el evento');
                return null;
            }
        } catch (error) {
            console.error('[EVENTS] Error:', error);
            ToastManager.error('Error', 'Error de conexión');
            return null;
        }
    }
    
    // Actualizar evento
    async update(eventId, eventData) {
        try {
            const response = await ApiServiceInstance.updateEvent(eventId, eventData);
            
            if (response.success) {
                ToastManager.success('Éxito', 'Evento actualizado');
                
                // Update cache
                this.cache.set(eventId, response.event);
                
                // Update state
                const events = AppStateManager.get('events') || [];
                const index = events.findIndex(e => e.id === eventId);
                if (index !== -1) {
                    events[index] = response.event;
                    AppStateManager.set('events', events);
                }
                
                // Update current event if it's the same
                const currentEvent = AppStateManager.get('event');
                if (currentEvent?.id === eventId) {
                    AppStateManager.set('event', response.event);
                }
                
                return response.event;
            } else {
                ToastManager.error('Error', response.error || 'No se pudo actualizar');
                return null;
            }
        } catch (error) {
            console.error('[EVENTS] Error:', error);
            return null;
        }
    }
    
    // Eliminar evento
    async delete(eventId) {
        try {
            const response = await ApiServiceInstance.deleteEvent(eventId);
            
            if (response.success) {
                ToastManager.success('Eliminado', 'Evento eliminado');
                
                // Remove from cache
                this.cache.delete(eventId);
                
                // Remove from state
                const events = AppStateManager.get('events') || [];
                const filtered = events.filter(e => e.id !== eventId);
                AppStateManager.set('events', filtered);
                
                return true;
            } else {
                ToastManager.error('Error', response.error || 'No se pudo eliminar');
                return false;
            }
        } catch (error) {
            console.error('[EVENTS] Error:', error);
            return false;
        }
    }
    
    // Buscar eventos
    async search(query) {
        const events = AppStateManager.get('events') || [];
        
        if (!query.trim()) return events;
        
        const lowerQuery = query.toLowerCase();
        return events.filter(event => 
            event.name?.toLowerCase().includes(lowerQuery) ||
            event.client?.toLowerCase().includes(lowerQuery) ||
            event.location?.toLowerCase().includes(lowerQuery)
        );
    }
    
    // Filtrar eventos
    async filterByStatus(status) {
        const events = AppStateManager.get('events') || [];
        
        if (!status) return events;
        
        return events.filter(e => e.status === status);
    }
    
    // Filtrar eventos por cliente
    async filterByClient(client) {
        const events = AppStateManager.get('events') || [];
        
        if (!client) return events;
        
        return events.filter(e => e.client === client);
    }
    
    // Obtener eventos próximos
    async getUpcoming() {
        const events = AppStateManager.get('events') || [];
        const now = new Date();
        
        return events.filter(e => {
            // BLOQUE RETIRADO (v12.44.863, A39): const eventDate = new Date(e.date); — medianoche UTC; el filtro de próximos comparaba contra la fecha desplazada.
            const eventDate = fechaDeEvento(e.date);
            return e.status === 'upcoming' && eventDate > now;
        // BLOQUE RETIRADO (v12.44.863, A39): }).sort((a, b) => new Date(a.date) - new Date(b.date)); — orden sobre medianoche UTC.
        }).sort((a, b) => fechaDeEvento(a.date) - fechaDeEvento(b.date));
    }
    
    // Obtener eventos activos
    async getActive() {
        const events = AppStateManager.get('events') || [];
        return events.filter(e => e.status === 'active');
    }
    
    // Obtener eventos finalizados
    async getCompleted() {
        const events = AppStateManager.get('events') || [];
        return events.filter(e => e.status === 'completed');
    }
    
    // Exportar eventos
    exportToCSV(events) {
        if (!events || events.length === 0) {
            ToastManager.warning('Sin datos', 'No hay eventos para exportar');
            return;
        }
        
        // BLOQUE RETIRADO (v12.44.859, M8): el armado casero `"${v}"` solo entrecomillaba y NO
        // neutralizaba fórmulas (un nombre "=HYPERLINK(...)" se ejecutaba en Excel). Ahora cada
        // celda pasa por csvField (lógica gemela de public/js/modules/csv-safe.js). Original:
        // const csv = [
        //     ['Nombre', 'Cliente', 'Fecha', 'Ubicación', 'Estado'].join(','),
        //     ...events.map(e => [
        //         `"${e.name || ''}"`,
        //         `"${e.client || ''}"`,
        //         `"${e.date || ''}"`,
        //         `"${e.location || ''}"`,
        //         `"${e.status || ''}"`
        //     ].join(','))
        // ].join('\n');
        const csv = [
            ['Nombre', 'Cliente', 'Fecha', 'Ubicación', 'Estado'].join(','),
            ...events.map(e => [
                csvField(e.name || ''),
                csvField(e.client || ''),
                csvField(e.date || ''),
                csvField(e.location || ''),
                csvField(e.status || '')
            ].join(','))
        ].join('\n');
        
        const blob = new Blob([csv], { type: 'text/csv' });
        const url = URL.createObjectURL(blob);
        
        const a = document.createElement('a');
        a.href = url;
        a.download = `eventos_${new Date().toISOString().split('T')[0]}.csv`;
        a.click();
        
        URL.revokeObjectURL(url);
        
        ToastManager.success('Exportado', `${events.length} eventos exportados`);
    }
    
    // Filtrar eventos (lógica pura)
    filterEvents(events, { searchTerm = '', clientFilter = '', statusFilter = '', userId = null, userRole = 'ADMIN', groups = [] }) {
        let filtered = Array.isArray(events) ? [...events] : [];
        
        if (userRole === 'PRODUCTOR' && userId) {
            filtered = filtered.filter(e => e.user_id === userId);
        }
        
        if (searchTerm) {
            const normalize = (str) => str.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
            const normalizedTerm = normalize(searchTerm);
            
            filtered = filtered.filter(ev => {
                const clientNames = ev.client_names || '';
                const groupName = (groups || []).find(g => g.id === ev.group_id)?.name || '';
                const searchable = normalize(`${ev.name} ${ev.location || ''} ${ev.description || ''} ${clientNames} ${groupName}`);
                return searchable.includes(normalizedTerm);
            });
        }
        
        if (clientFilter) {
            filtered = filtered.filter(ev => {
                const ids = ev.client_ids ? ev.client_ids.split(',').map(id => id.trim()) : [];
                return ids.some(id => String(id) === String(clientFilter));
            });
        }
        
        if (statusFilter) {
            filtered = filtered.filter(ev => this._getEventStatus(ev) === statusFilter);
        }
        
        return filtered;
    }
    
    // Estado del evento
    _getEventStatus(event) {
        if (!event) return 'draft';
        const now = new Date();
        // BLOQUE RETIRADO (v12.44.863, A39): const fecha = event.date ? new Date(event.date) : null; — medianoche UTC; el estado salía desplazado 5 h.
        const fecha = event.date ? fechaDeEvento(event.date) : null;
        if (!fecha) return 'draft';
        if (event.status === 'cancelled') return 'cancelled';
        if (event.status === 'inactive') return 'inactive';
        if (now < fecha) return event.status === 'draft' ? 'draft' : 'upcoming';
        // BLOQUE RETIRADO (v12.44.863, A39): const endDate = event.end_date ? new Date(event.end_date) : null; — medianoche UTC.
        const endDate = event.end_date ? fechaDeEvento(event.end_date) : null;
        if (endDate && now > endDate) return 'completed';
        if (event.has_checkin === 1 || event.has_guests === 1) return 'active';
        return 'completed';
    }
    
}

export const EventServiceInstance = new EventService();

export default EventServiceInstance;