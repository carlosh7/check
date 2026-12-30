/**
 * modules/index.js
 * Exports centralizados de todos los módulos
 */

// Core
export { Config } from './core/Config.js?v=12.44.864';
export { AppStateManager } from './core/State.js?v=12.44.864';

// Utils
export { Constants } from './utils/Constants.js?v=12.44.864';

// Navigation
export { RouterManager } from './navigation/Router.js?v=12.44.864';
export { PersistenceManager } from './navigation/Persistence.js?v=12.44.864';

// Components
export { ToastManager } from './components/Toast.js?v=12.44.864';
export { ModalManager, hideModal } from './components/Modal.js?v=12.44.864';
export { TableManager } from './components/Table.js?v=12.44.864';
export { SidebarManager } from './components/Sidebar.js?v=12.44.864';
export { FormManager } from './components/Form.js?v=12.44.864';
export { DropdownManager } from './components/Dropdown.js?v=12.44.864';

// Views
export { ViewManagerInstance } from './views/ViewManager.js?v=12.44.864';
export { MyEventsViewInstance } from './views/MyEvents.js?v=12.44.864';
export { AdminViewInstance } from './views/Admin.js?v=12.44.864';
export { EventConfigViewInstance } from './views/EventConfig.js?v=12.44.864';
export { SystemViewInstance } from './views/System.js?v=12.44.864';

// Services
export { ApiServiceInstance } from './services/ApiService.js?v=12.44.864';
export { AuthServiceInstance } from './services/AuthService.js?v=12.44.864';
export { EventServiceInstance } from './services/EventService.js?v=12.44.864';
export { GuestServiceInstance } from './services/GuestService.js?v=12.44.864';

// Auth (v12.44.804 — cableado del respaldo v12.44.802)
export { SessionManager, SessionManagerInstance } from './auth/SessionManager.js?v=12.44.864';

// Views pendientes (v12.44.804 — cableado del respaldo v12.44.802)
export { EventManager, EventManagerInstance } from './views/EventManager.js?v=12.44.864';
export { GuestManager, GuestManagerInstance } from './views/GuestManager.js?v=12.44.864';

// Información de versión
export const MODULES_VERSION = '1.0.0';
export const MODULES_LAST_UPDATE = '2026-04-14';

// Estado de cada módulo
export const MODULES_STATUS = {
    core: {
        Config: '✅ Completo',
        State: '✅ Completo',
    },
    utils: {
        Constants: '✅ Completo',
    },
    navigation: {
        Router: '✅ Completo',
        Persistence: '✅ Completo',
    },
    components: {
        Toast: '✅ Completo',
        Modal: '✅ Completo',
        Table: '✅ Completo',
        Sidebar: '✅ Completo',
        Form: '✅ Completo',
        Dropdown: '✅ Completo',
    },
    views: {
        ViewManager: '✅ Completo',
        MyEvents: '✅ Completo',
        Admin: '✅ Completo',
        EventConfig: '✅ Completo',
        System: '✅ Completo',
    },
    services: {
        ApiService: '✅ Completo',
        AuthService: '✅ Completo',
        EventService: '✅ Completo',
        GuestService: '✅ Completo',
    },
    auth: {
        SessionManager: '✅ Completo (cableado v12.44.804)',
    },
    viewsPendientes: {
        EventManager: '✅ Completo (cableado v12.44.804)',
        GuestManager: '✅ Completo (cableado v12.44.804)',
    },
};