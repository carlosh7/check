const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const { db } = require('../../database');
const { v4: uuidv4 } = require('uuid');
const { getStatus, migrateExistingPasswords } = require('../security/encryption');
const { authMiddleware } = require('../middleware/auth');
const logger = require('../utils/logger');

function verifyGitHubSignature(payload, signature) {
    const secret = process.env.DEPLOY_WEBHOOK_SECRET;
    if (!secret || !signature) return false;
    const computed = 'sha256=' + crypto.createHmac('sha256', secret).update(payload).digest('hex');
    try {
        return crypto.timingSafeEqual(Buffer.from(computed), Buffer.from(signature));
    } catch {
        return false;
    }
}

router.post('/deploy/webhook', async (req, res) => {
    const signature = req.headers['x-hub-signature-256'];
    const event = req.headers['x-github-event'];

    // v12.44.859 (auditoría 2026-12-28): sin DEPLOY_WEBHOOK_SECRET el webhook está DESACTIVADO en
    // este servidor — no es un error de firma. Un 401 hacía creer a quien llama que su secreto
    // estaba mal; 503 dice claramente que el servicio no está disponible aquí.
    if (!process.env.DEPLOY_WEBHOOK_SECRET) {
        logger.warn('[DEPLOY] Webhook de despliegue desactivado: DEPLOY_WEBHOOK_SECRET no está configurada (petición de ' + req.ip + ')');
        return res.status(503).json({ error: 'Webhook de despliegue desactivado en este servidor' });
    }

    if (!verifyGitHubSignature(req.body, signature)) {
        logger.warn('[DEPLOY] Invalid signature from ' + req.ip);
        return res.status(401).json({ error: 'Invalid signature' });
    }

    const rawBody = Buffer.isBuffer(req.body) ? req.body.toString() : req.body;
    const payload = typeof rawBody === 'string' ? JSON.parse(rawBody) : rawBody;
    const ref = payload.ref || '';
    const repository = payload.repository ? payload.repository.full_name : 'unknown';
    const commitSha = payload.head_commit ? payload.head_commit.id : null;
    const committer = payload.head_commit ? payload.head_commit.committer.name : null;
    const isMainBranch = ref === 'refs/heads/main' || ref === 'refs/heads/master';

    const logId = uuidv4();
    const now = new Date().toISOString();

    db.prepare(`INSERT INTO deploy_logs (id, event_type, repository, ref, commit_sha, committer, status, created_at)
        VALUES (?, ?, ?, ?, ?, ?, 'received', ?)`).run(logId, event || 'push', repository, ref, commitSha, committer, now);

    if (!isMainBranch) {
        db.prepare(`UPDATE deploy_logs SET status = 'skipped', error = 'Not a main/master branch push' WHERE id = ?`).run(logId);
        return res.json({ ok: true, status: 'skipped', reason: 'Not main/master branch' });
    }

    const portainerUrl = process.env.PORTAINER_WEBHOOK_URL;
    if (portainerUrl) {
        try {
            const response = await fetch(portainerUrl, { method: 'POST', signal: AbortSignal.timeout(30000) });
            const portainerStatus = response.ok ? 'triggered' : `error: HTTP ${response.status}`;
            db.prepare(`UPDATE deploy_logs SET status = 'deploying', portainer_status = ? WHERE id = ?`).run(portainerStatus, logId);
            logger.info('[DEPLOY] Redeploy triggered via Portainer (' + response.status + ')');
        } catch (err) {
            db.prepare(`UPDATE deploy_logs SET status = 'error', error = ? WHERE id = ?`).run(err.message, logId);
            logger.error('[DEPLOY] Portainer webhook failed: ' + err.message);
        }
    } else if (process.env.DEPLOY_SCRIPT_PATH) {
        // v12.44.808 (C6-14): modo script para hosts sin Portainer (p.ej. VPS con
        // docker compose). El webhook firma GitHub (HMAC ya validado arriba) y
        // ejecuta el script indicado en segundo plano — el contenedor NO necesita
        // socket de Docker: el script vive en el host y lo activa el operador.
        const { spawn } = require('child_process');
        db.prepare(`UPDATE deploy_logs SET status = 'deploying' WHERE id = ?`).run(logId);
        try {
            const child = spawn(process.env.DEPLOY_SCRIPT_PATH, [], {
                detached: true,
                stdio: 'ignore'
            });
            child.unref();
            child.on('exit', (code) => {
                const status = code === 0 ? 'triggered' : 'error';
                try {
                    db.prepare(`UPDATE deploy_logs SET status = ?, error = ? WHERE id = ?`)
                      .run(status, code === 0 ? null : 'script exit ' + code, logId);
                } catch (_) { /* BD puede estar cerrándose */ }
                logger.info('[DEPLOY] Script de redeploy terminó con código ' + code);
            });
            logger.info('[DEPLOY] Script de redeploy lanzado: ' + process.env.DEPLOY_SCRIPT_PATH);
        } catch (err) {
            db.prepare(`UPDATE deploy_logs SET status = 'error', error = ? WHERE id = ?`).run(err.message, logId);
            logger.error('[DEPLOY] No se pudo lanzar el script: ' + err.message);
        }
    } else {
        db.prepare(`UPDATE deploy_logs SET status = 'received', error = 'PORTAINER_WEBHOOK_URL not configured' WHERE id = ?`).run(logId);
    }

    res.json({ ok: true, status: 'received' });
});

router.get('/deploy/logs', authMiddleware(['ADMIN']), (req, res) => {
    const limit = Math.min(parseInt(req.query.limit) || 50, 200);
    const logs = db.prepare(`SELECT * FROM deploy_logs ORDER BY created_at DESC LIMIT ?`).all(limit);
    res.json(logs);
});

router.get('/deploy/encryption-status', authMiddleware(['ADMIN']), (req, res) => {
    res.json(getStatus());
});

router.post('/deploy/migrate-encryption', authMiddleware(['ADMIN']), (req, res) => {
    try {
        const result = migrateExistingPasswords();
        res.json({ ok: true, migrated: result });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

router.get('/deploy/rate-limit-status', authMiddleware(['ADMIN']), (req, res) => {
    try {
        const { getRateLimitStatus } = require('../middleware/rate-limiter');
        res.json(getRateLimitStatus());
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

module.exports = router;
