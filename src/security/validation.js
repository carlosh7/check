/**
 * Zod Validation Schemas
 * Esquemas de validación para inputs de API
 * @module security/validation
 * @version 12.3.1
 * 
 * @example
 * const { schemas, validate } = require('./security/validation');
 * const result = validate(schemas.login, { username: 'test@test.com', password: 'pass123' });
 * if (!result.valid) {
 *     logger.info('Errores:', result.errors);
 * }
 */

const z = require('zod');
// v12.44.802: toda contraseña nueva usa la política fuerte centralizada
// (longitud mínima + mayúscula + minúscula + número). La lista de contraseñas
// expuestas se valida por separado con isExposedPassword()/validatePasswordStrength().
const { strongPasswordSchema } = require('./password-policy');

const emailSchema = z.string().email('Email inválido');
const passwordSchema = strongPasswordSchema;
z.string().min(1, 'ID requerido');

/**
 * Esquemas de validación Zod
 * @type {Object}
 */
const schemas = {
    /** @type {z.ZodSchema} Login credentials */
    login: z.object({
        username: z.string().min(1, 'Email requerido'),
        password: z.string().min(1, 'Contraseña requerida')
    }),

    /** @type {z.ZodSchema} User registration */
    signup: z.object({
        username: emailSchema,
        password: passwordSchema,
        display_name: z.string().min(1, 'Nombre requerido').max(100),
        role: z.enum(['ADMIN', 'PRODUCTOR', 'LOGISTICO', 'ORGANIZER']).optional()
    }),

    /**
     * v12.44.802: Wizard de primer arranque — creación del primer admin.
     * El endpoint además exige que no exista ningún usuario en la BD.
     */
    setupAdmin: z.object({
        username: emailSchema,
        password: passwordSchema,
        display_name: z.string().min(1, 'Nombre requerido').max(100)
    }),

    createUser: z.object({
        username: emailSchema,
        password: passwordSchema,
        display_name: z.string().min(1, 'Nombre requerido').max(100),
        role: z.enum(['ADMIN', 'PRODUCTOR', 'STAFF', 'CLIENTE', 'LOGISTICO', 'ORGANIZER']),
        phone: z.string().max(20).optional(),
        group_id: z.union([z.string(), z.number()]).optional()
    }),

    updateUser: z.object({
        display_name: z.string().max(100).optional(),
        role: z.enum(['ADMIN', 'PRODUCTOR', 'STAFF', 'CLIENTE', 'LOGISTICO', 'ORGANIZER']).optional(),
        group_id: z.union([z.string(), z.number(), z.null()]).optional(),
        status: z.enum(['APPROVED', 'PENDING', 'SUSPENDED']).optional()
    }),

    changePassword: z.object({
        currentPassword: z.string().min(1, 'Contraseña actual requerida'),
        newPassword: passwordSchema
    }),

    createEvent: z.object({
        name: z.string().min(1, 'Nombre requerido').max(200),
        date: z.string().min(1, 'Fecha requerida'),
        end_date: z.string().optional().or(z.literal('')),
        location: z.string().max(500).optional().or(z.literal('')),
        description: z.string().max(2000).optional().or(z.literal('')),
        group_id: z.union([z.string(), z.number()]).optional().or(z.literal('')),
        reg_title: z.string().optional().or(z.literal('')),
        reg_welcome_text: z.string().optional().or(z.literal('')),
        reg_success_message: z.string().optional().or(z.literal('')),
        reg_policy: z.string().optional().or(z.literal('')),
        reg_show_phone: z.union([z.boolean(), z.number()]).optional(),
        reg_show_org: z.union([z.boolean(), z.number()]).optional(),
        reg_show_position: z.union([z.boolean(), z.number()]).optional(),
        reg_show_vegan: z.union([z.boolean(), z.number()]).optional(),
        reg_show_dietary: z.union([z.boolean(), z.number()]).optional(),
        reg_show_gender: z.union([z.boolean(), z.number()]).optional(),
        reg_require_agreement: z.union([z.boolean(), z.number()]).optional(),
        reg_min_age: z.number().int().min(0).max(120).optional(),
        qr_color_dark: z.string().optional(),
        qr_color_light: z.string().optional(),
        qr_logo_url: z.string().optional().or(z.literal('')),
        ticket_bg_url: z.string().optional().or(z.literal('')),
        ticket_accent_color: z.string().optional(),
        reg_email_whitelist: z.string().optional().or(z.literal('')),
        reg_email_blacklist: z.string().optional().or(z.literal('')),
        venue_id: z.string().optional().nullable()
    }),

    updateEvent: z.object({
        name: z.string().min(1).max(200).optional(),
        date: z.string().optional(),
        end_date: z.string().optional().or(z.literal('')),
        location: z.string().max(500).optional().or(z.literal('')),
        description: z.string().max(2000).optional().or(z.literal('')),
        status: z.enum(['ACTIVE', 'INACTIVE', 'COMPLETED']).optional(),
        group_id: z.string().optional().nullable(),
        client_id: z.union([z.string(), z.number()]).optional().nullable(),
        reg_title: z.string().optional().or(z.literal('')),
        // C-4/C-11 (v12.44.820): estos campos faltaban y el UPDATE los filtraba en
        // silencio — la política/config de registro y los datos de pago del evento no
        // se podían cambiar por PUT /api/events/:id.
        reg_welcome_text: z.string().optional().or(z.literal('')),
        reg_success_message: z.string().optional().or(z.literal('')),
        reg_policy: z.string().max(100000).optional().or(z.literal('')),
        reg_logo_url: z.string().optional().or(z.literal('')),
        reg_show_phone: z.union([z.boolean(), z.number()]).optional(),
        reg_show_org: z.union([z.boolean(), z.number()]).optional(),
        reg_show_position: z.union([z.boolean(), z.number()]).optional(),
        reg_show_vegan: z.union([z.boolean(), z.number()]).optional(),
        reg_show_dietary: z.union([z.boolean(), z.number()]).optional(),
        reg_show_gender: z.union([z.boolean(), z.number()]).optional(),
        reg_require_agreement: z.union([z.boolean(), z.number()]).optional(),
        reg_min_age: z.number().int().min(0).max(120).optional(),
        payment_required: z.union([z.boolean(), z.number()]).optional(),
        currency: z.string().max(10).optional(),
        stripe_account: z.string().max(200).optional().nullable(),
        paypal_email: z.string().max(200).optional().or(z.literal('')).nullable(),
        qr_color_dark: z.string().optional(),
        qr_color_light: z.string().optional(),
        ticket_bg_url: z.string().optional(),
        ticket_accent_color: z.string().optional(),
        // v12.44.856 (auditoría 2026-12-28, A3): ajuste por evento de la pre-inscripción con
        // aprobación (APAGADO por defecto). Se envía como true/false (o 1/0) en PUT /api/events/:id.
        pre_registration_enabled: z.union([z.boolean(), z.number()]).optional(),
        venue_id: z.string().optional().nullable()
    }),

    createGuest: z.object({
        name: z.string().min(1, 'Nombre requerido').max(200),
        email: z.string().email().optional().or(z.literal('')),
        phone: z.string().max(50).optional(),
        organization: z.string().max(200).optional(),
        gender: z.enum(['M', 'F', 'O']).optional(),
        position: z.string().max(200).optional(),
        dietary_notes: z.string().max(500).optional()
    }),

    broadcastEmail: z.object({
        event_id: z.union([z.string(), z.number()]),
        subject: z.string().min(1, 'Asunto requerido').max(500),
        body: z.string().min(1, 'Cuerpo requerido').max(50000)
    }),

    smtpConfig: z.object({
        smtp_host: z.string().max(200).optional(),
        smtp_port: z.number().int().min(1).max(65535).optional(),
        smtp_user: z.string().max(200).optional(),
        smtp_pass: z.string().optional(),
        smtp_secure: z.boolean().optional(),
        from_name: z.string().max(200).optional(),
        from_email: z.string().email().optional()
    }),

    queueControl: z.object({
        action: z.enum(['pause', 'resume', 'stop', 'clear']),
        event_id: z.union([z.string(), z.number()]).optional()
    }),

    idParam: z.object({
        id: z.union([z.string(), z.number()])
    }),

    eventIdParam: z.object({
        eventId: z.union([z.string(), z.number()])
    }),

    guestIdParam: z.object({
        guestId: z.union([z.string(), z.number()])
    }),

    pagination: z.object({
        page: z.coerce.number().int().min(1).default(1),
        limit: z.coerce.number().int().min(1).max(500).default(50),
        search: z.string().max(200).optional()
    }),

    passwordResetRequest: z.object({
        username: emailSchema
    }),

    verifyResetCode: z.object({
        code: z.string().length(6, 'Código de 6 dígitos')
    }),

    resetPassword: z.object({
        code: z.string().length(6),
        new_password: passwordSchema
    }),

    createWebhook: z.object({
        event_id: z.union([z.string(), z.number(), z.null()]).optional(),
        name: z.string().min(1, 'Nombre requerido').max(200),
        url: z.string().url('URL inválida').max(500),
        secret: z.string().max(100).optional(),
        events: z.array(z.string()).min(1, 'Debe seleccionar al menos un evento'),
        headers: z.record(z.string()).optional(),
        status: z.enum(['ACTIVE', 'INACTIVE']).optional()
    }),

    updateWebhook: z.object({
        event_id: z.union([z.string(), z.number(), z.null()]).optional(),
        name: z.string().min(1).max(200).optional(),
        url: z.string().url('URL inválida').max(500).optional(),
        secret: z.string().max(100).optional(),
        events: z.array(z.string()).min(1).optional(),
        headers: z.record(z.string()).optional(),
        status: z.enum(['ACTIVE', 'INACTIVE']).optional()
    }),

    // v12.44.854 (auditoría 2026-12-28, A11): la ruta pública POST /public-register no validaba
    // su entrada (name/email hasta 10 MB, category_id inexistente aceptado). El email se
    // NORMALIZA (trim + minúsculas) para que whitelist/blacklist y deduplicación no se salten
    // con mayúsculas (p. ej. A@Dominio.com). Campos vacíos de formulario ('') se tratan como
    // ausentes para no romper clientes existentes.
    publicRegister: z.object({
        event_id: z.string().uuid('Evento inválido'),
        name: z.string().min(1, 'Nombre requerido').max(120),
        email: z.string().email('Email inválido').max(254).transform(v => v.trim().toLowerCase()),
        phone: z.preprocess(v => (v === '' || v === null ? undefined : v), z.string().max(30).optional()),
        organization: z.preprocess(v => (v === '' || v === null ? undefined : v), z.string().max(200).optional()),
        position: z.preprocess(v => (v === '' || v === null ? undefined : v), z.string().max(200).optional()),
        gender: z.preprocess(v => (v === '' || v === null ? undefined : v), z.enum(['M', 'F', 'O']).optional()),
        dietary_notes: z.preprocess(v => (v === '' || v === null ? undefined : v), z.string().max(500).optional()),
        age: z.preprocess(v => (v === '' || v === null ? undefined : v), z.coerce.number().int().min(1).max(120).optional()),
        category_id: z.preprocess(v => (v === '' || v === null ? undefined : v), z.string().uuid('Categoría inválida').optional()),
        agreement: z.boolean().optional(),
        captcha_token: z.string().optional(),
        captcha_answer: z.string().optional(),
        plus_ones: z.array(z.object({
            name: z.string().min(1).max(120),
            email: z.preprocess(v => (v === '' || v === null ? undefined : v), z.string().email().optional()),
            phone: z.preprocess(v => (v === '' || v === null ? undefined : v), z.string().max(30).optional())
        })).max(20).optional(),
        plusone_declaration: z.boolean().optional(),
        custom_fields: z.record(z.string().max(2000)).optional()
    }),

    // v12.44.856 (auditoría 2026-12-28, A3): alta de PRE-INSCRIPCIÓN por el organizador
    // (POST /api/events/:eventId/pre-registrations). Mismos campos del formulario público,
    // pero el evento viene en la URL (no en el cuerpo) y el captcha no aplica: el endpoint
    // está tras sesión (ADMIN/PRODUCTOR/ORGANIZER + acceso al evento).
    preRegistrationCreate: z.object({
        name: z.string().min(1, 'Nombre requerido').max(120),
        email: z.string().email('Email inválido').max(254).transform(v => v.trim().toLowerCase()),
        phone: z.preprocess(v => (v === '' || v === null ? undefined : v), z.string().max(30).optional()),
        organization: z.preprocess(v => (v === '' || v === null ? undefined : v), z.string().max(200).optional()),
        position: z.preprocess(v => (v === '' || v === null ? undefined : v), z.string().max(200).optional()),
        gender: z.preprocess(v => (v === '' || v === null ? undefined : v), z.enum(['M', 'F', 'O']).optional()),
        dietary_notes: z.preprocess(v => (v === '' || v === null ? undefined : v), z.string().max(500).optional()),
        category_id: z.preprocess(v => (v === '' || v === null ? undefined : v), z.string().uuid('Categoría inválida').optional())
    })
};

/**
 * Valida datos usando un schema Zod
 * @param {z.ZodSchema} schema - Schema Zod a usar para validación
 * @param {Object} data - Datos a validar
 * @returns {{valid: boolean, data?: Object, errors?: string[]}} Resultado de validación
 * 
 * @example
 * const result = validate(schemas.login, req.body);
 * if (!result.valid) {
 *     return res.status(400).json({ errors: result.errors });
 * }
 */
function validate(schema, data) {
    if (!schema || typeof schema.safeParse !== 'function') {
        console.error('[VALIDATE ERROR] Invalid schema provided:', typeof schema);
        return { valid: false, errors: ['Invalid validation schema'] };
    }
    
    const result = schema.safeParse(data);
    if (!result.success) {
        const issues = result.error.issues || result.error.errors || [];
        const errors = issues.map(e => `${e.path.join('.')}: ${e.message}`);
        return { valid: false, errors };
    }
    return { valid: true, data: result.data };
}

module.exports = { schemas, validate };
