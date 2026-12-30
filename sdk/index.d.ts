export interface CheckClientOptions {
    apiKey: string;
    baseUrl?: string;
    timeout?: number;
}

export interface CheckEvent {
    id: string;
    name: string;
    date: string;
    location: string;
    status: string;
}

export interface CheckGuest {
    id: string;
    name: string;
    email: string;
    organization: string;
    checked_in: number;
    checkin_time: string | null;
    created_at: string;
}

export interface ListResponse<T> {
    data: T[];
    total: number;
}

export interface SingleResponse<T> {
    data: T;
}

/** Métricas globales de GET /api/v1/analytics (v12.44.852; datos sumados de maestra + bases de evento desde v12.44.859) */
export interface CheckAnalytics {
    totalEvents: number;
    totalGuests: number;
    totalChecked: number;
    conversionRate: number;
}

export class CheckClient {
    constructor(options: CheckClientOptions);
    getEvents(): Promise<ListResponse<CheckEvent>>;
    getEvent(id: string): Promise<SingleResponse<CheckEvent>>;
    getEventGuests(eventId: string): Promise<ListResponse<CheckGuest>>;
    /** Requiere scope analytics:read. Con `parcial: true` alguna base de evento se omitió (los campos no cambian). */
    getAnalytics(): Promise<SingleResponse<CheckAnalytics> & { parcial?: boolean }>;
}
