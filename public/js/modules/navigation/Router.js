/**
 * modules/navigation/Router.js
 * Sistema de navegación y rutas
 */

import { AppStateManager } from '../core/State.js?v=12.44.864';

class Router {
    constructor() {
        this._isPushingState = false;
        this._hasHandledInitialNav = false;
        this._currentView = null;
        this._currentParams = {};
    }
    
    // Actualizar UI del sidebar
    updateSidebarUI(viewId) {
        document.querySelectorAll('.nav-item').forEach(btn => btn.classList.remove('active'));
        const activeBtn = document.getElementById('nav-btn-' + viewId);
        if (activeBtn) activeBtn.classList.add('active');
    }
    
    // Navegación básica - redirecciona a la función completa
    navigate(viewId) {
        this.navigateTo(viewId, {}, true);
    }
    
    // Navegación completa con parámetros
    navigateTo(viewId, params = {}, saveState = true) {
        // Obtener usuario desde window.App.state (fuente principal)
        const user = window.App?.state?.user || window.LS?.get('user');
        const userObj = user ? (typeof user === 'string' ? JSON.parse(user) : user) : null;
        const role = userObj?.role || 'INVITADO';
        
        
        
        if (!this.hasPermissionForView(role, viewId)) {
            console.warn(`[ROUTER] No permission for view: ${viewId} (role: ${role})`);
            return;
        }
        
        // Guardar estado si es necesario
        if (saveState) {
            this.saveViewState(viewId, params, role);
        }
        
        // Actualizar sidebar
        this.updateSidebarUI(viewId);
        
        // Actualizar estado interno
        this._currentView = viewId;
        this._currentParams = params;
        
        // IMPORTANTE: Llamar a App.showView directamente para evitar dependencia circular
        // NO llamar a App.navigate porque crea ciclo: App.navigate -> Router.navigateTo -> App.navigate
        if (window.App && typeof window.App.showView === 'function') {
            window.App.showView(viewId);
        } else if (window.App && typeof window.App._showAdminView === 'function') {
            // Fallback para vistas de evento
            window.App._showAdminView(params.id);
        } else {
            console.error('[ROUTER] No se encontró App.showView');
        }

        // v12.44.836 (auditoría clase C): restaurar la pestaña activa EN EL CONSUMIDOR VIVO.
        // La restauración que existía en App.navigate (switchConfigTab con
        // active_config_tab) quedó en una rama muerta: navigate() delega SIEMPRE aquí y
        // hace return, así que las pestañas de sub-grupo (promos/quiz/sorteos/system/email)
        // caían en su panel por defecto (staff/users) desde sidebar, F5 o Configuración.
        // Se ruta por switch*Tab para que syncTabGroup abra el grupo correcto. Idempotente.
        if (window.App && viewId === 'event-config' && typeof window.App.switchConfigTab === 'function') {
            const savedConfigTab = window.sessionStorage.getItem('active_config_tab') || 'staff';
            window.App.switchConfigTab(savedConfigTab);
        } else if (window.App && viewId === 'system' && typeof window.App.switchSystemTab === 'function') {
            const savedSystemTab = (window.LS && typeof window.LS.get === 'function') ? window.LS.get('active_system_tab') : null;
            window.App.switchSystemTab(params?.tab || savedSystemTab || 'users');
        }


    }
    
    // Obtener vista por defecto según rol
    getDefaultViewByRole(_role) {
        return { view: 'my-events', tab: null };
    }
    
    // Validar permisos para una vista
    hasPermissionForView(role, view, _tab) {
        // ADMIN tiene acceso a todo
        if (role === 'ADMIN') return true;
        
        // my-events accesible para todos
        if (view === 'my-events') return true;
        
        // system accesible para ADMIN y PRODUCTOR
        if (view === 'system' && (role === 'PRODUCTOR' || role === 'ADMIN')) return true;
        
        // admin accesible para ADMIN y PRODUCTOR
        if (view === 'admin' && (role === 'PRODUCTOR' || role === 'ADMIN')) return true;
        
        // event-config accesible para ADMIN y PRODUCTOR
        if (view === 'event-config' && (role === 'PRODUCTOR' || role === 'ADMIN')) return true;
        
        return false;
    }
    
    // Obtener vista actual
    getCurrentView() {
        return this._currentView;
    }
    
    // Obtener parámetros actuales
    getCurrentParams() {
        return this._currentParams;
    }
    
    // Verificar si ya se manejó la navegación inicial
    hasHandledInitialNav() {
        return this._hasHandledInitialNav;
    }
    
    // Marcar como navegación inicial handled
    setHandledInitialNav(value) {
        this._hasHandledInitialNav = value;
    }
    
    // Guardar estado de vista
    saveViewState(view, params, role) {
        if (window.App && typeof window.App.saveViewState === 'function') {
            window.App.saveViewState(view, params, role);
        }
    }
    
    // Navegación programática a eventos específicos
    navigateToEvent(eventId, view = 'admin') {
        this.navigateTo(view, { id: eventId }, true);
    }
    
    navigateToCreateEvent(_type = 'short') {
        // Lógica para crear evento
        
    }
}

// Instancia singleton
export const RouterManager = new Router();

// Export default
export default RouterManager;