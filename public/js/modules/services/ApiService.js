/**
 * modules/services/ApiService.js
 * Wrapper de API para los módulos
 */

import { API as ApiClient } from '../../src/frontend/api.js?v=12.44.864';

class ApiService {
    constructor() {
        this.baseUrl = '/api';
        this.client = ApiClient;
    }
    
    // GET request
    async get(endpoint, options = {}) {
        return this.client.fetchAPI(endpoint, {
            method: 'GET',
            ...options
        });
    }
    
    // POST request
    async post(endpoint, data, options = {}) {
        return this.client.fetchAPI(endpoint, {
            method: 'POST',
            body: JSON.stringify(data),
            ...options
        });
    }
    
    // PUT request
    async put(endpoint, data, options = {}) {
        return this.client.fetchAPI(endpoint, {
            method: 'PUT',
            body: JSON.stringify(data),
            ...options
        });
    }
    
    // DELETE request
    async delete(endpoint, options = {}) {
        return this.client.fetchAPI(endpoint, {
            method: 'DELETE',
            ...options
        });
    }
    
    // PATCH request
    async patch(endpoint, data, options = {}) {
        return this.client.fetchAPI(endpoint, {
            method: 'PATCH',
            body: JSON.stringify(data),
            ...options
        });
    }
    
    // Métodos快捷
    async getEvents() {
        return this.get('/events');
    }
    
    async getEvent(eventId) {
        return this.get(`/events/${eventId}`);
    }
    
    async createEvent(eventData) {
        return this.post('/events', eventData);
    }
    
    async updateEvent(eventId, eventData) {
        return this.put(`/events/${eventId}`, eventData);
    }
    
    async deleteEvent(eventId) {
        return this.delete(`/events/${eventId}`);
    }
    
    async getGuests(eventId) {
        return this.get(`/guests/${eventId}`);
    }

    async addGuest(eventId, guestData) {
        // Endpoint real: POST /api/events/:id/attendance (events.routes.js)
        return this.post(`/events/${eventId}/attendance`, guestData);
    }

    async updateGuest(eventId, guestId, guestData) {
        // Endpoint real: PUT /api/events/:id/attendance/:attendanceId
        return this.put(`/events/${eventId}/attendance/${guestId}`, guestData);
    }

    async deleteGuest(eventId, guestId) {
        // Endpoint real: DELETE /api/events/:id/attendance/:attendanceId
        return this.delete(`/events/${eventId}/attendance/${guestId}`);
    }
    
    async checkInGuest(eventId, guestId) {
        return this.post(`/guests/checkin/${guestId}`, {});
    }
    
    async getUsers() {
        return this.get('/users');
    }
    
    async createUser(userData) {
        return this.post('/users', userData);
    }
    
    async updateUser(userId, userData) {
        return this.put(`/users/${userId}`, userData);
    }
    
    async deleteUser(userId) {
        return this.delete(`/users/${userId}`);
    }
    
    async login(credentials) {
        return this.post('/login', credentials);
    }
    
    async logout() {
        return this.post('/logout', {});
    }
    
    // Manejo de errores
    handleError(error) {
        console.error('[API_SERVICE] Error:', error);
        return {
            success: false,
            error: error.message || 'Error de conexión'
        };
    }
}

// Instancia singleton
export const ApiServiceInstance = new ApiService();

export default ApiServiceInstance;