import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { getDb } from './db.ts';
import { recordAudit } from './audit.ts';

export interface AuthenticatedUser {
  id: number;
  nickname: string;
  group_username: string;
  role: 'ADM' | 'FM' | 'HWS' | 'DRV' | 'EMP';
  is_department_admin: number;
  department_id: number;
  department_name?: string;
  approval_status: string;
  is_active: number;
  driver_profile_id?: number | null;
  driver_kind?: 'COMPANY_CAR' | 'SHUTTLE_BUS';
  shuttle_bus_id?: number | null;
  shuttle_bus_code?: string | null;
  contact_number?: string;
  photo_url?: string | null;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
      sessionToken?: string;
    }
  }
}

let cachedDynamicSecret: string | null = null;
let cachedSecretDbRef: unknown = null;

function getSessionHmacSecret(): string {
  const envSecret = String(process.env.SESSION_SECRET || '').trim();
  if (envSecret.length >= 16) return envSecret;

  const db = getDb();
  if (cachedDynamicSecret && cachedSecretDbRef === db) {
    return cachedDynamicSecret;
  }
  try {
    const row = db
      .prepare("SELECT value FROM system_settings WHERE key = 'session_hmac_secret'")
      .get() as { value?: string } | undefined;
    if (row?.value && row.value.length >= 32) {
      cachedDynamicSecret = row.value;
      cachedSecretDbRef = db;
      return cachedDynamicSecret;
    }
    const generated = crypto.randomBytes(32).toString('hex');
    db.prepare(
      "INSERT OR REPLACE INTO system_settings (key, value, updated_at) VALUES ('session_hmac_secret', ?, datetime('now'))"
    ).run(generated);
    cachedDynamicSecret = generated;
    cachedSecretDbRef = db;
    return generated;
  } catch {
    // Fallback strictly to ephemeral per-process 256-bit random secret (never a hardcoded string)
    if (!cachedDynamicSecret) {
      cachedDynamicSecret = crypto.randomBytes(32).toString('hex');
    }
    return cachedDynamicSecret;
  }
}

/** One-way SHA-256 hash for storing session keys at rest in SQLite (prevents session hijacking from DB dumps). */
export function hashSessionKey(sessionId: string): string {
  if (sessionId.startsWith('sha256:')) return sessionId;
  return `sha256:${crypto.createHash('sha256').update(sessionId).digest('hex')}`;
}

export function createSessionToken(userId: number, sessionId: string): string {
  const payload = `${sessionId}.${userId}`;
  const sig = crypto.createHmac('sha256', getSessionHmacSecret()).update(payload).digest('hex');
  return `${payload}.${sig}`;
}

export function verifySignedToken(rawToken: string): { sessionId: string; userId: number } | null {
  const parts = rawToken.split('.');
  if (parts.length !== 3) return null;
  const [sessionId, userIdStr, sig] = parts;
  const payload = `${sessionId}.${userIdStr}`;
  const expectedSig = crypto.createHmac('sha256', getSessionHmacSecret()).update(payload).digest('hex');
  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(sigBuf, expectedBuf)) return null;
  const userId = Number(userIdStr);
  if (!Number.isInteger(userId) || userId <= 0) return null;
  return { sessionId, userId };
}

export function extractToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  const cookieHeader = req.headers.cookie;
  if (cookieHeader) {
    const match = cookieHeader
      .split(';')
      .map((c) => c.trim())
      .find((c) => c.startsWith('fms_session='));
    if (match) {
      const eqIdx = match.indexOf('=');
      if (eqIdx !== -1) {
        const rawCookieVal = match.slice(eqIdx + 1);
        try {
          return decodeURIComponent(rawCookieVal);
        } catch {
          return rawCookieVal;
        }
      }
    }
  }
  const reqPath = String(req.originalUrl || req.path || '');
  if (reqPath.includes('/api/live/stream') && req.query && typeof req.query.token === 'string' && req.query.token.trim()) {
    return req.query.token.trim();
  }
  return null;
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const db = getDb();
  const rawToken = extractToken(req);
  if (!rawToken) {
    res.status(401).json({ error: 'Authentication required (AUTH-01)' });
    return;
  }

  const parsed = verifySignedToken(rawToken);
  const sessionKey = parsed ? parsed.sessionId : rawToken;
  const hashedSessionKey = hashSessionKey(sessionKey);

  const session = db
    .prepare('SELECT * FROM sessions WHERE token = ? OR token = ? LIMIT 1')
    .get(hashedSessionKey, sessionKey) as
    | {
        token: string;
        user_id: number;
        created_at: number;
        last_active_at: number;
        expires_at: number;
        revoked: number;
      }
    | undefined;

  const now = Date.now();
  const reqPath = String(req.originalUrl || req.path || '');
  const userAgent = String(req.headers['user-agent'] || '');
  const isPassivePoll =
    String(req.headers['x-background-poll'] || '').trim() === '1' ||
    reqPath.includes('/api/live/stream') ||
    (req.method === 'GET' && userAgent.includes('GalaxyFleetAndroidAPK') && !userAgent.includes('Mozilla/'));

  let userId: number;

  if (session) {
    if (session.revoked === 1) {
      res.status(401).json({ error: 'Session has been signed out (AUTH-07)', code: 'SESSION_SIGNED_OUT' });
      return;
    }
    userId = session.user_id;
  } else if (parsed && process.env.VERCEL) {
    userId = parsed.userId;
  } else {
    res.status(401).json({ error: 'Invalid or expired session token (AUTH-01)' });
    return;
  }

  const user = db.prepare(`
    SELECT u.id, u.nickname, u.group_username, u.role, u.is_department_admin,
           COALESCE(u.driver_kind, 'COMPANY_CAR') as driver_kind,
           COALESCE(u.shuttle_bus_id, sb.id) as shuttle_bus_id,
           sb.bus_code as shuttle_bus_code,
           u.department_id, d.name as department_name, u.approval_status, u.is_active,
           NULL as contact_number,
           COALESCE(u.photo_url, dp.photo_url) as photo_url,
           dp.id as driver_profile_id
    FROM users u
    LEFT JOIN departments d ON d.id = u.department_id
    LEFT JOIN driver_profiles dp ON dp.user_id = u.id
    LEFT JOIN shuttle_buses sb ON sb.id = COALESCE(u.shuttle_bus_id, (SELECT id FROM shuttle_buses WHERE driver_user_id = u.id LIMIT 1))
    WHERE u.id = ?
  `).get(userId) as AuthenticatedUser | undefined;

  if (!user || user.is_active === 0) {
    res.status(401).json({ error: 'User account is deactivated or not found (ORG-04)' });
    return;
  }

  if (user.approval_status !== 'APPROVED') {
    res.status(403).json({ error: 'Account registration is pending Administrator approval' });
    return;
  }

  const storedTokenKey = session ? session.token : hashedSessionKey;
  const isDriver = user.role === 'DRV';
  if (!session && parsed && process.env.VERCEL) {
    const hydrateTtlMs = isDriver ? 10 * 365 * 24 * 3600 * 1000 : 24 * 3600 * 1000;
    db.prepare('INSERT OR IGNORE INTO sessions (token, user_id, created_at, last_active_at, expires_at, revoked) VALUES (?, ?, ?, ?, ?, 0)').run(
      hashedSessionKey,
      parsed.userId,
      now,
      now,
      now + hydrateTtlMs
    );
  }

  if (session) {
    const idleMinutesRow = db.prepare("SELECT value FROM system_settings WHERE key = 'session_idle_timeout_minutes'").get() as { value: string } | undefined;
    const parsedIdleMin = Number(idleMinutesRow?.value);
    const idleTimeoutMs = (Number.isFinite(parsedIdleMin) && parsedIdleMin > 0 ? parsedIdleMin : 540) * 60 * 1000;

    if (!isDriver) {
      if (now > session.expires_at || now - session.last_active_at > idleTimeoutMs) {
        db.prepare('UPDATE sessions SET revoked = 1 WHERE token = ?').run(storedTokenKey);
        res.status(401).json({
          error: 'Session expired due to inactivity (AUTH-07)',
          code: 'SESSION_IDLE_EXPIRED',
        });
        return;
      }
      if (!isPassivePoll) {
        db.prepare('UPDATE sessions SET last_active_at = ? WHERE token = ?').run(now, storedTokenKey);
      }
    } else if (!isPassivePoll) {
      db.prepare('UPDATE sessions SET last_active_at = ? WHERE token = ?').run(now, storedTokenKey);
    }
  }

  req.user = user;
  req.sessionToken = storedTokenKey;
  next();
}

export function isPrivilegedRole(user: AuthenticatedUser): boolean {
  return user.role === 'ADM' || user.role === 'FM' || user.role === 'HWS';
}

export function isDepartmentAdminUser(user: AuthenticatedUser): boolean {
  return user.role === 'EMP' && Number(user.is_department_admin) === 1;
}

export function canBookCompanyCar(user: AuthenticatedUser): boolean {
  return isPrivilegedRole(user) || isDepartmentAdminUser(user);
}

export function isShuttleBusDriverUser(user: AuthenticatedUser): boolean {
  return user.role === 'DRV' && user.driver_kind === 'SHUTTLE_BUS';
}

export function requireRoles(allowedRoles: Array<'ADM' | 'FM' | 'HWS' | 'DRV' | 'EMP'>, allowDepartmentAdmin = false) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const db = getDb();
    const user = req.user;
    if (!user) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }

    const roleAllowed =
      allowedRoles.includes(user.role) || (allowDepartmentAdmin && user.role === 'EMP' && Number(user.is_department_admin) === 1);
    if (!roleAllowed) {
      recordAudit(
        db,
        user,
        'PERMISSION_DENIED',
        'ENDPOINT',
        `${req.method} ${req.originalUrl}`,
        null,
        null,
        { requiredRoles: allowedRoles, allowDepartmentAdmin, userRole: user.role, driverKind: user.driver_kind, isDepartmentAdmin: user.is_department_admin }
      );
      const msg =
        user.role === 'DRV'
          ? 'Driver accounts are restricted to their own driver menu and cannot book or order Company Cars or Shuttle Bus seats.'
          : allowDepartmentAdmin && user.role === 'EMP' && Number(user.is_department_admin) !== 1
          ? 'Company Operational Car booking is restricted to Department Admins, Fleet Managers, Head of WS, and System Admins. Please contact your Department Admin or use Shuttle Bus.'
          : 'Forbidden: insufficient permissions (AUTH-05)';
      res.status(403).json({ error: msg });
      return;
    }

    next();
  };
}

export function blockShuttleDriverFromCompanyCar(req: Request, res: Response, next: NextFunction): void {
  const user = req.user;
  if (user && isShuttleBusDriverUser(user)) {
    recordAudit(
      getDb(),
      user,
      'PERMISSION_DENIED',
      'ENDPOINT',
      `${req.method} ${req.originalUrl}`,
      null,
      null,
      { reason: 'Shuttle Bus Driver blocked from Company Car Driver endpoint' }
    );
    res.status(403).json({
      error: 'Shuttle Bus Driver accounts are restricted to the Shuttle Bus Driver console and cannot access Company Car driver dispatch, fuel, or operational funds.',
    });
    return;
  }
  next();
}
