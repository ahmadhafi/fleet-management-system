import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { getDb, hashPassword, verifyPassword, runInTransaction, findDriverGroupId, ensureDriverGroup, resolveAppRoot, type AppDatabase } from './db.ts';
import { ensureSqlEngineLoaded, isSqlEngineReady } from './sqlite-compat.ts';
import {
  blockShuttleDriverFromCompanyCar,
  canBookCompanyCar,
  createSessionToken,
  isDepartmentAdminUser,
  isPrivilegedRole,
  requireAuth,
  requireRoles,
} from './auth.ts';
import { recordAudit } from './audit.ts';
import { ensureVapidKeys, notifyAdmins, notifyRole, sendUserNotification } from './push.ts';
import { checkDriverConflict, checkVehicleConflict } from './conflict.ts';
import { createRateLimiter } from './rate-limit.ts';
import { liveEvents, type LiveEvent } from './events.ts';
import { searchIndonesianPois, reverseGeocodeIndonesianPoi } from './indonesian-pois.ts';
import { buildSimplePdf, REPORT_PAGE_TOOLBAR_SCRIPT, type PdfLine } from './simple-pdf.ts';
import { registerShuttleRoutes } from './shuttle-routes.ts';
import { registerBackupRoutes } from './backup.ts';
import { evaluateGanjilGenap, normalizeGanjilGenapMode } from '../utils/ganjilGenap.ts';
import { evaluateBusStopGeofence } from '../utils/shuttleGeofence.ts';

function computeDriverTodayDutyHours(
  db: AppDatabase,
  driverUserId: number,
  driverProfileId: number
): { today_duty_hours: number; fatigue_level: 'NORMAL' | 'WARNING' | 'HIGH'; active_since: string | null } {
  const now = new Date();
  // Use WIB (UTC+7) day start for Indonesian operations
  const wibNow = new Date(now.getTime() + 7 * 60 * 60 * 1000);
  const yyyy = wibNow.getUTCFullYear();
  const mm = String(wibNow.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(wibNow.getUTCDate()).padStart(2, '0');
  const dayStartIso = `${yyyy}-${mm}-${dd}T00:00:00+07:00`;
  const dayStartMs = new Date(dayStartIso).getTime();

  const rows = db
    .prepare(
      `SELECT tr.start_time, tr.end_time, tr.actual_start_time, tr.actual_end_time, tr.status, tr.commute_type
       FROM trip_requests tr
       LEFT JOIN assignments a ON a.trip_request_id = tr.id AND a.is_current = 1
       WHERE (a.driver_profile_id = ? OR (tr.commute_type IS NOT NULL AND tr.requester_id = ?))
         AND tr.status IN ('IN_PROGRESS', 'COMPLETED')
         AND COALESCE(tr.actual_start_time, tr.start_time) >= ?`
    )
    .all(driverProfileId, driverUserId, new Date(dayStartMs - 12 * 3600_000).toISOString()) as Array<{
    start_time: string;
    end_time: string;
    actual_start_time: string | null;
    actual_end_time: string | null;
    status: string;
    commute_type: string | null;
  }>;

  let earliestStartMs: number | null = null;
  let latestEndMs: number | null = null;
  let hasActive = false;

  for (const r of rows) {
    const sMs = new Date(r.actual_start_time || r.start_time).getTime();
    if (Number.isNaN(sMs) || sMs < dayStartMs) continue;
    if (earliestStartMs === null || sMs < earliestStartMs) earliestStartMs = sMs;
    if (r.status === 'IN_PROGRESS') {
      hasActive = true;
    } else {
      const eMs = new Date(r.actual_end_time || r.end_time).getTime();
      if (!Number.isNaN(eMs) && (latestEndMs === null || eMs > latestEndMs)) {
        latestEndMs = eMs;
      }
    }
  }

  if (earliestStartMs === null) {
    return { today_duty_hours: 0, fatigue_level: 'NORMAL', active_since: null };
  }

  const endRefMs = hasActive ? now.getTime() : Math.max(latestEndMs ?? earliestStartMs, earliestStartMs);
  const hours = Math.max(0, Math.round(((endRefMs - earliestStartMs) / 3600_000) * 10) / 10);
  const fatigue_level: 'NORMAL' | 'WARNING' | 'HIGH' = hours >= 12 ? 'HIGH' : hours >= 10 ? 'WARNING' : 'NORMAL';
  return {
    today_duty_hours: hours,
    fatigue_level,
    active_since: new Date(earliestStartMs).toISOString(),
  };
}

function getDriverRatingSummary(
  db: AppDatabase,
  driverProfileId: number
): { average_rating: number | null; rating_count: number } {
  const row = db
    .prepare('SELECT AVG(stars) as avg_stars, COUNT(*) as cnt FROM trip_ratings WHERE driver_profile_id = ?')
    .get(driverProfileId) as { avg_stars: number | null; cnt: number } | undefined;
  if (!row || !row.cnt) return { average_rating: null, rating_count: 0 };
  return {
    average_rating: Math.round(Number(row.avg_stars) * 10) / 10,
    rating_count: Number(row.cnt),
  };
}

export function fetchEnrichedTrip(db: AppDatabase, tripId: number): Record<string, unknown> | null {
  const baseSelect = `
    SELECT tr.*,
           u.nickname as requester_name,
           u.group_username as requester_username,
           d.name as department_name,
           v.registration_plate, v.make, v.model, v.car_type, v.energy_type, v.battery_percent, v.seats,
           b.id as booking_id, b.status as booking_status,
           a.id as assignment_id, a.driver_profile_id, a.acknowledged_at,
           dp.full_name as assigned_driver_name,
           dp.contact_number as assigned_driver_phone
    FROM trip_requests tr
    JOIN users u ON u.id = tr.requester_id
    JOIN departments d ON d.id = tr.department_id
    JOIN vehicles v ON v.id = tr.vehicle_id
    LEFT JOIN bookings b ON b.trip_request_id = tr.id AND b.status != 'CANCELLED'
    LEFT JOIN assignments a ON a.trip_request_id = tr.id AND a.is_current = 1
    LEFT JOIN driver_profiles dp ON dp.id = a.driver_profile_id
    WHERE tr.id = ?
  `;
  const row = db.prepare(baseSelect).get(tripId) as Record<string, unknown> | undefined;
  if (!row) return null;

  const hwsCountRow = db.prepare("SELECT COUNT(*) as c FROM users WHERE role = 'HWS' AND is_active = 1 AND approval_status = 'APPROVED'").get() as { c: number };
  const hasHwsAccount = (hwsCountRow?.c ?? 0) > 0;

  const decisions = db
    .prepare(
      `SELECT ad.*, u.nickname as decider_name
       FROM approval_decisions ad
       JOIN users u ON u.id = ad.decider_id
       WHERE ad.trip_request_id = ?
       ORDER BY ad.id ASC`
    )
    .all(tripId) as any[];
  const events = db.prepare('SELECT * FROM trip_events WHERE trip_request_id = ? ORDER BY id ASC').all(tripId);
  const assignments = db.prepare('SELECT * FROM assignments WHERE trip_request_id = ? ORDER BY id ASC').all(tripId);
  const picApproved = decisions.some((d: any) => d.decider_role === 'FM' && d.decision === 'APPROVED');
  const hwsApproved = decisions.some((d: any) => d.decider_role === 'HWS' && d.decision === 'APPROVED');
  const admDelegated = decisions.some((d: any) => d.decider_role === 'ADM' && d.decision === 'APPROVED');

  return {
    ...row,
    decisions,
    events,
    assignments,
    requires_dual_approval: hasHwsAccount,
    pic_approved: picApproved,
    hws_approved: hwsApproved,
    adm_delegated: admDelegated,
    is_urgent: Number(row.is_urgent || 0) === 1,
    urgent_reason: (row.urgent_reason as string) || null,
    requires_pic_urgent_approval: Number(row.is_urgent || 0) === 1 && !picApproved,
    reservation_type: (row.reservation_type as string) || 'ONE_WAY',
    return_pickup_time: (row.return_pickup_time as string) || null,
  };
}

export function broadcastTripUpdate(db: AppDatabase, tripId: number, eventType = 'TRIP_UPDATED', extraData?: any) {
  try {
    const enrichedTrip = fetchEnrichedTrip(db, tripId);
    if (!enrichedTrip) return null;

    // Send to requester
    liveEvents.broadcast({
      type: eventType,
      userId: enrichedTrip.requester_id as number,
      data: { trip: enrichedTrip, ...extraData },
    });

    // Send to assigned driver if one exists
    const driverRow = db.prepare(`
      SELECT dp.user_id
      FROM assignments a
      JOIN driver_profiles dp ON dp.id = a.driver_profile_id
      WHERE a.trip_request_id = ? AND a.is_current = 1
    `).get(tripId) as { user_id: number } | undefined;

    if (driverRow?.user_id) {
      liveEvents.broadcast({
        type: eventType,
        userId: driverRow.user_id,
        data: { trip: enrichedTrip, ...extraData },
      });
    }

    // Broadcast to privileged roles (ADM, FM, HWS)
    liveEvents.broadcast({
      type: eventType,
      role: 'ADM',
      data: { trip: enrichedTrip, ...extraData },
    });
    liveEvents.broadcast({
      type: eventType,
      role: 'FM',
      data: { trip: enrichedTrip, ...extraData },
    });
    liveEvents.broadcast({
      type: eventType,
      role: 'HWS',
      data: { trip: enrichedTrip, ...extraData },
    });

    // Broadcast lightweight schedule update to all authenticated clients so the Driver Schedule calendar stays live
    liveEvents.broadcast({
      type: 'SCHEDULE_UPDATED',
      data: {
        trip: {
          id: enrichedTrip.id,
          requester_id: enrichedTrip.requester_id,
          requester_name: enrichedTrip.requester_name,
          requester_username: enrichedTrip.requester_username,
          department_id: enrichedTrip.department_id,
          department_name: enrichedTrip.department_name,
          vehicle_id: enrichedTrip.vehicle_id,
          registration_plate: enrichedTrip.registration_plate,
          make: enrichedTrip.make,
          model: enrichedTrip.model,
          car_type: enrichedTrip.car_type,
          energy_type: enrichedTrip.energy_type,
          seats: enrichedTrip.seats,
          passenger_nickname: enrichedTrip.passenger_nickname,
          passengers_json: enrichedTrip.passengers_json,
          passenger_count: enrichedTrip.passenger_count,
          purpose: enrichedTrip.purpose,
          origin: enrichedTrip.origin,
          destination: enrichedTrip.destination,
          start_time: enrichedTrip.start_time,
          end_time: enrichedTrip.end_time,
          status: enrichedTrip.status,
          booking_status: enrichedTrip.booking_status,
          reservation_type: enrichedTrip.reservation_type,
          return_pickup_time: enrichedTrip.return_pickup_time,
          driver_profile_id: enrichedTrip.driver_profile_id,
          assigned_driver_name: enrichedTrip.assigned_driver_name,
          assigned_driver_phone: enrichedTrip.assigned_driver_phone,
        },
      },
    });

    return enrichedTrip;
  } catch {
    return null;
  }
}

const activeSseStreams = new Set<() => void>();

export function closeAllLiveStreams(): void {
  for (const closeFn of Array.from(activeSseStreams)) {
    try {
      closeFn();
    } catch {}
  }
  activeSseStreams.clear();
}

export function createApp() {
  const app = express();
  app.set('trust proxy', true);

  // Security headers (NFR-02, NFR-04, TC-SEC-01) - Comprehensive Cyber Defense
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    res.setHeader('X-XSS-Protection', '1; mode=block');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' https://translate.google.com https://translate.googleapis.com https://translate-pa.googleapis.com https://www.gstatic.com https://ssl.gstatic.com; style-src 'self' 'unsafe-inline' https://translate.google.com https://translate.googleapis.com https://www.gstatic.com https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com https://ssl.gstatic.com; img-src 'self' data: blob: https://*.basemaps.cartocdn.com https://server.arcgisonline.com https://*.arcgisonline.com https://*.opentopomap.org https://*.maptiler.com https://api.maptiler.com https://*.openstreetmap.org https://www.google.com https://*.google.com https://translate.google.com https://translate.googleapis.com https://www.gstatic.com https://ssl.gstatic.com; connect-src 'self' https://api.maptiler.com https://nominatim.openstreetmap.org https://photon.komoot.io https://geocode.arcgis.com https://router.project-osrm.org https://routing.openstreetmap.de https://valhalla1.openstreetmap.de https://translate.googleapis.com https://translate-pa.googleapis.com https://translate.google.com; frame-src 'self' https://translate.google.com https://translate.googleapis.com; frame-ancestors 'none'; form-action 'self'; base-uri 'self';"
    );
    res.setHeader('Permissions-Policy', 'camera=(self), geolocation=(self), microphone=()');
    next();
  });

  // CORS for Android APK WebView & authorized local/production origins
  app.use((req: Request, res: Response, next: NextFunction) => {
    const origin = String(req.headers.origin || '');
    const allowedOriginPattern = /^https?:\/\/(localhost(:\d+)?|127\.0\.0\.1(:\d+)?|([a-z0-9-]+\.)?galaxyfleet\.web\.id)$/i;
    if (origin && (allowedOriginPattern.test(origin) || origin === 'capacitor://localhost' || origin === 'file://')) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Cache-Control, Pragma, X-Client-Platform, X-Background-Poll, X-Requested-With');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.use(express.json({ limit: '15mb' }));
  app.use(express.urlencoded({ limit: '15mb', extended: true }));

  // Normalize double slashes, trailing slashes, and subfolder prefixes (e.g., //api/..., /index.php/api/..., /fleet/api/...)
  // so reverse proxies, cPanel Phusion Passenger, or trailing-slash client requests never trigger "API endpoint not found"
  app.use((req: Request, _res: Response, next: NextFunction) => {
    const qIdx = req.url.indexOf('?');
    let pathPart = qIdx >= 0 ? req.url.slice(0, qIdx) : req.url;
    const queryPart = qIdx >= 0 ? req.url.slice(qIdx) : '';

    if (pathPart.includes('//')) {
      pathPart = pathPart.replace(/\/+/g, '/');
    }
    const apiIdx = pathPart.indexOf('/api/');
    if (apiIdx > 0) {
      pathPart = pathPart.slice(apiIdx);
    } else if (pathPart === '/api' || pathPart.endsWith('/api')) {
      pathPart = '/api';
    }
    if (pathPart.startsWith('/api/') && pathPart.length > 5 && pathPart.endsWith('/')) {
      pathPart = pathPart.slice(0, -1);
    }
    req.url = `${pathPart}${queryPart}`;
    if (pathPart.startsWith('/api') && !pathPart.startsWith('/api/maps/tiles/')) {
      _res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      _res.setHeader('Pragma', 'no-cache');
      _res.setHeader('Expires', '0');
    }
    next();
  });

  // Built-in MapTiler API Key & Multi-Provider Map Tile Proxy (Streets, Satellite, Terrain)
  // Mounted before rate limiter so concurrent Leaflet tile loads never trigger HTTP 429
  const DEFAULT_MAPTILER_API_KEY = process.env.MAPTILER_API_KEY || process.env.VITE_MAPTILER_API_KEY || 'KHmsrWcJhgdZjirijNbw';
  const tileBinaryCache = new Map<string, { buffer: Buffer; contentType: string; expiresAt: number }>();

  app.get('/api/maps/config', (_req: Request, res: Response) => {
    res.json({
      provider: 'MapTiler + Google Maps + CartoDB + OpenStreetMap',
      apiKeyConfigured: Boolean(DEFAULT_MAPTILER_API_KEY),
      apiKey: DEFAULT_MAPTILER_API_KEY,
      tileProxyUrl: '/api/maps/tiles/{layer}/{z}/{x}/{y}',
    });
  });

  app.get('/api/maps/tiles/:layer/:z/:x/:y', async (req: Request, res: Response) => {
    const layer = String(req.params.layer || 'streets').toLowerCase();
    const z = Math.max(0, Math.min(22, parseInt(String(req.params.z), 10) || 12));
    const x = Math.max(0, parseInt(String(req.params.x), 10) || 0);
    const y = Math.max(0, parseInt(String(req.params.y).replace(/\.(png|jpg|jpeg|webp)$/i, ''), 10) || 0);
    const customKey = typeof req.query.key === 'string' && req.query.key.trim() ? req.query.key.trim() : DEFAULT_MAPTILER_API_KEY;

    const cacheKey = `${layer}:${z}:${x}:${y}`;
    const cached = tileBinaryCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      res.setHeader('Content-Type', cached.contentType);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.send(cached.buffer);
      return;
    }

    const subCarto = ['a', 'b', 'c', 'd'][(x + y) % 4];
    const subGoogle = ['0', '1', '2', '3'][(x + y) % 4];
    const subOsm = ['a', 'b', 'c'][(x + y) % 3];

    const candidateUrls: string[] =
      layer === 'satellite'
        ? [
            `https://mt${subGoogle}.google.com/vt/lyrs=y&x=${x}&y=${y}&z=${z}`,
            `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`,
            ...(customKey && customKey !== DEFAULT_MAPTILER_API_KEY ? [`https://api.maptiler.com/maps/hybrid/256/${z}/${x}/${y}.jpg?key=${encodeURIComponent(customKey)}`] : []),
          ]
        : layer === 'terrain'
        ? [
            `https://mt${subGoogle}.google.com/vt/lyrs=p&x=${x}&y=${y}&z=${z}`,
            `https://${subOsm}.tile.openstreetmap.org/${z}/${x}/${y}.png`,
            ...(customKey && customKey !== DEFAULT_MAPTILER_API_KEY ? [`https://api.maptiler.com/maps/outdoor-v2/256/${z}/${x}/${y}.png?key=${encodeURIComponent(customKey)}`] : []),
          ]
        : [
            `https://mt${subGoogle}.google.com/vt/lyrs=m&x=${x}&y=${y}&z=${z}`,
            `https://${subCarto}.basemaps.cartocdn.com/rastertiles/voyager/${z}/${x}/${y}.png`,
            `https://${subOsm}.tile.openstreetmap.org/${z}/${x}/${y}.png`,
            ...(customKey && customKey !== DEFAULT_MAPTILER_API_KEY ? [`https://api.maptiler.com/maps/streets-v2/256/${z}/${x}/${y}.png?key=${encodeURIComponent(customKey)}`] : []),
          ];

    for (const url of candidateUrls) {
      try {
        const resp = await fetch(url, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36',
            Accept: 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
          },
          signal: AbortSignal.timeout(3500),
        });
        if (resp.ok) {
          const contentType = resp.headers.get('content-type') || (layer === 'satellite' ? 'image/jpeg' : 'image/png');
          if (contentType.startsWith('image/')) {
            const arrayBuf = await resp.arrayBuffer();
            const buffer = Buffer.from(arrayBuf);
            if (buffer.length > 100) {
              if (tileBinaryCache.size >= 800) {
                const oldestKey = tileBinaryCache.keys().next().value;
                if (oldestKey !== undefined) tileBinaryCache.delete(oldestKey);
              }
              tileBinaryCache.set(cacheKey, {
                buffer,
                contentType,
                expiresAt: Date.now() + 24 * 60 * 60 * 1000,
              });
              res.setHeader('Content-Type', contentType);
              res.setHeader('Cache-Control', 'public, max-age=86400');
              res.send(buffer);
              return;
            }
          }
        }
      } catch {
        // Failover to next tile provider
      }
    }

    const fallbackSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256"><rect width="256" height="256" fill="#f5efe4"/><path d="M0 64 H256 M0 128 H256 M0 192 H256 M64 0 V256 M128 0 V256 M192 0 V256" stroke="#e2dacb" stroke-width="1"/><path d="M0 40 Q128 110 256 180 M40 256 Q140 120 220 0" stroke="#ffffff" stroke-width="4" fill="none"/></svg>`;
    res.setHeader('Content-Type', 'image/svg+xml');
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.send(fallbackSvg);
  });

  // Enterprise DoS & Traffic Surge Rate Limiter
  app.use('/api', createRateLimiter());

  // L4 / L7 Health & Liveness Probe for Load Balancers & Orchestrators
  app.get(['/api/health', '/api/healthz'], (_req: Request, res: Response) => {
    res.json({
      status: 'ok',
      service: 'GalaxyFleet Corporate Fleet Management',
      api_build: '2026-11-28-live-sync-v11',
      features: ['negotiation_hydration', 'notification_respond_fallback', 'negotiate_route_aliases', 'different_location_transfer', 'multi_worker_sqljs_sync', 'gojek_topdown_cars', 'i18n_notifications', 'editable_vehicle_seats', 'odometer_photos_admin', 'eta_prefill_schedule', 'calendar_full_audit_history', 'driver_exact_route_coords', 'proximity_geocode_sort', 'trip_linked_petty_cash_scan_receipts'],
      uptime_sec: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
    });
  });

  // Ensure async WASM SQL engine is ready before any /api database route runs (no-op when native node:sqlite is active)
  app.use('/api', (req: Request, _res: Response, next: NextFunction) => {
    if (req.path === '/health' || req.path === '/healthz' || isSqlEngineReady()) {
      next();
      return;
    }
    ensureSqlEngineLoaded().then(() => next(), (err) => next(err));
  });

  // Deep Readiness Probe (Verifies Database Engine without leaking internal server memory or stack details publicly)
  app.get('/api/health/deep', (_req: Request, res: Response) => {
    try {
      const db = getDb();
      const dbCheck = db.prepare('SELECT 1 as alive').get() as { alive: number } | undefined;
      res.json({
        status: dbCheck?.alive === 1 ? 'ready' : 'degraded',
        database: dbCheck?.alive === 1 ? 'connected' : 'degraded',
        sqlite_wal: true,
        timestamp: new Date().toISOString(),
      });
    } catch {
      res.status(503).json({
        status: 'unhealthy',
        database: 'error',
        timestamp: new Date().toISOString(),
      });
    }
  });



  // Anti-Brute Force and Credential Stuffing Defense
  interface AuthAttempt {
    count: number;
    firstAttemptAt: number;
    lockedUntil: number;
  }
  const failedLoginAttempts = new Map<string, AuthAttempt>();
  const publicAuthRateMap = new Map<string, { count: number; windowStart: number }>();

  const checkPublicAuthRateLimit = (req: Request, bucket: string, maxPer5Min = 25): boolean => {
    const clientIp = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '127.0.0.1').split(',')[0].trim();
    const key = `${bucket}::${clientIp}`;
    const now = Date.now();
    const cur = publicAuthRateMap.get(key);
    if (!cur || now - cur.windowStart > 300_000) {
      publicAuthRateMap.set(key, { count: 1, windowStart: now });
      return true;
    }
    if (cur.count >= maxPer5Min) {
      return false;
    }
    cur.count += 1;
    return true;
  };

  // Cleanup expired lockout entries periodically
  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [key, val] of failedLoginAttempts.entries()) {
      if (val.lockedUntil < now && now - val.firstAttemptAt > 600_000) {
        failedLoginAttempts.delete(key);
      }
    }
    for (const [key, val] of publicAuthRateMap.entries()) {
      if (now - val.windowStart > 300_000) {
        publicAuthRateMap.delete(key);
      }
    }
  }, 300_000);
  cleanupTimer.unref();

  // ============================================================================
  // 1. AUTHENTICATION & ACCOUNT REGISTRATION (AUTH-01 to AUTH-08, Revision #2)
  // ============================================================================

  // Privacy-first registration: requires ONLY nickname, department_id, group_username, password
  app.post('/api/auth/register', (req: Request, res: Response) => {
    if (!checkPublicAuthRateLimit(req, 'register', 25)) {
      res.status(429).json({ error: 'Too many registration attempts from this IP. Please wait a few minutes.' });
      return;
    }
    const db = getDb();
    const { nickname, department_id, group_username, password, requested_role, driver_kind, contact_number, vendor_note } = req.body ?? {};

    if (!nickname || typeof nickname !== 'string' || !nickname.trim()) {
      res.status(400).json({ error: 'Nickname is required' });
      return;
    }
    if (!group_username || typeof group_username !== 'string' || !/^[a-zA-Z0-9_.-]{3,40}$/.test(group_username.trim())) {
      res.status(400).json({ error: 'Group username must be 3-40 alphanumeric characters' });
      return;
    }
    if (!password || typeof password !== 'string' || password.length < 6) {
      res.status(400).json({ error: 'Password must be at least 6 characters' });
      return;
    }
    const cleanContact = contact_number !== undefined && contact_number !== null ? String(contact_number).trim() : '';
    if (contact_number !== undefined && cleanContact.replace(/\D/g, '').length < 8) {
      res.status(400).json({ error: 'Valid WhatsApp / mobile phone number (at least 8 digits) is required' });
      return;
    }

    const isShuttleBusDriverReq =
      String(requested_role || '').toUpperCase() === 'SHUTTLE_BUS_DRV' ||
      (String(requested_role || '').toUpperCase() === 'DRV' && String(driver_kind || '').toUpperCase() === 'SHUTTLE_BUS');
    const allowedRegisterRoles = ['EMP', 'DRV'];
    const role = isShuttleBusDriverReq ? 'DRV' : allowedRegisterRoles.includes(requested_role) ? requested_role : 'EMP';
    const resolvedDriverKind: 'COMPANY_CAR' | 'SHUTTLE_BUS' = isShuttleBusDriverReq ? 'SHUTTLE_BUS' : 'COMPANY_CAR';
    const cleanVendorNote = vendor_note !== undefined && vendor_note !== null ? String(vendor_note).trim().slice(0, 120) : '';

    let deptId = Number(department_id);
    if (isShuttleBusDriverReq && (!Number.isInteger(deptId) || deptId <= 0)) {
      deptId = findDriverGroupId(db) ?? 1;
    }
    if (!Number.isInteger(deptId) || deptId <= 0) {
      res.status(400).json({ error: 'Department selection is required' });
      return;
    }

    const dept = db.prepare('SELECT id, name, is_active FROM departments WHERE id = ?').get(deptId) as
      | { id: number; name: string; is_active: number }
      | undefined;
    if (!dept || dept.is_active === 0) {
      res.status(400).json({ error: 'Selected department is invalid or inactive (ORG-02)' });
      return;
    }

    const existing = db.prepare('SELECT id FROM users WHERE LOWER(group_username) = LOWER(?)').get(group_username.trim());
    if (existing) {
      res.status(409).json({ error: 'Group username is already registered' });
      return;
    }

    const result = db
      .prepare(
        `INSERT INTO users (nickname, group_username, password_hash, role, driver_kind, shuttle_bus_id, is_department_admin, department_id, approval_status, is_active, contact_number)
         VALUES (?, ?, ?, ?, ?, NULL, 0, ?, 'PENDING_APPROVAL', 1, ?)`
      )
      .run(nickname.trim(), group_username.trim(), hashPassword(password), role, resolvedDriverKind, deptId, cleanContact || null);

    const newUserId = Number(result.lastInsertRowid);

    recordAudit(db, { id: newUserId, group_username: group_username.trim(), role }, 'USER_REGISTERED_PENDING', 'USER', newUserId, null, {
      nickname: nickname.trim(),
      group_username: group_username.trim(),
      department_id: deptId,
      role,
      driver_kind: resolvedDriverKind,
      vendor_note: cleanVendorNote || null,
      contact_number: cleanContact || null,
      approval_status: 'PENDING_APPROVAL',
    });

    if (isShuttleBusDriverReq) {
      const notifPayload = {
        triggerType: 'SHUTTLE_BUS_DRIVER_REGISTRATION_PENDING',
        title: 'New Shuttle Bus Driver Registration Pending Approval',
        body: `${nickname.trim()} (@${group_username.trim()}${cleanContact ? `, WA: ${cleanContact}` : ''}${cleanVendorNote ? `, Bus/Vendor: ${cleanVendorNote}` : ''}) registered as a Shuttle Bus Driver. Approve & assign to a Bus or Flexible Pool in Shuttle Bus -> Buses & Drivers.`,
        relatedEntityType: 'USER',
        relatedEntityId: newUserId,
      };
      notifyAdmins(db, notifPayload);
      notifyRole(db, 'FM', notifPayload);
      liveEvents.emit('update', { type: 'SHUTTLE_BUS_DRIVER_REGISTERED', userId: newUserId });
    } else {
      notifyAdmins(db, {
        triggerType: 'USER_REGISTRATION_PENDING',
        title: 'New Account Registration Pending Approval',
        body: `${nickname.trim()} (@${group_username.trim()}, ${dept.name}${cleanContact ? `, WA: ${cleanContact}` : ''}) registered and awaits Administrator approval.`,
        relatedEntityType: 'USER',
        relatedEntityId: newUserId,
      });
    }

    res.status(201).json({
      id: newUserId,
      nickname: nickname.trim(),
      group_username: group_username.trim(),
      department_id: deptId,
      role,
      driver_kind: resolvedDriverKind,
      vendor_note: cleanVendorNote || null,
      contact_number: cleanContact || null,
      approval_status: 'PENDING_APPROVAL',
      message: isShuttleBusDriverReq
        ? 'Shuttle Bus Driver registration submitted. A Fleet Manager or Administrator must approve your account and assign your bus / Flexible Pool before you can sign in.'
        : 'Registration submitted. An Administrator must approve your account before you can sign in.',
    });
  });

  // Public Forgot Password Request (Admin-assisted direct reset + free WhatsApp Admin contact link)
  app.post('/api/auth/forgot-password', (req: Request, res: Response) => {
    if (!checkPublicAuthRateLimit(req, 'forgot-password', 20)) {
      res.status(429).json({ error: 'Too many password reset requests from this IP. Please wait a few minutes.' });
      return;
    }
    const db = getDb();
    const { group_username, username, contact_number, notes } = req.body ?? {};
    const rawUser = String(group_username || username || '').trim();
    const rawPhone = String(contact_number || '').trim();
    const cleanNotes = notes ? String(notes).trim().slice(0, 300) : '';

    if (!rawUser) {
      res.status(400).json({ error: 'Username is required' });
      return;
    }
    const inputDigits = rawPhone.replace(/\D/g, '');
    if (inputDigits.length < 8) {
      res.status(400).json({ error: 'Valid WhatsApp / phone number (at least 8 digits) is required' });
      return;
    }

    const userRow = db
      .prepare(
        `SELECT u.id, u.nickname, u.group_username, u.role, u.is_active,
                COALESCE(NULLIF(TRIM(u.contact_number), ''), dp.contact_number, '') as stored_phone,
                d.name as department_name
         FROM users u
         LEFT JOIN departments d ON d.id = u.department_id
         LEFT JOIN driver_profiles dp ON dp.user_id = u.id
         WHERE LOWER(u.group_username) = LOWER(?)`
      )
      .get(rawUser) as any;

    if (!userRow) {
      res.status(404).json({ error: 'Username not found. Please check your username or contact the Fleet Admin.' });
      return;
    }
    if (userRow.is_active === 0) {
      res.status(403).json({ error: 'This account is deactivated. Please contact the Administrator.' });
      return;
    }

    const normPhone = (p: string) => {
      const d = p.replace(/\D/g, '');
      return d.startsWith('0') ? `62${d.slice(1)}` : d;
    };
    const storedNorm = normPhone(String(userRow.stored_phone || ''));
    const inputNorm = normPhone(rawPhone);
    if (storedNorm.length >= 8 && storedNorm !== inputNorm && storedNorm.slice(-8) !== inputNorm.slice(-8)) {
      res.status(400).json({ error: 'WhatsApp number does not match the phone number saved in your profile. Please check or contact the Fleet Admin.' });
      return;
    }

    const existingPending = db
      .prepare("SELECT id FROM password_reset_requests WHERE user_id = ? AND status = 'PENDING' ORDER BY id DESC LIMIT 1")
      .get(userRow.id) as { id: number } | undefined;

    let requestId: number;
    if (existingPending) {
      db.prepare("UPDATE password_reset_requests SET contact_number = ?, notes = ?, created_at = datetime('now') WHERE id = ?").run(
        rawPhone,
        cleanNotes || null,
        existingPending.id
      );
      requestId = existingPending.id;
    } else {
      const ins = db
        .prepare(
          `INSERT INTO password_reset_requests (user_id, group_username, contact_number, notes, status)
           VALUES (?, ?, ?, ?, 'PENDING')`
        )
        .run(userRow.id, userRow.group_username, rawPhone, cleanNotes || null);
      requestId = Number(ins.lastInsertRowid);
    }

    notifyAdmins(db, {
      triggerType: 'PASSWORD_RESET_REQUESTED',
      title: `Password Reset Request: ${userRow.nickname}`,
      body: `${userRow.nickname} (@${userRow.group_username}, ${userRow.department_name || 'Group'}) requested a password reset. WhatsApp: ${rawPhone}.${cleanNotes ? ` Note: "${cleanNotes}"` : ''} Open Admin Console to set a new temporary password.`,
      relatedEntityType: 'USER',
      relatedEntityId: Number(userRow.id),
    });

    recordAudit(db, { id: userRow.id, group_username: userRow.group_username, role: userRow.role }, 'PASSWORD_RESET_REQUESTED', 'USER', userRow.id, null, {
      request_id: requestId,
      contact_number: rawPhone,
    });

    const waText = encodeURIComponent(
      `Halo Admin GalaxyFleet, saya ${userRow.nickname} (@${userRow.group_username}) mengajukan reset password melalui aplikasi. Nomor WhatsApp saya: ${rawPhone}. Mohon bantuannya untuk reset password akun saya. Terima kasih.`
    );
    res.status(201).json({
      ok: true,
      requestId,
      message: 'Password reset request sent to the Administrator. You can also message the Admin on WhatsApp below for faster assistance.',
      admin_whatsapp_url: `https://wa.me/6281381016286?text=${waText}`,
    });
  });

  app.post('/api/auth/login', (req: Request, res: Response) => {
    const db = getDb();
    const { group_username, username, password } = req.body ?? {};
    const loginName = (group_username || username || '').toString().trim();

    if (!loginName || !password || typeof password !== 'string') {
      res.status(400).json({ error: 'Group username and password are required' });
      return;
    }

    const clientIp = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '127.0.0.1').split(',')[0].trim();
    const lockoutKey = `${clientIp}::${loginName.toLowerCase()}`;
    const now = Date.now();
    const existingLock = failedLoginAttempts.get(lockoutKey);
    if (existingLock && existingLock.lockedUntil > now) {
      const remainingSec = Math.ceil((existingLock.lockedUntil - now) / 1000);
      res.status(429).json({
        error: `Too many failed login attempts. Temporarily locked for security protection. Please wait ${remainingSec} seconds.`,
      });
      return;
    }

    const user = db
      .prepare(
        `SELECT u.*, d.name as department_name, dp.id as driver_profile_id,
                COALESCE(u.driver_kind, 'COMPANY_CAR') as driver_kind,
                COALESCE(u.shuttle_bus_id, sb.id) as shuttle_bus_id,
                sb.bus_code as shuttle_bus_code,
                COALESCE(u.contact_number, dp.contact_number, '') as contact_number,
                COALESCE(u.photo_url, dp.photo_url) as photo_url
         FROM users u
         LEFT JOIN departments d ON d.id = u.department_id
         LEFT JOIN driver_profiles dp ON dp.user_id = u.id
         LEFT JOIN shuttle_buses sb ON sb.id = COALESCE(u.shuttle_bus_id, (SELECT id FROM shuttle_buses WHERE driver_user_id = u.id LIMIT 1))
         WHERE u.group_username = ?`
      )
      .get(loginName) as
      | {
          id: number;
          nickname: string;
          group_username: string;
          password_hash: string;
          role: 'ADM' | 'FM' | 'HWS' | 'DRV' | 'EMP';
          is_department_admin: number;
          department_id: number;
          department_name: string;
          approval_status: string;
          is_active: number;
          driver_profile_id: number | null;
          driver_kind?: 'COMPANY_CAR' | 'SHUTTLE_BUS';
          shuttle_bus_id?: number | null;
          shuttle_bus_code?: string | null;
          contact_number?: string;
          photo_url?: string | null;
        }
      | undefined;

    if (!user || !verifyPassword(password, user.password_hash)) {
      const prevAttempt = failedLoginAttempts.get(lockoutKey);
      const newCount = (prevAttempt ? prevAttempt.count : 0) + 1;
      const isLocked = newCount >= 8;
      failedLoginAttempts.set(lockoutKey, {
        count: newCount,
        firstAttemptAt: prevAttempt ? prevAttempt.firstAttemptAt : now,
        lockedUntil: isLocked ? now + 5 * 60_000 : 0,
      });

      if (isLocked) {
        recordAudit(db, { group_username: loginName }, 'BRUTE_FORCE_LOCKOUT', 'AUTH', loginName, null, { ip: clientIp, attempts: newCount });
      } else {
        recordAudit(db, { group_username: loginName }, 'SIGN_IN_FAILED', 'AUTH', loginName, null, { reason: 'Invalid credentials', ip: clientIp });
      }

      res.status(401).json({ error: 'Invalid group username or password' });
      return;
    }

    // Success -> clear failed login attempts for this user/ip
    failedLoginAttempts.delete(lockoutKey);

    if (user.is_active === 0) {
      recordAudit(db, user, 'SIGN_IN_REFUSED_DEACTIVATED', 'USER', user.id);
      res.status(403).json({ error: 'Account has been deactivated (ORG-04)' });
      return;
    }

    if (user.approval_status === 'PENDING_APPROVAL') {
      recordAudit(db, user, 'SIGN_IN_REFUSED_PENDING_APPROVAL', 'USER', user.id);
      res.status(403).json({ error: 'Your account registration is still pending Administrator approval' });
      return;
    }

    if (user.approval_status === 'REJECTED') {
      recordAudit(db, user, 'SIGN_IN_REFUSED_REJECTED', 'USER', user.id);
      res.status(403).json({ error: 'Your account registration was rejected by Administrator' });
      return;
    }

    const sessionId = crypto.randomBytes(24).toString('hex');
    const isDriverRole = user.role === 'DRV';
    const sessionTtlMs = isDriverRole ? 10 * 365 * 24 * 3600 * 1000 : 24 * 3600 * 1000;
    const cookieMaxAgeMs = isDriverRole ? 365 * 24 * 3600 * 1000 : 24 * 3600 * 1000;
    const expiresAt = now + sessionTtlMs;
    db.prepare('INSERT INTO sessions (token, user_id, created_at, last_active_at, expires_at, revoked) VALUES (?, ?, ?, ?, ?, 0)').run(
      sessionId,
      user.id,
      now,
      now,
      expiresAt
    );

    const signedToken = createSessionToken(user.id, sessionId);
    recordAudit(db, user, 'USER_SIGN_IN', 'SESSION', sessionId);

    const { publicKey } = ensureVapidKeys(db);
    res.cookie?.('fms_session', signedToken, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      maxAge: cookieMaxAgeMs,
    });

    res.json({
      token: signedToken,
      vapidPublicKey: publicKey,
      user: {
        id: user.id,
        nickname: user.nickname,
        group_username: user.group_username,
        role: user.role,
        driver_kind: user.driver_kind || 'COMPANY_CAR',
        shuttle_bus_id: user.shuttle_bus_id || null,
        shuttle_bus_code: user.shuttle_bus_code || null,
        is_department_admin: user.is_department_admin,
        department_id: user.department_id,
        department_name: user.department_name,
        approval_status: user.approval_status,
        driver_profile_id: user.driver_profile_id,
        contact_number: user.contact_number || '',
        photo_url: user.photo_url || null,
      },
    });
  });

  app.post('/api/auth/logout', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    if (req.sessionToken) {
      db.prepare('UPDATE sessions SET revoked = 1 WHERE token = ?').run(req.sessionToken);
    }
    recordAudit(db, req.user, 'USER_SIGN_OUT', 'SESSION', req.sessionToken);
    res.clearCookie?.('fms_session');
    res.json({ message: 'Signed out successfully' });
  });

  app.get('/api/auth/me', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    const { publicKey } = ensureVapidKeys(db);
    const unread = db.prepare('SELECT COUNT(*) as count FROM notifications WHERE user_id = ? AND is_read = 0').get(req.user!.id) as { count: number };
    res.json({
      user: req.user,
      vapidPublicKey: publicKey,
      unreadNotifications: unread.count,
    });
  });

  // Track latest SSE stream per (user.id + clientType) so LiteSpeed lsnode never accumulates duplicate hanging connections
  const userSseStreams = new Map<string, () => void>();

  // Real-Time Server-Sent Events (SSE) Stream for Ultra-Low Latency Updates (< 50ms)
  // Auto-rotates cleanly every 25s so cPanel LiteSpeed/lsnode never hits Connection Timeout (HTTP 500)
  app.get('/api/live/stream', requireAuth, (req: Request, res: Response) => {
    const user = req.user!;
    const isNativeSse =
      String(req.headers['x-client-platform'] || '').toLowerCase() === 'android-apk' ||
      String(req.headers['user-agent'] || '').includes('GalaxyFleetAndroidAPK');
    const streamKey = `${user.id}:${isNativeSse ? 'apk' : 'web'}`;

    // Replace any older lingering stream for the same user+client
    const prevClose = userSseStreams.get(streamKey);
    if (prevClose) {
      try {
        prevClose();
      } catch {}
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-store, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    if (typeof res.flushHeaders === 'function') {
      res.flushHeaders();
    }

    res.write(`retry: 2000\n: connected (user ${user.id}, role ${user.role})\n\n`);

    let closed = false;
    const onLiveEvent = (event: LiveEvent) => {
      if (closed || res.writableEnded) return;
      try {
        const matchesUser = event.userId === undefined || Number(event.userId) === Number(user.id);
        const matchesRole =
          event.role === undefined ||
          event.role === user.role ||
          (user.role === 'ADM' && ['FM', 'HWS'].includes(event.role));

        if (matchesUser && matchesRole) {
          res.write(`data: ${JSON.stringify(event)}\n\n`);
          if (typeof (res as any).flush === 'function') {
            (res as any).flush();
          }
        }
      } catch {
        cleanup();
      }
    };

    const heartbeatTimer = setInterval(() => {
      if (closed || res.writableEnded) {
        cleanup();
        return;
      }
      try {
        res.write(': heartbeat\n\n');
        if (typeof (res as any).flush === 'function') {
          (res as any).flush();
        }
      } catch {
        cleanup();
      }
    }, 8_000);
    heartbeatTimer.unref();

    // Cleanly rotate stream after 25s so LiteSpeed reverse proxy never hits Request Timeout (HTTP 500)
    const maxLifeTimer = setTimeout(() => {
      cleanup();
    }, 25_000);
    maxLifeTimer.unref();

    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeatTimer);
      clearTimeout(maxLifeTimer);
      liveEvents.removeListener('live_event', onLiveEvent);
      activeSseStreams.delete(cleanup);
      if (userSseStreams.get(streamKey) === cleanup) {
        userSseStreams.delete(streamKey);
      }
      if (!res.writableEnded) {
        try {
          res.end();
        } catch {}
      }
    };

    activeSseStreams.add(cleanup);
    userSseStreams.set(streamKey, cleanup);
    liveEvents.on('live_event', onLiveEvent);
    req.on('close', cleanup);
    res.on('error', cleanup);
  });

  // User Profile: View current account details
  app.get('/api/user/profile', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    const user = db.prepare(`
      SELECT u.id, u.nickname, u.group_username, u.role, u.is_department_admin,
             u.department_id, d.name as department_name, u.approval_status, u.is_active,
             COALESCE(u.contact_number, dp.contact_number, '') as contact_number,
             COALESCE(u.photo_url, dp.photo_url) as photo_url,
             dp.id as driver_profile_id, dp.licence_number, dp.licence_class, dp.licence_expiry,
             u.created_at
      FROM users u
      LEFT JOIN departments d ON d.id = u.department_id
      LEFT JOIN driver_profiles dp ON dp.user_id = u.id
      WHERE u.id = ?
    `).get(req.user!.id);
    res.json({ user });
  });

  // User Profile: Update current account details (nickname, contact_number, photo_url; ADM can also adjust department_id)
  app.patch('/api/user/profile', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    const userId = req.user!.id;
    const { nickname, contact_number, photo_url, department_id } = req.body ?? {};

    if (nickname !== undefined) {
      if (typeof nickname !== 'string' || nickname.trim().length < 2) {
        res.status(400).json({ error: 'Nickname must be at least 2 characters long' });
        return;
      }
    }
    if (contact_number !== undefined) {
      const digits = String(contact_number || '').replace(/\D/g, '');
      if (digits.length < 8) {
        res.status(400).json({ error: 'Valid WhatsApp / mobile phone number (at least 8 digits) is required for account recovery' });
        return;
      }
    }

    let validDeptId: number | undefined;
    if (req.user!.role === 'ADM' && department_id !== undefined && department_id !== null && department_id !== '') {
      const parsedDeptId = Number(department_id);
      const deptRow = Number.isInteger(parsedDeptId)
        ? (db.prepare('SELECT id, is_active FROM departments WHERE id = ?').get(parsedDeptId) as { id: number; is_active: number } | undefined)
        : undefined;
      if (!deptRow || deptRow.is_active === 0) {
        res.status(400).json({ error: 'Selected group is invalid or inactive' });
        return;
      }
      validDeptId = parsedDeptId;
    }

    const trimmedNickname = nickname !== undefined ? String(nickname).trim() : undefined;
    const trimmedContact = contact_number !== undefined ? String(contact_number).trim() : undefined;
    const cleanPhoto = photo_url !== undefined ? (photo_url ? String(photo_url) : null) : undefined;

    // Update users table
    if (trimmedNickname !== undefined || trimmedContact !== undefined || cleanPhoto !== undefined || validDeptId !== undefined) {
      db.prepare(`
        UPDATE users
        SET nickname = COALESCE(?, nickname),
            contact_number = COALESCE(?, contact_number),
            photo_url = COALESCE(?, photo_url),
            department_id = COALESCE(?, department_id)
        WHERE id = ?
      `).run(
        trimmedNickname ?? null,
        trimmedContact ?? null,
        cleanPhoto ?? null,
        validDeptId ?? null,
        userId
      );
    }

    // If driver, sync with driver_profiles
    if (req.user!.driver_profile_id) {
      db.prepare(`
        UPDATE driver_profiles
        SET full_name = COALESCE(?, full_name),
            contact_number = COALESCE(?, contact_number),
            photo_url = COALESCE(?, photo_url),
            updated_at = datetime('now')
        WHERE id = ?
      `).run(
        trimmedNickname ?? null,
        trimmedContact ?? null,
        cleanPhoto ?? null,
        req.user!.driver_profile_id
      );
    }

    recordAudit(db, req.user, 'PROFILE_UPDATED', 'USER', userId, null, {
      nickname: trimmedNickname,
      hasContact: Boolean(trimmedContact),
      hasPhoto: Boolean(cleanPhoto),
      ...(validDeptId !== undefined ? { department_id: validDeptId } : {}),
    });

    const updatedUser = db.prepare(`
      SELECT u.id, u.nickname, u.group_username, u.role, u.is_department_admin,
             u.department_id, d.name as department_name, u.approval_status, u.is_active,
             COALESCE(u.contact_number, dp.contact_number, '') as contact_number,
             COALESCE(u.photo_url, dp.photo_url) as photo_url,
             dp.id as driver_profile_id
      FROM users u
      LEFT JOIN departments d ON d.id = u.department_id
      LEFT JOIN driver_profiles dp ON dp.user_id = u.id
      WHERE u.id = ?
    `).get(userId);

    res.json({ success: true, message: 'Profile updated successfully', user: updatedUser });
  });

  // User Profile: Change account password
  app.post('/api/user/change-password', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    const userId = req.user!.id;
    const { current_password, new_password } = req.body ?? {};

    if (!current_password || typeof current_password !== 'string') {
      res.status(400).json({ error: 'Current password is required' });
      return;
    }

    if (!new_password || typeof new_password !== 'string' || new_password.length < 6) {
      res.status(400).json({ error: 'New password must be at least 6 characters long' });
      return;
    }

    const userRow = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(userId) as { password_hash: string } | undefined;
    if (!userRow || !verifyPassword(current_password, userRow.password_hash)) {
      res.status(400).json({ error: 'Current password is incorrect' });
      return;
    }

    if (current_password === new_password) {
      res.status(400).json({ error: 'New password must be different from current password' });
      return;
    }

    const newHash = hashPassword(new_password);
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(newHash, userId);

    recordAudit(db, req.user, 'PASSWORD_CHANGED', 'USER', userId, null, { timestamp: new Date().toISOString() });
    res.json({ success: true, message: 'Password updated successfully' });
  });

  // ============================================================================
  // 2. GROUPS / DEPARTMENTS & USERS (ORG-01 to ORG-05 + Admin Account Approval)
  // ============================================================================

  // Public active groups list for registration dropdown
  app.get('/api/public/groups', (_req: Request, res: Response) => {
    const db = getDb();
    ensureDriverGroup(db);
    const groups = db.prepare('SELECT id, name, code, is_active FROM departments WHERE is_active = 1 ORDER BY id ASC').all();
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.json({ groups });
  });

  const MAPTILER_API_KEY = process.env.MAPTILER_API_KEY || process.env.VITE_MAPTILER_API_KEY || 'KHmsrWcJhgdZjirijNbw';

  interface GeoSearchEntry {
    expiresAt: number;
    results: Array<{ place_id: string | number; name: string; address: string; lat: number; lon: number }>;
  }
  interface ReverseGeoEntry {
    expiresAt: number;
    payload: {
      name: string;
      address: string;
      lat: number;
      lon: number;
      place: { name: string; address: string; lat: number; lon: number };
    };
  }
  interface RouteCacheEntry {
    expiresAt: number;
    distanceKm: number;
    durationMin: number;
    geometry: Array<[number, number]>;
    source: string;
  }

  const geocodeSearchCache = new Map<string, GeoSearchEntry>();
  const reverseGeocodeCache = new Map<string, ReverseGeoEntry>();
  const routeCalcCache = new Map<string, RouteCacheEntry>();

  const setBoundedCache = <V>(cache: Map<string, V>, key: string, value: V, maxSize = 500) => {
    if (cache.size >= maxSize) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey !== undefined) cache.delete(oldestKey);
    }
    cache.set(key, value);
  };

  // Comprehensive Nationwide Indonesian Geocoding Proxy (Local POIs + Parallel MapTiler + Nominatim + Photon + ArcGIS)
  app.get('/api/geocode/search', requireAuth, async (req: Request, res: Response) => {
    const q = String(req.query.q || '').trim();
    if (!q || q.length < 2) {
      res.json({ results: [] });
      return;
    }

    const nearLat = req.query.nearLat !== undefined ? Number(req.query.nearLat) : NaN;
    const nearLon = req.query.nearLon !== undefined ? Number(req.query.nearLon) : NaN;
    const hasNear = Number.isFinite(nearLat) && Number.isFinite(nearLon);
    const cacheKey = hasNear
      ? `${q.toLowerCase()}@${nearLat.toFixed(2)},${nearLon.toFixed(2)}`
      : q.toLowerCase();
    const cached = geocodeSearchCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      res.json({ results: cached.results });
      return;
    }

    // 1. Instant Match from Nationwide & Greater Jakarta Indonesian POI Directory
    const matchedPois = searchIndonesianPois(q, 18);
    type ScoredGeoResult = {
      place_id: string | number;
      name: string;
      address: string;
      lat: number;
      lon: number;
      relevance: number;
    };
    const results: ScoredGeoResult[] = matchedPois.map(({ score, ...rest }) => ({
      ...rest,
      relevance: Math.min(200, Math.max(80, Number(score || 100))),
    }));

    const isInsideIndonesia = (lat: number, lon: number) =>
      Number.isFinite(lat) && Number.isFinite(lon) && lat >= -11.5 && lat <= 6.5 && lon >= 94.5 && lon <= 141.5;

    const qLower = q.toLowerCase();
    const qTokens = qLower
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter((tok) => tok.length >= 2);

    const computeTextRelevance = (name: string, address: string, providerBoost: number): number => {
      const nameL = name.toLowerCase();
      const addrL = address.toLowerCase();
      let score = providerBoost;
      if (nameL === qLower) score += 90;
      else if (nameL.startsWith(qLower)) score += 65;
      else if (nameL.includes(qLower)) score += 45;
      else if (addrL.includes(qLower)) score += 25;

      if (qTokens.length > 0) {
        let matched = 0;
        const hay = `${nameL} ${addrL}`;
        for (const tok of qTokens) {
          if (hay.includes(tok)) matched += 1;
        }
        score += Math.round((matched / qTokens.length) * 40);
      }
      return score;
    };

    const pushUniqueResult = (candidate: ScoredGeoResult) => {
      if (!isInsideIndonesia(candidate.lat, candidate.lon)) return;
      const existingIdx = results.findIndex(
        (r) => Math.abs(r.lat - candidate.lat) < 0.0006 && Math.abs(r.lon - candidate.lon) < 0.0006
      );
      if (existingIdx >= 0) {
        if (candidate.relevance > results[existingIdx].relevance) {
          results[existingIdx] = candidate;
        }
        return;
      }
      results.push(candidate);
    };

    // 2. Fetch ArcGIS World Geocoder, MapTiler, OSM Nominatim, & Photon in parallel with crisp timeouts
    const arcgisPromise = (async () => {
      const locParam = hasNear ? `&location=${encodeURIComponent(`${nearLon},${nearLat}`)}` : '';
      const url = `https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/findAddressCandidates?SingleLine=${encodeURIComponent(
        q
      )}&countryCode=IDN${locParam}&maxLocations=15&outFields=PlaceName,Place_addr,Match_addr,City,Region&f=pjson`;
      const resp = await fetch(url, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(3500),
      });
      if (!resp.ok) return [] as ScoredGeoResult[];
      const data = (await resp.json()) as { candidates?: Array<any> };
      const list: ScoredGeoResult[] = [];
      for (const cand of Array.isArray(data.candidates) ? data.candidates : []) {
        const candScore = Number(cand.score ?? 100);
        if (Number.isFinite(candScore) && candScore < 72) continue;
        const lat = Number(cand.location?.y);
        const lon = Number(cand.location?.x);
        const attrs = cand.attributes || {};
        const primary = String(attrs.PlaceName || cand.address?.split(',')[0] || q).trim();
        const address = String(attrs.Place_addr || attrs.Match_addr || cand.address || primary).trim();
        if (isInsideIndonesia(lat, lon)) {
          list.push({
            place_id: `arc_${lat.toFixed(4)}_${lon.toFixed(4)}`,
            name: primary,
            address,
            lat,
            lon,
            relevance: computeTextRelevance(primary, address, Math.round(candScore * 0.4)),
          });
        }
      }
      return list;
    })();

    const maptilerPromise = (async () => {
      const proxParam = hasNear ? `&proximity=${encodeURIComponent(`${nearLon},${nearLat}`)}` : '';
      const maptilerUrl = `https://api.maptiler.com/geocoding/${encodeURIComponent(q)}.json?key=${encodeURIComponent(
        MAPTILER_API_KEY
      )}&country=id&bbox=94.5,-11.2,141.5,6.2${proxParam}&limit=12&language=id,en`;
      const mtResp = await fetch(maptilerUrl, { signal: AbortSignal.timeout(3500) });
      if (!mtResp.ok) return [] as ScoredGeoResult[];
      const mtData = (await mtResp.json()) as { features?: Array<any> };
      const list: ScoredGeoResult[] = [];
      for (const feat of Array.isArray(mtData.features) ? mtData.features : []) {
        const center = Array.isArray(feat.center) ? feat.center : feat.geometry?.coordinates || [];
        const placeName = String(feat.place_name || feat.text || q);
        const primary = String(feat.text || placeName.split(',')[0] || q).trim();
        const lat = Number(center[1]);
        const lon = Number(center[0]);
        const mtRel = Number(feat.relevance ?? 0.8);
        if (isInsideIndonesia(lat, lon) && mtRel >= 0.45) {
          list.push({
            place_id: feat.id || `mt_${lat.toFixed(4)}_${lon.toFixed(4)}`,
            name: primary,
            address: placeName,
            lat,
            lon,
            relevance: computeTextRelevance(primary, placeName, Math.round(mtRel * 45)),
          });
        }
      }
      return list;
    })();

    const nominatimPromise = (async () => {
      const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&countrycodes=id&limit=15&q=${encodeURIComponent(
        q
      )}`;
      const resp = await fetch(url, {
        headers: {
          'User-Agent': 'GalaxyFleet/2.0 (Corporate Fleet Management System)',
          'Accept-Language': 'id,en',
        },
        signal: AbortSignal.timeout(3500),
      });
      if (!resp.ok) return [] as ScoredGeoResult[];
      const data = (await resp.json()) as Array<any>;
      const list: ScoredGeoResult[] = [];
      for (const item of Array.isArray(data) ? data : []) {
        const display = String(item.display_name || '');
        const primary = String(item.name || display.split(',')[0] || q).trim();
        const lat = Number(item.lat);
        const lon = Number(item.lon);
        if (isInsideIndonesia(lat, lon)) {
          list.push({
            place_id: item.place_id || `nom_${lat.toFixed(4)}_${lon.toFixed(4)}`,
            name: primary,
            address: display,
            lat,
            lon,
            relevance: computeTextRelevance(primary, display, 36),
          });
        }
      }
      return list;
    })();

    const photonPromise = (async () => {
      const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&bbox=94.5,-11.2,141.5,6.2&limit=12`;
      const resp = await fetch(url, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(2500),
      });
      if (!resp.ok) return [] as ScoredGeoResult[];
      const data = (await resp.json()) as { features?: Array<any> };
      const list: ScoredGeoResult[] = [];
      for (const feat of Array.isArray(data.features) ? data.features : []) {
        const coords = feat.geometry?.coordinates || [];
        const lon = Number(coords[0]);
        const lat = Number(coords[1]);
        const props = feat.properties || {};
        const primary = String(props.name || props.street || props.city || props.county || q).trim();
        const addrParts = [
          props.name,
          props.street,
          props.district || props.locality,
          props.city || props.county,
          props.state,
          props.country,
        ]
          .filter(Boolean)
          .map((s) => String(s).trim());
        const uniqueAddrParts = Array.from(new Set(addrParts));
        const address = uniqueAddrParts.join(', ') || primary;
        if (isInsideIndonesia(lat, lon) && (!props.countrycode || String(props.countrycode).toUpperCase() === 'ID')) {
          list.push({
            place_id: `ph_${props.osm_id || `${lat.toFixed(4)}_${lon.toFixed(4)}`}`,
            name: primary,
            address,
            lat,
            lon,
            relevance: computeTextRelevance(primary, address, 32),
          });
        }
      }
      return list;
    })();

    const settled = await Promise.allSettled([arcgisPromise, maptilerPromise, nominatimPromise, photonPromise]);
    for (const outcome of settled) {
      if (outcome.status === 'fulfilled') {
        for (const item of outcome.value) {
          pushUniqueResult(item);
        }
      }
    }

    // Rank by text relevance first, with a gentle proximity tie-breaker when nearLat/nearLon is supplied
    results.sort((a, b) => {
      const proxBonus = (r: ScoredGeoResult) => {
        if (!hasNear) return 0;
        const distDeg = Math.hypot(r.lat - nearLat, r.lon - nearLon);
        // Up to +18 bonus for places within ~5km, tapering smoothly so proximity never overrides exact matches
        return Math.max(0, 18 - distDeg * 18);
      };
      return b.relevance + proxBonus(b) - (a.relevance + proxBonus(a));
    });

    const finalResults = results.slice(0, 35).map(({ relevance: _rel, ...rest }) => rest);
    if (finalResults.length > 0) {
      setBoundedCache(geocodeSearchCache, cacheKey, {
        expiresAt: Date.now() + 10 * 60_000,
        results: finalResults,
      });
    }
    res.json({ results: finalResults });
  });

  app.get('/api/geocode/reverse', requireAuth, async (req: Request, res: Response) => {
    const lat = Number(req.query.lat);
    const lon = Number(req.query.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
      res.status(400).json({ error: 'Valid lat and lon are required' });
      return;
    }

    const revKey = `${lat.toFixed(4)},${lon.toFixed(4)}`;
    const cachedRev = reverseGeocodeCache.get(revKey);
    if (cachedRev && cachedRev.expiresAt > Date.now()) {
      res.json(cachedRev.payload);
      return;
    }

    const localPoi = reverseGeocodeIndonesianPoi(lat, lon);
    if (localPoi && localPoi.distanceKm <= 0.25) {
      const payload = {
        name: localPoi.name,
        address: localPoi.address,
        lat,
        lon,
        place: { name: localPoi.name, address: localPoi.address, lat, lon },
      };
      setBoundedCache(reverseGeocodeCache, revKey, {
        expiresAt: Date.now() + 15 * 60_000,
        payload,
      });
      res.json(payload);
      return;
    }

    // Race ArcGIS Reverse, MapTiler Reverse, and Nominatim Reverse in parallel for fast & accurate pin labels
    const revProviders: Array<Promise<{ name: string; address: string }>> = [
      (async () => {
        const arcUrl = `https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/reverseGeocode?location=${encodeURIComponent(
          `${lon},${lat}`
        )}&langCode=ID&f=pjson`;
        const resp = await fetch(arcUrl, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(2500) });
        if (!resp.ok) throw new Error('ArcGIS reverse failed');
        const data = (await resp.json()) as any;
        const addr = data?.address;
        const matchAddr = String(addr?.LongLabel || addr?.Match_addr || addr?.ShortLabel || '').trim();
        const primary = String(addr?.PlaceName || addr?.Address || addr?.ShortLabel || matchAddr.split(',')[0] || '').trim();
        if (!primary || !matchAddr) throw new Error('Empty ArcGIS reverse');
        return { name: primary, address: matchAddr };
      })(),
      (async () => {
        const maptilerUrl = `https://api.maptiler.com/geocoding/${encodeURIComponent(String(lon))},${encodeURIComponent(
          String(lat)
        )}.json?key=${encodeURIComponent(MAPTILER_API_KEY)}&limit=1&language=id,en`;
        const mtResp = await fetch(maptilerUrl, { signal: AbortSignal.timeout(2500) });
        if (!mtResp.ok) throw new Error('MapTiler reverse failed');
        const mtData = (await mtResp.json()) as { features?: Array<any> };
        const feat = mtData.features?.[0];
        if (!feat) throw new Error('Empty MapTiler reverse');
        const placeName = String(feat.place_name || feat.text || '').trim();
        const primary = String(feat.text || placeName.split(',')[0] || '').trim();
        if (!primary || !placeName) throw new Error('Empty MapTiler reverse label');
        return { name: primary, address: placeName };
      })(),
      (async () => {
        const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(String(lat))}&lon=${encodeURIComponent(
          String(lon)
        )}`;
        const resp = await fetch(url, {
          headers: {
            'User-Agent': 'GalaxyFleet/2.0 (Corporate Fleet Management System)',
            'Accept-Language': 'id,en',
          },
          signal: AbortSignal.timeout(2500),
        });
        if (!resp.ok) throw new Error('Nominatim reverse failed');
        const item = (await resp.json()) as any;
        const display = String(item.display_name || '').trim();
        const primary = String(item.name || display.split(',')[0] || '').trim();
        if (!primary || !display) throw new Error('Empty Nominatim reverse');
        return { name: primary, address: display };
      })(),
    ];

    try {
      const winner = await Promise.any(revProviders);
      const payload = {
        name: winner.name,
        address: winner.address,
        lat,
        lon,
        place: { name: winner.name, address: winner.address, lat, lon },
      };
      setBoundedCache(reverseGeocodeCache, revKey, {
        expiresAt: Date.now() + 15 * 60_000,
        payload,
      });
      res.json(payload);
    } catch {
      const fallbackName = localPoi?.name || `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
      const fallbackAddr = localPoi?.address || `Coordinates ${lat.toFixed(5)}, ${lon.toFixed(5)}`;
      res.json({
        name: fallbackName,
        address: fallbackAddr,
        lat,
        lon,
        place: { name: fallbackName, address: fallbackAddr, lat, lon },
      });
    }
  });

  // Real road route calculation (Path geometry, Distance km, Ride time min, Arrival ETA)
  app.get('/api/route', requireAuth, async (req: Request, res: Response) => {
    const originLat = Number(req.query.originLat);
    const originLon = Number(req.query.originLon);
    const destLat = Number(req.query.destLat);
    const destLon = Number(req.query.destLon);
    const departureTimeRaw = req.query.departureTime ? String(req.query.departureTime) : '';

    if (
      !Number.isFinite(originLat) ||
      !Number.isFinite(originLon) ||
      !Number.isFinite(destLat) ||
      !Number.isFinite(destLon) ||
      originLat < -90 ||
      originLat > 90 ||
      destLat < -90 ||
      destLat > 90 ||
      originLon < -180 ||
      originLon > 180 ||
      destLon < -180 ||
      destLon > 180
    ) {
      res.status(400).json({ error: 'Valid originLat, originLon, destLat, and destLon are required' });
      return;
    }

    const baseDepartureMs =
      departureTimeRaw && !Number.isNaN(new Date(departureTimeRaw).getTime())
        ? new Date(departureTimeRaw).getTime()
        : Date.now();

    // Near-identical origin & destination (< 25m): return crisp 2-point segment immediately
    if (Math.hypot(destLat - originLat, destLon - originLon) < 0.00025) {
      const etaDate = new Date(baseDepartureMs + 2 * 60_000);
      res.json({
        distanceKm: 0.2,
        durationMin: 2,
        etaIso: etaDate.toISOString(),
        etaText: etaDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        geometry: [
          [originLat, originLon],
          [destLat, destLon],
        ],
        source: 'same-point',
      });
      return;
    }

    const routeCacheKey = `${originLat.toFixed(4)},${originLon.toFixed(4)}->${destLat.toFixed(4)},${destLon.toFixed(4)}`;
    const cachedRoute = routeCalcCache.get(routeCacheKey);
    if (cachedRoute && cachedRoute.expiresAt > Date.now()) {
      const etaDate = new Date(baseDepartureMs + cachedRoute.durationMin * 60_000);
      res.json({
        distanceKm: cachedRoute.distanceKm,
        durationMin: cachedRoute.durationMin,
        etaIso: etaDate.toISOString(),
        etaText: etaDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        geometry: cachedRoute.geometry,
        source: cachedRoute.source,
      });
      return;
    }

    const decodePolyline6 = (encoded: string): Array<[number, number]> => {
      const pts: Array<[number, number]> = [];
      let index = 0;
      let lat = 0;
      let lon = 0;
      while (index < encoded.length) {
        let b = 0;
        let shift = 0;
        let result = 0;
        do {
          b = encoded.charCodeAt(index++) - 63;
          result |= (b & 0x1f) << shift;
          shift += 5;
        } while (b >= 0x20 && index < encoded.length);
        lat += result & 1 ? ~(result >> 1) : result >> 1;

        shift = 0;
        result = 0;
        do {
          b = encoded.charCodeAt(index++) - 63;
          result |= (b & 0x1f) << shift;
          shift += 5;
        } while (b >= 0x20 && index < encoded.length);
        lon += result & 1 ? ~(result >> 1) : result >> 1;

        pts.push([Number((lat / 1e6).toFixed(6)), Number((lon / 1e6).toFixed(6))]);
      }
      return pts;
    };

    const osrmProviders = [
      {
        name: 'osrm',
        url: `https://router.project-osrm.org/route/v1/driving/${encodeURIComponent(String(originLon))},${encodeURIComponent(String(originLat))};${encodeURIComponent(String(destLon))},${encodeURIComponent(String(destLat))}?overview=full&geometries=geojson`,
      },
      {
        name: 'osm-de-car',
        url: `https://routing.openstreetmap.de/routed-car/route/v1/driving/${encodeURIComponent(String(originLon))},${encodeURIComponent(String(originLat))};${encodeURIComponent(String(destLon))},${encodeURIComponent(String(destLat))}?overview=full&geometries=geojson`,
      },
    ];

    const providerPromises: Array<Promise<{ distanceKm: number; durationMin: number; geometry: Array<[number, number]>; source: string }>> = [
      ...osrmProviders.map(async (provider) => {
        const resp = await fetch(provider.url, {
          headers: {
            'User-Agent': 'GalaxyFleetManagement/2.0 (Indonesian Fleet System)',
            Accept: 'application/json',
          },
          signal: AbortSignal.timeout(7000),
        });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const data = (await resp.json()) as {
          routes?: Array<{
            distance?: number;
            duration?: number;
            geometry?: { coordinates?: Array<[number, number]> };
          }>;
        };
        const route = data.routes?.[0];
        if (!route || typeof route.distance !== 'number' || typeof route.duration !== 'number') {
          throw new Error('No OSRM route');
        }
        const coords = Array.isArray(route.geometry?.coordinates)
          ? route.geometry!.coordinates
              .filter((pt) => Array.isArray(pt) && pt.length >= 2)
              .map((pt) => [Number(pt[1]), Number(pt[0])] as [number, number])
          : [];
        if (coords.length < 2) throw new Error('Empty OSRM geometry');
        return {
          distanceKm: Math.max(0.2, Number((route.distance / 1000).toFixed(1))),
          durationMin: Math.max(2, Math.round((route.duration * 1.2) / 60)),
          geometry: coords,
          source: provider.name,
        };
      }),
      (async () => {
        const vPayload = JSON.stringify({
          locations: [
            { lat: originLat, lon: originLon },
            { lat: destLat, lon: destLon },
          ],
          costing: 'auto',
          units: 'kilometers',
        });
        const resp = await fetch(`https://valhalla1.openstreetmap.de/route?json=${encodeURIComponent(vPayload)}`, {
          headers: {
            'User-Agent': 'GalaxyFleetManagement/2.0 (Indonesian Fleet System)',
            Accept: 'application/json',
          },
          signal: AbortSignal.timeout(7000),
        });
        if (!resp.ok) throw new Error(`Valhalla HTTP ${resp.status}`);
        const data = (await resp.json()) as any;
        const leg = data?.trip?.legs?.[0];
        const summary = data?.trip?.summary;
        const shape = typeof leg?.shape === 'string' ? leg.shape : '';
        const coords = shape ? decodePolyline6(shape) : [];
        if (coords.length < 2 || !summary || typeof summary.length !== 'number') {
          throw new Error('Empty Valhalla route');
        }
        return {
          distanceKm: Math.max(0.2, Number(summary.length.toFixed(1))),
          durationMin: Math.max(2, Math.round((Number(summary.time || 600) * 1.2) / 60)),
          geometry: coords,
          source: 'valhalla',
        };
      })(),
    ];

    try {
      const best = await Promise.any(providerPromises);
      const etaDate = new Date(baseDepartureMs + best.durationMin * 60_000);
      const etaText = etaDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

      setBoundedCache(routeCalcCache, routeCacheKey, {
        expiresAt: Date.now() + 15 * 60_000,
        distanceKm: best.distanceKm,
        durationMin: best.durationMin,
        geometry: best.geometry,
        source: best.source,
      });

      res.json({
        distanceKm: best.distanceKm,
        durationMin: best.durationMin,
        etaIso: etaDate.toISOString(),
        etaText,
        geometry: best.geometry,
        source: best.source,
      });
      return;
    } catch {
      // All external routing providers failed; fall back below
    }

    // Smooth non-zigzagging Bezier arc fallback when external routing servers are temporarily unreachable
    const toRad = (deg: number) => (deg * Math.PI) / 180;
    const dLat = toRad(destLat - originLat);
    const dLon = toRad(destLon - originLon);
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(originLat)) * Math.cos(toRad(destLat)) * Math.sin(dLon / 2) ** 2;
    const straightKm = 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

    const distanceKm = Math.max(0.5, Number((straightKm * (straightKm > 30 ? 1.22 : straightKm > 10 ? 1.28 : 1.34)).toFixed(1)));
    const effectiveSpeedKmh = straightKm < 6 ? 24 : straightKm < 20 ? 34 : straightKm < 80 ? 52 : 68;
    const durationMin = Math.max(3, Math.round((distanceKm / effectiveSpeedKmh) * 60));
    const etaDate = new Date(baseDepartureMs + durationMin * 60_000);
    const etaText = etaDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

    const ctrlLat = (originLat + destLat) / 2 + (destLon - originLon) * 0.1;
    const ctrlLon = (originLon + destLon) / 2 - (destLat - originLat) * 0.1;
    const steps = 24;
    const geometry: Array<[number, number]> = [];
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const omt = 1 - t;
      const lat = omt * omt * originLat + 2 * omt * t * ctrlLat + t * t * destLat;
      const lon = omt * omt * originLon + 2 * omt * t * ctrlLon + t * t * destLon;
      geometry.push([Number(lat.toFixed(6)), Number(lon.toFixed(6))]);
    }

    res.json({
      distanceKm,
      durationMin,
      etaIso: etaDate.toISOString(),
      etaText,
      geometry,
      source: 'fallback',
    });
  });

  app.get('/api/departments', requireAuth, (_req: Request, res: Response) => {
    const db = getDb();
    ensureDriverGroup(db);
    const departments = db.prepare('SELECT * FROM departments ORDER BY id ASC').all();
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.json({ departments });
  });

  app.post('/api/departments', requireAuth, requireRoles(['ADM']), (req: Request, res: Response) => {
    const db = getDb();
    const { name, code } = req.body ?? {};
    if (!name || typeof name !== 'string' || !name.trim()) {
      res.status(400).json({ error: 'Group name is required' });
      return;
    }
    const cleanName = name.trim();
    const cleanCode = (code ? String(code).trim() : cleanName.replace(/[^A-Za-z0-9]/g, '').slice(0, 8)).toUpperCase() || `GRP${Date.now() % 1000}`;
    const existing = db.prepare('SELECT id FROM departments WHERE name = ? OR code = ?').get(cleanName, cleanCode);
    if (existing) {
      res.status(409).json({ error: 'Group name or code already exists' });
      return;
    }
    const result = db.prepare('INSERT INTO departments (name, code, is_active) VALUES (?, ?, 1)').run(cleanName, cleanCode);
    const created = db.prepare('SELECT * FROM departments WHERE id = ?').get(Number(result.lastInsertRowid));
    recordAudit(db, req.user, 'DEPARTMENT_CREATED', 'DEPARTMENT', Number(result.lastInsertRowid), null, created);
    res.status(201).json({ department: created });
  });

  app.patch('/api/departments/:id', requireAuth, requireRoles(['ADM']), (req: Request, res: Response) => {
    const db = getDb();
    const deptId = Number(req.params.id);
    const prev = db.prepare('SELECT * FROM departments WHERE id = ?').get(deptId) as { id: number; name: string; code: string; is_active: number } | undefined;
    if (!prev) {
      res.status(404).json({ error: 'Group not found' });
      return;
    }
    const nextName = req.body?.name !== undefined ? String(req.body.name).trim() : prev.name;
    const nextCode = req.body?.code !== undefined ? String(req.body.code).trim().toUpperCase() : prev.code;
    const nextActive = req.body?.is_active !== undefined ? (req.body.is_active ? 1 : 0) : prev.is_active;
    db.prepare('UPDATE departments SET name = ?, code = ?, is_active = ? WHERE id = ?').run(nextName, nextCode, nextActive, deptId);
    const next = db.prepare('SELECT * FROM departments WHERE id = ?').get(deptId);
    recordAudit(db, req.user, 'DEPARTMENT_UPDATED', 'DEPARTMENT', deptId, prev, next);
    res.json({ department: next });
  });

  app.post('/api/departments/:id/deactivate', requireAuth, requireRoles(['ADM']), (req: Request, res: Response) => {
    const db = getDb();
    const deptId = Number(req.params.id);
    const prev = db.prepare('SELECT * FROM departments WHERE id = ?').get(deptId);
    if (!prev) {
      res.status(404).json({ error: 'Group not found' });
      return;
    }
    db.prepare('UPDATE departments SET is_active = 0 WHERE id = ?').run(deptId);
    const next = db.prepare('SELECT * FROM departments WHERE id = ?').get(deptId);
    recordAudit(db, req.user, 'DEPARTMENT_DEACTIVATED', 'DEPARTMENT', deptId, prev, next);
    res.json({ department: next });
  });

  app.get('/api/users', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (_req: Request, res: Response) => {
    const db = getDb();
    const users = db
      .prepare(
        `SELECT u.id, u.nickname, u.group_username, u.role, u.is_department_admin,
                COALESCE(u.driver_kind, 'COMPANY_CAR') as driver_kind,
                COALESCE(u.shuttle_bus_id, sb.id) as shuttle_bus_id,
                sb.bus_code as shuttle_bus_code,
                u.department_id, d.name as department_name, u.approval_status,
                u.approved_by, u.approved_at, u.rejection_reason, u.is_active, u.created_at,
                COALESCE(NULLIF(TRIM(u.contact_number), ''), dp.contact_number, '') as contact_number,
                dp.id as driver_profile_id
         FROM users u
         LEFT JOIN departments d ON d.id = u.department_id
         LEFT JOIN driver_profiles dp ON dp.user_id = u.id
         LEFT JOIN shuttle_buses sb ON sb.id = COALESCE(u.shuttle_bus_id, (SELECT id FROM shuttle_buses WHERE driver_user_id = u.id LIMIT 1))
         ORDER BY CASE WHEN u.approval_status = 'PENDING_APPROVAL' THEN 0 ELSE 1 END, u.id ASC`
      )
      .all();
    res.json({ users });
  });

  const handleCreateUser = (req: Request, res: Response) => {
    const db = getDb();
    const { nickname, group_username, password, role, is_department_admin, driver_kind, group_name } = req.body ?? {};
    const rawRole = String(role || '').trim().toUpperCase();
    const isDeptAdminAlias = rawRole === 'DEPT_ADMIN';
    const isShuttleDrvAlias = rawRole === 'DRV_SHUTTLE';
    const normalizedRole = isDeptAdminAlias ? 'EMP' : isShuttleDrvAlias ? 'DRV' : rawRole;
    const normalizedDeptAdmin = isDeptAdminAlias
      ? 1
      : is_department_admin !== undefined
      ? is_department_admin
        ? 1
        : 0
      : 0;
    const normalizedDriverKind: 'COMPANY_CAR' | 'SHUTTLE_BUS' =
      normalizedRole === 'DRV'
        ? isShuttleDrvAlias || String(driver_kind || '').toUpperCase() === 'SHUTTLE_BUS'
          ? 'SHUTTLE_BUS'
          : 'COMPANY_CAR'
        : 'COMPANY_CAR';

    let department_id = req.body?.department_id;
    if (!department_id && group_name) {
      const foundDept = db.prepare('SELECT id FROM departments WHERE name LIKE ?').get(`%${group_name}%`) as { id: number } | undefined;
      if (foundDept) department_id = foundDept.id;
    }
    if (!department_id && normalizedRole === 'DRV') {
      department_id = findDriverGroupId(db) ?? 1;
    }
    if (!department_id) department_id = 1;

    if (!nickname || !group_username || !password || !normalizedRole) {
      res.status(400).json({ error: 'nickname, group_username, password, and role are required' });
      return;
    }
    if (!['ADM', 'FM', 'HWS', 'DRV', 'EMP'].includes(normalizedRole)) {
      res.status(400).json({ error: 'Invalid role' });
      return;
    }
    const existing = db.prepare('SELECT id FROM users WHERE group_username = ?').get(group_username.trim());
    if (existing) {
      res.status(409).json({ error: 'group_username already exists' });
      return;
    }

    const result = db
      .prepare(
        `INSERT INTO users (nickname, group_username, password_hash, role, driver_kind, is_department_admin, department_id, approval_status, approved_by, approved_at, is_active)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'APPROVED', ?, datetime('now'), 1)`
      )
      .run(
        nickname.trim(),
        group_username.trim(),
        hashPassword(password),
        normalizedRole,
        normalizedDriverKind,
        normalizedDeptAdmin,
        Number(department_id),
        req.user!.id
      );

    const newId = Number(result.lastInsertRowid);
    if (normalizedRole === 'DRV' && normalizedDriverKind !== 'SHUTTLE_BUS') {
      db.prepare(
        `INSERT OR IGNORE INTO driver_profiles (user_id, full_name, licence_number, licence_class, licence_expiry, contact_number, availability_status)
         VALUES (?, ?, ?, 'A', '2028-12-31', '+62-800-0000', 'Active')`
      ).run(newId, nickname.trim(), `SIM-A-${100000 + newId}`);
    }

    const created = db
      .prepare(
        `SELECT id, nickname, group_username, role, COALESCE(driver_kind, 'COMPANY_CAR') as driver_kind,
                is_department_admin, department_id, approval_status, is_active
         FROM users WHERE id = ?`
      )
      .get(newId);
    recordAudit(db, req.user, 'USER_CREATED', 'USER', newId, null, created);
    res.status(201).json({ user: created });
  };

  app.post('/api/users', requireAuth, requireRoles(['ADM']), handleCreateUser);
  app.post('/api/admin/users', requireAuth, requireRoles(['ADM']), handleCreateUser);


  app.patch('/api/users/:id', requireAuth, requireRoles(['ADM']), (req: Request, res: Response) => {
    const db = getDb();
    const targetId = Number(req.params.id);
    const prev = db
      .prepare(
        `SELECT id, nickname, group_username, role, COALESCE(driver_kind, 'COMPANY_CAR') as driver_kind,
                shuttle_bus_id, is_department_admin, department_id, approval_status, is_active
         FROM users WHERE id = ?`
      )
      .get(targetId) as
      | {
          id: number;
          nickname: string;
          group_username: string;
          role: string;
          driver_kind: 'COMPANY_CAR' | 'SHUTTLE_BUS';
          shuttle_bus_id: number | null;
          is_department_admin: number;
          department_id: number;
          approval_status: string;
          is_active: number;
        }
      | undefined;

    if (!prev) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    const { nickname, role, driver_kind, shuttle_bus_id, is_department_admin, department_id, approval_status, rejection_reason, is_active } = req.body ?? {};
    const rawRoleInput = role !== undefined ? String(role).trim().toUpperCase() : undefined;
    const isDeptAdminAlias = rawRoleInput === 'DEPT_ADMIN';
    const isShuttleDrvAlias = rawRoleInput === 'DRV_SHUTTLE';
    const nextRole = isDeptAdminAlias ? 'EMP' : isShuttleDrvAlias ? 'DRV' : (rawRoleInput ?? prev.role);
    if (!['ADM', 'FM', 'HWS', 'DRV', 'EMP'].includes(nextRole)) {
      res.status(400).json({ error: 'Invalid role' });
      return;
    }

    const rawKind = isShuttleDrvAlias
      ? 'SHUTTLE_BUS'
      : driver_kind !== undefined
      ? String(driver_kind).toUpperCase()
      : rawRoleInput === 'DRV'
      ? 'COMPANY_CAR'
      : prev.driver_kind || 'COMPANY_CAR';
    if (!['COMPANY_CAR', 'SHUTTLE_BUS'].includes(rawKind)) {
      res.status(400).json({ error: 'Invalid driver_kind' });
      return;
    }
    const nextDriverKind: 'COMPANY_CAR' | 'SHUTTLE_BUS' = nextRole === 'DRV' ? (rawKind as 'COMPANY_CAR' | 'SHUTTLE_BUS') : 'COMPANY_CAR';

    const nextIsDeptAdmin = isDeptAdminAlias
      ? 1
      : is_department_admin !== undefined
      ? is_department_admin
        ? 1
        : 0
      : rawRoleInput !== undefined
      ? 0
      : prev.is_department_admin;

    const nextApproval = approval_status ?? prev.approval_status;
    if (!['PENDING_APPROVAL', 'APPROVED', 'REJECTED'].includes(nextApproval)) {
      res.status(400).json({ error: 'Invalid approval_status' });
      return;
    }

    const nextActive = is_active !== undefined ? (is_active ? 1 : 0) : prev.is_active;
    let nextBusId: number | null =
      nextDriverKind === 'SHUTTLE_BUS'
        ? shuttle_bus_id !== undefined
          ? shuttle_bus_id
            ? Number(shuttle_bus_id)
            : null
          : prev.shuttle_bus_id ?? null
        : null;

    if (nextDriverKind === 'SHUTTLE_BUS' && nextBusId) {
      const busExists = db.prepare('SELECT id FROM shuttle_buses WHERE id = ? AND is_active = 1').get(nextBusId);
      if (!busExists) {
        res.status(404).json({ error: 'Selected shuttle bus not found or inactive' });
        return;
      }
    }

    db.prepare(
      `UPDATE users
       SET nickname = ?,
           role = ?,
           driver_kind = ?,
           shuttle_bus_id = ?,
           is_department_admin = ?,
           department_id = ?,
           approval_status = ?,
           approved_by = CASE WHEN ? = 'APPROVED' THEN ? ELSE approved_by END,
           approved_at = CASE WHEN ? = 'APPROVED' THEN datetime('now') ELSE approved_at END,
           rejection_reason = ?,
           is_active = ?
       WHERE id = ?`
    ).run(
      nickname ?? prev.nickname,
      nextRole,
      nextDriverKind,
      nextBusId,
      nextIsDeptAdmin,
      department_id !== undefined ? Number(department_id) : prev.department_id,
      nextApproval,
      nextApproval,
      req.user!.id,
      nextApproval,
      rejection_reason ?? null,
      nextActive,
      targetId
    );

    if (nextDriverKind !== 'SHUTTLE_BUS' || nextApproval !== 'APPROVED' || nextActive === 0) {
      db.prepare('UPDATE shuttle_buses SET driver_user_id = NULL WHERE driver_user_id = ?').run(targetId);
    } else if (shuttle_bus_id !== undefined) {
      db.prepare('UPDATE shuttle_buses SET driver_user_id = NULL WHERE driver_user_id = ?').run(targetId);
      if (nextBusId) {
        db.prepare("UPDATE users SET shuttle_bus_id = NULL WHERE shuttle_bus_id = ? AND driver_kind = 'SHUTTLE_BUS' AND id != ?").run(nextBusId, targetId);
        db.prepare("UPDATE shuttle_buses SET driver_user_id = ?, updated_at = datetime('now') WHERE id = ?").run(targetId, nextBusId);
      }
    }

    if (nextActive === 0) {
      db.prepare('UPDATE sessions SET revoked = 1 WHERE user_id = ?').run(targetId);
    }

    if (nextRole === 'DRV' && nextApproval === 'APPROVED' && nextDriverKind !== 'SHUTTLE_BUS') {
      db.prepare(
        `INSERT OR IGNORE INTO driver_profiles (user_id, full_name, licence_number, licence_class, licence_expiry, contact_number, availability_status)
         VALUES (?, ?, ?, 'A', '2028-12-31', '+62-800-0000', 'Active')`
      ).run(targetId, nickname ?? prev.nickname, `SIM-A-${100000 + targetId}`);
    }

    const updated = db
      .prepare(
        `SELECT id, nickname, group_username, role, COALESCE(driver_kind, 'COMPANY_CAR') as driver_kind,
                shuttle_bus_id, is_department_admin, department_id, approval_status, is_active
         FROM users WHERE id = ?`
      )
      .get(targetId);

    recordAudit(db, req.user, 'USER_UPDATED', 'USER', targetId, prev, updated);

    if (prev.approval_status !== nextApproval) {
      const roleLabel =
        nextRole === 'DRV' && nextDriverKind === 'SHUTTLE_BUS'
          ? 'Shuttle Bus Driver'
          : nextRole === 'EMP' && nextIsDeptAdmin === 1
          ? 'Department Admin'
          : nextRole === 'EMP'
          ? 'Regular Employee (Shuttle Bus)'
          : nextRole;
      sendUserNotification(db, {
        userId: targetId,
        triggerType: `ACCOUNT_${nextApproval}`,
        title: nextApproval === 'APPROVED' ? 'Account Approved by Administrator' : 'Account Registration Update',
        body:
          nextApproval === 'APPROVED'
            ? `Welcome ${nickname ?? prev.nickname}! Your account (@${prev.group_username}) has been approved as ${roleLabel}.`
            : `Your account registration was marked as ${nextApproval}.`,
        relatedEntityType: 'USER',
        relatedEntityId: targetId,
      });
    }

    res.json({ user: updated });
  });

  app.delete('/api/users/:id', requireAuth, requireRoles(['ADM']), (req: Request, res: Response) => {
    const db = getDb();
    const targetId = Number(req.params.id);
    if (!Number.isInteger(targetId) || targetId <= 0) {
      res.status(400).json({ error: 'Invalid user ID' });
      return;
    }
    if (targetId === req.user!.id) {
      res.status(400).json({ error: 'Cannot delete your own active administrator account' });
      return;
    }

    const prev = db
      .prepare('SELECT id, nickname, group_username, role, is_department_admin, department_id, approval_status, is_active FROM users WHERE id = ?')
      .get(targetId) as Record<string, unknown> | undefined;

    if (!prev) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    db.exec('PRAGMA foreign_keys = OFF;');
    try {
      runInTransaction(db, () => {
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(targetId);
        db.prepare('DELETE FROM user_locations WHERE user_id = ?').run(targetId);
        db.prepare('DELETE FROM password_reset_requests WHERE user_id = ?').run(targetId);
        db.prepare('DELETE FROM negotiation_requests WHERE requester_user_id = ? OR holder_user_id = ?').run(targetId, targetId);
        db.prepare('DELETE FROM notifications WHERE user_id = ?').run(targetId);
        db.prepare('DELETE FROM push_subscriptions WHERE user_id = ?').run(targetId);
        db.prepare('DELETE FROM location_reports WHERE driver_user_id = ?').run(targetId);
        db.prepare('DELETE FROM driver_profiles WHERE user_id = ?').run(targetId);
        db.prepare('UPDATE users SET approved_by = NULL WHERE approved_by = ?').run(targetId);
        db.prepare('DELETE FROM users WHERE id = ?').run(targetId);
        recordAudit(db, req.user, 'USER_DELETED', 'USER', targetId, prev, null);
      });
    } finally {
      db.exec('PRAGMA foreign_keys = ON;');
    }

    res.json({ ok: true, deletedId: targetId, deletedUserId: targetId });
  });

  // Admin Password Reset Queue & Direct Password Reset (ADM only)
  app.get('/api/admin/password-reset-requests', requireAuth, requireRoles(['ADM']), (_req: Request, res: Response) => {
    const db = getDb();
    const rows = db
      .prepare(
        `SELECT prr.*,
                u.nickname as user_nickname,
                u.role as user_role,
                u.is_active as user_is_active,
                COALESCE(NULLIF(TRIM(u.contact_number), ''), dp.contact_number, prr.contact_number) as resolved_phone,
                d.name as department_name,
                h.nickname as handled_by_name
         FROM password_reset_requests prr
         JOIN users u ON u.id = prr.user_id
         LEFT JOIN departments d ON d.id = u.department_id
         LEFT JOIN driver_profiles dp ON dp.user_id = u.id
         LEFT JOIN users h ON h.id = prr.handled_by
         ORDER BY CASE WHEN prr.status = 'PENDING' THEN 0 ELSE 1 END, prr.created_at DESC
         LIMIT 50`
      )
      .all();
    res.json({ requests: rows });
  });

  app.post('/api/admin/password-reset-requests/:id/dismiss', requireAuth, requireRoles(['ADM']), (req: Request, res: Response) => {
    const db = getDb();
    const requestId = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM password_reset_requests WHERE id = ?').get(requestId) as any;
    if (!existing) {
      res.status(404).json({ error: 'Password reset request not found' });
      return;
    }
    db.prepare(
      "UPDATE password_reset_requests SET status = 'DISMISSED', handled_by = ?, handled_at = datetime('now') WHERE id = ?"
    ).run(req.user!.id, requestId);
    recordAudit(db, req.user, 'PASSWORD_RESET_DISMISSED', 'USER', Number(existing.user_id), existing, {
      request_id: requestId,
      status: 'DISMISSED',
    });
    res.json({ ok: true, id: requestId, status: 'DISMISSED' });
  });

  app.post('/api/admin/users/:id/reset-password', requireAuth, requireRoles(['ADM']), (req: Request, res: Response) => {
    const db = getDb();
    const targetId = Number(req.params.id);
    const { new_password } = req.body ?? {};
    const cleanPassword = String(new_password ?? '');

    if (cleanPassword.length < 6) {
      res.status(400).json({ error: 'New password must be at least 6 characters' });
      return;
    }

    const target = db
      .prepare(
        `SELECT u.id, u.nickname, u.group_username, u.role, u.is_active,
                COALESCE(NULLIF(TRIM(u.contact_number), ''), dp.contact_number, '') as resolved_phone
         FROM users u
         LEFT JOIN driver_profiles dp ON dp.user_id = u.id
         WHERE u.id = ?`
      )
      .get(targetId) as any;
    if (!target) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    const latestPending = db
      .prepare("SELECT contact_number FROM password_reset_requests WHERE user_id = ? AND status = 'PENDING' ORDER BY id DESC LIMIT 1")
      .get(targetId) as { contact_number?: string } | undefined;

    const newHash = hashPassword(cleanPassword);
    runInTransaction(db, () => {
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(newHash, targetId);
      // Revoke existing sessions for target user (unless admin is resetting their own password)
      if (targetId !== req.user!.id) {
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(targetId);
      }
      db.prepare(
        "UPDATE password_reset_requests SET status = 'COMPLETED', handled_by = ?, handled_at = datetime('now') WHERE user_id = ? AND status = 'PENDING'"
      ).run(req.user!.id, targetId);
      recordAudit(db, req.user, 'ADMIN_PASSWORD_RESET', 'USER', targetId, null, {
        reset_by: req.user!.group_username,
        target_username: target.group_username,
        sessions_revoked: targetId !== req.user!.id,
      });
    });

    sendUserNotification(db, {
      userId: targetId,
      triggerType: 'PASSWORD_RESET_COMPLETED',
      title: 'Password Reset by Administrator',
      body: `Your password was reset by Administrator ${req.user!.nickname}. Please sign in with your new temporary password and update it in Profile → Change Password.`,
      relatedEntityType: 'USER',
      relatedEntityId: targetId,
    });

    const phoneSource = String(target.resolved_phone || latestPending?.contact_number || '').trim();
    const digitsOnly = phoneSource.replace(/\D/g, '');
    const waDigits = digitsOnly.startsWith('0') ? `62${digitsOnly.slice(1)}` : digitsOnly;
    const waMessage = encodeURIComponent(
      `Halo ${target.nickname}, password akun GalaxyFleet Anda (@${target.group_username}) telah direset oleh Admin.\n\nPassword sementara baru: ${cleanPassword}\n\nSilakan login dan segera ganti password Anda di menu Profile -> Change Password.`
    );
    const whatsappUrl = waDigits.length >= 8 ? `https://wa.me/${waDigits}?text=${waMessage}` : null;

    res.json({
      ok: true,
      user: {
        id: Number(target.id),
        nickname: target.nickname,
        group_username: target.group_username,
        contact_number: phoneSource,
      },
      temporary_password: cleanPassword,
      whatsapp_url: whatsappUrl,
      message: `Password for ${target.nickname} (@${target.group_username}) has been reset and previous sessions were signed out.`,
    });
  });

  // ============================================================================
  // 3. VEHICLE MANAGEMENT (VEH-01 to VEH-07, Revision #3 Edit & Standby)
  // ============================================================================

  app.get('/api/vehicles', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    const vehicles = db
      .prepare(
        `SELECT v.*,
                dp.full_name as default_driver_name,
                dp.contact_number as default_driver_phone,
                dp.availability_status as default_driver_status,
                dp.is_standby_blocked as default_driver_standby_blocked,
                dp.standby_purpose as default_driver_standby_purpose,
                dp.standby_until as default_driver_standby_until
         FROM vehicles v
         LEFT JOIN driver_profiles dp ON dp.id = v.default_driver_id
         ORDER BY v.id ASC`
      )
      .all() as Array<Record<string, unknown>>;
    const canViewGps = isPrivilegedRole(req.user!);

    const enriched = vehicles.map((v) => {
      const activeBooking = db
        .prepare(
          `SELECT b.id, b.status, b.start_time, b.end_time, b.purpose, u.nickname as booked_by_name
           FROM bookings b
           LEFT JOIN users u ON u.id = b.booked_by
           WHERE b.vehicle_id = ? AND b.status IN ('PENDING_APPROVAL', 'ACTIVE', 'IN_PROGRESS')
           ORDER BY b.start_time ASC LIMIT 1`
        )
        .get(Number(v.id));

      const latestGps = canViewGps
        ? db
            .prepare(
              `SELECT id, latitude, longitude, accuracy_meters, capture_time, server_receipt_time, permission_state
               FROM location_reports
               WHERE vehicle_id = ?
               ORDER BY id DESC LIMIT 1`
            )
            .get(Number(v.id))
        : null;

      return {
        ...v,
        activeBooking: activeBooking ?? null,
        latestGps: latestGps ?? null,
      };
    });

    res.json({ vehicles: enriched });
  });

  // VEH-05: 360-degree vehicle detail view bringing together all records for that vehicle only
  app.get('/api/vehicles/:id', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    const vehicleId = Number(req.params.id);
    const vehicle = db
      .prepare(
        `SELECT v.*, dp.full_name as default_driver_name, dp.contact_number as default_driver_phone
         FROM vehicles v
         LEFT JOIN driver_profiles dp ON dp.id = v.default_driver_id
         WHERE v.id = ?`
      )
      .get(vehicleId);
    if (!vehicle) {
      res.status(404).json({ error: 'Vehicle not found' });
      return;
    }

    const bookings = db.prepare('SELECT * FROM bookings WHERE vehicle_id = ? ORDER BY start_time DESC').all(vehicleId);
    const assignments = db
      .prepare(
        `SELECT a.*, dp.full_name as driver_name
         FROM assignments a
         LEFT JOIN driver_profiles dp ON dp.id = a.driver_profile_id
         WHERE a.vehicle_id = ?
         ORDER BY a.id DESC`
      )
      .all(vehicleId);
    const fuelRecords = db.prepare('SELECT * FROM fuel_records WHERE vehicle_id = ? ORDER BY date_time DESC').all(vehicleId);
    const evRecords = db.prepare('SELECT * FROM ev_charging_records WHERE vehicle_id = ? ORDER BY date_time DESC').all(vehicleId);
    const maintenanceRecords = db.prepare('SELECT * FROM maintenance_records WHERE vehicle_id = ? ORDER BY service_date DESC').all(vehicleId);
    const expenses = db.prepare('SELECT * FROM expenses WHERE vehicle_id = ? ORDER BY date_time DESC').all(vehicleId);
    const documents = db
      .prepare(
        `SELECT id, entity_type, entity_id, doc_type, file_name, mime_type, size_bytes, expiry_date, version_number, created_at
         FROM documents
         WHERE entity_type = 'VEHICLE' AND entity_id = ? AND replaced_by_id IS NULL
         ORDER BY id DESC`
      )
      .all(vehicleId);

    const latestLocation = isPrivilegedRole(req.user!)
      ? db.prepare('SELECT * FROM location_reports WHERE vehicle_id = ? ORDER BY id DESC LIMIT 1').get(vehicleId)
      : null;

    res.json({
      vehicle,
      bookings,
      assignments,
      fuelRecords,
      evRecords,
      maintenanceRecords,
      expenses,
      documents,
      latestLocation: latestLocation ?? null,
    });
  });

  app.post('/api/vehicles', requireAuth, requireRoles(['ADM', 'FM']), (req: Request, res: Response) => {
    const db = getDb();
    const resolvedPlate = (req.body?.registration_plate || req.body?.plate_number || '').trim();
    const resolvedMake = (req.body?.make || (req.body?.model_name ? req.body.model_name.split(' ')[0] : 'Fleet')).trim();
    const resolvedModel = (req.body?.model || req.body?.model_name || 'Vehicle').trim();
    const resolvedVin = (req.body?.vin || `VIN-${Date.now()}-${Math.floor(Math.random() * 10000)}`).trim();
    const resolvedCarType = (req.body?.car_type || 'Sedan').trim();
    const resolvedYear = Number(req.body?.year || 2025);
    const resolvedEnergy = (req.body?.energy_type || 'Gasoline').trim();
    const resolvedSeats = Number(req.body?.seats || req.body?.capacity || 5);
    const resolvedOdo = Number(req.body?.current_odometer || 0);
    const resolvedBattery = resolvedEnergy === 'Electric' ? Number(req.body?.battery_percent ?? 100) : null;
    const resolvedStatus = req.body?.status || 'Available';
    const resolvedStandby = req.body?.standby_reason ?? null;
    const resolvedSpot = req.body?.last_parking_spot || req.body?.pool_location || 'HQ Main Lot';
    const resolvedDefaultDriverId = req.body?.default_driver_id ? Number(req.body.default_driver_id) : null;

    if (!resolvedPlate || !resolvedMake || !resolvedModel) {
      res.status(400).json({ error: 'registration_plate (or plate_number), make, and model are mandatory fields (VEH-03)' });
      return;
    }
    if (!['Gasoline', 'Electric'].includes(resolvedEnergy)) {
      res.status(400).json({ error: 'energy_type is mandatory and must be Gasoline or Electric (VEH-02)' });
      return;
    }

    const dupPlate = db.prepare('SELECT id FROM vehicles WHERE registration_plate = ?').get(resolvedPlate);
    if (dupPlate) {
      res.status(409).json({ error: 'Duplicate registration_plate is not allowed (VEH-03)' });
      return;
    }

    const resolvedGanjilGenap = normalizeGanjilGenapMode(req.body?.ganjil_genap_type, resolvedEnergy);

    const result = db
      .prepare(
        `INSERT INTO vehicles (registration_plate, make, model, car_type, year, vin, energy_type, seats, current_odometer, battery_percent, status, standby_reason, last_parking_spot, default_driver_id, ganjil_genap_type)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        resolvedPlate,
        resolvedMake,
        resolvedModel,
        resolvedCarType,
        resolvedYear,
        resolvedVin,
        resolvedEnergy,
        resolvedSeats,
        resolvedOdo,
        resolvedBattery,
        resolvedStatus,
        resolvedStandby,
        resolvedSpot,
        resolvedDefaultDriverId,
        resolvedGanjilGenap
      );

    const created = db.prepare('SELECT * FROM vehicles WHERE id = ?').get(Number(result.lastInsertRowid));
    recordAudit(db, req.user, 'VEHICLE_CREATED', 'VEHICLE', Number(result.lastInsertRowid), null, created);
    try { liveEvents.broadcast({ type: 'VEHICLE_UPDATED', data: { vehicle: created } }); } catch {}
    res.status(201).json({ vehicle: created });
  });

  // Revision #3: Admin can edit car_type, registration_plate, make/model, and deactivate/standby any car
  app.patch('/api/vehicles/:id', requireAuth, requireRoles(['ADM', 'FM']), (req: Request, res: Response) => {
    const db = getDb();
    const vehicleId = Number(req.params.id);
    const prev = db.prepare('SELECT * FROM vehicles WHERE id = ?').get(vehicleId) as Record<string, unknown> | undefined;
    if (!prev) {
      res.status(404).json({ error: 'Vehicle not found' });
      return;
    }

    const {
      registration_plate,
      make,
      model,
      car_type,
      year,
      energy_type,
      seats,
      current_odometer,
      battery_percent,
      status,
      standby_reason,
      last_parking_spot,
      default_driver_id,
      stnk_expiry_date,
      stnk_5yr_expiry_date,
      insurance_expiry_date,
      kir_expiry_date,
      last_service_odometer,
      service_interval_km,
      next_service_due_date,
      etoll_card_number,
      etoll_balance,
      ganjil_genap_type,
    } = req.body ?? {};

    const nextPlate = registration_plate !== undefined ? String(registration_plate).trim() : String(prev.registration_plate);
    if (!nextPlate) {
      res.status(400).json({ error: 'registration_plate cannot be empty' });
      return;
    }

    const dup = db.prepare('SELECT id FROM vehicles WHERE registration_plate = ? AND id != ?').get(nextPlate, vehicleId);
    if (dup) {
      res.status(409).json({ error: 'Duplicate registration_plate is not allowed (VEH-03)' });
      return;
    }

    const nextStatus = status ?? prev.status;
    if (!['Available', 'Standby', 'In Maintenance', 'Deactivated', 'Retired'].includes(String(nextStatus))) {
      res.status(400).json({ error: 'Invalid vehicle status' });
      return;
    }

    const nextEnergy = energy_type ?? prev.energy_type;
    if (!['Gasoline', 'Electric'].includes(String(nextEnergy))) {
      res.status(400).json({ error: 'Invalid energy_type' });
      return;
    }

    const nextSeats = seats !== undefined && seats !== '' ? Number(seats) : Number(prev.seats);
    if (!Number.isInteger(nextSeats) || nextSeats < 1 || nextSeats > 50) {
      res.status(400).json({ error: 'seats must be an integer between 1 and 50' });
      return;
    }

    const nextDefaultDriver =
      default_driver_id !== undefined
        ? default_driver_id
          ? Number(default_driver_id)
          : null
        : (prev.default_driver_id as number | null);

    const nextStandbyReason =
      standby_reason !== undefined
        ? standby_reason === null || String(standby_reason).trim() === ''
          ? null
          : String(standby_reason).trim()
        : nextStatus === 'Available'
        ? null
        : prev.standby_reason === null
        ? null
        : String(prev.standby_reason);

    const optStr = (val: unknown, fallback: unknown): string | null =>
      val !== undefined ? (val === null || String(val).trim() === '' ? null : String(val).trim()) : (fallback ? String(fallback) : null);

    const nextLastSvcOdo =
      last_service_odometer !== undefined && last_service_odometer !== ''
        ? Math.max(0, Number(last_service_odometer))
        : Number(prev.last_service_odometer || 0);
    const nextSvcInterval =
      service_interval_km !== undefined && service_interval_km !== ''
        ? Math.max(1000, Number(service_interval_km))
        : Number(prev.service_interval_km || 10000);
    const nextEtollBalance =
      etoll_balance !== undefined && etoll_balance !== ''
        ? Math.max(0, Number(etoll_balance))
        : Number(prev.etoll_balance || 0);
    const nextGanjilGenap = normalizeGanjilGenapMode(
      ganjil_genap_type !== undefined ? String(ganjil_genap_type) : String(prev.ganjil_genap_type || 'AUTO'),
      String(nextEnergy)
    );

    db.prepare(
      `UPDATE vehicles
       SET registration_plate = ?,
           make = ?,
           model = ?,
           car_type = ?,
           year = ?,
           energy_type = ?,
           seats = ?,
           current_odometer = ?,
           battery_percent = ?,
           status = ?,
           standby_reason = ?,
           last_parking_spot = ?,
           default_driver_id = ?,
           stnk_expiry_date = ?,
           stnk_5yr_expiry_date = ?,
           insurance_expiry_date = ?,
           kir_expiry_date = ?,
           last_service_odometer = ?,
           service_interval_km = ?,
           next_service_due_date = ?,
           etoll_card_number = ?,
           etoll_balance = ?,
           ganjil_genap_type = ?,
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      nextPlate,
      make !== undefined ? String(make).trim() : String(prev.make),
      model !== undefined ? String(model).trim() : String(prev.model),
      car_type !== undefined ? String(car_type).trim() : String(prev.car_type),
      year !== undefined ? Number(year) : Number(prev.year),
      nextEnergy,
      nextSeats,
      current_odometer !== undefined ? Number(current_odometer) : Number(prev.current_odometer),
      battery_percent !== undefined ? (battery_percent === null ? null : Number(battery_percent)) : (prev.battery_percent === null ? null : Number(prev.battery_percent)),
      nextStatus,
      nextStandbyReason,
      last_parking_spot !== undefined ? (last_parking_spot === null ? null : String(last_parking_spot)) : (prev.last_parking_spot === null ? null : String(prev.last_parking_spot)),
      nextDefaultDriver,
      optStr(stnk_expiry_date, prev.stnk_expiry_date),
      optStr(stnk_5yr_expiry_date, prev.stnk_5yr_expiry_date),
      optStr(insurance_expiry_date, prev.insurance_expiry_date),
      optStr(kir_expiry_date, prev.kir_expiry_date),
      nextLastSvcOdo,
      nextSvcInterval,
      optStr(next_service_due_date, prev.next_service_due_date),
      optStr(etoll_card_number, prev.etoll_card_number),
      nextEtollBalance,
      nextGanjilGenap,
      vehicleId
    );

    // If vehicle is restored to Available and its dedicated driver had an active Standby block, release driver too
    if (nextStatus === 'Available' && nextDefaultDriver) {
      const drvRow = db
        .prepare('SELECT id, is_standby_blocked, standby_request_id FROM driver_profiles WHERE id = ?')
        .get(nextDefaultDriver) as { id: number; is_standby_blocked?: number; standby_request_id?: number | null } | undefined;
      if (drvRow && Number(drvRow.is_standby_blocked) === 1) {
        if (drvRow.standby_request_id) {
          db.prepare(
            `UPDATE driver_standby_requests
             SET status = 'RELEASED', released_by_user_id = ?, released_by_name = ?, released_at = ?, updated_at = datetime('now')
             WHERE id = ? AND status = 'ACTIVE'`
          ).run(req.user!.id, req.user!.nickname, new Date().toISOString(), drvRow.standby_request_id);
        }
        db.prepare(
          `UPDATE driver_profiles
           SET availability_status = 'Active', is_standby_blocked = 0, standby_purpose = NULL,
               standby_expense_limit = 0, standby_request_id = NULL, standby_started_at = NULL, standby_until = NULL,
               updated_at = datetime('now')
           WHERE id = ?`
        ).run(nextDefaultDriver);
      }
    }

    const updated = db.prepare('SELECT * FROM vehicles WHERE id = ?').get(vehicleId);
    recordAudit(db, req.user, 'VEHICLE_UPDATED', 'VEHICLE', vehicleId, prev, updated);
    try { liveEvents.broadcast({ type: 'VEHICLE_UPDATED', data: { vehicle: updated } }); } catch {}
    res.json({ vehicle: updated });
  });

  app.delete('/api/vehicles/:id', requireAuth, requireRoles(['ADM']), (req: Request, res: Response) => {
    const db = getDb();
    const vehicleId = Number(req.params.id);
    const prev = db.prepare('SELECT * FROM vehicles WHERE id = ?').get(vehicleId) as Record<string, unknown> | undefined;
    if (!prev) {
      res.status(404).json({ error: 'Vehicle not found' });
      return;
    }

    const activeTrip = db.prepare("SELECT id FROM trip_requests WHERE vehicle_id = ? AND status = 'IN_PROGRESS'").get(vehicleId);
    if (activeTrip) {
      res.status(409).json({ error: 'Cannot delete vehicle with an active in-progress trip' });
      return;
    }

    db.exec('PRAGMA foreign_keys = OFF;');
    try {
      runInTransaction(db, () => {
        db.prepare("UPDATE bookings SET status = 'CANCELLED', cancellation_reason = 'Vehicle decommissioned' WHERE vehicle_id = ? AND status = 'PENDING_APPROVAL'").run(vehicleId);
        db.prepare("UPDATE trip_requests SET status = 'CANCELLED' WHERE vehicle_id = ? AND status = 'PENDING_APPROVAL'").run(vehicleId);
        try {
          db.prepare('DELETE FROM vehicles WHERE id = ?').run(vehicleId);
        } catch {
          db.prepare("UPDATE vehicles SET status = 'Retired', default_driver_id = NULL, updated_at = datetime('now') WHERE id = ?").run(vehicleId);
        }
        recordAudit(db, req.user, 'VEHICLE_DELETED', 'VEHICLE', vehicleId, prev, null);
      });
    } finally {
      db.exec('PRAGMA foreign_keys = ON;');
    }

    try { liveEvents.broadcast({ type: 'VEHICLE_UPDATED', data: { deletedId: vehicleId } }); } catch {}
    res.json({ ok: true, deletedId: vehicleId });
  });

  // ============================================================================
  // 4. DRIVER MANAGEMENT (DRV-01 to DRV-07) & OPERATIONAL FUNDS HELPERS
  // ============================================================================

  const DEFAULT_WEEKLY_OPERATIONAL_FUNDS = 2500000;
  const LOW_OPERATIONAL_BALANCE_THRESHOLD = 500000;

  const parseSqliteUtcMs = (ts: unknown): number => {
    if (!ts) return NaN;
    const raw = String(ts).trim();
    if (!raw) return NaN;
    const normalized = raw.includes('T') ? raw : `${raw.replace(' ', 'T')}Z`;
    return new Date(normalized).getTime();
  };

  const getWibWeekStartMs = (nowMs = Date.now()): number => {
    // WIB is UTC+7; compute Monday 00:00:00 WIB in UTC ms
    const wibMs = nowMs + 7 * 3600_000;
    const wibDate = new Date(wibMs);
    const day = wibDate.getUTCDay(); // 0=Sun, 1=Mon, ...
    const diffToMon = (day + 6) % 7;
    const monStartWib = Date.UTC(
      wibDate.getUTCFullYear(),
      wibDate.getUTCMonth(),
      wibDate.getUTCDate() - diffToMon,
      0,
      0,
      0,
      0
    );
    return monStartWib - 7 * 3600_000;
  };

  const getDriverOperationalSummary = (db: ReturnType<typeof getDb>, driverProfileId: number) => {
    const dp = db
      .prepare('SELECT id, user_id, full_name, petty_cash_balance, weekly_operational_budget FROM driver_profiles WHERE id = ?')
      .get(driverProfileId) as
      | { id: number; user_id: number; full_name: string; petty_cash_balance?: number; weekly_operational_budget?: number }
      | undefined;
    const balance = Number(dp?.petty_cash_balance ?? DEFAULT_WEEKLY_OPERATIONAL_FUNDS);
    const weeklyBudget = Number(dp?.weekly_operational_budget ?? DEFAULT_WEEKLY_OPERATIONAL_FUNDS) || DEFAULT_WEEKLY_OPERATIONAL_FUNDS;
    const weekStartMs = getWibWeekStartMs();

    const expRows = db
      .prepare(
        `SELECT amount, date_time, created_at, approval_status
         FROM expenses
         WHERE (driver_profile_id = ? OR submitted_by = ?)
           AND approval_status != 'REJECTED'`
      )
      .all(driverProfileId, dp?.user_id ?? -1) as Array<{ amount: number; date_time?: string; created_at?: string; approval_status: string }>;

    let weeklySpent = 0;
    let weeklyPending = 0;
    for (const r of expRows) {
      const ms = parseSqliteUtcMs(r.created_at || r.date_time);
      if (!Number.isNaN(ms) && ms >= weekStartMs) {
        weeklySpent += Number(r.amount || 0);
        if (['PENDING', 'SUBMITTED'].includes(String(r.approval_status || '').toUpperCase())) {
          weeklyPending += Number(r.amount || 0);
        }
      }
    }

    const topupRows = db
      .prepare(
        `SELECT approved_amount, requested_amount, mode, created_at, updated_at, fm_decided_at, hws_decided_at
         FROM operational_fund_topup_requests
         WHERE driver_profile_id = ? AND status = 'APPROVED'`
      )
      .all(driverProfileId) as Array<{
        approved_amount?: number | null;
        requested_amount: number;
        mode?: string;
        created_at?: string;
        updated_at?: string;
        fm_decided_at?: string;
        hws_decided_at?: string;
      }>;

    let weeklyTopupTotal = 0;
    for (const tr of topupRows) {
      const ms = parseSqliteUtcMs(tr.hws_decided_at || tr.fm_decided_at || tr.updated_at || tr.created_at);
      if (!Number.isNaN(ms) && ms >= weekStartMs) {
        weeklyTopupTotal += Number(tr.approved_amount ?? tr.requested_amount ?? 0);
      }
    }

    const pendingTopupCountRow = db
      .prepare(
        `SELECT COUNT(*) as cnt FROM operational_fund_topup_requests
         WHERE driver_profile_id = ? AND status IN ('PENDING_FM', 'PENDING_HWS')`
      )
      .get(driverProfileId) as { cnt?: number } | undefined;

    return {
      driver_profile_id: driverProfileId,
      operational_funds_balance: balance,
      petty_cash_balance: balance,
      weekly_operational_budget: weeklyBudget,
      weekly_spent: weeklySpent,
      weekly_pending: weeklyPending,
      weekly_topup_total: weeklyTopupTotal,
      weekly_topup_remaining: Math.max(0, weeklyBudget - weeklyTopupTotal),
      utilization_percent: Math.min(100, Math.round((weeklySpent / Math.max(1, weeklyBudget)) * 100)),
      is_low_balance: balance < LOW_OPERATIONAL_BALANCE_THRESHOLD,
      low_balance_threshold: LOW_OPERATIONAL_BALANCE_THRESHOLD,
      pending_topup_count: Number(pendingTopupCountRow?.cnt || 0),
    };
  };

  const applyOperationalFundDelta = (
    db: ReturnType<typeof getDb>,
    params: {
      driverProfileId: number;
      txType:
        | 'EXPENSE_DEDUCT'
        | 'EXPENSE_REJECTED_REFUND'
        | 'EXPENSE_DELETED_REFUND'
        | 'FARE_ADJUSTMENT'
        | 'TOPUP_DRIVER_PROPOSAL'
        | 'TOPUP_FM_DIRECT'
        | 'BALANCE_SET';
      amountDelta?: number;
      setExactBalance?: number;
      relatedExpenseId?: number | null;
      relatedTopupId?: number | null;
      actorUserId?: number | null;
      actorName?: string | null;
      note?: string | null;
    }
  ) => {
    const dpRow = db
      .prepare('SELECT id, user_id, full_name, petty_cash_balance FROM driver_profiles WHERE id = ?')
      .get(params.driverProfileId) as { id: number; user_id: number; full_name: string; petty_cash_balance?: number } | undefined;
    if (!dpRow) return null;

    const balanceBefore = Number(dpRow.petty_cash_balance ?? DEFAULT_WEEKLY_OPERATIONAL_FUNDS);
    const balanceAfter =
      params.setExactBalance !== undefined
        ? Number(params.setExactBalance)
        : Number((balanceBefore + Number(params.amountDelta || 0)).toFixed(2));
    const actualDelta = Number((balanceAfter - balanceBefore).toFixed(2));

    db.prepare("UPDATE driver_profiles SET petty_cash_balance = ?, updated_at = datetime('now') WHERE id = ?").run(
      balanceAfter,
      params.driverProfileId
    );

    db.prepare(
      `INSERT INTO operational_fund_transactions (
        driver_profile_id, tx_type, amount_delta, balance_before, balance_after,
        related_expense_id, related_topup_id, actor_user_id, actor_name, note
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      params.driverProfileId,
      params.txType,
      actualDelta,
      balanceBefore,
      balanceAfter,
      params.relatedExpenseId ?? null,
      params.relatedTopupId ?? null,
      params.actorUserId ?? null,
      params.actorName ?? null,
      params.note ?? null
    );

    // Trigger Low Operational Funds Alert if balance crosses below Rp 500.000
    if (balanceBefore >= LOW_OPERATIONAL_BALANCE_THRESHOLD && balanceAfter < LOW_OPERATIONAL_BALANCE_THRESHOLD) {
      try {
        sendUserNotification(db, {
          userId: dpRow.user_id,
          triggerType: 'OPERATIONAL_FUNDS_LOW',
          title: 'Saldo Dana Operasional Menipis',
          body: `Sisa Dana Operasional Anda Rp ${balanceAfter.toLocaleString('id-ID')} (di bawah Rp 500.000). Silakan ajukan Top-Up ke Fleet Manager.`,
          relatedEntityType: 'DRIVER_PROFILE',
          relatedEntityId: params.driverProfileId,
        });
        notifyRole(db, 'FM', {
          triggerType: 'OPERATIONAL_FUNDS_LOW',
          title: `Dana Operasional Rendah: ${dpRow.full_name}`,
          body: `Saldo Dana Operasional ${dpRow.full_name} tersisa Rp ${balanceAfter.toLocaleString('id-ID')} (< Rp 500.000). Pertimbangkan Top-Up mingguan.`,
          relatedEntityType: 'DRIVER_PROFILE',
          relatedEntityId: params.driverProfileId,
        });
      } catch {}
    }

    return { balanceBefore, balanceAfter, actualDelta };
  };

  const getTripStops = (db: ReturnType<typeof getDb>, tripId: number) => {
    if (!tripId || tripId <= 0) return [];
    return db
      .prepare(
        `SELECT ts.*,
                e.amount as parking_amount,
                e.approval_status as parking_approval_status,
                e.fare_assigned_amount as parking_fare_assigned_amount,
                e.no_receipt as parking_no_receipt
         FROM trip_stops ts
         LEFT JOIN expenses e ON e.id = ts.parking_expense_id
         WHERE ts.trip_request_id = ?
         ORDER BY ts.stop_sequence ASC, ts.id ASC`
      )
      .all(tripId) as Array<Record<string, unknown>>;
  };

  app.get('/api/drivers', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    const drivers = db
      .prepare(
        `SELECT dp.*, u.nickname, u.group_username, u.is_active, u.department_id, d.name as department_name
         FROM driver_profiles dp
         JOIN users u ON u.id = dp.user_id
         LEFT JOIN departments d ON d.id = u.department_id
         ORDER BY dp.id ASC`
      )
      .all() as Array<Record<string, unknown>>;

    const privileged = isPrivilegedRole(req.user!);
    const sanitized = drivers.map((d) => {
      const isSelf = Number(d.user_id) === req.user!.id;
      const isStandbyBlocked = Number(d.is_standby_blocked || 0);
      const standbyReqId = d.standby_request_id ? Number(d.standby_request_id) : null;

      if (privileged || isSelf) {
        const standbyUsedRow = standbyReqId
          ? (db
              .prepare(
                `SELECT COALESCE(SUM(amount), 0) as total
                 FROM expenses
                 WHERE standby_request_id = ? AND approval_status != 'REJECTED'`
              )
              .get(standbyReqId) as { total: number } | undefined)
          : undefined;
        const standbyExpenseUsed = Number(standbyUsedRow?.total || 0);
        const standbyExpenseLimit = Number(d.standby_expense_limit || 0);
        const pendingStandbyRequest = db
          .prepare(
            `SELECT * FROM driver_standby_requests
             WHERE driver_profile_id = ? AND status = 'PENDING_HWS'
             ORDER BY id DESC LIMIT 1`
          )
          .get(Number(d.id)) || null;
        const opSummary = getDriverOperationalSummary(db, Number(d.id));
        const dutyInfo = computeDriverTodayDutyHours(db, Number(d.user_id), Number(d.id));
        const ratingInfo = getDriverRatingSummary(db, Number(d.id));
        return {
          ...d,
          operational_funds_balance: opSummary.operational_funds_balance,
          petty_cash_balance: opSummary.operational_funds_balance,
          weekly_operational_budget: opSummary.weekly_operational_budget,
          weekly_spent: opSummary.weekly_spent,
          weekly_pending: opSummary.weekly_pending,
          weekly_topup_total: opSummary.weekly_topup_total,
          weekly_topup_remaining: opSummary.weekly_topup_remaining,
          utilization_percent: opSummary.utilization_percent,
          is_low_balance: opSummary.is_low_balance,
          pending_topup_count: opSummary.pending_topup_count,
          is_standby_blocked: isStandbyBlocked,
          standby_expense_limit: standbyExpenseLimit,
          standby_expense_used: standbyExpenseUsed,
          standby_expense_remaining: Math.max(0, standbyExpenseLimit - standbyExpenseUsed),
          pending_standby_request: pendingStandbyRequest,
          today_duty_hours: dutyInfo.today_duty_hours,
          fatigue_level: dutyInfo.fatigue_level,
          active_since: dutyInfo.active_since,
          average_rating: ratingInfo.average_rating,
          rating_count: ratingInfo.rating_count,
        };
      }
      const pubRating = getDriverRatingSummary(db, Number(d.id));
      // DRV-03: Personal fields hidden from users without access, while operational standby status & purpose stay visible
      return {
        id: d.id,
        user_id: d.user_id,
        full_name: d.full_name,
        licence_class: d.licence_class,
        availability_status: d.availability_status,
        is_standby_blocked: isStandbyBlocked,
        standby_purpose: isStandbyBlocked ? (d.standby_purpose ?? null) : null,
        standby_until: isStandbyBlocked ? (d.standby_until ?? null) : null,
        average_rating: pubRating.average_rating,
        rating_count: pubRating.rating_count,
        is_active: d.is_active,
        department_id: d.department_id,
        department_name: d.department_name,
        licence_number: null,
        contact_number: null,
        licence_expiry: null,
        home_address: null,
        home_lat: null,
        home_lon: null,
      };
    });

    res.json({ drivers: sanitized });
  });

  app.post('/api/drivers', requireAuth, requireRoles(['ADM', 'FM']), (req: Request, res: Response) => {
    const db = getDb();
    const resolvedName = (req.body?.full_name || req.body?.name || '').trim();
    const resolvedLicence = (req.body?.licence_number || req.body?.license_number || `SIM-${Date.now()}`).trim();
    const resolvedExpiry = (req.body?.licence_expiry || req.body?.license_expiry || '2028-12-31').trim();
    const resolvedContact = (req.body?.contact_number || req.body?.phone_number || req.body?.phone || '+62-812-0000-0000').trim();
    const resolvedPhoto = req.body?.photo_url || req.body?.photo || null;
    const licenceClass = req.body?.licence_class || 'A';
    const availabilityStatus = req.body?.availability_status || 'Active';
    const departmentId = req.body?.department_id;
    const homeAddress = req.body?.home_address ? String(req.body.home_address).trim() : null;
    const homeLat = req.body?.home_lat !== undefined && req.body?.home_lat !== null && req.body?.home_lat !== '' ? Number(req.body.home_lat) : null;
    const homeLon = req.body?.home_lon !== undefined && req.body?.home_lon !== null && req.body?.home_lon !== '' ? Number(req.body.home_lon) : null;
    const homeVerified = req.body?.home_verified !== undefined ? (req.body.home_verified ? 1 : 0) : (homeAddress && homeLat != null && homeLon != null ? 1 : 0);

    let resolvedUserId = req.body?.user_id ? Number(req.body.user_id) : null;
    if (!resolvedUserId && resolvedName) {
      const username = `drv_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
      const fallbackDeptId =
        departmentId !== undefined && Number(departmentId) > 0
          ? Number(departmentId)
          : (findDriverGroupId(db) ?? 1);
      const u = db.prepare(
        "INSERT INTO users (nickname, group_username, password_hash, role, department_id, approval_status, is_active) VALUES (?, ?, ?, 'DRV', ?, 'APPROVED', 1)"
      ).run(resolvedName, username, hashPassword('Driver@123'), fallbackDeptId);
      resolvedUserId = Number(u.lastInsertRowid);
    }

    if (!resolvedUserId || !resolvedName) {
      res.status(400).json({ error: 'Driver name is required' });
      return;
    }

    const expDate = new Date(resolvedExpiry);
    if (Number.isNaN(expDate.getTime()) || expDate.getTime() < Date.now()) {
      res.status(400).json({ error: 'Invalid or expired licence_expiry date (DRV-03)' });
      return;
    }

    if (departmentId !== undefined && Number(departmentId) > 0) {
      db.prepare('UPDATE users SET department_id = ? WHERE id = ?').run(Number(departmentId), resolvedUserId);
    }

    const existingProfile = db.prepare('SELECT id FROM driver_profiles WHERE user_id = ?').get(resolvedUserId) as { id: number } | undefined;
    let driverProfileId: number;
    if (existingProfile) {
      db.prepare(
        `UPDATE driver_profiles
         SET full_name = ?, licence_number = ?, licence_class = ?, licence_expiry = ?, contact_number = ?, availability_status = ?,
             photo_url = COALESCE(?, photo_url),
             home_address = COALESCE(?, home_address),
             home_lat = COALESCE(?, home_lat),
             home_lon = COALESCE(?, home_lon),
             home_verified = CASE WHEN ? IS NOT NULL THEN ? ELSE home_verified END,
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(
        resolvedName,
        resolvedLicence,
        licenceClass,
        resolvedExpiry,
        resolvedContact,
        availabilityStatus,
        resolvedPhoto,
        homeAddress,
        homeLat,
        homeLon,
        req.body?.home_verified !== undefined ? 1 : homeAddress ? 1 : null,
        homeVerified,
        existingProfile.id
      );
      driverProfileId = existingProfile.id;
    } else {
      const result = db
        .prepare(
          `INSERT INTO driver_profiles (user_id, full_name, licence_number, licence_class, licence_expiry, contact_number, availability_status, photo_url, home_address, home_lat, home_lon, home_verified)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          resolvedUserId,
          resolvedName,
          resolvedLicence,
          licenceClass,
          resolvedExpiry,
          resolvedContact,
          availabilityStatus,
          resolvedPhoto,
          homeAddress,
          homeLat,
          homeLon,
          homeVerified
        );
      driverProfileId = Number(result.lastInsertRowid);
    }

    const created = db
      .prepare(
        `SELECT dp.*, u.nickname, u.group_username, u.is_active, u.department_id, d.name as department_name
         FROM driver_profiles dp
         JOIN users u ON u.id = dp.user_id
         LEFT JOIN departments d ON d.id = u.department_id
         WHERE dp.id = ?`
      )
      .get(driverProfileId);
    recordAudit(db, req.user, 'DRIVER_PROFILE_CREATED', 'DRIVER_PROFILE', driverProfileId, null, created);
    res.status(201).json({ driver: created });
  });

  app.patch('/api/drivers/:id', requireAuth, requireRoles(['ADM', 'FM']), (req: Request, res: Response) => {
    const db = getDb();
    const driverId = Number(req.params.id);
    const prev = db.prepare('SELECT * FROM driver_profiles WHERE id = ?').get(driverId) as Record<string, unknown> | undefined;
    if (!prev) {
      res.status(404).json({ error: 'Driver profile not found' });
      return;
    }

    const {
      full_name,
      licence_number,
      licence_class,
      licence_expiry,
      contact_number,
      availability_status,
      department_id,
      photo_url,
      home_address,
      home_lat,
      home_lon,
      home_verified,
      sim_type,
      sim_expiry_date,
    } = req.body ?? {};
    if (availability_status !== undefined) {
      if (!['Active', 'On Leave', 'Inactive'].includes(String(availability_status))) {
        res.status(400).json({ error: 'Invalid availability_status. Use Active, On Leave, or submit an Executive Standby / Block request.' });
        return;
      }
      if (String(availability_status) === 'Inactive' && req.user!.role === 'FM') {
        res.status(403).json({
          code: 'HWS_APPROVAL_REQUIRED',
          error: 'Menonaktifkan / memblokir driver untuk Executive Standby wajib melalui persetujuan Head of WS terlebih dahulu.',
        });
        return;
      }
    }
    if (licence_expiry !== undefined) {
      const expDate = new Date(licence_expiry);
      if (Number.isNaN(expDate.getTime())) {
        res.status(400).json({ error: 'Invalid licence_expiry date (DRV-03)' });
        return;
      }
    }

    if (department_id !== undefined && Number(department_id) > 0 && prev.user_id) {
      db.prepare('UPDATE users SET department_id = ? WHERE id = ?').run(Number(department_id), Number(prev.user_id));
    }

    const nextHomeAddress = home_address !== undefined ? (home_address ? String(home_address).trim() : null) : prev.home_address;
    const nextHomeLat =
      home_lat !== undefined
        ? home_lat === null || home_lat === ''
          ? null
          : Number(home_lat)
        : prev.home_lat;
    const nextHomeLon =
      home_lon !== undefined
        ? home_lon === null || home_lon === ''
          ? null
          : Number(home_lon)
        : prev.home_lon;
    const nextHomeVerified =
      home_verified !== undefined
        ? home_verified
          ? 1
          : 0
        : home_address !== undefined && nextHomeLat != null && nextHomeLon != null
        ? 1
        : prev.home_verified ?? 0;

    const nextSimType = sim_type !== undefined ? String(sim_type).trim() || 'SIM A' : (prev.sim_type ?? 'SIM A');
    const nextSimExpiry =
      sim_expiry_date !== undefined
        ? sim_expiry_date
          ? String(sim_expiry_date).trim()
          : null
        : licence_expiry !== undefined
        ? String(licence_expiry).trim()
        : (prev.sim_expiry_date ?? prev.licence_expiry ?? null);
    const nextLicenceExpiry = licence_expiry ?? sim_expiry_date ?? prev.licence_expiry;

    db.prepare(
      `UPDATE driver_profiles
       SET full_name = ?,
           licence_number = ?,
           licence_class = ?,
           licence_expiry = ?,
           sim_type = ?,
           sim_expiry_date = ?,
           contact_number = ?,
           availability_status = ?,
           photo_url = COALESCE(?, photo_url),
           home_address = ?,
           home_lat = ?,
           home_lon = ?,
           home_verified = ?,
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      full_name ?? prev.full_name,
      licence_number ?? prev.licence_number,
      licence_class ?? prev.licence_class,
      nextLicenceExpiry,
      nextSimType,
      nextSimExpiry,
      contact_number ?? prev.contact_number,
      availability_status ?? prev.availability_status,
      photo_url !== undefined ? photo_url : prev.photo_url,
      nextHomeAddress ?? null,
      nextHomeLat ?? null,
      nextHomeLon ?? null,
      nextHomeVerified,
      driverId
    );

    const updated = db
      .prepare(
        `SELECT dp.*, u.nickname, u.group_username, u.is_active, u.department_id, d.name as department_name
         FROM driver_profiles dp
         JOIN users u ON u.id = dp.user_id
         LEFT JOIN departments d ON d.id = u.department_id
         WHERE dp.id = ?`
      )
      .get(driverId);
    recordAudit(db, req.user, 'DRIVER_PROFILE_UPDATED', 'DRIVER_PROFILE', driverId, prev, updated);
    res.json({ driver: updated });
  });

  // Helper: create a Driver Home Base registration/change approval request (requires FM -> Head of WS 2-stage approval)
  const createDriverHomeLocationRequest = (
    db: AppDatabase,
    actor: NonNullable<Request['user']>,
    targetDriverId: number,
    cleanAddr: string,
    numLat: number,
    numLon: number,
    reasonRaw?: string
  ) => {
    const dp = db.prepare('SELECT * FROM driver_profiles WHERE id = ?').get(targetDriverId) as any;
    if (!dp) return null;

    const alreadyVerified = Number(dp.home_verified || 0) === 1 && dp.home_lat != null && dp.home_lon != null;
    const requestType = alreadyVerified ? 'CHANGE' : 'REGISTER';
    const cleanReason = String(reasonRaw || '').trim() || (requestType === 'REGISTER' ? 'Pendaftaran titik rumah awal' : '');

    // Supersede any existing unapproved pending request for the same driver so only 1 active request stays in queue
    db.prepare(
      `UPDATE driver_home_change_requests
       SET overall_status = 'REJECTED',
           fm_notes = COALESCE(fm_notes, 'Digantikan oleh pengajuan titik rumah terbaru'),
           updated_at = datetime('now')
       WHERE driver_profile_id = ? AND overall_status IN ('PENDING_FM', 'PENDING_HWS')`
    ).run(targetDriverId);

    const ins = db
      .prepare(
        `INSERT INTO driver_home_change_requests (
          driver_profile_id, requested_by_user_id, request_type,
          old_home_address, old_home_lat, old_home_lon,
          new_home_address, new_home_lat, new_home_lon,
          reason, fm_status, hws_status, overall_status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', 'PENDING', 'PENDING_FM')`
      )
      .run(
        targetDriverId,
        actor.id,
        requestType,
        dp.home_address ?? null,
        dp.home_lat ?? null,
        dp.home_lon ?? null,
        cleanAddr,
        numLat,
        numLon,
        cleanReason
      );

    const reqId = Number(ins.lastInsertRowid);
    const createdReq = db
      .prepare(
        `SELECT r.*, dp.full_name as driver_name, dp.contact_number as driver_phone
         FROM driver_home_change_requests r
         JOIN driver_profiles dp ON dp.id = r.driver_profile_id
         WHERE r.id = ?`
      )
      .get(reqId) as any;

    notifyRole(db, 'FM', {
      triggerType: 'DRIVER_HOME_REQUEST_PENDING',
      title: requestType === 'CHANGE' ? 'Permintaan Ubah Titik Rumah Driver' : 'Pendaftaran Titik Rumah Driver Baru',
      body: `${dp.full_name} mengajukan titik rumah: ${cleanAddr}${cleanReason ? ` (Alasan: ${cleanReason})` : ''}. Memerlukan persetujuan Tahap 1 Fleet Manager dan Tahap 2 Head of WS.`,
      relatedEntityType: 'DRIVER_HOME_REQUEST',
      relatedEntityId: reqId,
    });

    recordAudit(db, actor, 'DRIVER_HOME_CHANGE_REQUESTED', 'DRIVER_HOME_REQUEST', reqId, null, {
      driver_profile_id: targetDriverId,
      request_type: requestType,
      old_home_address: dp.home_address ?? null,
      new_home_address: cleanAddr,
      new_home_lat: numLat,
      new_home_lon: numLon,
      reason: cleanReason,
    });

    return createdReq;
  };

  // Driver Home Base Registration / Change Request Endpoint (2-Stage FM -> Head of WS approval for drivers; Admin direct override preserved)
  app.patch('/api/driver/home-location', requireAuth, requireRoles(['DRV', 'ADM', 'FM']), blockShuttleDriverFromCompanyCar, (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const { driver_id, home_address, home_lat, home_lon, home_verified, reason } = req.body ?? {};

    let targetDriverId: number | null = null;
    if (user.role === 'ADM' || user.role === 'FM') {
      targetDriverId = driver_id ? Number(driver_id) : (user.driver_profile_id ?? null);
    } else {
      targetDriverId = user.driver_profile_id ?? null;
    }
    if (!targetDriverId) {
      const dp = db.prepare('SELECT id FROM driver_profiles WHERE user_id = ?').get(user.id) as { id: number } | undefined;
      targetDriverId = dp?.id ?? null;
    }
    if (!targetDriverId) {
      res.status(404).json({ error: 'Driver profile not found for this account' });
      return;
    }

    const cleanAddr = String(home_address || '').trim();
    const numLat = Number(home_lat);
    const numLon = Number(home_lon);
    if (!cleanAddr || Number.isNaN(numLat) || Number.isNaN(numLon) || numLat < -90 || numLat > 90 || numLon < -180 || numLon > 180) {
      res.status(400).json({ error: 'Alamat rumah dan koordinat GPS (lat, lon) yang valid wajib diisi.' });
      return;
    }

    const existingDp = db.prepare('SELECT * FROM driver_profiles WHERE id = ?').get(targetDriverId) as any;
    if (!existingDp) {
      res.status(404).json({ error: 'Driver profile not found' });
      return;
    }

    // Drivers CANNOT self-approve or directly overwrite their Home Base — always routed to FM -> Head of WS 2-stage approval
    if (user.role === 'DRV') {
      const alreadyVerified = Number(existingDp.home_verified || 0) === 1 && existingDp.home_lat != null && existingDp.home_lon != null;
      if (alreadyVerified && !String(reason || '').trim()) {
        res.status(400).json({ error: 'Alasan perubahan titik rumah wajib diisi.' });
        return;
      }
      const pendingRequest = createDriverHomeLocationRequest(db, user, targetDriverId, cleanAddr, numLat, numLon, reason);
      const currentDriver = db
        .prepare(
          `SELECT dp.*, u.nickname, u.group_username, u.is_active, u.department_id, d.name as department_name
           FROM driver_profiles dp
           JOIN users u ON u.id = dp.user_id
           LEFT JOIN departments d ON d.id = u.department_id
           WHERE dp.id = ?`
        )
        .get(targetDriverId);
      res.json({
        driver: currentDriver,
        pendingRequest,
        requiresApproval: true,
        message: 'Pengajuan titik rumah terkirim. Menunggu persetujuan Fleet Manager (Tahap 1) & Head of WS (Tahap 2).',
      });
      return;
    }

    // Admin direct override (used for initial fleet administration); FM edits still create HWS-pending request unless Admin overrides
    if (user.role === 'FM') {
      const pendingRequest = createDriverHomeLocationRequest(db, user, targetDriverId, cleanAddr, numLat, numLon, reason || 'Diajukan oleh Fleet Manager');
      if (pendingRequest) {
        const nowIso = new Date().toISOString();
        db.prepare(
          `UPDATE driver_home_change_requests
           SET fm_status = 'APPROVED', fm_user_id = ?, fm_by_name = ?, fm_decided_at = ?, fm_notes = ?, overall_status = 'PENDING_HWS', updated_at = datetime('now')
           WHERE id = ?`
        ).run(user.id, user.nickname, nowIso, 'Disetujui Tahap 1 oleh Fleet Manager', pendingRequest.id);
        notifyRole(db, 'HWS', {
          triggerType: 'DRIVER_HOME_REQUEST_HWS',
          title: 'Persetujuan Akhir Titik Rumah Driver (Tahap 2)',
          body: `Fleet Manager (${user.nickname}) menyetujui titik rumah ${existingDp.full_name}: ${cleanAddr}. Menunggu persetujuan akhir Head of WS.`,
          relatedEntityType: 'DRIVER_HOME_REQUEST',
          relatedEntityId: pendingRequest.id,
        });
      }
      const currentDriver = db
        .prepare(
          `SELECT dp.*, u.nickname, u.group_username, u.is_active, u.department_id, d.name as department_name
           FROM driver_profiles dp
           JOIN users u ON u.id = dp.user_id
           LEFT JOIN departments d ON d.id = u.department_id
           WHERE dp.id = ?`
        )
        .get(targetDriverId);
      res.json({
        driver: currentDriver,
        pendingRequest,
        requiresApproval: true,
        message: 'Disetujui Tahap 1 oleh FM — menunggu persetujuan akhir Head of WS.',
      });
      return;
    }

    const verifiedVal = home_verified !== undefined ? (home_verified ? 1 : 0) : 1;
    db.prepare(
      `UPDATE driver_profiles
       SET home_address = ?, home_lat = ?, home_lon = ?, home_verified = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(cleanAddr, numLat, numLon, verifiedVal, targetDriverId);

    const updated = db
      .prepare(
        `SELECT dp.*, u.nickname, u.group_username, u.is_active, u.department_id, d.name as department_name
         FROM driver_profiles dp
         JOIN users u ON u.id = dp.user_id
         LEFT JOIN departments d ON d.id = u.department_id
         WHERE dp.id = ?`
      )
      .get(targetDriverId);

    recordAudit(db, user, 'DRIVER_HOME_LOCATION_UPDATED', 'DRIVER_PROFILE', targetDriverId, null, {
      home_address: cleanAddr,
      home_lat: numLat,
      home_lon: numLon,
      home_verified: verifiedVal,
    });
    res.json({ driver: updated });
  });

  // List Driver Home Base Registration / Change Requests (DRV sees own; FM, HWS, ADM see all)
  app.get('/api/driver/home-location-requests', requireAuth, requireRoles(['DRV', 'FM', 'HWS', 'ADM']), blockShuttleDriverFromCompanyCar, (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const baseQuery = `
      SELECT r.*,
             dp.full_name as driver_name,
             dp.contact_number as driver_phone,
             dp.home_address as current_home_address,
             dp.home_verified as current_home_verified,
             v.registration_plate as vehicle_plate,
             v.make as vehicle_make,
             v.model as vehicle_model
      FROM driver_home_change_requests r
      JOIN driver_profiles dp ON dp.id = r.driver_profile_id
      LEFT JOIN vehicles v ON v.id = (SELECT id FROM vehicles WHERE default_driver_id = dp.id ORDER BY id LIMIT 1)
    `;
    let rows: any[] = [];
    if (user.role === 'DRV') {
      const dpId =
        user.driver_profile_id ??
        (db.prepare('SELECT id FROM driver_profiles WHERE user_id = ?').get(user.id) as { id: number } | undefined)?.id ??
        0;
      rows = db.prepare(`${baseQuery} WHERE r.driver_profile_id = ? ORDER BY r.id DESC`).all(dpId) as any[];
    } else {
      rows = db
        .prepare(
          `${baseQuery}
           ORDER BY CASE WHEN r.overall_status IN ('PENDING_FM', 'PENDING_HWS') THEN 0 ELSE 1 END, r.id DESC`
        )
        .all() as any[];
    }

    const toRad = (deg: number) => (deg * Math.PI) / 180;
    const calcKmToFactory = (lat: number | null, lon: number | null) => {
      if (lat == null || lon == null || Number.isNaN(Number(lat)) || Number.isNaN(Number(lon))) return null;
      const dLat = toRad(-6.288812 - Number(lat));
      const dLon = toRad(107.134738 - Number(lon));
      const a =
        Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(toRad(Number(lat))) * Math.cos(toRad(-6.288812)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
      return Number((6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))).toFixed(1));
    };

    const enriched = rows.map((r) => ({
      ...r,
      old_distance_to_factory_km: calcKmToFactory(r.old_home_lat, r.old_home_lon),
      new_distance_to_factory_km: calcKmToFactory(r.new_home_lat, r.new_home_lon),
    }));

    res.json({ requests: enriched });
  });

  // Submit a new Driver Home Base Registration or Location Change Request (2-stage FM -> Head of WS approval)
  app.post('/api/driver/home-location-requests', requireAuth, requireRoles(['DRV', 'FM', 'ADM']), blockShuttleDriverFromCompanyCar, (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const { driver_id, home_address, home_lat, home_lon, reason } = req.body ?? {};

    let targetDriverId: number | null = null;
    if (user.role === 'ADM' || user.role === 'FM') {
      targetDriverId = driver_id ? Number(driver_id) : (user.driver_profile_id ?? null);
    } else {
      targetDriverId = user.driver_profile_id ?? null;
    }
    if (!targetDriverId) {
      const dp = db.prepare('SELECT id FROM driver_profiles WHERE user_id = ?').get(user.id) as { id: number } | undefined;
      targetDriverId = dp?.id ?? null;
    }
    if (!targetDriverId) {
      res.status(404).json({ error: 'Driver profile not found' });
      return;
    }

    const cleanAddr = String(home_address || '').trim();
    const numLat = Number(home_lat);
    const numLon = Number(home_lon);
    if (!cleanAddr || Number.isNaN(numLat) || Number.isNaN(numLon) || numLat < -90 || numLat > 90 || numLon < -180 || numLon > 180) {
      res.status(400).json({ error: 'Alamat rumah dan koordinat GPS (lat, lon) yang valid wajib diisi.' });
      return;
    }

    const dp = db.prepare('SELECT * FROM driver_profiles WHERE id = ?').get(targetDriverId) as any;
    if (!dp) {
      res.status(404).json({ error: 'Driver profile not found' });
      return;
    }

    const alreadyVerified = Number(dp.home_verified || 0) === 1 && dp.home_lat != null && dp.home_lon != null;
    if (alreadyVerified && !String(reason || '').trim()) {
      res.status(400).json({ error: 'Alasan perubahan titik rumah wajib diisi.' });
      return;
    }

    const created = createDriverHomeLocationRequest(db, user, targetDriverId, cleanAddr, numLat, numLon, reason);
    res.status(201).json({ request: created });
  });

  // 2-Stage Decision Endpoint: Stage 1 Fleet Manager (FM) -> Stage 2 Head of WS (HWS)
  app.post('/api/driver/home-location-requests/:id/decision', requireAuth, requireRoles(['FM', 'HWS', 'ADM']), (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const reqId = Number(req.params.id);
    const decision = String(req.body?.decision || '').toUpperCase();
    const notes = String(req.body?.notes || '').trim();

    if (!Number.isInteger(reqId) || reqId <= 0) {
      res.status(400).json({ error: 'Invalid home location request ID' });
      return;
    }
    if (decision !== 'APPROVED' && decision !== 'REJECTED') {
      res.status(400).json({ error: 'decision must be APPROVED or REJECTED' });
      return;
    }

    const existing = db
      .prepare(
        `SELECT r.*, dp.user_id as driver_user_id, dp.full_name as driver_name
         FROM driver_home_change_requests r
         JOIN driver_profiles dp ON dp.id = r.driver_profile_id
         WHERE r.id = ?`
      )
      .get(reqId) as any;
    if (!existing) {
      res.status(404).json({ error: 'Home location request not found' });
      return;
    }

    if (existing.overall_status === 'APPROVED' || existing.overall_status === 'REJECTED') {
      res.status(409).json({ error: 'Pengajuan titik rumah ini sudah diputuskan dan terkunci.' });
      return;
    }

    const nowIso = new Date().toISOString();

    // Determine which stage this approver is acting on
    const actingStage: 'FM' | 'HWS' =
      user.role === 'FM'
        ? 'FM'
        : user.role === 'HWS'
        ? 'HWS'
        : existing.fm_status === 'PENDING'
        ? 'FM'
        : 'HWS';

    if (actingStage === 'FM') {
      if (existing.fm_status === 'APPROVED') {
        res.status(409).json({ error: 'Tahap 1 sudah disetujui Fleet Manager dan terkunci. Menunggu persetujuan Head of WS.' });
        return;
      }
      const nextOverall = decision === 'APPROVED' ? 'PENDING_HWS' : 'REJECTED';
      db.prepare(
        `UPDATE driver_home_change_requests
         SET fm_status = ?, fm_user_id = ?, fm_by_name = ?, fm_decided_at = ?, fm_notes = ?,
             overall_status = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(decision, user.id, user.nickname, nowIso, notes || null, nextOverall, reqId);

      if (decision === 'APPROVED') {
        notifyRole(db, 'HWS', {
          triggerType: 'DRIVER_HOME_REQUEST_HWS',
          title: 'Persetujuan Akhir Titik Rumah Driver (Tahap 2)',
          body: `FM (${user.nickname}) menyetujui titik rumah ${existing.driver_name}: ${existing.new_home_address}. Menunggu persetujuan akhir Head of WS.`,
          relatedEntityType: 'DRIVER_HOME_REQUEST',
          relatedEntityId: reqId,
        });
        sendUserNotification(db, {
          userId: Number(existing.driver_user_id),
          triggerType: 'DRIVER_HOME_FM_APPROVED',
          title: 'Titik Rumah Disetujui FM (Tahap 1)',
          body: `Pengajuan titik rumah (${existing.new_home_address}) disetujui oleh Fleet Manager. Menunggu persetujuan akhir Head of WS.`,
          relatedEntityType: 'DRIVER_HOME_REQUEST',
          relatedEntityId: reqId,
        });
      } else {
        sendUserNotification(db, {
          userId: Number(existing.driver_user_id),
          triggerType: 'DRIVER_HOME_REJECTED',
          title: 'Pengajuan Titik Rumah Ditolak',
          body: `Pengajuan titik rumah (${existing.new_home_address}) ditolak oleh Fleet Manager${notes ? `: ${notes}` : ''}.`,
          relatedEntityType: 'DRIVER_HOME_REQUEST',
          relatedEntityId: reqId,
        });
      }
    } else {
      // Stage 2: Head of WS
      if (existing.fm_status !== 'APPROVED') {
        res.status(409).json({ error: 'Menunggu persetujuan Tahap 1 Fleet Manager terlebih dahulu.' });
        return;
      }
      if (existing.hws_status === 'APPROVED') {
        res.status(409).json({ error: 'Tahap 2 sudah disetujui Head of WS dan terkunci.' });
        return;
      }
      const nextOverall = decision === 'APPROVED' ? 'APPROVED' : 'REJECTED';
      db.prepare(
        `UPDATE driver_home_change_requests
         SET hws_status = ?, hws_user_id = ?, hws_by_name = ?, hws_decided_at = ?, hws_notes = ?,
             overall_status = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(decision, user.id, user.nickname, nowIso, notes || null, nextOverall, reqId);

      if (decision === 'APPROVED') {
        db.prepare(
          `UPDATE driver_profiles
           SET home_address = ?, home_lat = ?, home_lon = ?, home_verified = 1, updated_at = datetime('now')
           WHERE id = ?`
        ).run(existing.new_home_address, existing.new_home_lat, existing.new_home_lon, existing.driver_profile_id);

        sendUserNotification(db, {
          userId: Number(existing.driver_user_id),
          triggerType: 'DRIVER_HOME_APPROVED',
          title: 'Titik Rumah (Starting Point) Disetujui & Aktif',
          body: `Titik rumah Anda (${existing.new_home_address}) telah disetujui oleh FM & Head of WS dan kini aktif terkunci.`,
          relatedEntityType: 'DRIVER_HOME_REQUEST',
          relatedEntityId: reqId,
        });
      } else {
        sendUserNotification(db, {
          userId: Number(existing.driver_user_id),
          triggerType: 'DRIVER_HOME_REJECTED',
          title: 'Pengajuan Titik Rumah Ditolak Head of WS',
          body: `Pengajuan titik rumah (${existing.new_home_address}) ditolak oleh Head of WS${notes ? `: ${notes}` : ''}.`,
          relatedEntityType: 'DRIVER_HOME_REQUEST',
          relatedEntityId: reqId,
        });
      }
    }

    const updated = db
      .prepare(
        `SELECT r.*, dp.full_name as driver_name, dp.home_address as current_home_address, dp.home_verified as current_home_verified
         FROM driver_home_change_requests r
         JOIN driver_profiles dp ON dp.id = r.driver_profile_id
         WHERE r.id = ?`
      )
      .get(reqId);

    recordAudit(db, user, 'DRIVER_HOME_REQUEST_DECISION', 'DRIVER_HOME_REQUEST', reqId, {
      fm_status: existing.fm_status,
      hws_status: existing.hws_status,
      overall_status: existing.overall_status,
    }, {
      actingStage,
      decision,
      notes,
      overall_status: (updated as any)?.overall_status,
    });

    const updatedDriver = db
      .prepare('SELECT id, user_id, full_name, home_address, home_lat, home_lon, home_verified FROM driver_profiles WHERE id = ?')
      .get(existing.driver_profile_id);

    res.json({ request: updated, driver: updatedDriver });
  });

  // ============================================================================
  // 4b. EXECUTIVE STANDBY / SPECIAL DRIVER BLOCK (FM Request -> Head of WS Approval)
  //     Automatically blocks BOTH driver and dedicated vehicle together,
  //     and enables flexible Standby Expense claims up to FM-defined limit
  // ============================================================================

  const activateStandbyBlock = (
    db: AppDatabase,
    reqId: number,
    driverProfileId: number,
    purpose: string,
    expenseLimit: number,
    endTime: string | null,
    approver: NonNullable<Request['user']>,
    notes: string | null
  ) => {
    const nowIso = new Date().toISOString();
    db.prepare(
      `UPDATE driver_standby_requests
       SET status = 'ACTIVE', expense_limit = ?, hws_user_id = ?, hws_by_name = ?, hws_decided_at = ?, hws_notes = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(expenseLimit, approver.id, approver.nickname, nowIso, notes, reqId);

    // Automatically block BOTH the driver AND their dedicated vehicle together
    db.prepare(
      `UPDATE driver_profiles
       SET availability_status = 'Inactive',
           is_standby_blocked = 1,
           standby_purpose = ?,
           standby_expense_limit = ?,
           standby_request_id = ?,
           standby_started_at = ?,
           standby_until = ?,
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(purpose, expenseLimit, reqId, nowIso, endTime, driverProfileId);

    db.prepare(
      `UPDATE vehicles
       SET status = 'Standby', standby_reason = ?, updated_at = datetime('now')
       WHERE default_driver_id = ?`
    ).run(purpose, driverProfileId);
  };

  const enrichStandbyRequestRow = (db: AppDatabase, r: any) => {
    const usedRow = db
      .prepare(
        `SELECT COALESCE(SUM(amount), 0) as total,
                SUM(CASE WHEN is_over_limit = 1 THEN 1 ELSE 0 END) as over_cnt
         FROM expenses
         WHERE standby_request_id = ? AND approval_status != 'REJECTED'`
      )
      .get(Number(r.id)) as { total?: number; over_cnt?: number } | undefined;
    const expenseUsed = Number(usedRow?.total || 0);
    const expenseLimit = Number(r.expense_limit || 0);
    return {
      ...r,
      expense_limit: expenseLimit,
      expense_used: expenseUsed,
      expense_remaining: Math.max(0, expenseLimit - expenseUsed),
      over_limit_count: Number(usedRow?.over_cnt || 0),
    };
  };

  app.get('/api/driver/standby-requests', requireAuth, requireRoles(['DRV', 'FM', 'HWS', 'ADM']), blockShuttleDriverFromCompanyCar, (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    let rows: any[] = [];
    const baseSql = `
      SELECT r.*,
             dp.full_name as driver_name,
             dp.user_id as driver_user_id,
             dp.is_standby_blocked as driver_currently_blocked,
             COALESCE(v.registration_plate, dv.registration_plate) as vehicle_plate,
             COALESCE(v.make || ' ' || v.model, dv.make || ' ' || dv.model) as vehicle_label
      FROM driver_standby_requests r
      JOIN driver_profiles dp ON dp.id = r.driver_profile_id
      LEFT JOIN vehicles v ON v.id = r.vehicle_id
      LEFT JOIN vehicles dv ON dv.default_driver_id = dp.id
    `;
    if (user.role === 'DRV') {
      const myDpId =
        user.driver_profile_id ??
        (db.prepare('SELECT id FROM driver_profiles WHERE user_id = ?').get(user.id) as { id: number } | undefined)?.id ??
        -1;
      rows = db.prepare(`${baseSql} WHERE r.driver_profile_id = ? ORDER BY r.id DESC`).all(myDpId) as any[];
    } else {
      rows = db.prepare(`${baseSql} ORDER BY CASE r.status WHEN 'PENDING_HWS' THEN 0 WHEN 'ACTIVE' THEN 1 ELSE 2 END, r.id DESC`).all() as any[];
    }

    // Deduplicate in case a driver has >1 vehicle joined
    const seen = new Set<number>();
    const deduped = rows.filter((r) => {
      const id = Number(r.id);
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });

    res.json({ requests: deduped.map((r) => enrichStandbyRequestRow(db, r)) });
  });

  app.post('/api/driver/standby-requests', requireAuth, requireRoles(['FM', 'HWS', 'ADM']), (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const driverProfileId = Number(req.body?.driver_profile_id || req.body?.driver_id);
    const purpose = String(req.body?.purpose || req.body?.standby_purpose || '').trim();
    const expenseLimit = Number(req.body?.expense_limit ?? 0);
    const startTime = req.body?.start_time ? String(req.body.start_time).trim() : new Date().toISOString();
    const endTime = req.body?.end_time ? String(req.body.end_time).trim() : null;
    const notes = req.body?.notes ? String(req.body.notes).trim() : null;

    if (!driverProfileId || !purpose) {
      res.status(400).json({ error: 'Driver dan keperluan (purpose) Executive Standby wajib diisi.' });
      return;
    }
    if (Number.isNaN(expenseLimit) || expenseLimit < 0) {
      res.status(400).json({ error: 'Limit biaya standby harus berupa angka 0 atau lebih.' });
      return;
    }

    const dp = db
      .prepare('SELECT id, user_id, full_name, is_standby_blocked FROM driver_profiles WHERE id = ?')
      .get(driverProfileId) as { id: number; user_id: number; full_name: string; is_standby_blocked?: number } | undefined;
    if (!dp) {
      res.status(404).json({ error: 'Driver profile not found' });
      return;
    }

    const dedicatedVeh = db
      .prepare('SELECT id, registration_plate, make, model FROM vehicles WHERE default_driver_id = ? ORDER BY id ASC LIMIT 1')
      .get(driverProfileId) as { id: number; registration_plate: string; make: string; model: string } | undefined;

    // Supersede any existing PENDING_HWS standby request for the same driver
    db.prepare(
      `UPDATE driver_standby_requests
       SET status = 'REJECTED', hws_notes = COALESCE(hws_notes, 'Digantikan oleh pengajuan standby baru'), updated_at = datetime('now')
       WHERE driver_profile_id = ? AND status = 'PENDING_HWS'`
    ).run(driverProfileId);

    const ins = db
      .prepare(
        `INSERT INTO driver_standby_requests
          (driver_profile_id, vehicle_id, requested_by_user_id, requested_by_name, purpose, expense_limit, start_time, end_time, notes, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_HWS')`
      )
      .run(driverProfileId, dedicatedVeh?.id ?? null, user.id, user.nickname, purpose, expenseLimit, startTime, endTime, notes);
    const reqId = Number(ins.lastInsertRowid);

    // FM requests require Head of WS approval first; HWS/ADM can activate immediately unless explicit require_approval
    const autoActivate = (user.role === 'HWS' || user.role === 'ADM') && req.body?.auto_approve !== false;
    if (autoActivate) {
      activateStandbyBlock(db, reqId, driverProfileId, purpose, expenseLimit, endTime, user, notes || 'Disetujui langsung');
      sendUserNotification(db, {
        userId: dp.user_id,
        triggerType: 'DRIVER_STANDBY_ACTIVATED',
        title: `Mode Executive Standby Aktif: ${purpose}`,
        body: `Anda & kendaraan ${dedicatedVeh?.registration_plate || ''} dijadwalkan Executive Standby (${purpose}). Limit Dana Operasional fleksibel (tol/parkir/BBM): Rp ${expenseLimit.toLocaleString('id-ID')}.`,
        relatedEntityType: 'DRIVER_STANDBY_REQUEST',
        relatedEntityId: reqId,
      });
    } else {
      notifyRole(db, 'HWS', {
        triggerType: 'DRIVER_STANDBY_PENDING',
        title: `Persetujuan Executive Standby: ${dp.full_name}`,
        body: `${user.nickname} mengajukan blok Executive Standby untuk ${dp.full_name}${dedicatedVeh ? ` (${dedicatedVeh.registration_plate})` : ''} — Keperluan: ${purpose} • Limit biaya: Rp ${expenseLimit.toLocaleString('id-ID')}.`,
        relatedEntityType: 'DRIVER_STANDBY_REQUEST',
        relatedEntityId: reqId,
      });
    }

    const row = db
      .prepare(
        `SELECT r.*, dp.full_name as driver_name, dp.user_id as driver_user_id,
                v.registration_plate as vehicle_plate, (v.make || ' ' || v.model) as vehicle_label
         FROM driver_standby_requests r
         JOIN driver_profiles dp ON dp.id = r.driver_profile_id
         LEFT JOIN vehicles v ON v.id = r.vehicle_id
         WHERE r.id = ?`
      )
      .get(reqId);
    recordAudit(db, user, 'DRIVER_STANDBY_REQUESTED', 'DRIVER_STANDBY_REQUEST', reqId, null, row);
    res.status(201).json({ request: enrichStandbyRequestRow(db, row) });
  });

  app.post('/api/driver/standby-requests/:id/decision', requireAuth, requireRoles(['HWS', 'ADM']), (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const reqId = Number(req.params.id);
    const decision = String(req.body?.decision || '').toUpperCase();
    const notes = req.body?.notes ? String(req.body.notes).trim() : null;

    if (!['APPROVED', 'REJECTED'].includes(decision)) {
      res.status(400).json({ error: 'decision must be APPROVED or REJECTED' });
      return;
    }

    const existing = db
      .prepare(
        `SELECT r.*, dp.full_name as driver_name, dp.user_id as driver_user_id,
                v.registration_plate as vehicle_plate
         FROM driver_standby_requests r
         JOIN driver_profiles dp ON dp.id = r.driver_profile_id
         LEFT JOIN vehicles v ON v.id = r.vehicle_id
         WHERE r.id = ?`
      )
      .get(reqId) as any;
    if (!existing) {
      res.status(404).json({ error: 'Executive Standby request not found' });
      return;
    }
    if (existing.status !== 'PENDING_HWS') {
      res.status(409).json({ error: `Pengajuan Executive Standby ini sudah diproses (${existing.status}) dan terkunci.` });
      return;
    }

    const finalLimit =
      req.body?.expense_limit !== undefined && req.body?.expense_limit !== '' && !Number.isNaN(Number(req.body.expense_limit))
        ? Math.max(0, Number(req.body.expense_limit))
        : Number(existing.expense_limit || 0);

    if (decision === 'APPROVED') {
      activateStandbyBlock(
        db,
        reqId,
        Number(existing.driver_profile_id),
        String(existing.purpose),
        finalLimit,
        existing.end_time || null,
        user,
        notes
      );

      sendUserNotification(db, {
        userId: Number(existing.driver_user_id),
        triggerType: 'DRIVER_STANDBY_ACTIVATED',
        title: `Executive Standby Disetujui: ${existing.purpose}`,
        body: `Head of WS menyetujui Executive Standby Anda${existing.vehicle_plate ? ` (${existing.vehicle_plate})` : ''} untuk ${existing.purpose}. Limit Dana Operasional (tol/parkir/BBM): Rp ${finalLimit.toLocaleString('id-ID')} (tanpa wajib commute Rumah-SEIN-P).`,
        relatedEntityType: 'DRIVER_STANDBY_REQUEST',
        relatedEntityId: reqId,
      });
      if (existing.requested_by_user_id && Number(existing.requested_by_user_id) !== user.id) {
        sendUserNotification(db, {
          userId: Number(existing.requested_by_user_id),
          triggerType: 'DRIVER_STANDBY_APPROVED',
          title: `Executive Standby Disetujui Head of WS`,
          body: `Pengajuan Executive Standby untuk ${existing.driver_name} (${existing.purpose}) telah disetujui. Driver & mobil otomatis diblokir dari pemesanan reguler.`,
          relatedEntityType: 'DRIVER_STANDBY_REQUEST',
          relatedEntityId: reqId,
        });
      }
    } else {
      const nowIso = new Date().toISOString();
      db.prepare(
        `UPDATE driver_standby_requests
         SET status = 'REJECTED', hws_user_id = ?, hws_by_name = ?, hws_decided_at = ?, hws_notes = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(user.id, user.nickname, nowIso, notes, reqId);
      if (existing.requested_by_user_id && Number(existing.requested_by_user_id) !== user.id) {
        sendUserNotification(db, {
          userId: Number(existing.requested_by_user_id),
          triggerType: 'DRIVER_STANDBY_REJECTED',
          title: `Pengajuan Executive Standby Ditolak`,
          body: `Pengajuan Executive Standby untuk ${existing.driver_name} (${existing.purpose}) ditolak oleh Head of WS${notes ? `: ${notes}` : ''}.`,
          relatedEntityType: 'DRIVER_STANDBY_REQUEST',
          relatedEntityId: reqId,
        });
      }
    }

    const updated = db
      .prepare(
        `SELECT r.*, dp.full_name as driver_name, dp.user_id as driver_user_id,
                v.registration_plate as vehicle_plate, (v.make || ' ' || v.model) as vehicle_label
         FROM driver_standby_requests r
         JOIN driver_profiles dp ON dp.id = r.driver_profile_id
         LEFT JOIN vehicles v ON v.id = r.vehicle_id
         WHERE r.id = ?`
      )
      .get(reqId);
    const updatedDriver = db
      .prepare('SELECT id, full_name, availability_status, is_standby_blocked, standby_purpose, standby_expense_limit, standby_request_id FROM driver_profiles WHERE id = ?')
      .get(existing.driver_profile_id);
    const updatedVehicle = existing.vehicle_id
      ? db.prepare('SELECT id, registration_plate, status, standby_reason FROM vehicles WHERE id = ?').get(existing.vehicle_id)
      : null;

    recordAudit(db, user, 'DRIVER_STANDBY_DECISION', 'DRIVER_STANDBY_REQUEST', reqId, existing, updated);
    res.json({ request: enrichStandbyRequestRow(db, updated), driver: updatedDriver, vehicle: updatedVehicle });
  });

  app.patch('/api/driver/standby-requests/:id/limit', requireAuth, requireRoles(['FM', 'HWS', 'ADM']), (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const reqId = Number(req.params.id);
    const nextLimit = Number(req.body?.expense_limit);
    if (Number.isNaN(nextLimit) || nextLimit < 0) {
      res.status(400).json({ error: 'Limit biaya standby harus berupa angka 0 atau lebih.' });
      return;
    }

    const existing = db
      .prepare(
        `SELECT r.*, dp.full_name as driver_name, dp.user_id as driver_user_id
         FROM driver_standby_requests r
         JOIN driver_profiles dp ON dp.id = r.driver_profile_id
         WHERE r.id = ?`
      )
      .get(reqId) as any;
    if (!existing) {
      res.status(404).json({ error: 'Executive Standby request not found' });
      return;
    }
    if (!['PENDING_HWS', 'ACTIVE'].includes(String(existing.status))) {
      res.status(409).json({ error: 'Limit hanya dapat diubah untuk standby yang sedang aktif atau menunggu persetujuan.' });
      return;
    }

    db.prepare("UPDATE driver_standby_requests SET expense_limit = ?, updated_at = datetime('now') WHERE id = ?").run(nextLimit, reqId);
    if (existing.status === 'ACTIVE') {
      db.prepare("UPDATE driver_profiles SET standby_expense_limit = ?, updated_at = datetime('now') WHERE id = ?").run(
        nextLimit,
        existing.driver_profile_id
      );
      sendUserNotification(db, {
        userId: Number(existing.driver_user_id),
        triggerType: 'DRIVER_STANDBY_LIMIT_UPDATED',
        title: 'Limit Biaya Executive Standby Diperbarui',
        body: `Limit biaya standby Anda (${existing.purpose}) disesuaikan oleh ${user.nickname} menjadi Rp ${nextLimit.toLocaleString('id-ID')}.`,
        relatedEntityType: 'DRIVER_STANDBY_REQUEST',
        relatedEntityId: reqId,
      });
    }

    const updated = db
      .prepare(
        `SELECT r.*, dp.full_name as driver_name, dp.user_id as driver_user_id,
                v.registration_plate as vehicle_plate, (v.make || ' ' || v.model) as vehicle_label
         FROM driver_standby_requests r
         JOIN driver_profiles dp ON dp.id = r.driver_profile_id
         LEFT JOIN vehicles v ON v.id = r.vehicle_id
         WHERE r.id = ?`
      )
      .get(reqId);
    recordAudit(db, user, 'DRIVER_STANDBY_LIMIT_UPDATED', 'DRIVER_STANDBY_REQUEST', reqId, { expense_limit: existing.expense_limit }, { expense_limit: nextLimit });
    res.json({ request: enrichStandbyRequestRow(db, updated) });
  });

  app.post('/api/driver/standby-requests/:id/release', requireAuth, requireRoles(['FM', 'HWS', 'ADM']), (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const reqId = Number(req.params.id);

    const existing = db
      .prepare(
        `SELECT r.*, dp.full_name as driver_name, dp.user_id as driver_user_id
         FROM driver_standby_requests r
         JOIN driver_profiles dp ON dp.id = r.driver_profile_id
         WHERE r.id = ?`
      )
      .get(reqId) as any;
    if (!existing) {
      res.status(404).json({ error: 'Executive Standby request not found' });
      return;
    }
    if (existing.status !== 'ACTIVE') {
      res.status(409).json({ error: `Standby tidak sedang aktif (status: ${existing.status}).` });
      return;
    }

    const nowIso = new Date().toISOString();
    db.prepare(
      `UPDATE driver_standby_requests
       SET status = 'RELEASED', released_by_user_id = ?, released_by_name = ?, released_at = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(user.id, user.nickname, nowIso, reqId);

    // Release BOTH driver and dedicated vehicle back to Active / Available together
    db.prepare(
      `UPDATE driver_profiles
       SET availability_status = 'Active',
           is_standby_blocked = 0,
           standby_purpose = NULL,
           standby_expense_limit = 0,
           standby_request_id = NULL,
           standby_started_at = NULL,
           standby_until = NULL,
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(existing.driver_profile_id);

    db.prepare(
      `UPDATE vehicles
       SET status = 'Available', standby_reason = NULL, updated_at = datetime('now')
       WHERE default_driver_id = ? AND status = 'Standby'`
    ).run(existing.driver_profile_id);

    sendUserNotification(db, {
      userId: Number(existing.driver_user_id),
      triggerType: 'DRIVER_STANDBY_RELEASED',
      title: 'Executive Standby Selesai — Kembali Aktif',
      body: `Status Executive Standby (${existing.purpose}) telah diselesaikan oleh ${user.nickname}. Anda dan kendaraan kembali aktif untuk pemesanan operasional.`,
      relatedEntityType: 'DRIVER_STANDBY_REQUEST',
      relatedEntityId: reqId,
    });

    const updated = db
      .prepare(
        `SELECT r.*, dp.full_name as driver_name, dp.user_id as driver_user_id,
                v.registration_plate as vehicle_plate, (v.make || ' ' || v.model) as vehicle_label
         FROM driver_standby_requests r
         JOIN driver_profiles dp ON dp.id = r.driver_profile_id
         LEFT JOIN vehicles v ON v.id = r.vehicle_id
         WHERE r.id = ?`
      )
      .get(reqId);
    const updatedDriver = db
      .prepare('SELECT id, full_name, availability_status, is_standby_blocked, standby_purpose, standby_expense_limit FROM driver_profiles WHERE id = ?')
      .get(existing.driver_profile_id);
    const updatedVehicle = existing.vehicle_id
      ? db.prepare('SELECT id, registration_plate, status, standby_reason FROM vehicles WHERE id = ?').get(existing.vehicle_id)
      : null;

    recordAudit(db, user, 'DRIVER_STANDBY_RELEASED', 'DRIVER_STANDBY_REQUEST', reqId, existing, updated);
    res.json({ request: enrichStandbyRequestRow(db, updated), driver: updatedDriver, vehicle: updatedVehicle });
  });

  // Dedicated Driver Profile Photo Upload Endpoint (Accessible by Driver themselves, FM, or ADM)
  app.post('/api/driver/profile/photo', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const { photo_url, driver_id } = req.body ?? {};

    if (!photo_url || typeof photo_url !== 'string') {
      res.status(400).json({ error: 'Valid photo_url is required' });
      return;
    }

    let targetDriverId: number | null = null;
    if (user.role === 'ADM' || user.role === 'FM') {
      targetDriverId = driver_id ? Number(driver_id) : (user.driver_profile_id ?? null);
    } else if (user.role === 'DRV') {
      targetDriverId = user.driver_profile_id ?? null;
    }

    if (!targetDriverId) {
      // Find driver profile by user id
      const dp = db.prepare('SELECT id FROM driver_profiles WHERE user_id = ?').get(user.id) as { id: number } | undefined;
      targetDriverId = dp ? dp.id : null;
    }

    if (!targetDriverId) {
      res.status(404).json({ error: 'Driver profile not found for this account' });
      return;
    }

    db.prepare("UPDATE driver_profiles SET photo_url = ?, updated_at = datetime('now') WHERE id = ?").run(photo_url, targetDriverId);

    const updated = db.prepare('SELECT * FROM driver_profiles WHERE id = ?').get(targetDriverId);
    recordAudit(db, req.user, 'DRIVER_PHOTO_UPDATED', 'DRIVER_PROFILE', targetDriverId, null, { photo_url });
    res.json({ success: true, driver: updated });
  });

  app.delete('/api/drivers/:id', requireAuth, requireRoles(['ADM']), (req: Request, res: Response) => {
    const db = getDb();
    const driverId = Number(req.params.id);
    const prev = db.prepare('SELECT * FROM driver_profiles WHERE id = ?').get(driverId) as Record<string, unknown> | undefined;
    if (!prev) {
      res.status(404).json({ error: 'Driver profile not found' });
      return;
    }

    const activeTrip = db.prepare(`
      SELECT tr.id FROM assignments a
      JOIN trip_requests tr ON tr.id = a.trip_request_id
      WHERE a.driver_profile_id = ? AND a.is_current = 1 AND tr.status = 'IN_PROGRESS'
    `).get(driverId);
    if (activeTrip) {
      res.status(409).json({ error: 'Cannot delete driver currently on an active in-progress trip' });
      return;
    }

    db.exec('PRAGMA foreign_keys = OFF;');
    try {
      runInTransaction(db, () => {
        db.prepare('UPDATE vehicles SET default_driver_id = NULL WHERE default_driver_id = ?').run(driverId);
        if (prev.user_id) {
          db.prepare("UPDATE users SET is_active = 0, approval_status = 'REJECTED' WHERE id = ?").run(Number(prev.user_id));
        }
        try {
          db.prepare('DELETE FROM driver_profiles WHERE id = ?').run(driverId);
        } catch {
          db.prepare("UPDATE driver_profiles SET availability_status = 'Inactive', updated_at = datetime('now') WHERE id = ?").run(driverId);
        }
        recordAudit(db, req.user, 'DRIVER_DELETED', 'DRIVER_PROFILE', driverId, prev, null);
      });
    } finally {
      db.exec('PRAGMA foreign_keys = ON;');
    }

    res.json({ ok: true, deletedId: driverId });
  });

  // ============================================================================
  // 5. LIVE AVAILABILITY CHECK, TRIP REQUESTS, APPROVALS, BOOKINGS & ASSIGNMENTS
  //    (REQ, BKG, ASN + Revision #1 No Self-Drive + Revision #4 Immediate Block)
  // ============================================================================

  app.get('/api/availability', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    const startTime = String(req.query.start_time || '');
    const endTime = String(req.query.end_time || '');
    const destination = String(req.query.destination || '');
    const excludeTripIdRaw = req.query.exclude_trip_id ? Number(req.query.exclude_trip_id) : undefined;
    const excludeTripId = excludeTripIdRaw && Number.isFinite(excludeTripIdRaw) ? excludeTripIdRaw : undefined;
    if (!startTime || !endTime) {
      res.status(400).json({ error: 'start_time and end_time query parameters are required' });
      return;
    }

    const vehicles = db.prepare('SELECT * FROM vehicles ORDER BY id ASC').all() as Array<{ id: number } & Record<string, unknown>>;
    const drivers = db
      .prepare(
        `SELECT dp.id, dp.user_id, dp.full_name, dp.licence_class, dp.availability_status
         FROM driver_profiles dp
         JOIN users u ON u.id = dp.user_id
         WHERE u.is_active = 1
         ORDER BY dp.id ASC`
      )
      .all() as Array<{ id: number; user_id: number } & Record<string, unknown>>;

    const vehicleAvailability = vehicles.map((v) => {
      const check = checkVehicleConflict(db, v.id, startTime, endTime, undefined, excludeTripId);
      const gg = evaluateGanjilGenap({
        destination,
        startTime,
        endTime,
        registrationPlate: String(v.registration_plate || ''),
        energyType: String(v.energy_type || ''),
        ganjilGenapType: String(v.ganjil_genap_type || 'AUTO'),
      });
      return {
        ...v,
        isAvailable: !check.hasConflict,
        conflictReason: check.reason ?? null,
        ganjil_genap: gg,
      };
    });

    const driverAvailability = drivers.map((d) => {
      const check = checkDriverConflict(db, d.id, startTime, endTime, excludeTripId);
      const duty = computeDriverTodayDutyHours(db, Number(d.user_id), Number(d.id));
      return {
        ...d,
        isAvailable: !check.hasConflict,
        conflictReason: check.reason ?? null,
        today_duty_hours: duty.today_duty_hours,
        fatigue_level: duty.fatigue_level,
      };
    });

    res.json({ vehicles: vehicleAvailability, drivers: driverAvailability });
  });

  app.get('/api/trips', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    try {
      checkTripAlertsAndAutoCancellations(db);
    } catch {}
    const user = req.user!;
    let rows: Array<Record<string, unknown>>;

    const baseSelect = `
      SELECT tr.*,
             u.nickname as requester_name,
             u.group_username as requester_username,
             COALESCE(d.name, 'Group') as department_name,
             v.registration_plate, v.make, v.model, v.car_type, v.energy_type, v.battery_percent, v.seats,
             b.id as booking_id, b.status as booking_status,
             (SELECT b2.cancellation_reason FROM bookings b2 WHERE b2.trip_request_id = tr.id ORDER BY b2.id DESC LIMIT 1) as cancellation_reason,
             (SELECT sn.transferred_trip_id FROM negotiation_requests sn WHERE sn.trip_request_id = tr.id AND sn.status = 'ACCEPTED' AND sn.transferred_trip_id IS NOT NULL ORDER BY sn.id DESC LIMIT 1) as transferred_to_trip_id,
             (SELECT sn.trip_request_id FROM negotiation_requests sn WHERE sn.transferred_trip_id = tr.id AND sn.status = 'ACCEPTED' ORDER BY sn.id DESC LIMIT 1) as transferred_from_trip_id,
             a.id as assignment_id, a.driver_profile_id, a.acknowledged_at,
             dp.user_id as assigned_driver_user_id,
             dp.full_name as assigned_driver_name,
             dp.contact_number as assigned_driver_phone
      FROM trip_requests tr
      JOIN users u ON u.id = tr.requester_id
      LEFT JOIN departments d ON d.id = tr.department_id
      JOIN vehicles v ON v.id = tr.vehicle_id
      LEFT JOIN bookings b ON b.trip_request_id = tr.id AND b.status != 'CANCELLED'
      LEFT JOIN assignments a ON a.trip_request_id = tr.id AND a.is_current = 1
      LEFT JOIN driver_profiles dp ON dp.id = a.driver_profile_id
    `;

    if (isPrivilegedRole(user)) {
      rows = db.prepare(`${baseSelect} ORDER BY tr.id DESC`).all() as Array<Record<string, unknown>>;
    } else if (user.is_department_admin === 1) {
      rows = db
        .prepare(`${baseSelect} WHERE tr.department_id = ? OR tr.requester_id = ? ORDER BY tr.id DESC`)
        .all(user.department_id, user.id) as Array<Record<string, unknown>>;
    } else if (user.role === 'DRV') {
      rows = db
        .prepare(`${baseSelect} WHERE a.driver_profile_id = ? OR tr.preferred_driver_id = ? ORDER BY tr.start_time DESC`)
        .all(user.driver_profile_id ?? -1, user.driver_profile_id ?? -1) as Array<Record<string, unknown>>;
    } else {
      rows = db.prepare(`${baseSelect} WHERE tr.requester_id = ? ORDER BY tr.id DESC`).all(user.id) as Array<Record<string, unknown>>;
    }

    const hwsCountRow = db.prepare("SELECT COUNT(*) as c FROM users WHERE role = 'HWS' AND is_active = 1 AND approval_status = 'APPROVED'").get() as { c: number };
    const hasHwsAccount = (hwsCountRow?.c ?? 0) > 0;
    const nowMs = Date.now();
    const TEN_MINUTES_MS = 10 * 60 * 1000;

    const enriched = rows.map((r) => {
      const decisions = db
        .prepare(
          `SELECT ad.*, u.nickname as decider_name
           FROM approval_decisions ad
           JOIN users u ON u.id = ad.decider_id
           WHERE ad.trip_request_id = ?
           ORDER BY ad.id ASC`
        )
        .all(Number(r.id)) as any[];
      const events = db.prepare('SELECT * FROM trip_events WHERE trip_request_id = ? ORDER BY id ASC').all(Number(r.id));
      const picApproved = decisions.some((d: any) => d.decider_role === 'FM' && d.decision === 'APPROVED');
      const hwsApproved = decisions.some((d: any) => d.decider_role === 'HWS' && d.decision === 'APPROVED');
      const admDelegated = decisions.some((d: any) => d.decider_role === 'ADM' && d.decision === 'APPROVED');

      const startMs = r.start_time ? new Date(String(r.start_time)).getTime() : NaN;
      const trackingUnlocksAt = Number.isFinite(startMs) ? new Date(startMs - TEN_MINUTES_MS).toISOString() : null;
      const hasAssignedDriver = Boolean(r.driver_profile_id || r.assigned_driver_user_id);
      const isWithinTenMinWindow =
        r.status === 'IN_PROGRESS' ||
        (r.status === 'APPROVED' && Number.isFinite(startMs) && startMs - nowMs <= TEN_MINUTES_MS);
      const liveDriverTrackingVisible = hasAssignedDriver && isWithinTenMinWindow;

      let assignedDriverLat: number | null = null;
      let assignedDriverLon: number | null = null;
      let assignedDriverGpsUpdatedAt: string | null = null;

      if (liveDriverTrackingVisible) {
        const latestGps = r.driver_profile_id
          ? (db
              .prepare(
                `SELECT latitude, longitude, server_receipt_time as updated_at
                 FROM location_reports
                 WHERE driver_profile_id = ? AND latitude IS NOT NULL AND longitude IS NOT NULL AND is_flagged_implausible = 0
                 ORDER BY id DESC LIMIT 1`
              )
              .get(Number(r.driver_profile_id)) as { latitude: number; longitude: number; updated_at: string } | undefined)
          : undefined;

        const latestPin = r.assigned_driver_user_id
          ? (db
              .prepare(
                `SELECT latitude, longitude, updated_at
                 FROM user_locations
                 WHERE user_id = ? AND latitude IS NOT NULL AND longitude IS NOT NULL
                 LIMIT 1`
              )
              .get(Number(r.assigned_driver_user_id)) as { latitude: number; longitude: number; updated_at: string } | undefined)
          : undefined;

        const latestVehGps =
          !latestGps && !latestPin && r.vehicle_id
            ? (db
                .prepare(
                  `SELECT latitude, longitude, server_receipt_time as updated_at
                   FROM location_reports
                   WHERE vehicle_id = ? AND latitude IS NOT NULL AND longitude IS NOT NULL AND is_flagged_implausible = 0
                   ORDER BY id DESC LIMIT 1`
                )
                .get(Number(r.vehicle_id)) as { latitude: number; longitude: number; updated_at: string } | undefined)
            : undefined;

        const candidates = [latestGps, latestPin, latestVehGps].filter(Boolean) as Array<{
          latitude: number;
          longitude: number;
          updated_at: string;
        }>;
        if (candidates.length > 0) {
          candidates.sort((a, b) => new Date(b.updated_at || 0).getTime() - new Date(a.updated_at || 0).getTime());
          assignedDriverLat = Number(candidates[0].latitude);
          assignedDriverLon = Number(candidates[0].longitude);
          assignedDriverGpsUpdatedAt = candidates[0].updated_at || null;
        }
      }

      const ratingRow = db
        .prepare('SELECT id, stars, tags_json, comment, car_issue_flagged, created_at FROM trip_ratings WHERE trip_request_id = ? LIMIT 1')
        .get(Number(r.id)) as
        | { id: number; stars: number; tags_json: string; comment: string | null; car_issue_flagged: number; created_at: string }
        | undefined;
      let parsedTags: string[] = [];
      if (ratingRow?.tags_json) {
        try {
          parsedTags = JSON.parse(ratingRow.tags_json);
        } catch {}
      }

      return {
        ...r,
        decisions,
        events,
        stops: getTripStops(db, Number(r.id)),
        user_rating: ratingRow
          ? {
              id: ratingRow.id,
              stars: ratingRow.stars,
              tags: parsedTags,
              comment: ratingRow.comment,
              car_issue_flagged: Number(ratingRow.car_issue_flagged || 0) === 1,
              created_at: ratingRow.created_at,
            }
          : null,
        requires_dual_approval: hasHwsAccount,
        pic_approved: picApproved,
        hws_approved: hwsApproved,
        adm_delegated: admDelegated,
        is_urgent: Number(r.is_urgent || 0) === 1,
        urgent_reason: (r.urgent_reason as string) || null,
        requires_pic_urgent_approval: Number(r.is_urgent || 0) === 1 && !picApproved,
        reservation_type: (r.reservation_type as string) || 'ONE_WAY',
        return_pickup_time: (r.return_pickup_time as string) || null,
        live_driver_tracking_visible: liveDriverTrackingVisible,
        tracking_unlocks_at: trackingUnlocksAt,
        assigned_driver_lat: assignedDriverLat,
        assigned_driver_lon: assignedDriverLon,
        assigned_driver_gps_updated_at: assignedDriverGpsUpdatedAt,
      };
    });

    res.set('Cache-Control', 'no-store');
    res.json({ trips: enriched });
  });

  app.get('/api/trips/:id', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    const tripId = Number(req.params.id);
    const trip = db.prepare('SELECT * FROM trip_requests WHERE id = ?').get(tripId) as
      | { id: number; requester_id: number; department_id: number }
      | undefined;

    if (!trip) {
      res.status(404).json({ error: 'Trip request not found' });
      return;
    }

    const user = req.user!;
    const assigned = db
      .prepare('SELECT id FROM assignments WHERE trip_request_id = ? AND driver_profile_id = ? AND is_current = 1')
      .get(tripId, user.driver_profile_id ?? -1);

    const canAccess =
      isPrivilegedRole(user) ||
      trip.requester_id === user.id ||
      (user.is_department_admin === 1 && trip.department_id === user.department_id) ||
      Boolean(assigned);

    if (!canAccess) {
      recordAudit(db, user, 'PERMISSION_DENIED', 'TRIP_REQUEST', tripId);
      res.status(403).json({ error: 'Forbidden: you do not have access to this trip request (AUTH-05, REQ-08)' });
      return;
    }

    const decisions = db.prepare('SELECT * FROM approval_decisions WHERE trip_request_id = ? ORDER BY id ASC').all(tripId);
    const assignments = db.prepare('SELECT * FROM assignments WHERE trip_request_id = ? ORDER BY id ASC').all(tripId);
    const events = db.prepare('SELECT * FROM trip_events WHERE trip_request_id = ? ORDER BY id ASC').all(tripId);

    res.json({ trip, decisions, assignments, events });
  });

  // Create Trip Request -> Restricted to Department Admins, FM, HWS, and System Admins (Regular Employees are Shuttle Bus Only)
  app.post('/api/trips', requireAuth, requireRoles(['ADM', 'FM', 'HWS'], true), (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const {
      vehicle_id,
      preferred_driver_id,
      purpose,
      origin,
      destination,
      origin_lat,
      origin_lon,
      dest_lat,
      dest_lon,
      start_time,
      end_time,
      passenger_count,
      passenger_nickname,
      passengers,
      notes,
      self_drive,
      is_urgent,
      urgent_reason,
      reservation_type,
      return_pickup_time,
    } = req.body ?? {};

    // Revision #1: Self-drive is strictly prohibited
    if (self_drive === true || self_drive === 'true' || self_drive === 1) {
      res.status(400).json({ error: 'Self-drive is disabled. All company vehicle bookings require an assigned driver.' });
      return;
    }

    if (!purpose || !origin || !destination || !start_time || !end_time) {
      res.status(400).json({ error: 'purpose, origin, destination, start_time, and end_time are mandatory (REQ-02)' });
      return;
    }

    const startMs = new Date(start_time).getTime();
    const endMs = new Date(end_time).getTime();
    if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs <= startMs) {
      res.status(400).json({ error: 'End time must be after start time (REQ-02)' });
      return;
    }

    const rawReservationType = reservation_type ? String(reservation_type).trim().toUpperCase() : 'ONE_WAY';
    const finalReservationType =
      rawReservationType === 'ROUND_TRIP'
        ? 'DROP_AND_PICKUP'
        : rawReservationType === 'STANDARD_TRIP'
        ? 'ONE_WAY'
        : rawReservationType;
    if (!['ONE_WAY', 'DROP_AND_PICKUP', 'FULL_DAY'].includes(finalReservationType)) {
      res.status(400).json({ error: 'reservation_type must be ONE_WAY, DROP_AND_PICKUP (Round Trip), or FULL_DAY' });
      return;
    }

    let finalReturnPickupTime: string | null = null;
    if (finalReservationType === 'DROP_AND_PICKUP') {
      const rpMs = return_pickup_time ? new Date(return_pickup_time).getTime() : NaN;
      if (!return_pickup_time || Number.isNaN(rpMs)) {
        res.status(400).json({ error: 'return_pickup_time is required for Round Trip (Drop & Pick Up) bookings' });
        return;
      }
      if (rpMs <= startMs) {
        res.status(400).json({ error: 'Return pick-up time after event must be after departure time' });
        return;
      }
      if (endMs < rpMs) {
        res.status(400).json({ error: 'Final return time must be at or after the post-event pick-up time' });
        return;
      }
      finalReturnPickupTime = new Date(rpMs).toISOString();
    }

    const modeSummary =
      finalReservationType === 'FULL_DAY'
        ? ' [Full Day]'
        : finalReservationType === 'DROP_AND_PICKUP'
        ? ` [Round Trip • Return Pick-Up: ${new Date(finalReturnPickupTime!).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}]`
        : '';

    const now = Date.now();
    // Allow slight tolerance of 60 seconds for clock skew
    if (startMs < now - 60000) {
      res.status(400).json({ error: 'Departure time cannot be in the past' });
      return;
    }

    const leadTimeMinutes = Math.round((startMs - now) / 60000);
    // Booking rule: bookings must be scheduled at least 2 hours (120 minutes) in advance
    const calculatedIsUrgent = leadTimeMinutes < 120 ? 1 : 0;
    const finalIsUrgent = is_urgent === 1 || is_urgent === true || calculatedIsUrgent === 1 ? 1 : 0;
    const finalUrgentReason = urgent_reason ? String(urgent_reason).trim() : null;

    if (finalIsUrgent === 1 && !finalUrgentReason && user.role === 'EMP' && (!notes || !notes.trim()) && (!purpose || purpose.trim().length < 5)) {
      res.status(400).json({
        error:
          'Company fleet rule requires booking at least 2 hours before departure. Urgent requests departing within 2 hours require an urgent justification and mandatory Fleet Operation PIC approval.',
      });
      return;
    }

    let pax = Number(passenger_count ?? 1);
    let finalPaxNickname = passenger_nickname ? String(passenger_nickname).trim() : null;
    let passengersJson: string | null = null;

    if (Array.isArray(passengers) && passengers.length > 0) {
      const cleanList = passengers
        .map((p: any, idx: number) => ({
          id: idx + 1,
          nickname: String(p?.nickname || p?.name || p || '').trim(),
        }))
        .filter((p: { nickname: string }) => Boolean(p.nickname));

      if (cleanList.length > 0) {
        pax = cleanList.length;
        passengersJson = JSON.stringify(cleanList);
        finalPaxNickname = cleanList.map((p, idx) => `${idx + 1}. ${p.nickname}`).join(', ');
      }
    }

    if (!Number.isInteger(pax) || pax <= 0) {
      res.status(400).json({ error: 'passenger_count must be a positive integer (REQ-02)' });
      return;
    }

    const autoAssignRequested =
      req.body?.auto_assign === true ||
      req.body?.auto_assign === 1 ||
      !vehicle_id ||
      String(vehicle_id).toUpperCase() === 'AUTO';

    try {
      const createdPayload = runInTransaction(db, () => {
        const parsedVehId =
          vehicle_id && String(vehicle_id).toUpperCase() !== 'AUTO' ? Number(vehicle_id) : NaN;
        let resolvedVehicleId: number | null =
          Number.isFinite(parsedVehId) && parsedVehId > 0 ? parsedVehId : null;
        let chosenDriverId: number | null = preferred_driver_id ? Number(preferred_driver_id) : null;

        // If auto_assign is enabled and the client's tentative vehicle just conflicted in a race, fall back to pool auto-pick
        if (resolvedVehicleId && autoAssignRequested) {
          const tentativeCheck = checkVehicleConflict(db, resolvedVehicleId, start_time, end_time);
          if (tentativeCheck.hasConflict) {
            resolvedVehicleId = null;
          }
        }

        if (!resolvedVehicleId) {
          // Item #4: Auto-assign any available conflict-free car/driver so user doesn't have to manually pick a car
          const candidateVehicles = db
            .prepare("SELECT id, seats, default_driver_id FROM vehicles WHERE status = 'Available' ORDER BY seats >= ? DESC, id ASC")
            .all(pax) as Array<{ id: number; seats: number; default_driver_id: number | null }>;

          for (const cand of candidateVehicles) {
            const vc = checkVehicleConflict(db, cand.id, start_time, end_time);
            if (vc.hasConflict) continue;
            const candDriverId = chosenDriverId || cand.default_driver_id;
            if (candDriverId) {
              const dc = checkDriverConflict(db, candDriverId, start_time, end_time);
              if (dc.hasConflict) {
                // Vehicle is free, let Fleet Manager assign another driver if default driver is busy
                resolvedVehicleId = cand.id;
                chosenDriverId = null;
                break;
              }
              resolvedVehicleId = cand.id;
              chosenDriverId = candDriverId;
              break;
            }
            resolvedVehicleId = cand.id;
            break;
          }

          if (!resolvedVehicleId) {
            const err = new Error('All company vehicles are currently booked for this time slot. Open "Set Schedule" to hitchhike or negotiate with the current holder.');
            (err as Error & { status?: number }).status = 409;
            throw err;
          }
        } else {
          const vehCapacityRow = db
            .prepare('SELECT id, registration_plate, seats FROM vehicles WHERE id = ?')
            .get(resolvedVehicleId) as { id: number; registration_plate: string; seats: number } | undefined;
          if (vehCapacityRow) {
            const maxVehSeats = Number(vehCapacityRow.seats || 5);
            if (pax > maxVehSeats) {
              const err = new Error(`Vehicle ${vehCapacityRow.registration_plate} supports at most ${maxVehSeats} passenger(s).`);
              (err as Error & { status?: number }).status = 400;
              throw err;
            }
          }
          const vConflict = checkVehicleConflict(db, resolvedVehicleId, start_time, end_time);
          if (vConflict.hasConflict) {
            const err = new Error(vConflict.reason || 'Vehicle conflict');
            (err as Error & { status?: number }).status = 409;
            throw err;
          }

          if (!chosenDriverId) {
            const veh = db.prepare('SELECT default_driver_id FROM vehicles WHERE id = ?').get(resolvedVehicleId) as
              | { default_driver_id: number | null }
              | undefined;
            if (veh?.default_driver_id) {
              chosenDriverId = veh.default_driver_id;
            }
          }

          if (chosenDriverId) {
            const dConflict = checkDriverConflict(db, chosenDriverId, start_time, end_time);
            if (dConflict.hasConflict) {
              if (autoAssignRequested) {
                // Keep the available car and let Fleet Manager assign an available driver on approval
                chosenDriverId = null;
              } else {
                const err = new Error(dConflict.reason || 'Driver conflict');
                (err as Error & { status?: number }).status = 409;
                throw err;
              }
            }
          }
        }

        const safeCoord = (v: unknown): number | null => {
          const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
          return Number.isFinite(n) && n >= -90 && n <= 180 ? n : null;
        };
        const tripRes = db
          .prepare(
            `INSERT INTO trip_requests (
              requester_id, department_id, vehicle_id, preferred_driver_id, passenger_nickname, passengers_json,
              purpose, origin, destination, origin_lat, origin_lon, dest_lat, dest_lon,
              start_time, end_time, passenger_count, notes, status,
              is_urgent, urgent_reason, reservation_type, return_pickup_time
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_APPROVAL', ?, ?, ?, ?)`
          )
          .run(
            user.id,
            user.department_id,
            resolvedVehicleId,
            chosenDriverId,
            finalPaxNickname,
            passengersJson,
            String(purpose).trim(),
            String(origin).trim(),
            String(destination).trim(),
            safeCoord(origin_lat),
            safeCoord(origin_lon),
            safeCoord(dest_lat),
            safeCoord(dest_lon),
            start_time,
            end_time,
            pax,
            notes ? String(notes).trim() : null,
            finalIsUrgent,
            finalUrgentReason,
            finalReservationType,
            finalReturnPickupTime
          );

        const tripId = Number(tripRes.lastInsertRowid);

        // Revision #4: Immediately create PENDING_APPROVAL booking to block the vehicle schedule right away
        const bookingRes = db
          .prepare(
            `INSERT INTO bookings (trip_request_id, vehicle_id, booked_by, purpose, start_time, end_time, buffer_minutes, status)
             VALUES (?, ?, ?, ?, ?, ?, 15, 'PENDING_APPROVAL')`
          )
          .run(tripId, resolvedVehicleId, user.id, String(purpose).trim(), start_time, end_time);

        const bookingId = Number(bookingRes.lastInsertRowid);

        // Revision #4 & Item #10: If driver is requested/selected at booking time, immediately block that driver's schedule and auto-accept (acknowledged_at = datetime('now'))
        let assignmentId: number | null = null;
        if (chosenDriverId) {
          const asnRes = db
            .prepare(
              `INSERT INTO assignments (trip_request_id, booking_id, vehicle_id, driver_profile_id, assigned_by, reason, effective_start, effective_end, is_current, acknowledged_at)
               VALUES (?, ?, ?, ?, ?, 'Reserved upon trip booking submission (Pending Approval)', ?, ?, 1, datetime('now'))`
            )
            .run(tripId, bookingId, resolvedVehicleId, chosenDriverId, user.id, start_time, end_time);
          assignmentId = Number(asnRes.lastInsertRowid);
        }

        const trip = db.prepare('SELECT * FROM trip_requests WHERE id = ?').get(tripId);
        recordAudit(db, user, 'TRIP_REQUEST_SUBMITTED', 'TRIP_REQUEST', tripId, null, { trip, bookingId, assignmentId });

        return { trip, bookingId, assignmentId, tripId };
      });

      notifyAdmins(db, {
        triggerType: 'TRIP_REQUEST_SUBMITTED',
        title: 'New Vehicle Booking Awaiting Approval',
        body: `${user.nickname} booked a car for "${purpose}"${modeSummary} (${origin} -> ${destination}). Vehicle slot is locked pending your approval.`,
        relatedEntityType: 'TRIP_REQUEST',
        relatedEntityId: createdPayload.tripId,
      });

      sendUserNotification(db, {
        userId: user.id,
        triggerType: 'BOOKING_SUBMITTED',
        title: 'Booking Reserved (Pending Approval)',
        body: `Your booking for "${purpose}"${modeSummary} has locked the vehicle schedule and awaits Admin approval.`,
        relatedEntityType: 'TRIP_REQUEST',
        relatedEntityId: createdPayload.tripId,
      });

      if (finalIsUrgent === 1) {
        notifyRole(db, 'FM', {
          triggerType: 'URGENT_TRIP_NEEDS_APPROVAL',
          title: 'Urgent Car Request (< 2h Advance)',
          body: `${user.nickname} submitted an URGENT request for "${purpose}"${modeSummary} departing at ${start_time} (${leadTimeMinutes} min from now). Fleet Operation PIC authorization is required.`,
          relatedEntityType: 'TRIP_REQUEST',
          relatedEntityId: createdPayload.tripId,
        });
      }

      broadcastTripUpdate(db, createdPayload.tripId, 'TRIP_CREATED');
      res.status(201).json(createdPayload);
    } catch (err) {
      const status = (err as Error & { status?: number }).status || 400;
      res.status(status).json({ error: (err as Error).message });
    }
  });

  // Approve or Reject Trip Request (Dual-Approval Workflow: FM + HWS or Admin Delegation)
  app.post('/api/trips/:id/decision', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const tripId = Number(req.params.id);
    const { decision, reason, vehicle_id, driver_profile_id } = req.body ?? {};

    if (!decision || !['APPROVED', 'REJECTED'].includes(decision)) {
      res.status(400).json({ error: 'decision must be APPROVED or REJECTED' });
      return;
    }

    const trip = db.prepare('SELECT * FROM trip_requests WHERE id = ?').get(tripId) as
      | {
          id: number;
          requester_id: number;
          vehicle_id: number;
          preferred_driver_id: number | null;
          purpose: string;
          origin: string;
          destination: string;
          start_time: string;
          end_time: string;
          reservation_type?: string;
          return_pickup_time?: string | null;
          status: string;
        }
      | undefined;

    if (!trip) {
      res.status(404).json({ error: 'Trip request not found' });
      return;
    }

    // Allow FM (Stage 1) or Admin to confirm or adjust the approved departure/return time;
    // the recorded trip schedule always reflects the approved time.
    const rawApprovedStart = req.body?.approved_start_time ? String(req.body.approved_start_time).trim() : '';
    const rawApprovedEnd = req.body?.approved_end_time ? String(req.body.approved_end_time).trim() : '';
    if (decision === 'APPROVED' && (user.role === 'FM' || user.role === 'ADM') && (rawApprovedStart || rawApprovedEnd)) {
      const nextStart = rawApprovedStart || trip.start_time;
      const nextEnd = rawApprovedEnd || trip.end_time;
      const sMs = new Date(nextStart).getTime();
      const eMs = new Date(nextEnd).getTime();
      if (Number.isNaN(sMs) || Number.isNaN(eMs) || eMs <= sMs) {
        res.status(400).json({ error: 'Approved return time must be after approved departure time.' });
        return;
      }
      trip.start_time = new Date(sMs).toISOString();
      trip.end_time = new Date(eMs).toISOString();
    }

    const modeTag =
      trip.reservation_type === 'FULL_DAY'
        ? ' [Full Day]'
        : trip.reservation_type === 'DROP_AND_PICKUP'
        ? ` [Round Trip${
            trip.return_pickup_time
              ? ` • Return Pick-Up ${new Date(trip.return_pickup_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
              : ''
          }]`
        : '';

    // REQ-10: Prevent a user from approving a request they submitted themselves
    if (trip.requester_id === user.id) {
      recordAudit(db, user, 'SELF_APPROVAL_REFUSED', 'TRIP_REQUEST', tripId, null, { decision });
      res.status(403).json({ error: 'Submitters cannot approve or decide on their own trip request (REQ-10)' });
      return;
    }

    // Dual-Approval Check: Check if an active Head Of WS Part (HWS) account exists in the company
    const hwsCountRow = db.prepare("SELECT COUNT(*) as c FROM users WHERE role = 'HWS' AND is_active = 1 AND approval_status = 'APPROVED'").get() as { c: number };
    const hasHwsAccount = (hwsCountRow?.c ?? 0) > 0;

    const priorApprovals = db
      .prepare("SELECT * FROM approval_decisions WHERE trip_request_id = ? AND decision = 'APPROVED'")
      .all(tripId) as Array<{ id: number; decider_id: number; decider_role: string }>;

    const picApprovedPrior = priorApprovals.some((a) => a.decider_role === 'FM');
    const hwsApprovedPrior = priorApprovals.some((a) => a.decider_role === 'HWS');

    // Once a booking is APPROVED, IN_PROGRESS, COMPLETED, or CANCELLED, Fleet PIC / Head of WS / Admin cannot modify or reject it.
    // Approved bookings can only be cancelled by the requester (pemesan) themselves.
    if (['APPROVED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'].includes(trip.status)) {
      recordAudit(db, user, 'POST_APPROVAL_DECISION_REFUSED', 'TRIP_REQUEST', tripId, { status: trip.status }, { attempted_decision: decision });
      res.status(400).json({
        error: `Booking #${tripId} is already ${trip.status} and locked. Approved bookings cannot be modified or rejected by approvers; only the requester can cancel their booking.`,
      });
      return;
    }

    // Once Fleet PIC has approved Stage 1 (picApprovedPrior === true), the booking CANNOT be rejected or edited by Fleet PIC, Head of WS, or Admin.
    // Only Stage 2 final sign-off (APPROVED) is permitted, and only the requester (pemesan) can cancel the order.
    if (picApprovedPrior && (decision === 'REJECTED' || user.role === 'FM')) {
      recordAudit(db, user, 'POST_PIC_APPROVAL_EDIT_OR_REJECT_REFUSED', 'TRIP_REQUEST', tripId, { status: trip.status, pic_approved: true }, { attempted_decision: decision, role: user.role });
      res.status(400).json({
        error: `Booking #${tripId} is already APPROVED by Fleet PIC and locked. It cannot be rejected or edited; only the requester can cancel their booking.`,
      });
      return;
    }

    // Strict Approval Hierarchy: Head of WS CANNOT approve or reject before Fleet Operation PIC (FM) has reviewed/approved Stage 1
    if (user.role === 'HWS' && !picApprovedPrior) {
      recordAudit(db, user, 'PRE_PIC_HWS_DECISION_REFUSED', 'TRIP_REQUEST', tripId, { status: trip.status, pic_approved: false }, { attempted_decision: decision });
      res.status(400).json({
        error: 'Approval Hierarchy: Fleet Operation PIC must consent first before Head Of WS Part can approve or reject this request.',
      });
      return;
    }

    if (decision === 'REJECTED' && (!reason || !String(reason).trim())) {
      res.status(400).json({ error: 'A rejection reason is mandatory when rejecting a trip request (REQ-05)' });
      return;
    }

    try {
      const outcome = runInTransaction(db, () => {
        if (decision === 'REJECTED') {
          db.prepare(
            `INSERT INTO approval_decisions (trip_request_id, decider_id, decider_role, decision, reason)
             VALUES (?, ?, ?, 'REJECTED', ?)`
          ).run(tripId, user.id, user.role, reason ? String(reason).trim() : 'Rejected');

          db.prepare("UPDATE trip_requests SET status = 'REJECTED', updated_at = datetime('now') WHERE id = ?").run(tripId);
          db.prepare("UPDATE bookings SET status = 'CANCELLED', cancellation_reason = ?, updated_at = datetime('now') WHERE trip_request_id = ?").run(
            `Rejected: ${reason}`,
            tripId
          );
          db.prepare('UPDATE assignments SET is_current = 0 WHERE trip_request_id = ?').run(tripId);

          recordAudit(db, user, 'TRIP_REQUEST_REJECTED', 'TRIP_REQUEST', tripId, { status: trip.status }, { status: 'REJECTED', reason });
          return { status: 'REJECTED', isFinal: true, assignedDriverUserId: null as number | null };
        }

        const tripIsUrgent = Number((trip as any).is_urgent || 0) === 1;

        // APPROVED path: Strict Approval Hierarchy (1. Fleet Operation PIC Consent -> 2. Head Of WS Part Approval)
        if (hasHwsAccount || (tripIsUrgent && !picApprovedPrior)) {
          if (user.role === 'FM') {
            if (picApprovedPrior) {
              const err = new Error('Fleet Operation PIC has already consented to this request. Awaiting Head Of WS Part authorization.');
              (err as Error & { status?: number }).status = 400;
              throw err;
            }
            if (hasHwsAccount && !hwsApprovedPrior) {
              // Stage 1: Consented by Fleet Operation PIC, awaiting Head Of WS Part final approval
              const enforceFixedDriverCar = req.body?.enforce_fixed_driver_car === true;
              let stage1DriverId: number | null = driver_profile_id ? Number(driver_profile_id) : trip.preferred_driver_id;
              let targetVehicleId = vehicle_id ? Number(vehicle_id) : trip.vehicle_id;

              if (enforceFixedDriverCar && stage1DriverId) {
                const fixedVeh = db
                  .prepare('SELECT id FROM vehicles WHERE default_driver_id = ? LIMIT 1')
                  .get(stage1DriverId) as { id: number } | undefined;
                if (fixedVeh?.id) {
                  targetVehicleId = fixedVeh.id;
                }
              }

              const vConflictStage1 = checkVehicleConflict(db, targetVehicleId, trip.start_time, trip.end_time, undefined, tripId);
              if (vConflictStage1.hasConflict) {
                const err = new Error(vConflictStage1.reason || 'Selected vehicle is not available for this time slot');
                (err as Error & { status?: number }).status = 409;
                throw err;
              }

              if (!stage1DriverId) {
                const vehRow = db.prepare('SELECT default_driver_id FROM vehicles WHERE id = ?').get(targetVehicleId) as
                  | { default_driver_id: number | null }
                  | undefined;
                if (vehRow?.default_driver_id) {
                  stage1DriverId = vehRow.default_driver_id;
                }
              }
              if (stage1DriverId) {
                const dConflictStage1 = checkDriverConflict(db, stage1DriverId, trip.start_time, trip.end_time, tripId);
                if (dConflictStage1.hasConflict) {
                  const err = new Error(dConflictStage1.reason || 'Selected driver is not available for this time slot');
                  (err as Error & { status?: number }).status = 409;
                  throw err;
                }
              }

              const baseReason = reason ? String(reason).trim() : 'Consented by Fleet Operation PIC';
              const stage1Reason = tripIsUrgent
                ? `${baseReason} [Urgent Request Approved by Fleet Operation PIC]`.trim()
                : baseReason;
              const decRes = db
                .prepare(
                  `INSERT INTO approval_decisions (trip_request_id, decider_id, decider_role, decision, reason)
                   VALUES (?, ?, 'FM', 'APPROVED', ?)`
                )
                .run(tripId, user.id, stage1Reason);

              db.prepare(
                `UPDATE trip_requests
                 SET vehicle_id = ?,
                     preferred_driver_id = ?,
                     start_time = ?,
                     end_time = ?,
                     updated_at = datetime('now')
                 WHERE id = ?`
              ).run(targetVehicleId, stage1DriverId, trip.start_time, trip.end_time, tripId);

              const existingBkg = db.prepare("SELECT id FROM bookings WHERE trip_request_id = ? AND status != 'CANCELLED'").get(tripId) as
                | { id: number }
                | undefined;
              let stage1BookingId: number;
              if (existingBkg) {
                stage1BookingId = existingBkg.id;
                db.prepare("UPDATE bookings SET vehicle_id = ?, start_time = ?, end_time = ?, updated_at = datetime('now') WHERE id = ?").run(targetVehicleId, trip.start_time, trip.end_time, stage1BookingId);
              } else {
                const bRes = db
                  .prepare(
                    `INSERT INTO bookings (trip_request_id, vehicle_id, booked_by, purpose, start_time, end_time, buffer_minutes, status)
                     VALUES (?, ?, ?, ?, ?, ?, 15, 'PENDING_APPROVAL')`
                  )
                  .run(tripId, targetVehicleId, trip.requester_id, trip.purpose, trip.start_time, trip.end_time);
                stage1BookingId = Number(bRes.lastInsertRowid);
              }

              if (stage1DriverId) {
                db.prepare('UPDATE assignments SET is_current = 0 WHERE trip_request_id = ?').run(tripId);
                db.prepare(
                  `INSERT INTO assignments (trip_request_id, booking_id, vehicle_id, driver_profile_id, assigned_by, reason, effective_start, effective_end, is_current, acknowledged_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, datetime('now'))`
                ).run(tripId, stage1BookingId, targetVehicleId, stage1DriverId, user.id, stage1Reason, trip.start_time, trip.end_time);
              }

              recordAudit(db, user, 'TRIP_STAGE_APPROVED', 'TRIP_REQUEST', tripId, { status: trip.status }, {
                stage: 'AWAITING_HWS',
                is_urgent: tripIsUrgent,
                vehicle_id: targetVehicleId,
                driver_profile_id: stage1DriverId,
              });
              return { status: 'PENDING_APPROVAL', isFinal: false, stage: 'AWAITING_HWS', decisionId: Number(decRes.lastInsertRowid) };
            }
          } else if (user.role === 'HWS') {
            if (hwsApprovedPrior) {
              const err = new Error('Head Of WS Part has already approved this request.');
              (err as Error & { status?: number }).status = 400;
              throw err;
            }
            if (!picApprovedPrior) {
              const err = new Error('Approval Hierarchy: Fleet Operation PIC must consent first before Head Of WS Part can approve.');
              (err as Error & { status?: number }).status = 400;
              throw err;
            }
          }
        }

        // Final Approval reached (FM consented + HWS approved, or Admin delegation, or single-stage when no HWS account)
        const isDelegated = user.role === 'ADM' && ((hasHwsAccount && (!picApprovedPrior || !hwsApprovedPrior)) || (tripIsUrgent && !picApprovedPrior));
        let finalReason = reason ? String(reason).trim() : 'Approved and dispatched';
        if (isDelegated) {
          finalReason = `${finalReason} [Approved & Delegated by Admin${tripIsUrgent ? ' (Urgent Request)' : ''}]`.trim();
        } else if (tripIsUrgent && user.role === 'FM') {
          finalReason = `${finalReason} [Urgent Request Approved by Fleet Operation PIC]`.trim();
        }

        const decRes = db
          .prepare(
            `INSERT INTO approval_decisions (trip_request_id, decider_id, decider_role, decision, reason)
             VALUES (?, ?, ?, 'APPROVED', ?)`
          )
          .run(tripId, user.id, user.role, finalReason);

        // If Fleet PIC already approved in Stage 1 (picApprovedPrior), lock driver & vehicle strictly to Stage 1's assignment (cannot edit after Fleet PIC approval)
        const stage1LockedAsn = picApprovedPrior
          ? (db
              .prepare('SELECT vehicle_id, driver_profile_id FROM assignments WHERE trip_request_id = ? AND is_current = 1 ORDER BY id DESC LIMIT 1')
              .get(tripId) as { vehicle_id: number; driver_profile_id: number } | undefined)
          : undefined;

        const enforceFixedDriverCarFinal = req.body?.enforce_fixed_driver_car === true;
        let targetDriverProfileId = picApprovedPrior
          ? stage1LockedAsn?.driver_profile_id ?? trip.preferred_driver_id
          : driver_profile_id
          ? Number(driver_profile_id)
          : trip.preferred_driver_id;
        let targetVehicleId = picApprovedPrior
          ? stage1LockedAsn?.vehicle_id ?? trip.vehicle_id
          : vehicle_id
          ? Number(vehicle_id)
          : trip.vehicle_id;

        if (!picApprovedPrior && enforceFixedDriverCarFinal && targetDriverProfileId) {
          const fixedVehFinal = db
            .prepare('SELECT id FROM vehicles WHERE default_driver_id = ? LIMIT 1')
            .get(targetDriverProfileId) as { id: number } | undefined;
          if (fixedVehFinal?.id) {
            targetVehicleId = fixedVehFinal.id;
          }
        }

        const vConflict = checkVehicleConflict(db, targetVehicleId, trip.start_time, trip.end_time, undefined, tripId);
        if (vConflict.hasConflict) {
          const err = new Error(vConflict.reason || 'Vehicle conflict');
          (err as Error & { status?: number }).status = 409;
          throw err;
        }

        if (!targetDriverProfileId) {
          const veh = db.prepare('SELECT default_driver_id FROM vehicles WHERE id = ?').get(targetVehicleId) as
            | { default_driver_id: number | null }
            | undefined;
          if (veh?.default_driver_id) {
            targetDriverProfileId = veh.default_driver_id;
          }
        }
        if (targetDriverProfileId) {
          const dConflict = checkDriverConflict(db, targetDriverProfileId, trip.start_time, trip.end_time, tripId);
          if (dConflict.hasConflict) {
            const err = new Error(dConflict.reason || 'Driver conflict');
            (err as Error & { status?: number }).status = 409;
            throw err;
          }
        }

        db.prepare("UPDATE trip_requests SET status = 'APPROVED', vehicle_id = ?, start_time = ?, end_time = ?, updated_at = datetime('now') WHERE id = ?").run(targetVehicleId, trip.start_time, trip.end_time, tripId);

        const existingBooking = db.prepare("SELECT id FROM bookings WHERE trip_request_id = ? AND status != 'CANCELLED'").get(tripId) as { id: number } | undefined;
        let bookingId: number;
        if (existingBooking) {
          bookingId = existingBooking.id;
          db.prepare("UPDATE bookings SET vehicle_id = ?, start_time = ?, end_time = ?, status = 'ACTIVE', updated_at = datetime('now') WHERE id = ?").run(targetVehicleId, trip.start_time, trip.end_time, bookingId);
        } else {
          const bRes = db
            .prepare(
              `INSERT INTO bookings (trip_request_id, vehicle_id, booked_by, purpose, start_time, end_time, buffer_minutes, status)
               VALUES (?, ?, ?, ?, ?, ?, 15, 'ACTIVE')`
            )
            .run(tripId, targetVehicleId, trip.requester_id, trip.purpose, trip.start_time, trip.end_time);
          bookingId = Number(bRes.lastInsertRowid);
        }

        let assignedDriverUserId: number | null = null;
        if (targetDriverProfileId) {
          db.prepare('UPDATE assignments SET is_current = 0 WHERE trip_request_id = ?').run(tripId);
          // Item #10: Auto-accept driver dispatch upon assignment (acknowledged_at = datetime('now'))
          db.prepare(
            `INSERT INTO assignments (trip_request_id, booking_id, vehicle_id, driver_profile_id, assigned_by, reason, effective_start, effective_end, is_current, acknowledged_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, datetime('now'))`
          ).run(
            tripId,
            bookingId,
            targetVehicleId,
            targetDriverProfileId,
            user.id,
            finalReason,
            trip.start_time,
            trip.end_time
          );

          const drvRow = db.prepare('SELECT user_id FROM driver_profiles WHERE id = ?').get(targetDriverProfileId) as { user_id: number } | undefined;
          assignedDriverUserId = drvRow?.user_id ?? null;
        }

        recordAudit(db, user, 'TRIP_REQUEST_APPROVED', 'TRIP_REQUEST', tripId, { status: trip.status }, {
          status: 'APPROVED',
          vehicle_id: targetVehicleId,
          driver_profile_id: targetDriverProfileId,
          is_delegated: isDelegated,
        });

        return { status: 'APPROVED', isFinal: true, assignedDriverUserId, decisionId: Number(decRes.lastInsertRowid), isDelegated };
      });

      // Notification Dispatch (Stage-aware and role-aware)
      if (outcome.status === 'REJECTED') {
        sendUserNotification(db, {
          userId: trip.requester_id,
          triggerType: 'TRIP_REJECTED',
          title: 'Booking Request Rejected',
          body: `Your booking "${trip.purpose}"${modeTag} was rejected. Reason: ${reason}`,
          relatedEntityType: 'TRIP_REQUEST',
          relatedEntityId: tripId,
        });
        notifyAdmins(db, {
          triggerType: 'TRIP_REJECTED',
          title: 'Trip Request Rejected',
          body: `${user.nickname} (${user.role}) rejected Trip #${tripId}${modeTag}. Reason: ${reason}`,
          relatedEntityType: 'TRIP_REQUEST',
          relatedEntityId: tripId,
        });
      } else if (!outcome.isFinal && outcome.stage === 'AWAITING_HWS') {
        // Fleet Operation PIC approved; alert Head Of WS Part
        notifyRole(db, 'HWS', {
          triggerType: 'TRIP_NEEDS_HWS_APPROVAL',
          title: 'Action Required: Head Of WS Part Approval',
          body: `Fleet Operation PIC approved Trip #${tripId} ("${trip.purpose}")${modeTag}. Your Head Of WS Part authorization is required.`,
          relatedEntityType: 'TRIP_REQUEST',
          relatedEntityId: tripId,
        });
        sendUserNotification(db, {
          userId: trip.requester_id,
          triggerType: 'TRIP_STAGE_APPROVED',
          title: 'Booking Approved by Fleet Operation PIC',
          body: `Your booking "${trip.purpose}"${modeTag} was approved by Fleet Operation PIC, awaiting Head Of WS Part review.`,
          relatedEntityType: 'TRIP_REQUEST',
          relatedEntityId: tripId,
        });
      } else if (!outcome.isFinal && outcome.stage === 'AWAITING_FM') {
        // Head Of WS Part approved; alert Fleet Operation PIC (mandatory for urgent trips)
        const isUrgent = Number((trip as any).is_urgent || 0) === 1;
        notifyRole(db, 'FM', {
          triggerType: isUrgent ? 'URGENT_TRIP_NEEDS_PIC_APPROVAL' : 'TRIP_NEEDS_PIC_APPROVAL',
          title: isUrgent ? 'Action Required: Urgent Trip PIC Authorization' : 'Action Required: Fleet Operation PIC Dispatch',
          body: isUrgent
            ? `Head Of WS Part approved Urgent Trip #${tripId} ("${trip.purpose}")${modeTag}. Your mandatory Fleet Operation PIC approval and driver dispatch is required immediately.`
            : `Head Of WS Part approved Trip #${tripId} ("${trip.purpose}")${modeTag}. Please confirm vehicle and driver dispatch.`,
          relatedEntityType: 'TRIP_REQUEST',
          relatedEntityId: tripId,
        });
        sendUserNotification(db, {
          userId: trip.requester_id,
          triggerType: 'TRIP_STAGE_APPROVED',
          title: 'Booking Approved by Head Of WS Part',
          body: `Your booking "${trip.purpose}"${modeTag} was approved by Head Of WS Part, awaiting Fleet Operation PIC dispatch.`,
          relatedEntityType: 'TRIP_REQUEST',
          relatedEntityId: tripId,
        });
      } else if (outcome.status === 'APPROVED') {
        // Final Approval & Dispatch
        sendUserNotification(db, {
          userId: trip.requester_id,
          triggerType: 'TRIP_APPROVED',
          title: 'Booking Approved & Dispatched',
          body: `Your booking "${trip.purpose}"${modeTag} (${trip.origin} -> ${trip.destination}) has been approved and dispatched.`,
          relatedEntityType: 'TRIP_REQUEST',
          relatedEntityId: tripId,
        });

        if (outcome.assignedDriverUserId) {
          const tripDetail = db
            .prepare(
              `SELECT tr.origin, tr.destination, tr.origin_lat, tr.origin_lon, tr.dest_lat, tr.dest_lon,
                      tr.start_time, tr.purpose, tr.passenger_count, tr.passenger_nickname, tr.passengers_json,
                      u.nickname as requester_name
               FROM trip_requests tr
               LEFT JOIN users u ON u.id = tr.requester_id
               WHERE tr.id = ?`
            )
            .get(tripId) as any;

          const calcRoadKm = (lat1: any, lon1: any, lat2: any, lon2: any): number | null => {
            const a1 = Number(lat1), o1 = Number(lon1), a2 = Number(lat2), o2 = Number(lon2);
            if (!Number.isFinite(a1) || !Number.isFinite(o1) || !Number.isFinite(a2) || !Number.isFinite(o2)) return null;
            if (a1 === 0 && o1 === 0) return null;
            if (a2 === 0 && o2 === 0) return null;
            const toRad = (deg: number) => (deg * Math.PI) / 180;
            const dLat = toRad(a2 - a1);
            const dLon = toRad(o2 - o1);
            const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a1)) * Math.cos(toRad(a2)) * Math.sin(dLon / 2) ** 2;
            const km = 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h)) * 1.25;
            return Math.max(0.1, Number(km.toFixed(1)));
          };

          const drvLoc = db
            .prepare('SELECT latitude, longitude FROM user_locations WHERE user_id = ?')
            .get(outcome.assignedDriverUserId) as { latitude: number; longitude: number } | undefined;
          const pickupDistKm = drvLoc ? calcRoadKm(drvLoc.latitude, drvLoc.longitude, tripDetail?.origin_lat, tripDetail?.origin_lon) : null;
          const tripDistKm = calcRoadKm(tripDetail?.origin_lat, tripDetail?.origin_lon, tripDetail?.dest_lat, tripDetail?.dest_lon);

          const startDt = new Date(tripDetail?.start_time || trip.start_time);
          const formattedWib = !Number.isNaN(startDt.getTime())
            ? `${startDt.toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit', hour12: false })} WIB, ${startDt.toLocaleDateString('id-ID', { timeZone: 'Asia/Jakarta', day: '2-digit', month: 'short', year: 'numeric' })}`
            : String(trip.start_time);

          let passengerNames = String(tripDetail?.passenger_nickname || '').trim();
          if (!passengerNames && tripDetail?.passengers_json) {
            try {
              const parsed = JSON.parse(tripDetail.passengers_json);
              if (Array.isArray(parsed) && parsed.length > 0) {
                passengerNames = parsed
                  .map((p: any, idx: number) => `${idx + 1}. ${String(p?.nickname || p?.name || p || '').trim()}`)
                  .filter(Boolean)
                  .join(', ');
              }
            } catch {}
          }
          const reqName = String(tripDetail?.requester_name || 'Employee').trim();
          const paxCount = Number(tripDetail?.passenger_count || 1);
          const paxSummary = passengerNames ? `${passengerNames} (${paxCount} pax)` : `${reqName} (${paxCount} pax)`;

          const pickupLine = `Pickup: ${tripDetail?.origin || trip.origin}${pickupDistKm != null ? ` (~${pickupDistKm} km)` : ''}`;
          const destLine = `Destination: ${tripDetail?.destination || trip.destination}${tripDistKm != null ? ` (~${tripDistKm} km)` : ''}`;
          const timeLine = `Pickup Time: ${formattedWib}`;
          const requesterLine = `Requester: ${reqName}`;
          const passengersLine = `Passengers: ${paxSummary}`;

          sendUserNotification(db, {
            userId: outcome.assignedDriverUserId,
            triggerType: 'DISPATCH_ORDER_ASSIGNED',
            title: 'New Dispatch Order Assigned',
            body: `${pickupLine}\n${destLine}\n${timeLine}\n${requesterLine}\n${passengersLine}`,
            relatedEntityType: 'TRIP_REQUEST',
            relatedEntityId: tripId,
          });
        }

        notifyAdmins(db, {
          triggerType: 'TRIP_APPROVED_AND_DISPATCHED',
          title: 'Trip Request Dispatched',
          body: `Trip #${tripId} ("${trip.purpose}")${modeTag} is fully approved and dispatched.`,
          relatedEntityType: 'TRIP_REQUEST',
          relatedEntityId: tripId,
        });
      }

      const eventType = outcome.status === 'APPROVED' ? 'TRIP_APPROVED' : outcome.status === 'REJECTED' ? 'TRIP_REJECTED' : 'TRIP_STAGE_APPROVED';
      const enrichedTrip = broadcastTripUpdate(db, tripId, eventType, {
        decision: outcome.status,
        stage: (outcome as any).stage,
        isFinal: outcome.isFinal,
        isDelegated: Boolean((outcome as any).isDelegated),
      });

      const decisions = db.prepare('SELECT * FROM approval_decisions WHERE trip_request_id = ? ORDER BY id ASC').all(tripId);
      res.json({
        trip: enrichedTrip || db.prepare('SELECT * FROM trip_requests WHERE id = ?').get(tripId),
        decisions,
        status: outcome.status,
        stage: (outcome as any).stage,
        isFinal: outcome.isFinal,
        isDelegated: Boolean((outcome as any).isDelegated),
      });
    } catch (err) {
      const status = (err as Error & { status?: number }).status || 400;
      res.status(status).json({ error: (err as Error).message });
    }
  });

  // Resubmit a rejected trip request (REQ-05, REQ-06, TC-REQ-02)
  app.post('/api/trips/:id/resubmit', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const tripId = Number(req.params.id);
    const trip = db.prepare('SELECT * FROM trip_requests WHERE id = ?').get(tripId) as
      | {
          id: number;
          requester_id: number;
          vehicle_id: number;
          purpose: string;
          origin: string;
          destination: string;
          start_time: string;
          end_time: string;
          passenger_count: number;
          reservation_type?: string;
          return_pickup_time?: string | null;
          status: string;
        }
      | undefined;

    if (!trip) {
      res.status(404).json({ error: 'Trip request not found' });
      return;
    }
    const isSameDeptAdmin = isDepartmentAdminUser(user) && Number((trip as any).department_id) === Number(user.department_id);
    if (trip.requester_id !== user.id && !isPrivilegedRole(user) && !isSameDeptAdmin) {
      res.status(403).json({ error: 'Only the requester, their Department Admin, or an Admin may resubmit this request' });
      return;
    }
    if (trip.status !== 'REJECTED') {
      res.status(400).json({ error: 'Only REJECTED trip requests can be resubmitted (REQ-07)' });
      return;
    }

    const nextPurpose = req.body?.purpose ? String(req.body.purpose).trim() : trip.purpose;
    const nextStart = req.body?.start_time || trip.start_time;
    const nextEnd = req.body?.end_time || trip.end_time;
    const nextVehicleId = req.body?.vehicle_id ? Number(req.body.vehicle_id) : trip.vehicle_id;
    const rawNextResType = req.body?.reservation_type
      ? String(req.body.reservation_type).trim().toUpperCase()
      : (trip.reservation_type || 'ONE_WAY');
    const nextReservationType =
      rawNextResType === 'ROUND_TRIP'
        ? 'DROP_AND_PICKUP'
        : rawNextResType === 'STANDARD_TRIP'
        ? 'ONE_WAY'
        : rawNextResType;
    if (!['ONE_WAY', 'DROP_AND_PICKUP', 'FULL_DAY'].includes(nextReservationType)) {
      res.status(400).json({ error: 'reservation_type must be ONE_WAY, DROP_AND_PICKUP (Round Trip), or FULL_DAY' });
      return;
    }
    const nextStartMs = new Date(nextStart).getTime();
    const nextEndMs = new Date(nextEnd).getTime();
    if (Number.isNaN(nextStartMs) || Number.isNaN(nextEndMs) || nextEndMs <= nextStartMs) {
      res.status(400).json({ error: 'End time must be after start time (REQ-02)' });
      return;
    }
    let nextReturnPickup: string | null = null;
    if (nextReservationType === 'DROP_AND_PICKUP') {
      const rawReturn = req.body?.return_pickup_time !== undefined ? req.body.return_pickup_time : trip.return_pickup_time;
      const rpMs = rawReturn ? new Date(rawReturn).getTime() : NaN;
      if (!rawReturn || Number.isNaN(rpMs)) {
        res.status(400).json({ error: 'return_pickup_time is required for Round Trip (Drop & Pick Up) bookings' });
        return;
      }
      if (rpMs <= nextStartMs) {
        res.status(400).json({ error: 'Return pick-up time after event must be after departure time' });
        return;
      }
      if (nextEndMs < rpMs) {
        res.status(400).json({ error: 'Final return time must be at or after the post-event pick-up time' });
        return;
      }
      nextReturnPickup = new Date(rpMs).toISOString();
    }

    try {
      const updated = runInTransaction(db, () => {
        const vConflict = checkVehicleConflict(db, nextVehicleId, nextStart, nextEnd, undefined, tripId);
        if (vConflict.hasConflict) {
          const err = new Error(vConflict.reason || 'Vehicle conflict');
          (err as Error & { status?: number }).status = 409;
          throw err;
        }

        db.prepare(
          `UPDATE trip_requests
           SET purpose = ?, vehicle_id = ?, start_time = ?, end_time = ?, reservation_type = ?, return_pickup_time = ?, status = 'PENDING_APPROVAL', updated_at = datetime('now')
           WHERE id = ?`
        ).run(nextPurpose, nextVehicleId, nextStart, nextEnd, nextReservationType, nextReturnPickup, tripId);

        db.prepare(
          `INSERT INTO bookings (trip_request_id, vehicle_id, booked_by, purpose, start_time, end_time, buffer_minutes, status)
           VALUES (?, ?, ?, ?, ?, ?, 15, 'PENDING_APPROVAL')`
        ).run(tripId, nextVehicleId, user.id, nextPurpose, nextStart, nextEnd);

        const row = db.prepare('SELECT * FROM trip_requests WHERE id = ?').get(tripId);
        recordAudit(db, user, 'TRIP_REQUEST_RESUBMITTED', 'TRIP_REQUEST', tripId, trip, row);
        return row;
      });

      broadcastTripUpdate(db, tripId, 'TRIP_RESUBMITTED');
      res.json({ trip: updated });
    } catch (err) {
      const status = (err as Error & { status?: number }).status || 400;
      res.status(status).json({ error: (err as Error).message });
    }
  });

  // Confirm Passenger Boarding / Arrival ("I Am Here / Confirm Boarding") to prevent 20-minute no-show auto-cancel
  app.post('/api/trips/:id/confirm-boarding', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const tripId = Number(req.params.id);
    const trip = db.prepare('SELECT * FROM trip_requests WHERE id = ?').get(tripId) as
      | {
          id: number;
          requester_id: number;
          vehicle_id: number;
          purpose: string;
          status: string;
          passenger_boarded_at?: string | null;
        }
      | undefined;

    if (!trip) {
      res.status(404).json({ error: 'Trip request not found' });
      return;
    }

    const assigned = db
      .prepare('SELECT id, driver_profile_id FROM assignments WHERE trip_request_id = ? AND is_current = 1')
      .get(tripId) as { id: number; driver_profile_id: number } | undefined;

    const isAssignedDriver = Boolean(user.role === 'DRV' && assigned && assigned.driver_profile_id === user.driver_profile_id);
    const isSameDeptAdminBoarding = isDepartmentAdminUser(user) && Number((trip as any).department_id) === Number(user.department_id);
    if (trip.requester_id !== user.id && !isPrivilegedRole(user) && !isAssignedDriver && !isSameDeptAdminBoarding) {
      res.status(403).json({ error: 'Only the passenger who booked the car, their Department Admin, the assigned driver, or an Admin can confirm boarding' });
      return;
    }

    if (!['APPROVED', 'IN_PROGRESS'].includes(trip.status)) {
      res.status(400).json({ error: 'Boarding can only be confirmed for APPROVED or IN_PROGRESS bookings' });
      return;
    }

    const boardedAt = new Date().toISOString();
    db.prepare("UPDATE trip_requests SET passenger_boarded_at = COALESCE(passenger_boarded_at, ?), updated_at = datetime('now') WHERE id = ?").run(
      boardedAt,
      tripId
    );

    if (assigned) {
      const drvUser = db.prepare('SELECT user_id FROM driver_profiles WHERE id = ?').get(assigned.driver_profile_id) as { user_id: number } | undefined;
      if (drvUser?.user_id && drvUser.user_id !== user.id) {
        sendUserNotification(db, {
          userId: drvUser.user_id,
          triggerType: 'PASSENGER_CONFIRMED_BOARDING',
          title: 'Passenger Ready at Vehicle',
          body: `${user.nickname} confirmed boarding for "${trip.purpose}". You may proceed to Start Trip.`,
          relatedEntityType: 'TRIP_REQUEST',
          relatedEntityId: tripId,
        });
      }
    }

    recordAudit(db, user, 'PASSENGER_BOARDING_CONFIRMED', 'TRIP_REQUEST', tripId, null, { passenger_boarded_at: boardedAt });
    const enriched = broadcastTripUpdate(db, tripId, 'TRIP_UPDATED', { passenger_boarded_at: boardedAt });
    res.json({ ok: true, passenger_boarded_at: boardedAt, trip: enriched });
  });

  // Cancel a trip request (Requester or same-department Department Admin can cancel PENDING_APPROVAL and APPROVED bookings)
  const handleCancelTripRequest = (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const rawId = req.params.id ?? req.body?.trip_id ?? req.body?.id ?? req.query?.trip_id;
    const tripId = Number(rawId);
    if (!tripId || !Number.isFinite(tripId)) {
      res.status(400).json({ error: 'Valid trip ID is required to cancel a trip' });
      return;
    }
    const cancellationReason = req.body?.reason || req.body?.cancellation_reason
      ? String(req.body.reason || req.body.cancellation_reason).trim()
      : 'Cancelled by passenger (schedule/plan changed)';

    const trip = db.prepare('SELECT * FROM trip_requests WHERE id = ?').get(tripId) as
      | {
          id: number;
          requester_id: number;
          department_id: number;
          vehicle_id: number;
          purpose: string;
          origin: string;
          destination: string;
          start_time: string;
          status: string;
        }
      | undefined;

    if (!trip) {
      res.status(404).json({ error: 'Trip request not found' });
      return;
    }

    const isSameDeptAdminCancel = isDepartmentAdminUser(user) && Number(trip.department_id) === Number(user.department_id);
    if (trip.requester_id !== user.id && !isSameDeptAdminCancel) {
      recordAudit(db, user, 'UNAUTHORIZED_TRIP_CANCEL_REFUSED', 'TRIP_REQUEST', tripId, { status: trip.status }, { attempted_by: user.id, role: user.role });
      res.status(403).json({ error: 'Only the requester (pemesan) or their Department Admin can cancel this booking.' });
      return;
    }

    if (!['PENDING_APPROVAL', 'APPROVED'].includes(trip.status)) {
      res.status(400).json({ error: `Cannot cancel a trip in ${trip.status} status. Only PENDING_APPROVAL or APPROVED bookings can be cancelled.` });
      return;
    }

    const activeAssignment = db
      .prepare(
        `SELECT a.id, a.driver_profile_id, dp.user_id as driver_user_id, v.registration_plate
         FROM trip_requests tr
         LEFT JOIN vehicles v ON v.id = tr.vehicle_id
         LEFT JOIN assignments a ON a.trip_request_id = tr.id AND a.is_current = 1
         LEFT JOIN driver_profiles dp ON dp.id = a.driver_profile_id
         WHERE tr.id = ?`
      )
      .get(tripId) as { id: number | null; driver_profile_id: number | null; driver_user_id: number | null; registration_plate: string | null } | undefined;

    runInTransaction(db, () => {
      db.prepare("UPDATE trip_requests SET status = 'CANCELLED', notes = COALESCE(notes || ' | ', '') || ?, updated_at = datetime('now') WHERE id = ?").run(
        `[Cancelled: ${cancellationReason}]`,
        tripId
      );
      db.prepare(
        "UPDATE bookings SET status = 'CANCELLED', cancellation_reason = ?, updated_at = datetime('now') WHERE trip_request_id = ?"
      ).run(cancellationReason, tripId);
      db.prepare('UPDATE assignments SET is_current = 0 WHERE trip_request_id = ?').run(tripId);

      recordAudit(db, user, 'TRIP_REQUEST_CANCELLED', 'TRIP_REQUEST', tripId, { status: trip.status }, {
        status: 'CANCELLED',
        cancellation_reason: cancellationReason,
      });
    });

    if (activeAssignment?.driver_user_id) {
      const cDt = new Date(trip.start_time);
      const formattedCancelWib = !Number.isNaN(cDt.getTime())
        ? `${cDt.toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit', hour12: false })} WIB, ${cDt.toLocaleDateString('id-ID', { timeZone: 'Asia/Jakarta', day: '2-digit', month: 'short', year: 'numeric' })}`
        : String(trip.start_time);
      sendUserNotification(db, {
        userId: activeAssignment.driver_user_id,
        triggerType: 'DISPATCH_CANCELLED_BY_PASSENGER',
        title: 'Booking Cancelled by Passenger',
        body: `Pickup Time: ${formattedCancelWib}\nRequester: ${user.nickname}\nVehicle: ${activeAssignment.registration_plate || 'Fleet Car'}\nReason: ${cancellationReason}`,
        relatedEntityType: 'TRIP_REQUEST',
        relatedEntityId: tripId,
      });
    }

    notifyAdmins(db, {
      triggerType: 'TRIP_CANCELLED_BY_REQUESTER',
      title: 'Approved/Pending Booking Cancelled',
      body: `${user.nickname} cancelled Trip #${tripId} ("${trip.purpose}"). Vehicle and driver slot have been released.`,
      relatedEntityType: 'TRIP_REQUEST',
      relatedEntityId: tripId,
    });

    const enriched = broadcastTripUpdate(db, tripId, 'TRIP_UPDATED', { status: 'CANCELLED', cancellation_reason: cancellationReason });
    res.json({ ok: true, status: 'CANCELLED', trip: enriched });
  };

  app.post('/api/trips/:id/cancel', requireAuth, handleCancelTripRequest);
  app.patch('/api/trips/:id/cancel', requireAuth, handleCancelTripRequest);
  app.put('/api/trips/:id/cancel', requireAuth, handleCancelTripRequest);
  app.delete('/api/trips/:id/cancel', requireAuth, handleCancelTripRequest);
  app.delete('/api/trips/:id', requireAuth, handleCancelTripRequest);
  app.post('/api/trips/cancel', requireAuth, handleCancelTripRequest);
  app.post('/api/bookings/:id/cancel', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    const bookingId = Number(req.params.id);
    const bkg = db.prepare('SELECT id, trip_request_id FROM bookings WHERE id = ?').get(bookingId) as
      | { id: number; trip_request_id: number | null }
      | undefined;
    if (bkg?.trip_request_id) {
      req.params.id = String(bkg.trip_request_id);
      handleCancelTripRequest(req, res);
      return;
    }
    res.status(404).json({ error: 'Booking not found' });
  });

  // Protect approval_decisions against any attempt to edit or delete via API (REQ-06, TC-REQ-02)
  app.all('/api/approval-decisions/:id', requireAuth, (req: Request, res: Response) => {
    recordAudit(getDb(), req.user, 'IMMUTABLE_DECISION_EDIT_REFUSED', 'APPROVAL_DECISION', String(req.params.id));
    res.status(405).json({ error: 'Approval decisions are immutable and can never be modified or deleted (REQ-06)' });
  });

  // Item #5: Google Calendar-style Schedule Endpoint (24 Hours: 00:00 to 24:00)
  // - Employees, Admins, FM, HWS see all active bookings across all cars (Group, PIC, Passengers, Destination, Duration)
  // - Drivers (DRV) see only their own assigned schedule
  // - Completed, Cancelled, and Rejected bookings are automatically excluded (removed from schedule)
  app.get('/api/schedule/calendar', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const canViewAllSchedules = user.role !== 'DRV';
    const includeOdoPhotos = isPrivilegedRole(user) || user.role === 'DRV';

    const baseSelect = `
      SELECT tr.id, tr.requester_id, tr.department_id, tr.vehicle_id, tr.preferred_driver_id,
             tr.passenger_nickname, tr.passengers_json, tr.purpose, tr.origin, tr.destination,
             tr.start_time, tr.end_time, tr.passenger_count, tr.status, tr.reservation_type, tr.return_pickup_time,
             tr.start_odometer, tr.end_odometer, tr.distance_km,
             tr.start_odometer_time, tr.end_odometer_time,
             tr.actual_start_time, tr.actual_end_time, tr.parking_return_note,
             ${includeOdoPhotos ? 'tr.start_odometer_photo_url, tr.end_odometer_photo_url,' : 'NULL as start_odometer_photo_url, NULL as end_odometer_photo_url,'}
             u.nickname as requester_name,
             u.group_username as requester_username,
             u.contact_number as requester_contact,
             COALESCE(dp.contact_number, def_dp.contact_number) as assigned_driver_phone,
             COALESCE(d.name, 'Group') as department_name,
             v.registration_plate, v.make, v.model, v.car_type, v.energy_type, v.seats,
             b.id as booking_id, b.status as booking_status, b.cancellation_reason,
             (SELECT sn.transferred_trip_id FROM negotiation_requests sn WHERE sn.trip_request_id = tr.id AND sn.status = 'ACCEPTED' AND sn.transferred_trip_id IS NOT NULL ORDER BY sn.id DESC LIMIT 1) as transferred_to_trip_id,
             (SELECT sn.trip_request_id FROM negotiation_requests sn WHERE sn.transferred_trip_id = tr.id AND sn.status = 'ACCEPTED' ORDER BY sn.id DESC LIMIT 1) as transferred_from_trip_id,
             a.id as assignment_id, a.driver_profile_id,
             COALESCE(dp.full_name, def_dp.full_name, 'Pool Driver') as assigned_driver_name
      FROM trip_requests tr
      JOIN users u ON u.id = tr.requester_id
      LEFT JOIN departments d ON d.id = tr.department_id
      JOIN vehicles v ON v.id = tr.vehicle_id
      LEFT JOIN bookings b ON b.id = (SELECT b2.id FROM bookings b2 WHERE b2.trip_request_id = tr.id ORDER BY b2.id DESC LIMIT 1)
      LEFT JOIN assignments a ON a.id = (SELECT a2.id FROM assignments a2 WHERE a2.trip_request_id = tr.id ORDER BY a2.is_current DESC, a2.id DESC LIMIT 1)
      LEFT JOIN driver_profiles dp ON dp.id = a.driver_profile_id
      LEFT JOIN driver_profiles def_dp ON def_dp.id = v.default_driver_id
      WHERE (tr.commute_type IS NULL OR tr.commute_type = '')
    `;

    const tripRows =
      user.role === 'DRV'
        ? db
            .prepare(`${baseSelect} AND (a.driver_profile_id = ? OR tr.preferred_driver_id = ? OR v.default_driver_id = ?) ORDER BY tr.start_time ASC`)
            .all(user.driver_profile_id ?? -1, user.driver_profile_id ?? -1, user.driver_profile_id ?? -1)
        : db.prepare(`${baseSelect} ORDER BY tr.start_time ASC`).all();

    // Also include standalone bookings (created directly via /api/bookings without a trip_request_id), including history for audit
    const standaloneQuery = `
      SELECT (-100000 - b.id) as id, b.booked_by as requester_id, u.department_id as department_id,
             b.vehicle_id, v.default_driver_id as preferred_driver_id,
             u.nickname as passenger_nickname, NULL as passengers_json, b.purpose,
             '' as origin, b.purpose as destination,
             b.start_time, b.end_time, 1 as passenger_count,
             CASE WHEN b.status = 'ACTIVE' THEN 'APPROVED' ELSE b.status END as status,
             'ONE_WAY' as reservation_type, NULL as return_pickup_time,
             NULL as start_odometer, NULL as end_odometer, NULL as distance_km,
             NULL as start_odometer_time, NULL as end_odometer_time,
             NULL as actual_start_time, NULL as actual_end_time, NULL as parking_return_note,
             NULL as start_odometer_photo_url, NULL as end_odometer_photo_url,
             u.nickname as requester_name, u.group_username as requester_username, u.contact_number as requester_contact,
             def_dp.contact_number as assigned_driver_phone,
             COALESCE(d.name, 'Operations') as department_name,
             v.registration_plate, v.make, v.model, v.car_type, v.energy_type, v.seats,
             b.id as booking_id, b.status as booking_status, b.cancellation_reason,
             NULL as transferred_to_trip_id, NULL as transferred_from_trip_id,
             NULL as assignment_id, v.default_driver_id as driver_profile_id,
             COALESCE(def_dp.full_name, 'Pool Driver') as assigned_driver_name
      FROM bookings b
      JOIN users u ON u.id = b.booked_by
      LEFT JOIN departments d ON d.id = u.department_id
      JOIN vehicles v ON v.id = b.vehicle_id
      LEFT JOIN driver_profiles def_dp ON def_dp.id = v.default_driver_id
      WHERE b.trip_request_id IS NULL
        AND b.status IN ('PENDING_APPROVAL', 'ACTIVE', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED')
    `;
    const standaloneRows =
      user.role === 'DRV'
        ? db.prepare(`${standaloneQuery} AND v.default_driver_id = ? ORDER BY b.start_time ASC`).all(user.driver_profile_id ?? -1)
        : db.prepare(`${standaloneQuery} ORDER BY b.start_time ASC`).all();

    const rows = [
      ...(tripRows as any[]).map((r) => ({ ...r, stops: getTripStops(db, Number(r.id)) })),
      ...standaloneRows,
    ].sort((a: any, b: any) => String(a.start_time || '').localeCompare(String(b.start_time || '')));

    res.set('Cache-Control', 'no-store');
    res.json({ scheduleTrips: rows, trips: rows, can_view_all_schedules: canViewAllSchedules });
  });

  // Schedule & Trip Audit History: Review past completed (and cancelled/rejected) bookings & full trip information
  app.get('/api/schedule/audit', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const statusFilter = String(req.query.status || 'ALL').trim().toUpperCase();
    const dateFilter = String(req.query.date || '').trim();
    const qFilter = String(req.query.q || '').trim().toLowerCase();

    const baseSelect = `
      SELECT tr.id, tr.requester_id, tr.department_id, tr.vehicle_id, tr.preferred_driver_id,
             tr.passenger_nickname, tr.passengers_json, tr.purpose, tr.origin, tr.destination,
             tr.start_time, tr.end_time, tr.passenger_count, tr.status,
             tr.start_odometer, tr.end_odometer, tr.distance_km,
             tr.start_odometer_photo_url, tr.end_odometer_photo_url,
             tr.start_odometer_time, tr.end_odometer_time,
             tr.actual_start_time, tr.actual_end_time, tr.parking_return_note,
             tr.reservation_type, tr.return_pickup_time, tr.created_at, tr.updated_at,
             u.nickname as requester_name,
             u.group_username as requester_username,
             u.contact_number as requester_contact,
             COALESCE(d.name, 'Group') as department_name,
             v.registration_plate, v.make, v.model, v.car_type, v.energy_type, v.seats,
             (SELECT b.status FROM bookings b WHERE b.trip_request_id = tr.id ORDER BY b.id DESC LIMIT 1) as booking_status,
             (SELECT b.cancellation_reason FROM bookings b WHERE b.trip_request_id = tr.id ORDER BY b.id DESC LIMIT 1) as cancellation_reason,
             (SELECT sn.transferred_trip_id FROM negotiation_requests sn WHERE sn.trip_request_id = tr.id AND sn.status = 'ACCEPTED' AND sn.transferred_trip_id IS NOT NULL ORDER BY sn.id DESC LIMIT 1) as transferred_to_trip_id,
             (SELECT sn.trip_request_id FROM negotiation_requests sn WHERE sn.transferred_trip_id = tr.id AND sn.status = 'ACCEPTED' ORDER BY sn.id DESC LIMIT 1) as transferred_from_trip_id,
             COALESCE(
               (SELECT dp.full_name FROM assignments a JOIN driver_profiles dp ON dp.id = a.driver_profile_id WHERE a.trip_request_id = tr.id ORDER BY a.is_current DESC, a.id DESC LIMIT 1),
               def_dp.full_name,
               'Pool Driver'
             ) as assigned_driver_name,
             COALESCE(
               (SELECT dp.contact_number FROM assignments a JOIN driver_profiles dp ON dp.id = a.driver_profile_id WHERE a.trip_request_id = tr.id ORDER BY a.is_current DESC, a.id DESC LIMIT 1),
               def_dp.contact_number
             ) as assigned_driver_phone
      FROM trip_requests tr
      JOIN users u ON u.id = tr.requester_id
      LEFT JOIN departments d ON d.id = tr.department_id
      JOIN vehicles v ON v.id = tr.vehicle_id
      LEFT JOIN driver_profiles def_dp ON def_dp.id = v.default_driver_id
    `;

    const whereClauses: string[] = [];
    const params: any[] = [];

    if (statusFilter === 'COMPLETED' || statusFilter === 'CANCELLED' || statusFilter === 'REJECTED') {
      whereClauses.push('tr.status = ?');
      params.push(statusFilter);
    } else if (statusFilter === 'PAST') {
      whereClauses.push("tr.status IN ('COMPLETED', 'CANCELLED', 'REJECTED')");
    }

    if (!isPrivilegedRole(user)) {
      if (user.role === 'DRV') {
        whereClauses.push('(EXISTS (SELECT 1 FROM assignments a WHERE a.trip_request_id = tr.id AND a.driver_profile_id = ?) OR tr.preferred_driver_id = ? OR v.default_driver_id = ?)');
        params.push(user.driver_profile_id ?? -1, user.driver_profile_id ?? -1, user.driver_profile_id ?? -1);
      } else {
        whereClauses.push('tr.requester_id = ?');
        params.push(user.id);
      }
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const rows = db.prepare(`${baseSelect} ${whereSql} ORDER BY tr.start_time DESC, tr.id DESC LIMIT 300`).all(...params) as any[];

    const decisionsStmt = db.prepare(
      `SELECT ad.id, ad.decider_role, ad.decision, ad.reason, ad.created_at, u.nickname as decider_name
       FROM approval_decisions ad
       JOIN users u ON u.id = ad.decider_id
       WHERE ad.trip_request_id = ?
       ORDER BY ad.id ASC`
    );

    const enriched = rows
      .filter((row) => {
        if (dateFilter) {
          const s = new Date(row.start_time);
          const localDate = !Number.isNaN(s.getTime())
            ? `${s.getFullYear()}-${String(s.getMonth() + 1).padStart(2, '0')}-${String(s.getDate()).padStart(2, '0')}`
            : '';
          if (localDate !== dateFilter && !String(row.start_time || '').startsWith(dateFilter)) {
            return false;
          }
        }
        if (qFilter) {
          const hay = [
            row.id,
            row.requester_name,
            row.department_name,
            row.registration_plate,
            row.make,
            row.model,
            row.assigned_driver_name,
            row.origin,
            row.destination,
            row.purpose,
            row.passenger_nickname,
            row.status,
          ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();
          if (!hay.includes(qFilter)) return false;
        }
        return true;
      })
      .map((row) => ({
        ...row,
        decisions: decisionsStmt.all(row.id),
        stops: getTripStops(db, Number(row.id)),
      }));

    res.set('Cache-Control', 'no-store');
    res.json({ records: enriched, total: enriched.length });
  });

  // Item #5: Negotiate with current booking holder to Hitchhike (Join Ride if same destination) or Request Cancellation
  const handleNegotiateTripRequest = (req: Request, res: Response, rawTripId?: number) => {
    const db = getDb();
    const user = req.user!;
    if (!canBookCompanyCar(user)) {
      recordAudit(db, user, 'PERMISSION_DENIED', 'NEGOTIATION', String(rawTripId ?? 0), null, null, {
        reason: 'Regular employee restricted to Shuttle Bus Only',
      });
      res.status(403).json({
        error:
          'Company Operational Car booking and hitchhiking are restricted to Department Admins, Fleet Managers, Head of WS, and System Admins. Please contact your Department Admin or use Shuttle Bus.',
      });
      return;
    }
    let tripId = Number(rawTripId ?? req.params.id ?? req.body?.trip_id ?? 0);
    const { action_type, passenger_nickname, message, origin, destination, purpose } = req.body ?? {};
    const actionNorm = String(action_type || 'HITCHHIKE').toUpperCase();

    if (!['HITCHHIKE', 'REQUEST_CANCEL'].includes(actionNorm)) {
      res.status(400).json({ error: 'action_type must be HITCHHIKE or REQUEST_CANCEL' });
      return;
    }

    // Resolve negative synthetic standalone booking IDs (-100000 - booking.id) or explicit booking_id
    if (tripId <= -100000 || (!tripId && req.body?.booking_id)) {
      const bookingLookupId = tripId <= -100000 ? -100000 - tripId : Number(req.body?.booking_id || 0);
      if (bookingLookupId > 0) {
        const bk = db.prepare('SELECT id, trip_request_id FROM bookings WHERE id = ?').get(bookingLookupId) as
          | { id: number; trip_request_id: number | null }
          | undefined;
        if (bk?.trip_request_id) {
          tripId = Number(bk.trip_request_id);
        }
      }
    }

    const trip = db
      .prepare(
        `SELECT tr.*, u.nickname as requester_name, COALESCE(d.name, 'Group') as department_name, v.registration_plate, v.make, v.model, v.seats
         FROM trip_requests tr
         JOIN users u ON u.id = tr.requester_id
         LEFT JOIN departments d ON d.id = tr.department_id
         JOIN vehicles v ON v.id = tr.vehicle_id
         WHERE tr.id = ?`
      )
      .get(tripId) as any;

    if (!trip) {
      res.status(404).json({ error: 'Booking not found' });
      return;
    }

    if (!['PENDING_APPROVAL', 'APPROVED', 'IN_PROGRESS'].includes(trip.status)) {
      res.status(400).json({ error: 'This booking is no longer active on the schedule' });
      return;
    }

    const reqDept = db.prepare('SELECT name FROM departments WHERE id = ?').get(user.department_id) as { name: string } | undefined;
    const reqDeptName = reqDept?.name || 'Group';
    const noteText = String(message ?? req.body?.note ?? '').trim();

    const parseExistingPax = (t: any): Array<{ id: number; nickname: string }> => {
      const rawNames: string[] = [];
      if (t.passengers_json) {
        try {
          const parsed = JSON.parse(t.passengers_json);
          if (Array.isArray(parsed)) {
            for (const p of parsed) {
              const raw = String(p?.nickname || p?.name || p || '').trim();
              for (const part of raw.split(/[,\n]+/)) {
                const clean = part.replace(/^\d+\.\s*/, '').trim();
                if (clean) rawNames.push(clean);
              }
            }
          }
        } catch {}
      }
      if (rawNames.length === 0 && t.passenger_nickname) {
        for (const part of String(t.passenger_nickname).split(/[,\n]+/)) {
          const clean = part.replace(/^\d+\.\s*/, '').trim();
          if (clean) rawNames.push(clean);
        }
      }
      const seen = new Set<string>();
      const list: Array<{ id: number; nickname: string }> = [];
      for (const name of rawNames) {
        const key = name.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          list.push({ id: list.length + 1, nickname: name });
        }
      }
      return list;
    };

    const parseRequestedPax = (rawArr: any, rawStr: any, fallback: string): string[] => {
      const candidates: string[] = [];
      if (Array.isArray(rawArr)) {
        for (const item of rawArr) {
          const raw = String(typeof item === 'object' && item !== null ? (item.nickname || item.name || '') : item || '').trim();
          for (const part of raw.split(/[,\n]+/)) {
            const n = part.replace(/^\d+\.\s*/, '').trim();
            if (n) candidates.push(n);
          }
        }
      }
      if (candidates.length === 0 && rawStr) {
        for (const part of String(rawStr).split(/[,\n]+/)) {
          const n = part.replace(/^\d+\.\s*/, '').trim();
          if (n) candidates.push(n);
        }
      }
      if (candidates.length === 0 && fallback) {
        candidates.push(fallback.trim());
      }
      const seen = new Set<string>();
      const unique: string[] = [];
      for (const name of candidates) {
        const key = name.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          unique.push(name);
        }
      }
      return unique;
    };

    if (actionNorm === 'HITCHHIKE') {
      const existingPending = db
        .prepare(
          `SELECT id FROM negotiation_requests
           WHERE trip_request_id = ? AND requester_user_id = ? AND action_type = 'HITCHHIKE' AND status = 'PENDING'
           LIMIT 1`
        )
        .get(tripId, user.id);
      if (existingPending) {
        res.status(409).json({ error: 'You already have a pending hitchhike request for this booking.' });
        return;
      }

      const currentPax = parseExistingPax(trip);
      const currentKeys = new Set(currentPax.map((p) => p.nickname.toLowerCase()));
      const requestedPax = parseRequestedPax(req.body?.passengers, passenger_nickname, user.nickname);
      const newPax = requestedPax.filter((n) => !currentKeys.has(n.toLowerCase()));

      if (newPax.length === 0) {
        res.status(409).json({ error: 'Requested passenger is already listed on this booking.' });
        return;
      }

      const maxSeats = Number(trip.seats || 5);
      const remainingSeats = Math.max(0, maxSeats - currentPax.length);
      if (remainingSeats <= 0) {
        res.status(400).json({ error: `Vehicle ${trip.registration_plate} is already at full passenger capacity (${maxSeats} seats).` });
        return;
      }
      if (newPax.length > remainingSeats) {
        res.status(400).json({ error: `Only ${remainingSeats} seat(s) remaining on ${trip.registration_plate} (${maxSeats} seats max).` });
        return;
      }

      const paxSummary = newPax.join(', ');
      const title = `Hitchhike (Join Ride) Request: ${user.nickname} (${reqDeptName})`;
      const body = `${user.nickname} (${reqDeptName}) would like to hitchhike / join your booked car (${trip.registration_plate} • ${trip.make} ${trip.model}) heading to "${trip.destination}" (${new Date(trip.start_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} - ${new Date(trip.end_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}). Passenger(s) to add (${newPax.length}): ${paxSummary}.${noteText ? ` Note: "${noteText}"` : ''}`;

      const notifId = sendUserNotification(db, {
        userId: trip.requester_id,
        triggerType: 'NEGOTIATE_HITCHHIKE_REQUEST',
        title,
        body,
        relatedEntityType: 'TRIP_REQUEST',
        relatedEntityId: tripId,
        skipSseBroadcast: true,
      });

      const negRes = db
        .prepare(
          `INSERT INTO negotiation_requests (trip_request_id, notification_id, action_type, requester_user_id, holder_user_id, passenger_nickname, destination, message, status)
           VALUES (?, ?, 'HITCHHIKE', ?, ?, ?, ?, ?, 'PENDING')`
        )
        .run(tripId, notifId, user.id, trip.requester_id, paxSummary, destination || trip.destination, noteText || null);
      const negotiationId = Number(negRes.lastInsertRowid);

      try {
        liveEvents.broadcast({
          type: 'NOTIFICATION',
          userId: trip.requester_id,
          data: {
            id: notifId,
            user_id: trip.requester_id,
            trigger_type: 'NEGOTIATE_HITCHHIKE_REQUEST',
            title,
            body,
            related_entity_type: 'TRIP_REQUEST',
            related_entity_id: tripId,
            is_read: 0,
            created_at: new Date().toISOString(),
            negotiation_id: negotiationId,
            negotiation_action_type: 'HITCHHIKE',
            negotiation_status: 'PENDING',
            negotiation_requester_id: user.id,
            negotiation_requester_name: user.nickname,
            negotiation_passenger_nickname: paxSummary,
            negotiation_destination: destination || trip.destination,
            negotiation_message: noteText || null,
          },
        });
      } catch {}

      recordAudit(db, user, 'TRIP_HITCHHIKE_REQUESTED', 'TRIP_REQUEST', tripId, null, {
        negotiation_id: negotiationId,
        requester_id: user.id,
        requester_name: user.nickname,
        passenger_nickname: paxSummary,
        passengers: newPax,
        destination: destination || trip.destination,
        message: noteText,
      });

      res.status(201).json({
        ok: true,
        action_type: 'HITCHHIKE',
        notificationId: notifId,
        negotiationId,
        passengers: newPax,
        message: `Hitchhike request sent to ${trip.requester_name} (${trip.department_name}).`,
      });
      return;
    }

    // REQUEST_CANCEL negotiation — capture requester's passenger list (limited by car seats) for automatic swap on accept
    const existingPendingCancel = db
      .prepare(
        `SELECT id FROM negotiation_requests
         WHERE trip_request_id = ? AND requester_user_id = ? AND action_type = 'REQUEST_CANCEL' AND status = 'PENDING'
         LIMIT 1`
      )
      .get(tripId, user.id);
    if (existingPendingCancel) {
      res.status(409).json({ error: 'You already have a pending cancellation/switch request for this booking.' });
      return;
    }

    const cancelPaxList = parseRequestedPax(req.body?.passengers, passenger_nickname, user.nickname);
    const maxSeatsForCancel = Number(trip.seats || 5);
    if (cancelPaxList.length > maxSeatsForCancel) {
      res.status(400).json({ error: `Vehicle ${trip.registration_plate} supports at most ${maxSeatsForCancel} passenger(s).` });
      return;
    }
    const cancelPaxSummary = cancelPaxList.join(', ');
    const nextOrigin = String(origin || '').trim() || String(trip.origin || '');
    const nextDestination = String(destination || '').trim() || String(trip.destination || '');
    const nextPurpose = String(purpose || '').trim() || null;
    const isDifferentLocation =
      nextOrigin.toLowerCase() !== String(trip.origin || '').trim().toLowerCase() ||
      nextDestination.toLowerCase() !== String(trip.destination || '').trim().toLowerCase();

    const title = `Schedule Negotiation (Cancel & Transfer): ${user.nickname} (${reqDeptName})`;
    const body = `${user.nickname} (${reqDeptName}) is requesting to transfer your booking slot on ${trip.registration_plate} (${trip.make} ${trip.model}, ${new Date(trip.start_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} - ${new Date(trip.end_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}).\nNew Route (${isDifferentLocation ? 'Different Location' : 'Same Location'}): ${nextOrigin} → ${nextDestination}.\nNew Passenger(s) (${cancelPaxList.length}): ${cancelPaxSummary}.${nextPurpose ? `\nPurpose: ${nextPurpose}.` : ''}${noteText ? `\nMessage: "${noteText}"` : ''}\nAccept to cancel your booking and transfer this timeslot to them (their booking will require fresh Fleet Manager & Head of WS approval), or reject to keep your booking.`;

    const notifId = sendUserNotification(db, {
      userId: trip.requester_id,
      triggerType: 'NEGOTIATE_CANCEL_REQUEST',
      title,
      body,
      relatedEntityType: 'TRIP_REQUEST',
      relatedEntityId: tripId,
      skipSseBroadcast: true,
    });

    const negRes = db
      .prepare(
        `INSERT INTO negotiation_requests (trip_request_id, notification_id, action_type, requester_user_id, holder_user_id, passenger_nickname, origin, destination, purpose, message, status)
         VALUES (?, ?, 'REQUEST_CANCEL', ?, ?, ?, ?, ?, ?, ?, 'PENDING')`
      )
      .run(tripId, notifId, user.id, trip.requester_id, cancelPaxSummary, nextOrigin, nextDestination, nextPurpose, noteText || null);
    const negotiationId = Number(negRes.lastInsertRowid);

    try {
      liveEvents.broadcast({
        type: 'NOTIFICATION',
        userId: trip.requester_id,
        data: {
          id: notifId,
          user_id: trip.requester_id,
          trigger_type: 'NEGOTIATE_CANCEL_REQUEST',
          title,
          body,
          related_entity_type: 'TRIP_REQUEST',
          related_entity_id: tripId,
          is_read: 0,
          created_at: new Date().toISOString(),
          negotiation_id: negotiationId,
          negotiation_action_type: 'REQUEST_CANCEL',
          negotiation_status: 'PENDING',
          negotiation_requester_id: user.id,
          negotiation_requester_name: user.nickname,
          negotiation_passenger_nickname: cancelPaxSummary,
          negotiation_origin: nextOrigin,
          negotiation_destination: nextDestination,
          negotiation_purpose: nextPurpose,
          negotiation_message: noteText || null,
          negotiation_vehicle_plate: trip.registration_plate,
          negotiation_vehicle_name: `${trip.make} ${trip.model}`.trim(),
          negotiation_start_time: trip.start_time,
          negotiation_end_time: trip.end_time,
        },
      });
    } catch {}

    recordAudit(db, user, 'TRIP_CANCEL_NEGOTIATION_REQUESTED', 'TRIP_REQUEST', tripId, null, {
      negotiation_id: negotiationId,
      requester_id: user.id,
      requester_name: user.nickname,
      origin: nextOrigin,
      destination: nextDestination,
      purpose: nextPurpose,
      passengers: cancelPaxList,
      message: noteText,
    });

    res.status(201).json({
      ok: true,
      action_type: 'REQUEST_CANCEL',
      notificationId: notifId,
      negotiationId,
      origin: nextOrigin,
      destination: nextDestination,
      purpose: nextPurpose,
      passengers: cancelPaxList,
      message: `Cancellation & transfer request sent to ${trip.requester_name} (${trip.department_name}).`,
    });
  };

  app.post('/api/trips/:id/negotiate', requireAuth, (req: Request, res: Response) => {
    handleNegotiateTripRequest(req, res, Number(req.params.id));
  });

  app.post(['/api/trips/negotiate', '/api/negotiations'], requireAuth, (req: Request, res: Response) => {
    handleNegotiateTripRequest(req, res, Number(req.body?.trip_id || req.body?.tripId || 0));
  });

  app.post('/api/bookings/:id/negotiate', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    const bookingId = Number(req.params.id);
    const bk = db.prepare('SELECT id, trip_request_id FROM bookings WHERE id = ?').get(bookingId) as
      | { id: number; trip_request_id: number | null }
      | undefined;
    handleNegotiateTripRequest(req, res, bk?.trip_request_id ? Number(bk.trip_request_id) : -100000 - bookingId);
  });

  const isLegacyCancelNotificationRow = (n: any) => {
    const trig = String(n?.trigger_type || '').toUpperCase();
    const title = String(n?.title || '');
    return (
      trig === 'NEGOTIATE_CANCEL_REQUEST' ||
      trig === 'CANCEL_NEGOTIATION_REQUEST' ||
      /schedule negotiation.*(cancel|transfer)/i.test(title)
    );
  };

  const isLegacyHitchhikeNotificationRow = (n: any) => {
    const trig = String(n?.trigger_type || '').toUpperCase();
    const title = String(n?.title || '');
    return (
      trig === 'NEGOTIATE_HITCHHIKE_REQUEST' ||
      trig === 'HITCHHIKE_REQUEST' ||
      /schedule negotiation.*hitchhike/i.test(title)
    );
  };

  const hydrateLegacyNegotiationNotification = (db: ReturnType<typeof getDb>, n: any, holderUserId: number) => {
    if (!n || n.negotiation_id) return n;
    const isCancelNotif = isLegacyCancelNotificationRow(n);
    const isHitchhikeNotif = isLegacyHitchhikeNotificationRow(n);
    if (!isCancelNotif && !isHitchhikeNotif) return n;

    const expectedType = isCancelNotif ? 'REQUEST_CANCEL' : 'HITCHHIKE';
    const deliveryUpper = String(n.delivery_status || '').toUpperCase();
    if (deliveryUpper === 'ACCEPTED' || deliveryUpper === 'REJECTED') {
      return {
        ...n,
        negotiation_action_type: n.negotiation_action_type || expectedType,
        negotiation_status: deliveryUpper,
      };
    }

    // 1. Try linking to an existing negotiation_requests row for the same trip & holder
    if (n.related_entity_id) {
      const fb = db
        .prepare(
          `SELECT nr.*, u.nickname as requester_name
           FROM negotiation_requests nr
           LEFT JOIN users u ON u.id = nr.requester_user_id
           WHERE nr.trip_request_id = ? AND nr.holder_user_id = ? AND nr.action_type = ?
           ORDER BY CASE WHEN nr.status = 'PENDING' THEN 0 ELSE 1 END, nr.id DESC
           LIMIT 1`
        )
        .get(Number(n.related_entity_id), Number(holderUserId), expectedType) as any;
      if (fb) {
        if (!fb.notification_id && n.id) {
          try {
            db.prepare('UPDATE negotiation_requests SET notification_id = ? WHERE id = ? AND notification_id IS NULL').run(
              Number(n.id),
              Number(fb.id)
            );
          } catch {}
        }
        return {
          ...n,
          negotiation_id: fb.id,
          negotiation_action_type: fb.action_type,
          negotiation_status: fb.status,
          negotiation_requester_id: fb.requester_user_id,
          negotiation_requester_name: fb.requester_name,
          negotiation_passenger_nickname: fb.passenger_nickname,
          negotiation_origin: fb.origin,
          negotiation_destination: fb.destination,
          negotiation_purpose: fb.purpose,
          negotiation_message: fb.message,
          negotiation_transferred_trip_id: fb.transferred_trip_id,
        };
      }
    }

    if (!isCancelNotif) return n;

    // 2. Auto-hydrate legacy unlinked Cancel/Transfer notification (e.g., created by an older build without negotiation_requests)
    let trip: any = null;
    if (n.related_entity_id) {
      trip = db
        .prepare(
          `SELECT tr.*, v.registration_plate, v.make, v.model
           FROM trip_requests tr
           LEFT JOIN vehicles v ON v.id = tr.vehicle_id
           WHERE tr.id = ?`
        )
        .get(Number(n.related_entity_id));
    }
    if (!trip) {
      const plateMatch = String(n.body || '').match(/\bon\s+([A-Z]{1,2}\s+\d{1,4}\s+[A-Z]{1,3})\b/i);
      if (plateMatch?.[1]) {
        trip = db
          .prepare(
            `SELECT tr.*, v.registration_plate, v.make, v.model
             FROM trip_requests tr
             JOIN vehicles v ON v.id = tr.vehicle_id
             WHERE tr.requester_id = ?
               AND LOWER(TRIM(v.registration_plate)) = LOWER(TRIM(?))
               AND tr.status IN ('PENDING_APPROVAL', 'APPROVED', 'IN_PROGRESS')
             ORDER BY tr.id DESC
             LIMIT 1`
          )
          .get(Number(holderUserId), plateMatch[1]);
      }
    }

    if (!trip || !['PENDING_APPROVAL', 'APPROVED', 'IN_PROGRESS'].includes(String(trip.status || ''))) {
      return {
        ...n,
        negotiation_action_type: 'REQUEST_CANCEL',
        negotiation_status: 'REJECTED',
      };
    }

    const titleText = String(n.title || '');
    const bodyText = String(n.body || '');
    const stripTrailingGroup = (raw: string) => raw.replace(/\s*\([^()]*\)\s*$/, '').trim();

    let candidateName = '';
    const colonIdx = titleText.indexOf(':');
    if (colonIdx >= 0) {
      candidateName = stripTrailingGroup(titleText.slice(colonIdx + 1).trim());
    }
    if (!candidateName) {
      const bodyReqMatch = bodyText.match(/^(.+?)\s+is requesting to\s+/i);
      if (bodyReqMatch?.[1]) {
        candidateName = stripTrailingGroup(bodyReqMatch[1].trim());
      }
    }

    let requesterUser: any = null;
    if (candidateName) {
      requesterUser =
        db
          .prepare(
            `SELECT id, nickname, group_username
             FROM users
             WHERE id != ?
               AND (LOWER(TRIM(nickname)) = LOWER(TRIM(?)) OR LOWER(TRIM(group_username)) = LOWER(TRIM(?)))
             ORDER BY id ASC
             LIMIT 1`
          )
          .get(Number(holderUserId), candidateName, candidateName) ||
        db
          .prepare(
            `SELECT id, nickname, group_username
             FROM users
             WHERE id != ?
               AND LOWER(TRIM(nickname)) LIKE LOWER(?)
             ORDER BY id ASC
             LIMIT 1`
          )
          .get(Number(holderUserId), `${candidateName}%`) ||
        db
          .prepare(
            `SELECT id, nickname, group_username
             FROM users
             WHERE id != ?
               AND LOWER(TRIM(nickname)) LIKE LOWER(?)
             ORDER BY id ASC
             LIMIT 1`
          )
          .get(Number(holderUserId), `%${candidateName}%`);
    }
    if (!requesterUser) {
      const auditActor = db
        .prepare(
          `SELECT u.id, u.nickname, u.group_username
           FROM audit_logs al
           JOIN users u ON u.id = al.actor_user_id
           WHERE al.entity_type = 'TRIP_REQUEST'
             AND al.entity_id = ?
             AND al.actor_user_id != ?
             AND (al.action LIKE '%CANCEL%' OR al.action LIKE '%NEGOTIAT%')
           ORDER BY al.id DESC
           LIMIT 1`
        )
        .get(Number(trip.id), Number(holderUserId));
      if (auditActor) requesterUser = auditActor;
    }

    const routeMatch = bodyText.match(/New Route\s*\([^)]*\):\s*([^\n→]+?)\s*→\s*([^\n.]+)/i);
    const legacyDestMatch = bodyText.match(/\bto\s+"([^"]+)"/i);
    const paxMatch = bodyText.match(/New Passenger(?:\(s\))?\s*\(\d+\):\s*([^\n.]+)/i);
    const msgMatch = bodyText.match(/(?:Reason\s*\/\s*Message|Message):\s*"([^"]+)"/i);

    const parsedOrigin = String(routeMatch?.[1] || '').trim() || String(trip.origin || '');
    const parsedDest = String(routeMatch?.[2] || legacyDestMatch?.[1] || '').trim() || String(trip.destination || '');
    const parsedPax = String(paxMatch?.[1] || '').trim() || String(requesterUser?.nickname || candidateName || 'Colleague').trim();
    const parsedMessage = msgMatch?.[1] ? String(msgMatch[1]).trim() : null;
    const vehicleName = `${trip.make || ''} ${trip.model || ''}`.trim();

    if (requesterUser) {
      try {
        const ins = db
          .prepare(
            `INSERT INTO negotiation_requests (
               trip_request_id, notification_id, action_type, requester_user_id, holder_user_id,
               passenger_nickname, origin, destination, purpose, message, status
             ) VALUES (?, ?, 'REQUEST_CANCEL', ?, ?, ?, ?, ?, NULL, ?, 'PENDING')`
          )
          .run(
            Number(trip.id),
            n.id ? Number(n.id) : null,
            Number(requesterUser.id),
            Number(holderUserId),
            parsedPax,
            parsedOrigin,
            parsedDest,
            parsedMessage
          );
        const hydratedNegId = Number(ins.lastInsertRowid);
        return {
          ...n,
          related_entity_id: n.related_entity_id || Number(trip.id),
          negotiation_id: hydratedNegId,
          negotiation_action_type: 'REQUEST_CANCEL',
          negotiation_status: 'PENDING',
          negotiation_requester_id: Number(requesterUser.id),
          negotiation_requester_name: requesterUser.nickname,
          negotiation_passenger_nickname: parsedPax,
          negotiation_origin: parsedOrigin,
          negotiation_destination: parsedDest,
          negotiation_purpose: null,
          negotiation_message: parsedMessage,
          negotiation_original_origin: n.negotiation_original_origin || trip.origin,
          negotiation_original_destination: n.negotiation_original_destination || trip.destination,
          negotiation_start_time: n.negotiation_start_time || trip.start_time,
          negotiation_end_time: n.negotiation_end_time || trip.end_time,
          negotiation_vehicle_plate: n.negotiation_vehicle_plate || trip.registration_plate,
          negotiation_vehicle_name: n.negotiation_vehicle_name || vehicleName,
        };
      } catch {}
    }

    return {
      ...n,
      related_entity_id: n.related_entity_id || Number(trip.id),
      negotiation_action_type: 'REQUEST_CANCEL',
      negotiation_status: 'PENDING',
      negotiation_requester_name: candidateName || 'Requester',
      negotiation_passenger_nickname: parsedPax,
      negotiation_origin: parsedOrigin,
      negotiation_destination: parsedDest,
      negotiation_message: parsedMessage,
      negotiation_original_origin: n.negotiation_original_origin || trip.origin,
      negotiation_original_destination: n.negotiation_original_destination || trip.destination,
      negotiation_start_time: n.negotiation_start_time || trip.start_time,
      negotiation_end_time: n.negotiation_end_time || trip.end_time,
      negotiation_vehicle_plate: n.negotiation_vehicle_plate || trip.registration_plate,
      negotiation_vehicle_name: n.negotiation_vehicle_name || vehicleName,
    };
  };

  // Shared executor for accepting or rejecting a negotiation request (used by both /api/negotiations/:id/respond and /api/notifications/:id/respond-negotiation)
  const executeNegotiationResponse = (
    req: Request,
    res: Response,
    negId: number,
    decisionNorm: string,
    reasonText: string
  ) => {
    const db = getDb();
    const user = req.user!;

    if (!['ACCEPT', 'REJECT'].includes(decisionNorm)) {
      res.status(400).json({ error: 'decision must be ACCEPT or REJECT' });
      return;
    }

    let nr = db
      .prepare(
        `SELECT nr.*, COALESCE(req_u.nickname, 'Colleague') as requester_name, req_u.department_id as requester_department_id
         FROM negotiation_requests nr
         LEFT JOIN users req_u ON req_u.id = nr.requester_user_id
         WHERE nr.id = ?`
      )
      .get(negId) as any;

    if (!nr && negId > 0) {
      // Fallback: if caller passed a notification_id instead of negotiation_requests.id, resolve via notification_id
      nr = db
        .prepare(
          `SELECT nr.*, COALESCE(req_u.nickname, 'Colleague') as requester_name, req_u.department_id as requester_department_id
           FROM negotiation_requests nr
           LEFT JOIN users req_u ON req_u.id = nr.requester_user_id
           WHERE nr.notification_id = ?
           ORDER BY nr.id DESC
           LIMIT 1`
        )
        .get(negId) as any;
    }

    if (!nr) {
      res.status(404).json({ error: 'Negotiation request not found' });
      return;
    }

    const resolvedNegId = Number(nr.id);

    if (Number(nr.holder_user_id) !== Number(user.id) && !isPrivilegedRole(user)) {
      res.status(403).json({ error: 'Only the current booking holder or an Admin can respond to this request' });
      return;
    }

    if (nr.status !== 'PENDING') {
      res.status(409).json({ error: `This request has already been ${String(nr.status).toLowerCase()}` });
      return;
    }

    const trip = db
      .prepare(
        `SELECT tr.*,
                COALESCE(tr.vehicle_id, b.vehicle_id) as vehicle_id,
                COALESCE(v.seats, bv.seats, 5) as seats,
                COALESCE(v.registration_plate, bv.registration_plate, 'TBD') as registration_plate,
                COALESCE(v.make, bv.make, 'Company') as make,
                COALESCE(v.model, bv.model, 'Car') as model
         FROM trip_requests tr
         LEFT JOIN bookings b ON b.trip_request_id = tr.id
         LEFT JOIN vehicles v ON v.id = tr.vehicle_id
         LEFT JOIN vehicles bv ON bv.id = b.vehicle_id
         WHERE tr.id = ?
         LIMIT 1`
      )
      .get(nr.trip_request_id) as any;

    if (nr.notification_id) {
      db.prepare('UPDATE notifications SET is_read = 1 WHERE id = ?').run(nr.notification_id);
    }

    // ---- REJECT (either HITCHHIKE or REQUEST_CANCEL) ----
    if (decisionNorm === 'REJECT') {
      const claimRej = db
        .prepare(
          `UPDATE negotiation_requests
           SET status = 'REJECTED', decided_by = ?, decided_at = datetime('now')
           WHERE id = ? AND status = 'PENDING'`
        )
        .run(user.id, resolvedNegId);
      if (claimRej.changes === 0) {
        res.status(409).json({ error: 'This request has already been processed' });
        return;
      }

      const isHitchhike = nr.action_type === 'HITCHHIKE';
      const plateLabel = trip?.registration_plate || 'Company Car';
      const carLabel = trip ? `${trip.make} ${trip.model}` : 'Fleet Vehicle';
      const destLabel = trip?.destination || nr.destination || 'Destination';
      const tripRefId = Number(trip?.id || nr.trip_request_id || 0);
      sendUserNotification(db, {
        userId: Number(nr.requester_user_id),
        triggerType: isHitchhike ? 'HITCHHIKE_REJECTED' : 'CANCEL_NEGOTIATION_REJECTED',
        title: isHitchhike ? 'Hitchhike Request Declined' : 'Cancellation Request Declined',
        body: isHitchhike
          ? `${user.nickname} declined your hitchhike request on ${plateLabel} (${carLabel}) to "${destLabel}".${reasonText ? ` Note: "${reasonText}"` : ''}`
          : `${user.nickname} declined your cancellation/transfer request for ${plateLabel} (${carLabel}) to "${destLabel}". Their booking remains active.${reasonText ? ` Note: "${reasonText}"` : ''}`,
        relatedEntityType: 'TRIP_REQUEST',
        relatedEntityId: tripRefId,
      });

      recordAudit(
        db,
        user,
        isHitchhike ? 'TRIP_HITCHHIKE_REJECTED' : 'TRIP_CANCEL_NEGOTIATION_REJECTED',
        'TRIP_REQUEST',
        tripRefId,
        { status: 'PENDING' },
        { negotiation_id: resolvedNegId, status: 'REJECTED', reason: reasonText || null }
      );
      res.json({ ok: true, status: 'REJECTED', negotiationId: resolvedNegId, action_type: nr.action_type });
      return;
    }

    if (!trip) {
      res.status(404).json({ error: 'Associated booking not found' });
      return;
    }
    negId = resolvedNegId;

    // ---- ACCEPT ----
    if (!['PENDING_APPROVAL', 'APPROVED', 'IN_PROGRESS'].includes(trip.status)) {
      res.status(400).json({ error: 'This booking is no longer active on the schedule' });
      return;
    }

    // ACCEPT HITCHHIKE -> atomically claim PENDING request and add all requested passengers as separate numbered entries
    if (nr.action_type === 'HITCHHIKE') {
      const rawExisting: string[] = [];
      if (trip.passengers_json) {
        try {
          const parsed = JSON.parse(trip.passengers_json);
          if (Array.isArray(parsed)) {
            for (const p of parsed) {
              const raw = String(p?.nickname || p?.name || p || '').trim();
              for (const part of raw.split(/[,\n]+/)) {
                const clean = part.replace(/^\d+\.\s*/, '').trim();
                if (clean) rawExisting.push(clean);
              }
            }
          }
        } catch {}
      }
      if (rawExisting.length === 0 && trip.passenger_nickname) {
        for (const part of String(trip.passenger_nickname).split(/[,\n]+/)) {
          const clean = part.replace(/^\d+\.\s*/, '').trim();
          if (clean) rawExisting.push(clean);
        }
      }

      const currentList: Array<{ id: number; nickname: string }> = [];
      const seenLower = new Set<string>();
      for (const name of rawExisting) {
        const key = name.toLowerCase();
        if (!seenLower.has(key)) {
          seenLower.add(key);
          currentList.push({ id: currentList.length + 1, nickname: name });
        }
      }

      const requestedNames = String(nr.passenger_nickname || nr.requester_name || 'Colleague')
        .split(/[,\n]+/)
        .map((s) => s.replace(/^\d+\.\s*/, '').trim())
        .filter(Boolean);

      const toAdd: string[] = [];
      for (const name of requestedNames) {
        const key = name.toLowerCase();
        if (!seenLower.has(key)) {
          seenLower.add(key);
          toAdd.push(name);
        }
      }

      const maxSeats = Number(trip.seats || 5);
      if (currentList.length + toAdd.length > maxSeats) {
        const remaining = Math.max(0, maxSeats - currentList.length);
        res.status(400).json({ error: `Vehicle ${trip.registration_plate} only has ${remaining} seat(s) remaining (${maxSeats} seats max)` });
        return;
      }

      for (const name of toAdd) {
        currentList.push({ id: currentList.length + 1, nickname: name });
      }
      const nextPaxCount = currentList.length;
      const nextPaxJson = JSON.stringify(currentList);
      const nextPaxNickname = currentList.map((p, idx) => `${idx + 1}. ${p.nickname}`).join(', ');

      const claimed = runInTransaction(db, () => {
        const claim = db
          .prepare(
            `UPDATE negotiation_requests
             SET status = 'ACCEPTED', decided_by = ?, decided_at = datetime('now')
             WHERE id = ? AND status = 'PENDING'`
          )
          .run(user.id, negId);
        if (claim.changes === 0) return false;

        db.prepare(
          `UPDATE trip_requests
           SET passenger_count = ?, passengers_json = ?, passenger_nickname = ?, updated_at = datetime('now')
           WHERE id = ?`
        ).run(nextPaxCount, nextPaxJson, nextPaxNickname, trip.id);
        return true;
      });

      if (!claimed) {
        res.status(409).json({ error: 'This hitchhike request has already been processed' });
        return;
      }

      const addedLabel = toAdd.length > 0 ? toAdd.join(', ') : requestedNames.join(', ');
      sendUserNotification(db, {
        userId: Number(nr.requester_user_id),
        triggerType: 'HITCHHIKE_ACCEPTED',
        title: 'Hitchhike Request Accepted!',
        body: `${user.nickname} accepted your hitchhike request on ${trip.registration_plate} (${trip.make} ${trip.model}) to "${trip.destination}". Added to passenger list: ${addedLabel}.`,
        relatedEntityType: 'TRIP_REQUEST',
        relatedEntityId: Number(trip.id),
      });

      recordAudit(db, user, 'TRIP_HITCHHIKE_ACCEPTED', 'TRIP_REQUEST', Number(trip.id), null, {
        negotiation_id: negId,
        added_passengers: toAdd,
        passenger_count: nextPaxCount,
      });

      const enriched = broadcastTripUpdate(db, Number(trip.id), 'TRIP_UPDATED');
      res.json({ ok: true, status: 'ACCEPTED', negotiationId: negId, action_type: 'HITCHHIKE', addedPassengers: toAdd, trip: enriched });
      return;
    }

    // ACCEPT REQUEST_CANCEL -> cancel original booking & transfer slot to requester with their swapped passenger list (PENDING_APPROVAL)
    const transferResult = runInTransaction(db, () => {
      const claim = db
        .prepare(
          `UPDATE negotiation_requests
           SET status = 'ACCEPTED', decided_by = ?, decided_at = datetime('now')
           WHERE id = ? AND status = 'PENDING'`
        )
        .run(user.id, negId);
      if (claim.changes === 0) {
        return null;
      }

      const activeAssignment = db
        .prepare('SELECT driver_profile_id FROM assignments WHERE trip_request_id = ? AND is_current = 1')
        .get(trip.id) as { driver_profile_id: number } | undefined;

      // 1. Cancel original booking
      const cancelReason = `Cancelled and transferred slot to ${nr.requester_name} via negotiation #${negId}`;
      db.prepare("UPDATE trip_requests SET status = 'CANCELLED', updated_at = datetime('now') WHERE id = ?").run(trip.id);
      db.prepare("UPDATE bookings SET status = 'CANCELLED', cancellation_reason = ?, updated_at = datetime('now') WHERE trip_request_id = ? AND status != 'CANCELLED'").run(cancelReason, trip.id);
      db.prepare('UPDATE assignments SET is_current = 0 WHERE trip_request_id = ? AND is_current = 1').run(trip.id);

      // 2. Build swapped passenger list strictly from the requesting user's passenger(s)
      const maxSeats = Number(trip.seats || 5);
      const rawSwapped = String(nr.passenger_nickname || nr.requester_name || 'Employee')
        .split(/[,\n]+/)
        .map((s) => s.replace(/^\d+\.\s*/, '').trim())
        .filter(Boolean);
      const swappedSeen = new Set<string>();
      const swappedList: Array<{ id: number; nickname: string }> = [];
      for (const name of rawSwapped) {
        const k = name.toLowerCase();
        if (!swappedSeen.has(k) && swappedList.length < maxSeats) {
          swappedSeen.add(k);
          swappedList.push({ id: swappedList.length + 1, nickname: name });
        }
      }
      if (swappedList.length === 0) {
        swappedList.push({ id: 1, nickname: String(nr.requester_name || 'Employee').trim() });
      }
      const transferredPaxJson = JSON.stringify(swappedList);
      const transferredPaxNickname = swappedList.map((p, idx) => `${idx + 1}. ${p.nickname}`).join(', ');
      const transferredPurpose = String(nr.purpose || '').trim()
        ? String(nr.purpose).trim()
        : nr.message
        ? `Transferred booking: ${nr.message}`
        : `Transferred booking (${trip.purpose || 'Operational Trip'})`;
      const transferredOrigin = String(nr.origin || '').trim() || String(trip.origin || '');
      const transferredDest = String(nr.destination || '').trim() || String(trip.destination || '');

      const insTrip = db
        .prepare(
          `INSERT INTO trip_requests (
             requester_id, department_id, vehicle_id, preferred_driver_id,
             passenger_nickname, passengers_json, purpose, origin, destination,
             start_time, end_time, passenger_count, status,
             reservation_type, return_pickup_time, is_urgent, urgent_reason
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_APPROVAL', ?, ?, ?, ?)`
        )
        .run(
          nr.requester_user_id,
          nr.requester_department_id,
          trip.vehicle_id,
          trip.preferred_driver_id || activeAssignment?.driver_profile_id || null,
          transferredPaxNickname,
          transferredPaxJson,
          transferredPurpose,
          transferredOrigin,
          transferredDest,
          trip.start_time,
          trip.end_time,
          swappedList.length,
          trip.reservation_type || 'ONE_WAY',
          trip.return_pickup_time || null,
          Number(trip.is_urgent || 0),
          trip.urgent_reason || null
        );
      const newTripId = Number(insTrip.lastInsertRowid);

      // Immediately lock the vehicle schedule for the transferred booking (Pending Approval — requires fresh FM & HWS approval)
      const insBooking = db
        .prepare(
          `INSERT INTO bookings (vehicle_id, trip_request_id, booked_by, purpose, start_time, end_time, status)
           VALUES (?, ?, ?, ?, ?, ?, 'PENDING_APPROVAL')`
        )
        .run(trip.vehicle_id, newTripId, nr.requester_user_id, transferredPurpose, trip.start_time, trip.end_time);
      const newBookingId = Number(insBooking.lastInsertRowid);

      const carryDriverId = activeAssignment?.driver_profile_id || trip.preferred_driver_id || null;
      if (carryDriverId) {
        db.prepare(
          `INSERT INTO assignments (trip_request_id, booking_id, vehicle_id, driver_profile_id, assigned_by, reason, effective_start, effective_end, is_current, acknowledged_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, datetime('now'))`
        ).run(
          newTripId,
          newBookingId,
          trip.vehicle_id,
          carryDriverId,
          user.id,
          `Transferred slot from booking #${trip.id} via negotiation #${negId} (Pending FM & HWS Approval)`,
          trip.start_time,
          trip.end_time
        );
      }

      db.prepare('UPDATE negotiation_requests SET transferred_trip_id = ? WHERE id = ?').run(newTripId, negId);

      // Mark any other pending negotiation requests on the cancelled original trip as REJECTED
      db.prepare(
        `UPDATE negotiation_requests
         SET status = 'REJECTED', decided_by = ?, decided_at = datetime('now')
         WHERE trip_request_id = ? AND id != ? AND status = 'PENDING'`
      ).run(user.id, trip.id, negId);

      return {
        newTripId,
        swappedPassengers: swappedList.map((p) => p.nickname),
        transferredOrigin,
        transferredDest,
        transferredPurpose,
      };
    });

    if (!transferResult) {
      res.status(409).json({ error: 'This cancellation request has already been processed' });
      return;
    }

    sendUserNotification(db, {
      userId: Number(nr.requester_user_id),
      triggerType: 'CANCEL_NEGOTIATION_ACCEPTED',
      title: 'Slot Transferred — Awaiting Approval',
      body: `${user.nickname} accepted your cancellation & transfer request! Car ${trip.registration_plate} (${trip.make} ${trip.model}) slot has been transferred to you as Booking #${transferResult.newTripId}.\nRoute: ${transferResult.transferredOrigin} → ${transferResult.transferredDest}\nPassengers: ${transferResult.swappedPassengers.join(', ')}\nStatus: Pending fresh approval from Fleet Manager (FM) & Head of WS (HWS).`,
      relatedEntityType: 'TRIP_REQUEST',
      relatedEntityId: transferResult.newTripId,
    });

    notifyAdmins(db, {
      triggerType: 'TRIP_TRANSFERRED_NEEDS_APPROVAL',
      title: 'Transferred Booking Requires Approval',
      body: `${user.nickname} cancelled Booking #${trip.id} (${trip.registration_plate}) and transferred the timeslot to ${nr.requester_name} as Booking #${transferResult.newTripId}.\nNew Route: ${transferResult.transferredOrigin} → ${transferResult.transferredDest}\nPassengers: ${transferResult.swappedPassengers.join(', ')}\nAction Required: Fresh Stage 1 (Fleet Operation PIC) & Stage 2 (Head of WS) approval is required.`,
      relatedEntityType: 'TRIP_REQUEST',
      relatedEntityId: transferResult.newTripId,
    });

    recordAudit(db, user, 'TRIP_CANCEL_NEGOTIATION_ACCEPTED', 'TRIP_REQUEST', Number(trip.id), { status: trip.status }, {
      negotiation_id: negId,
      status: 'CANCELLED',
      transferred_to_user_id: nr.requester_user_id,
      transferred_trip_id: transferResult.newTripId,
      transferred_origin: transferResult.transferredOrigin,
      transferred_destination: transferResult.transferredDest,
      swapped_passengers: transferResult.swappedPassengers,
      requires_fresh_approval: true,
    });

    const cancelledTrip = broadcastTripUpdate(db, Number(trip.id), 'TRIP_UPDATED', { status: 'CANCELLED' });
    const transferredTrip = broadcastTripUpdate(db, transferResult.newTripId, 'TRIP_CREATED');
    res.json({
      ok: true,
      status: 'ACCEPTED',
      negotiationId: negId,
      action_type: 'REQUEST_CANCEL',
      cancelledTrip,
      transferredTrip,
      transferredTripId: transferResult.newTripId,
      requiresApproval: true,
    });
  };

  // Accept or Reject a Hitchhike or Cancellation/Slot-Transfer negotiation request from Inbox
  app.post('/api/negotiations/:id/respond', requireAuth, (req: Request, res: Response) => {
    const negId = Number(req.params.id);
    const decisionNorm = String(req.body?.decision || '').trim().toUpperCase();
    const reasonText = req.body?.reason ? String(req.body.reason).trim() : '';
    executeNegotiationResponse(req, res, negId, decisionNorm, reasonText);
  });

  // Fallback handler allowing a booking holder to accept or reject a negotiation directly by notification ID (auto-hydrating legacy notifications)
  const handleRespondByNotificationId = (req: Request, res: Response, notifIdInput: number) => {
    const db = getDb();
    const user = req.user!;
    const notifId = Number(notifIdInput);
    const decisionNorm = String(req.body?.decision || '').trim().toUpperCase();
    const reasonText = req.body?.reason ? String(req.body.reason).trim() : '';

    if (!['ACCEPT', 'REJECT'].includes(decisionNorm)) {
      res.status(400).json({ error: 'decision must be ACCEPT or REJECT' });
      return;
    }

    const notif = db.prepare('SELECT * FROM notifications WHERE id = ?').get(notifId) as any;
    if (!notif) {
      res.status(404).json({ error: 'Notification not found' });
      return;
    }
    if (Number(notif.user_id) !== Number(user.id) && !isPrivilegedRole(user)) {
      res.status(403).json({ error: 'You are not allowed to respond to this notification' });
      return;
    }

    const existingNr = db
      .prepare('SELECT id FROM negotiation_requests WHERE notification_id = ? ORDER BY id DESC LIMIT 1')
      .get(notifId) as { id: number } | undefined;

    if (existingNr?.id) {
      executeNegotiationResponse(req, res, Number(existingNr.id), decisionNorm, reasonText);
      return;
    }

    const hydrated = hydrateLegacyNegotiationNotification(db, notif, Number(notif.user_id));
    if (hydrated?.negotiation_id) {
      executeNegotiationResponse(req, res, Number(hydrated.negotiation_id), decisionNorm, reasonText);
      return;
    }

    if (decisionNorm === 'REJECT') {
      db.prepare("UPDATE notifications SET is_read = 1, delivery_status = 'REJECTED' WHERE id = ?").run(notifId);
      res.json({ ok: true, status: 'REJECTED', notificationId: notifId });
      return;
    }

    res.status(400).json({
      error: 'Unable to match the requester account for this legacy notification. Please cancel manually or reject this request.',
    });
  };

  app.post(['/api/notifications/:id/respond-negotiation', '/api/notifications/:id/respond'], requireAuth, (req: Request, res: Response) => {
    handleRespondByNotificationId(req, res, Number(req.params.id));
  });

  app.post('/api/negotiations/respond', requireAuth, (req: Request, res: Response) => {
    const negId = Number(req.body?.negotiation_id || 0);
    const notifId = Number(req.body?.notification_id || 0);
    const decisionNorm = String(req.body?.decision || '').trim().toUpperCase();
    const reasonText = req.body?.reason ? String(req.body.reason).trim() : '';
    if (negId > 0) {
      executeNegotiationResponse(req, res, negId, decisionNorm, reasonText);
      return;
    }
    if (notifId > 0) {
      handleRespondByNotificationId(req, res, notifId);
      return;
    }
    res.status(400).json({ error: 'negotiation_id or notification_id is required' });
  });

  // Allow current booking holder (or Admin) to approve a hitchhiker and add them to the trip's passenger list (deduplicated & seat-limited)
  app.post('/api/trips/:id/hitchhike-accept', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const tripId = Number(req.params.id);
    const { passenger_nickname, passengers, hitchhiker_user_id, notification_id } = req.body ?? {};

    const requestedNames: string[] = [];
    if (Array.isArray(passengers)) {
      for (const p of passengers) {
        const raw = String(typeof p === 'object' && p !== null ? (p.nickname || p.name || '') : p || '').trim();
        for (const part of raw.split(/[,\n]+/)) {
          const n = part.replace(/^\d+\.\s*/, '').trim();
          if (n) requestedNames.push(n);
        }
      }
    }
    if (requestedNames.length === 0 && passenger_nickname) {
      for (const part of String(passenger_nickname).split(/[,\n]+/)) {
        const n = part.replace(/^\d+\.\s*/, '').trim();
        if (n) requestedNames.push(n);
      }
    }

    if (requestedNames.length === 0) {
      res.status(400).json({ error: 'passenger_nickname is required to add hitchhiker' });
      return;
    }

    const trip = db
      .prepare(
        `SELECT tr.*, v.seats, v.registration_plate
         FROM trip_requests tr
         JOIN vehicles v ON v.id = tr.vehicle_id
         WHERE tr.id = ?`
      )
      .get(tripId) as any;

    if (!trip) {
      res.status(404).json({ error: 'Trip request not found' });
      return;
    }

    const isSameDeptAdminHitch = isDepartmentAdminUser(user) && Number(trip.department_id) === Number(user.department_id);
    if (trip.requester_id !== user.id && !isPrivilegedRole(user) && !isSameDeptAdminHitch) {
      res.status(403).json({ error: 'Only the current booking holder, their Department Admin, or an Admin can accept a hitchhike request' });
      return;
    }

    const rawExisting: string[] = [];
    if (trip.passengers_json) {
      try {
        const parsed = JSON.parse(trip.passengers_json);
        if (Array.isArray(parsed)) {
          for (const p of parsed) {
            const raw = String(p?.nickname || p?.name || p || '').trim();
            for (const part of raw.split(/[,\n]+/)) {
              const clean = part.replace(/^\d+\.\s*/, '').trim();
              if (clean) rawExisting.push(clean);
            }
          }
        }
      } catch {}
    }
    if (rawExisting.length === 0 && trip.passenger_nickname) {
      for (const part of String(trip.passenger_nickname).split(/[,\n]+/)) {
        const clean = part.replace(/^\d+\.\s*/, '').trim();
        if (clean) rawExisting.push(clean);
      }
    }

    const currentList: Array<{ id: number; nickname: string }> = [];
    const existingKeys = new Set<string>();
    for (const name of rawExisting) {
      const key = name.toLowerCase();
      if (!existingKeys.has(key)) {
        existingKeys.add(key);
        currentList.push({ id: currentList.length + 1, nickname: name });
      }
    }

    const toAdd: string[] = [];
    for (const name of requestedNames) {
      const key = name.toLowerCase();
      if (!existingKeys.has(key)) {
        existingKeys.add(key);
        toAdd.push(name);
      }
    }

    if (toAdd.length === 0) {
      if (notification_id) {
        db.prepare("UPDATE notifications SET is_read = 1, delivery_status = 'ACCEPTED' WHERE id = ? AND user_id = ?").run(Number(notification_id), user.id);
      } else {
        db.prepare(
          "UPDATE notifications SET is_read = 1, delivery_status = 'ACCEPTED' WHERE user_id = ? AND related_entity_id = ? AND trigger_type IN ('NEGOTIATE_HITCHHIKE_REQUEST', 'HITCHHIKE_REQUEST')"
        ).run(user.id, tripId);
      }
      db.prepare(
        "UPDATE negotiation_requests SET status = 'ACCEPTED', decided_by = ?, decided_at = datetime('now') WHERE trip_request_id = ? AND action_type = 'HITCHHIKE' AND status = 'PENDING'"
      ).run(user.id, tripId);
      res.status(409).json({ error: 'Passenger is already in the passenger list (duplicate prevented)' });
      return;
    }

    const maxSeats = Number(trip.seats || 5);
    if (currentList.length + toAdd.length > maxSeats) {
      const remaining = Math.max(0, maxSeats - currentList.length);
      res.status(400).json({ error: `Vehicle ${trip.registration_plate} only has ${remaining} seat(s) remaining (${maxSeats} seats max)` });
      return;
    }

    for (const name of toAdd) {
      currentList.push({ id: currentList.length + 1, nickname: name });
    }
    const nextPaxCount = currentList.length;
    const nextPaxJson = JSON.stringify(currentList);
    const nextPaxNickname = currentList.map((p, idx) => `${idx + 1}. ${p.nickname}`).join(', ');

    db.prepare(
      `UPDATE trip_requests
       SET passenger_count = ?, passengers_json = ?, passenger_nickname = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(nextPaxCount, nextPaxJson, nextPaxNickname, tripId);

    if (notification_id) {
      db.prepare("UPDATE notifications SET is_read = 1, delivery_status = 'ACCEPTED' WHERE id = ? AND user_id = ?").run(Number(notification_id), user.id);
    } else {
      db.prepare(
        "UPDATE notifications SET is_read = 1, delivery_status = 'ACCEPTED' WHERE user_id = ? AND related_entity_id = ? AND trigger_type IN ('NEGOTIATE_HITCHHIKE_REQUEST', 'HITCHHIKE_REQUEST')"
      ).run(user.id, tripId);
    }
    db.prepare(
      "UPDATE negotiation_requests SET status = 'ACCEPTED', decided_by = ?, decided_at = datetime('now') WHERE trip_request_id = ? AND action_type = 'HITCHHIKE' AND status = 'PENDING'"
    ).run(user.id, tripId);

    const addedLabel = toAdd.join(', ');
    if (hitchhiker_user_id) {
      sendUserNotification(db, {
        userId: Number(hitchhiker_user_id),
        triggerType: 'HITCHHIKE_ACCEPTED',
        title: 'Hitchhike Ride Accepted!',
        body: `${user.nickname} accepted your hitchhike request on ${trip.registration_plate} to "${trip.destination}". Added to passenger list: ${addedLabel}.`,
        relatedEntityType: 'TRIP_REQUEST',
        relatedEntityId: tripId,
      });
    }

    recordAudit(db, user, 'TRIP_HITCHHIKE_ACCEPTED', 'TRIP_REQUEST', tripId, null, {
      added_passenger: addedLabel,
      added_passengers: toAdd,
      passenger_count: nextPaxCount,
    });

    const enriched = broadcastTripUpdate(db, tripId, 'TRIP_UPDATED');
    res.json({ ok: true, trip: enriched, addedPassengers: toAdd });
  });

  // Direct Bookings & Schedule endpoints (BKG-01 to BKG-11)
  // Item #10: Drivers (DRV) can only view their own schedule; Employees, Admins, FM, and HWS can view all schedules
  app.get('/api/bookings', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const canViewAllSchedules = ['ADM', 'FM', 'HWS'].includes(user.role);

    const baseQuery = `
      SELECT b.*, v.registration_plate, v.make, v.model, v.car_type, v.energy_type, v.seats,
             u.nickname as booked_by_name, u.group_username as requester_username, u.contact_number as requester_contact,
             COALESCE(d.name, 'Group') as department_name,
             tr.status as trip_status, tr.destination, tr.origin, tr.passenger_nickname, tr.passengers_json, tr.passenger_count,
             tr.reservation_type, tr.return_pickup_time,
             a.driver_profile_id, COALESCE(dp.full_name, def_dp.full_name, 'Pool Driver') as driver_name,
             COALESCE(dp.contact_number, def_dp.contact_number) as assigned_driver_phone
      FROM bookings b
      JOIN vehicles v ON v.id = b.vehicle_id
      JOIN users u ON u.id = b.booked_by
      LEFT JOIN departments d ON d.id = u.department_id
      LEFT JOIN trip_requests tr ON tr.id = b.trip_request_id
      LEFT JOIN assignments a ON (a.booking_id = b.id OR (a.trip_request_id = b.trip_request_id AND b.trip_request_id IS NOT NULL)) AND a.is_current = 1
      LEFT JOIN driver_profiles dp ON dp.id = a.driver_profile_id
      LEFT JOIN driver_profiles def_dp ON def_dp.id = v.default_driver_id
    `;

    let bookings: unknown[];
    if (user.role === 'DRV') {
      bookings = db
        .prepare(`${baseQuery} WHERE a.driver_profile_id = ? ORDER BY b.start_time DESC`)
        .all(user.driver_profile_id ?? -1);
    } else {
      bookings = db.prepare(`${baseQuery} ORDER BY b.start_time DESC`).all();
    }
    res.json({ bookings, can_view_all_schedules: canViewAllSchedules });
  });

  app.post('/api/bookings', requireAuth, requireRoles(['ADM', 'FM', 'HWS'], true), (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const { vehicle_id, purpose, start_time, end_time, buffer_minutes, trip_request_id } = req.body ?? {};

    if (!vehicle_id || !start_time || !end_time) {
      res.status(400).json({ error: 'vehicle_id, start_time, and end_time are required (BKG-01)' });
      return;
    }

    const buf = buffer_minutes !== undefined ? Number(buffer_minutes) : 0;

    try {
      const booking = runInTransaction(db, () => {
        const conflict = checkVehicleConflict(db, Number(vehicle_id), start_time, end_time, undefined, undefined, buf);
        if (conflict.hasConflict) {
          const err = new Error(conflict.reason || 'Vehicle booking overlap conflict');
          (err as Error & { status?: number }).status = 409;
          throw err;
        }

        const initialStatus = isPrivilegedRole(user) ? 'ACTIVE' : 'PENDING_APPROVAL';
        const result = db
          .prepare(
            `INSERT INTO bookings (trip_request_id, vehicle_id, booked_by, purpose, start_time, end_time, buffer_minutes, status)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(trip_request_id ? Number(trip_request_id) : null, Number(vehicle_id), user.id, purpose || 'Reserved Vehicle Slot', start_time, end_time, buf, initialStatus);

        const row = db.prepare('SELECT * FROM bookings WHERE id = ?').get(Number(result.lastInsertRowid));
        recordAudit(db, user, 'BOOKING_CREATED', 'BOOKING', Number(result.lastInsertRowid), null, row);
        return row;
      });

      res.status(201).json({ booking });
    } catch (err) {
      const status = (err as Error & { status?: number }).status || 400;
      res.status(status).json({ error: (err as Error).message });
    }
  });

  app.patch('/api/bookings/:id', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const bookingId = Number(req.params.id);
    const prev = db.prepare('SELECT * FROM bookings WHERE id = ?').get(bookingId) as
      | {
          id: number;
          trip_request_id: number | null;
          vehicle_id: number;
          booked_by: number;
          purpose: string;
          start_time: string;
          end_time: string;
          buffer_minutes: number;
          status: string;
        }
      | undefined;

    if (!prev) {
      res.status(404).json({ error: 'Booking not found' });
      return;
    }

    const linkedTrip = prev.trip_request_id
      ? (db.prepare('SELECT department_id FROM trip_requests WHERE id = ?').get(prev.trip_request_id) as { department_id: number } | undefined)
      : undefined;
    const bookerRow = !linkedTrip
      ? (db.prepare('SELECT department_id FROM users WHERE id = ?').get(prev.booked_by) as { department_id: number } | undefined)
      : undefined;
    const bookingDeptId = linkedTrip?.department_id ?? bookerRow?.department_id ?? null;
    const isSameDeptAdminBooking =
      isDepartmentAdminUser(user) && bookingDeptId !== null && Number(bookingDeptId) === Number(user.department_id);

    if (!isPrivilegedRole(user) && prev.booked_by !== user.id && !isSameDeptAdminBooking) {
      recordAudit(db, user, 'PERMISSION_DENIED', 'BOOKING', bookingId);
      res.status(403).json({ error: 'Forbidden (AUTH-05)' });
      return;
    }

    const nextStart = req.body?.start_time || prev.start_time;
    const nextEnd = req.body?.end_time || prev.end_time;
    const nextPurpose = req.body?.purpose || prev.purpose;
    const nextStatus = req.body?.status || prev.status;

    if (nextStatus === 'CANCELLED' && prev.booked_by !== user.id && !isSameDeptAdminBooking) {
      recordAudit(db, user, 'UNAUTHORIZED_BOOKING_CANCEL_REFUSED', 'BOOKING', bookingId);
      res.status(403).json({ error: 'Only the requester (pemesan) or their Department Admin can cancel this booking.' });
      return;
    }

    try {
      const updated = runInTransaction(db, () => {
        if (nextStatus !== 'CANCELLED') {
          const conflict = checkVehicleConflict(db, prev.vehicle_id, nextStart, nextEnd, bookingId, undefined, prev.buffer_minutes);
          if (conflict.hasConflict) {
            const err = new Error(conflict.reason || 'Booking overlap');
            (err as Error & { status?: number }).status = 409;
            throw err;
          }
        }

        db.prepare(
          `UPDATE bookings
           SET purpose = ?, start_time = ?, end_time = ?, status = ?, cancellation_reason = ?, updated_at = datetime('now')
           WHERE id = ?`
        ).run(nextPurpose, nextStart, nextEnd, nextStatus, req.body?.cancellation_reason ?? null, bookingId);

        if (nextStatus === 'CANCELLED') {
          db.prepare('UPDATE assignments SET is_current = 0 WHERE booking_id = ?').run(bookingId);
          if (prev.trip_request_id) {
            db.prepare('UPDATE assignments SET is_current = 0 WHERE trip_request_id = ?').run(prev.trip_request_id);
            db.prepare(
              `UPDATE trip_requests
               SET status = CASE WHEN status IN ('PENDING_APPROVAL', 'APPROVED') THEN 'CANCELLED' ELSE status END,
                   updated_at = datetime('now')
               WHERE id = ?`
            ).run(prev.trip_request_id);
          }
        }

        const nextRow = db.prepare('SELECT * FROM bookings WHERE id = ?').get(bookingId);
        db.prepare(
          `INSERT INTO booking_history (booking_id, changed_by, action, previous_values_json, new_values_json)
           VALUES (?, ?, ?, ?, ?)`
        ).run(bookingId, user.id, nextStatus === 'CANCELLED' ? 'CANCELLED' : 'UPDATED', JSON.stringify(prev), JSON.stringify(nextRow));

        recordAudit(db, user, 'BOOKING_UPDATED', 'BOOKING', bookingId, prev, nextRow);
        return nextRow;
      });

      if (prev.trip_request_id && nextStatus === 'CANCELLED') {
        broadcastTripUpdate(db, prev.trip_request_id, 'TRIP_UPDATED', { status: 'CANCELLED' });
      }
      const history = db.prepare('SELECT * FROM booking_history WHERE booking_id = ? ORDER BY id ASC').all(bookingId);
      res.json({ booking: updated, history });
    } catch (err) {
      const status = (err as Error & { status?: number }).status || 400;
      res.status(status).json({ error: (err as Error).message });
    }
  });

  app.get('/api/bookings/:id/history', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    const bookingId = Number(req.params.id);
    const history = db.prepare('SELECT * FROM booking_history WHERE booking_id = ? ORDER BY id ASC').all(bookingId);
    res.json({ history });
  });

  // Vehicle & Driver Assignments (ASN-01 to ASN-07)
  app.get('/api/assignments', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const tripRequestId = req.query.trip_request_id ? Number(req.query.trip_request_id) : null;
    const rows = tripRequestId
      ? db
          .prepare(
            `SELECT a.*, dp.full_name as driver_name, v.registration_plate, u.nickname as assigned_by_name
             FROM assignments a
             JOIN driver_profiles dp ON dp.id = a.driver_profile_id
             JOIN vehicles v ON v.id = a.vehicle_id
             JOIN users u ON u.id = a.assigned_by
             WHERE a.trip_request_id = ?
             ${user.role === 'DRV' ? `AND a.driver_profile_id = ${Number(user.driver_profile_id ?? -1)}` : ''}
             ORDER BY a.id ASC`
          )
          .all(tripRequestId)
      : user.role === 'DRV'
      ? db
          .prepare(
            `SELECT a.*, dp.full_name as driver_name, v.registration_plate, u.nickname as assigned_by_name
             FROM assignments a
             JOIN driver_profiles dp ON dp.id = a.driver_profile_id
             JOIN vehicles v ON v.id = a.vehicle_id
             JOIN users u ON u.id = a.assigned_by
             WHERE a.driver_profile_id = ?
             ORDER BY a.id DESC`
          )
          .all(user.driver_profile_id ?? -1)
      : db
          .prepare(
            `SELECT a.*, dp.full_name as driver_name, v.registration_plate, u.nickname as assigned_by_name
             FROM assignments a
             JOIN driver_profiles dp ON dp.id = a.driver_profile_id
             JOIN vehicles v ON v.id = a.vehicle_id
             JOIN users u ON u.id = a.assigned_by
             ORDER BY a.id DESC`
          )
          .all();

    res.json({ assignments: rows });
  });

  app.post('/api/assignments', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const { trip_request_id, booking_id, vehicle_id, driver_profile_id, effective_start, effective_end, reason } = req.body ?? {};

    if (!vehicle_id || !driver_profile_id || !effective_start || !effective_end) {
      res.status(400).json({ error: 'vehicle_id, driver_profile_id, effective_start, and effective_end are required (ASN-01)' });
      return;
    }

    try {
      const resultPayload = runInTransaction(db, () => {
        const linkedBooking =
          !booking_id && trip_request_id
            ? (db.prepare("SELECT id FROM bookings WHERE trip_request_id = ? AND status != 'CANCELLED' ORDER BY id DESC LIMIT 1").get(Number(trip_request_id)) as
                | { id: number }
                | undefined)
            : undefined;
        const resolvedBookingId = booking_id ? Number(booking_id) : linkedBooking?.id ?? null;

        // ASN-05: Check that vehicle does not have an overlapping active booking for a different trip
        const vConflict = checkVehicleConflict(
          db,
          Number(vehicle_id),
          effective_start,
          effective_end,
          resolvedBookingId ?? undefined,
          trip_request_id ? Number(trip_request_id) : undefined,
          0
        );
        if (vConflict.hasConflict) {
          const err = new Error(vConflict.reason || 'Vehicle conflict (ASN-05)');
          (err as Error & { status?: number }).status = 409;
          throw err;
        }

        // ASN-03 & ASN-06: Check driver eligibility and driver overlap
        const dConflict = checkDriverConflict(
          db,
          Number(driver_profile_id),
          effective_start,
          effective_end,
          trip_request_id ? Number(trip_request_id) : undefined,
          resolvedBookingId ?? undefined
        );
        if (dConflict.hasConflict) {
          const err = new Error(dConflict.reason || 'Driver conflict (ASN-03)');
          (err as Error & { status?: number }).status = 409;
          throw err;
        }

        // ASN-04: Preserve earlier assignment records by marking them is_current = 0 and inserting a new record
        if (trip_request_id) {
          db.prepare('UPDATE assignments SET is_current = 0 WHERE trip_request_id = ?').run(Number(trip_request_id));
          db.prepare("UPDATE trip_requests SET vehicle_id = ?, updated_at = datetime('now') WHERE id = ?").run(Number(vehicle_id), Number(trip_request_id));
        }
        if (resolvedBookingId) {
          db.prepare('UPDATE assignments SET is_current = 0 WHERE booking_id = ?').run(resolvedBookingId);
        }

        const ins = db
          .prepare(
            `INSERT INTO assignments (
              trip_request_id, booking_id, vehicle_id, driver_profile_id, assigned_by, reason, effective_start, effective_end, is_current, acknowledged_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, datetime('now'))`
          )
          .run(
            trip_request_id ? Number(trip_request_id) : null,
            resolvedBookingId,
            Number(vehicle_id),
            Number(driver_profile_id),
            user.id,
            reason ? String(reason).trim() : 'Vehicle and driver assigned',
            effective_start,
            effective_end
          );

        const newId = Number(ins.lastInsertRowid);
        const created = db.prepare('SELECT * FROM assignments WHERE id = ?').get(newId);
        recordAudit(db, user, 'ASSIGNMENT_RECORDED', 'ASSIGNMENT', newId, null, created);

        const drvRow = db.prepare('SELECT user_id FROM driver_profiles WHERE id = ?').get(Number(driver_profile_id)) as { user_id: number } | undefined;
        return { created, driverUserId: drvRow?.user_id ?? null, newId };
      });

      if (resultPayload.driverUserId) {
        sendUserNotification(db, {
          userId: resultPayload.driverUserId,
          triggerType: 'DISPATCH_ORDER_ASSIGNED',
          title: 'New Dispatch Assignment',
          body: `You have been assigned to vehicle #${vehicle_id} from ${effective_start} to ${effective_end}.`,
          relatedEntityType: 'ASSIGNMENT',
          relatedEntityId: resultPayload.newId,
        });
      }

      res.status(201).json({ assignment: resultPayload.created });
    } catch (err) {
      const status = (err as Error & { status?: number }).status || 400;
      res.status(status).json({ error: (err as Error).message });
    }
  });

  // ============================================================================
  // 6. DRIVER PWA OPERATIONAL ACTIONS (TRP-01 to TRP-11)
  // ============================================================================

  app.get('/api/driver/dispatches', requireAuth, requireRoles(['DRV', 'ADM', 'FM']), (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    if (user.role === 'DRV' && (user.driver_kind === 'SHUTTLE_BUS' || !user.driver_profile_id)) {
      res.json({ dispatches: [] });
      return;
    }
    const filterDriverProfileId = user.role === 'DRV' ? user.driver_profile_id : req.query.driver_profile_id ? Number(req.query.driver_profile_id) : null;

    const query = `
      SELECT a.id as assignment_id, a.trip_request_id, a.booking_id, a.vehicle_id, a.driver_profile_id,
             a.effective_start, a.effective_end, a.acknowledged_at, a.reason as assignment_reason,
             tr.purpose, tr.origin, tr.destination, tr.origin_lat, tr.origin_lon, tr.dest_lat, tr.dest_lon,
             tr.passenger_count, tr.notes, tr.status as trip_status,
             tr.reservation_type, tr.return_pickup_time,
             tr.start_odometer, tr.end_odometer, tr.distance_km,
             tr.commute_type, tr.gps_verified, tr.gps_verification_note,
             tr.actual_start_time, tr.actual_end_time,
             v.registration_plate, v.make, v.model, v.car_type, v.energy_type, v.current_odometer, v.battery_percent, v.last_parking_spot,
             u.nickname as requester_name, d.name as department_name
      FROM assignments a
      LEFT JOIN trip_requests tr ON tr.id = a.trip_request_id
      JOIN vehicles v ON v.id = a.vehicle_id
      LEFT JOIN users u ON u.id = tr.requester_id
      LEFT JOIN departments d ON d.id = tr.department_id
      WHERE a.is_current = 1
      ${user.role === 'DRV' ? "AND (a.trip_request_id IS NULL OR tr.status IN ('APPROVED', 'IN_PROGRESS', 'COMPLETED'))" : ''}
      ${filterDriverProfileId ? 'AND a.driver_profile_id = ?' : ''}
      ORDER BY a.effective_start DESC
    `;

    const rawDispatches = (filterDriverProfileId ? db.prepare(query).all(filterDriverProfileId) : db.prepare(query).all()) as Array<Record<string, unknown>>;
    const dispatches = rawDispatches.map((d) => ({
      ...d,
      stops: d.trip_request_id ? getTripStops(db, Number(d.trip_request_id)) : [],
    }));
    res.json({ dispatches });
  });

  // ============================================================================
  // 6B. DRIVER SMART COMMUTE (HOME <-> SAMSUNG FACTORY SEIN-P) & TOLL TRACKING
  // ============================================================================
  const SAMSUNG_FACTORY_SEINP = {
    name: 'Samsung Electronics Indonesia Factory (SEIN-P)',
    address: 'Jl. Jababeka Raya Blok F. 29 No.31, Harja Mekar, Kec. Cikarang Utara, Kabupaten Bekasi, Jawa Barat 17530',
    lat: -6.288812,
    lon: 107.134738,
    geofenceRadiusMeters: 500,
  };
  const HOME_GEOFENCE_RADIUS_METERS = 500;

  const formatDistLabel = (meters: number) =>
    meters >= 1000 ? `${(meters / 1000).toFixed(1)} km` : `${meters} m`;

  const haversineMeters = (lat1: number, lon1: number, lat2: number, lon2: number): number => {
    const toRad = (deg: number) => (deg * Math.PI) / 180;
    const R = 6371000;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
  };

  const resolveDriverForCommute = (db: ReturnType<typeof getDb>, user: NonNullable<Request['user']>, explicitDriverId?: number) => {
    const targetId =
      (user.role === 'ADM' || user.role === 'FM') && explicitDriverId
        ? explicitDriverId
        : user.driver_profile_id ?? null;
    const dp = targetId
      ? (db.prepare('SELECT * FROM driver_profiles WHERE id = ?').get(targetId) as any)
      : (db.prepare('SELECT * FROM driver_profiles WHERE user_id = ?').get(user.id) as any);
    return dp || null;
  };

  const resolveDriverVehicle = (db: ReturnType<typeof getDb>, driverProfileId: number, explicitVehicleId?: number) => {
    if (explicitVehicleId) {
      const v = db.prepare('SELECT * FROM vehicles WHERE id = ?').get(explicitVehicleId) as any;
      if (v) return v;
    }
    const dedicated = db.prepare('SELECT * FROM vehicles WHERE default_driver_id = ? ORDER BY id ASC LIMIT 1').get(driverProfileId) as any;
    if (dedicated) return dedicated;
    const recentAsn = db
      .prepare(
        `SELECT v.* FROM assignments a JOIN vehicles v ON v.id = a.vehicle_id
         WHERE a.driver_profile_id = ? ORDER BY a.id DESC LIMIT 1`
      )
      .get(driverProfileId) as any;
    if (recentAsn) return recentAsn;
    return (db.prepare('SELECT * FROM vehicles ORDER BY id ASC LIMIT 1').get() as any) || null;
  };

  const getJakartaTodayDatePrefix = () => {
    // WIB (UTC+7) YYYY-MM-DD for accurate Indonesian workday boundary
    const wib = new Date(Date.now() + 7 * 3600_000);
    return wib.toISOString().slice(0, 10);
  };

  app.get('/api/driver/commute/today', requireAuth, requireRoles(['DRV', 'ADM', 'FM']), blockShuttleDriverFromCompanyCar, (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const dp = resolveDriverForCommute(db, user, req.query.driver_id ? Number(req.query.driver_id) : undefined);
    if (!dp) {
      res.json({
        driver: null,
        factory: SAMSUNG_FACTORY_SEINP,
        activeCommute: null,
        todayCommuteIn: null,
        todayCommuteOut: null,
        tollInLogged: false,
        tollOutLogged: false,
      });
      return;
    }

    const todayStr = getJakartaTodayDatePrefix();
    const commuteRows = db
      .prepare(
        `SELECT tr.*, v.registration_plate, v.make, v.model, v.energy_type
         FROM trip_requests tr
         JOIN assignments a ON a.trip_request_id = tr.id AND a.is_current = 1
         JOIN vehicles v ON v.id = tr.vehicle_id
         WHERE a.driver_profile_id = ?
           AND tr.commute_type IN ('COMMUTE_TO_FACTORY', 'COMMUTE_TO_HOME')
         ORDER BY tr.id DESC
         LIMIT 20`
      )
      .all(dp.id) as any[];

    const isSameWibDay = (iso?: string | null) => {
      if (!iso) return false;
      const ms = new Date(iso).getTime();
      if (Number.isNaN(ms)) return false;
      const wib = new Date(ms + 7 * 3600_000);
      return wib.toISOString().slice(0, 10) === todayStr;
    };

    const activeCommute = commuteRows.find((r) => r.status === 'IN_PROGRESS') || null;
    const todayCommuteIn = commuteRows.find((r) => r.commute_type === 'COMMUTE_TO_FACTORY' && isSameWibDay(r.start_time || r.created_at)) || null;
    const todayCommuteOut = commuteRows.find((r) => r.commute_type === 'COMMUTE_TO_HOME' && isSameWibDay(r.start_time || r.created_at)) || null;

    const hasTollForTrip = (tripId?: number | null) => {
      if (!tripId) return false;
      const row = db
        .prepare("SELECT id FROM expenses WHERE trip_request_id = ? AND LOWER(category) = 'toll' LIMIT 1")
        .get(tripId) as { id: number } | undefined;
      return Boolean(row);
    };

    const pendingHomeRequest = db
      .prepare(
        `SELECT * FROM driver_home_change_requests
         WHERE driver_profile_id = ? AND overall_status IN ('PENDING_FM', 'PENDING_HWS')
         ORDER BY id DESC LIMIT 1`
      )
      .get(dp.id) || null;

    const rawActiveStandby = db
      .prepare(
        `SELECT r.*, v.registration_plate as vehicle_plate, (v.make || ' ' || v.model) as vehicle_label
         FROM driver_standby_requests r
         LEFT JOIN vehicles v ON v.id = r.vehicle_id
         WHERE r.driver_profile_id = ? AND r.status = 'ACTIVE'
         ORDER BY r.id DESC LIMIT 1`
      )
      .get(dp.id) as any;
    const activeStandby = rawActiveStandby ? enrichStandbyRequestRow(db, rawActiveStandby) : null;

    const pendingStandby = db
      .prepare(
        `SELECT * FROM driver_standby_requests
         WHERE driver_profile_id = ? AND status = 'PENDING_HWS'
         ORDER BY id DESC LIMIT 1`
      )
      .get(dp.id) || null;

    res.json({
      driver: {
        id: dp.id,
        full_name: dp.full_name,
        home_address: dp.home_address || null,
        home_lat: dp.home_lat ?? null,
        home_lon: dp.home_lon ?? null,
        home_verified: Number(dp.home_verified || 0),
        commute_status: dp.commute_status || 'OFFLINE',
        last_commute_in_at: dp.last_commute_in_at || null,
        last_commute_out_at: dp.last_commute_out_at || null,
        is_standby_blocked: Number(dp.is_standby_blocked || 0),
        standby_purpose: dp.standby_purpose || null,
        standby_expense_limit: Number(dp.standby_expense_limit || 0),
        standby_request_id: dp.standby_request_id ?? null,
        standby_until: dp.standby_until || null,
      },
      pendingHomeRequest,
      activeStandby,
      pendingStandby,
      factory: SAMSUNG_FACTORY_SEINP,
      activeCommute,
      todayCommuteIn,
      todayCommuteOut,
      tollInLogged: hasTollForTrip(todayCommuteIn?.id),
      tollOutLogged: hasTollForTrip(todayCommuteOut?.id),
    });
  });

  app.post('/api/driver/commute/start', requireAuth, requireRoles(['DRV', 'ADM', 'FM']), blockShuttleDriverFromCompanyCar, (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const { direction, lat, lon, vehicle_id, driver_id } = req.body ?? {};
    const normDir = String(direction || '').toUpperCase();
    if (normDir !== 'TO_FACTORY' && normDir !== 'TO_HOME') {
      res.status(400).json({ error: "direction must be 'TO_FACTORY' or 'TO_HOME'" });
      return;
    }

    const dp = resolveDriverForCommute(db, user, driver_id ? Number(driver_id) : undefined);
    if (!dp) {
      res.status(404).json({ error: 'Driver profile not found' });
      return;
    }

    const commuteType = normDir === 'TO_FACTORY' ? 'COMMUTE_TO_FACTORY' : 'COMMUTE_TO_HOME';

    // Idempotent: if there is already an active IN_PROGRESS commute order in the same direction, return it
    const existingActive = db
      .prepare(
        `SELECT tr.*, v.registration_plate, v.make, v.model, v.energy_type
         FROM trip_requests tr
         JOIN assignments a ON a.trip_request_id = tr.id AND a.is_current = 1
         JOIN vehicles v ON v.id = tr.vehicle_id
         WHERE a.driver_profile_id = ? AND tr.commute_type = ? AND tr.status = 'IN_PROGRESS'
         ORDER BY tr.id DESC LIMIT 1`
      )
      .get(dp.id, commuteType) as any;

    if (existingActive) {
      res.json({ commute: existingActive, already_active: true });
      return;
    }

    const veh = resolveDriverVehicle(db, dp.id, vehicle_id ? Number(vehicle_id) : undefined);
    if (!veh) {
      res.status(400).json({ error: 'No operational vehicle assigned to this driver yet.' });
      return;
    }

    const hasHomePin = dp.home_lat != null && dp.home_lon != null && !Number.isNaN(Number(dp.home_lat)) && !Number.isNaN(Number(dp.home_lon));
    const isHomeApproved = hasHomePin && Number(dp.home_verified || 0) === 1;
    if (!isHomeApproved) {
      res.status(400).json({
        error: 'Titik Rumah (Starting Point) Anda belum disetujui FM & Head of WS. Silakan daftarkan titik rumah terlebih dahulu.',
        code: 'HOME_BASE_NOT_APPROVED',
      });
      return;
    }

    const startLat = lat !== undefined && lat !== null && !Number.isNaN(Number(lat)) ? Number(lat) : null;
    const startLon = lon !== undefined && lon !== null && !Number.isNaN(Number(lon)) ? Number(lon) : null;

    // Strict 500m GPS check when departing from Home Base (TO_FACTORY)
    if (normDir === 'TO_FACTORY') {
      if (startLat == null || startLon == null) {
        res.status(400).json({
          error: 'GPS aktif wajib menyala untuk mulai berangkat dari titik rumah terdaftar.',
          code: 'GPS_REQUIRED',
        });
        return;
      }
      const distFromHome = haversineMeters(startLat, startLon, Number(dp.home_lat), Number(dp.home_lon));
      if (distFromHome > HOME_GEOFENCE_RADIUS_METERS) {
        res.status(400).json({
          error: `Lokasi GPS Anda masih ${formatDistLabel(distFromHome)} dari titik rumah terdaftar. Berangkat kerja hanya bisa dimulai dalam radius ${HOME_GEOFENCE_RADIUS_METERS}m dari titik rumah.`,
          code: 'OUTSIDE_HOME_GEOFENCE',
          distance_meters: distFromHome,
          max_radius_meters: HOME_GEOFENCE_RADIUS_METERS,
        });
        return;
      }
    }

    const homeLabel = dp.home_address ? `Rumah Driver (${dp.home_address})` : `Rumah Driver (${dp.full_name})`;
    const originName = normDir === 'TO_FACTORY' ? homeLabel : SAMSUNG_FACTORY_SEINP.name;
    const destName = normDir === 'TO_FACTORY' ? SAMSUNG_FACTORY_SEINP.name : homeLabel;
    const origLat = normDir === 'TO_FACTORY' ? Number(dp.home_lat) : SAMSUNG_FACTORY_SEINP.lat;
    const origLon = normDir === 'TO_FACTORY' ? Number(dp.home_lon) : SAMSUNG_FACTORY_SEINP.lon;
    const destLat = normDir === 'TO_FACTORY' ? SAMSUNG_FACTORY_SEINP.lat : Number(dp.home_lat);
    const destLon = normDir === 'TO_FACTORY' ? SAMSUNG_FACTORY_SEINP.lon : Number(dp.home_lon);

    // Evaluate departure GPS geofence check
    let startGpsNote = 'GPS awal tidak tersedia';
    if (startLat != null && startLon != null) {
      if (normDir === 'TO_FACTORY' && hasHomePin) {
        const dist = haversineMeters(startLat, startLon, Number(dp.home_lat), Number(dp.home_lon));
        startGpsNote = dist <= HOME_GEOFENCE_RADIUS_METERS ? `Berangkat dari Rumah (${dist}m)` : `Berangkat ${dist}m dari Rumah`;
      } else if (normDir === 'TO_HOME') {
        const dist = haversineMeters(startLat, startLon, SAMSUNG_FACTORY_SEINP.lat, SAMSUNG_FACTORY_SEINP.lon);
        startGpsNote = dist <= SAMSUNG_FACTORY_SEINP.geofenceRadiusMeters ? `Berangkat dari SEIN-P (${dist}m)` : `Berangkat ${dist}m dari SEIN-P`;
      } else {
        startGpsNote = 'GPS berangkat tercatat';
      }
    }

    const nowIso = new Date().toISOString();
    const estEndIso = new Date(Date.now() + 90 * 60_000).toISOString();
    const purpose =
      normDir === 'TO_FACTORY'
        ? 'Berangkat Kerja (Home → Samsung Factory SEIN-P)'
        : 'Pulang Kerja (Samsung Factory SEIN-P → Rumah)';

    const drvUserRow = db.prepare('SELECT id, department_id FROM users WHERE id = ?').get(dp.user_id) as
      | { id: number; department_id: number | null }
      | undefined;
    const deptId = drvUserRow?.department_id ?? findDriverGroupId(db) ?? 1;

    const insTrip = db
      .prepare(
        `INSERT INTO trip_requests (
          requester_id, department_id, vehicle_id, preferred_driver_id,
          passenger_nickname, purpose, origin, destination,
          origin_lat, origin_lon, dest_lat, dest_lon,
          start_time, end_time, passenger_count, status,
          actual_start_time, reservation_type, commute_type,
          gps_verified, gps_verification_note, commute_start_lat, commute_start_lon
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'IN_PROGRESS', ?, 'ONE_WAY', ?, 0, ?, ?, ?)`
      )
      .run(
        dp.user_id,
        deptId,
        veh.id,
        dp.id,
        dp.full_name,
        purpose,
        originName,
        destName,
        origLat,
        origLon,
        destLat,
        destLon,
        nowIso,
        estEndIso,
        nowIso,
        commuteType,
        startGpsNote,
        startLat,
        startLon
      );
    const tripId = Number(insTrip.lastInsertRowid);

    db.prepare(
      `INSERT INTO assignments (
        trip_request_id, booking_id, vehicle_id, driver_profile_id,
        assigned_by, effective_start, effective_end, acknowledged_at, is_current, reason
      ) VALUES (?, NULL, ?, ?, ?, ?, ?, datetime('now'), 1, ?)`
    ).run(tripId, veh.id, dp.id, user.id, nowIso, estEndIso, purpose);

    const nextCommuteStatus = normDir === 'TO_FACTORY' ? 'COMMUTING_TO_FACTORY' : 'COMMUTING_TO_HOME';
    db.prepare("UPDATE driver_profiles SET commute_status = ?, updated_at = datetime('now') WHERE id = ?").run(
      nextCommuteStatus,
      dp.id
    );

    const created = db
      .prepare(
        `SELECT tr.*, v.registration_plate, v.make, v.model, v.energy_type
         FROM trip_requests tr
         JOIN vehicles v ON v.id = tr.vehicle_id
         WHERE tr.id = ?`
      )
      .get(tripId);

    recordAudit(db, user, 'DRIVER_COMMUTE_STARTED', 'TRIP_REQUEST', tripId, null, {
      commute_type: commuteType,
      driver_profile_id: dp.id,
      vehicle_id: veh.id,
      gps_start_note: startGpsNote,
    });
    broadcastTripUpdate(db, tripId, 'COMMUTE_STARTED');

    res.status(201).json({
      commute: created,
      commute_status: nextCommuteStatus,
      gps_start_note: startGpsNote,
    });
  });

  app.post('/api/driver/commute/:id/confirm-arrival', requireAuth, requireRoles(['DRV', 'ADM', 'FM']), blockShuttleDriverFromCompanyCar, (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const tripId = Number(req.params.id);
    const { lat, lon } = req.body ?? {};

    const trip = db.prepare('SELECT * FROM trip_requests WHERE id = ?').get(tripId) as any;
    if (!trip || !['COMMUTE_TO_FACTORY', 'COMMUTE_TO_HOME'].includes(String(trip.commute_type || ''))) {
      res.status(404).json({ error: 'Commute order not found' });
      return;
    }

    const asn = db.prepare('SELECT * FROM assignments WHERE trip_request_id = ? AND is_current = 1').get(tripId) as any;
    if (user.role === 'DRV' && asn && user.driver_profile_id && Number(asn.driver_profile_id) !== Number(user.driver_profile_id)) {
      res.status(403).json({ error: 'This commute order does not belong to your driver profile.' });
      return;
    }

    const dp = asn
      ? (db.prepare('SELECT * FROM driver_profiles WHERE id = ?').get(asn.driver_profile_id) as any)
      : resolveDriverForCommute(db, user);

    const arrLat = lat !== undefined && lat !== null && !Number.isNaN(Number(lat)) ? Number(lat) : null;
    const arrLon = lon !== undefined && lon !== null && !Number.isNaN(Number(lon)) ? Number(lon) : null;

    if (arrLat == null || arrLon == null) {
      res.status(400).json({
        error: 'GPS aktif wajib menyala untuk konfirmasi tiba.',
        code: 'GPS_REQUIRED',
      });
      return;
    }

    const isToFactory = trip.commute_type === 'COMMUTE_TO_FACTORY';
    const hasHomePin = dp && dp.home_lat != null && dp.home_lon != null;

    if (isToFactory) {
      const dEnd = haversineMeters(arrLat, arrLon, SAMSUNG_FACTORY_SEINP.lat, SAMSUNG_FACTORY_SEINP.lon);
      if (dEnd > SAMSUNG_FACTORY_SEINP.geofenceRadiusMeters) {
        res.status(400).json({
          error: `Lokasi GPS Anda masih ${formatDistLabel(dEnd)} dari Samsung Factory (SEIN-P). Konfirmasi tiba hanya dapat dilakukan setelah GPS berada di area Samsung Factory (radius ${SAMSUNG_FACTORY_SEINP.geofenceRadiusMeters}m).`,
          code: 'OUTSIDE_FACTORY_GEOFENCE',
          distance_meters: dEnd,
          max_radius_meters: SAMSUNG_FACTORY_SEINP.geofenceRadiusMeters,
        });
        return;
      }
    } else {
      if (!hasHomePin) {
        res.status(400).json({ error: 'Titik rumah driver belum terdaftar.', code: 'HOME_BASE_NOT_APPROVED' });
        return;
      }
      const dEnd = haversineMeters(arrLat, arrLon, Number(dp.home_lat), Number(dp.home_lon));
      if (dEnd > HOME_GEOFENCE_RADIUS_METERS) {
        res.status(400).json({
          error: `Lokasi GPS Anda masih ${formatDistLabel(dEnd)} dari titik rumah terdaftar. Konfirmasi tiba pulang hanya dapat dilakukan setelah GPS berada di titik rumah (radius ${HOME_GEOFENCE_RADIUS_METERS}m).`,
          code: 'OUTSIDE_HOME_GEOFENCE',
          distance_meters: dEnd,
          max_radius_meters: HOME_GEOFENCE_RADIUS_METERS,
        });
        return;
      }
    }

    let startOk = false;
    let endOk = true;
    const notes: string[] = [];

    if (trip.commute_start_lat != null && trip.commute_start_lon != null) {
      if (isToFactory && hasHomePin) {
        const dStart = haversineMeters(Number(trip.commute_start_lat), Number(trip.commute_start_lon), Number(dp.home_lat), Number(dp.home_lon));
        startOk = dStart <= HOME_GEOFENCE_RADIUS_METERS;
        notes.push(`Start: ${dStart}m dari Rumah`);
      } else if (!isToFactory) {
        const dStart = haversineMeters(
          Number(trip.commute_start_lat),
          Number(trip.commute_start_lon),
          SAMSUNG_FACTORY_SEINP.lat,
          SAMSUNG_FACTORY_SEINP.lon
        );
        startOk = dStart <= SAMSUNG_FACTORY_SEINP.geofenceRadiusMeters;
        notes.push(`Start: ${dStart}m dari SEIN-P`);
      }
    }

    if (isToFactory) {
      const dEnd = haversineMeters(arrLat, arrLon, SAMSUNG_FACTORY_SEINP.lat, SAMSUNG_FACTORY_SEINP.lon);
      endOk = dEnd <= SAMSUNG_FACTORY_SEINP.geofenceRadiusMeters;
      notes.push(`Tiba: ${dEnd}m dari SEIN-P`);
    } else if (hasHomePin) {
      const dEnd = haversineMeters(arrLat, arrLon, Number(dp.home_lat), Number(dp.home_lon));
      endOk = dEnd <= HOME_GEOFENCE_RADIUS_METERS;
      notes.push(`Tiba: ${dEnd}m dari Rumah`);
    }

    const gpsVerified = endOk && (startOk || trip.commute_start_lat == null || !isToFactory) ? 1 : 0;
    const gpsNote = `GPS Terverifikasi ✓ (${notes.join(' → ')})`;

    const arrivalIso = new Date().toISOString();
    db.prepare(
      `UPDATE trip_requests
       SET status = 'COMPLETED',
           actual_end_time = ?,
           end_time = ?,
           gps_verified = ?,
           gps_verification_note = ?,
           commute_end_lat = ?,
           commute_end_lon = ?,
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(arrivalIso, arrivalIso, gpsVerified, gpsNote, arrLat, arrLon, tripId);

    const nextStatus = isToFactory ? 'AT_FACTORY_ONLINE' : 'OFFLINE';
    if (dp) {
      if (isToFactory) {
        db.prepare(
          "UPDATE driver_profiles SET commute_status = 'AT_FACTORY_ONLINE', last_commute_in_at = ?, updated_at = datetime('now') WHERE id = ?"
        ).run(arrivalIso, dp.id);
      } else {
        db.prepare(
          "UPDATE driver_profiles SET commute_status = 'OFFLINE', last_commute_out_at = ?, updated_at = datetime('now') WHERE id = ?"
        ).run(arrivalIso, dp.id);
      }
    }

    const updated = db
      .prepare(
        `SELECT tr.*, v.registration_plate, v.make, v.model, v.energy_type
         FROM trip_requests tr
         JOIN vehicles v ON v.id = tr.vehicle_id
         WHERE tr.id = ?`
      )
      .get(tripId);

    recordAudit(db, user, 'DRIVER_COMMUTE_ARRIVED', 'TRIP_REQUEST', tripId, null, {
      commute_type: trip.commute_type,
      arrival_time: arrivalIso,
      gps_verified: gpsVerified,
      gps_verification_note: gpsNote,
      next_status: nextStatus,
    });
    broadcastTripUpdate(db, tripId, 'COMMUTE_ARRIVED');

    res.json({
      confirmed: true,
      commute: updated,
      arrival_time: arrivalIso,
      gps_verified: gpsVerified,
      gps_verification_note: gpsNote,
      next_status: nextStatus,
    });
  });

  app.post('/api/driver/commute/status', requireAuth, requireRoles(['DRV', 'ADM', 'FM']), blockShuttleDriverFromCompanyCar, (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const { commute_status, driver_id } = req.body ?? {};
    const norm = String(commute_status || '').toUpperCase();
    if (!['OFFLINE', 'AT_FACTORY_ONLINE'].includes(norm)) {
      res.status(400).json({ error: "commute_status must be 'OFFLINE' or 'AT_FACTORY_ONLINE'" });
      return;
    }
    const dp = resolveDriverForCommute(db, user, driver_id ? Number(driver_id) : undefined);
    if (!dp) {
      res.status(404).json({ error: 'Driver profile not found' });
      return;
    }
    db.prepare("UPDATE driver_profiles SET commute_status = ?, updated_at = datetime('now') WHERE id = ?").run(norm, dp.id);
    res.json({ ok: true, commute_status: norm });
  });

  // TRP-02: Acknowledge assignment
  app.post('/api/driver/trips/:id/acknowledge', requireAuth, requireRoles(['DRV', 'ADM', 'FM']), blockShuttleDriverFromCompanyCar, (req: Request, res: Response) => {
    const db = getDb();
    const tripId = Number(req.params.id);
    const asn = db.prepare('SELECT * FROM assignments WHERE trip_request_id = ? AND is_current = 1').get(tripId) as
      | { id: number; driver_profile_id: number }
      | undefined;

    if (!asn) {
      res.status(404).json({ error: 'Active assignment for this trip not found' });
      return;
    }

    if (req.user!.role === 'DRV' && asn.driver_profile_id !== req.user!.driver_profile_id) {
      res.status(403).json({ error: 'This trip is not assigned to your driver profile (TRP-01)' });
      return;
    }

    db.prepare("UPDATE assignments SET acknowledged_at = datetime('now') WHERE id = ?").run(asn.id);
    db.prepare(
      `INSERT INTO trip_events (trip_request_id, assignment_id, driver_user_id, event_type, notes)
       VALUES (?, ?, ?, 'ACKNOWLEDGED', 'Driver acknowledged dispatch order')`
    ).run(tripId, asn.id, req.user!.id);

    recordAudit(db, req.user, 'DISPATCH_ACKNOWLEDGED', 'TRIP_REQUEST', tripId);
    broadcastTripUpdate(db, tripId, 'TRIP_ACKNOWLEDGED');
    res.json({ acknowledged: true, acknowledged_at: new Date().toISOString() });
  });

  // TRP-03 & TRP-04: Start trip and record start odometer
  app.post('/api/driver/trips/:id/start', requireAuth, requireRoles(['DRV', 'ADM', 'FM']), blockShuttleDriverFromCompanyCar, (req: Request, res: Response) => {
    const db = getDb();
    const tripId = Number(req.params.id);
    const { start_odometer, battery_percent, override_reason } = req.body ?? {};

    const trip = db.prepare('SELECT * FROM trip_requests WHERE id = ?').get(tripId) as
      | { id: number; vehicle_id: number; requester_id: number; purpose: string; status: string }
      | undefined;
    if (!trip) {
      res.status(404).json({ error: 'Trip not found' });
      return;
    }

    const vehicle = db.prepare('SELECT * FROM vehicles WHERE id = ?').get(trip.vehicle_id) as
      | { id: number; current_odometer: number; energy_type: string; registration_plate: string }
      | undefined;
    if (!vehicle) {
      res.status(404).json({ error: 'Vehicle not found' });
      return;
    }

    const odo = start_odometer !== undefined ? Number(start_odometer) : vehicle.current_odometer;
    if (Number.isNaN(odo) || odo < 0) {
      res.status(400).json({ error: 'Valid start_odometer is required' });
      return;
    }
    if (odo < vehicle.current_odometer && !override_reason) {
      res.status(409).json({
        error: `Odometer reading (${odo} km) is lower than vehicle's previous recorded reading (${vehicle.current_odometer} km). Provide override_reason for audited correction (TRP-11).`,
      });
      return;
    }

    const { start_odometer_photo, photo_base64, start_odometer_photo_url, enforce_photo } = req.body ?? {};
    const photoUrl = start_odometer_photo_url || start_odometer_photo || photo_base64 || null;
    const isEnforcePhoto = enforce_photo === true || req.headers['x-enforce-photo'] === 'true';
    if (isEnforcePhoto && !photoUrl) {
      res.status(400).json({ error: 'Mandatory photo: Start odometer photo capture is required before starting trip' });
      return;
    }
    const nowIso = new Date().toISOString();

    db.prepare(
      `UPDATE trip_requests
       SET status = 'IN_PROGRESS',
           start_odometer = ?,
           start_odometer_photo_url = COALESCE(?, start_odometer_photo_url),
           start_odometer_time = ?,
           actual_start_time = COALESCE(actual_start_time, ?),
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(odo, photoUrl, nowIso, nowIso, tripId);

    if (photoUrl && typeof photoUrl === 'string' && photoUrl.startsWith('data:')) {
      try {
        const raw = photoUrl.replace(/^data:[^;]+;base64,/, '');
        db.prepare(
          `INSERT INTO documents (entity_type, entity_id, doc_type, file_name, mime_type, size_bytes, content_base64, is_personal_restricted, version_number, uploaded_by)
           VALUES ('VEHICLE', ?, 'Inspection', ?, 'image/jpeg', ?, ?, 0, 1, ?)`
        ).run(trip.vehicle_id, `start_odo_trip_${tripId}.jpg`, Buffer.byteLength(raw, 'base64'), raw, req.user!.id);
      } catch {}
    }

    db.prepare("UPDATE bookings SET status = 'IN_PROGRESS', updated_at = datetime('now') WHERE trip_request_id = ? AND status != 'CANCELLED'").run(tripId);
    db.prepare("UPDATE vehicles SET current_odometer = ?, battery_percent = COALESCE(?, battery_percent), updated_at = datetime('now') WHERE id = ?").run(
      odo,
      vehicle.energy_type === 'Electric' && battery_percent !== undefined ? Number(battery_percent) : null,
      vehicle.id
    );

    db.prepare(
      `INSERT INTO trip_events (trip_request_id, driver_user_id, event_type, odometer_km, battery_percent, notes)
       VALUES (?, ?, 'TRIP_STARTED', ?, ?, ?)`
    ).run(tripId, req.user!.id, odo, battery_percent !== undefined ? Number(battery_percent) : null, override_reason || 'Trip started with odometer photo verified');

    recordAudit(db, req.user, 'TRIP_STARTED', 'TRIP_REQUEST', tripId, { status: trip.status }, { status: 'IN_PROGRESS', start_odometer: odo, start_odometer_photo: Boolean(photoUrl) });

    sendUserNotification(db, {
      userId: trip.requester_id,
      triggerType: 'TRIP_STARTED',
      title: 'Your Trip Has Started',
      body: `Driver has started trip "${trip.purpose}" (Start Odometer: ${odo} km).`,
      relatedEntityType: 'TRIP_REQUEST',
      relatedEntityId: tripId,
    });

    notifyAdmins(db, {
      triggerType: 'TRIP_STARTED',
      title: 'Fleet Vehicle En Route',
      body: `Trip #${tripId} ("${trip.purpose}") has departed with vehicle ${vehicle.registration_plate} (Start Odometer: ${odo} km).`,
      relatedEntityType: 'TRIP_REQUEST',
      relatedEntityId: tripId,
    });

    const enriched = broadcastTripUpdate(db, tripId, 'TRIP_STARTED', { odometer: odo });
    res.json({ trip: enriched || db.prepare('SELECT * FROM trip_requests WHERE id = ?').get(tripId) });
  });

  // TRP-03, TRP-04, TRP-06: End trip, record end odometer, EV battery %, and parking return spot
  app.post('/api/driver/trips/:id/complete', requireAuth, requireRoles(['DRV', 'ADM', 'FM']), blockShuttleDriverFromCompanyCar, (req: Request, res: Response) => {
    const db = getDb();
    const tripId = Number(req.params.id);
    const { end_odometer, end_odometer_photo, photo_base64, battery_percent, parking_return_note } = req.body ?? {};

    const trip = db.prepare('SELECT * FROM trip_requests WHERE id = ?').get(tripId) as
      | { id: number; vehicle_id: number; requester_id: number; purpose: string; status: string; start_odometer: number | null }
      | undefined;

    if (!trip) {
      res.status(404).json({ error: 'Trip not found' });
      return;
    }

    // TRP-03: A trip cannot end before it has started
    if (trip.status !== 'IN_PROGRESS') {
      res.status(400).json({ error: 'Cannot complete a trip before it has been started (TRP-03)' });
      return;
    }

    const vehicle = db.prepare('SELECT * FROM vehicles WHERE id = ?').get(trip.vehicle_id) as
      | { id: number; current_odometer: number; energy_type: string }
      | undefined;

    const startOdo = trip.start_odometer ?? vehicle?.current_odometer ?? 0;
    const endOdo = Number(end_odometer);
    if (Number.isNaN(endOdo) || endOdo < startOdo) {
      res.status(400).json({ error: `End odometer (${end_odometer}) cannot be lower than start odometer (${startOdo} km) (TRP-11)` });
      return;
    }

    if (battery_percent !== undefined && battery_percent !== null) {
      if (vehicle?.energy_type !== 'Electric') {
        res.status(400).json({ error: 'Battery percentage is accepted for Electric vehicles only (TRP-06)' });
        return;
      }
      const bp = Number(battery_percent);
      if (Number.isNaN(bp) || bp < 0 || bp > 100) {
        res.status(400).json({ error: 'Battery percentage must be between 0 and 100 (TRP-06)' });
        return;
      }
    }

    const distanceKm = endOdo - startOdo;
    const { end_odometer_photo_url, enforce_photo } = req.body ?? {};
    const endPhotoUrl = end_odometer_photo_url || end_odometer_photo || photo_base64 || null;
    const isEnforcePhoto = enforce_photo === true || req.headers['x-enforce-photo'] === 'true';
    if (isEnforcePhoto && !endPhotoUrl) {
      res.status(400).json({ error: 'Mandatory photo: End odometer photo capture is required before completing trip' });
      return;
    }
    const completeNowIso = new Date().toISOString();

    db.prepare(
      `UPDATE trip_requests
       SET status = 'COMPLETED',
           end_odometer = ?,
           end_odometer_photo_url = COALESCE(?, end_odometer_photo_url),
           end_odometer_time = ?,
           distance_km = ?,
           actual_end_time = ?,
           parking_return_note = ?,
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(endOdo, endPhotoUrl, completeNowIso, distanceKm, completeNowIso, parking_return_note || 'HQ Main Lot', tripId);

    if (endPhotoUrl && typeof endPhotoUrl === 'string' && endPhotoUrl.startsWith('data:')) {
      try {
        const raw = endPhotoUrl.replace(/^data:[^;]+;base64,/, '');
        db.prepare(
          `INSERT INTO documents (entity_type, entity_id, doc_type, file_name, mime_type, size_bytes, content_base64, is_personal_restricted, version_number, uploaded_by)
           VALUES ('VEHICLE', ?, 'Inspection', ?, 'image/jpeg', ?, ?, 0, 1, ?)`
        ).run(trip.vehicle_id, `end_odo_trip_${tripId}.jpg`, Buffer.byteLength(raw, 'base64'), raw, req.user!.id);
      } catch {}
    }

    db.prepare("UPDATE bookings SET status = 'COMPLETED', updated_at = datetime('now') WHERE trip_request_id = ? AND status != 'CANCELLED'").run(tripId);

    db.prepare(
      `UPDATE vehicles
       SET current_odometer = ?,
           battery_percent = COALESCE(?, battery_percent),
           last_parking_spot = COALESCE(?, last_parking_spot),
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      endOdo,
      vehicle?.energy_type === 'Electric' && battery_percent !== undefined ? Number(battery_percent) : null,
      parking_return_note || null,
      trip.vehicle_id
    );

    db.prepare(
      `INSERT INTO trip_events (trip_request_id, driver_user_id, event_type, odometer_km, battery_percent, notes)
       VALUES (?, ?, 'TRIP_COMPLETED', ?, ?, ?)`
    ).run(tripId, req.user!.id, endOdo, battery_percent !== undefined ? Number(battery_percent) : null, `Completed (${distanceKm} km)`);

    recordAudit(db, req.user, 'TRIP_COMPLETED', 'TRIP_REQUEST', tripId, { status: 'IN_PROGRESS' }, {
      status: 'COMPLETED',
      start_odometer: startOdo,
      end_odometer: endOdo,
      distance_km: distanceKm,
    });

    sendUserNotification(db, {
      userId: trip.requester_id,
      triggerType: 'TRIP_COMPLETED',
      title: 'Trip Completed',
      body: `Trip "${trip.purpose}" is complete. Distance traveled: ${distanceKm} km.`,
      relatedEntityType: 'TRIP_REQUEST',
      relatedEntityId: tripId,
    });

    notifyAdmins(db, {
      triggerType: 'TRIP_COMPLETED',
      title: 'Trip Completed & Returned',
      body: `Trip #${tripId} ("${trip.purpose}") has completed (${distanceKm} km). Returned to ${parking_return_note || 'HQ Pool'}.`,
      relatedEntityType: 'TRIP_REQUEST',
      relatedEntityId: tripId,
    });

    const enriched = broadcastTripUpdate(db, tripId, 'TRIP_COMPLETED', { distance_km: distanceKm });
    res.json({ trip: enriched || db.prepare('SELECT * FROM trip_requests WHERE id = ?').get(tripId) });
  });

  // ============================================================================
  // 6C. IN-TRIP QUICK STOPS (WARUNG / INDOMARET / OUTLET) & PARKIR LIAR LINKAGE
  // ============================================================================

  const sanitizeOptionalStopPhoto = (rawDataUrl: unknown, rawFileName: unknown) => {
    if (!rawDataUrl || typeof rawDataUrl !== 'string') return { dataUrl: null, fileName: null };
    const trimmed = rawDataUrl.trim();
    if (!trimmed) return { dataUrl: null, fileName: null };
    const match = trimmed.match(/^data:(image\/(?:jpeg|jpg|png|webp));base64,(.+)$/i);
    if (!match) return { error: 'Stop photo must be a valid JPEG, PNG, or WEBP image.' };
    const buf = Buffer.from(match[2], 'base64');
    if (buf.length === 0 || buf.length > 8 * 1024 * 1024) {
      return { error: 'Stop photo size exceeds 8 MB limit or is empty.' };
    }
    const cleanName =
      typeof rawFileName === 'string' && rawFileName.trim()
        ? rawFileName.trim()
        : `stop_photo_${Date.now()}.jpg`;
    return { dataUrl: trimmed, fileName: cleanName };
  };

  app.get('/api/trips/:id/stops', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    const tripId = Number(req.params.id);
    const trip = db.prepare('SELECT id, requester_id FROM trip_requests WHERE id = ?').get(tripId) as
      | { id: number; requester_id: number }
      | undefined;
    if (!trip) {
      res.status(404).json({ error: 'Trip not found' });
      return;
    }
    const stops = getTripStops(db, tripId);
    res.json({ stops });
  });

  // Driver logs an in-trip quick stop (Indomaret, Warung, ATM, Rest Area, etc.) with GPS + timestamp + optional storefront photo
  app.post('/api/driver/trips/:id/stops', requireAuth, requireRoles(['DRV', 'ADM', 'FM']), blockShuttleDriverFromCompanyCar, (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const tripId = Number(req.params.id);
    const trip = db.prepare('SELECT * FROM trip_requests WHERE id = ?').get(tripId) as any;
    if (!trip) {
      res.status(404).json({ error: 'Trip not found' });
      return;
    }
    if (String(trip.status || '').toUpperCase() !== 'IN_PROGRESS') {
      res.status(400).json({ error: 'Quick stops can only be logged while a trip is IN_PROGRESS.' });
      return;
    }

    const activeStop = db
      .prepare("SELECT id, place_name FROM trip_stops WHERE trip_request_id = ? AND status = 'STOPPED' LIMIT 1")
      .get(tripId) as { id: number; place_name: string } | undefined;
    if (activeStop) {
      res.status(409).json({
        code: 'STOP_ALREADY_ACTIVE',
        error: `Please resume your active stop (${activeStop.place_name}) before logging another stop.`,
      });
      return;
    }

    const stopCategory = String(req.body?.stop_category || 'Minimarket').trim().slice(0, 60) || 'Minimarket';
    const placeName = String(req.body?.place_name || stopCategory).trim().slice(0, 140);
    if (!placeName) {
      res.status(400).json({ error: 'Stop location / outlet name is required.' });
      return;
    }
    const notes = req.body?.notes ? String(req.body.notes).trim().slice(0, 300) : null;

    const rawLat = req.body?.latitude;
    const rawLon = req.body?.longitude;
    const latNum = rawLat !== undefined && rawLat !== null && rawLat !== '' ? Number(rawLat) : null;
    const lonNum = rawLon !== undefined && rawLon !== null && rawLon !== '' ? Number(rawLon) : null;
    const hasValidGps =
      latNum !== null &&
      lonNum !== null &&
      !Number.isNaN(latNum) &&
      !Number.isNaN(lonNum) &&
      Math.abs(latNum) <= 90 &&
      Math.abs(lonNum) <= 180;

    const photoParsed = sanitizeOptionalStopPhoto(req.body?.stop_photo_data_url, req.body?.stop_photo_filename);
    if ('error' in photoParsed && photoParsed.error) {
      res.status(400).json({ error: photoParsed.error });
      return;
    }

    const countRow = db
      .prepare('SELECT COUNT(*) as cnt FROM trip_stops WHERE trip_request_id = ?')
      .get(tripId) as { cnt?: number } | undefined;
    const stopSeq = Number(countRow?.cnt || 0) + 1;
    const arrivedAt = new Date().toISOString();

    const ins = db
      .prepare(
        `INSERT INTO trip_stops (
          trip_request_id, driver_user_id, stop_sequence, stop_category, place_name, notes,
          latitude, longitude, gps_verified, arrived_at, status,
          stop_photo_data_url, stop_photo_filename
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'STOPPED', ?, ?)`
      )
      .run(
        tripId,
        user.id,
        stopSeq,
        stopCategory,
        placeName,
        notes,
        hasValidGps ? latNum : null,
        hasValidGps ? lonNum : null,
        hasValidGps ? 1 : 0,
        arrivedAt,
        photoParsed.dataUrl,
        photoParsed.fileName
      );

    const stopId = Number(ins.lastInsertRowid);
    const createdStop = db.prepare('SELECT * FROM trip_stops WHERE id = ?').get(stopId);

    // Notify passenger so they can optionally 1-tap confirm the quick stop
    try {
      if (trip.requester_id && Number(trip.requester_id) !== user.id) {
        sendUserNotification(db, {
          userId: Number(trip.requester_id),
          triggerType: 'TRIP_STOP_LOGGED',
          title: `Quick Stop #${stopSeq}: ${placeName}`,
          body: `${user.nickname} mencatat pemberhentian singkat di ${placeName} (${stopCategory}). Ketuk "Confirm Stop" di layar perjalanan jika sesuai.`,
          relatedEntityType: 'TRIP_REQUEST',
          relatedEntityId: tripId,
        });
      }
    } catch {}

    recordAudit(db, user, 'TRIP_STOP_LOGGED', 'TRIP_STOP', stopId, null, createdStop);
    broadcastTripUpdate(db, tripId, 'TRIP_STOP_LOGGED', { stop_id: stopId, place_name: placeName });
    res.status(201).json({ ok: true, stop: createdStop, stops: getTripStops(db, tripId) });
  });

  // Driver resumes journey from active stop, records duration, and optionally logs linked Parkir Liar / Parking expense
  app.post('/api/driver/trips/:id/stops/:stopId/resume', requireAuth, requireRoles(['DRV', 'ADM', 'FM']), blockShuttleDriverFromCompanyCar, (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const tripId = Number(req.params.id);
    const stopId = Number(req.params.stopId);

    const trip = db.prepare('SELECT * FROM trip_requests WHERE id = ?').get(tripId) as any;
    if (!trip) {
      res.status(404).json({ error: 'Trip not found' });
      return;
    }
    const stop = db
      .prepare('SELECT * FROM trip_stops WHERE id = ? AND trip_request_id = ?')
      .get(stopId, tripId) as any;
    if (!stop) {
      res.status(404).json({ error: 'Trip stop not found' });
      return;
    }
    if (String(stop.status || '').toUpperCase() === 'RESUMED') {
      res.status(409).json({ error: 'This stop has already been resumed.' });
      return;
    }

    const photoParsed = sanitizeOptionalStopPhoto(req.body?.stop_photo_data_url, req.body?.stop_photo_filename);
    if ('error' in photoParsed && photoParsed.error) {
      res.status(400).json({ error: photoParsed.error });
      return;
    }

    const finalPhotoUrl = photoParsed.dataUrl || stop.stop_photo_data_url || null;
    const finalPhotoName = photoParsed.fileName || stop.stop_photo_filename || null;
    const departedAt = new Date().toISOString();
    const arrivedMs = stop.arrived_at ? new Date(String(stop.arrived_at)).getTime() : Date.now();
    const durationMinutes = Math.max(1, Math.round((Date.now() - arrivedMs) / 60000));

    const hasParking = req.body?.has_parking === true || req.body?.has_parking === 1 || Number(req.body?.parking_amount || 0) > 0;
    const parkingAmount = hasParking ? Number(req.body?.parking_amount || 0) : 0;
    const isParkirLiar = req.body?.is_parkir_liar !== false && req.body?.no_receipt !== 0;

    if (hasParking && (Number.isNaN(parkingAmount) || parkingAmount <= 0)) {
      res.status(400).json({ error: 'Valid parking amount (> 0) is required when logging parking.' });
      return;
    }

    let createdExpense: any = null;
    let updatedBalance: number | null = null;
    let parkingExpenseId: number | null = null;

    if (hasParking && parkingAmount > 0) {
      let resolvedDriverProfileId: number | null = user.driver_profile_id ?? null;
      if (!resolvedDriverProfileId) {
        const dp = db.prepare('SELECT id FROM driver_profiles WHERE user_id = ?').get(user.id) as { id: number } | undefined;
        resolvedDriverProfileId = dp?.id ?? null;
      }
      const parkingDesc =
        String(req.body?.parking_note || '').trim() ||
        `${isParkirLiar ? 'Parkir Liar' : 'Parkir'} — Stop #${stop.stop_sequence}: ${stop.place_name}`;

      const expIns = db
        .prepare(
          `INSERT INTO expenses (
            vehicle_id, trip_request_id, submitted_by, driver_profile_id, date_time, category, amount, submitted_amount,
            fare_assignment_required, description, payment_source, no_receipt, is_scanned,
            receipt_data_url, receipt_filename, reimbursement_status,
            trip_stop_id, stop_place_name, stop_latitude, stop_longitude, stop_duration_minutes, stop_passenger_confirmed
          ) VALUES (?, ?, ?, ?, ?, 'Parking', ?, ?, 1, ?, 'OPERATIONAL_FUNDS', ?, 0, ?, ?, 'NOT_APPLICABLE', ?, ?, ?, ?, ?, ?)`
        )
        .run(
          Number(trip.vehicle_id),
          tripId,
          user.id,
          resolvedDriverProfileId,
          departedAt,
          parkingAmount,
          parkingAmount,
          parkingDesc,
          isParkirLiar ? 1 : 0,
          !isParkirLiar ? finalPhotoUrl : null,
          !isParkirLiar ? finalPhotoName : null,
          stopId,
          stop.place_name,
          stop.latitude ?? null,
          stop.longitude ?? null,
          durationMinutes,
          Number(stop.passenger_confirmed || 0)
        );
      parkingExpenseId = Number(expIns.lastInsertRowid);
      createdExpense = db.prepare('SELECT * FROM expenses WHERE id = ?').get(parkingExpenseId);

      if (resolvedDriverProfileId) {
        const tx = applyOperationalFundDelta(db, {
          driverProfileId: resolvedDriverProfileId,
          txType: 'EXPENSE_DEDUCT',
          amountDelta: -parkingAmount,
          relatedExpenseId: parkingExpenseId,
          actorUserId: user.id,
          actorName: user.nickname,
          note: `${parkingDesc} (${durationMinutes} min)`,
        });
        updatedBalance = tx?.balanceAfter ?? null;
      }

      notifyRole(db, 'FM', {
        triggerType: 'OPERATIONAL_EXPENSE_PENDING',
        title: `Parkir Liar Stop #${stop.stop_sequence}: ${stop.place_name}`,
        body: `${user.nickname} mengajukan ${isParkirLiar ? 'Parkir Liar' : 'Parkir'} Rp ${parkingAmount.toLocaleString('id-ID')} di ${stop.place_name} (${durationMinutes} menit, ${Number(stop.gps_verified) === 1 ? 'GPS ✓' : 'No GPS'}${Number(stop.passenger_confirmed) === 1 ? ' + Passenger Confirmed ✓' : ''}).`,
        relatedEntityType: 'EXPENSE',
        relatedEntityId: parkingExpenseId,
      });
    }

    db.prepare(
      `UPDATE trip_stops
       SET status = 'RESUMED',
           departed_at = ?,
           duration_minutes = ?,
           stop_photo_data_url = ?,
           stop_photo_filename = ?,
           parking_expense_id = ?,
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(departedAt, durationMinutes, finalPhotoUrl, finalPhotoName, parkingExpenseId, stopId);

    const updatedStop = db.prepare('SELECT * FROM trip_stops WHERE id = ?').get(stopId);
    recordAudit(db, user, 'TRIP_STOP_RESUMED', 'TRIP_STOP', stopId, stop, updatedStop);
    broadcastTripUpdate(db, tripId, 'TRIP_STOP_RESUMED', {
      stop_id: stopId,
      duration_minutes: durationMinutes,
      parking_expense_id: parkingExpenseId,
    });

    res.json({
      ok: true,
      stop: updatedStop,
      expense: createdExpense,
      operational_funds_balance: updatedBalance,
      stops: getTripStops(db, tripId),
    });
  });

  // Passenger (optional 1-tap) confirms the quick stop -> boosts verification badge to "GPS ✓ + Passenger Confirmed ✓"
  app.post('/api/trips/:id/stops/:stopId/confirm', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const tripId = Number(req.params.id);
    const stopId = Number(req.params.stopId);

    const trip = db.prepare('SELECT id, requester_id, passengers_json FROM trip_requests WHERE id = ?').get(tripId) as any;
    if (!trip) {
      res.status(404).json({ error: 'Trip not found' });
      return;
    }

    let isListedPassenger = Number(trip.requester_id) === user.id;
    if (!isListedPassenger && trip.passengers_json) {
      try {
        const list = JSON.parse(String(trip.passengers_json));
        if (Array.isArray(list)) {
          isListedPassenger = list.some(
            (p: any) => Number(p?.id) === user.id || String(p?.nickname || '').toLowerCase() === String(user.nickname || '').toLowerCase()
          );
        }
      } catch {}
    }
    if (!isListedPassenger && !isPrivilegedRole(user)) {
      res.status(403).json({ error: 'Only the trip passenger or Fleet Manager can confirm this stop.' });
      return;
    }

    const stop = db.prepare('SELECT * FROM trip_stops WHERE id = ? AND trip_request_id = ?').get(stopId, tripId) as any;
    if (!stop) {
      res.status(404).json({ error: 'Trip stop not found' });
      return;
    }

    const nowIso = new Date().toISOString();
    db.prepare(
      `UPDATE trip_stops
       SET passenger_confirmed = 1,
           passenger_confirmed_by = ?,
           passenger_confirmed_by_name = ?,
           passenger_confirmed_at = ?,
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(user.id, user.nickname, nowIso, stopId);

    // Sync passenger confirmation onto any linked Parkir Liar expense!
    db.prepare(
      "UPDATE expenses SET stop_passenger_confirmed = 1, updated_at = datetime('now') WHERE trip_stop_id = ?"
    ).run(stopId);

    try {
      if (stop.driver_user_id && Number(stop.driver_user_id) !== user.id) {
        sendUserNotification(db, {
          userId: Number(stop.driver_user_id),
          triggerType: 'TRIP_STOP_CONFIRMED',
          title: `Stop Dikonfirmasi Penumpang: ${stop.place_name}`,
          body: `${user.nickname} mengonfirmasi pemberhentian singkat #${stop.stop_sequence} di ${stop.place_name}.`,
          relatedEntityType: 'TRIP_REQUEST',
          relatedEntityId: tripId,
        });
      }
    } catch {}

    const updatedStop = db.prepare('SELECT * FROM trip_stops WHERE id = ?').get(stopId);
    recordAudit(db, user, 'TRIP_STOP_CONFIRMED', 'TRIP_STOP', stopId, stop, updatedStop);
    broadcastTripUpdate(db, tripId, 'TRIP_STOP_CONFIRMED', { stop_id: stopId, confirmed_by: user.nickname });
    res.json({ ok: true, stop: updatedStop, stops: getTripStops(db, tripId) });
  });

  // TRP-08 & TRP-09: Vehicle inspection & damage report
  app.post('/api/driver/trips/:id/inspection', requireAuth, requireRoles(['DRV', 'ADM', 'FM']), blockShuttleDriverFromCompanyCar, (req: Request, res: Response) => {
    const db = getDb();
    const tripId = Number(req.params.id);
    const { tires_ok, brakes_ok, lights_ok, cleanliness_ok, notes } = req.body ?? {};

    const payload = { tires_ok: Boolean(tires_ok), brakes_ok: Boolean(brakes_ok), lights_ok: Boolean(lights_ok), cleanliness_ok: Boolean(cleanliness_ok), notes };
    const result = db
      .prepare(
        `INSERT INTO trip_events (trip_request_id, driver_user_id, event_type, notes, payload_json)
         VALUES (?, ?, 'INSPECTION_SUBMITTED', ?, ?)`
      )
      .run(tripId, req.user!.id, notes || 'Pre-trip inspection submitted', JSON.stringify(payload));

    recordAudit(db, req.user, 'INSPECTION_SUBMITTED', 'TRIP_EVENT', Number(result.lastInsertRowid), null, payload);
    res.status(201).json({ eventId: Number(result.lastInsertRowid), inspection: payload });
  });

  app.post('/api/driver/trips/:id/damage', requireAuth, requireRoles(['DRV', 'ADM', 'FM']), blockShuttleDriverFromCompanyCar, (req: Request, res: Response) => {
    const db = getDb();
    const tripId = Number(req.params.id);
    const { description, severity, photo_base64, file_name } = req.body ?? {};
    if (!description) {
      res.status(400).json({ error: 'Damage description is required (TRP-09)' });
      return;
    }

    const payload = { description, severity: severity || 'Minor', hasPhoto: Boolean(photo_base64), file_name };
    const result = db
      .prepare(
        `INSERT INTO trip_events (trip_request_id, driver_user_id, event_type, notes, payload_json)
         VALUES (?, ?, 'DAMAGE_REPORTED', ?, ?)`
      )
      .run(tripId, req.user!.id, description, JSON.stringify(payload));

    notifyAdmins(db, {
      triggerType: 'DAMAGE_REPORTED',
      title: 'Vehicle Damage Reported',
      body: `${req.user!.nickname} reported ${severity || 'Minor'} damage on Trip #${tripId}: ${description}`,
      relatedEntityType: 'TRIP_REQUEST',
      relatedEntityId: tripId,
    });

    recordAudit(db, req.user, 'DAMAGE_REPORTED', 'TRIP_EVENT', Number(result.lastInsertRowid), null, payload);
    res.status(201).json({ eventId: Number(result.lastInsertRowid), damage: payload });
  });

  // ============================================================================
  // 7. GASOLINE FUEL (FUEL-01 to 08) & EV CHARGING (EV-01 to 07)
  // ============================================================================

  app.get('/api/fuel', requireAuth, (_req: Request, res: Response) => {
    const db = getDb();
    const records = db
      .prepare(
        `SELECT f.*, v.registration_plate, v.make, v.model, u.nickname as recorded_by_name
         FROM fuel_records f
         JOIN vehicles v ON v.id = f.vehicle_id
         JOIN users u ON u.id = f.recorded_by
         ORDER BY f.date_time DESC`
      )
      .all();
    res.json({ fuelRecords: records });
  });

  app.post('/api/fuel', requireAuth, requireRoles(['ADM', 'FM', 'DRV']), blockShuttleDriverFromCompanyCar, (req: Request, res: Response) => {
    const db = getDb();
    const { vehicle_id, trip_request_id, date_time, litres, cost, odometer_km, station, receipt_document_id, override_reason } = req.body ?? {};

    if (!vehicle_id || litres === undefined || cost === undefined || odometer_km === undefined) {
      res.status(400).json({ error: 'vehicle_id, litres, cost, and odometer_km are required (FUEL-03)' });
      return;
    }

    const numLitres = Number(litres);
    const numCost = Number(cost);
    const numOdo = Number(odometer_km);

    if (Number.isNaN(numLitres) || numLitres <= 0 || Number.isNaN(numCost) || numCost < 0 || Number.isNaN(numOdo) || numOdo < 0) {
      res.status(400).json({ error: 'litres must be positive and cost/odometer_km must be non-negative numeric values (FUEL-03)' });
      return;
    }

    const vehicle = db.prepare('SELECT * FROM vehicles WHERE id = ?').get(Number(vehicle_id)) as
      | { id: number; energy_type: string; current_odometer: number; registration_plate: string }
      | undefined;

    if (!vehicle) {
      res.status(404).json({ error: 'Vehicle not found' });
      return;
    }

    // VEH-02 & FUEL-02: Refuse gasoline fuel record on an Electric vehicle
    if (vehicle.energy_type !== 'Gasoline') {
      res.status(400).json({ error: `Cannot create a Gasoline fuel record for Electric vehicle ${vehicle.registration_plate} (VEH-02, FUEL-02)` });
      return;
    }

    // FUEL-07: Check odometer against vehicle's previous reading
    if (numOdo < vehicle.current_odometer && !override_reason) {
      res.status(409).json({
        error: `Odometer reading (${numOdo} km) is lower than vehicle's previous reading (${vehicle.current_odometer} km). Supply override_reason for audited override (FUEL-07).`,
        code: 'ODOMETER_LOWER_THAN_PREVIOUS',
      });
      return;
    }

    const result = db
      .prepare(
        `INSERT INTO fuel_records (vehicle_id, trip_request_id, recorded_by, date_time, litres, cost, odometer_km, station, receipt_document_id, override_reason)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        vehicle.id,
        trip_request_id ? Number(trip_request_id) : null,
        req.user!.id,
        date_time || new Date().toISOString(),
        numLitres,
        numCost,
        numOdo,
        station || null,
        receipt_document_id ? Number(receipt_document_id) : null,
        override_reason || null
      );

    if (numOdo > vehicle.current_odometer) {
      db.prepare("UPDATE vehicles SET current_odometer = ?, updated_at = datetime('now') WHERE id = ?").run(numOdo, vehicle.id);
    }

    const created = db.prepare('SELECT * FROM fuel_records WHERE id = ?').get(Number(result.lastInsertRowid));
    recordAudit(db, req.user, override_reason ? 'FUEL_RECORD_CREATED_WITH_OVERRIDE' : 'FUEL_RECORD_CREATED', 'FUEL_RECORD', Number(result.lastInsertRowid), null, created);
    res.status(201).json({ fuelRecord: created });
  });

  app.patch('/api/fuel/:id', requireAuth, requireRoles(['ADM', 'FM']), (req: Request, res: Response) => {
    const db = getDb();
    const recordId = Number(req.params.id);
    const prev = db.prepare('SELECT * FROM fuel_records WHERE id = ?').get(recordId) as Record<string, unknown> | undefined;
    if (!prev) {
      res.status(404).json({ error: 'Fuel record not found' });
      return;
    }

    const { litres, cost, odometer_km, station } = req.body ?? {};
    db.prepare(
      `UPDATE fuel_records
       SET litres = ?, cost = ?, odometer_km = ?, station = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      litres !== undefined ? Number(litres) : Number(prev.litres),
      cost !== undefined ? Number(cost) : Number(prev.cost),
      odometer_km !== undefined ? Number(odometer_km) : Number(prev.odometer_km),
      station !== undefined ? (station === null ? null : String(station)) : (prev.station === null ? null : String(prev.station)),
      recordId
    );

    const updated = db.prepare('SELECT * FROM fuel_records WHERE id = ?').get(recordId);
    recordAudit(db, req.user, 'FUEL_RECORD_UPDATED', 'FUEL_RECORD', recordId, prev, updated);
    res.json({ fuelRecord: updated });
  });

  // EV Charging Records (EV-01 to EV-07)
  app.get('/api/ev-charging', requireAuth, (_req: Request, res: Response) => {
    const db = getDb();
    const records = db
      .prepare(
        `SELECT e.*, v.registration_plate, v.make, v.model, u.nickname as recorded_by_name
         FROM ev_charging_records e
         JOIN vehicles v ON v.id = e.vehicle_id
         JOIN users u ON u.id = e.recorded_by
         ORDER BY e.date_time DESC`
      )
      .all();
    res.json({ evRecords: records });
  });

  app.post('/api/ev-charging', requireAuth, requireRoles(['ADM', 'FM', 'DRV']), blockShuttleDriverFromCompanyCar, (req: Request, res: Response) => {
    const db = getDb();
    const { vehicle_id, trip_request_id, date_time, kwh_added, cost, battery_start_pct, battery_end_pct, odometer_km, station, receipt_document_id } = req.body ?? {};

    if (!vehicle_id || kwh_added === undefined || cost === undefined || battery_start_pct === undefined || battery_end_pct === undefined) {
      res.status(400).json({ error: 'vehicle_id, kwh_added, cost, battery_start_pct, and battery_end_pct are required (EV-01 to EV-04)' });
      return;
    }

    const kwh = Number(kwh_added);
    const numCost = Number(cost);
    const startPct = Number(battery_start_pct);
    const endPct = Number(battery_end_pct);

    if (Number.isNaN(kwh) || kwh <= 0 || Number.isNaN(numCost) || numCost < 0) {
      res.status(400).json({ error: 'kwh_added must be positive and cost must be non-negative (EV-02, EV-03)' });
      return;
    }

    if (Number.isNaN(startPct) || startPct < 0 || startPct > 100 || Number.isNaN(endPct) || endPct < 0 || endPct > 100 || endPct < startPct) {
      res.status(400).json({ error: 'Battery percentages must be between 0 and 100, and end percentage must not be below start percentage (EV-04)' });
      return;
    }

    const vehicle = db.prepare('SELECT * FROM vehicles WHERE id = ?').get(Number(vehicle_id)) as
      | { id: number; energy_type: string; registration_plate: string; current_odometer: number }
      | undefined;

    if (!vehicle) {
      res.status(404).json({ error: 'Vehicle not found' });
      return;
    }

    // VEH-02 & EV-05: Refuse EV charging record on a Gasoline vehicle
    if (vehicle.energy_type !== 'Electric') {
      res.status(400).json({ error: `Cannot create an EV charging record for Gasoline vehicle ${vehicle.registration_plate} (VEH-02, EV-05)` });
      return;
    }

    const odo = odometer_km !== undefined ? Number(odometer_km) : vehicle.current_odometer;

    const result = db
      .prepare(
        `INSERT INTO ev_charging_records (
          vehicle_id, trip_request_id, recorded_by, date_time, kwh_added, cost, battery_start_pct, battery_end_pct, odometer_km, station, receipt_document_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        vehicle.id,
        trip_request_id ? Number(trip_request_id) : null,
        req.user!.id,
        date_time || new Date().toISOString(),
        kwh,
        numCost,
        startPct,
        endPct,
        odo,
        station || null,
        receipt_document_id ? Number(receipt_document_id) : null
      );

    db.prepare("UPDATE vehicles SET battery_percent = ?, current_odometer = MAX(current_odometer, ?), updated_at = datetime('now') WHERE id = ?").run(
      endPct,
      odo,
      vehicle.id
    );

    const created = db.prepare('SELECT * FROM ev_charging_records WHERE id = ?').get(Number(result.lastInsertRowid));
    recordAudit(db, req.user, 'EV_CHARGING_RECORD_CREATED', 'EV_CHARGING_RECORD', Number(result.lastInsertRowid), null, created);
    res.status(201).json({ evRecord: created });
  });

  // ============================================================================
  // 8. MAINTENANCE (MNT), EXPENSES (EXP), AND PROTECTED DOCUMENTS (DOC)
  // ============================================================================

  app.get('/api/maintenance', requireAuth, (_req: Request, res: Response) => {
    const db = getDb();
    const records = db
      .prepare(
        `SELECT m.*, v.registration_plate, v.make, v.model, v.energy_type
         FROM maintenance_records m
         JOIN vehicles v ON v.id = m.vehicle_id
         ORDER BY m.service_date DESC`
      )
      .all();
    res.json({ maintenanceRecords: records });
  });

  app.post('/api/maintenance', requireAuth, requireRoles(['ADM', 'FM']), (req: Request, res: Response) => {
    const db = getDb();
    const {
      vehicle_id,
      maintenance_type,
      applicable_energy_type,
      service_date,
      end_date,
      odometer_km,
      provider,
      cost,
      status,
      blocks_availability,
      next_due_date,
      next_due_odometer_km,
      notes,
    } = req.body ?? {};

    if (!vehicle_id || !maintenance_type || !service_date || !provider || cost === undefined) {
      res.status(400).json({ error: 'vehicle_id, maintenance_type, service_date, provider, and cost are required (MNT-02)' });
      return;
    }

    const vehicle = db.prepare('SELECT * FROM vehicles WHERE id = ?').get(Number(vehicle_id)) as
      | { id: number; energy_type: string; registration_plate: string; current_odometer: number }
      | undefined;
    if (!vehicle) {
      res.status(404).json({ error: 'Vehicle not found' });
      return;
    }

    const appEnergy = applicable_energy_type || 'Both';
    // MNT-05: Refuse maintenance type not applicable to vehicle's energy type
    if (appEnergy !== 'Both' && appEnergy !== vehicle.energy_type) {
      res.status(400).json({
        error: `Maintenance type "${maintenance_type}" (${appEnergy} only) is not applicable to ${vehicle.energy_type} vehicle ${vehicle.registration_plate} (MNT-05)`,
      });
      return;
    }

    const result = db
      .prepare(
        `INSERT INTO maintenance_records (
          vehicle_id, recorded_by, maintenance_type, applicable_energy_type, service_date, end_date,
          odometer_km, provider, cost, status, blocks_availability, next_due_date, next_due_odometer_km, notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        vehicle.id,
        req.user!.id,
        maintenance_type,
        appEnergy,
        service_date,
        end_date || service_date,
        Number(odometer_km ?? vehicle.current_odometer),
        provider,
        Number(cost),
        status || 'Scheduled',
        blocks_availability !== undefined ? (blocks_availability ? 1 : 0) : 1,
        next_due_date || null,
        next_due_odometer_km ? Number(next_due_odometer_km) : null,
        notes || null
      );

    const created = db.prepare('SELECT * FROM maintenance_records WHERE id = ?').get(Number(result.lastInsertRowid));
    recordAudit(db, req.user, 'MAINTENANCE_CREATED', 'MAINTENANCE_RECORD', Number(result.lastInsertRowid), null, created);
    res.status(201).json({ maintenanceRecord: created });
  });

  app.patch('/api/maintenance/:id', requireAuth, requireRoles(['ADM', 'FM']), (req: Request, res: Response) => {
    const db = getDb();
    const id = Number(req.params.id);
    const prev = db.prepare('SELECT * FROM maintenance_records WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!prev) {
      res.status(404).json({ error: 'Maintenance record not found' });
      return;
    }

    const { cost, status, notes, provider } = req.body ?? {};
    db.prepare(
      `UPDATE maintenance_records
       SET cost = ?, status = ?, notes = ?, provider = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      cost !== undefined ? Number(cost) : Number(prev.cost),
      status !== undefined ? String(status) : String(prev.status),
      notes !== undefined ? (notes === null ? null : String(notes)) : (prev.notes === null ? null : String(prev.notes)),
      provider !== undefined ? String(provider) : String(prev.provider),
      id
    );

    const updated = db.prepare('SELECT * FROM maintenance_records WHERE id = ?').get(id);
    recordAudit(db, req.user, 'MAINTENANCE_UPDATED', 'MAINTENANCE_RECORD', id, prev, updated);
    res.json({ maintenanceRecord: updated });
  });

  // Expenses (EXP-01 to EXP-08 — Unified Operational Funds / Dana Operasional, Rp 2,500,000/week per driver)
  app.get('/api/expenses', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const isPrivileged = isPrivilegedRole(user);
    const sql = isPrivileged
      ? `SELECT e.*, v.registration_plate, v.make, v.model, v.energy_type, u.nickname as submitted_by_name,
                dp.full_name as driver_name,
                dp.petty_cash_balance as driver_operational_funds_balance,
                dp.petty_cash_balance as driver_petty_cash_balance,
                tr.purpose as trip_purpose, tr.origin as trip_origin, tr.destination as trip_destination,
                tr.start_time as trip_start_time, tr.status as trip_status,
                tr.commute_type as trip_commute_type, tr.gps_verified as trip_gps_verified,
                tr.gps_verification_note as trip_gps_verification_note,
                ts.stop_sequence as stop_sequence,
                ts.stop_category as stop_category,
                COALESCE(e.stop_place_name, ts.place_name) as stop_place_name,
                COALESCE(e.stop_latitude, ts.latitude) as stop_latitude,
                COALESCE(e.stop_longitude, ts.longitude) as stop_longitude,
                ts.gps_verified as stop_gps_verified,
                ts.arrived_at as stop_arrived_at,
                ts.departed_at as stop_departed_at,
                COALESCE(e.stop_duration_minutes, ts.duration_minutes) as stop_duration_minutes,
                COALESCE(ts.passenger_confirmed, e.stop_passenger_confirmed, 0) as stop_passenger_confirmed,
                ts.passenger_confirmed_by_name as stop_passenger_confirmed_by_name,
                ts.stop_photo_data_url as stop_photo_data_url,
                ts.stop_photo_filename as stop_photo_filename
         FROM expenses e
         JOIN vehicles v ON v.id = e.vehicle_id
         JOIN users u ON u.id = e.submitted_by
         LEFT JOIN driver_profiles dp ON dp.id = COALESCE(e.driver_profile_id, (SELECT id FROM driver_profiles WHERE user_id = e.submitted_by LIMIT 1))
         LEFT JOIN trip_requests tr ON tr.id = e.trip_request_id
         LEFT JOIN trip_stops ts ON ts.id = e.trip_stop_id
         ORDER BY e.date_time DESC, e.id DESC`
      : `SELECT e.*, v.registration_plate, v.make, v.model, v.energy_type, u.nickname as submitted_by_name,
                dp.full_name as driver_name,
                dp.petty_cash_balance as driver_operational_funds_balance,
                dp.petty_cash_balance as driver_petty_cash_balance,
                tr.purpose as trip_purpose, tr.origin as trip_origin, tr.destination as trip_destination,
                tr.start_time as trip_start_time, tr.status as trip_status,
                tr.commute_type as trip_commute_type, tr.gps_verified as trip_gps_verified,
                tr.gps_verification_note as trip_gps_verification_note,
                ts.stop_sequence as stop_sequence,
                ts.stop_category as stop_category,
                COALESCE(e.stop_place_name, ts.place_name) as stop_place_name,
                COALESCE(e.stop_latitude, ts.latitude) as stop_latitude,
                COALESCE(e.stop_longitude, ts.longitude) as stop_longitude,
                ts.gps_verified as stop_gps_verified,
                ts.arrived_at as stop_arrived_at,
                ts.departed_at as stop_departed_at,
                COALESCE(e.stop_duration_minutes, ts.duration_minutes) as stop_duration_minutes,
                COALESCE(ts.passenger_confirmed, e.stop_passenger_confirmed, 0) as stop_passenger_confirmed,
                ts.passenger_confirmed_by_name as stop_passenger_confirmed_by_name,
                ts.stop_photo_data_url as stop_photo_data_url,
                ts.stop_photo_filename as stop_photo_filename
         FROM expenses e
         JOIN vehicles v ON v.id = e.vehicle_id
         JOIN users u ON u.id = e.submitted_by
         LEFT JOIN driver_profiles dp ON dp.id = COALESCE(e.driver_profile_id, (SELECT id FROM driver_profiles WHERE user_id = e.submitted_by LIMIT 1))
         LEFT JOIN trip_requests tr ON tr.id = e.trip_request_id
         LEFT JOIN trip_stops ts ON ts.id = e.trip_stop_id
         WHERE e.submitted_by = ?
         ORDER BY e.date_time DESC, e.id DESC`;
    const expenses = isPrivileged ? db.prepare(sql).all() : db.prepare(sql).all(user.id);

    let operationalBalance: number | null = null;
    let operationalSummary: ReturnType<typeof getDriverOperationalSummary> | null = null;
    if (user.role === 'DRV') {
      const dpRow = db
        .prepare('SELECT id FROM driver_profiles WHERE user_id = ? OR id = ? LIMIT 1')
        .get(user.id, user.driver_profile_id ?? -1) as { id?: number } | undefined;
      if (dpRow?.id) {
        operationalSummary = getDriverOperationalSummary(db, dpRow.id);
        operationalBalance = operationalSummary.operational_funds_balance;
      } else {
        operationalBalance = DEFAULT_WEEKLY_OPERATIONAL_FUNDS;
      }
    }

    res.json({
      expenses,
      operational_funds_balance: operationalBalance,
      petty_cash_balance: operationalBalance,
      operational_summary: operationalSummary,
    });
  });

  app.post('/api/expenses', requireAuth, requireRoles(['ADM', 'FM', 'DRV', 'EMP'], true), blockShuttleDriverFromCompanyCar, (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const {
      vehicle_id,
      trip_request_id,
      standby_request_id,
      standby_mode,
      date_time,
      category,
      amount,
      description,
      no_receipt,
      is_scanned,
      require_trip_order,
      require_receipt,
      receipt_document_id,
      receipt_base64,
      receipt_data_url,
      receipt_mime_type,
      receipt_filename,
    } = req.body ?? {};

    // Resolve driver profile and dedicated vehicle so Operational Funds never mix across drivers
    let resolvedDriverProfileId: number | null = user.driver_profile_id ?? null;
    if (!resolvedDriverProfileId && user.role === 'DRV') {
      const dp = db.prepare('SELECT id FROM driver_profiles WHERE user_id = ?').get(user.id) as { id: number } | undefined;
      resolvedDriverProfileId = dp?.id ?? null;
    }

    const normalizedCategory =
      category === 'Gasoline'
        ? 'Gas'
        : category === 'EV Charging'
        ? 'Charging'
        : category === 'Service'
        ? 'Maintenance'
        : category;
    if (
      ![
        'Parking',
        'Toll',
        'Gas',
        'Charging',
        'Car Care',
        'Maintenance',
        'Cleaning',
        'Accessories',
        'Other',
      ].includes(normalizedCategory)
    ) {
      res.status(400).json({
        error: 'Invalid expense category. Supported categories: Parking, Toll, Gas, Charging, Car Care, Maintenance, Cleaning, Accessories, Other',
      });
      return;
    }

    // Fare & Trip Assignment rule: Parking & Toll require a Trip/Commute/Standby assignment + FM Fare Assignment;
    // Gas, EV Charging, Maintenance, Car Care, etc. do NOT require a Trip/Fare assignment.
    const fareAssignmentRequired = normalizedCategory === 'Parking' || normalizedCategory === 'Toll';

    // Check if driver is currently in an ACTIVE Executive Standby / Special Block assignment
    let activeStandbyRow: {
      id: number;
      driver_profile_id: number;
      vehicle_id: number | null;
      purpose: string;
      expense_limit: number;
      status: string;
    } | null = null;
    if (standby_request_id) {
      activeStandbyRow =
        (db
          .prepare("SELECT id, driver_profile_id, vehicle_id, purpose, expense_limit, status FROM driver_standby_requests WHERE id = ? AND status = 'ACTIVE'")
          .get(Number(standby_request_id)) as any) || null;
    } else if (resolvedDriverProfileId) {
      activeStandbyRow =
        (db
          .prepare("SELECT id, driver_profile_id, vehicle_id, purpose, expense_limit, status FROM driver_standby_requests WHERE driver_profile_id = ? AND status = 'ACTIVE' ORDER BY id DESC LIMIT 1")
          .get(resolvedDriverProfileId) as any) || null;
    }

    let resolvedTripId: number | null = trip_request_id ? Number(trip_request_id) : null;
    let tripVehicleId: number | null = null;
    let linkedTripCommuteType: string | null = null;
    let linkedStandbyId: number | null = null;
    let linkedStandbyPurpose: string | null = null;

    if (resolvedTripId && !standby_mode) {
      const linkedTrip = db
        .prepare('SELECT id, vehicle_id, status, commute_type, start_time FROM trip_requests WHERE id = ?')
        .get(resolvedTripId) as { id: number; vehicle_id: number; status: string; commute_type?: string | null; start_time?: string | null } | undefined;
      if (!linkedTrip) {
        res.status(400).json({ error: 'Linked trip order not found. Please select a valid Trip Order.' });
        return;
      }
      tripVehicleId = linkedTrip.vehicle_id;
      linkedTripCommuteType = linkedTrip.commute_type || null;

      // Anti-Fraud Commute Toll Rule: Max 1x Tol Berangkat & 1x Tol Pulang per workday per driver
      if (
        linkedTripCommuteType &&
        ['COMMUTE_TO_FACTORY', 'COMMUTE_TO_HOME'].includes(linkedTripCommuteType) &&
        normalizedCategory === 'Toll'
      ) {
        const tripDayWib = new Date((linkedTrip.start_time ? new Date(linkedTrip.start_time).getTime() : Date.now()) + 7 * 3600_000)
          .toISOString()
          .slice(0, 10);
        const existingSameDirTolls = db
          .prepare(
            `SELECT e.id, tr.start_time
             FROM expenses e
             JOIN trip_requests tr ON tr.id = e.trip_request_id
             WHERE tr.commute_type = ?
               AND LOWER(e.category) = 'toll'
               AND e.approval_status != 'REJECTED'
               AND (e.submitted_by = ? OR (e.driver_profile_id IS NOT NULL AND e.driver_profile_id = ?))`
          )
          .all(linkedTripCommuteType, user.id, resolvedDriverProfileId ?? -1) as Array<{ id: number; start_time?: string | null }>;
        const dupToday = existingSameDirTolls.some((row) => {
          const ms = row.start_time ? new Date(row.start_time).getTime() : NaN;
          if (Number.isNaN(ms)) return false;
          return new Date(ms + 7 * 3600_000).toISOString().slice(0, 10) === tripDayWib;
        });
        if (dupToday) {
          const dirLabel = linkedTripCommuteType === 'COMMUTE_TO_FACTORY' ? 'Tol Berangkat (Home → SEIN-P)' : 'Tol Pulang (SEIN-P → Home)';
          res.status(400).json({
            error: `${dirLabel} untuk hari ini sudah tercatat (maksimal 1× per arah per hari kerja).`,
          });
          return;
        }
      }
    } else if (activeStandbyRow) {
      // Flexible Executive Standby Mode: Driver can claim Toll, Parking, etc. without regular Trip Order
      resolvedTripId = null;
      linkedStandbyId = activeStandbyRow.id;
      linkedStandbyPurpose = activeStandbyRow.purpose;
      if (activeStandbyRow.vehicle_id) {
        tripVehicleId = activeStandbyRow.vehicle_id;
      }
    } else if (fareAssignmentRequired && require_trip_order === true) {
      res.status(400).json({
        error: 'Parking and Toll expenses must be linked to a Trip Order, Commute, or Executive Standby assignment.',
      });
      return;
    }

    let resolvedVehicleId: number | null = tripVehicleId || (vehicle_id ? Number(vehicle_id) : null);
    if (user.role === 'DRV' && resolvedDriverProfileId && !tripVehicleId) {
      const activeAsnVeh = db
        .prepare('SELECT vehicle_id FROM assignments WHERE driver_profile_id = ? AND is_current = 1 ORDER BY id DESC LIMIT 1')
        .get(resolvedDriverProfileId) as { vehicle_id: number } | undefined;
      const dedicatedVehs = db
        .prepare('SELECT id FROM vehicles WHERE default_driver_id = ? ORDER BY id ASC')
        .all(resolvedDriverProfileId) as Array<{ id: number }>;
      const driverAllowedVehicleIds = new Set<number>([
        ...(activeAsnVeh ? [activeAsnVeh.vehicle_id] : []),
        ...dedicatedVehs.map((v) => v.id),
      ]);
      const primaryDriverVehicleId = activeAsnVeh?.vehicle_id ?? dedicatedVehs[0]?.id ?? null;

      if (!resolvedVehicleId && primaryDriverVehicleId) {
        resolvedVehicleId = primaryDriverVehicleId;
      } else if (resolvedVehicleId && driverAllowedVehicleIds.size > 0 && !driverAllowedVehicleIds.has(resolvedVehicleId)) {
        const requestedVeh = db.prepare('SELECT default_driver_id FROM vehicles WHERE id = ?').get(resolvedVehicleId) as
          | { default_driver_id: number | null }
          | undefined;
        if (requestedVeh?.default_driver_id && requestedVeh.default_driver_id !== resolvedDriverProfileId && primaryDriverVehicleId) {
          resolvedVehicleId = primaryDriverVehicleId;
        }
      }
    }

    if (!resolvedVehicleId || !category || amount === undefined || !description) {
      res.status(400).json({ error: 'vehicle_id, category, amount, and description are mandatory (EXP-02)' });
      return;
    }

    const vehRow = db
      .prepare('SELECT id, energy_type, registration_plate, default_driver_id FROM vehicles WHERE id = ?')
      .get(resolvedVehicleId) as { id: number; energy_type: string; registration_plate: string; default_driver_id?: number | null } | undefined;
    if (!vehRow) {
      res.status(404).json({ error: 'Selected vehicle not found' });
      return;
    }
    if (normalizedCategory === 'Charging' && vehRow.energy_type !== 'Electric') {
      res.status(400).json({
        error: `Struk Charge EV hanya tersedia untuk mobil listrik (EV). Kendaraan ${vehRow.registration_plate} bertipe ${vehRow.energy_type}.`,
      });
      return;
    }

    const numAmount = Number(amount);
    if (Number.isNaN(numAmount) || numAmount <= 0) {
      res.status(400).json({ error: 'Expense amount must be a positive number (EXP-02)' });
      return;
    }

    // Unified Operational Funds (Reimbursement removed)
    const normalizedPaymentSource = 'OPERATIONAL_FUNDS';
    const isNoReceiptFlag = no_receipt === true || no_receipt === 1 || no_receipt === '1' ? 1 : 0;
    const isScannedFlag = is_scanned === true || is_scanned === 1 || is_scanned === '1' ? 1 : 0;

    // Only Parkir Liar (Parking + no_receipt=1) may bypass receipt photo
    if (isNoReceiptFlag === 1 && normalizedCategory !== 'Parking') {
      res.status(400).json({
        error: 'No-receipt option is only available for Parkir Liar (Unofficial Parking). Please attach a receipt photo.',
      });
      return;
    }

    let finalDocId: number | null = receipt_document_id ? Number(receipt_document_id) : null;
    let finalDataUrl: string | null = null;
    let finalFilename: string | null = receipt_filename ? String(receipt_filename).trim() : null;

    const rawDataUrlOrBase64 = isNoReceiptFlag ? null : receipt_base64 || receipt_data_url;
    if (rawDataUrlOrBase64 && typeof rawDataUrlOrBase64 === 'string') {
      let inferredMime = receipt_mime_type || 'image/jpeg';
      let rawBase64 = rawDataUrlOrBase64;
      const dataUriMatch = rawDataUrlOrBase64.match(/^data:([^;]+);base64,(.+)$/);
      if (dataUriMatch) {
        inferredMime = dataUriMatch[1];
        rawBase64 = dataUriMatch[2];
      }

      const allowedMimes = ['application/pdf', 'image/png', 'image/jpeg', 'image/webp'];
      if (!allowedMimes.includes(inferredMime)) {
        res.status(400).json({ error: `Disallowed receipt file type: ${inferredMime}. Allowed: PDF, PNG, JPEG, WEBP` });
        return;
      }

      const buffer = Buffer.from(rawBase64, 'base64');
      const MAX_RECEIPT_BYTES = 8 * 1024 * 1024;
      if (buffer.length === 0 || buffer.length > MAX_RECEIPT_BYTES) {
        res.status(400).json({ error: `Receipt file size (${buffer.length} bytes) exceeds 8 MB limit or is empty` });
        return;
      }

      // Anti-Malware / Cyber Defense: scan for EICAR standard antivirus test signature
      const asciiPreview = buffer.subarray(0, 512).toString('utf8');
      if (asciiPreview.includes('EICAR-STANDARD-ANTIVIRUS-TEST-FILE')) {
        recordAudit(db, req.user, 'MALWARE_RECEIPT_BLOCKED', 'DOCUMENT', finalFilename || 'receipt');
        res.status(422).json({ error: 'Malicious file content detected (EICAR signature quarantined)' });
        return;
      }

      // Cyber Defense: Validate magic bytes to refuse disguised PE/ELF/Script executables
      if (
        (buffer[0] === 0x4d && buffer[1] === 0x5a) || // Windows PE / EXE 'MZ'
        (buffer[0] === 0x7f && buffer[1] === 0x45 && buffer[2] === 0x4c && buffer[3] === 0x46) || // Linux ELF
        (buffer[0] === 0x23 && buffer[1] === 0x21) // Shebang script '#!'
      ) {
        recordAudit(db, req.user, 'EXECUTABLE_RECEIPT_BLOCKED', 'DOCUMENT', finalFilename || 'receipt');
        res.status(400).json({ error: 'Executable file disguised as receipt refused' });
        return;
      }

      const isPdfMagic = buffer.subarray(0, 4).toString('ascii') === '%PDF';
      const isPngMagic = buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
      const isJpegMagic = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
      const isWebpMagic = buffer.subarray(0, 4).toString('ascii') === 'RIFF';

      if (
        (inferredMime === 'application/pdf' && !isPdfMagic) ||
        (inferredMime === 'image/png' && !isPngMagic) ||
        (inferredMime === 'image/jpeg' && !isJpegMagic) ||
        (inferredMime === 'image/webp' && !isWebpMagic)
      ) {
        res.status(400).json({ error: 'File content signature does not match declared MIME type' });
        return;
      }

      finalFilename = finalFilename || `receipt_${Date.now()}.${inferredMime === 'application/pdf' ? 'pdf' : inferredMime.split('/')[1] || 'jpg'}`;
      finalDataUrl = `data:${inferredMime};base64,${rawBase64}`;

      const docRes = db
        .prepare(
          `INSERT INTO documents (
            entity_type, entity_id, doc_type, file_name, mime_type, size_bytes, content_base64,
            is_personal_restricted, version_number, uploaded_by
          ) VALUES ('EXPENSE', 0, 'Receipt', ?, ?, ?, ?, 0, 1, ?)`
        )
        .run(finalFilename, inferredMime, buffer.length, rawBase64, req.user!.id);

      finalDocId = Number(docRes.lastInsertRowid);
    } else if (finalDocId && !isNoReceiptFlag) {
      const existingDoc = db.prepare('SELECT file_name, mime_type, content_base64 FROM documents WHERE id = ?').get(finalDocId) as
        | { file_name: string; mime_type: string; content_base64: string }
        | undefined;
      if (existingDoc) {
        finalFilename = existingDoc.file_name;
        finalDataUrl = `data:${existingDoc.mime_type};base64,${existingDoc.content_base64}`;
      }
    }

    // Mandatory Receipt Photo enforcement for all non-Parkir-Liar claims submitted by drivers (or when require_receipt=true)
    const mustAttachReceipt = !(normalizedCategory === 'Parking' && isNoReceiptFlag === 1) && (user.role === 'DRV' || require_receipt === true);
    if (mustAttachReceipt && !finalDocId && !finalDataUrl) {
      res.status(400).json({
        code: 'RECEIPT_PHOTO_REQUIRED',
        error: 'Foto struk wajib diunggah untuk kategori ini. Hanya Parkir Liar (Tanpa Struk) yang dapat diajukan tanpa foto struk.',
      });
      return;
    }

    // Evaluate FM-defined Standby expense limit (allow submission with Over-Limit flag + mandatory Head of WS approval)
    let isOverLimitFlag = 0;
    let overLimitAmount = 0;
    let requiresHwsApprovalFlag = 0;
    let hwsApprovalStatusVal: string | null = null;
    let standbyBudgetSummary: {
      limit: number;
      used: number;
      remaining: number;
      is_over_limit: boolean;
      over_limit_amount: number;
      requires_hws_approval: boolean;
    } | null = null;

    if (linkedStandbyId && activeStandbyRow) {
      const prevUsedRow = db
        .prepare(
          `SELECT COALESCE(SUM(amount), 0) as total
           FROM expenses
           WHERE standby_request_id = ? AND approval_status != 'REJECTED'`
        )
        .get(linkedStandbyId) as { total?: number } | undefined;
      const prevUsed = Number(prevUsedRow?.total || 0);
      const projectedUsed = prevUsed + numAmount;
      const limitVal = Number(activeStandbyRow.expense_limit || 0);
      if (projectedUsed > limitVal) {
        isOverLimitFlag = 1;
        overLimitAmount = Number((projectedUsed - limitVal).toFixed(2));
        requiresHwsApprovalFlag = 1;
        hwsApprovalStatusVal = 'PENDING';
      }
      standbyBudgetSummary = {
        limit: limitVal,
        used: projectedUsed,
        remaining: Math.max(0, limitVal - projectedUsed),
        is_over_limit: isOverLimitFlag === 1,
        over_limit_amount: overLimitAmount,
        requires_hws_approval: requiresHwsApprovalFlag === 1,
      };
    }

    const result = db
      .prepare(
        `INSERT INTO expenses (
          vehicle_id, trip_request_id, submitted_by, driver_profile_id, date_time, category, amount, submitted_amount,
          fare_assignment_required, description, payment_source, no_receipt, is_scanned,
          receipt_document_id, receipt_data_url, receipt_filename, reimbursement_status,
          standby_request_id, standby_purpose, is_over_limit, over_limit_amount, requires_hws_approval, hws_approval_status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'NOT_APPLICABLE', ?, ?, ?, ?, ?, ?)`
      )
      .run(
        resolvedVehicleId,
        resolvedTripId,
        user.id,
        resolvedDriverProfileId,
        date_time || new Date().toISOString(),
        normalizedCategory,
        numAmount,
        numAmount,
        fareAssignmentRequired ? 1 : 0,
        String(description).trim(),
        normalizedPaymentSource,
        isNoReceiptFlag,
        isScannedFlag,
        finalDocId,
        finalDataUrl,
        finalFilename,
        linkedStandbyId,
        linkedStandbyPurpose,
        isOverLimitFlag,
        overLimitAmount,
        requiresHwsApprovalFlag,
        hwsApprovalStatusVal
      );

    const expenseId = Number(result.lastInsertRowid);
    if (finalDocId) {
      db.prepare('UPDATE documents SET entity_id = ? WHERE id = ?').run(expenseId, finalDocId);
    }

    // Real Weekly Operational Funds Wallet: deduct immediately from driver's Operational Funds & log ledger transaction
    let updatedBalance: number | null = null;
    let operationalSummary: ReturnType<typeof getDriverOperationalSummary> | null = null;
    if (resolvedDriverProfileId) {
      const txRes = applyOperationalFundDelta(db, {
        driverProfileId: resolvedDriverProfileId,
        txType: 'EXPENSE_DEDUCT',
        amountDelta: -numAmount,
        relatedExpenseId: expenseId,
        actorUserId: user.id,
        actorName: user.nickname,
        note: `${normalizedCategory}${isNoReceiptFlag === 1 ? ' (Parkir Liar)' : ''} — ${String(description).trim()}`,
      });
      updatedBalance = txRes?.balanceAfter ?? null;
      operationalSummary = getDriverOperationalSummary(db, resolvedDriverProfileId);
    }

    if (isOverLimitFlag === 1 && linkedStandbyId) {
      notifyRole(db, 'HWS', {
        triggerType: 'EXPENSE_OVER_LIMIT_PENDING',
        title: `Klaim Standby Over-Limit (+Rp ${overLimitAmount.toLocaleString('id-ID')})`,
        body: `${user.nickname} mengajukan klaim ${normalizedCategory} Rp ${numAmount.toLocaleString('id-ID')} pada Executive Standby (${linkedStandbyPurpose || 'Standby'}) yang melebihi limit FM sebesar Rp ${overLimitAmount.toLocaleString('id-ID')}. Menunggu persetujuan Head of WS.`,
        relatedEntityType: 'EXPENSE',
        relatedEntityId: expenseId,
      });
      notifyRole(db, 'FM', {
        triggerType: 'EXPENSE_OVER_LIMIT_NOTICE',
        title: `Klaim Standby Over-Limit: ${user.nickname}`,
        body: `Klaim ${normalizedCategory} Rp ${numAmount.toLocaleString('id-ID')} (${linkedStandbyPurpose || 'Standby'}) melebihi limit sebesar Rp ${overLimitAmount.toLocaleString('id-ID')} dan telah diteruskan ke Head of WS.`,
        relatedEntityType: 'EXPENSE',
        relatedEntityId: expenseId,
      });
    } else if (user.role === 'DRV') {
      notifyRole(db, 'FM', {
        triggerType: 'OPERATIONAL_EXPENSE_PENDING',
        title: `Persetujuan Dana Operasional: ${normalizedCategory}${isNoReceiptFlag === 1 ? ' (Parkir Liar)' : ''}`,
        body: `${user.nickname} mengajukan ${normalizedCategory} Rp ${numAmount.toLocaleString('id-ID')}${fareAssignmentRequired ? ' (memerlukan Fare Assignment FM)' : ''}.`,
        relatedEntityType: 'EXPENSE',
        relatedEntityId: expenseId,
      });
    }

    const created = db.prepare('SELECT * FROM expenses WHERE id = ?').get(expenseId);
    recordAudit(db, req.user, 'EXPENSE_CREATED', 'EXPENSE', expenseId, null, created);
    res.status(201).json({
      expense: created,
      operational_funds_balance: updatedBalance,
      petty_cash_balance: updatedBalance,
      operational_summary: operationalSummary,
      standby_budget: standbyBudgetSummary,
    });
  });

  app.patch('/api/expenses/:id', requireAuth, requireRoles(['ADM', 'FM']), (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const id = Number(req.params.id);
    const prev = db.prepare('SELECT * FROM expenses WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!prev) {
      res.status(404).json({ error: 'Expense not found' });
      return;
    }

    const prevApproval = String(prev.approval_status || 'PENDING').toUpperCase();
    const { amount, fare_assigned_amount, description, approval_status, reason } = req.body ?? {};
    const nextDesc = description !== undefined ? String(description) : String(prev.description);
    const normalizedApproval =
      approval_status !== undefined
        ? String(approval_status).toUpperCase() === 'APPROVED'
          ? 'APPROVED'
          : String(approval_status).toUpperCase() === 'REJECTED'
          ? 'REJECTED'
          : 'PENDING'
        : prevApproval;

    // Prevent double approval or flipping a finalized decision
    if (['APPROVED', 'REJECTED'].includes(prevApproval) && approval_status !== undefined) {
      res.status(409).json({
        code: 'EXPENSE_ALREADY_FINALIZED',
        error: `Klaim Dana Operasional ini sudah berstatus ${prevApproval} dan terkunci.`,
      });
      return;
    }

    // Over-Limit Standby Expense Guard: FM cannot approve before Head of WS approves the over-limit variance
    if (
      Number(prev.requires_hws_approval || 0) === 1 &&
      String(prev.hws_approval_status || 'PENDING').toUpperCase() !== 'APPROVED' &&
      normalizedApproval === 'APPROVED' &&
      user.role === 'FM'
    ) {
      res.status(409).json({
        code: 'HWS_OVER_LIMIT_APPROVAL_REQUIRED',
        error: 'Klaim Standby Over-Limit wajib disetujui Head of WS terlebih dahulu sebelum FM dapat menyetujui.',
      });
      return;
    }

    const prevAmount = Number(prev.amount || 0);
    const isFareAssignedCategory =
      Number(prev.fare_assignment_required || 0) === 1 ||
      ['Parking', 'Toll'].includes(String(prev.category || ''));

    let nextAmount = prevAmount;
    let fareAssignedVal: number | null = prev.fare_assigned_amount !== undefined && prev.fare_assigned_amount !== null ? Number(prev.fare_assigned_amount) : null;
    let fareAssignedBy: number | null = prev.fare_assigned_by ? Number(prev.fare_assigned_by) : null;
    let fareAssignedByName: string | null = prev.fare_assigned_by_name ? String(prev.fare_assigned_by_name) : null;
    let fareAssignedAt: string | null = prev.fare_assigned_at ? String(prev.fare_assigned_at) : null;

    if (normalizedApproval === 'APPROVED' && isFareAssignedCategory) {
      const candidateFare =
        fare_assigned_amount !== undefined && fare_assigned_amount !== ''
          ? Number(fare_assigned_amount)
          : amount !== undefined && amount !== ''
          ? Number(amount)
          : prevAmount;
      if (Number.isNaN(candidateFare) || candidateFare <= 0) {
        res.status(400).json({ error: 'Valid Fare Assignment amount (> 0) is required for Parking and Toll approval.' });
        return;
      }
      nextAmount = candidateFare;
      fareAssignedVal = candidateFare;
      fareAssignedBy = user.id;
      fareAssignedByName = user.nickname;
      fareAssignedAt = new Date().toISOString();
    } else if (amount !== undefined && amount !== '') {
      const parsedAmt = Number(amount);
      if (Number.isNaN(parsedAmt) || parsedAmt <= 0) {
        res.status(400).json({ error: 'Expense amount must be a positive number' });
        return;
      }
      nextAmount = parsedAmt;
    }

    db.prepare(
      `UPDATE expenses
       SET amount = ?,
           fare_assigned_amount = ?,
           fare_assigned_by = ?,
           fare_assigned_by_name = ?,
           fare_assigned_at = ?,
           description = ?,
           approval_status = ?,
           reimbursement_status = 'NOT_APPLICABLE',
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      nextAmount,
      fareAssignedVal,
      fareAssignedBy,
      fareAssignedByName,
      fareAssignedAt,
      nextDesc,
      normalizedApproval,
      id
    );

    const expDriverProfileId =
      Number(prev.driver_profile_id || 0) ||
      ((db.prepare('SELECT id FROM driver_profiles WHERE user_id = ?').get(Number(prev.submitted_by)) as { id: number } | undefined)?.id ?? 0);

    // Real Weekly Operational Funds Wallet Accounting:
    // - On APPROVED: do NOT auto-replenish! Balance stays reduced; only reconcile delta if FM adjusted Fare Assignment.
    // - On REJECTED: refund the deducted amount back to the driver's Operational Funds wallet.
    let updatedBalance: number | null = null;
    if (expDriverProfileId && !['APPROVED', 'REJECTED'].includes(prevApproval)) {
      if (normalizedApproval === 'REJECTED') {
        const tx = applyOperationalFundDelta(db, {
          driverProfileId: expDriverProfileId,
          txType: 'EXPENSE_REJECTED_REFUND',
          amountDelta: prevAmount,
          relatedExpenseId: id,
          actorUserId: user.id,
          actorName: user.nickname,
          note: `Pengembalian saldo klaim ditolak (${prev.category})${reason ? `: ${reason}` : ''}`,
        });
        updatedBalance = tx?.balanceAfter ?? null;
      } else if (normalizedApproval === 'APPROVED' && nextAmount !== prevAmount) {
        const diffRefundOrExtra = Number((prevAmount - nextAmount).toFixed(2));
        const tx = applyOperationalFundDelta(db, {
          driverProfileId: expDriverProfileId,
          txType: 'FARE_ADJUSTMENT',
          amountDelta: diffRefundOrExtra,
          relatedExpenseId: id,
          actorUserId: user.id,
          actorName: user.nickname,
          note: `Penyesuaian Fare Assignment FM (${prev.category}): Rp ${prevAmount.toLocaleString('id-ID')} -> Rp ${nextAmount.toLocaleString('id-ID')}`,
        });
        updatedBalance = tx?.balanceAfter ?? null;
      }
    }

    if (approval_status && normalizedApproval !== prevApproval) {
      db.prepare('INSERT INTO expense_decisions (expense_id, decider_id, decision, reason) VALUES (?, ?, ?, ?)').run(
        id,
        user.id,
        normalizedApproval,
        reason || (isFareAssignedCategory && normalizedApproval === 'APPROVED' ? `FM Approved with Fare Assignment Rp ${nextAmount.toLocaleString('id-ID')}` : 'Reviewed by FM')
      );

      try {
        sendUserNotification(db, {
          userId: Number(prev.submitted_by),
          triggerType: normalizedApproval === 'APPROVED' ? 'OPERATIONAL_EXPENSE_APPROVED' : 'OPERATIONAL_EXPENSE_REJECTED',
          title:
            normalizedApproval === 'APPROVED'
              ? `Dana Operasional Disetujui (${prev.category})`
              : `Dana Operasional Ditolak (${prev.category})`,
          body:
            normalizedApproval === 'APPROVED'
              ? `${prev.category} Rp ${nextAmount.toLocaleString('id-ID')} disetujui oleh ${user.nickname}${isFareAssignedCategory ? ' (Fare Assignment dikonfirmasi)' : ''}.`
              : `${prev.category} Rp ${prevAmount.toLocaleString('id-ID')} ditolak oleh ${user.nickname}. Saldo dikembalikan ke Dana Operasional Anda.`,
          relatedEntityType: 'EXPENSE',
          relatedEntityId: id,
        });
      } catch {}
    }

    const updated = db.prepare('SELECT * FROM expenses WHERE id = ?').get(id);
    recordAudit(db, req.user, 'EXPENSE_UPDATED', 'EXPENSE', id, prev, updated);
    res.json({ expense: updated, operational_funds_balance: updatedBalance });
  });

  // Head of WS Over-Limit Standby Expense Approval Endpoint
  app.post('/api/expenses/:id/hws-decision', requireAuth, requireRoles(['HWS', 'ADM']), (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const id = Number(req.params.id);
    const decision = String(req.body?.decision || '').toUpperCase();
    const notes = req.body?.notes ? String(req.body.notes).trim() : null;

    if (!['APPROVED', 'REJECTED'].includes(decision)) {
      res.status(400).json({ error: 'decision must be APPROVED or REJECTED' });
      return;
    }

    const prev = db.prepare('SELECT * FROM expenses WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!prev) {
      res.status(404).json({ error: 'Expense not found' });
      return;
    }
    if (Number(prev.requires_hws_approval || 0) !== 1) {
      res.status(400).json({ error: 'Klaim biaya ini tidak memerlukan persetujuan Over-Limit Head of WS.' });
      return;
    }
    if (String(prev.hws_approval_status || '').toUpperCase() === 'APPROVED') {
      res.status(409).json({ error: 'Klaim Over-Limit ini sudah disetujui Head of WS dan terkunci.' });
      return;
    }

    const nowIso = new Date().toISOString();
    if (decision === 'APPROVED') {
      db.prepare(
        `UPDATE expenses
         SET hws_approval_status = 'APPROVED', hws_approved_by = ?, hws_approved_by_name = ?, hws_approved_at = ?, hws_notes = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(user.id, user.nickname, nowIso, notes, id);

      notifyRole(db, 'FM', {
        triggerType: 'EXPENSE_OVER_LIMIT_HWS_APPROVED',
        title: 'Klaim Standby Over-Limit Disetujui Head of WS',
        body: `Head of WS (${user.nickname}) menyetujui klaim Over-Limit Rp ${Number(prev.amount || 0).toLocaleString('id-ID')} (${prev.standby_purpose || 'Standby'}). FM kini dapat menyelesaikan persetujuan.`,
        relatedEntityType: 'EXPENSE',
        relatedEntityId: id,
      });
    } else {
      db.prepare(
        `UPDATE expenses
         SET hws_approval_status = 'REJECTED', hws_approved_by = ?, hws_approved_by_name = ?, hws_approved_at = ?, hws_notes = ?,
             approval_status = 'REJECTED', reimbursement_status = 'NOT_APPLICABLE', updated_at = datetime('now')
         WHERE id = ?`
      ).run(user.id, user.nickname, nowIso, notes, id);

      const expDriverProfileId =
        Number(prev.driver_profile_id || 0) ||
        ((db.prepare('SELECT id FROM driver_profiles WHERE user_id = ?').get(Number(prev.submitted_by)) as { id: number } | undefined)?.id ?? 0);
      if (
        expDriverProfileId &&
        !['APPROVED', 'REJECTED'].includes(String(prev.approval_status || '').toUpperCase())
      ) {
        applyOperationalFundDelta(db, {
          driverProfileId: expDriverProfileId,
          txType: 'EXPENSE_REJECTED_REFUND',
          amountDelta: Number(prev.amount || 0),
          relatedExpenseId: id,
          actorUserId: user.id,
          actorName: user.nickname,
          note: `Pengembalian saldo Over-Limit ditolak Head of WS${notes ? `: ${notes}` : ''}`,
        });
      }
      sendUserNotification(db, {
        userId: Number(prev.submitted_by),
        triggerType: 'EXPENSE_OVER_LIMIT_REJECTED',
        title: 'Klaim Standby Over-Limit Ditolak Head of WS',
        body: `Klaim biaya Over-Limit Rp ${Number(prev.amount || 0).toLocaleString('id-ID')} ditolak oleh Head of WS${notes ? `: ${notes}` : ''}. Saldo dikembalikan ke Dana Operasional.`,
        relatedEntityType: 'EXPENSE',
        relatedEntityId: id,
      });
    }

    db.prepare('INSERT INTO expense_decisions (expense_id, decider_id, decision, reason) VALUES (?, ?, ?, ?)').run(
      id,
      user.id,
      decision,
      notes || `Head of WS Over-Limit ${decision}`
    );

    const updated = db.prepare('SELECT * FROM expenses WHERE id = ?').get(id);
    recordAudit(db, user, 'EXPENSE_HWS_OVER_LIMIT_DECISION', 'EXPENSE', id, prev, updated);
    res.json({ expense: updated });
  });

  // Delete receipt photo from an expense or delete a pending expense claim
  app.delete('/api/expenses/:id/receipt', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const id = Number(req.params.id);
    const prev = db.prepare('SELECT * FROM expenses WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!prev) {
      res.status(404).json({ error: 'Expense not found' });
      return;
    }
    if (Number(prev.submitted_by) !== user.id && !isPrivilegedRole(user)) {
      res.status(403).json({ error: 'Forbidden: cannot modify another user expense receipt' });
      return;
    }

    if (prev.receipt_document_id) {
      try {
        db.prepare('DELETE FROM documents WHERE id = ?').run(Number(prev.receipt_document_id));
      } catch {}
    }

    db.prepare(
      "UPDATE expenses SET receipt_document_id = NULL, receipt_data_url = NULL, receipt_filename = NULL, updated_at = datetime('now') WHERE id = ?"
    ).run(id);

    const updated = db.prepare('SELECT * FROM expenses WHERE id = ?').get(id);
    recordAudit(db, user, 'EXPENSE_RECEIPT_DELETED', 'EXPENSE', id, prev, updated);
    res.json({ ok: true, expense: updated });
  });

  app.delete('/api/expenses/:id', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const id = Number(req.params.id);
    const prev = db.prepare('SELECT * FROM expenses WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!prev) {
      res.status(404).json({ error: 'Expense not found' });
      return;
    }
    if (Number(prev.submitted_by) !== user.id && !isPrivilegedRole(user)) {
      res.status(403).json({ error: 'Forbidden: cannot delete another user expense claim' });
      return;
    }
    if (String(prev.approval_status) === 'APPROVED' && !isPrivilegedRole(user)) {
      res.status(400).json({ error: 'Cannot delete an already approved expense claim' });
      return;
    }

    const expDriverProfileId =
      Number(prev.driver_profile_id || 0) ||
      ((db.prepare('SELECT id FROM driver_profiles WHERE user_id = ?').get(Number(prev.submitted_by)) as { id: number } | undefined)?.id ?? 0);

    // Detach FK references in ledger & trip_stops before deleting expense row
    try {
      db.prepare('UPDATE operational_fund_transactions SET related_expense_id = NULL WHERE related_expense_id = ?').run(id);
      db.prepare('UPDATE trip_stops SET parking_expense_id = NULL WHERE parking_expense_id = ?').run(id);
    } catch {}

    if (expDriverProfileId && String(prev.approval_status) === 'PENDING') {
      applyOperationalFundDelta(db, {
        driverProfileId: expDriverProfileId,
        txType: 'EXPENSE_DELETED_REFUND',
        amountDelta: Number(prev.amount || 0),
        relatedExpenseId: null,
        actorUserId: user.id,
        actorName: user.nickname,
        note: `Pengembalian saldo klaim dihapus (${prev.category})`,
      });
    }

    if (prev.receipt_document_id) {
      try {
        db.prepare('DELETE FROM documents WHERE id = ?').run(Number(prev.receipt_document_id));
      } catch {}
    }
    db.prepare('DELETE FROM expense_decisions WHERE expense_id = ?').run(id);
    db.prepare('DELETE FROM expenses WHERE id = ?').run(id);

    recordAudit(db, user, 'EXPENSE_DELETED', 'EXPENSE', id, prev, null);
    res.json({ ok: true, deletedId: id });
  });

  // ============================================================================
  // OPERATIONAL FUNDS (DANA OPERASIONAL) — SUMMARY, TOP-UP PROPOSALS, FM DIRECT TOP-UP & LEDGER
  // ============================================================================

  app.get('/api/operational-funds/summary', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    if (isPrivilegedRole(user)) {
      const drvs = db.prepare('SELECT id, full_name, user_id FROM driver_profiles ORDER BY id ASC').all() as Array<{
        id: number;
        full_name: string;
        user_id: number;
      }>;
      const summaries = drvs.map((d) => ({
        full_name: d.full_name,
        user_id: d.user_id,
        ...getDriverOperationalSummary(db, d.id),
      }));
      res.json({ summaries });
      return;
    }
    const ownDrv = db
      .prepare('SELECT id, full_name, user_id FROM driver_profiles WHERE user_id = ? OR id = ? LIMIT 1')
      .get(user.id, user.driver_profile_id ?? -1) as { id: number; full_name: string; user_id: number } | undefined;
    if (!ownDrv) {
      res.json({ summaries: [], summary: null });
      return;
    }
    const summary = {
      full_name: ownDrv.full_name,
      user_id: ownDrv.user_id,
      ...getDriverOperationalSummary(db, ownDrv.id),
    };
    res.json({ summaries: [summary], summary });
  });

  app.get('/api/operational-funds/ledger', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const requestedDriverId = req.query.driver_profile_id ? Number(req.query.driver_profile_id) : null;

    if (isPrivilegedRole(user)) {
      const rows = requestedDriverId
        ? db
            .prepare(
              `SELECT t.*, dp.full_name as driver_name
               FROM operational_fund_transactions t
               JOIN driver_profiles dp ON dp.id = t.driver_profile_id
               WHERE t.driver_profile_id = ?
               ORDER BY t.id DESC
               LIMIT 200`
            )
            .all(requestedDriverId)
        : db
            .prepare(
              `SELECT t.*, dp.full_name as driver_name
               FROM operational_fund_transactions t
               JOIN driver_profiles dp ON dp.id = t.driver_profile_id
               ORDER BY t.id DESC
               LIMIT 250`
            )
            .all();
      res.json({ transactions: rows });
      return;
    }

    const ownDrv = db
      .prepare('SELECT id FROM driver_profiles WHERE user_id = ? OR id = ? LIMIT 1')
      .get(user.id, user.driver_profile_id ?? -1) as { id?: number } | undefined;
    if (!ownDrv?.id) {
      res.json({ transactions: [] });
      return;
    }
    const rows = db
      .prepare(
        `SELECT t.*, dp.full_name as driver_name
         FROM operational_fund_transactions t
         JOIN driver_profiles dp ON dp.id = t.driver_profile_id
         WHERE t.driver_profile_id = ?
         ORDER BY t.id DESC
         LIMIT 200`
      )
      .all(ownDrv.id);
    res.json({ transactions: rows });
  });

  app.get('/api/operational-funds/topup-requests', requireAuth, blockShuttleDriverFromCompanyCar, (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const baseQuery = `
      SELECT r.*, dp.full_name as driver_name, dp.petty_cash_balance as current_balance,
             dp.weekly_operational_budget,
             (SELECT v.registration_plate FROM vehicles v WHERE v.default_driver_id = dp.id ORDER BY v.id ASC LIMIT 1) as vehicle_plate
      FROM operational_fund_topup_requests r
      JOIN driver_profiles dp ON dp.id = r.driver_profile_id
    `;
    let rows: Array<Record<string, unknown>>;
    if (isPrivilegedRole(user)) {
      rows = db.prepare(`${baseQuery} ORDER BY CASE WHEN r.status IN ('PENDING_FM', 'PENDING_HWS') THEN 0 ELSE 1 END, r.id DESC LIMIT 200`).all() as Array<
        Record<string, unknown>
      >;
    } else {
      const ownDrv = db
        .prepare('SELECT id FROM driver_profiles WHERE user_id = ? OR id = ? LIMIT 1')
        .get(user.id, user.driver_profile_id ?? -1) as { id?: number } | undefined;
      if (!ownDrv?.id) {
        res.json({ requests: [] });
        return;
      }
      rows = db
        .prepare(`${baseQuery} WHERE r.driver_profile_id = ? ORDER BY r.id DESC LIMIT 100`)
        .all(ownDrv.id) as Array<Record<string, unknown>>;
    }
    res.json({ requests: rows });
  });

  // Mechanism 1: Driver Proposes Operational Funds Top-Up -> Requires FM Approval (and Head of WS if > Rp 2.5M/week)
  app.post('/api/operational-funds/topup-requests', requireAuth, requireRoles(['DRV', 'FM', 'ADM']), blockShuttleDriverFromCompanyCar, (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const requestedAmount = Number(req.body?.requested_amount ?? req.body?.amount);
    const notes = req.body?.notes ? String(req.body.notes).trim() : null;

    if (Number.isNaN(requestedAmount) || requestedAmount <= 0) {
      res.status(400).json({ error: 'Valid top-up amount (> 0) is required' });
      return;
    }

    let driverProfileId = req.body?.driver_profile_id ? Number(req.body.driver_profile_id) : null;
    if (user.role === 'DRV') {
      const ownDrv = db
        .prepare('SELECT id FROM driver_profiles WHERE user_id = ? OR id = ? LIMIT 1')
        .get(user.id, user.driver_profile_id ?? -1) as { id?: number } | undefined;
      driverProfileId = ownDrv?.id ?? null;
    }
    if (!driverProfileId) {
      res.status(400).json({ error: 'Driver profile not found' });
      return;
    }

    const drv = db.prepare('SELECT id, full_name, user_id, petty_cash_balance, weekly_operational_budget FROM driver_profiles WHERE id = ?').get(driverProfileId) as
      | { id: number; full_name: string; user_id: number; petty_cash_balance: number; weekly_operational_budget?: number }
      | undefined;
    if (!drv) {
      res.status(404).json({ error: 'Driver profile not found' });
      return;
    }

    const summary = getDriverOperationalSummary(db, driverProfileId);
    const weeklyTopupBefore = summary.weekly_topup_total;
    const weeklyTopupProjected = weeklyTopupBefore + requestedAmount;
    const weeklyCap = summary.weekly_operational_budget || DEFAULT_WEEKLY_OPERATIONAL_FUNDS;
    const requiresHws = weeklyTopupProjected > weeklyCap ? 1 : 0;

    const ins = db
      .prepare(
        `INSERT INTO operational_fund_topup_requests (
          driver_profile_id, requested_by_user_id, requested_by_name, requested_by_role,
          request_type, mode, requested_amount, notes, status,
          requires_hws_approval, weekly_topup_before, weekly_topup_projected
        ) VALUES (?, ?, ?, ?, 'DRIVER_PROPOSAL', 'ADD', ?, ?, 'PENDING_FM', ?, ?, ?)`
      )
      .run(
        driverProfileId,
        user.id,
        user.nickname,
        user.role,
        requestedAmount,
        notes,
        requiresHws,
        weeklyTopupBefore,
        weeklyTopupProjected
      );

    const reqId = Number(ins.lastInsertRowid);
    const created = db
      .prepare(
        `SELECT r.*, dp.full_name as driver_name, dp.petty_cash_balance as current_balance
         FROM operational_fund_topup_requests r
         JOIN driver_profiles dp ON dp.id = r.driver_profile_id
         WHERE r.id = ?`
      )
      .get(reqId);

    notifyRole(db, 'FM', {
      triggerType: 'OPERATIONAL_TOPUP_PROPOSED',
      title: `Pengajuan Top-Up Dana Operasional: ${drv.full_name}`,
      body: `${drv.full_name} mengajukan Top-Up Dana Operasional Rp ${requestedAmount.toLocaleString('id-ID')}${notes ? ` (${notes})` : ''}${requiresHws ? ' — Melebihi pagu Rp 2,5 jt/minggu (memerlukan persetujuan Head of WS setelah FM)' : ''}.`,
      relatedEntityType: 'OPERATIONAL_TOPUP',
      relatedEntityId: reqId,
    });

    recordAudit(db, user, 'OPERATIONAL_TOPUP_REQUESTED', 'OPERATIONAL_TOPUP', reqId, null, created);
    res.status(201).json({ ok: true, request: created, operational_summary: summary });
  });

  // FM & Head of WS Decision on Operational Funds Top-Up Requests
  app.post('/api/operational-funds/topup-requests/:id/decision', requireAuth, requireRoles(['FM', 'HWS', 'ADM']), (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const reqId = Number(req.params.id);
    const decision = String(req.body?.decision || '').toUpperCase();
    const notes = req.body?.notes ? String(req.body.notes).trim() : null;
    const customAmountRaw = req.body?.approved_amount ?? req.body?.amount;

    if (!['APPROVED', 'REJECTED'].includes(decision)) {
      res.status(400).json({ error: 'decision must be APPROVED or REJECTED' });
      return;
    }

    const existing = db
      .prepare(
        `SELECT r.*, dp.full_name as driver_name, dp.user_id as driver_user_id, dp.petty_cash_balance as current_balance
         FROM operational_fund_topup_requests r
         JOIN driver_profiles dp ON dp.id = r.driver_profile_id
         WHERE r.id = ?`
      )
      .get(reqId) as Record<string, unknown> | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Top-up request not found' });
      return;
    }

    const curStatus = String(existing.status || '').toUpperCase();
    if (curStatus === 'APPROVED' || curStatus === 'REJECTED') {
      res.status(409).json({ error: `Pengajuan Top-Up ini sudah berstatus ${curStatus} dan terkunci.` });
      return;
    }

    const driverProfileId = Number(existing.driver_profile_id);
    const driverUserId = Number(existing.driver_user_id);
    const driverName = String(existing.driver_name || 'Driver');
    const summary = getDriverOperationalSummary(db, driverProfileId);
    const weeklyCap = summary.weekly_operational_budget || DEFAULT_WEEKLY_OPERATIONAL_FUNDS;
    const nowIso = new Date().toISOString();

    const parsedCustom =
      customAmountRaw !== undefined && customAmountRaw !== '' && !Number.isNaN(Number(customAmountRaw))
        ? Number(customAmountRaw)
        : null;
    const effectiveAmount =
      parsedCustom !== null
        ? parsedCustom
        : existing.approved_amount !== null && existing.approved_amount !== undefined
        ? Number(existing.approved_amount)
        : Number(existing.requested_amount);

    if (decision === 'APPROVED' && (Number.isNaN(effectiveAmount) || effectiveAmount <= 0)) {
      res.status(400).json({ error: 'Valid approved top-up amount (> 0) is required' });
      return;
    }

    if (curStatus === 'PENDING_FM') {
      if (user.role === 'HWS') {
        res.status(409).json({ error: 'Pengajuan ini masih menunggu persetujuan Tahap 1 dari Fleet Manager.' });
        return;
      }

      if (decision === 'REJECTED') {
        db.prepare(
          `UPDATE operational_fund_topup_requests
           SET status = 'REJECTED', fm_user_id = ?, fm_by_name = ?, fm_decided_at = ?, fm_notes = ?, updated_at = datetime('now')
           WHERE id = ?`
        ).run(user.id, user.nickname, nowIso, notes, reqId);

        sendUserNotification(db, {
          userId: driverUserId,
          triggerType: 'OPERATIONAL_TOPUP_REJECTED',
          title: 'Pengajuan Top-Up Ditolak FM',
          body: `Pengajuan Top-Up Dana Operasional Rp ${Number(existing.requested_amount).toLocaleString('id-ID')} ditolak oleh ${user.nickname}${notes ? `: ${notes}` : ''}.`,
          relatedEntityType: 'OPERATIONAL_TOPUP',
          relatedEntityId: reqId,
        });
      } else {
        const weeklyTopupBefore = summary.weekly_topup_total;
        const weeklyTopupProjected = weeklyTopupBefore + effectiveAmount;
        const exceedsWeeklyCap = weeklyTopupProjected > weeklyCap;

        if (exceedsWeeklyCap && user.role === 'FM') {
          db.prepare(
            `UPDATE operational_fund_topup_requests
             SET status = 'PENDING_HWS',
                 approved_amount = ?,
                 requires_hws_approval = 1,
                 weekly_topup_before = ?,
                 weekly_topup_projected = ?,
                 fm_user_id = ?,
                 fm_by_name = ?,
                 fm_decided_at = ?,
                 fm_notes = ?,
                 updated_at = datetime('now')
             WHERE id = ?`
          ).run(effectiveAmount, weeklyTopupBefore, weeklyTopupProjected, user.id, user.nickname, nowIso, notes, reqId);

          notifyRole(db, 'HWS', {
            triggerType: 'OPERATIONAL_TOPUP_HWS_REQUIRED',
            title: `Persetujuan Head of WS: Top-Up > Rp 2,5 jt/minggu (${driverName})`,
            body: `FM (${user.nickname}) menyetujui Top-Up Rp ${effectiveAmount.toLocaleString('id-ID')} untuk ${driverName}. Total Top-Up minggu ini menjadi Rp ${weeklyTopupProjected.toLocaleString('id-ID')} (melebihi pagu Rp 2.500.000/minggu). Menunggu persetujuan Head of WS.`,
            relatedEntityType: 'OPERATIONAL_TOPUP',
            relatedEntityId: reqId,
          });
        } else {
          db.prepare(
            `UPDATE operational_fund_topup_requests
             SET status = 'APPROVED',
                 approved_amount = ?,
                 weekly_topup_before = ?,
                 weekly_topup_projected = ?,
                 fm_user_id = ?,
                 fm_by_name = ?,
                 fm_decided_at = ?,
                 fm_notes = ?,
                 updated_at = datetime('now')
             WHERE id = ?`
          ).run(effectiveAmount, weeklyTopupBefore, weeklyTopupProjected, user.id, user.nickname, nowIso, notes, reqId);

          applyOperationalFundDelta(db, {
            driverProfileId,
            txType: 'TOPUP_DRIVER_PROPOSAL',
            amountDelta: effectiveAmount,
            relatedTopupId: reqId,
            actorUserId: user.id,
            actorName: user.nickname,
            note: `Top-Up pengajuan driver disetujui FM (${user.nickname})${notes ? `: ${notes}` : ''}`,
          });

          sendUserNotification(db, {
            userId: driverUserId,
            triggerType: 'OPERATIONAL_TOPUP_APPROVED',
            title: 'Top-Up Dana Operasional Disetujui',
            body: `Top-Up Dana Operasional Rp ${effectiveAmount.toLocaleString('id-ID')} telah disetujui oleh ${user.nickname} dan ditambahkan ke saldo Anda.`,
            relatedEntityType: 'OPERATIONAL_TOPUP',
            relatedEntityId: reqId,
          });
        }
      }
    } else if (curStatus === 'PENDING_HWS') {
      if (user.role === 'FM') {
        res.status(403).json({
          code: 'HWS_TOPUP_APPROVAL_REQUIRED',
          error: 'Top-Up melebihi Rp 2.500.000/minggu memerlukan persetujuan akhir dari Head of WS.',
        });
        return;
      }

      if (decision === 'REJECTED') {
        db.prepare(
          `UPDATE operational_fund_topup_requests
           SET status = 'REJECTED', hws_user_id = ?, hws_by_name = ?, hws_decided_at = ?, hws_notes = ?, updated_at = datetime('now')
           WHERE id = ?`
        ).run(user.id, user.nickname, nowIso, notes, reqId);

        sendUserNotification(db, {
          userId: driverUserId,
          triggerType: 'OPERATIONAL_TOPUP_REJECTED',
          title: 'Top-Up Melebihi Pagu Ditolak Head of WS',
          body: `Pengajuan Top-Up Rp ${effectiveAmount.toLocaleString('id-ID')} ditolak oleh Head of WS (${user.nickname})${notes ? `: ${notes}` : ''}.`,
          relatedEntityType: 'OPERATIONAL_TOPUP',
          relatedEntityId: reqId,
        });
      } else {
        const isSetMode = String(existing.mode || 'ADD').toUpperCase() === 'SET';
        const isFmDirect = String(existing.request_type || '') === 'FM_DIRECT';
        db.prepare(
          `UPDATE operational_fund_topup_requests
           SET status = 'APPROVED', approved_amount = ?, hws_user_id = ?, hws_by_name = ?, hws_decided_at = ?, hws_notes = ?, updated_at = datetime('now')
           WHERE id = ?`
        ).run(effectiveAmount, user.id, user.nickname, nowIso, notes, reqId);

        if (isSetMode) {
          applyOperationalFundDelta(db, {
            driverProfileId,
            txType: 'BALANCE_SET',
            setExactBalance: Number(existing.requested_amount),
            relatedTopupId: reqId,
            actorUserId: user.id,
            actorName: user.nickname,
            note: `Penetapan saldo Dana Operasional disetujui Head of WS (${user.nickname})${notes ? `: ${notes}` : ''}`,
          });
        } else {
          applyOperationalFundDelta(db, {
            driverProfileId,
            txType: isFmDirect ? 'TOPUP_FM_DIRECT' : 'TOPUP_DRIVER_PROPOSAL',
            amountDelta: effectiveAmount,
            relatedTopupId: reqId,
            actorUserId: user.id,
            actorName: user.nickname,
            note: `Top-Up (> Rp 2,5 jt/minggu) disetujui Head of WS (${user.nickname})${notes ? `: ${notes}` : ''}`,
          });
        }

        sendUserNotification(db, {
          userId: driverUserId,
          triggerType: 'OPERATIONAL_TOPUP_APPROVED',
          title: 'Top-Up Dana Operasional Disetujui Head of WS',
          body: `Top-Up Dana Operasional Rp ${effectiveAmount.toLocaleString('id-ID')} telah disetujui Head of WS (${user.nickname}) dan dikreditkan ke saldo Anda.`,
          relatedEntityType: 'OPERATIONAL_TOPUP',
          relatedEntityId: reqId,
        });
        notifyRole(db, 'FM', {
          triggerType: 'OPERATIONAL_TOPUP_HWS_APPROVED',
          title: `Head of WS Menyetujui Top-Up ${driverName}`,
          body: `Head of WS (${user.nickname}) menyetujui Top-Up Rp ${effectiveAmount.toLocaleString('id-ID')} untuk ${driverName}. Saldo sudah diperbarui.`,
          relatedEntityType: 'OPERATIONAL_TOPUP',
          relatedEntityId: reqId,
        });
      }
    }

    const updatedReq = db
      .prepare(
        `SELECT r.*, dp.full_name as driver_name, dp.petty_cash_balance as current_balance
         FROM operational_fund_topup_requests r
         JOIN driver_profiles dp ON dp.id = r.driver_profile_id
         WHERE r.id = ?`
      )
      .get(reqId);
    const updatedSummary = getDriverOperationalSummary(db, driverProfileId);
    recordAudit(db, user, 'OPERATIONAL_TOPUP_DECIDED', 'OPERATIONAL_TOPUP', reqId, existing, updatedReq);
    res.json({ ok: true, request: updatedReq, operational_summary: updatedSummary });
  });

  // Mechanism 2: FM / ADM / HWS Directly Assigns or Tops Up Operational Funds by typing custom amount
  const handleDirectOperationalFundsTopup = (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const driverId = Number(req.params.id);
    const { amount, mode, notes } = req.body ?? {};
    const numAmount = Number(amount);
    const cleanNote = notes ? String(notes).trim() : null;
    if (Number.isNaN(numAmount) || numAmount < 0 || (String(mode || 'ADD').toUpperCase() !== 'SET' && numAmount <= 0)) {
      res.status(400).json({ error: 'Valid Operational Funds amount is required' });
      return;
    }

    const drv = db.prepare('SELECT * FROM driver_profiles WHERE id = ?').get(driverId) as Record<string, unknown> | undefined;
    if (!drv) {
      res.status(404).json({ error: 'Driver profile not found' });
      return;
    }

    const isSet = String(mode || 'ADD').toUpperCase() === 'SET';
    const summary = getDriverOperationalSummary(db, driverId);
    const currentBal = summary.operational_funds_balance;
    const effectiveAddedCredit = isSet ? Math.max(0, numAmount - currentBal) : numAmount;
    const weeklyCap = summary.weekly_operational_budget || DEFAULT_WEEKLY_OPERATIONAL_FUNDS;
    const weeklyTopupBefore = summary.weekly_topup_total;
    const weeklyTopupProjected = weeklyTopupBefore + effectiveAddedCredit;
    const exceedsWeeklyCap = effectiveAddedCredit > 0 && weeklyTopupProjected > weeklyCap;
    const nowIso = new Date().toISOString();

    // If FM's direct top-up pushes weekly top-ups above Rp 2.500.000/week -> route to Head of WS approval!
    if (user.role === 'FM' && exceedsWeeklyCap) {
      const ins = db
        .prepare(
          `INSERT INTO operational_fund_topup_requests (
            driver_profile_id, requested_by_user_id, requested_by_name, requested_by_role,
            request_type, mode, requested_amount, approved_amount, notes, status,
            requires_hws_approval, weekly_topup_before, weekly_topup_projected,
            fm_user_id, fm_by_name, fm_decided_at, fm_notes
          ) VALUES (?, ?, ?, 'FM', 'FM_DIRECT', ?, ?, ?, ?, 'PENDING_HWS', 1, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          driverId,
          user.id,
          user.nickname,
          isSet ? 'SET' : 'ADD',
          numAmount,
          effectiveAddedCredit,
          cleanNote,
          weeklyTopupBefore,
          weeklyTopupProjected,
          user.id,
          user.nickname,
          nowIso,
          cleanNote
        );
      const reqId = Number(ins.lastInsertRowid);
      const topupReq = db.prepare('SELECT * FROM operational_fund_topup_requests WHERE id = ?').get(reqId);

      notifyRole(db, 'HWS', {
        triggerType: 'OPERATIONAL_TOPUP_HWS_REQUIRED',
        title: `Persetujuan Head of WS: Top-Up > Rp 2,5 jt/minggu (${drv.full_name})`,
        body: `FM (${user.nickname}) mengajukan Top-Up langsung Rp ${effectiveAddedCredit.toLocaleString('id-ID')} untuk ${drv.full_name}. Total Top-Up minggu ini menjadi Rp ${weeklyTopupProjected.toLocaleString('id-ID')} (> Rp 2.500.000/minggu). Menunggu persetujuan Head of WS.`,
        relatedEntityType: 'OPERATIONAL_TOPUP',
        relatedEntityId: reqId,
      });

      recordAudit(db, user, 'OPERATIONAL_TOPUP_HWS_ESCALATED', 'OPERATIONAL_TOPUP', reqId, null, topupReq);
      res.status(202).json({
        ok: true,
        pending_hws_approval: true,
        message: 'Top-Up melebihi Rp 2.500.000/minggu. Permintaan telah diteruskan ke Head of WS untuk persetujuan.',
        topup_request: topupReq,
        driver: drv,
        operational_summary: summary,
      });
      return;
    }

    // Immediate credit (within Rp 2.5M/week cap, or executed by ADM/HWS)
    const ins = db
      .prepare(
        `INSERT INTO operational_fund_topup_requests (
          driver_profile_id, requested_by_user_id, requested_by_name, requested_by_role,
          request_type, mode, requested_amount, approved_amount, notes, status,
          requires_hws_approval, weekly_topup_before, weekly_topup_projected,
          fm_user_id, fm_by_name, fm_decided_at, fm_notes
        ) VALUES (?, ?, ?, ?, 'FM_DIRECT', ?, ?, ?, ?, 'APPROVED', 0, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        driverId,
        user.id,
        user.nickname,
        user.role,
        isSet ? 'SET' : 'ADD',
        numAmount,
        effectiveAddedCredit,
        cleanNote,
        weeklyTopupBefore,
        weeklyTopupProjected,
        user.id,
        user.nickname,
        nowIso,
        cleanNote
      );
    const reqId = Number(ins.lastInsertRowid);

    applyOperationalFundDelta(db, {
      driverProfileId: driverId,
      txType: isSet ? 'BALANCE_SET' : 'TOPUP_FM_DIRECT',
      amountDelta: isSet ? undefined : numAmount,
      setExactBalance: isSet ? numAmount : undefined,
      relatedTopupId: reqId,
      actorUserId: user.id,
      actorName: user.nickname,
      note: cleanNote || (isSet ? `Penetapan saldo Dana Operasional oleh ${user.nickname}` : `Top-Up langsung Dana Operasional oleh ${user.nickname}`),
    });

    try {
      sendUserNotification(db, {
        userId: Number(drv.user_id),
        triggerType: 'OPERATIONAL_TOPUP_DIRECT',
        title: 'Dana Operasional Diisi Ulang',
        body: isSet
          ? `${user.nickname} menetapkan saldo Dana Operasional Anda menjadi Rp ${numAmount.toLocaleString('id-ID')}.`
          : `${user.nickname} menambahkan Top-Up Dana Operasional sebesar Rp ${numAmount.toLocaleString('id-ID')}.`,
        relatedEntityType: 'DRIVER_PROFILE',
        relatedEntityId: driverId,
      });
    } catch {}

    const updated = db.prepare('SELECT * FROM driver_profiles WHERE id = ?').get(driverId);
    const updatedSummary = getDriverOperationalSummary(db, driverId);
    const topupReq = db.prepare('SELECT * FROM operational_fund_topup_requests WHERE id = ?').get(reqId);
    recordAudit(db, req.user, 'DRIVER_OPERATIONAL_FUNDS_TOPUP', 'DRIVER_PROFILE', driverId, drv, updated);
    res.json({
      ok: true,
      pending_hws_approval: false,
      driver: { ...(updated as Record<string, unknown>), ...updatedSummary },
      topup_request: topupReq,
      operational_summary: updatedSummary,
    });
  };

  app.post('/api/drivers/:id/operational-funds-topup', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), handleDirectOperationalFundsTopup);
  app.post('/api/drivers/:id/petty-cash-topup', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), handleDirectOperationalFundsTopup);

  // Protected Documents (DOC-01 to DOC-08)
  app.get('/api/documents', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    const includeHistory = req.query.include_versions === '1';
    const rows = db
      .prepare(
        `SELECT id, entity_type, entity_id, doc_type, file_name, mime_type, size_bytes, expiry_date,
                is_personal_restricted, version_number, replaced_by_id, uploaded_by, created_at
         FROM documents
         ${includeHistory ? '' : 'WHERE replaced_by_id IS NULL'}
         ORDER BY id DESC`
      )
      .all() as Array<Record<string, unknown>>;

    const privileged = isPrivilegedRole(req.user!);
    const filtered = rows.filter((d) => {
      if (Number(d.is_personal_restricted) === 1 && !privileged && Number(d.uploaded_by) !== req.user!.id) {
        return false;
      }
      return true;
    });

    res.json({ documents: filtered });
  });

  app.post('/api/documents', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    const { entity_type, entity_id, doc_type, file_name, mime_type, content_base64, expiry_date, replaces_document_id } = req.body ?? {};

    if (!entity_type || !entity_id || !doc_type || !file_name || !mime_type || !content_base64) {
      res.status(400).json({ error: 'entity_type, entity_id, doc_type, file_name, mime_type, and content_base64 are required (DOC-01)' });
      return;
    }

    const allowedMimes = ['application/pdf', 'image/png', 'image/jpeg', 'image/webp'];
    if (!allowedMimes.includes(mime_type)) {
      res.status(400).json({ error: `Disallowed file MIME type: ${mime_type} (DOC-04)` });
      return;
    }

    const rawBase64 = String(content_base64).replace(/^data:[^;]+;base64,/, '');
    const buffer = Buffer.from(rawBase64, 'base64');

    // DOC-04: Enforce max size (5 MB)
    const MAX_BYTES = 5 * 1024 * 1024;
    if (buffer.length === 0 || buffer.length > MAX_BYTES) {
      res.status(400).json({ error: `File size (${buffer.length} bytes) exceeds 5 MB limit or is empty (DOC-04)` });
      return;
    }

    // DOC-08: Scan for EICAR standard antivirus signature
    const asciiPreview = buffer.subarray(0, 512).toString('utf8');
    if (asciiPreview.includes('EICAR-STANDARD-ANTIVIRUS-TEST-FILE')) {
      recordAudit(db, req.user, 'MALWARE_UPLOAD_BLOCKED', 'DOCUMENT', file_name);
      res.status(422).json({ error: 'Malicious file content detected (EICAR signature quarantined) (DOC-08)' });
      return;
    }

    // DOC-04: Validate actual content magic bytes (refuse renamed executables MZ, ELF, #!)
    if (
      (buffer[0] === 0x4d && buffer[1] === 0x5a) || // Windows PE / EXE 'MZ'
      (buffer[0] === 0x7f && buffer[1] === 0x45 && buffer[2] === 0x4c && buffer[3] === 0x46) || // Linux ELF
      (buffer[0] === 0x23 && buffer[1] === 0x21) // Shebang script '#!'
    ) {
      recordAudit(db, req.user, 'EXECUTABLE_UPLOAD_BLOCKED', 'DOCUMENT', file_name);
      res.status(400).json({ error: 'Executable file disguised with allowed extension refused (DOC-04)' });
      return;
    }

    const isPdfMagic = buffer.subarray(0, 4).toString('ascii') === '%PDF';
    const isPngMagic = buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
    const isJpegMagic = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    const isWebpMagic = buffer.subarray(0, 4).toString('ascii') === 'RIFF';

    if (
      (mime_type === 'application/pdf' && !isPdfMagic) ||
      (mime_type === 'image/png' && !isPngMagic) ||
      (mime_type === 'image/jpeg' && !isJpegMagic) ||
      (mime_type === 'image/webp' && !isWebpMagic)
    ) {
      res.status(400).json({ error: 'File content signature does not match declared MIME type (DOC-04)' });
      return;
    }

    let versionNumber = 1;
    if (replaces_document_id) {
      const oldDoc = db.prepare('SELECT id, version_number FROM documents WHERE id = ?').get(Number(replaces_document_id)) as
        | { id: number; version_number: number }
        | undefined;
      if (oldDoc) {
        versionNumber = oldDoc.version_number + 1;
      }
    }

    const isPersonal = entity_type === 'DRIVER' || doc_type === 'Driver Licence' ? 1 : 0;

    const result = db
      .prepare(
        `INSERT INTO documents (
          entity_type, entity_id, doc_type, file_name, mime_type, size_bytes, content_base64,
          expiry_date, is_personal_restricted, version_number, uploaded_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        entity_type,
        Number(entity_id),
        doc_type,
        file_name,
        mime_type,
        buffer.length,
        rawBase64,
        expiry_date || null,
        isPersonal,
        versionNumber,
        req.user!.id
      );

    const newDocId = Number(result.lastInsertRowid);
    if (replaces_document_id) {
      db.prepare('UPDATE documents SET replaced_by_id = ? WHERE id = ?').run(newDocId, Number(replaces_document_id));
    }

    const created = db
      .prepare(
        'SELECT id, entity_type, entity_id, doc_type, file_name, mime_type, size_bytes, expiry_date, version_number, replaced_by_id, created_at FROM documents WHERE id = ?'
      )
      .get(newDocId);

    recordAudit(db, req.user, 'DOCUMENT_UPLOADED', 'DOCUMENT', newDocId, null, created);
    res.status(201).json({ document: created });
  });

  // DOC-05 & AUD-05: Protected document retrieval (no public links; audits personal document access)
  app.get('/api/documents/:id', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    const docId = Number(req.params.id);
    const doc = db.prepare('SELECT * FROM documents WHERE id = ?').get(docId) as
      | {
          id: number;
          entity_type: string;
          entity_id: number;
          doc_type: string;
          file_name: string;
          mime_type: string;
          size_bytes: number;
          content_base64: string;
          is_personal_restricted: number;
          uploaded_by: number;
          version_number: number;
        }
      | undefined;

    if (!doc) {
      res.status(404).json({ error: 'Document not found' });
      return;
    }

    const user = req.user!;
    const canView = isPrivilegedRole(user) || doc.uploaded_by === user.id || (doc.is_personal_restricted === 0 && user.role !== 'EMP');
    if (!canView) {
      recordAudit(db, user, 'PERMISSION_DENIED', 'DOCUMENT', docId);
      res.status(403).json({ error: 'Forbidden: you are not authorized to access this protected document (DOC-05)' });
      return;
    }

    if (doc.is_personal_restricted === 1) {
      recordAudit(db, user, 'PERSONAL_DOCUMENT_VIEWED', 'DOCUMENT', docId, null, { doc_type: doc.doc_type, file_name: doc.file_name });
    }

    res.json({ document: doc });
  });

  // ============================================================================
  // 9. ALL-USER LOCATION PINPOINTS & BEST-EFFORT GPS REPORTING (GPS-01 to GPS-18)
  // ============================================================================

  // Any authenticated user (EMP, DRV, FM, HWS, ADM) can send their live detected GPS coordinates
  app.post('/api/location/ping', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const { latitude, longitude, accuracy_meters, address_label } = req.body ?? {};
    const lat = Number(latitude);
    const lng = Number(longitude);

    if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) {
      res.status(400).json({ error: 'Valid latitude [-90, 90] and longitude [-180, 180] are required' });
      return;
    }

    const acc = accuracy_meters !== undefined && accuracy_meters !== null ? Number(accuracy_meters) : null;
    const label = address_label ? String(address_label).trim() : null;
    const nowIso = new Date().toISOString();

    db.prepare(
      `INSERT INTO user_locations (user_id, latitude, longitude, accuracy_meters, address_label, updated_at)
       VALUES (?, ?, ?, ?, COALESCE(?, (SELECT address_label FROM user_locations WHERE user_id = ?)), ?)
       ON CONFLICT(user_id) DO UPDATE SET
         latitude = excluded.latitude,
         longitude = excluded.longitude,
         accuracy_meters = excluded.accuracy_meters,
         address_label = COALESCE(excluded.address_label, user_locations.address_label),
         updated_at = excluded.updated_at`
    ).run(user.id, lat, lng, acc, label, user.id, nowIso);

    // If this user also has a driver profile, record in location_reports as well
    if (user.driver_profile_id) {
      const activeAsn = db
        .prepare('SELECT id, vehicle_id FROM assignments WHERE driver_profile_id = ? AND is_current = 1 ORDER BY id DESC LIMIT 1')
        .get(user.driver_profile_id) as { id: number; vehicle_id: number } | undefined;

      db.prepare(
        `INSERT INTO location_reports (
          driver_profile_id, driver_user_id, vehicle_id, assignment_id,
          latitude, longitude, accuracy_meters, capture_time, server_receipt_time,
          permission_state, phone_state, is_flagged_implausible, flag_reason
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'GRANTED', 'FOREGROUND', 0, NULL)`
      ).run(user.driver_profile_id, user.id, activeAsn?.vehicle_id ?? null, activeAsn?.id ?? null, lat, lng, acc, nowIso, nowIso);
    }

    const saved = db
      .prepare(
        `SELECT ul.user_id, u.nickname, u.group_username, u.role, d.name as group_name,
                ul.latitude, ul.longitude, ul.accuracy_meters, ul.address_label, ul.updated_at
         FROM user_locations ul
         JOIN users u ON u.id = ul.user_id
         LEFT JOIN departments d ON d.id = u.department_id
         WHERE ul.user_id = ?`
      )
      .get(user.id);

    res.status(201).json({ location: saved });
  });

  // Returns all active users' pinpoint locations for rendering dots on the map
  app.get('/api/location/pins', requireAuth, (_req: Request, res: Response) => {
    const db = getDb();
    const pins = db
      .prepare(
        `SELECT ul.user_id, u.nickname, u.group_username, u.role, d.name as group_name,
                ul.latitude, ul.longitude, ul.accuracy_meters, ul.address_label, ul.updated_at
         FROM user_locations ul
         JOIN users u ON u.id = ul.user_id
         LEFT JOIN departments d ON d.id = u.department_id
         WHERE u.is_active = 1
         ORDER BY ul.updated_at DESC`
      )
      .all();
    res.json({ pins });
  });

  const handleDriverGpsReport = (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const { latitude, longitude, accuracy_meters, capture_time, captured_at, permission_state, phone_state, driver_profile_id, shuttle_bus_id } = req.body ?? {};

    const targetDriverProfileId =
      user.role === 'DRV'
        ? user.driver_profile_id || 1
        : user.driver_profile_id || (driver_profile_id ? Number(driver_profile_id) : 1);
    const requestedShuttleBusId = shuttle_bus_id ? Number(shuttle_bus_id) : null;
    if (requestedShuttleBusId && user.role === 'DRV') {
      if (user.driver_kind && user.driver_kind !== 'SHUTTLE_BUS') {
        res.status(403).json({ error: 'Only shuttle bus drivers can report shuttle bus GPS telemetry.' });
        return;
      }
      const ownsBus =
        (user.shuttle_bus_id && Number(user.shuttle_bus_id) === requestedShuttleBusId) ||
        Boolean(db.prepare('SELECT 1 FROM shuttle_buses WHERE id = ? AND driver_user_id = ?').get(requestedShuttleBusId, user.id)) ||
        Boolean(
          db
            .prepare(
              "SELECT 1 FROM shuttle_schedule_runs WHERE bus_id = ? AND driver_user_id = ? AND status = 'PUBLISHED' AND trip_status IN ('IN_PROGRESS', 'SCHEDULED') LIMIT 1"
            )
            .get(requestedShuttleBusId, user.id)
        );
      if (!ownsBus) {
        res.status(403).json({ error: 'You are not authorized to report GPS telemetry for another shuttle bus.' });
        return;
      }
    }
    const isShuttleDriver =
      user.driver_kind === 'SHUTTLE_BUS' ||
      Boolean(user.shuttle_bus_id) ||
      (user.role !== 'DRV' && Boolean(requestedShuttleBusId));
    const permState = permission_state || 'GRANTED';
    if (!['GRANTED', 'DENIED', 'UNAVAILABLE'].includes(permState)) {
      res.status(400).json({ error: 'Invalid permission_state' });
      return;
    }

    const serverReceiptTime = new Date().toISOString();
    const clientCaptureTime = capture_time || captured_at || serverReceiptTime;
    const captureMs = new Date(clientCaptureTime).getTime();
    const receiptMs = new Date(serverReceiptTime).getTime();

    if (Number.isNaN(captureMs)) {
      res.status(400).json({ error: 'Invalid capture_time timestamp (GPS-16)' });
      return;
    }

    // GPS-16: Refuse coordinates out of valid range or capture_time in the future (> 5 min tolerance)
    if (permState === 'GRANTED') {
      const lat = Number(latitude);
      const lng = Number(longitude);
      if (Number.isNaN(lat) || lat < -90 || lat > 90 || Number.isNaN(lng) || lng < -180 || lng > 180) {
        res.status(400).json({ error: 'Invalid GPS coordinates: latitude must be [-90, 90] and longitude [-180, 180] (GPS-16)' });
        return;
      }
    }

    if (captureMs - receiptMs > 5 * 60 * 1000) {
      res.status(400).json({ error: 'Implausible capture_time in the future refused (GPS-16)' });
      return;
    }

    const isOldClock = Math.abs(receiptMs - captureMs) > 60 * 60 * 1000 ? 1 : 0;
    const flagReason = isOldClock ? 'Device capture_time differs from server_receipt_time by more than 60 minutes' : null;

    if (isShuttleDriver) {
      const flexActiveRun = db
        .prepare(
          `SELECT id, bus_id FROM shuttle_schedule_runs
           WHERE driver_user_id = ? AND status = 'PUBLISHED' AND trip_status IN ('IN_PROGRESS', 'SCHEDULED') AND bus_id IS NOT NULL
           ORDER BY CASE WHEN trip_status = 'IN_PROGRESS' THEN 0 ELSE 1 END, id DESC LIMIT 1`
        )
        .get(user.id) as { id: number; bus_id: number } | undefined;

      const resolvedBusId =
        requestedShuttleBusId ||
        flexActiveRun?.bus_id ||
        user.shuttle_bus_id ||
        (db.prepare('SELECT id FROM shuttle_buses WHERE driver_user_id = ? LIMIT 1').get(user.id) as { id: number } | undefined)?.id ||
        null;

      if (!resolvedBusId) {
        res.status(400).json({ error: 'No shuttle bus assigned to this bus driver account yet. Select an active bus or await FM dispatch.' });
        return;
      }

      const activeRun =
        (flexActiveRun && Number(flexActiveRun.bus_id) === Number(resolvedBusId) ? { id: flexActiveRun.id } : undefined) ||
        (db
          .prepare(
            `SELECT id FROM shuttle_schedule_runs
             WHERE bus_id = ? AND status = 'PUBLISHED' AND trip_status IN ('IN_PROGRESS', 'SCHEDULED')
             ORDER BY CASE WHEN trip_status = 'IN_PROGRESS' THEN 0 ELSE 1 END, id DESC LIMIT 1`
          )
          .get(resolvedBusId) as { id: number } | undefined);

      const accVal = permState === 'GRANTED' && accuracy_meters !== undefined && accuracy_meters !== null ? Number(accuracy_meters) : null;
      const latVal = permState === 'GRANTED' ? Number(latitude) : null;
      const lonVal = permState === 'GRANTED' ? Number(longitude) : null;
      const phoneStateVal = phone_state || 'FOREGROUND';

      const busGpsRes = db
        .prepare(
          `INSERT INTO shuttle_bus_location_reports (
            shuttle_bus_id, driver_user_id, run_id, latitude, longitude, accuracy_meters,
            capture_time, server_receipt_time, permission_state, phone_state
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          resolvedBusId,
          user.id,
          activeRun?.id ?? null,
          latVal,
          lonVal,
          accVal,
          clientCaptureTime,
          serverReceiptTime,
          permState,
          phoneStateVal
        );

      if (permState === 'GRANTED' && latVal !== null && lonVal !== null) {
        db.prepare(
          `UPDATE shuttle_buses
           SET is_online = 1, last_lat = ?, last_lon = ?, last_accuracy_meters = ?,
               last_gps_at = ?, last_phone_state = ?, updated_at = datetime('now')
           WHERE id = ?`
        ).run(latVal, lonVal, accVal, clientCaptureTime, phoneStateVal, resolvedBusId);

        db.prepare(
          `INSERT INTO user_locations (user_id, latitude, longitude, accuracy_meters, updated_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(user_id) DO UPDATE SET
             latitude = excluded.latitude,
             longitude = excluded.longitude,
             accuracy_meters = excluded.accuracy_meters,
             updated_at = excluded.updated_at`
        ).run(user.id, latVal, lonVal, accVal, serverReceiptTime);
      } else {
        db.prepare("UPDATE shuttle_buses SET last_phone_state = ?, updated_at = datetime('now') WHERE id = ?").run(
          phoneStateVal,
          resolvedBusId
        );
      }

      let autoReachedStopIds: number[] = [];
      let notifiedApproachingPassengers = 0;

      if (permState === 'GRANTED' && latVal !== null && lonVal !== null && activeRun?.id) {
        try {
          const runRow = db
            .prepare(
              `SELECT id, bus_code, direction, trip_status, stop_ids_json, reached_stop_ids_json, current_stop_index
               FROM shuttle_schedule_runs
               WHERE id = ? AND trip_status = 'IN_PROGRESS'`
            )
            .get(Number(activeRun.id)) as any;

          if (runRow) {
            const stopIds: number[] = JSON.parse(runRow.stop_ids_json || '[]');
            const alreadyReached: number[] = JSON.parse(runRow.reached_stop_ids_json || '[]');
            if (stopIds.length > 0) {
              const allStops = db
                .prepare(`SELECT id, name, latitude, longitude, is_hub FROM shuttle_stops WHERE id IN (${stopIds.map(() => '?').join(',')})`)
                .all(...stopIds) as Array<{ id: number; name: string; latitude: number; longitude: number; is_hub: number }>;
              const stopMap = new Map(allStops.map((s) => [Number(s.id), s]));
              const orderedStops = stopIds.map((sid) => stopMap.get(Number(sid))).filter(Boolean) as Array<{
                id: number;
                name: string;
                latitude: number;
                longitude: number;
                is_hub: number;
              }>;

              const paxRows = db
                .prepare(
                  `SELECT id as order_id, user_id, pickup_stop_id, dropoff_stop_id, arriving_notified_at
                   FROM shuttle_orders
                   WHERE assigned_run_id = ? AND status != 'CANCELLED'`
                )
                .all(Number(runRow.id)) as Array<any>;

              const evalRes = evaluateBusStopGeofence({
                busLat: latVal,
                busLon: lonVal,
                orderedStops,
                alreadyReachedStopIds: alreadyReached,
                currentStopIndex: Number(runRow.current_stop_index || 0),
                passengers: paxRows.map((p) => ({
                  order_id: Number(p.order_id),
                  user_id: Number(p.user_id),
                  target_stop_id: runRow.direction === 'INBOUND' ? Number(p.pickup_stop_id) : Number(p.dropoff_stop_id),
                  arriving_notified_at: p.arriving_notified_at || null,
                })),
              });

              if (evalRes.newlyReachedStopIds.length > 0) {
                autoReachedStopIds = evalRes.newlyReachedStopIds;
                db.prepare(
                  `UPDATE shuttle_schedule_runs
                   SET reached_stop_ids_json = ?, current_stop_index = ?, updated_at = datetime('now')
                   WHERE id = ?`
                ).run(JSON.stringify(evalRes.updatedReachedStopIds), evalRes.nextStopIndex, Number(runRow.id));
                for (const sid of evalRes.newlyReachedStopIds) {
                  liveEvents.emit('update', { type: 'SHUTTLE_STOP_REACHED', runId: Number(runRow.id), stopId: sid, autoGeofence: true });
                }
              }

              if (evalRes.passengersToNotify.length > 0) {
                const nowIso = new Date().toISOString();
                for (const item of evalRes.passengersToNotify) {
                  db.prepare("UPDATE shuttle_orders SET arriving_notified_at = ?, updated_at = datetime('now') WHERE id = ?").run(
                    nowIso,
                    item.order_id
                  );
                  sendUserNotification(db, {
                    userId: item.user_id,
                    triggerType: 'SHUTTLE_BUS_ARRIVING',
                    title: `Bus ${runRow.bus_code} Mendekati ${item.stop_name} (~${item.eta_minutes} mnt)`,
                    body: `Shuttle Bus ${runRow.bus_code} berjarak ${item.distance_km} km (~${item.eta_minutes} menit) dari titik ${item.stop_name}. Mohon bersiap di titik jalan utama.`,
                    relatedEntityType: 'SHUTTLE_RUN',
                    relatedEntityId: Number(runRow.id),
                  });
                  notifiedApproachingPassengers++;
                }
              }
            }
          }
        } catch {
          // Geofence evaluation must never block GPS ingestion
        }
      }

      liveEvents.emit('update', { type: 'SHUTTLE_GPS_UPDATED', busId: resolvedBusId });
      const report = db.prepare('SELECT * FROM shuttle_bus_location_reports WHERE id = ?').get(Number(busGpsRes.lastInsertRowid));
      res.status(201).json({
        report,
        shuttle_bus_id: resolvedBusId,
        geofence: {
          autoReachedStopIds,
          notifiedApproachingPassengers,
        },
      });
      return;
    }

    // GPS-18: Link to active assignment and vehicle at capture time (fallback to driver's dedicated car during Commute/Standby)
    const activeAsn = db
      .prepare('SELECT id, vehicle_id FROM assignments WHERE driver_profile_id = ? AND is_current = 1 ORDER BY id DESC LIMIT 1')
      .get(targetDriverProfileId) as { id: number; vehicle_id: number } | undefined;
    const dedicatedVeh = !activeAsn?.vehicle_id
      ? (db
          .prepare('SELECT id FROM vehicles WHERE default_driver_id = ? LIMIT 1')
          .get(targetDriverProfileId) as { id: number } | undefined)
      : undefined;
    const resolvedVehicleId = activeAsn?.vehicle_id ?? dedicatedVeh?.id ?? null;

    const result = db
      .prepare(
        `INSERT INTO location_reports (
          driver_profile_id, driver_user_id, vehicle_id, assignment_id,
          latitude, longitude, accuracy_meters, capture_time, server_receipt_time,
          permission_state, phone_state, is_flagged_implausible, flag_reason
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        targetDriverProfileId,
        user.id,
        resolvedVehicleId,
        activeAsn?.id ?? null,
        permState === 'GRANTED' ? Number(latitude) : null,
        permState === 'GRANTED' ? Number(longitude) : null,
        permState === 'GRANTED' && accuracy_meters !== undefined && accuracy_meters !== null ? Number(accuracy_meters) : null,
        clientCaptureTime,
        serverReceiptTime,
        permState,
        phone_state || 'FOREGROUND',
        isOldClock,
        flagReason
      );

    if (permState === 'GRANTED') {
      db.prepare(
        `INSERT INTO user_locations (user_id, latitude, longitude, accuracy_meters, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           latitude = excluded.latitude,
           longitude = excluded.longitude,
           accuracy_meters = excluded.accuracy_meters,
           updated_at = excluded.updated_at`
      ).run(user.id, Number(latitude), Number(longitude), accuracy_meters !== undefined && accuracy_meters !== null ? Number(accuracy_meters) : null, serverReceiptTime);
    }

    const report = db.prepare('SELECT * FROM location_reports WHERE id = ?').get(Number(result.lastInsertRowid));
    res.status(201).json({ report });
  };

  app.post('/api/gps/report', requireAuth, requireRoles(['DRV', 'ADM', 'FM']), handleDriverGpsReport);
  app.post('/api/driver/location', requireAuth, requireRoles(['DRV', 'ADM', 'FM']), handleDriverGpsReport);

  app.get('/api/gps/latest', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const staleSetting = db.prepare("SELECT value FROM system_settings WHERE key = 'gps_stale_threshold_minutes'").get() as { value: string } | undefined;
    const staleThresholdMinutes = Number(staleSetting?.value || 25);

    const drivers = db
      .prepare(
        `SELECT dp.id as driver_profile_id, dp.full_name as driver_name, dp.availability_status
         FROM driver_profiles dp
         ORDER BY dp.id ASC`
      )
      .all() as Array<{ driver_profile_id: number; driver_name: string; availability_status: string }>;

    const nowMs = Date.now();
    const summaries = drivers.map((d) => {
      const latest = db
        .prepare(
          `SELECT lr.*, v.registration_plate, v.make, v.model
           FROM location_reports lr
           LEFT JOIN vehicles v ON v.id = lr.vehicle_id
           WHERE lr.driver_profile_id = ?
           ORDER BY lr.id DESC LIMIT 1`
        )
        .get(d.driver_profile_id) as Record<string, unknown> | undefined;

      if (!latest) {
        return {
          ...d,
          display_state: 'NO_REPORT_YET',
          status_label: 'No report yet',
          is_current: false,
          report: null,
        };
      }

      if (latest.permission_state === 'DENIED') {
        return {
          ...d,
          display_state: 'PERMISSION_DENIED',
          status_label: 'Permission denied (not current)',
          is_current: false,
          report: latest,
        };
      }

      if (latest.permission_state === 'UNAVAILABLE') {
        return {
          ...d,
          display_state: 'LOCATION_UNAVAILABLE',
          status_label: 'Location unavailable (not current)',
          is_current: false,
          report: latest,
        };
      }

      const ageMinutes = Math.max(0, Math.round((nowMs - new Date(String(latest.capture_time)).getTime()) / 60000));
      const isStale = ageMinutes > staleThresholdMinutes;

      return {
        ...d,
        display_state: isStale ? 'STALE' : 'RECENT',
        status_label: isStale
          ? `Stale report (${ageMinutes}m old — last known position, not current)`
          : `Recent periodic report (${ageMinutes}m ago)`,
        age_minutes: ageMinutes,
        stale_threshold_minutes: staleThresholdMinutes,
        is_current: !isStale,
        accuracy_label: latest.accuracy_meters !== null && latest.accuracy_meters !== undefined ? `±${latest.accuracy_meters}m` : 'Accuracy unavailable',
        report: latest,
      };
    });

    recordAudit(db, req.user, 'LOCATION_LATEST_VIEWED', 'LOCATION_REPORT', 'ALL');

    res.json({
      notice:
        'Periodic location reporting only (target every 20 minutes while the driver PWA is active and permission is granted). Not continuous or live tracking (GPS-03).',
      staleThresholdMinutes,
      drivers: summaries,
    });
  });

  app.get('/api/gps/history', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const driverProfileId = req.query.driver_profile_id ? Number(req.query.driver_profile_id) : null;
    const reports = driverProfileId
      ? db.prepare('SELECT * FROM location_reports WHERE driver_profile_id = ? ORDER BY id DESC LIMIT 100').all(driverProfileId)
      : db.prepare('SELECT * FROM location_reports ORDER BY id DESC LIMIT 100').all();

    // AUD-05: Viewing of location history shall itself be recorded as an audit event
    recordAudit(db, req.user, 'LOCATION_HISTORY_VIEWED', 'LOCATION_REPORT', driverProfileId ?? 'ALL');
    res.json({ reports });
  });

  app.all('/api/gps/reports/:id', requireAuth, (req: Request, res: Response) => {
    recordAudit(getDb(), req.user, 'IMMUTABLE_GPS_EDIT_REFUSED', 'LOCATION_REPORT', String(req.params.id));
    res.status(405).json({ error: 'Location reports are append-only and cannot be modified or overwritten (GPS-09)' });
  });

  app.post('/api/gps/retention-cleanup', requireAuth, requireRoles(['ADM']), (req: Request, res: Response) => {
    const db = getDb();
    const daysSetting = db.prepare("SELECT value FROM system_settings WHERE key = 'gps_retention_days'").get() as { value: string } | undefined;
    const retentionDays = req.body?.retention_days !== undefined ? Number(req.body.retention_days) : Number(daysSetting?.value || 90);
    const cutoffIso = new Date(Date.now() - retentionDays * 86400000).toISOString();

    const result = db.prepare('DELETE FROM location_reports WHERE capture_time < ?').run(cutoffIso);
    recordAudit(db, req.user, 'GPS_RETENTION_APPLIED', 'LOCATION_REPORT', null, null, { retentionDays, deletedCount: result.changes });
    res.json({ deletedCount: result.changes, cutoffIso });
  });

  // ============================================================================
  // 10. ADMIN USAGE ANALYTICS (Revision #6: Completed Trips, Distance Summary
  //     per Day, Week, Month per Car, per Driver, and Combined Overall)
  // ============================================================================

  app.get('/api/analytics/usage', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (_req: Request, res: Response) => {
    const db = getDb();
    const vehicles = db.prepare('SELECT * FROM vehicles ORDER BY id ASC').all() as Array<{
      id: number;
      registration_plate: string;
      make: string;
      model: string;
      car_type: string;
      energy_type: string;
      status: string;
      current_odometer: number;
      battery_percent: number | null;
    }>;

    const completedTrips = db
      .prepare(
        `SELECT tr.*,
                v.registration_plate,
                v.registration_plate as vehicle_plate,
                v.make,
                v.model,
                v.car_type,
                v.energy_type,
                a.driver_profile_id,
                COALESCE(dp.full_name, pref_dp.full_name, 'Standby Driver') as driver_name,
                COALESCE(dp.licence_number, pref_dp.licence_number, '—') as driver_licence_number,
                COALESCE(dp.photo_url, pref_dp.photo_url) as driver_photo_url,
                u.nickname as requester_nickname,
                u.group_username as requester_username,
                dept.name as requester_department
         FROM trip_requests tr
         JOIN vehicles v ON v.id = tr.vehicle_id
         LEFT JOIN assignments a ON a.trip_request_id = tr.id AND a.is_current = 1
         LEFT JOIN driver_profiles dp ON dp.id = a.driver_profile_id
         LEFT JOIN driver_profiles pref_dp ON pref_dp.id = tr.preferred_driver_id
         LEFT JOIN users u ON u.id = tr.requester_id
         LEFT JOIN departments dept ON dept.id = tr.department_id
         WHERE tr.status = 'COMPLETED'
         ORDER BY tr.id DESC`
      )
      .all() as Array<{
      id: number;
      vehicle_id: number;
      registration_plate: string;
      vehicle_plate: string;
      make: string;
      model: string;
      car_type: string;
      energy_type: string;
      driver_profile_id: number | null;
      driver_name: string;
      driver_licence_number: string;
      driver_photo_url: string | null;
      requester_nickname: string | null;
      requester_username: string | null;
      requester_department: string | null;
      passenger_nickname: string | null;
      passengers_json: string | null;
      passenger_count: number;
      purpose: string;
      origin: string;
      destination: string;
      start_time: string;
      end_time: string;
      start_odometer: number | null;
      start_odometer_photo_url: string | null;
      start_odometer_time: string | null;
      end_odometer: number | null;
      end_odometer_photo_url: string | null;
      end_odometer_time: string | null;
      distance_km: number | null;
      actual_start_time: string | null;
      actual_end_time: string | null;
    }>;

    const now = new Date();
    const todayPrefix = now.toISOString().slice(0, 10); // YYYY-MM-DD
    const monthPrefix = now.toISOString().slice(0, 7); // YYYY-MM
    const weekAgoMs = now.getTime() - 7 * 86400000;

    const getIsoWeekKey = (dateStr: string) => {
      const d = new Date(dateStr);
      if (Number.isNaN(d.getTime())) return 'Unknown';
      const dayNum = d.getUTCDay() || 7;
      d.setUTCDate(d.getUTCDate() + 4 - dayNum);
      const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
      const weekNo = Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
      return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
    };

    // Per-Vehicle Day / Week / Month / All-Time breakdown
    const perVehicle = vehicles.map((v) => {
      const vTrips = completedTrips.filter((t) => t.vehicle_id === v.id);
      let dayTrips = 0;
      let dayKm = 0;
      let weekTrips = 0;
      let weekKm = 0;
      let monthTrips = 0;
      let monthKm = 0;
      let totalTrips = 0;
      let totalKm = 0;

      const byDay: Record<string, { trips: number; distanceKm: number }> = {};
      const byWeek: Record<string, { trips: number; distanceKm: number }> = {};
      const byMonth: Record<string, { trips: number; distanceKm: number }> = {};

      for (const t of vTrips) {
        const refTime = String(t.actual_end_time || t.end_time || t.start_time || '');
        const dKey = refTime.length >= 10 ? refTime.slice(0, 10) : 'Unknown';
        const mKey = refTime.length >= 7 ? refTime.slice(0, 7) : 'Unknown';
        const wKey = refTime ? getIsoWeekKey(refTime) : 'Unknown';
        const refMs = refTime ? new Date(refTime).getTime() : NaN;
        const dist = t.distance_km ?? Math.max(0, (t.end_odometer ?? 0) - (t.start_odometer ?? 0));

        totalTrips += 1;
        totalKm += dist;

        if (dKey === todayPrefix) {
          dayTrips += 1;
          dayKm += dist;
        }
        if (Number.isFinite(refMs) && refMs >= weekAgoMs) {
          weekTrips += 1;
          weekKm += dist;
        }
        if (mKey === monthPrefix) {
          monthTrips += 1;
          monthKm += dist;
        }

        byDay[dKey] = { trips: (byDay[dKey]?.trips || 0) + 1, distanceKm: (byDay[dKey]?.distanceKm || 0) + dist };
        byWeek[wKey] = { trips: (byWeek[wKey]?.trips || 0) + 1, distanceKm: (byWeek[wKey]?.distanceKm || 0) + dist };
        byMonth[mKey] = { trips: (byMonth[mKey]?.trips || 0) + 1, distanceKm: (byMonth[mKey]?.distanceKm || 0) + dist };
      }

      // Separate Fuel (Gasoline) vs EV Charging metrics (EV-05, RPT-04, FUEL-08, EV-07)
      const fuelAgg = db
        .prepare('SELECT COALESCE(SUM(litres), 0) as total_litres, COALESCE(SUM(cost), 0) as fuel_cost FROM fuel_records WHERE vehicle_id = ?')
        .get(v.id) as { total_litres: number; fuel_cost: number };
      const evAgg = db
        .prepare('SELECT COALESCE(SUM(kwh_added), 0) as total_kwh, COALESCE(SUM(cost), 0) as ev_cost FROM ev_charging_records WHERE vehicle_id = ?')
        .get(v.id) as { total_kwh: number; ev_cost: number };
      const maintAgg = db
        .prepare('SELECT COALESCE(SUM(cost), 0) as maint_cost FROM maintenance_records WHERE vehicle_id = ?')
        .get(v.id) as { maint_cost: number };
      const expAgg = db
        .prepare('SELECT COALESCE(SUM(amount), 0) as expense_cost FROM expenses WHERE vehicle_id = ?')
        .get(v.id) as { expense_cost: number };

      return {
        vehicle_id: v.id,
        registration_plate: v.registration_plate,
        make: v.make,
        model: v.model,
        car_type: v.car_type,
        energy_type: v.energy_type,
        status: v.status,
        current_odometer: v.current_odometer,
        battery_percent: v.battery_percent,
        day: { trips: dayTrips, distanceKm: dayKm },
        week: { trips: weekTrips, distanceKm: weekKm },
        month: { trips: monthTrips, distanceKm: monthKm },
        overall: { trips: totalTrips, distanceKm: totalKm },
        byDay,
        byWeek,
        byMonth,
        energy:
          v.energy_type === 'Gasoline'
            ? {
                measureUnit: 'Litres',
                totalLitres: Number(fuelAgg.total_litres.toFixed(2)),
                energyCost: Number(fuelAgg.fuel_cost.toFixed(2)),
                efficiencyKmPerLitre: fuelAgg.total_litres > 0 ? Number((totalKm / fuelAgg.total_litres).toFixed(2)) : null,
              }
            : {
                measureUnit: 'kWh',
                totalKwh: Number(evAgg.total_kwh.toFixed(2)),
                energyCost: Number(evAgg.ev_cost.toFixed(2)),
                efficiencyKwhPer100Km: totalKm > 0 ? Number(((evAgg.total_kwh / totalKm) * 100).toFixed(2)) : null,
              },
        maintenanceCost: Number(maintAgg.maint_cost.toFixed(2)),
        nonEnergyExpenseCost: Number(expAgg.expense_cost.toFixed(2)),
        // EXP-06: Combined cost counts energy and expenses once without double-counting
        totalOperatingCost: Number((fuelAgg.fuel_cost + evAgg.ev_cost + maintAgg.maint_cost + expAgg.expense_cost).toFixed(2)),
      };
    });

    // Overall Combined across ALL 8 vehicles (Revision #6)
    const combinedByDay: Record<string, { trips: number; distanceKm: number }> = {};
    const combinedByWeek: Record<string, { trips: number; distanceKm: number }> = {};
    const combinedByMonth: Record<string, { trips: number; distanceKm: number }> = {};

    for (const pv of perVehicle) {
      for (const [k, val] of Object.entries(pv.byDay)) {
        combinedByDay[k] = { trips: (combinedByDay[k]?.trips || 0) + val.trips, distanceKm: (combinedByDay[k]?.distanceKm || 0) + val.distanceKm };
      }
      for (const [k, val] of Object.entries(pv.byWeek)) {
        combinedByWeek[k] = { trips: (combinedByWeek[k]?.trips || 0) + val.trips, distanceKm: (combinedByWeek[k]?.distanceKm || 0) + val.distanceKm };
      }
      for (const [k, val] of Object.entries(pv.byMonth)) {
        combinedByMonth[k] = { trips: (combinedByMonth[k]?.trips || 0) + val.trips, distanceKm: (combinedByMonth[k]?.distanceKm || 0) + val.distanceKm };
      }
    }

    const combinedOverall = {
      day: {
        trips: perVehicle.reduce((acc, v) => acc + v.day.trips, 0),
        distanceKm: perVehicle.reduce((acc, v) => acc + v.day.distanceKm, 0),
      },
      week: {
        trips: perVehicle.reduce((acc, v) => acc + v.week.trips, 0),
        distanceKm: perVehicle.reduce((acc, v) => acc + v.week.distanceKm, 0),
      },
      month: {
        trips: perVehicle.reduce((acc, v) => acc + v.month.trips, 0),
        distanceKm: perVehicle.reduce((acc, v) => acc + v.month.distanceKm, 0),
      },
      allTime: {
        trips: perVehicle.reduce((acc, v) => acc + v.overall.trips, 0),
        distanceKm: perVehicle.reduce((acc, v) => acc + v.overall.distanceKm, 0),
      },
      byDay: combinedByDay,
      byWeek: combinedByWeek,
      byMonth: combinedByMonth,
      // RPT-04 & EV-05: Keep Gasoline Litres and Electric kWh strictly separate!
      gasolineSummary: {
        vehicleCount: perVehicle.filter((v) => v.energy_type === 'Gasoline').length,
        totalLitres: Number(
          perVehicle
            .filter((v) => v.energy_type === 'Gasoline')
            .reduce((s, v) => s + (v.energy.totalLitres || 0), 0)
            .toFixed(2)
        ),
        totalFuelCost: Number(
          perVehicle
            .filter((v) => v.energy_type === 'Gasoline')
            .reduce((s, v) => s + v.energy.energyCost, 0)
            .toFixed(2)
        ),
      },
      electricSummary: {
        vehicleCount: perVehicle.filter((v) => v.energy_type === 'Electric').length,
        totalKwh: Number(
          perVehicle
            .filter((v) => v.energy_type === 'Electric')
            .reduce((s, v) => s + (v.energy.totalKwh || 0), 0)
            .toFixed(2)
        ),
        totalChargingCost: Number(
          perVehicle
            .filter((v) => v.energy_type === 'Electric')
            .reduce((s, v) => s + v.energy.energyCost, 0)
            .toFixed(2)
        ),
      },
    };

    // Per-Driver Usage Summary (Revision #6)
    const drivers = db.prepare('SELECT id, full_name, availability_status FROM driver_profiles ORDER BY id ASC').all() as Array<{
      id: number;
      full_name: string;
      availability_status: string;
    }>;

    const perDriver = drivers.map((drv) => {
      const dTrips = completedTrips.filter((t) => t.driver_profile_id === drv.id);
      let dayTrips = 0;
      let dayKm = 0;
      let weekTrips = 0;
      let weekKm = 0;
      let monthTrips = 0;
      let monthKm = 0;
      let totalTrips = 0;
      let totalKm = 0;

      for (const t of dTrips) {
        const refTime = String(t.actual_end_time || t.end_time || t.start_time || '');
        const dKey = refTime.length >= 10 ? refTime.slice(0, 10) : 'Unknown';
        const mKey = refTime.length >= 7 ? refTime.slice(0, 7) : 'Unknown';
        const refMs = refTime ? new Date(refTime).getTime() : NaN;
        const dist = t.distance_km ?? Math.max(0, (t.end_odometer ?? 0) - (t.start_odometer ?? 0));

        totalTrips += 1;
        totalKm += dist;
        if (dKey === todayPrefix) {
          dayTrips += 1;
          dayKm += dist;
        }
        if (Number.isFinite(refMs) && refMs >= weekAgoMs) {
          weekTrips += 1;
          weekKm += dist;
        }
        if (mKey === monthPrefix) {
          monthTrips += 1;
          monthKm += dist;
        }
      }

      return {
        driver_profile_id: drv.id,
        driver_name: drv.full_name,
        availability_status: drv.availability_status,
        day: { trips: dayTrips, distanceKm: dayKm },
        week: { trips: weekTrips, distanceKm: weekKm },
        month: { trips: monthTrips, distanceKm: monthKm },
        overall: { trips: totalTrips, distanceKm: totalKm },
      };
    });

    // Elapsed Trip Duration Calculation (Hours & Minutes count)
    const tripsWithDuration = completedTrips.map((t: any) => {
      const s = t.actual_start_time || t.start_time || '';
      const e = t.actual_end_time || t.end_time || '';
      const sMs = s ? new Date(s).getTime() : NaN;
      const eMs = e ? new Date(e).getTime() : NaN;
      const durationMin = Number.isFinite(sMs) && Number.isFinite(eMs) ? Math.max(1, Math.round((eMs - sMs) / 60000)) : 1;
      const hours = Math.floor(durationMin / 60);
      const mins = durationMin % 60;
      return {
        ...t,
        durationMinutes: durationMin,
        durationFormatted: `${hours} Hours ${mins} Minutes`,
      };
    });

    const totalDurationMinutes = tripsWithDuration.reduce((acc: number, t: any) => acc + t.durationMinutes, 0);
    const totalDurationFormatted = `${Math.floor(totalDurationMinutes / 60)} Hours ${totalDurationMinutes % 60} Minutes`;

    // Expense Category Totals in IDR
    const expenseRows = db.prepare(`
      SELECT category, SUM(amount) as total_amount
      FROM expenses
      GROUP BY category
    `).all() as Array<{ category: string; total_amount: number }>;

    const expenseCategoriesIdr: Record<string, number> = {
      Gas: 0,
      Charging: 0,
      Toll: 0,
      Parking: 0,
      Cleaning: 0,
      Other: 0,
    };
    for (const row of expenseRows) {
      const cat = row.category === 'Gasoline' ? 'Gas' : row.category === 'EV Charging' ? 'Charging' : row.category;
      expenseCategoriesIdr[cat] = (expenseCategoriesIdr[cat] || 0) + Number(row.total_amount);
    }

    const fuelAggTotal = db.prepare('SELECT COALESCE(SUM(cost), 0) as s, COALESCE(SUM(litres), 0) as l FROM fuel_records').get() as { s: number; l: number };
    const evAggTotal = db.prepare('SELECT COALESCE(SUM(cost), 0) as s, COALESCE(SUM(kwh_added), 0) as k FROM ev_charging_records').get() as { s: number; k: number };
    const maintAggTotal = db.prepare('SELECT COALESCE(SUM(cost), 0) as s FROM maintenance_records').get() as { s: number };
    const totalOperatingCostIdr =
      fuelAggTotal.s +
      evAggTotal.s +
      maintAggTotal.s +
      (expenseCategoriesIdr.Toll || 0) +
      (expenseCategoriesIdr.Parking || 0) +
      (expenseCategoriesIdr.Cleaning || 0) +
      (expenseCategoriesIdr.Other || 0);

    res.json({
      combinedOverall,
      perVehicle,
      perDriver,
      tripDurationSummary: {
        totalCompletedTrips: completedTrips.length,
        totalDurationMinutes,
        totalDurationFormatted,
        trips: tripsWithDuration,
      },
      expensesBreakdownIdr: {
        gas_idr: fuelAggTotal.s,
        gas_litres: fuelAggTotal.l,
        electric_idr: evAggTotal.s,
        electric_kwh: evAggTotal.k,
        toll_idr: expenseCategoriesIdr.Toll || 0,
        parking_idr: expenseCategoriesIdr.Parking || 0,
        maint_idr: maintAggTotal.s,
        cleaning_idr: expenseCategoriesIdr.Cleaning || 0,
        other_idr: expenseCategoriesIdr.Other || 0,
        total_operational_cost_idr: totalOperatingCostIdr,
      },
    });
  });

  // Admin Fleet Live Map: All operational car positions and statuses
  app.get('/api/admin/fleet-map-positions', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (_req: Request, res: Response) => {
    const db = getDb();
    const vehicles = db.prepare(`
      SELECT v.*,
             dp.id as default_driver_profile_id,
             dp.full_name as default_driver_name,
             dp.contact_number as default_driver_phone,
             dp.photo_url as default_driver_photo,
             dp.licence_number as default_driver_licence,
             dp.licence_expiry as default_driver_licence_expiry
      FROM vehicles v
      LEFT JOIN driver_profiles dp ON dp.id = v.default_driver_id
      WHERE v.status != 'Retired'
      ORDER BY v.id ASC
    `).all() as any[];

    const DEFAULT_POOL = { lat: -6.19834, lon: 106.88873, name: 'Central Fleet Pool (Pulogadung)' };
    const HQ_POOL = { lat: -6.22728, lon: 106.80816, name: 'SCBD Head Office Basement B1' };

    const positions = vehicles.map((v, index) => {
      const activeTrip = db.prepare(`
        SELECT tr.*,
               dp.id as assigned_driver_id,
               dp.full_name as assigned_driver_name,
               dp.contact_number as assigned_driver_phone,
               dp.photo_url as assigned_driver_photo,
               dp.licence_number as assigned_driver_licence,
               dp.licence_expiry as assigned_driver_licence_expiry,
               u_req.nickname as requester_nickname,
               u_req.group_username as requester_username,
               d_req.name as requester_department
        FROM trip_requests tr
        LEFT JOIN assignments a ON a.trip_request_id = tr.id AND a.is_current = 1
        LEFT JOIN driver_profiles dp ON dp.id = a.driver_profile_id
        LEFT JOIN users u_req ON u_req.id = tr.requester_id
        LEFT JOIN departments d_req ON d_req.id = tr.department_id
        WHERE tr.vehicle_id = ? AND tr.status = 'IN_PROGRESS'
        ORDER BY tr.id DESC LIMIT 1
      `).get(v.id) as any;

      // Real Driver Tracking: Determine active assigned driver (trip -> assignment -> default driver)
      const assignedDriverProfileId = activeTrip?.assigned_driver_id || (
        db.prepare('SELECT driver_profile_id FROM assignments WHERE vehicle_id = ? AND is_current = 1 ORDER BY id DESC LIMIT 1').get(v.id) as { driver_profile_id: number } | undefined
      )?.driver_profile_id || v.default_driver_id;

      let driverUserId: number | null = null;
      let driverFullName = activeTrip?.assigned_driver_name || v.default_driver_name || null;
      if (assignedDriverProfileId) {
        const dpRow = db.prepare('SELECT user_id, full_name, contact_number, photo_url FROM driver_profiles WHERE id = ?').get(assignedDriverProfileId) as { user_id: number; full_name: string; contact_number: string; photo_url: string } | undefined;
        if (dpRow) {
          driverUserId = dpRow.user_id;
          if (!driverFullName) driverFullName = dpRow.full_name;
        }
      }

      // Check real driver location reports (by vehicle_id, driver_profile_id, or driver_user_id)
      const latestGps = db.prepare(`
        SELECT latitude, longitude, capture_time, phone_state, accuracy_meters
        FROM location_reports
        WHERE (vehicle_id = ? OR (? IS NOT NULL AND driver_profile_id = ?) OR (? IS NOT NULL AND driver_user_id = ?))
          AND latitude IS NOT NULL AND longitude IS NOT NULL
        ORDER BY id DESC LIMIT 1
      `).get(v.id, assignedDriverProfileId, assignedDriverProfileId, driverUserId, driverUserId) as any;

      // Also check user_locations for the driver's real-time phone GPS updates
      const latestUserLoc = driverUserId ? db.prepare(`
        SELECT latitude, longitude, accuracy_meters, updated_at
        FROM user_locations
        WHERE user_id = ? AND latitude IS NOT NULL AND longitude IS NOT NULL
      `).get(driverUserId) as any : null;

      let lat: number | null = null;
      let lon: number | null = null;
      let isFollowingDriver = false;
      let locationName = v.last_parking_spot || DEFAULT_POOL.name;

      if (latestUserLoc && latestGps) {
        const gpsTime = new Date(latestGps.capture_time).getTime();
        const userLocTime = new Date(latestUserLoc.updated_at).getTime();
        if (userLocTime >= gpsTime) {
          lat = Number(latestUserLoc.latitude);
          lon = Number(latestUserLoc.longitude);
          isFollowingDriver = true;
          locationName = `Following Driver GPS (${latestUserLoc.accuracy_meters ? `${latestUserLoc.accuracy_meters}m` : 'Live'})`;
        } else {
          lat = Number(latestGps.latitude);
          lon = Number(latestGps.longitude);
          isFollowingDriver = true;
          locationName = `Following Driver GPS (${latestGps.accuracy_meters ? `${latestGps.accuracy_meters}m` : 'Live'})`;
        }
      } else if (latestUserLoc) {
        lat = Number(latestUserLoc.latitude);
        lon = Number(latestUserLoc.longitude);
        isFollowingDriver = true;
        locationName = `Following Driver GPS (${latestUserLoc.accuracy_meters ? `${latestUserLoc.accuracy_meters}m` : 'Live'})`;
      } else if (latestGps) {
        lat = Number(latestGps.latitude);
        lon = Number(latestGps.longitude);
        isFollowingDriver = true;
        locationName = `Following Driver GPS (${latestGps.accuracy_meters ? `${latestGps.accuracy_meters}m` : 'Live'})`;
      }

      if (lat === null || lon === null || !Number.isFinite(lat) || !Number.isFinite(lon)) {
        const base = v.last_parking_spot?.includes('SCBD') ? HQ_POOL : DEFAULT_POOL;
        const offsetLat = ((index % 4) - 1.5) * 0.0008;
        const offsetLon = (Math.floor(index / 4) - 0.5) * 0.0009;
        lat = Number((base.lat + offsetLat).toFixed(6));
        lon = Number((base.lon + offsetLon).toFixed(6));
        isFollowingDriver = false;
        locationName = v.last_parking_spot || base.name;
      }

      let rideDuration = '';
      if (activeTrip) {
        const startMs = new Date(activeTrip.actual_start_time || activeTrip.start_time).getTime();
        const diffMins = Math.max(1, Math.round((Date.now() - startMs) / 60000));
        const hrs = Math.floor(diffMins / 60);
        const mins = diffMins % 60;
        rideDuration = hrs > 0 ? `${hrs}h ${mins}m` : `${mins} mins`;
      }

      return {
        id: v.id,
        registration_plate: v.registration_plate,
        plate_number: v.registration_plate,
        make: v.make,
        model: v.model,
        model_name: `${v.make} ${v.model}`,
        car_type: v.car_type,
        energy_type: v.energy_type,
        status: activeTrip ? 'IN_TRIP' : v.status,
        battery_percent: v.battery_percent,
        current_odometer: v.current_odometer,
        latitude: lat,
        longitude: lon,
        lat: lat,
        lng: lon,
        location_label: locationName,
        is_following_driver: isFollowingDriver,
        following_driver_name: isFollowingDriver ? driverFullName : null,
        driver_name: activeTrip?.assigned_driver_name || v.default_driver_name || 'Standby Driver',
        driver_phone: activeTrip?.assigned_driver_phone || v.default_driver_phone || '',
        driver_photo_url: activeTrip?.assigned_driver_photo || v.default_driver_photo || null,
        driver_licence_number: activeTrip?.assigned_driver_licence || v.default_driver_licence || '',
        driver_licence_expiry: activeTrip?.assigned_driver_licence_expiry || v.default_driver_licence_expiry || '',
        active_trip: activeTrip ? {
          id: activeTrip.id,
          purpose: activeTrip.purpose,
          origin: activeTrip.origin,
          destination: activeTrip.destination,
          start_time: activeTrip.start_time,
          actual_start_time: activeTrip.actual_start_time,
          start_odometer: activeTrip.start_odometer,
          start_odometer_photo_url: activeTrip.start_odometer_photo_url,
          start_odometer_time: activeTrip.start_odometer_time,
          passenger_nickname: activeTrip.passenger_nickname,
          passengers_json: activeTrip.passengers_json,
          passenger_count: activeTrip.passenger_count,
          requester_nickname: activeTrip.requester_nickname || 'Lead Passenger',
          requester_username: activeTrip.requester_username || '',
          requester_department: activeTrip.requester_department || 'General Fleet',
          ride_duration_formatted: rideDuration,
        } : null,
      };
    });

    res.json({ fleetPositions: positions, vehicles: positions });
  });

  // =========================================================================
  // FEATURE 2: COMPLIANCE & PREVENTIVE MAINTENANCE WATCHDOG + DAILY PRE-TRIP CHECK
  // =========================================================================
  app.get('/api/compliance/watchdog', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (_req: Request, res: Response) => {
    const db = getDb();
    const nowMs = Date.now();
    const dayMs = 24 * 60 * 60 * 1000;

    type AlertItem = {
      id: string;
      entity_type: 'VEHICLE' | 'DRIVER';
      entity_id: number;
      entity_label: string;
      category: 'STNK' | 'STNK_5YR' | 'INSURANCE' | 'KIR' | 'SIM' | 'SERVICE_KM' | 'SERVICE_DATE';
      severity: 'EXPIRED' | 'CRITICAL_7D' | 'WARNING_30D';
      due_date: string | null;
      days_remaining: number | null;
      km_remaining: number | null;
      detail: string;
    };

    const alerts: AlertItem[] = [];
    const checkDateField = (
      entityType: 'VEHICLE' | 'DRIVER',
      entityId: number,
      entityLabel: string,
      category: AlertItem['category'],
      label: string,
      rawDate: unknown
    ) => {
      if (!rawDate) return;
      const dt = new Date(String(rawDate));
      if (Number.isNaN(dt.getTime())) return;
      const daysRemaining = Math.ceil((dt.getTime() - nowMs) / dayMs);
      if (daysRemaining <= 30) {
        const severity: AlertItem['severity'] =
          daysRemaining < 0 ? 'EXPIRED' : daysRemaining <= 7 ? 'CRITICAL_7D' : 'WARNING_30D';
        alerts.push({
          id: `${entityType}-${entityId}-${category}`,
          entity_type: entityType,
          entity_id: entityId,
          entity_label: entityLabel,
          category,
          severity,
          due_date: String(rawDate),
          days_remaining: daysRemaining,
          km_remaining: null,
          detail:
            daysRemaining < 0
              ? `${label} expired ${Math.abs(daysRemaining)}d ago (${String(rawDate).slice(0, 10)})`
              : `${label} expires in ${daysRemaining}d (${String(rawDate).slice(0, 10)})`,
        });
      }
    };

    const vehicles = db
      .prepare('SELECT * FROM vehicles WHERE status != ? ORDER BY id ASC')
      .all('Retired') as Array<Record<string, unknown>>;

    for (const v of vehicles) {
      const vid = Number(v.id);
      const label = `${v.registration_plate} (${v.make} ${v.model})`;
      checkDateField('VEHICLE', vid, label, 'STNK', 'STNK (1-Year)', v.stnk_expiry_date);
      checkDateField('VEHICLE', vid, label, 'STNK_5YR', 'STNK (5-Year Plate)', v.stnk_5yr_expiry_date);
      checkDateField('VEHICLE', vid, label, 'INSURANCE', 'Insurance', v.insurance_expiry_date);
      checkDateField('VEHICLE', vid, label, 'KIR', 'KIR Inspection', v.kir_expiry_date);
      checkDateField('VEHICLE', vid, label, 'SERVICE_DATE', 'Scheduled Service', v.next_service_due_date);

      const curOdo = Number(v.current_odometer || 0);
      const lastSvc = Number(v.last_service_odometer || 0);
      const intervalKm = Math.max(1000, Number(v.service_interval_km || 10000));
      if (curOdo > 0) {
        const nextDueOdo = lastSvc > 0 ? lastSvc + intervalKm : Math.ceil(curOdo / intervalKm) * intervalKm;
        const kmRemaining = nextDueOdo - curOdo;
        if (kmRemaining <= 1000) {
          const severity: AlertItem['severity'] =
            kmRemaining <= 0 ? 'EXPIRED' : kmRemaining <= 300 ? 'CRITICAL_7D' : 'WARNING_30D';
          alerts.push({
            id: `VEHICLE-${vid}-SERVICE_KM`,
            entity_type: 'VEHICLE',
            entity_id: vid,
            entity_label: label,
            category: 'SERVICE_KM',
            severity,
            due_date: null,
            days_remaining: null,
            km_remaining: kmRemaining,
            detail:
              kmRemaining <= 0
                ? `Service overdue by ${Math.abs(kmRemaining).toLocaleString()} km (Odo ${curOdo.toLocaleString()} / Due ${nextDueOdo.toLocaleString()} km)`
                : `Service due in ${kmRemaining.toLocaleString()} km (Odo ${curOdo.toLocaleString()} / Next ${nextDueOdo.toLocaleString()} km)`,
          });
        }
      }
    }

    const drivers = db
      .prepare(
        `SELECT dp.*, u.is_active
         FROM driver_profiles dp
         JOIN users u ON u.id = dp.user_id
         WHERE u.is_active = 1
         ORDER BY dp.id ASC`
      )
      .all() as Array<Record<string, unknown>>;

    for (const d of drivers) {
      const did = Number(d.id);
      const simDate = d.sim_expiry_date || d.licence_expiry;
      const simLabel = `${d.sim_type || 'SIM A'} (${d.full_name})`;
      checkDateField('DRIVER', did, String(d.full_name), 'SIM', simLabel, simDate);
    }

    const sevWeight = { EXPIRED: 0, CRITICAL_7D: 1, WARNING_30D: 2 };
    alerts.sort((a, b) => sevWeight[a.severity] - sevWeight[b.severity]);

    const recentChecks = db
      .prepare(
        `SELECT pc.*, u.nickname as driver_name, v.registration_plate, v.make, v.model
         FROM driver_pretrip_checks pc
         JOIN users u ON u.id = pc.driver_user_id
         LEFT JOIN vehicles v ON v.id = pc.vehicle_id
         ORDER BY pc.id DESC
         LIMIT 20`
      )
      .all();

    res.set('Cache-Control', 'no-store');
    res.json({
      alerts,
      summary: {
        total: alerts.length,
        expired: alerts.filter((a) => a.severity === 'EXPIRED').length,
        critical_7d: alerts.filter((a) => a.severity === 'CRITICAL_7D').length,
        warning_30d: alerts.filter((a) => a.severity === 'WARNING_30D').length,
      },
      recent_pretrip_checks: recentChecks,
    });
  });

  app.get('/api/driver/pretrip-check/today', requireAuth, requireRoles(['DRV', 'ADM', 'FM']), blockShuttleDriverFromCompanyCar, (req: Request, res: Response) => {
    const db = getDb();
    const wib = new Date(Date.now() + 7 * 60 * 60 * 1000);
    const todayStr = wib.toISOString().slice(0, 10);
    const check = db
      .prepare(
        `SELECT pc.*, v.registration_plate, v.make, v.model
         FROM driver_pretrip_checks pc
         LEFT JOIN vehicles v ON v.id = pc.vehicle_id
         WHERE pc.driver_user_id = ? AND pc.check_date = ?
         ORDER BY pc.id DESC LIMIT 1`
      )
      .get(req.user!.id, todayStr);
    res.set('Cache-Control', 'no-store');
    res.json({ check: check || null, check_date: todayStr });
  });

  app.post('/api/driver/pretrip-check', requireAuth, requireRoles(['DRV', 'ADM', 'FM']), blockShuttleDriverFromCompanyCar, (req: Request, res: Response) => {
    const db = getDb();
    const {
      vehicle_id,
      tires_ok = true,
      lights_ok = true,
      brakes_ok = true,
      ac_clean_ok = true,
      etoll_ready = true,
      notes,
      issue_photo_data_url,
      issue_photo_filename,
    } = req.body ?? {};

    const drvProfile = db
      .prepare('SELECT id, full_name FROM driver_profiles WHERE user_id = ? LIMIT 1')
      .get(req.user!.id) as { id: number; full_name: string } | undefined;

    let resolvedVehicleId = vehicle_id ? Number(vehicle_id) : null;
    if (!resolvedVehicleId && drvProfile) {
      const defVeh = db
        .prepare('SELECT id FROM vehicles WHERE default_driver_id = ? LIMIT 1')
        .get(drvProfile.id) as { id: number } | undefined;
      resolvedVehicleId = defVeh?.id ?? null;
    }

    const tOk = tires_ok ? 1 : 0;
    const lOk = lights_ok ? 1 : 0;
    const bOk = brakes_ok ? 1 : 0;
    const aOk = ac_clean_ok ? 1 : 0;
    const eOk = etoll_ready ? 1 : 0;
    const hasIssue = !(tOk && lOk && bOk && aOk && eOk);
    const overallStatus = hasIssue ? 'ISSUE_FLAGGED' : 'PASS';

    let cleanPhoto: string | null = null;
    if (issue_photo_data_url && typeof issue_photo_data_url === 'string') {
      if (!/^data:image\/(jpeg|jpg|png|webp);base64,/i.test(issue_photo_data_url)) {
        res.status(400).json({ error: 'Invalid photo format' });
        return;
      }
      cleanPhoto = issue_photo_data_url;
    }

    const wib = new Date(Date.now() + 7 * 60 * 60 * 1000);
    const todayStr = wib.toISOString().slice(0, 10);

    const ins = db
      .prepare(
        `INSERT INTO driver_pretrip_checks
           (driver_user_id, driver_profile_id, vehicle_id, check_date, tires_ok, lights_ok, brakes_ok, ac_clean_ok, etoll_ready, overall_status, notes, issue_photo_data_url, issue_photo_filename)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        req.user!.id,
        drvProfile?.id ?? null,
        resolvedVehicleId,
        todayStr,
        tOk,
        lOk,
        bOk,
        aOk,
        eOk,
        overallStatus,
        notes ? String(notes).trim() : null,
        cleanPhoto,
        issue_photo_filename ? String(issue_photo_filename).trim() : null
      );

    const created = db
      .prepare(
        `SELECT pc.*, v.registration_plate, v.make, v.model
         FROM driver_pretrip_checks pc
         LEFT JOIN vehicles v ON v.id = pc.vehicle_id
         WHERE pc.id = ?`
      )
      .get(Number(ins.lastInsertRowid)) as Record<string, unknown>;

    if (hasIssue) {
      const failedItems = [
        !tOk ? 'Tires' : null,
        !lOk ? 'Lights' : null,
        !bOk ? 'Brakes' : null,
        !aOk ? 'AC/Cleanliness' : null,
        !eOk ? 'e-Toll Card' : null,
      ].filter(Boolean);
      notifyAdmins(db, {
        triggerType: 'PRETRIP_ISSUE_FLAGGED',
        title: `Pre-Trip Check Issue: ${created.registration_plate || drvProfile?.full_name || req.user!.nickname}`,
        body: `Driver ${drvProfile?.full_name || req.user!.nickname} flagged: ${failedItems.join(', ')}${notes ? ` — ${notes}` : ''}`,
        relatedEntityType: 'DRIVER_PRETRIP_CHECK',
        relatedEntityId: Number(created.id),
      });
    }

    recordAudit(db, req.user, 'PRETRIP_CHECK_SUBMITTED', 'DRIVER_PRETRIP_CHECK', Number(ins.lastInsertRowid), null, {
      overall_status: overallStatus,
      vehicle_id: resolvedVehicleId,
    });
    res.status(201).json({ check: created });
  });

  // =========================================================================
  // FEATURE 3: PER-CAR E-TOLL LEDGER + FUEL/EV EFFICIENCY + MONTHLY DEPT COST ALLOCATION
  // =========================================================================
  app.get('/api/vehicles/:id/etoll', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    const vehicleId = Number(req.params.id);
    const vehicle = db
      .prepare('SELECT id, registration_plate, make, model, etoll_card_number, etoll_balance FROM vehicles WHERE id = ?')
      .get(vehicleId) as Record<string, unknown> | undefined;
    if (!vehicle) {
      res.status(404).json({ error: 'Vehicle not found' });
      return;
    }
    const transactions = db
      .prepare(
        `SELECT * FROM vehicle_etoll_transactions
         WHERE vehicle_id = ?
         ORDER BY id DESC
         LIMIT 50`
      )
      .all(vehicleId);
    res.set('Cache-Control', 'no-store');
    res.json({ vehicle, transactions });
  });

  app.post('/api/vehicles/:id/etoll', requireAuth, requireRoles(['DRV', 'FM', 'ADM']), (req: Request, res: Response) => {
    const db = getDb();
    const vehicleId = Number(req.params.id);
    const vehicle = db
      .prepare('SELECT id, registration_plate, etoll_card_number, etoll_balance FROM vehicles WHERE id = ?')
      .get(vehicleId) as { id: number; registration_plate: string; etoll_card_number: string | null; etoll_balance: number } | undefined;
    if (!vehicle) {
      res.status(404).json({ error: 'Vehicle not found' });
      return;
    }

    const { tx_type, amount, trip_request_id, notes, etoll_card_number } = req.body ?? {};
    const validTypes = ['TOPUP', 'TOLL_USAGE', 'ADJUSTMENT'];
    const normalizedType = String(tx_type || 'TOPUP').toUpperCase();
    if (!validTypes.includes(normalizedType)) {
      res.status(400).json({ error: 'tx_type must be TOPUP, TOLL_USAGE, or ADJUSTMENT' });
      return;
    }
    const numAmt = Number(amount);
    if (!Number.isFinite(numAmt) || (normalizedType !== 'ADJUSTMENT' && numAmt <= 0) || (normalizedType === 'ADJUSTMENT' && numAmt < 0)) {
      res.status(400).json({ error: 'Valid positive amount is required' });
      return;
    }

    const beforeBal = Number(vehicle.etoll_balance || 0);
    let afterBal = beforeBal;
    if (normalizedType === 'TOPUP') {
      afterBal = beforeBal + numAmt;
    } else if (normalizedType === 'TOLL_USAGE') {
      afterBal = Math.max(0, beforeBal - numAmt);
    } else {
      afterBal = numAmt;
    }

    const nextCardNo =
      etoll_card_number !== undefined && String(etoll_card_number).trim()
        ? String(etoll_card_number).trim()
        : vehicle.etoll_card_number;

    const txId = runInTransaction(db, () => {
      db.prepare("UPDATE vehicles SET etoll_balance = ?, etoll_card_number = ?, updated_at = datetime('now') WHERE id = ?").run(
        afterBal,
        nextCardNo,
        vehicleId
      );
      const ins = db
        .prepare(
          `INSERT INTO vehicle_etoll_transactions
             (vehicle_id, driver_user_id, trip_request_id, tx_type, amount, balance_before, balance_after, notes, actor_name)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          vehicleId,
          req.user!.id,
          trip_request_id ? Number(trip_request_id) : null,
          normalizedType,
          numAmt,
          beforeBal,
          afterBal,
          notes ? String(notes).trim() : null,
          req.user!.nickname
        );
      return Number(ins.lastInsertRowid);
    });

    if (afterBal < 50000) {
      notifyRole(db, 'FM', {
        triggerType: 'ETOLL_LOW_BALANCE',
        title: `Low e-Toll Balance: ${vehicle.registration_plate}`,
        body: `e-Toll balance for ${vehicle.registration_plate} is Rp ${afterBal.toLocaleString('id-ID')}. Consider topping up before Jakarta toll trips.`,
        relatedEntityType: 'VEHICLE',
        relatedEntityId: vehicleId,
      });
    }

    const tx = db.prepare('SELECT * FROM vehicle_etoll_transactions WHERE id = ?').get(txId);
    recordAudit(db, req.user, 'VEHICLE_ETOLL_UPDATED', 'VEHICLE', vehicleId, { etoll_balance: beforeBal }, { etoll_balance: afterBal, tx_type: normalizedType, amount: numAmt });
    res.status(201).json({ transaction: tx, etoll_balance: afterBal, etoll_card_number: nextCardNo });
  });

  function buildCostEfficiencyAndAllocation(db: AppDatabase, monthStr: string) {
    // monthStr format: YYYY-MM
    const safeMonth = /^\d{4}-\d{2}$/.test(monthStr) ? monthStr : new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 7);
    const monthPrefix = `${safeMonth}%`;

    const vehicles = db
      .prepare('SELECT id, registration_plate, make, model, energy_type, current_odometer, etoll_balance, etoll_card_number FROM vehicles ORDER BY id ASC')
      .all() as Array<Record<string, unknown>>;

    const vehicleEfficiency = vehicles.map((v) => {
      const vid = Number(v.id);
      const isEv = String(v.energy_type || '').toLowerCase() === 'electric';

      const tripStats = db
        .prepare(
          `SELECT COUNT(*) as trips_count,
                  COALESCE(SUM(CASE WHEN end_odometer IS NOT NULL AND start_odometer IS NOT NULL AND end_odometer > start_odometer THEN end_odometer - start_odometer ELSE COALESCE(distance_km, 0) END), 0) as total_km
           FROM trip_requests
           WHERE vehicle_id = ? AND status = 'COMPLETED'
             AND COALESCE(actual_end_time, end_time, start_time) LIKE ?`
        )
        .get(vid, monthPrefix) as { trips_count: number; total_km: number };

      const fuelStats = db
        .prepare(
          `SELECT COALESCE(SUM(litres), 0) as total_liters, COALESCE(SUM(cost), 0) as total_cost
           FROM fuel_records
           WHERE vehicle_id = ? AND COALESCE(date_time, created_at) LIKE ?`
        )
        .get(vid, monthPrefix) as { total_liters: number; total_cost: number };

      const evStats = db
        .prepare(
          `SELECT COALESCE(SUM(kwh_added), 0) as total_kwh, COALESCE(SUM(cost), 0) as total_cost
           FROM ev_charging_records
           WHERE vehicle_id = ? AND COALESCE(date_time, created_at) LIKE ?`
        )
        .get(vid, monthPrefix) as { total_kwh: number; total_cost: number };

      const expEnergyRow = db
        .prepare(
          `SELECT COALESCE(SUM(amount), 0) as total_energy_cost
           FROM expenses
           WHERE vehicle_id = ? AND approval_status != 'REJECTED'
             AND LOWER(category) IN ('gas', 'fuel', 'ev charge', 'ev charging', 'charge ev')
             AND COALESCE(date_time, created_at) LIKE ?`
        )
        .get(vid, monthPrefix) as { total_energy_cost: number };

      const totalKm = Math.round(Number(tripStats?.total_km || 0) * 10) / 10;
      const totalLiters = Math.round(Number(fuelStats?.total_liters || 0) * 100) / 100;
      const totalKwh = Math.round(Number(evStats?.total_kwh || 0) * 100) / 100;
      const energySpend = Math.max(
        Number(isEv ? evStats?.total_cost || 0 : fuelStats?.total_cost || 0),
        Number(expEnergyRow?.total_energy_cost || 0)
      );

      const kmPerUnit = isEv
        ? totalKwh > 0
          ? Math.round((totalKm / totalKwh) * 100) / 100
          : null
        : totalLiters > 0
        ? Math.round((totalKm / totalLiters) * 100) / 100
        : null;

      const costPerKm = totalKm > 0 && energySpend > 0 ? Math.round(energySpend / totalKm) : null;

      // Objective anomaly threshold: Gas < 7.0 km/L or EV < 3.5 km/kWh (or cost/km > Rp 3,500 Gas / Rp 1,500 EV)
      let efficiencyStatus: 'NORMAL' | 'LOW_EFFICIENCY' | 'INSUFFICIENT_DATA' = 'INSUFFICIENT_DATA';
      let note = 'Insufficient fuel/km logs this month';
      if (kmPerUnit !== null && totalKm >= 20) {
        const threshold = isEv ? 3.5 : 7.0;
        if (kmPerUnit < threshold) {
          efficiencyStatus = 'LOW_EFFICIENCY';
          note = isEv
            ? `Below EV benchmark (${kmPerUnit} km/kWh < ${threshold} km/kWh)`
            : `Below Gas benchmark (${kmPerUnit} km/L < ${threshold} km/L)`;
        } else {
          efficiencyStatus = 'NORMAL';
          note = isEv ? `${kmPerUnit} km/kWh (Normal)` : `${kmPerUnit} km/L (Normal)`;
        }
      } else if (costPerKm !== null && totalKm >= 20) {
        const maxCostKm = isEv ? 1500 : 3500;
        if (costPerKm > maxCostKm) {
          efficiencyStatus = 'LOW_EFFICIENCY';
          note = `High energy cost (Rp ${costPerKm.toLocaleString('id-ID')}/km)`;
        } else {
          efficiencyStatus = 'NORMAL';
          note = `Rp ${costPerKm.toLocaleString('id-ID')}/km (Normal)`;
        }
      }

      return {
        vehicle_id: vid,
        registration_plate: v.registration_plate,
        make: v.make,
        model: v.model,
        energy_type: v.energy_type,
        trips_count: Number(tripStats?.trips_count || 0),
        total_km: totalKm,
        total_liters: totalLiters,
        total_kwh: totalKwh,
        energy_spend: energySpend,
        km_per_unit: kmPerUnit,
        unit_label: isEv ? 'km/kWh' : 'km/L',
        cost_per_km: costPerKm,
        efficiency_status: efficiencyStatus,
        note,
        etoll_balance: Number(v.etoll_balance || 0),
        etoll_card_number: v.etoll_card_number || null,
      };
    });

    const departments = db
      .prepare('SELECT id, name, code FROM departments WHERE is_active = 1 ORDER BY id ASC')
      .all() as Array<{ id: number; name: string; code: string }>;

    const departmentAllocation = departments.map((dept) => {
      const tripsRow = db
        .prepare(
          `SELECT COUNT(*) as trips_count,
                  COALESCE(SUM(CASE WHEN end_odometer IS NOT NULL AND start_odometer IS NOT NULL AND end_odometer > start_odometer THEN end_odometer - start_odometer ELSE COALESCE(distance_km, 0) END), 0) as total_km
           FROM trip_requests
           WHERE department_id = ? AND status = 'COMPLETED'
             AND COALESCE(actual_end_time, end_time, start_time) LIKE ?`
        )
        .get(dept.id, monthPrefix) as { trips_count: number; total_km: number };

      const expRows = db
        .prepare(
          `SELECT e.category, e.amount
           FROM expenses e
           LEFT JOIN trip_requests tr ON tr.id = e.trip_request_id
           LEFT JOIN users u ON u.id = e.submitted_by
           WHERE e.approval_status != 'REJECTED'
             AND COALESCE(tr.department_id, u.department_id) = ?
             AND COALESCE(e.date_time, e.created_at) LIKE ?`
        )
        .all(dept.id, monthPrefix) as Array<{ category: string; amount: number }>;

      let parkingTotal = 0;
      let tollTotal = 0;
      let fuelEvTotal = 0;
      let maintenanceTotal = 0;
      let otherTotal = 0;

      for (const er of expRows) {
        const amt = Number(er.amount || 0);
        const cat = String(er.category || '').toLowerCase();
        if (cat.includes('park')) parkingTotal += amt;
        else if (cat.includes('toll') || cat.includes('tol')) tollTotal += amt;
        else if (cat.includes('gas') || cat.includes('fuel') || cat.includes('ev') || cat.includes('charge')) fuelEvTotal += amt;
        else if (cat.includes('maint') || cat.includes('service') || cat.includes('wash')) maintenanceTotal += amt;
        else otherTotal += amt;
      }

      const operationalFundsTotal = parkingTotal + tollTotal + fuelEvTotal + maintenanceTotal + otherTotal;
      return {
        department_id: dept.id,
        department_name: dept.name,
        department_code: dept.code,
        trips_count: Number(tripsRow?.trips_count || 0),
        total_km: Math.round(Number(tripsRow?.total_km || 0) * 10) / 10,
        parking_total: parkingTotal,
        toll_total: tollTotal,
        fuel_ev_total: fuelEvTotal,
        maintenance_total: maintenanceTotal,
        other_total: otherTotal,
        operational_funds_total: operationalFundsTotal,
      };
    });

    return {
      month: safeMonth,
      vehicle_efficiency: vehicleEfficiency,
      flagged_vehicles: vehicleEfficiency.filter((v) => v.efficiency_status === 'LOW_EFFICIENCY'),
      department_allocation: departmentAllocation,
      grand_totals: {
        trips_count: departmentAllocation.reduce((s, d) => s + d.trips_count, 0),
        total_km: Math.round(departmentAllocation.reduce((s, d) => s + d.total_km, 0) * 10) / 10,
        operational_funds_total: departmentAllocation.reduce((s, d) => s + d.operational_funds_total, 0),
      },
    };
  }

  app.get('/api/analytics/cost-efficiency', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const monthStr = String(req.query.month || '');
    const data = buildCostEfficiencyAndAllocation(db, monthStr);
    res.set('Cache-Control', 'no-store');
    res.json(data);
  });

  app.get('/api/analytics/cost-allocation.csv', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const data = buildCostEfficiencyAndAllocation(db, String(req.query.month || ''));
    const csvCell = (val: unknown) => {
      const raw = String(val ?? '');
      const safe = /^[=+@\t\r]/.test(raw) || (/^-.+/.test(raw) && !/^-\d+(\.\d+)?$/.test(raw)) ? `'${raw}` : raw;
      return `"${safe.replace(/"/g, '""')}"`;
    };
    const lines = [
      ['Month', 'Department', 'Code', 'Completed Trips', 'Total KM', 'Parking (IDR)', 'Toll (IDR)', 'Gas/EV (IDR)', 'Maintenance (IDR)', 'Other (IDR)', 'Total Operational Funds (IDR)'].map(csvCell).join(','),
      ...data.department_allocation.map((d) =>
        [
          data.month,
          d.department_name,
          d.department_code,
          d.trips_count,
          d.total_km,
          d.parking_total,
          d.toll_total,
          d.fuel_ev_total,
          d.maintenance_total,
          d.other_total,
          d.operational_funds_total,
        ]
          .map(csvCell)
          .join(',')
      ),
    ];
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="department-cost-allocation-${data.month}.csv"`);
    res.send(lines.join('\n'));
  });

  // =========================================================================
  // FEATURE 4: DRIVER FATIGUE, SHIFT & MONTHLY OVERTIME SUMMARY
  // =========================================================================
  function buildDriverDutySummary(db: AppDatabase, monthStr: string) {
    const safeMonth = /^\d{4}-\d{2}$/.test(monthStr) ? monthStr : new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 7);
    const monthPrefix = `${safeMonth}%`;

    const drivers = db
      .prepare(
        `SELECT dp.id, dp.user_id, dp.full_name, dp.availability_status, u.is_active
         FROM driver_profiles dp
         JOIN users u ON u.id = dp.user_id
         WHERE u.is_active = 1
         ORDER BY dp.id ASC`
      )
      .all() as Array<{ id: number; user_id: number; full_name: string; availability_status: string }>;

    const rows = drivers.map((drv) => {
      const todayDuty = computeDriverTodayDutyHours(db, drv.user_id, drv.id);
      const trips = db
        .prepare(
          `SELECT tr.start_time, tr.end_time, tr.actual_start_time, tr.actual_end_time, tr.status
           FROM trip_requests tr
           LEFT JOIN assignments a ON a.trip_request_id = tr.id AND a.is_current = 1
           WHERE (a.driver_profile_id = ? OR (tr.commute_type IS NOT NULL AND tr.requester_id = ?))
             AND tr.status IN ('IN_PROGRESS', 'COMPLETED')
             AND COALESCE(tr.actual_start_time, tr.start_time) LIKE ?`
        )
        .all(drv.id, drv.user_id, monthPrefix) as Array<{
        start_time: string;
        end_time: string;
        actual_start_time: string | null;
        actual_end_time: string | null;
        status: string;
      }>;

      const byDay = new Map<string, { minStart: number; maxEnd: number }>();
      for (const tr of trips) {
        const sMs = new Date(tr.actual_start_time || tr.start_time).getTime();
        const eMs = tr.status === 'IN_PROGRESS' ? Date.now() : new Date(tr.actual_end_time || tr.end_time).getTime();
        if (Number.isNaN(sMs) || Number.isNaN(eMs)) continue;
        const wibDate = new Date(sMs + 7 * 3600_000).toISOString().slice(0, 10);
        const cur = byDay.get(wibDate);
        if (!cur) {
          byDay.set(wibDate, { minStart: sMs, maxEnd: Math.max(sMs, eMs) });
        } else {
          cur.minStart = Math.min(cur.minStart, sMs);
          cur.maxEnd = Math.max(cur.maxEnd, eMs);
        }
      }

      let totalDutyHours = 0;
      let regularHours = 0;
      let overtimeHours = 0;
      let mealAllowanceDays = 0;

      for (const [, span] of byDay) {
        const dayHrs = Math.min(24, Math.max(0, (span.maxEnd - span.minStart) / 3600_000));
        const reg = Math.min(9, dayHrs);
        const ot = Math.max(0, dayHrs - 9);
        totalDutyHours += dayHrs;
        regularHours += reg;
        overtimeHours += ot;

        const endWibHour = new Date(span.maxEnd + 7 * 3600_000).getUTCHours();
        if (ot >= 2 || endWibHour >= 19) {
          mealAllowanceDays += 1;
        }
      }

      return {
        driver_profile_id: drv.id,
        driver_user_id: drv.user_id,
        driver_name: drv.full_name,
        availability_status: drv.availability_status,
        today_duty_hours: todayDuty.today_duty_hours,
        fatigue_level: todayDuty.fatigue_level,
        work_days: byDay.size,
        total_duty_hours: Math.round(totalDutyHours * 10) / 10,
        regular_hours: Math.round(regularHours * 10) / 10,
        overtime_hours: Math.round(overtimeHours * 10) / 10,
        meal_allowance_days: mealAllowanceDays,
      };
    });

    return { month: safeMonth, drivers: rows };
  }

  app.get('/api/analytics/driver-duty', requireAuth, requireRoles(['ADM', 'FM', 'HWS', 'DRV']), (req: Request, res: Response) => {
    const db = getDb();
    const summary = buildDriverDutySummary(db, String(req.query.month || ''));
    if (req.user!.role === 'DRV') {
      summary.drivers = summary.drivers.filter((d) => Number(d.driver_user_id) === req.user!.id);
    }
    res.set('Cache-Control', 'no-store');
    res.json(summary);
  });

  app.get('/api/analytics/driver-overtime.csv', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const data = buildDriverDutySummary(db, String(req.query.month || ''));
    const csvCell = (val: unknown) => {
      const raw = String(val ?? '');
      const safe = /^[=+@\t\r]/.test(raw) || (/^-.+/.test(raw) && !/^-\d+(\.\d+)?$/.test(raw)) ? `'${raw}` : raw;
      return `"${safe.replace(/"/g, '""')}"`;
    };
    const lines = [
      ['Month', 'Driver Name', 'Work Days', 'Total Duty Hours', 'Regular Hours (<=9h/d)', 'Overtime Hours (>9h/d)', 'Meal Allowance Days', 'Today Duty Hours', 'Fatigue Level'].map(csvCell).join(','),
      ...data.drivers.map((d) =>
        [
          data.month,
          d.driver_name,
          d.work_days,
          d.total_duty_hours,
          d.regular_hours,
          d.overtime_hours,
          d.meal_allowance_days,
          d.today_duty_hours,
          d.fatigue_level,
        ]
          .map(csvCell)
          .join(',')
      ),
    ];
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="driver-overtime-${data.month}.csv"`);
    res.send(lines.join('\n'));
  });

  // =========================================================================
  // FEATURE 5: EMERGENCY SOS / BREAKDOWN INCIDENTS & POST-TRIP PASSENGER RATINGS
  // =========================================================================
  app.get('/api/sos-incidents', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    const isPriv = isPrivilegedRole(req.user!);
    const rows = isPriv
      ? db
          .prepare(
            `SELECT s.*, u.nickname as driver_name, dp.contact_number as driver_phone,
                    v.registration_plate, v.make, v.model,
                    tr.origin as trip_origin, tr.destination as trip_destination
             FROM sos_incidents s
             JOIN users u ON u.id = s.driver_user_id
             LEFT JOIN driver_profiles dp ON dp.id = s.driver_profile_id
             LEFT JOIN vehicles v ON v.id = s.vehicle_id
             LEFT JOIN trip_requests tr ON tr.id = s.trip_request_id
             ORDER BY CASE WHEN s.status = 'OPEN' THEN 0 WHEN s.status = 'ACKNOWLEDGED' THEN 1 ELSE 2 END, s.id DESC
             LIMIT 50`
          )
          .all()
      : db
          .prepare(
            `SELECT s.*, u.nickname as driver_name,
                    v.registration_plate, v.make, v.model
             FROM sos_incidents s
             JOIN users u ON u.id = s.driver_user_id
             LEFT JOIN vehicles v ON v.id = s.vehicle_id
             WHERE s.driver_user_id = ?
             ORDER BY s.id DESC
             LIMIT 20`
          )
          .all(req.user!.id);

    res.set('Cache-Control', 'no-store');
    res.json({ incidents: rows });
  });

  app.post('/api/driver/sos', requireAuth, requireRoles(['DRV', 'ADM', 'FM']), (req: Request, res: Response) => {
    const db = getDb();
    const {
      incident_type = 'BREAKDOWN',
      description,
      vehicle_id,
      trip_request_id,
      latitude,
      longitude,
      photo_data_url,
      photo_filename,
    } = req.body ?? {};

    const validTypes = ['FLAT_TIRE', 'BREAKDOWN', 'BATTERY_LOW', 'ACCIDENT', 'MEDICAL', 'OTHER'];
    const normType = String(incident_type || 'BREAKDOWN').toUpperCase();
    if (!validTypes.includes(normType)) {
      res.status(400).json({ error: 'Invalid incident_type' });
      return;
    }

    const drvProfile = db
      .prepare('SELECT id, full_name FROM driver_profiles WHERE user_id = ? LIMIT 1')
      .get(req.user!.id) as { id: number; full_name: string } | undefined;

    let resolvedVehId = vehicle_id ? Number(vehicle_id) : null;
    if (!resolvedVehId && trip_request_id) {
      const tr = db.prepare('SELECT vehicle_id FROM trip_requests WHERE id = ?').get(Number(trip_request_id)) as { vehicle_id: number } | undefined;
      resolvedVehId = tr?.vehicle_id ?? null;
    }
    if (!resolvedVehId && drvProfile) {
      const defVeh = db.prepare('SELECT id FROM vehicles WHERE default_driver_id = ? LIMIT 1').get(drvProfile.id) as { id: number } | undefined;
      resolvedVehId = defVeh?.id ?? null;
    }

    let cleanPhoto: string | null = null;
    if (photo_data_url && typeof photo_data_url === 'string') {
      if (!/^data:image\/(jpeg|jpg|png|webp);base64,/i.test(photo_data_url)) {
        res.status(400).json({ error: 'Invalid photo format' });
        return;
      }
      cleanPhoto = photo_data_url;
    }

    const severity = ['ACCIDENT', 'MEDICAL'].includes(normType) ? 'CRITICAL' : 'HIGH';
    const latNum = latitude !== undefined && latitude !== null && latitude !== '' ? Number(latitude) : null;
    const lonNum = longitude !== undefined && longitude !== null && longitude !== '' ? Number(longitude) : null;

    const ins = db
      .prepare(
        `INSERT INTO sos_incidents
           (driver_user_id, driver_profile_id, vehicle_id, trip_request_id, incident_type, severity, description, latitude, longitude, photo_data_url, photo_filename, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN')`
      )
      .run(
        req.user!.id,
        drvProfile?.id ?? null,
        resolvedVehId,
        trip_request_id ? Number(trip_request_id) : null,
        normType,
        severity,
        description ? String(description).trim() : null,
        latNum != null && Number.isFinite(latNum) ? latNum : null,
        lonNum != null && Number.isFinite(lonNum) ? lonNum : null,
        cleanPhoto,
        photo_filename ? String(photo_filename).trim() : null
      );

    const created = db
      .prepare(
        `SELECT s.*, u.nickname as driver_name, dp.contact_number as driver_phone,
                v.registration_plate, v.make, v.model
         FROM sos_incidents s
         JOIN users u ON u.id = s.driver_user_id
         LEFT JOIN driver_profiles dp ON dp.id = s.driver_profile_id
         LEFT JOIN vehicles v ON v.id = s.vehicle_id
         WHERE s.id = ?`
      )
      .get(Number(ins.lastInsertRowid)) as Record<string, unknown>;

    const plateStr = created.registration_plate ? ` (${created.registration_plate})` : '';
    const title = `[SOS] ${normType.replace(/_/g, ' ')} — ${drvProfile?.full_name || req.user!.nickname}${plateStr}`;
    const body = `${description ? String(description).trim() : 'Immediate assistance requested by driver.'}${latNum != null && lonNum != null ? ` GPS: ${latNum.toFixed(5)}, ${lonNum.toFixed(5)}` : ''}`;

    notifyAdmins(db, {
      triggerType: 'SOS_ALERT',
      title,
      body,
      relatedEntityType: 'SOS_INCIDENT',
      relatedEntityId: Number(created.id),
    });

    liveEvents.broadcast({ type: 'SOS_ALERT', data: { incident: created } });
    recordAudit(db, req.user, 'SOS_INCIDENT_CREATED', 'SOS_INCIDENT', Number(ins.lastInsertRowid), null, {
      incident_type: normType,
      severity,
      vehicle_id: resolvedVehId,
    });
    res.status(201).json({ incident: created });
  });

  app.patch('/api/sos-incidents/:id', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const sosId = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM sos_incidents WHERE id = ?').get(sosId) as Record<string, unknown> | undefined;
    if (!existing) {
      res.status(404).json({ error: 'SOS incident not found' });
      return;
    }

    const { status, resolution_notes } = req.body ?? {};
    const nextStatus = String(status || '').toUpperCase();
    if (!['ACKNOWLEDGED', 'RESOLVED'].includes(nextStatus)) {
      res.status(400).json({ error: 'status must be ACKNOWLEDGED or RESOLVED' });
      return;
    }

    const nowIso = new Date().toISOString();
    if (nextStatus === 'ACKNOWLEDGED') {
      db.prepare(
        `UPDATE sos_incidents
         SET status = 'ACKNOWLEDGED',
             acknowledged_by = ?,
             acknowledged_by_name = ?,
             acknowledged_at = ?,
             resolution_notes = COALESCE(?, resolution_notes),
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(req.user!.id, req.user!.nickname, nowIso, resolution_notes ? String(resolution_notes).trim() : null, sosId);
    } else {
      db.prepare(
        `UPDATE sos_incidents
         SET status = 'RESOLVED',
             acknowledged_by = COALESCE(acknowledged_by, ?),
             acknowledged_by_name = COALESCE(acknowledged_by_name, ?),
             acknowledged_at = COALESCE(acknowledged_at, ?),
             resolved_by = ?,
             resolved_by_name = ?,
             resolved_at = ?,
             resolution_notes = COALESCE(?, resolution_notes),
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(
        req.user!.id,
        req.user!.nickname,
        nowIso,
        req.user!.id,
        req.user!.nickname,
        nowIso,
        resolution_notes ? String(resolution_notes).trim() : null,
        sosId
      );
    }

    const updated = db
      .prepare(
        `SELECT s.*, u.nickname as driver_name, dp.contact_number as driver_phone,
                v.registration_plate, v.make, v.model
         FROM sos_incidents s
         JOIN users u ON u.id = s.driver_user_id
         LEFT JOIN driver_profiles dp ON dp.id = s.driver_profile_id
         LEFT JOIN vehicles v ON v.id = s.vehicle_id
         WHERE s.id = ?`
      )
      .get(sosId) as Record<string, unknown>;

    sendUserNotification(db, {
      userId: Number(existing.driver_user_id),
      triggerType: 'SOS_UPDATED',
      title: `SOS ${nextStatus === 'RESOLVED' ? 'Resolved' : 'Acknowledged'} by ${req.user!.nickname}`,
      body: resolution_notes ? String(resolution_notes).trim() : `Fleet team has ${nextStatus.toLowerCase()} your emergency alert.`,
      relatedEntityType: 'SOS_INCIDENT',
      relatedEntityId: sosId,
    });
    liveEvents.broadcast({ type: 'SOS_UPDATED', data: { incident: updated } });
    recordAudit(db, req.user, 'SOS_INCIDENT_UPDATED', 'SOS_INCIDENT', sosId, existing, updated);
    res.json({ incident: updated });
  });

  app.post('/api/trips/:id/rating', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    const tripId = Number(req.params.id);
    const trip = db
      .prepare(
        `SELECT tr.*, a.driver_profile_id
         FROM trip_requests tr
         LEFT JOIN assignments a ON a.trip_request_id = tr.id AND a.is_current = 1
         WHERE tr.id = ?`
      )
      .get(tripId) as
      | { id: number; requester_id: number; status: string; vehicle_id: number; driver_profile_id: number | null; destination: string }
      | undefined;

    if (!trip) {
      res.status(404).json({ error: 'Trip not found' });
      return;
    }
    if (trip.status !== 'COMPLETED') {
      res.status(409).json({ error: 'Only completed trips can be rated' });
      return;
    }
    if (Number(trip.requester_id) !== req.user!.id && !isPrivilegedRole(req.user!)) {
      res.status(403).json({ error: 'Only the trip passenger can rate this trip' });
      return;
    }

    const existing = db.prepare('SELECT id FROM trip_ratings WHERE trip_request_id = ?').get(tripId);
    if (existing) {
      res.status(409).json({ error: 'Trip has already been rated' });
      return;
    }

    const { stars, tags, comment } = req.body ?? {};
    const starNum = Number(stars);
    if (!Number.isInteger(starNum) || starNum < 1 || starNum > 5) {
      res.status(400).json({ error: 'stars must be an integer between 1 and 5' });
      return;
    }

    const cleanTags = Array.isArray(tags)
      ? tags.map((x) => String(x).trim()).filter(Boolean).slice(0, 6)
      : [];
    const issueTags = ['ac issue', 'maintenance needed', 'cleanliness issue', 'car issue'];
    const carIssueFlagged = cleanTags.some((tg) => issueTags.includes(tg.toLowerCase())) ? 1 : 0;

    const ins = db
      .prepare(
        `INSERT INTO trip_ratings
           (trip_request_id, rater_user_id, rater_name, driver_profile_id, vehicle_id, stars, tags_json, comment, car_issue_flagged)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        tripId,
        req.user!.id,
        req.user!.nickname,
        trip.driver_profile_id ?? null,
        trip.vehicle_id ?? null,
        starNum,
        JSON.stringify(cleanTags),
        comment ? String(comment).trim() : null,
        carIssueFlagged
      );

    if (starNum <= 2 || carIssueFlagged === 1) {
      notifyRole(db, 'FM', {
        triggerType: 'TRIP_RATING_FLAGGED',
        title: `Trip #${tripId} Feedback Alert (${starNum}/5)`,
        body: `Passenger ${req.user!.nickname} rated Trip #${tripId} ${starNum}/5${cleanTags.length ? ` [${cleanTags.join(', ')}]` : ''}${comment ? ` — ${comment}` : ''}`,
        relatedEntityType: 'TRIP_REQUEST',
        relatedEntityId: tripId,
      });
    }

    const created = db.prepare('SELECT * FROM trip_ratings WHERE id = ?').get(Number(ins.lastInsertRowid)) as Record<string, unknown>;
    recordAudit(db, req.user, 'TRIP_RATED', 'TRIP_RATING', Number(ins.lastInsertRowid), null, {
      trip_id: tripId,
      stars: starNum,
      tags: cleanTags,
      car_issue_flagged: carIssueFlagged === 1,
    });
    res.status(201).json({
      rating: {
        ...created,
        tags: cleanTags,
        car_issue_flagged: carIssueFlagged === 1,
      },
    });
  });

  app.get('/api/ratings/summary', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (_req: Request, res: Response) => {
    const db = getDb();
    const perDriver = db
      .prepare(
        `SELECT dp.id as driver_profile_id, dp.full_name as driver_name,
                COUNT(r.id) as rating_count,
                ROUND(AVG(r.stars), 1) as average_rating,
                SUM(CASE WHEN r.car_issue_flagged = 1 THEN 1 ELSE 0 END) as car_issues_flagged
         FROM driver_profiles dp
         LEFT JOIN trip_ratings r ON r.driver_profile_id = dp.id
         GROUP BY dp.id
         ORDER BY average_rating DESC, rating_count DESC`
      )
      .all();

    const recent = db
      .prepare(
        `SELECT r.*, dp.full_name as driver_name, v.registration_plate, v.make, v.model, tr.destination
         FROM trip_ratings r
         LEFT JOIN driver_profiles dp ON dp.id = r.driver_profile_id
         LEFT JOIN vehicles v ON v.id = r.vehicle_id
         LEFT JOIN trip_requests tr ON tr.id = r.trip_request_id
         ORDER BY r.id DESC
         LIMIT 25`
      )
      .all() as Array<Record<string, unknown>>;

    const parsedRecent = recent.map((row) => {
      let tags: string[] = [];
      try {
        tags = JSON.parse(String(row.tags_json || '[]'));
      } catch {}
      return { ...row, tags, car_issue_flagged: Number(row.car_issue_flagged || 0) === 1 };
    });

    res.set('Cache-Control', 'no-store');
    res.json({ per_driver: perDriver, recent: parsedRecent });
  });

  // Admin System Reset: Report Data Only, Operations & Reports, or Complete Clean Factory Reset
  app.post('/api/admin/system/reset-data', requireAuth, requireRoles(['ADM']), (req: Request, res: Response) => {
    const { mode, vehicle_odometers, confirmation_code } = req.body || {};
    if (confirmation_code !== 'RESET') {
      return res.status(400).json({ error: 'Please enter the exact confirmation code "RESET" to confirm this action.' });
    }

    const db = getDb();
    try {
      runInTransaction(db, () => {
        db.exec('DROP TRIGGER IF EXISTS prevent_approval_decision_delete;');
        db.exec('DROP TRIGGER IF EXISTS prevent_approval_decision_update;');
        db.exec('DROP TRIGGER IF EXISTS prevent_assignment_delete;');
        db.exec('DROP TRIGGER IF EXISTS prevent_audit_update;');
        db.exec('DROP TRIGGER IF EXISTS prevent_audit_delete;');

        const wipeOperationalAndReportTables = () => {
          db.prepare('DELETE FROM trip_events').run();
          db.prepare('DELETE FROM location_reports').run();
          db.prepare('DELETE FROM assignments').run();
          db.prepare('DELETE FROM booking_history').run();
          db.prepare('DELETE FROM approval_decisions').run();
          db.prepare('DELETE FROM bookings').run();
          db.prepare('DELETE FROM operational_fund_transactions').run();
          db.prepare('DELETE FROM operational_fund_topup_requests').run();
          db.prepare('UPDATE trip_stops SET parking_expense_id = NULL').run();
          db.prepare('DELETE FROM expense_decisions').run();
          db.prepare('DELETE FROM expenses').run();
          db.prepare('DELETE FROM trip_stops').run();
          db.prepare('DELETE FROM driver_pretrip_checks').run();
          db.prepare('DELETE FROM vehicle_etoll_transactions').run();
          db.prepare('DELETE FROM sos_incidents').run();
          db.prepare('DELETE FROM trip_ratings').run();
          db.prepare('DELETE FROM driver_standby_requests').run();
          db.prepare('DELETE FROM driver_home_change_requests').run();
          db.prepare('DELETE FROM fuel_records').run();
          db.prepare('DELETE FROM ev_charging_records').run();
          db.prepare('DELETE FROM maintenance_records').run();
          db.prepare('DELETE FROM shuttle_invoice_items').run();
          db.prepare('DELETE FROM shuttle_invoices').run();
          db.prepare('DELETE FROM shuttle_po_lines').run();
          db.prepare('DELETE FROM shuttle_purchase_orders').run();
          db.prepare('DELETE FROM shuttle_bus_location_reports').run();
          db.prepare('DELETE FROM shuttle_orders').run();
          db.prepare('DELETE FROM shuttle_schedule_runs').run();
          db.prepare('DELETE FROM shuttle_waves').run();
          db.prepare(
            "UPDATE shuttle_buses SET is_online = 0, last_lat = NULL, last_lon = NULL, last_accuracy_meters = NULL, last_gps_at = NULL, last_phone_state = NULL, replacement_plate = NULL, replacement_note = NULL, updated_at = datetime('now')"
          ).run();
          db.prepare('DELETE FROM negotiation_requests').run();
          db.prepare('DELETE FROM password_reset_requests').run();
          db.prepare('DELETE FROM trip_requests').run();
          db.prepare('DELETE FROM report_approvals').run();
          db.prepare('DELETE FROM notifications').run();
          db.prepare('UPDATE documents SET replaced_by_id = NULL').run();
          db.prepare('DELETE FROM documents').run();
          db.prepare('DELETE FROM audit_events').run();
        };

        const recreateImmutableTriggers = () => {
          db.exec(`
            CREATE TRIGGER IF NOT EXISTS prevent_approval_decision_update
            BEFORE UPDATE ON approval_decisions
            BEGIN
              SELECT RAISE(ABORT, 'Approval decisions are immutable and cannot be updated (REQ-06)');
            END;

            CREATE TRIGGER IF NOT EXISTS prevent_approval_decision_delete
            BEFORE DELETE ON approval_decisions
            BEGIN
              SELECT RAISE(ABORT, 'Approval decisions are immutable and cannot be deleted (REQ-06)');
            END;

            CREATE TRIGGER IF NOT EXISTS prevent_assignment_delete
            BEFORE DELETE ON assignments
            BEGIN
              SELECT RAISE(ABORT, 'Assignment records are append-only and cannot be deleted (ASN-04)');
            END;

            CREATE TRIGGER IF NOT EXISTS prevent_audit_update
            BEFORE UPDATE ON audit_events
            BEGIN
              SELECT RAISE(ABORT, 'Audit events are immutable and cannot be modified (AUD-02)');
            END;

            CREATE TRIGGER IF NOT EXISTS prevent_audit_delete
            BEFORE DELETE ON audit_events
            BEGIN
              SELECT RAISE(ABORT, 'Audit events are immutable and cannot be deleted (AUD-02)');
            END;
          `);
        };

        if (mode === 'REPORTS_ONLY') {
          wipeOperationalAndReportTables();

          // Keep vehicle plates, specs & current odometers intact; clear e-Toll balance & standby flags
          db.prepare(
            "UPDATE vehicles SET status = 'Available', standby_reason = NULL, etoll_balance = 0, updated_at = datetime('now') WHERE status != 'Retired'"
          ).run();

          // Restore driver Operational Funds balance to Rp 2,500,000 & active availability
          db.prepare(
            "UPDATE driver_profiles SET availability_status = 'Active', petty_cash_balance = 2500000, is_standby_blocked = 0, standby_purpose = NULL, standby_expense_limit = 0, standby_request_id = NULL, standby_started_at = NULL, standby_until = NULL"
          ).run();

          recreateImmutableTriggers();
          recordAudit(db, req.user, 'ADMIN_REPORT_DATA_RESET', 'SYSTEM', 0, null, {
            mode: 'REPORTS_ONLY',
          });
        } else if (mode === 'OPERATIONS_ONLY') {
          wipeOperationalAndReportTables();

          // Reset vehicles odometers, e-Toll balances, and status to Available
          const vehicles = db.prepare('SELECT id FROM vehicles').all() as Array<{ id: number }>;
          const updateVeh = db.prepare(
            "UPDATE vehicles SET current_odometer = ?, status = ?, battery_percent = 100, etoll_balance = 0, standby_reason = NULL, updated_at = datetime('now') WHERE id = ?"
          );
          for (const v of vehicles) {
            const newOdo =
              vehicle_odometers && typeof vehicle_odometers[v.id] === 'number'
                ? Math.max(0, Math.round(vehicle_odometers[v.id]))
                : 0;
            updateVeh.run(newOdo, 'Available', v.id);
          }

          // Reset driver availability, standby state, and Operational Funds balance to Rp 2,500,000
          db.prepare(
            "UPDATE driver_profiles SET availability_status = 'Active', petty_cash_balance = 2500000, is_standby_blocked = 0, standby_purpose = NULL, standby_expense_limit = 0, standby_request_id = NULL, standby_started_at = NULL, standby_until = NULL"
          ).run();

          recreateImmutableTriggers();
          recordAudit(db, req.user, 'ADMIN_OPERATIONS_RESET', 'SYSTEM', 0, null, {
            mode: 'OPERATIONS_ONLY',
            vehicles_reset: vehicles.length,
          });
        } else if (mode === 'FACTORY_RESET') {
          wipeOperationalAndReportTables();
          db.prepare('UPDATE vehicles SET default_driver_id = NULL').run();
          db.prepare('DELETE FROM vehicles').run();
          db.prepare('DELETE FROM driver_profiles').run();
          db.prepare('UPDATE shuttle_buses SET driver_user_id = NULL').run();
          db.prepare('UPDATE users SET shuttle_bus_id = NULL').run();
          db.prepare('DELETE FROM user_locations WHERE user_id != ?').run(req.user!.id);
          db.prepare('DELETE FROM push_subscriptions WHERE user_id != ?').run(req.user!.id);
          db.prepare('DELETE FROM sessions WHERE user_id != ?').run(req.user!.id);
          db.prepare('UPDATE users SET approved_by = NULL').run();
          db.prepare("DELETE FROM users WHERE role != 'ADM'").run();
          ensureDriverGroup(db);
          db.prepare(
            "INSERT OR REPLACE INTO system_settings (key, value, updated_at) VALUES ('demo_seed_suppressed', '1', datetime('now'))"
          ).run();

          recreateImmutableTriggers();
          recordAudit(db, req.user, 'ADMIN_FACTORY_RESET', 'SYSTEM', 0, null, {
            mode: 'FACTORY_RESET',
          });
        } else {
          recreateImmutableTriggers();
          throw new Error('Invalid reset mode specified. Supported modes: REPORTS_ONLY, OPERATIONS_ONLY, FACTORY_RESET');
        }
      });

      res.json({
        success: true,
        mode,
        message:
          mode === 'FACTORY_RESET'
            ? 'Complete factory reset successful. All operational data, report data, audit logs, and test records have been wiped cleanly.'
            : mode === 'REPORTS_ONLY'
            ? 'All report data, analytics, receipts, expenses, weekly/monthly report approvals, and audit logs have been reset to zero. Vehicles, odometers, drivers, and users remain intact.'
            : 'Operational test data and report data wiped successfully. Vehicles and drivers remain intact with updated starting odometers.',
      });
    } catch (err: any) {
      console.error('System reset failed:', err);
      res.status(500).json({ error: err.message || 'System reset failed' });
    }
  });

  // ── Digital Summary Report Approvals (Weekly on Friday & End of Month for FM & HWS) ──
  const computeIsoWeekKey = (d: Date): { key: string; monday: Date; friday: Date } => {
    const utc = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
    const day = utc.getUTCDay() || 7; // Mon=1..Sun=7
    const monday = new Date(utc);
    monday.setUTCDate(utc.getUTCDate() - (day - 1));
    const friday = new Date(monday);
    friday.setUTCDate(monday.getUTCDate() + 4);
    const thursday = new Date(monday);
    thursday.setUTCDate(monday.getUTCDate() + 3);
    const yearStart = new Date(Date.UTC(thursday.getUTCFullYear(), 0, 1));
    const weekNo = Math.ceil(((thursday.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
    const key = `${thursday.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
    return { key, monday, friday };
  };

  const fmtIsoDate = (d: Date): string =>
    `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;

  const fmtShortDate = (d: Date): string =>
    d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });

  const buildPeriodSummarySnapshot = (db: AppDatabase, startIso: string, endIso: string) => {
    const startTs = `${startIso} 00:00:00`;
    const endTs = `${endIso} 23:59:59`;
    const tripStats = db
      .prepare(
        `SELECT COUNT(*) as total_trips,
                SUM(CASE WHEN status = 'COMPLETED' THEN 1 ELSE 0 END) as completed_trips,
                COALESCE(SUM(CASE WHEN status = 'COMPLETED' THEN COALESCE(distance_km, 0) ELSE 0 END), 0) as total_distance_km
         FROM trip_requests
         WHERE COALESCE(actual_end_time, start_time, created_at) BETWEEN ? AND ?`
      )
      .get(startTs, endTs) as { total_trips: number; completed_trips: number; total_distance_km: number };

    const fuelStats = db
      .prepare(
        `SELECT COALESCE(SUM(cost), 0) as total_fuel_cost, COALESCE(SUM(litres), 0) as total_litres
         FROM fuel_records
         WHERE COALESCE(date_time, created_at) BETWEEN ? AND ?`
      )
      .get(startTs, endTs) as { total_fuel_cost: number; total_litres: number };

    const evStats = db
      .prepare(
        `SELECT COALESCE(SUM(cost), 0) as total_ev_cost, COALESCE(SUM(kwh_added), 0) as total_kwh
         FROM ev_charging_records
         WHERE COALESCE(date_time, created_at) BETWEEN ? AND ?`
      )
      .get(startTs, endTs) as { total_ev_cost: number; total_kwh: number };

    const expStats = db
      .prepare(
        `SELECT COALESCE(SUM(amount), 0) as total_expense_cost
         FROM expenses
         WHERE COALESCE(date_time, created_at) BETWEEN ? AND ?`
      )
      .get(startTs, endTs) as { total_expense_cost: number };

    const activeVehicles = Number(
      (db.prepare("SELECT COUNT(*) as c FROM vehicles WHERE status != 'Retired'").get() as { c: number })?.c || 0
    );
    const activeDrivers = Number(
      (db.prepare('SELECT COUNT(*) as c FROM driver_profiles').get() as { c: number })?.c || 0
    );

    const fuelCost = Math.round(Number(fuelStats?.total_fuel_cost || 0));
    const evCost = Math.round(Number(evStats?.total_ev_cost || 0));
    const expenseCost = Math.round(Number(expStats?.total_expense_cost || 0));

    return {
      total_trips: Number(tripStats?.total_trips || 0),
      completed_trips: Number(tripStats?.completed_trips || 0),
      total_distance_km: Number(Number(tripStats?.total_distance_km || 0).toFixed(1)),
      total_litres: Number(Number(fuelStats?.total_litres || 0).toFixed(1)),
      total_kwh: Number(Number(evStats?.total_kwh || 0).toFixed(1)),
      total_fuel_cost: fuelCost,
      total_ev_cost: evCost,
      total_expense_cost: expenseCost,
      total_operational_cost_idr: fuelCost + evCost + expenseCost,
      active_vehicles: activeVehicles,
      active_drivers: activeDrivers,
    };
  };

  const ensurePeriodicReportApprovals = (db: AppDatabase, refDate: Date) => {
    const { key: weekKey, monday, friday } = computeIsoWeekKey(refDate);
    const weekStart = fmtIsoDate(monday);
    const weekEnd = fmtIsoDate(friday);
    const weekLabel = `Weekly Summary (${fmtShortDate(monday)} – ${fmtShortDate(friday)})`;
    const weekSummary = JSON.stringify(buildPeriodSummarySnapshot(db, weekStart, weekEnd));

    const existingWeek = db.prepare('SELECT id, overall_status FROM report_approvals WHERE period_key = ?').get(weekKey) as
      | { id: number; overall_status: string }
      | undefined;
    if (!existingWeek) {
      db.prepare(
        `INSERT INTO report_approvals (period_type, period_key, period_label, period_start, period_end, summary_json)
         VALUES ('WEEKLY', ?, ?, ?, ?, ?)`
      ).run(weekKey, weekLabel, weekStart, weekEnd, weekSummary);
    } else if (existingWeek.overall_status === 'PENDING') {
      db.prepare("UPDATE report_approvals SET summary_json = ?, updated_at = datetime('now') WHERE id = ?").run(
        weekSummary,
        existingWeek.id
      );
    }

    const monthStartObj = new Date(Date.UTC(refDate.getFullYear(), refDate.getMonth(), 1));
    const monthEndObj = new Date(Date.UTC(refDate.getFullYear(), refDate.getMonth() + 1, 0));
    const monthKey = `${refDate.getFullYear()}-${String(refDate.getMonth() + 1).padStart(2, '0')}`;
    const monthStart = fmtIsoDate(monthStartObj);
    const monthEnd = fmtIsoDate(monthEndObj);
    const monthName = monthStartObj.toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    const monthLabel = `Monthly Summary (${monthName})`;
    const monthSummary = JSON.stringify(buildPeriodSummarySnapshot(db, monthStart, monthEnd));

    const existingMonth = db.prepare('SELECT id, overall_status FROM report_approvals WHERE period_key = ?').get(monthKey) as
      | { id: number; overall_status: string }
      | undefined;
    if (!existingMonth) {
      db.prepare(
        `INSERT INTO report_approvals (period_type, period_key, period_label, period_start, period_end, summary_json)
         VALUES ('MONTHLY', ?, ?, ?, ?, ?)`
      ).run(monthKey, monthLabel, monthStart, monthEnd, monthSummary);
    } else if (existingMonth.overall_status === 'PENDING') {
      db.prepare("UPDATE report_approvals SET summary_json = ?, updated_at = datetime('now') WHERE id = ?").run(
        monthSummary,
        existingMonth.id
      );
    }

    return { weekKey, monthKey, weekEnd, monthEnd };
  };

  app.get('/api/reports/approvals', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const simRaw = typeof req.query.simulate_date === 'string' ? req.query.simulate_date.trim() : '';
    const refDate = /^\d{4}-\d{2}-\d{2}$/.test(simRaw) ? new Date(`${simRaw}T12:00:00Z`) : new Date();
    const { weekKey, monthKey, weekEnd, monthEnd } = ensurePeriodicReportApprovals(db, refDate);

    const rows = db
      .prepare('SELECT * FROM report_approvals ORDER BY period_end DESC, period_type DESC LIMIT 24')
      .all() as any[];

    const approvals = rows.map((r) => {
      let summary: Record<string, unknown> = {};
      try {
        summary = JSON.parse(r.summary_json || '{}');
      } catch {
        summary = {};
      }
      return { ...r, summary };
    });

    const dayOfWeek = refDate.getUTCDay(); // 5 = Friday
    const isFriday = dayOfWeek === 5;
    const isEndOfWeekWindow = dayOfWeek === 5 || dayOfWeek === 6 || dayOfWeek === 0;
    const lastDayOfMonth = new Date(Date.UTC(refDate.getUTCFullYear(), refDate.getUTCMonth() + 1, 0)).getUTCDate();
    const isEndOfMonth = refDate.getUTCDate() >= lastDayOfMonth - 1;
    const todayIso = fmtIsoDate(refDate);

    let pendingPopup: any = null;
    if (user.role === 'FM' || user.role === 'HWS') {
      const roleStatusKey = user.role === 'FM' ? 'fm_status' : 'hws_status';
      const pendingForRole = approvals.filter((a) => a[roleStatusKey] === 'PENDING');

      // Priority 1: Monthly summary on End of Month (last 2 days of month)
      if (isEndOfMonth) {
        pendingPopup = pendingForRole.find((a) => a.period_key === monthKey) || null;
      }
      // Priority 2: Weekly summary on Friday (or weekend if Friday wasn't signed yet)
      if (!pendingPopup && isEndOfWeekWindow) {
        pendingPopup = pendingForRole.find((a) => a.period_key === weekKey) || null;
      }
      // Priority 3: Any overdue report whose period_end already passed
      if (!pendingPopup) {
        pendingPopup = pendingForRole.find((a) => String(a.period_end) < todayIso) || null;
      }
    }

    res.json({
      approvals,
      pendingPopup,
      scheduleInfo: {
        referenceDate: todayIso,
        isFriday,
        isEndOfMonth,
        currentWeekEnd: weekEnd,
        currentMonthEnd: monthEnd,
      },
    });
  });

  app.post('/api/reports/approvals/:id/decision', requireAuth, requireRoles(['FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const reportId = Number(req.params.id);
    if (!Number.isInteger(reportId) || reportId <= 0) {
      res.status(400).json({ error: 'Invalid report approval ID' });
      return;
    }

    const decision = String(req.body?.decision || '').toUpperCase();
    const notes = String(req.body?.notes || '').trim();
    if (decision !== 'APPROVED' && decision !== 'REJECTED') {
      res.status(400).json({ error: 'decision must be APPROVED or REJECTED' });
      return;
    }

    const existing = db.prepare('SELECT * FROM report_approvals WHERE id = ?').get(reportId) as any;
    if (!existing) {
      res.status(404).json({ error: 'Summary report approval record not found' });
      return;
    }

    const existingRoleStatus = user.role === 'FM'
      ? String(existing.fm_status || '').toUpperCase()
      : String(existing.hws_status || '').toUpperCase();
    if (existingRoleStatus === 'APPROVED' || String(existing.overall_status || '').toUpperCase() === 'APPROVED') {
      res.status(409).json({
        error: 'Report has already been approved and locked for your role. Re-approval or rejection is not allowed.',
      });
      return;
    }

    const nowIso = new Date().toISOString();
    const rawSig = `${reportId}|${existing.period_key}|${user.role}|${user.id}|${decision}|${nowIso}`;
    const signatureHash = `GF-DIGI-${crypto.createHash('sha256').update(rawSig).digest('hex').slice(0, 12).toUpperCase()}`;

    const nextFmStatus = user.role === 'FM' ? decision : existing.fm_status;
    const nextHwsStatus = user.role === 'HWS' ? decision : existing.hws_status;
    let nextOverall = 'PENDING';
    if (nextFmStatus === 'REJECTED' || nextHwsStatus === 'REJECTED') {
      nextOverall = 'REJECTED';
    } else if (nextFmStatus === 'APPROVED' && nextHwsStatus === 'APPROVED') {
      nextOverall = 'APPROVED';
    } else if (nextFmStatus === 'APPROVED' || nextHwsStatus === 'APPROVED') {
      nextOverall = 'PARTIALLY_APPROVED';
    }

    if (user.role === 'FM') {
      db.prepare(
        `UPDATE report_approvals
         SET fm_status = ?, fm_user_id = ?, fm_approved_by_name = ?, fm_approved_at = ?, fm_notes = ?, fm_signature_hash = ?,
             overall_status = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(decision, user.id, user.nickname, nowIso, notes || null, signatureHash, nextOverall, reportId);
    } else {
      db.prepare(
        `UPDATE report_approvals
         SET hws_status = ?, hws_user_id = ?, hws_approved_by_name = ?, hws_approved_at = ?, hws_notes = ?, hws_signature_hash = ?,
             overall_status = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(decision, user.id, user.nickname, nowIso, notes || null, signatureHash, nextOverall, reportId);
    }

    recordAudit(
      db,
      user,
      'REPORT_APPROVAL_DECISION',
      'REPORT_APPROVAL',
      reportId,
      {
        fm_status: existing.fm_status,
        hws_status: existing.hws_status,
        overall_status: existing.overall_status,
      },
      {
        fm_status: nextFmStatus,
        hws_status: nextHwsStatus,
        overall_status: nextOverall,
        signatureHash,
        notes,
      }
    );

    const roleLabel = user.role === 'FM' ? 'Fleet Manager' : 'Head of WS';
    const counterpartRole = user.role === 'FM' ? 'HWS' : 'FM';
    notifyRole(db, counterpartRole, {
      triggerType: 'REPORT_APPROVAL',
      title: `Digital Report ${decision}: ${existing.period_label}`,
      body: `${roleLabel} (${user.nickname}) ${decision.toLowerCase()} the ${existing.period_type.toLowerCase()} summary report (${signatureHash}).`,
      relatedEntityType: 'REPORT_APPROVAL',
      relatedEntityId: reportId,
    });
    notifyAdmins(db, {
      triggerType: 'REPORT_APPROVAL',
      title: `Report ${decision} by ${roleLabel}`,
      body: `${existing.period_label} is now ${nextOverall} (Digital Stamp: ${signatureHash}).`,
      relatedEntityType: 'REPORT_APPROVAL',
      relatedEntityId: reportId,
    });
    liveEvents.broadcast({
      type: 'report_approval',
      data: { reportId, overall_status: nextOverall, period_key: existing.period_key },
    });

    const updated = db.prepare('SELECT * FROM report_approvals WHERE id = ?').get(reportId) as any;
    let summary: Record<string, unknown> = {};
    try {
      summary = JSON.parse(updated.summary_json || '{}');
    } catch {
      summary = {};
    }

    res.json({
      approval: { ...updated, summary },
      signatureHash,
      overall_status: nextOverall,
    });
  });

  // Comprehensive 1-Page Executive Report Generator (Concise Summary, IDR Ledger, Digital Signatures)
  app.get('/api/reports/executive-pdf', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (_req: Request, res: Response) => {
    const db = getDb();
    const completedTrips = db
      .prepare(
        `SELECT tr.*,
                v.registration_plate,
                v.make,
                v.model,
                v.energy_type,
                COALESCE(dp.full_name, pref_dp.full_name, 'Standby Driver') as driver_name,
                COALESCE(dp.licence_number, pref_dp.licence_number, '—') as driver_licence_number,
                u.nickname as requester_nickname,
                dept.name as requester_department
         FROM trip_requests tr
         JOIN vehicles v ON v.id = tr.vehicle_id
         LEFT JOIN assignments a ON a.trip_request_id = tr.id AND a.is_current = 1
         LEFT JOIN driver_profiles dp ON dp.id = a.driver_profile_id
         LEFT JOIN driver_profiles pref_dp ON pref_dp.id = tr.preferred_driver_id
         LEFT JOIN users u ON u.id = tr.requester_id
         LEFT JOIN departments dept ON dept.id = tr.department_id
         WHERE tr.status = 'COMPLETED'
         ORDER BY tr.id DESC`
      )
      .all() as any[];

    const vehicles = db.prepare("SELECT * FROM vehicles WHERE status != 'Retired' ORDER BY id ASC").all() as any[];

    let totalDurationMinutes = 0;
    completedTrips.forEach((t) => {
      const s = new Date(t.actual_start_time || t.start_time || '').getTime();
      const e = new Date(t.actual_end_time || t.end_time || '').getTime();
      const durationMin = Number.isFinite(s) && Number.isFinite(e) ? Math.max(1, Math.round((e - s) / 60000)) : 1;
      totalDurationMinutes += durationMin;
    });

    const totalHours = Math.floor(totalDurationMinutes / 60);
    const totalMins = totalDurationMinutes % 60;
    const totalKm = completedTrips.reduce((acc, t) => acc + (t.distance_km || 0), 0);

    const fuelAgg = db.prepare('SELECT COALESCE(SUM(cost), 0) as s, COALESCE(SUM(litres), 0) as l FROM fuel_records').get() as { s: number; l: number };
    const evAgg = db.prepare('SELECT COALESCE(SUM(cost), 0) as s, COALESCE(SUM(kwh_added), 0) as k FROM ev_charging_records').get() as { s: number; k: number };
    const tollAgg = db.prepare("SELECT COALESCE(SUM(amount), 0) as s FROM expenses WHERE category = 'Toll'").get() as { s: number };
    const parkingAgg = db.prepare("SELECT COALESCE(SUM(amount), 0) as s FROM expenses WHERE category = 'Parking'").get() as { s: number };
    const maintAgg = db.prepare('SELECT COALESCE(SUM(cost), 0) as s FROM maintenance_records').get() as { s: number };
    const totalCostIdr = fuelAgg.s + evAgg.s + tollAgg.s + parkingAgg.s + maintAgg.s;

    const formatIdr = (num: number) => `Rp ${Number(num || 0).toLocaleString('id-ID')}`;
    const generatedDateStr = new Date().toLocaleDateString('id-ID', { dateStyle: 'full' });
    const auditTimestamp = new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC';

    // Per-vehicle compact summary
    const vehicleRowsHtml = vehicles.map((v) => {
      const vTrips = completedTrips.filter((t) => t.vehicle_id === v.id);
      const vKm = vTrips.reduce((acc, t) => acc + (t.distance_km || 0), 0);
      const startOdo = Math.max(0, (v.current_odometer || 0) - vKm);
      const isEv = v.energy_type === 'Electric';
      const energyAgg = isEv
        ? db.prepare('SELECT COALESCE(SUM(kwh_added), 0) as q, COALESCE(SUM(cost), 0) as c FROM ev_charging_records WHERE vehicle_id = ?').get(v.id) as { q: number; c: number }
        : db.prepare('SELECT COALESCE(SUM(litres), 0) as q, COALESCE(SUM(cost), 0) as c FROM fuel_records WHERE vehicle_id = ?').get(v.id) as { q: number; c: number };

      return `
        <tr>
          <td><strong>${v.registration_plate}</strong></td>
          <td>${v.make} ${v.model}</td>
          <td><span class="badge ${isEv ? 'badge-ev' : 'badge-gas'}">${v.energy_type}</span></td>
          <td class="mono right">${startOdo.toLocaleString('id-ID')} km</td>
          <td class="mono right">${Number(v.current_odometer || 0).toLocaleString('id-ID')} km</td>
          <td class="mono right font-bold text-blue">${vKm.toLocaleString('id-ID')} km</td>
          <td class="center font-bold">${vTrips.length}</td>
          <td class="mono right">${energyAgg.q > 0 ? `${energyAgg.q.toFixed(1)} ${isEv ? 'kWh' : 'L'}` : '0'}</td>
          <td class="mono right font-bold">${formatIdr(energyAgg.c)}</td>
        </tr>
      `;
    }).join('');

    const htmlContent = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>GalaxyFleet Executive Management Report</title>
  <style>
    @page { size: A4 portrait; margin: 8mm 10mm; }
    * { box-sizing: border-box; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      color: #0f172a;
      background: #f8fafc;
      margin: 0;
      padding: 12px;
      font-size: 11px;
      line-height: 1.35;
    }
    .report-wrap {
      max-width: 820px;
      margin: 0 auto;
      background: #ffffff;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      padding: 18px 22px;
      box-shadow: 0 4px 16px rgba(0,0,0,0.05);
      page-break-inside: avoid;
    }
    .header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      border-bottom: 2px solid #0072de;
      padding-bottom: 12px;
      margin-bottom: 14px;
    }
    .brand-title { font-size: 19px; font-weight: 800; color: #0072de; margin: 0; letter-spacing: -0.3px; }
    .brand-subtitle { font-size: 11px; color: #64748b; margin-top: 2px; font-weight: 500; }
    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 10px;
      margin-bottom: 14px;
    }
    .kpi-card {
      background: #f8fafc;
      border: 1.5px solid #e2e8f0;
      border-radius: 8px;
      padding: 8px 10px;
    }
    .kpi-label { font-size: 9.5px; font-weight: 800; color: #64748b; text-transform: uppercase; letter-spacing: 0.04em; }
    .kpi-val { font-size: 17px; font-weight: 800; color: #0f172a; margin-top: 2px; }
    .section-title {
      font-size: 12px;
      font-weight: 800;
      color: #0f172a;
      border-left: 3.5px solid #0072de;
      padding-left: 8px;
      margin: 12px 0 6px 0;
      text-transform: uppercase;
      letter-spacing: 0.03em;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 10.5px;
      margin-bottom: 10px;
    }
    th, td {
      padding: 4px 6px;
      border: 1px solid #e2e8f0;
      vertical-align: middle;
    }
    th {
      background: #f1f5f9;
      font-weight: 800;
      color: #334155;
      text-transform: uppercase;
      font-size: 9.5px;
      letter-spacing: 0.02em;
    }
    tr:nth-child(even) td { background: #fafafa; }
    .right { text-align: right; }
    .center { text-align: center; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; }
    .font-bold { font-weight: 700; }
    .text-blue { color: #0072de; }
    .text-green { color: #059669; }
    .badge {
      display: inline-block;
      padding: 1px 6px;
      border-radius: 9999px;
      font-size: 9.5px;
      font-weight: 800;
    }
    .badge-ev { background: #ecfdf5; color: #059669; }
    .badge-gas { background: #e0edff; color: #0072de; }
    .sign-grid {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 10px;
      margin-top: 12px;
      padding-top: 10px;
      border-top: 1px dashed #cbd5e1;
    }
    .sign-box {
      border: 1.5px solid #dbeafe;
      border-radius: 8px;
      padding: 10px;
      text-align: center;
      background: #f8fafc;
    }
    .sign-role {
      font-size: 11.5px;
      font-weight: 800;
      color: #0f172a;
      margin-top: 2px;
    }
    .sign-badge {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      background: #ecfdf5;
      border: 1.5px solid #10b981;
      color: #065f46;
      font-weight: 800;
      font-size: 10.5px;
      padding: 4px 10px;
      border-radius: 6px;
      margin: 8px 0 4px 0;
      letter-spacing: 0.04em;
    }
    .sign-meta {
      font-size: 9px;
      color: #64748b;
      font-family: ui-monospace, SFMono-Regular, monospace;
    }
    .no-print {
      margin-bottom: 12px;
      display: flex;
      justify-content: flex-end;
      gap: 8px;
    }
    .btn {
      padding: 8px 14px;
      border-radius: 6px;
      font-size: 12px;
      font-weight: 700;
      cursor: pointer;
      border: none;
    }
    .btn-blue { background: #0072de; color: #fff; }
    .btn-secondary { background: #e2e8f0; color: #0f172a; }
    @media print {
      body { background: #fff; padding: 0; }
      .report-wrap { border: none; box-shadow: none; padding: 0; }
      .no-print { display: none !important; }
      tr { page-break-inside: avoid; }
    }
  </style>
</head>
<body>
  <div class="no-print gf-report-toolbar">
    <button type="button" id="gf-report-print" data-gf-action="print" class="btn btn-blue">Print / Save as 1-Page PDF</button>
    <button type="button" id="gf-report-close" data-gf-action="close" class="btn btn-secondary">Close</button>
  </div>
  <div class="report-wrap">
    <div class="header">
      <div>
        <h1 class="brand-title">GALAXYFLEET EXECUTIVE MANAGEMENT REPORT</h1>
        <div class="brand-subtitle">Official Fleet Operations & Financial Summary • Currency: Indonesian Rupiah (IDR)</div>
      </div>
      <div style="text-align:right;">
        <div style="font-size:11px;font-weight:700;color:#0f172a;">Generated: ${generatedDateStr}</div>
        <div style="font-size:9.5px;color:#0072de;font-weight:800;letter-spacing:0.04em;">DIGITALLY CERTIFIED • STRICTLY CONFIDENTIAL</div>
      </div>
    </div>

    <!-- 1. Executive KPI Summary -->
    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-label">Completed Trips</div>
        <div class="kpi-val text-blue">${completedTrips.length} Trips</div>
        <div style="font-size:9.5px;color:#64748b;margin-top:2px;">Across ${vehicles.length} Operational Vehicles</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Cumulative Driving Time</div>
        <div class="kpi-val text-green">${totalHours}h ${totalMins}m</div>
        <div style="font-size:9.5px;color:#64748b;margin-top:2px;">Total Driver Road Time</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Total Distance Traveled</div>
        <div class="kpi-val mono">${totalKm.toLocaleString('id-ID')} km</div>
        <div style="font-size:9.5px;color:#64748b;margin-top:2px;">Verified Fleet Kilometers</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Total Operational Expenditure</div>
        <div class="kpi-val mono text-blue" style="font-size:15px;">${formatIdr(totalCostIdr)}</div>
        <div style="font-size:9.5px;color:#64748b;margin-top:2px;">Fuel, EV, Toll, Parking & Maint</div>
      </div>
    </div>

    <!-- 2. Vehicle Fleet & Energy Audit Summary -->
    <div class="section-title">1. Vehicle Fleet & Energy Audit Summary</div>
    <table>
      <thead>
        <tr>
          <th>Plate</th>
          <th>Make & Model</th>
          <th>Energy</th>
          <th class="right">Baseline Odo</th>
          <th class="right">Current Odo</th>
          <th class="right">Traveled</th>
          <th class="center">Trips</th>
          <th class="right">Fuel / Energy</th>
          <th class="right">Cost (IDR)</th>
        </tr>
      </thead>
      <tbody>
        ${vehicleRowsHtml || '<tr><td colspan="9" class="center">No vehicles registered yet.</td></tr>'}
      </tbody>
    </table>

    <!-- 3. Comprehensive Energy & Operating Expense Ledger in IDR -->
    <div class="section-title">2. Comprehensive Energy & Expense Ledger (IDR)</div>
    <table>
      <thead>
        <tr>
          <th>Expense Category</th>
          <th>Quantity / Usage</th>
          <th>Description</th>
          <th class="right">Total Cost (IDR)</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td><strong>Gasoline Fuel</strong></td>
          <td class="mono">${fuelAgg.l.toFixed(1)} Litres</td>
          <td>Gasoline Fleet Refueling</td>
          <td class="mono right font-bold">${formatIdr(fuelAgg.s)}</td>
        </tr>
        <tr>
          <td><strong>Electric Charging (EV)</strong></td>
          <td class="mono">${evAgg.k.toFixed(1)} kWh</td>
          <td>EV Charging Stations & Fast Chargers</td>
          <td class="mono right font-bold">${formatIdr(evAgg.s)}</td>
        </tr>
        <tr>
          <td><strong>Tollway Operational Fees</strong></td>
          <td>Receipt Verified</td>
          <td>Highway E-Toll Card Reimbursements</td>
          <td class="mono right font-bold">${formatIdr(tollAgg.s)}</td>
        </tr>
        <tr>
          <td><strong>Parking Facility Fees</strong></td>
          <td>Receipt Verified</td>
          <td>Official Operational Parking Fees</td>
          <td class="mono right font-bold">${formatIdr(parkingAgg.s)}</td>
        </tr>
        <tr>
          <td><strong>Scheduled Maintenance & Service</strong></td>
          <td>Periodic Inspections</td>
          <td>Workshop Services & Repairs</td>
          <td class="mono right font-bold">${formatIdr(maintAgg.s)}</td>
        </tr>
        <tr style="background:#f1f5f9;font-weight:800;">
          <td colspan="3">GRAND TOTAL OPERATIONAL EXPENDITURE</td>
          <td class="mono right text-blue" style="font-size:12.5px;">${formatIdr(totalCostIdr)}</td>
        </tr>
      </tbody>
    </table>

    <!-- 4. Digital Sign-off Certification (APPROVED BY SYSTEM) -->
    <div class="sign-grid">
      <div class="sign-box">
        <div style="font-size:9.5px;color:#64748b;text-transform:uppercase;font-weight:800;">Prepared & Dispatched By</div>
        <div class="sign-role">Fleet Operation PIC</div>
        <div class="sign-badge">✓ APPROVED BY SYSTEM</div>
        <div class="sign-meta">Digital Audit: SYS-PIC-CERTIFIED<br/>Timestamp: ${auditTimestamp}</div>
      </div>
      <div class="sign-box">
        <div style="font-size:9.5px;color:#64748b;text-transform:uppercase;font-weight:800;">Reviewed & Authorized By</div>
        <div class="sign-role">Head Of WS Part</div>
        <div class="sign-badge">✓ APPROVED BY SYSTEM</div>
        <div class="sign-meta">Digital Audit: SYS-HWS-CERTIFIED<br/>Timestamp: ${auditTimestamp}</div>
      </div>
      <div class="sign-box">
        <div style="font-size:9.5px;color:#64748b;text-transform:uppercase;font-weight:800;">Final Executive Sign-Off</div>
        <div class="sign-role">Executive General Manager</div>
        <div class="sign-badge">✓ APPROVED BY SYSTEM</div>
        <div class="sign-meta">Digital Audit: SYS-EGM-CERTIFIED<br/>Timestamp: ${auditTimestamp}</div>
      </div>
    </div>
  </div>
${REPORT_PAGE_TOOLBAR_SCRIPT}
</body>
</html>
    `;

    const fmt = String(_req.query.format || '').trim().toLowerCase();
    res.setHeader('Cache-Control', 'no-store');
    if (fmt === 'html' || (fmt !== 'pdf' && _req.headers.accept?.includes('text/html'))) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.send(htmlContent);
    }

    const idr = (v: unknown) => `Rp ${Math.round(Number(v || 0)).toLocaleString('id-ID')}`;
    const pdfBuffer = buildSimplePdf(
      [
        { text: 'GALAXYFLEET EXECUTIVE MANAGEMENT REPORT', size: 16, bold: true, color: [0, 0.447, 0.871] },
        { text: `Executive Briefing - One-Page Certified Audit | Currency: Indonesian Rupiah (IDR) | Generated ${auditTimestamp}`, size: 9 },
        { text: '1. OPERATIONAL & FINANCIAL KPI OVERVIEW', size: 11, bold: true, gapBefore: 14 },
        { text: `- Total Operational Vehicles: ${vehicles.length} cars | Completed Trips: ${completedTrips.length} trips`, gapBefore: 4 },
        { text: `- Total Cumulative Trip Duration: ${totalHours} Hours ${totalMins} Minutes` },
        { text: `- Total Distance Traveled: ${totalKm} km` },
        { text: `- Total Operational Expenditure: ${idr(totalCostIdr)}` },
        { text: '2. ENERGY & EXPENSE BREAKDOWN IN IDR', size: 11, bold: true, gapBefore: 14 },
        { text: `- Gasoline Fuel: ${Number(fuelAgg.l || 0).toFixed(1)} Litres | Cost: ${idr(fuelAgg.s)}`, gapBefore: 4 },
        { text: `- Electric EV: ${Number(evAgg.k || 0).toFixed(1)} kWh | Cost: ${idr(evAgg.s)}` },
        { text: `- Highway Tollway Operational Fees: ${idr(tollAgg.s)}` },
        { text: `- Parking Facility Fees: ${idr(parkingAgg.s)}` },
        ...(completedTrips.length === 0 && vehicles.length === 0
          ? [{ text: 'No operational data recorded yet for this period (empty report).', gapBefore: 8, color: [0.4, 0.45, 0.55] as [number, number, number] }]
          : []),
        { text: '3. DIGITAL SYSTEM AUDIT APPROVALS - NO MANUAL SIGNING', size: 11, bold: true, gapBefore: 14 },
        { text: '- Fleet Operation PIC: [APPROVED BY SYSTEM - Digitally Certified]', gapBefore: 4 },
        { text: '- Head Of WS Part: [APPROVED BY SYSTEM - Digitally Certified]' },
        { text: '- Executive General Manager: [APPROVED BY SYSTEM - Digitally Certified]' },
        { text: 'STRICTLY CONFIDENTIAL - AUTHORIZED EXECUTIVE ACCESS ONLY', size: 9, bold: true, gapBefore: 24 },
      ],
      'GalaxyFleet Executive Management Report'
    );

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="fleet_executive_report_idr.pdf"');
    res.send(pdfBuffer);
  });

  // 1-Page Printable A4 Reimburse / Receipt Struk Summary (Parking & Tolls + All Categories, per Category / per Driver / per Trip)
  app.get('/api/reports/receipts-pdf', requireAuth, requireRoles(['ADM', 'FM', 'HWS', 'DRV']), (req: Request, res: Response) => {
    const db = getDb();
    const user = req.user!;
    const isPrivileged = isPrivilegedRole(user);

    const categoryParam = String(req.query.category || 'PARKING_TOLL').trim();
    const driverIdParam = String(req.query.driver_id || 'ALL').trim();
    const tripIdParam = String(req.query.trip_id || 'ALL').trim();
    const vehicleIdParam = String(req.query.vehicle_id || 'ALL').trim();
    const monthParam = String(req.query.month || 'ALL').trim();
    const statusParam = String(req.query.status || 'ALL').trim().toUpperCase();
    const formatParam = String(req.query.format || 'html').trim().toLowerCase();

    const mapCat = (raw: string): string => {
      const c = String(raw || '').trim().toLowerCase();
      if (c === 'parking') return 'Parking';
      if (c === 'toll') return 'Toll';
      if (c === 'gas' || c === 'gasoline') return 'Gas';
      if (c === 'charging' || c === 'ev charging') return 'Charging';
      if (c === 'maintenance' || c === 'service') return 'Maintenance';
      return 'Car Care';
    };

    const catOrder: Record<string, number> = {
      Parking: 1,
      Toll: 2,
      Gas: 3,
      Charging: 4,
      'Car Care': 5,
      Maintenance: 6,
    };

    const catLabelId: Record<string, string> = {
      Parking: 'Parkir',
      Toll: 'Tol',
      Gas: 'Bensin',
      Charging: 'Charge EV',
      'Car Care': 'Perawatan Mobil',
      Maintenance: 'Service / Maintenance',
    };

    const rawRows = (
      isPrivileged
        ? db
            .prepare(
              `SELECT e.*, v.registration_plate, v.make, v.model, v.energy_type,
                      u.nickname as submitted_by_name,
                      dp.id as resolved_driver_id,
                      COALESCE(dp.full_name, u.nickname) as driver_name,
                      COALESCE(dp.petty_cash_balance, 2500000) as driver_operational_funds_balance,
                      tr.purpose as trip_purpose, tr.origin as trip_origin, tr.destination as trip_destination,
                      tr.start_time as trip_start_time, tr.commute_type as trip_commute_type
               FROM expenses e
               JOIN vehicles v ON v.id = e.vehicle_id
               JOIN users u ON u.id = e.submitted_by
               LEFT JOIN driver_profiles dp ON dp.id = COALESCE(e.driver_profile_id, (SELECT id FROM driver_profiles WHERE user_id = e.submitted_by LIMIT 1))
               LEFT JOIN trip_requests tr ON tr.id = e.trip_request_id
               ORDER BY e.date_time DESC, e.id DESC`
            )
            .all()
        : db
            .prepare(
              `SELECT e.*, v.registration_plate, v.make, v.model, v.energy_type,
                      u.nickname as submitted_by_name,
                      dp.id as resolved_driver_id,
                      COALESCE(dp.full_name, u.nickname) as driver_name,
                      COALESCE(dp.petty_cash_balance, 2500000) as driver_operational_funds_balance,
                      tr.purpose as trip_purpose, tr.origin as trip_origin, tr.destination as trip_destination,
                      tr.start_time as trip_start_time, tr.commute_type as trip_commute_type
               FROM expenses e
               JOIN vehicles v ON v.id = e.vehicle_id
               JOIN users u ON u.id = e.submitted_by
               LEFT JOIN driver_profiles dp ON dp.id = COALESCE(e.driver_profile_id, (SELECT id FROM driver_profiles WHERE user_id = e.submitted_by LIMIT 1))
               LEFT JOIN trip_requests tr ON tr.id = e.trip_request_id
               WHERE e.submitted_by = ?
               ORDER BY e.date_time DESC, e.id DESC`
            )
            .all(user.id)
    ) as any[];

    const filtered = rawRows
      .filter((ex) => {
        const mapped = mapCat(ex.category);
        if (categoryParam === 'PARKING_TOLL') {
          if (mapped !== 'Parking' && mapped !== 'Toll') return false;
        } else if (categoryParam !== 'ALL') {
          if (mapped.toLowerCase() !== categoryParam.toLowerCase()) return false;
        }
        if (driverIdParam !== 'ALL') {
          const dKey = String(ex.resolved_driver_id ?? ex.driver_profile_id ?? ex.submitted_by ?? '');
          const dName = String(ex.driver_name || '').toLowerCase();
          if (dKey !== driverIdParam && dName !== driverIdParam.toLowerCase()) return false;
        }
        if (tripIdParam !== 'ALL') {
          if (tripIdParam === 'UNLINKED') {
            if (ex.trip_request_id != null) return false;
          } else if (String(ex.trip_request_id ?? '') !== tripIdParam) {
            return false;
          }
        }
        if (vehicleIdParam !== 'ALL' && String(ex.vehicle_id ?? '') !== vehicleIdParam) return false;
        if (monthParam !== 'ALL' && /^\d{4}-\d{2}$/.test(monthParam)) {
          const dt = new Date(ex.date_time || ex.created_at || '');
          const ym = !Number.isNaN(dt.getTime())
            ? `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`
            : '';
          if (ym !== monthParam) return false;
        }
        if (statusParam !== 'ALL') {
          const st = String(ex.approval_status || '').toUpperCase();
          if (statusParam === 'APPROVED' && st !== 'APPROVED') return false;
          if (statusParam === 'PENDING' && !['PENDING', 'SUBMITTED'].includes(st)) return false;
          if (statusParam === 'REJECTED' && st !== 'REJECTED') return false;
        }
        return true;
      })
      .map((ex) => ({
        ...ex,
        report_category: mapCat(ex.category),
        effective_amount: Number(ex.fare_assigned_amount ?? ex.amount ?? 0),
      }))
      .sort((a, b) => {
        const cDiff = (catOrder[a.report_category] || 99) - (catOrder[b.report_category] || 99);
        if (cDiff !== 0) return cDiff;
        const dDiff = String(a.driver_name || '').localeCompare(String(b.driver_name || ''));
        if (dDiff !== 0) return dDiff;
        const tDiff = Number(a.trip_request_id || 0) - Number(b.trip_request_id || 0);
        if (tDiff !== 0) return tDiff;
        return new Date(b.date_time || b.created_at || 0).getTime() - new Date(a.date_time || a.created_at || 0).getTime();
      });

    const catMap = new Map<string, { category: string; label: string; count: number; total_amount: number }>();
    const drvMap = new Map<string, { driver_id: string; driver_name: string; count: number; total_amount: number; remaining_balance: number }>();
    const tripMap = new Map<string, { trip_id: number | null; label: string; driver_name: string; count: number; total_amount: number }>();

    let grandTotal = 0;
    for (const ex of filtered) {
      const amt = Number(ex.effective_amount || 0);
      grandTotal += amt;

      const cKey = ex.report_category;
      const cAgg = catMap.get(cKey) || { category: cKey, label: catLabelId[cKey] || cKey, count: 0, total_amount: 0 };
      cAgg.count += 1;
      cAgg.total_amount += amt;
      catMap.set(cKey, cAgg);

      const dKey = String(ex.resolved_driver_id ?? ex.driver_profile_id ?? ex.submitted_by ?? ex.driver_name);
      const dAgg = drvMap.get(dKey) || {
        driver_id: dKey,
        driver_name: String(ex.driver_name || 'Driver'),
        count: 0,
        total_amount: 0,
        remaining_balance: Number(ex.driver_operational_funds_balance ?? 2500000),
      };
      dAgg.count += 1;
      dAgg.total_amount += amt;
      drvMap.set(dKey, dAgg);

      const tKey = ex.trip_request_id ? String(ex.trip_request_id) : 'UNLINKED';
      const routeShort = ex.trip_destination
        ? `${String(ex.trip_origin || 'Origin').slice(0, 18)} -> ${String(ex.trip_destination).slice(0, 20)}`
        : ex.trip_purpose || 'Non-Trip / Standby';
      const tAgg = tripMap.get(tKey) || {
        trip_id: ex.trip_request_id ? Number(ex.trip_request_id) : null,
        label: ex.trip_request_id ? `Trip #${ex.trip_request_id} (${routeShort})` : 'Standby / Non-Trip',
        driver_name: String(ex.driver_name || 'Driver'),
        count: 0,
        total_amount: 0,
      };
      tAgg.count += 1;
      tAgg.total_amount += amt;
      tripMap.set(tKey, tAgg);
    }

    const summaryByCategory = Array.from(catMap.values());
    const summaryByDriver = Array.from(drvMap.values());
    const summaryByTrip = Array.from(tripMap.values());

    if (formatParam === 'json') {
      res.setHeader('Cache-Control', 'no-store');
      return res.json({
        filters: {
          category: categoryParam,
          driver_id: driverIdParam,
          trip_id: tripIdParam,
          vehicle_id: vehicleIdParam,
          month: monthParam,
          status: statusParam,
        },
        count: filtered.length,
        grand_total_idr: grandTotal,
        summary_by_category: summaryByCategory,
        summary_by_driver: summaryByDriver,
        summary_by_trip: summaryByTrip,
        items: filtered,
      });
    }

    if (formatParam === 'pdf') {
      const rp = (v: unknown) => `Rp. ${Math.round(Number(v || 0)).toLocaleString('id-ID')}`;
      const titleRight =
        categoryParam === 'PARKING_TOLL'
          ? 'Struk Digital Transaksi Parkir & Tol'
          : categoryParam === 'ALL'
          ? 'Struk Digital Transaksi Operasional'
          : `Struk Digital Transaksi ${catLabelId[categoryParam] || categoryParam}`;
      const muted: [number, number, number] = [0.4, 0.45, 0.55];
      const lines: PdfLine[] = [
        { text: 'PT Samsung Electronics Indonesia', size: 15, bold: true, color: [0, 0.447, 0.871] },
        { text: `GalaxyFleet Reimburse Summary - ${titleRight}`, size: 10, bold: true },
        {
          text: `${filtered.length} Struk | Dicetak ${new Date().toLocaleDateString('id-ID', { timeZone: 'Asia/Jakarta', day: '2-digit', month: 'short', year: 'numeric' })}${monthParam !== 'ALL' ? ` | Periode ${monthParam}` : ''}`,
          size: 9,
          color: muted,
        },
        { text: 'RINGKASAN PER KATEGORI', size: 10.5, bold: true, gapBefore: 12 },
      ];
      if (summaryByCategory.length === 0) lines.push({ text: '- Belum ada transaksi (Rp. 0)', color: muted });
      for (const c of summaryByCategory) lines.push({ text: `- ${c.label}: ${c.count} struk | ${rp(c.total_amount)}` });
      lines.push({ text: 'RINGKASAN PER DRIVER', size: 10.5, bold: true, gapBefore: 10 });
      if (summaryByDriver.length === 0) lines.push({ text: '- Belum ada driver dengan transaksi', color: muted });
      for (const d of summaryByDriver) lines.push({ text: `- ${d.driver_name}: ${d.count} struk | Terpakai ${rp(d.total_amount)}` });
      lines.push({ text: 'RINGKASAN PER TRIP', size: 10.5, bold: true, gapBefore: 10 });
      if (summaryByTrip.length === 0) lines.push({ text: '- Belum ada trip dengan transaksi', color: muted });
      for (const t of summaryByTrip) lines.push({ text: `- ${t.label} - ${t.driver_name}: ${t.count} struk | ${rp(t.total_amount)}` });
      lines.push({ text: 'DETAIL STRUK', size: 10.5, bold: true, gapBefore: 10 });
      if (filtered.length === 0) {
        lines.push({ text: 'Belum ada struk transaksi yang cocok dengan filter yang dipilih.', color: muted });
      }
      filtered.forEach((ex, idx) => {
        const dt = new Date(ex.date_time || ex.created_at || '');
        const when = Number.isNaN(dt.getTime())
          ? String(ex.date_time || '-')
          : dt.toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
        lines.push({
          text: `${idx + 1}. ${catLabelId[ex.report_category] || ex.report_category} | ${when} | ${ex.driver_name || 'Driver'} | ${ex.registration_plate || '-'}${ex.trip_request_id ? ` | Trip #${ex.trip_request_id}` : ''} | ${rp(ex.effective_amount)}`,
          size: 8.5,
        });
      });
      lines.push({ text: `Total Transaksi : ${rp(grandTotal)}`, size: 12, bold: true, gapBefore: 14, color: [0, 0.447, 0.871] });
      lines.push({ text: `Total Dana Terpakai (Used) : ${rp(grandTotal)} - ${filtered.length} Struk`, size: 9.5 });

      const pdf = buildSimplePdf(lines, 'GalaxyFleet Reimburse Struk Summary');
      const stamp = new Date().toISOString().slice(0, 10);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="galaxyfleet_struk_${categoryParam.toLowerCase().replace(/[^a-z0-9_]+/g, "_")}_${stamp}.pdf"`);
      return res.send(pdf);
    }

    const esc = (s: unknown) =>
      String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    const formatRpDot = (v: number) => `Rp. ${Math.round(Number(v || 0)).toLocaleString('id-ID')}`;
    const formatStrukDate = (rawDt: string) => {
      const dt = new Date(rawDt || '');
      if (Number.isNaN(dt.getTime())) return esc(rawDt || '-');
      const dPart = dt.toLocaleDateString('id-ID', {
        timeZone: 'Asia/Jakarta',
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      });
      const tPart = dt.toLocaleTimeString('id-ID', {
        timeZone: 'Asia/Jakarta',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      });
      return `${dPart} pukul ${tPart.replace(':', '.')}`;
    };

    const count = filtered.length;
    const cols = count > 12 ? 4 : 3;
    const isDense = count > 9;
    const isUltraDense = count > 12;
    const imgMaxH = isUltraDense ? '44px' : isDense ? '56px' : '74px';

    const subtitleRight =
      categoryParam === 'PARKING_TOLL'
        ? 'Struk Digital Transaksi Parkir & Tol'
        : categoryParam === 'ALL'
        ? 'Struk Digital Transaksi Operasional'
        : `Struk Digital Transaksi ${catLabelId[categoryParam] || categoryParam}`;

    const scopeParts: string[] = [];
    if (summaryByDriver.length === 1) scopeParts.push(`Driver: ${summaryByDriver[0].driver_name}`);
    else if (driverIdParam === 'ALL') scopeParts.push(`Drivers: ${summaryByDriver.length || 0}`);
    if (tripIdParam !== 'ALL') scopeParts.push(tripIdParam === 'UNLINKED' ? 'Standby / Non-Trip' : `Trip #${tripIdParam}`);
    if (monthParam !== 'ALL') scopeParts.push(`Periode: ${monthParam}`);
    const scopeLine = scopeParts.join(' • ') || 'Semua Driver • Semua Trip';

    const slipsHtml = filtered
      .map((ex) => {
        const catShort = catLabelId[ex.report_category] || ex.report_category;
        const isNoReceipt = Number(ex.no_receipt) === 1;
        const hasImg = Boolean(ex.receipt_data_url && String(ex.receipt_data_url).startsWith('data:image'));
        const tripText = ex.trip_request_id
          ? `#${ex.trip_request_id}${ex.trip_destination ? ` • ${String(ex.trip_destination).slice(0, 22)}` : ''}`
          : ex.trip_commute_type
          ? 'Commute SEIN-P'
          : 'Standby / Umum';
        const descText = String(ex.description || (isNoReceipt ? 'Parkir Liar (Tanpa Struk)' : catShort)).slice(0, 34);
        return `
          <div class="slip">
            <div class="slip-wm">GALAXYFLEET</div>
            <div class="slip-head">
              <div class="slip-brand">
                <span class="slip-logo">G</span>
                <span class="slip-brand-text"><strong>GALAXYFLEET</strong> | ${esc(catShort.toUpperCase())}</span>
              </div>
              <div class="slip-sub">${esc(ex.registration_plate || '')}${ex.make ? ` • ${esc(ex.model || ex.make)}` : ''}</div>
            </div>
            <div class="slip-date">${esc(formatStrukDate(ex.date_time || ex.created_at))}</div>
            ${
              hasImg
                ? `<div class="slip-img-wrap"><img src="${esc(ex.receipt_data_url)}" alt="Struk #${ex.id}" /></div>`
                : ''
            }
            <table class="slip-kv">
              <tr><td class="k">Kategori</td><td class="c">:</td><td class="v"><strong>${esc(isNoReceipt ? 'Parkir Liar' : catShort)}</strong></td></tr>
              <tr><td class="k">Driver</td><td class="c">:</td><td class="v">${esc(ex.driver_name || '-')}</td></tr>
              <tr><td class="k">Trip</td><td class="c">:</td><td class="v">${esc(tripText)}</td></tr>
              <tr><td class="k">Keterangan</td><td class="c">:</td><td class="v">${esc(descText)}</td></tr>
              <tr class="row-tarif"><td class="k">Tarif</td><td class="c">:</td><td class="v"><strong>${esc(formatRpDot(ex.effective_amount))}</strong></td></tr>
              <tr><td class="k">Sisa Dana</td><td class="c">:</td><td class="v">${esc(formatRpDot(ex.driver_operational_funds_balance))}</td></tr>
            </table>
            <div class="slip-foot">Dana Operasional GalaxyFleet • Terima Kasih</div>
          </div>
        `;
      })
      .join('');

    const breakdownParts: string[] = [];
    if (summaryByCategory.length > 0) {
      breakdownParts.push(
        `<strong>Per Kategori:</strong> ` +
          summaryByCategory.map((c) => `${esc(c.label)} (${c.count}): <strong>${esc(formatRpDot(c.total_amount))}</strong>`).join(' &nbsp;|&nbsp; ')
      );
    }
    if (summaryByDriver.length > 0) {
      breakdownParts.push(
        `<strong>Dana Terpakai per Driver:</strong> ` +
          summaryByDriver
            .slice(0, 6)
            .map((d) => `${esc(d.driver_name)}: <strong>${esc(formatRpDot(d.total_amount))}</strong> (Sisa ${esc(formatRpDot(d.remaining_balance))})`)
            .join(' &nbsp;|&nbsp; ')
      );
    }
    if (summaryByTrip.length > 0) {
      breakdownParts.push(
        `<strong>Per Trip:</strong> ` +
          summaryByTrip
            .slice(0, 6)
            .map((tr) => `${esc(tr.label)}: <strong>${esc(formatRpDot(tr.total_amount))}</strong>`)
            .join(' &nbsp;|&nbsp; ')
      );
    }

    const html = `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8" />
  <title>PT Samsung Electronics Indonesia - ${esc(subtitleRight)}</title>
  <style>
    @page { size: A4 portrait; margin: 7mm 8mm; }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      background: #e2e8f0;
      color: #0f172a;
      font-family: Arial, Helvetica, "Segoe UI", sans-serif;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .toolbar {
      max-width: 210mm;
      margin: 10px auto 6px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      padding: 8px 12px;
      background: #ffffff;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
    }
    .toolbar-info { font-size: 12px; color: #334155; font-weight: 700; }
    .toolbar-actions { display: flex; gap: 8px; }
    .btn {
      border: none;
      border-radius: 6px;
      padding: 7px 14px;
      font-size: 12px;
      font-weight: 700;
      cursor: pointer;
    }
    .btn-primary { background: #0072de; color: #ffffff; }
    .btn-secondary { background: #f1f5f9; color: #0f172a; border: 1px solid #cbd5e1; }
    .a4-sheet {
      width: 210mm;
      min-height: 297mm;
      max-height: 297mm;
      margin: 0 auto 14px;
      background: #ffffff;
      padding: 8mm 9mm;
      box-shadow: 0 4px 18px rgba(15, 23, 42, 0.14);
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      overflow: hidden;
    }
    .sheet-header {
      display: flex;
      justify-content: space-between;
      align-items: flex-end;
      border-bottom: 1.5px solid #1e293b;
      padding-bottom: 5px;
      margin-bottom: 7px;
      flex-shrink: 0;
    }
    .company-name { font-size: 18px; font-weight: 800; letter-spacing: -0.2px; color: #0f172a; line-height: 1.1; }
    .company-scope { font-size: 9.5px; color: #475569; margin-top: 2px; }
    .doc-title-right { font-size: 10.5px; font-weight: 700; color: #1e293b; text-align: right; }
    .doc-sub-right { font-size: 8.5px; color: #64748b; text-align: right; margin-top: 1px; }
    .slips-grid {
      display: grid;
      grid-template-columns: repeat(${cols}, minmax(0, 1fr));
      column-gap: ${isUltraDense ? '6px' : '12px'};
      row-gap: ${isUltraDense ? '5px' : isDense ? '7px' : '10px'};
      align-content: start;
      flex: 1 1 auto;
      overflow: hidden;
    }
    .slip {
      position: relative;
      padding: ${isUltraDense ? '4px 5px' : isDense ? '5px 7px' : '6px 8px'};
      background: #ffffff;
      overflow: hidden;
      break-inside: avoid;
      border-bottom: 1px dotted #cbd5e1;
    }
    .slip-wm {
      position: absolute;
      inset: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 18px;
      font-weight: 900;
      color: rgba(148, 163, 184, 0.11);
      transform: rotate(-22deg);
      pointer-events: none;
      letter-spacing: 0.08em;
      user-select: none;
    }
    .slip-head {
      position: relative;
      z-index: 1;
      text-align: center;
      margin-bottom: 2px;
    }
    .slip-brand {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      font-size: ${isUltraDense ? '8.5px' : isDense ? '9.5px' : '10.5px'};
      color: #0f172a;
      letter-spacing: 0.01em;
    }
    .slip-logo {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 14px;
      height: 14px;
      border-radius: 50%;
      border: 1.5px solid #475569;
      font-size: 8.5px;
      font-weight: 900;
      color: #334155;
    }
    .slip-sub {
      font-size: ${isUltraDense ? '7px' : '8px'};
      color: #475569;
      font-weight: 700;
      letter-spacing: 0.02em;
    }
    .slip-date {
      position: relative;
      z-index: 1;
      font-size: ${isUltraDense ? '7px' : '8px'};
      color: #334155;
      margin: 2px 0 3px;
      font-weight: 600;
    }
    .slip-img-wrap {
      position: relative;
      z-index: 1;
      text-align: center;
      margin: 2px 0 3px;
    }
    .slip-img-wrap img {
      max-width: 100%;
      max-height: ${imgMaxH};
      object-fit: contain;
      filter: grayscale(100%) contrast(1.35);
      border: 1px solid #e2e8f0;
      background: #ffffff;
    }
    .slip-kv {
      position: relative;
      z-index: 1;
      width: 100%;
      border-collapse: collapse;
      font-size: ${isUltraDense ? '7.5px' : isDense ? '8.5px' : '9px'};
      line-height: 1.32;
    }
    .slip-kv td { padding: 0.5px 1px; vertical-align: top; }
    .slip-kv td.k { width: 34%; font-weight: 700; color: #1e293b; white-space: nowrap; }
    .slip-kv td.c { width: 6px; text-align: center; font-weight: 700; color: #1e293b; }
    .slip-kv td.v { color: #0f172a; word-break: break-word; }
    .slip-kv tr.row-tarif td { padding-top: 2px; border-top: 1px solid #cbd5e1; }
    .slip-kv tr.row-tarif td.v { font-size: ${isUltraDense ? '8.5px' : '9.5px'}; }
    .slip-foot {
      position: relative;
      z-index: 1;
      text-align: center;
      font-size: ${isUltraDense ? '6.8px' : '7.5px'};
      font-weight: 700;
      color: #334155;
      margin-top: 3px;
      padding-top: 2px;
      border-top: 1px dashed #cbd5e1;
    }
    .sheet-footer-wrap {
      flex-shrink: 0;
      margin-top: 6px;
    }
    .breakdown-strip {
      font-size: 8.2px;
      line-height: 1.4;
      color: #334155;
      background: #f8fafc;
      border: 1px solid #cbd5e1;
      border-radius: 4px;
      padding: 4px 7px;
      margin-bottom: 6px;
    }
    .total-bar {
      border-top: 1.5px solid #1e293b;
      padding-top: 6px;
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      gap: 10px;
    }
    .total-main {
      font-size: 14.5px;
      font-weight: 800;
      color: #0f172a;
    }
    .total-sub {
      font-size: 10px;
      font-weight: 700;
      color: #334155;
      text-align: right;
    }
    .empty-msg {
      padding: 48px 16px;
      text-align: center;
      font-size: 12px;
      color: #64748b;
      border: 1px dashed #cbd5e1;
      border-radius: 8px;
    }
    @media print {
      html, body { background: #ffffff !important; }
      .toolbar { display: none !important; }
      .a4-sheet {
        width: 100% !important;
        min-height: 280mm !important;
        max-height: 282mm !important;
        margin: 0 !important;
        padding: 0 !important;
        box-shadow: none !important;
      }
    }
  </style>
</head>
<body>
  <div class="toolbar">
    <div class="toolbar-info">1-Sheet A4 Printable Summary • ${count} Struk • Total: ${esc(formatRpDot(grandTotal))}</div>
    <div class="toolbar-actions">
      <button type="button" id="gf-report-print" data-gf-action="print" class="btn btn-primary">Print / Save 1-Page A4 PDF</button>
      <button type="button" id="gf-report-close" data-gf-action="close" class="btn btn-secondary">Close</button>
    </div>
  </div>
  <div class="a4-sheet">
    <div>
      <div class="sheet-header">
        <div>
          <div class="company-name">PT Samsung Electronics Indonesia</div>
          <div class="company-scope">GalaxyFleet Reimburse Summary • ${esc(scopeLine)}</div>
        </div>
        <div>
          <div class="doc-title-right">${esc(subtitleRight)}</div>
          <div class="doc-sub-right">${count} Transaksi • Dicetak ${esc(new Date().toLocaleDateString('id-ID', { timeZone: 'Asia/Jakarta', day: '2-digit', month: 'short', year: 'numeric' }))}</div>
        </div>
      </div>
      ${
        count > 0
          ? `<div class="slips-grid">${slipsHtml}</div>`
          : `<div class="empty-msg">Belum ada struk transaksi yang cocok dengan filter yang dipilih.</div>`
      }
    </div>
    <div class="sheet-footer-wrap">
      ${breakdownParts.length > 0 ? `<div class="breakdown-strip">${breakdownParts.join('<br/>')}</div>` : ''}
      <div class="total-bar">
        <div class="total-main">Total Transaksi : ${esc(formatRpDot(grandTotal))}</div>
        <div class="total-sub">Total Dana Terpakai (Used) : ${esc(formatRpDot(grandTotal))} • ${count} Struk</div>
      </div>
    </div>
  </div>
${REPORT_PAGE_TOOLBAR_SCRIPT}
</body>
</html>`;

    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(html);
  });

  // Constant reminder starting 10 minutes before departure (every 2 minutes), driver T-10/T-5 mobilization alerts, 20-min no-show auto-cancel, & pending approval reminders
  function checkTripAlertsAndAutoCancellations(db: ReturnType<typeof getDb>) {
    const now = new Date();
    const nowMs = now.getTime();
    const nowIso = now.toISOString();

    const formatWibShort = (isoStr: string): string => {
      const dt = new Date(isoStr);
      if (Number.isNaN(dt.getTime())) return String(isoStr || '');
      return `${dt.toLocaleTimeString('id-ID', {
        timeZone: 'Asia/Jakarta',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      })} WIB, ${dt.toLocaleDateString('id-ID', {
        timeZone: 'Asia/Jakarta',
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      })}`;
    };

    const resolvePaxSummary = (tRow: {
      requester_name: string | null;
      passenger_count: number;
      passenger_nickname: string | null;
      passengers_json: string | null;
    }): string => {
      let names = String(tRow.passenger_nickname || '').trim();
      if (!names && tRow.passengers_json) {
        try {
          const parsed = JSON.parse(tRow.passengers_json);
          if (Array.isArray(parsed) && parsed.length > 0) {
            names = parsed
              .map((p: any, idx: number) => `${idx + 1}. ${String(p?.nickname || p?.name || p || '').trim()}`)
              .filter(Boolean)
              .join(', ');
          }
        } catch {}
      }
      const reqNm = String(tRow.requester_name || 'Employee').trim();
      const count = Number(tRow.passenger_count || 1);
      return names ? `${names} (${count} pax)` : `${reqNm} (${count} pax)`;
    };

    const approvedTrips = db
      .prepare(
        `SELECT tr.id, tr.requester_id, tr.purpose, tr.origin, tr.destination, tr.start_time,
                tr.passenger_boarded_at, tr.last_reminder_sent_at, tr.last_driver_reminder_stage,
                tr.passenger_count, tr.passenger_nickname, tr.passengers_json,
                u.nickname as requester_name,
                v.registration_plate, v.make, v.model,
                dp.user_id as driver_user_id, dp.full_name as driver_name
         FROM trip_requests tr
         JOIN vehicles v ON v.id = tr.vehicle_id
         LEFT JOIN users u ON u.id = tr.requester_id
         LEFT JOIN assignments a ON a.trip_request_id = tr.id AND a.is_current = 1
         LEFT JOIN driver_profiles dp ON dp.id = a.driver_profile_id
         WHERE tr.status = 'APPROVED'`
      )
      .all() as Array<{
      id: number;
      requester_id: number;
      purpose: string;
      origin: string;
      destination: string;
      start_time: string;
      passenger_boarded_at: string | null;
      last_reminder_sent_at: string | null;
      last_driver_reminder_stage: number;
      passenger_count: number;
      passenger_nickname: string | null;
      passengers_json: string | null;
      requester_name: string | null;
      registration_plate: string;
      make: string;
      model: string;
      driver_user_id: number | null;
      driver_name: string | null;
    }>;

    for (const t of approvedTrips) {
      const startMs = new Date(t.start_time).getTime();
      if (Number.isNaN(startMs)) continue;

      const diffToStartMs = startMs - nowMs;
      const formattedWib = formatWibShort(t.start_time);
      const vehicleLabel = `${t.make || ''} ${t.model || ''} (${t.registration_plate})`.trim();
      const reqName = String(t.requester_name || 'Employee').trim();
      const paxSummary = resolvePaxSummary(t);

      // 1. Auto-cancel after +20 min no-show (only if passenger hasn't confirmed boarding)
      if (!t.passenger_boarded_at && nowMs >= startMs + 20 * 60 * 1000) {
        try {
          db.prepare("UPDATE trip_requests SET status = 'CANCELLED', updated_at = datetime('now') WHERE id = ?").run(t.id);
          db.prepare(
            "UPDATE bookings SET status = 'CANCELLED', cancellation_reason = 'Auto-cancelled: Passenger no-show within 20 minutes', updated_at = datetime('now') WHERE trip_request_id = ?"
          ).run(t.id);
          db.prepare('UPDATE assignments SET is_current = 0 WHERE trip_request_id = ?').run(t.id);

          sendUserNotification(db, {
            userId: t.requester_id,
            triggerType: 'BOOKING_AUTO_CANCEL_NO_SHOW',
            title: 'Booking Auto-Cancelled (20-Min No Show)',
            body: `Vehicle: ${vehicleLabel}\nPickup: ${t.origin}\nDestination: ${t.destination}\nPickup Time: ${formattedWib}\nReason: Automatically cancelled after 20 minutes without boarding confirmation. The vehicle and driver slot are now free.`,
            relatedEntityType: 'TRIP_REQUEST',
            relatedEntityId: t.id,
          });

          if (t.driver_user_id) {
            sendUserNotification(db, {
              userId: t.driver_user_id,
              triggerType: 'DISPATCH_AUTO_CANCEL_NO_SHOW',
              title: 'Dispatch Order Cancelled (Passenger No-Show)',
              body: `Vehicle: ${vehicleLabel}\nPickup: ${t.origin}\nDestination: ${t.destination}\nPickup Time: ${formattedWib}\nRequester: ${reqName}\nReason: Trip "${t.purpose}" auto-cancelled due to passenger no-show after 20 minutes. Slot is now free.`,
              relatedEntityType: 'TRIP_REQUEST',
              relatedEntityId: t.id,
            });
          }

          broadcastTripUpdate(db, t.id, 'TRIP_UPDATED', {
            status: 'CANCELLED',
            cancellation_reason: 'Auto-cancelled: Passenger no-show within 20 minutes',
          });
        } catch (e) {
          console.error('Error auto-cancelling trip:', e);
        }
        continue;
      }

      // 2. Passenger constant reminder every 2 minutes starting T-10 min until boarding is confirmed
      if (!t.passenger_boarded_at && diffToStartMs <= 10 * 60 * 1000) {
        const lastRemMs = t.last_reminder_sent_at ? new Date(t.last_reminder_sent_at).getTime() : 0;
        const shouldSendRepeat = !lastRemMs || Number.isNaN(lastRemMs) || nowMs - lastRemMs >= 2 * 60 * 1000;

        if (shouldSendRepeat) {
          db.prepare('UPDATE trip_requests SET last_reminder_sent_at = ? WHERE id = ?').run(nowIso, t.id);
          const minsToStart = Math.round(diffToStartMs / 60000);
          const minsUntilCancel = Math.max(1, Math.round((startMs + 20 * 60 * 1000 - nowMs) / 60000));
          const titleText =
            minsToStart > 0
              ? `Car Departing in ${minsToStart} Min (${t.registration_plate})`
              : `Car Waiting at Pickup (${minsUntilCancel} Min Until Auto-Cancel)`;
          const statusLine =
            minsToStart > 0
              ? `Departs in ${minsToStart} min for "${t.purpose}". Head to pickup point and tap "I Am Here / Confirm Boarding" (auto-cancels 20 min after schedule if no-show).`
              : `Car is waiting for "${t.purpose}". Please board now or tap "I Am Here / Confirm Boarding" (${minsUntilCancel} min until auto-cancel).`;
          const bodyText = `Vehicle: ${vehicleLabel}\nDriver: ${t.driver_name || 'Assigned Driver'}\nPickup: ${t.origin}\nDestination: ${t.destination}\nPickup Time: ${formattedWib}\nStatus: ${statusLine}`;

          const remNotifId = sendUserNotification(db, {
            userId: t.requester_id,
            triggerType: 'TRIP_10MIN_DEPARTURE_REMINDER',
            title: titleText,
            body: bodyText,
            relatedEntityType: 'TRIP_REQUEST',
            relatedEntityId: t.id,
          });

          liveEvents.broadcast({
            type: 'DEPARTURE_REMINDER',
            userId: t.requester_id,
            data: {
              tripId: t.id,
              trip_id: t.id,
              notificationId: remNotifId,
              notification_id: remNotifId,
              title: titleText,
              body: bodyText,
              minsToStart,
              minsUntilCancel,
            },
          });
        }
      }

      // 3. Driver mobilization reminders at T-10 min (stage 1) and T-5 min (stage 2)
      if (t.driver_user_id) {
        const currentStage = Number(t.last_driver_reminder_stage || 0);
        if (diffToStartMs <= 10 * 60 * 1000 && diffToStartMs > 5 * 60 * 1000 && currentStage < 1) {
          db.prepare('UPDATE trip_requests SET last_driver_reminder_stage = 1 WHERE id = ?').run(t.id);
          const minsLeft = Math.max(1, Math.round(diffToStartMs / 60000));
          sendUserNotification(db, {
            userId: t.driver_user_id,
            triggerType: 'DRIVER_10MIN_DEPARTURE_REMINDER',
            title: `Departure in ~${minsLeft} Min (${t.registration_plate})`,
            body: `Pickup: ${t.origin}\nDestination: ${t.destination}\nPickup Time: ${formattedWib}\nRequester: ${reqName}\nPassengers: ${paxSummary}\nVehicle: ${vehicleLabel}\nStatus: Departure in ~${minsLeft} minutes. Prepare to mobilize to pickup point.`,
            relatedEntityType: 'TRIP_REQUEST',
            relatedEntityId: t.id,
          });
        } else if (diffToStartMs <= 5 * 60 * 1000 && diffToStartMs > -20 * 60 * 1000 && currentStage < 2) {
          db.prepare('UPDATE trip_requests SET last_driver_reminder_stage = 2 WHERE id = ?').run(t.id);
          const minsLeft = Math.round(diffToStartMs / 60000);
          const drvTitle =
            minsLeft > 0
              ? `Mobilize to Pickup in ${minsLeft} Min (${t.registration_plate})`
              : `Pickup Time Reached (${t.registration_plate})`;
          const drvStatus =
            minsLeft > 0
              ? `Departure in ${minsLeft} minutes. Please mobilize to the pickup lobby now.`
              : 'Pickup time has arrived. Please confirm arrival with passenger at pickup point.';
          sendUserNotification(db, {
            userId: t.driver_user_id,
            triggerType: 'DRIVER_10MIN_DEPARTURE_REMINDER',
            title: drvTitle,
            body: `Pickup: ${t.origin}\nDestination: ${t.destination}\nPickup Time: ${formattedWib}\nRequester: ${reqName}\nPassengers: ${paxSummary}\nVehicle: ${vehicleLabel}\nStatus: ${drvStatus}`,
            relatedEntityType: 'TRIP_REQUEST',
            relatedEntityId: t.id,
          });
        }
      }
    }

    // 4. Tier 2 Pending Approval Reminder every 10 min for trips departing within 60 minutes
    const pendingTrips = db
      .prepare(
        `SELECT tr.id, tr.purpose, tr.origin, tr.destination, tr.start_time, tr.last_approval_reminder_at,
                u.nickname as requester_name
         FROM trip_requests tr
         LEFT JOIN users u ON u.id = tr.requester_id
         WHERE tr.status = 'PENDING_APPROVAL'`
      )
      .all() as Array<{
      id: number;
      purpose: string;
      origin: string;
      destination: string;
      start_time: string;
      last_approval_reminder_at: string | null;
      requester_name: string | null;
    }>;

    for (const p of pendingTrips) {
      const startMs = new Date(p.start_time).getTime();
      if (Number.isNaN(startMs)) continue;
      const diffToStartMs = startMs - nowMs;
      if (diffToStartMs > 60 * 60 * 1000 || diffToStartMs < -15 * 60 * 1000) continue;

      const lastAppRemMs = p.last_approval_reminder_at ? new Date(p.last_approval_reminder_at).getTime() : 0;
      if (lastAppRemMs && !Number.isNaN(lastAppRemMs) && nowMs - lastAppRemMs < 10 * 60 * 1000) continue;

      db.prepare('UPDATE trip_requests SET last_approval_reminder_at = ? WHERE id = ?').run(nowIso, p.id);

      const fmApproved = db
        .prepare("SELECT 1 as ok FROM approval_decisions WHERE trip_request_id = ? AND decider_role = 'FM' AND decision = 'APPROVED' LIMIT 1")
        .get(p.id);
      const minsUntilStart = Math.round(diffToStartMs / 60000);
      const timeDesc = minsUntilStart > 0 ? `in ${minsUntilStart} min` : 'now / overdue';
      const formattedWib = formatWibShort(p.start_time);

      const targetRolesSql = fmApproved
        ? "SELECT id FROM users WHERE role IN ('HWS', 'ADM') AND is_active = 1 AND approval_status = 'APPROVED'"
        : "SELECT id FROM users WHERE role IN ('FM', 'ADM') AND is_active = 1 AND approval_status = 'APPROVED'";
      const approvers = db.prepare(targetRolesSql).all() as Array<{ id: number }>;

      const title = fmApproved ? 'Pending Head of WS Approval (Departing Soon)' : 'Pending Fleet PIC Approval (Departing Soon)';
      const body = `Requester: ${String(p.requester_name || 'Employee').trim()}\nPickup: ${p.origin}\nDestination: ${p.destination}\nPickup Time: ${formattedWib} (${timeDesc})\nStatus: "${p.purpose}" still requires approval before departure.`;

      for (const appr of approvers) {
        sendUserNotification(db, {
          userId: appr.id,
          triggerType: 'PENDING_APPROVAL_REMINDER',
          title,
          body,
          relatedEntityType: 'TRIP_REQUEST',
          relatedEntityId: p.id,
        });
      }
    }
  }

  // ============================================================================
  // 11. NOTIFICATIONS, WEB PUSH, REMINDERS, AUDIT LOG & DATA IMPORT
  // ============================================================================

  app.get('/api/notifications', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    try {
      checkTripAlertsAndAutoCancellations(db);
    } catch {}
    const rawNotifications = db
      .prepare(
        `SELECT n.*,
                nr.id as negotiation_id,
                nr.action_type as negotiation_action_type,
                COALESCE(nr.status, CASE WHEN n.delivery_status IN ('ACCEPTED', 'REJECTED') THEN n.delivery_status ELSE NULL END) as negotiation_status,
                nr.requester_user_id as negotiation_requester_id,
                req_u.nickname as negotiation_requester_name,
                nr.passenger_nickname as negotiation_passenger_nickname,
                nr.origin as negotiation_origin,
                nr.destination as negotiation_destination,
                nr.purpose as negotiation_purpose,
                nr.message as negotiation_message,
                nr.transferred_trip_id as negotiation_transferred_trip_id,
                tr.origin as negotiation_original_origin,
                tr.destination as negotiation_original_destination,
                tr.start_time as negotiation_start_time,
                tr.end_time as negotiation_end_time,
                v.registration_plate as negotiation_vehicle_plate,
                (v.make || ' ' || v.model) as negotiation_vehicle_name
         FROM notifications n
         LEFT JOIN negotiation_requests nr ON nr.notification_id = n.id
         LEFT JOIN users req_u ON req_u.id = nr.requester_user_id
         LEFT JOIN trip_requests tr ON tr.id = COALESCE(nr.trip_request_id, CASE WHEN n.related_entity_type = 'TRIP_REQUEST' THEN n.related_entity_id ELSE NULL END)
         LEFT JOIN vehicles v ON v.id = tr.vehicle_id
         WHERE n.user_id = ?
         ORDER BY n.id DESC
         LIMIT 50`
      )
      .all(req.user!.id) as any[];

    const tripCheckStmt = db.prepare('SELECT status, passengers_json, passenger_nickname FROM trip_requests WHERE id = ?');
    const notifications = rawNotifications.map((raw) => {
      const n = !raw.negotiation_id ? hydrateLegacyNegotiationNotification(db, raw, Number(req.user!.id)) : raw;
      const trig = String(n.trigger_type || '');
      if (
        !n.negotiation_status &&
        n.related_entity_id &&
        ['NEGOTIATE_HITCHHIKE_REQUEST', 'HITCHHIKE_REQUEST'].includes(trig)
      ) {
        const tr = tripCheckStmt.get(Number(n.related_entity_id)) as any;
        if (!tr || !['PENDING_APPROVAL', 'APPROVED', 'IN_PROGRESS'].includes(String(tr.status || ''))) {
          return { ...n, negotiation_status: 'REJECTED' };
        }
        const match =
          String(n.body || '').match(/Passenger(?:\(s\))?\s+to add(?:\s*\(\d+\))?:\s*([^.]+)/i) ||
          String(n.body || '').match(/^([^\s(]+)/);
        const targetNames = String(match?.[1] || '')
          .split(/[,\n]+/)
          .map((s) => s.replace(/^\d+\.\s*/, '').trim().toLowerCase())
          .filter(Boolean);
        const existingHay = `${String(tr.passengers_json || '')} ${String(tr.passenger_nickname || '')}`.toLowerCase();
        if (targetNames.length > 0 && targetNames.every((nm) => existingHay.includes(nm))) {
          return { ...n, negotiation_status: 'ACCEPTED' };
        }
      }
      return n;
    });
    res.set('Cache-Control', 'no-store');
    res.json({ notifications });
  });

  app.post('/api/notifications/:id/read', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    const notifId = Number(req.params.id);
    db.prepare('UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?').run(notifId, req.user!.id);
    res.json({ ok: true });
  });

  app.post('/api/notifications/read-all', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    db.prepare('UPDATE notifications SET is_read = 1 WHERE user_id = ?').run(req.user!.id);
    res.json({ ok: true });
  });

  app.post('/api/notifications/subscribe', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    const { endpoint, keys } = req.body ?? {};
    if (!endpoint || !keys?.p256dh || !keys?.auth) {
      res.status(400).json({ error: 'Valid Web Push subscription (endpoint, keys.p256dh, keys.auth) is required' });
      return;
    }

    db.prepare(
      `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, user_agent)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth`
    ).run(req.user!.id, endpoint, keys.p256dh, keys.auth, req.headers['user-agent'] || null);

    res.status(201).json({ subscribed: true });
  });

  app.post('/api/notifications/test', requireAuth, (req: Request, res: Response) => {
    const db = getDb();
    const id = sendUserNotification(db, {
      userId: req.user!.id,
      triggerType: 'TEST_NOTIFICATION',
      title: 'Fleet PWA Push Notification Active',
      body: req.body?.body || 'You will receive instant booking updates, reminders, and dispatch alerts.',
    });
    const notification = db.prepare('SELECT * FROM notifications WHERE id = ?').get(id);
    res.status(201).json({ notification });
  });

  // Admin-Only Notification Simulator & Content Verification Center (all Tier 1 & Tier 2 notification kinds)
  const buildAdminNotificationTestCatalog = () => {
    const samplePickupDt = new Date(Date.now() + 10 * 60_000);
    const sampleWib = `${samplePickupDt.toLocaleTimeString('id-ID', {
      timeZone: 'Asia/Jakarta',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    })} WIB, ${samplePickupDt.toLocaleDateString('id-ID', {
      timeZone: 'Asia/Jakarta',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    })}`;

    return [
      // TIER 1 — Continuous Ringing Alarm Until User Opens GalaxyFleet or Taps Silence
      {
        preset: 'DISPATCH_ORDER_ASSIGNED',
        label: 'Driver: New Order Dispatch',
        category: 'DRIVER',
        targetRole: 'DRV',
        tier: 'TIER_1_CONTINUOUS_ALARM',
        triggerType: 'DISPATCH_ORDER_ASSIGNED',
        title: 'New Dispatch Order Assigned',
        body: `Pickup: PT Samsung Electronics Indonesia (SEIN-P) (~1.2 km)\nDestination: PT ShinHeung Indonesia I (Lippo Cikarang) (~7.8 km)\nPickup Time: ${sampleWib}\nRequester: Alex (Innovation G)\nPassengers: 1. Alex, 2. Rina (2 pax)`,
      },
      {
        preset: 'DRIVER_10MIN_DEPARTURE_REMINDER',
        label: 'Driver: Follow-Up Mobilization (T-5 Min)',
        category: 'DRIVER',
        targetRole: 'DRV',
        tier: 'TIER_1_CONTINUOUS_ALARM',
        triggerType: 'DRIVER_10MIN_DEPARTURE_REMINDER',
        title: 'Mobilize to Pickup in 5 Min (B 1234 EV)',
        body: `Pickup: PT Samsung Electronics Indonesia (SEIN-P)\nDestination: PT ShinHeung Indonesia I (Lippo Cikarang)\nPickup Time: ${sampleWib}\nRequester: Alex\nPassengers: 1. Alex, 2. Rina (2 pax)\nVehicle: Hyundai Ioniq 5 (B 1234 EV)\nStatus: Departure in 5 minutes. Please mobilize to the pickup lobby now.`,
      },
      {
        preset: 'DISPATCH_REMINDER',
        label: 'Driver: Follow-Up Dispatch Reminder',
        category: 'DRIVER',
        targetRole: 'DRV',
        tier: 'TIER_1_CONTINUOUS_ALARM',
        triggerType: 'DISPATCH_REMINDER',
        title: 'Upcoming Dispatch Order Reminder',
        body: `Pickup: PT Samsung Electronics Indonesia (SEIN-P) (~0.8 km)\nDestination: PT ShinHeung Indonesia II (Jababeka) (~5.4 km)\nPickup Time: ${sampleWib}\nRequester: Budi (PE G)\nPassengers: 1. Budi (1 pax)\nVehicle: Hyundai Stargazer (B 2048 GF)`,
      },
      {
        preset: 'TRIP_10MIN_DEPARTURE_REMINDER',
        label: 'Employee: 10-Min Departure Constant Reminder',
        category: 'EMPLOYEE',
        targetRole: 'EMP',
        tier: 'TIER_1_CONTINUOUS_ALARM',
        triggerType: 'TRIP_10MIN_DEPARTURE_REMINDER',
        title: 'Car Departing in 8 Min (B 1234 EV)',
        body: `Vehicle: Hyundai Ioniq 5 (B 1234 EV)\nDriver: Budi Santoso\nPickup: PT Samsung Electronics Indonesia (SEIN-P)\nDestination: PT ShinHeung Indonesia I (Lippo Cikarang)\nPickup Time: ${sampleWib}\nStatus: Departs in 8 min for "Vendor Audit". Head to pickup point and tap "I Am Here / Confirm Boarding" (auto-cancels 20 min after schedule if no-show).`,
      },
      {
        preset: 'BOOKING_AUTO_CANCEL_NO_SHOW',
        label: 'Employee: Booking Auto-Cancelled (20-Min No-Show)',
        category: 'EMPLOYEE',
        targetRole: 'EMP',
        tier: 'TIER_1_CONTINUOUS_ALARM',
        triggerType: 'BOOKING_AUTO_CANCEL_NO_SHOW',
        title: 'Booking Auto-Cancelled (20-Min No Show)',
        body: `Vehicle: Hyundai Ioniq 5 (B 1234 EV)\nPickup: PT Samsung Electronics Indonesia (SEIN-P)\nDestination: PT ShinHeung Indonesia I (Lippo Cikarang)\nPickup Time: ${sampleWib}\nReason: Automatically cancelled after 20 minutes without boarding confirmation. The vehicle and driver slot are now free.`,
      },
      {
        preset: 'DISPATCH_AUTO_CANCEL_NO_SHOW',
        label: 'Driver: Dispatch Cancelled (Passenger No-Show)',
        category: 'DRIVER',
        targetRole: 'DRV',
        tier: 'TIER_1_CONTINUOUS_ALARM',
        triggerType: 'DISPATCH_AUTO_CANCEL_NO_SHOW',
        title: 'Dispatch Order Cancelled (Passenger No-Show)',
        body: `Vehicle: Hyundai Ioniq 5 (B 1234 EV)\nPickup: PT Samsung Electronics Indonesia (SEIN-P)\nDestination: PT ShinHeung Indonesia I (Lippo Cikarang)\nPickup Time: ${sampleWib}\nRequester: Alex\nReason: Trip "Vendor Audit" auto-cancelled due to passenger no-show after 20 minutes. Slot is now free.`,
      },
      {
        preset: 'SOS_ALERT',
        label: 'FM / HWS / Admin: Driver Emergency SOS',
        category: 'ADMIN_OPS',
        targetRole: 'FM / HWS / ADM',
        tier: 'TIER_1_CONTINUOUS_ALARM',
        triggerType: 'SOS_ALERT',
        title: '[SOS] ACCIDENT',
        body: 'Budi Santoso (B 1234 EV) — Urgent assistance needed near Tol Cikarang Barat KM 31.',
      },

      // TIER 2 — Standard Heads-Up Notification Banner + Chime
      {
        preset: 'TRIP_REQUEST_SUBMITTED',
        label: 'FM: New Trip Approval Request',
        category: 'ADMIN_OPS',
        targetRole: 'FM',
        tier: 'TIER_2_STANDARD_BANNER',
        triggerType: 'TRIP_REQUEST_SUBMITTED',
        title: 'New Trip Request Needs Fleet PIC Approval',
        body: `Requester: Alex (Innovation G)\nPickup: PT Samsung Electronics Indonesia (SEIN-P)\nDestination: PT ShinHeung Indonesia I (Lippo Cikarang)\nPickup Time: ${sampleWib}\nStatus: Awaiting Stage-1 Fleet Operation PIC review and vehicle/driver assignment.`,
      },
      {
        preset: 'URGENT_TRIP_NEEDS_APPROVAL',
        label: 'FM / HWS: Urgent Trip Approval Needed',
        category: 'ADMIN_OPS',
        targetRole: 'FM / HWS',
        tier: 'TIER_2_STANDARD_BANNER',
        triggerType: 'URGENT_TRIP_NEEDS_APPROVAL',
        title: 'Urgent Trip Request Needs Immediate Approval',
        body: `Requester: Alex (Innovation G)\nPickup: PT Samsung Electronics Indonesia (SEIN-P)\nDestination: Bandara Soekarno-Hatta Terminal 3\nPickup Time: ${sampleWib}\nReason: Urgent VIP airport transfer.`,
      },
      {
        preset: 'TRIP_NEEDS_HWS_APPROVAL',
        label: 'Head of WS: Stage-2 Final Approval Needed',
        category: 'ADMIN_OPS',
        targetRole: 'HWS',
        tier: 'TIER_2_STANDARD_BANNER',
        triggerType: 'TRIP_NEEDS_HWS_APPROVAL',
        title: 'Trip Approved by Fleet PIC — Awaiting Head of WS',
        body: `Requester: Alex (Innovation G)\nVehicle: Hyundai Ioniq 5 (B 1234 EV)\nDriver: Budi Santoso\nPickup Time: ${sampleWib}\nStatus: Stage-1 Fleet PIC approved. Final Stage-2 Head of WS approval needed to dispatch driver.`,
      },
      {
        preset: 'PENDING_APPROVAL_REMINDER',
        label: 'FM / HWS: Pending Approval 10-Min Reminder',
        category: 'ADMIN_OPS',
        targetRole: 'FM / HWS',
        tier: 'TIER_2_STANDARD_BANNER',
        triggerType: 'PENDING_APPROVAL_REMINDER',
        title: 'Pending Fleet PIC Approval (Departing Soon)',
        body: `Requester: Alex\nPickup: PT Samsung Electronics Indonesia (SEIN-P)\nDestination: PT ShinHeung Indonesia I (Lippo Cikarang)\nPickup Time: ${sampleWib} (in 30 min)\nStatus: "Vendor Audit" still requires approval before departure.`,
      },
      {
        preset: 'TRIP_APPROVED',
        label: 'Employee: Booking Approved & Dispatched',
        category: 'EMPLOYEE',
        targetRole: 'EMP',
        tier: 'TIER_2_STANDARD_BANNER',
        triggerType: 'TRIP_APPROVED',
        title: 'Booking Approved & Dispatched',
        body: `Vehicle: Hyundai Ioniq 5 (B 1234 EV)\nDriver: Budi Santoso\nPickup: PT Samsung Electronics Indonesia (SEIN-P)\nDestination: PT ShinHeung Indonesia I (Lippo Cikarang)\nPickup Time: ${sampleWib}`,
      },
      {
        preset: 'TRIP_STAGE_APPROVED',
        label: 'Employee: Stage-1 FM Approved (Awaiting HWS)',
        category: 'EMPLOYEE',
        targetRole: 'EMP',
        tier: 'TIER_2_STANDARD_BANNER',
        triggerType: 'TRIP_STAGE_APPROVED',
        title: 'Booking Approved by Fleet Operation PIC',
        body: 'Your booking "Vendor Audit" was approved by Fleet Operation PIC and is awaiting final Head Of WS Part sign-off.',
      },
      {
        preset: 'TRIP_REJECTED',
        label: 'Employee: Booking Request Rejected',
        category: 'EMPLOYEE',
        targetRole: 'EMP',
        tier: 'TIER_2_STANDARD_BANNER',
        triggerType: 'TRIP_REJECTED',
        title: 'Booking Request Rejected',
        body: 'Your booking "Vendor Audit" was rejected. Reason: No operational car available at requested time slot.',
      },
      {
        preset: 'DISPATCH_CANCELLED_BY_PASSENGER',
        label: 'Driver: Booking Cancelled by Passenger',
        category: 'DRIVER',
        targetRole: 'DRV',
        tier: 'TIER_2_STANDARD_BANNER',
        triggerType: 'DISPATCH_CANCELLED_BY_PASSENGER',
        title: 'Booking Cancelled by Passenger',
        body: `Pickup: PT Samsung Electronics Indonesia (SEIN-P)\nDestination: PT ShinHeung Indonesia I (Lippo Cikarang)\nPickup Time: ${sampleWib}\nRequester: Alex\nReason: Meeting rescheduled to tomorrow.`,
      },
      {
        preset: 'PASSENGER_CONFIRMED_BOARDING',
        label: 'Driver: Passenger Ready at Vehicle',
        category: 'DRIVER',
        targetRole: 'DRV',
        tier: 'TIER_2_STANDARD_BANNER',
        triggerType: 'PASSENGER_CONFIRMED_BOARDING',
        title: 'Passenger Ready at Vehicle',
        body: 'Alex confirmed boarding for "Vendor Audit". You may proceed to Start Trip.',
      },
      {
        preset: 'NEGOTIATE_HITCHHIKE_REQUEST',
        label: 'Employee: Hitchhike Request',
        category: 'EMPLOYEE',
        targetRole: 'EMP',
        tier: 'TIER_2_STANDARD_BANNER',
        triggerType: 'NEGOTIATE_HITCHHIKE_REQUEST',
        title: 'Hitchhike Request on Your Booking',
        body: 'Rina (PE G) requested to join your trip to PT ShinHeung Indonesia I (Lippo Cikarang). Tap to accept or reject.',
      },
      {
        preset: 'NEGOTIATE_CANCEL_REQUEST',
        label: 'Employee: Slot Transfer / Cancel Request',
        category: 'EMPLOYEE',
        targetRole: 'EMP',
        tier: 'TIER_2_STANDARD_BANNER',
        triggerType: 'NEGOTIATE_CANCEL_REQUEST',
        title: 'Car Slot Transfer Request',
        body: 'Budi (Purchasing G) requested to take over your booked car slot for an urgent supplier visit. Tap to respond.',
      },
      {
        preset: 'TRIP_STARTED',
        label: 'Employee: Driver Started Trip',
        category: 'EMPLOYEE',
        targetRole: 'EMP',
        tier: 'TIER_2_STANDARD_BANNER',
        triggerType: 'TRIP_STARTED',
        title: 'Trip Started',
        body: 'Driver Budi Santoso has started your trip to PT ShinHeung Indonesia I (Lippo Cikarang) with B 1234 EV.',
      },
      {
        preset: 'TRIP_COMPLETED',
        label: 'Employee: Trip Completed & Rate Trip',
        category: 'EMPLOYEE',
        targetRole: 'EMP',
        tier: 'TIER_2_STANDARD_BANNER',
        triggerType: 'TRIP_COMPLETED',
        title: 'Trip Completed — Please Rate Your Trip',
        body: 'Your trip to PT ShinHeung Indonesia I (Lippo Cikarang) is completed (16 km). Tap to submit a quick 5-star rating.',
      },
      {
        preset: 'TRIP_STOP_LOGGED',
        label: 'Employee: Driver Logged Quick Stop',
        category: 'EMPLOYEE',
        targetRole: 'EMP',
        tier: 'TIER_2_STANDARD_BANNER',
        triggerType: 'TRIP_STOP_LOGGED',
        title: 'Quick Stop Logged by Driver',
        body: 'Driver Budi Santoso logged a quick stop at Indomaret Jababeka. Tap to confirm stop.',
      },
      {
        preset: 'OPERATIONAL_EXPENSE_PENDING',
        label: 'FM: Operational Expense / Parkir Liar Pending',
        category: 'ADMIN_OPS',
        targetRole: 'FM',
        tier: 'TIER_2_STANDARD_BANNER',
        triggerType: 'OPERATIONAL_EXPENSE_PENDING',
        title: 'Operational Expense Pending Approval',
        body: 'Driver Budi Santoso submitted Parkir Liar expense Rp 15.000 (B 1234 EV). Review receipt in Expenses tab.',
      },
      {
        preset: 'OPERATIONAL_TOPUP_PROPOSED',
        label: 'FM / HWS: Operational Fund Top-Up Proposal',
        category: 'ADMIN_OPS',
        targetRole: 'FM / HWS',
        tier: 'TIER_2_STANDARD_BANNER',
        triggerType: 'OPERATIONAL_TOPUP_PROPOSED',
        title: 'Operational Fund Top-Up Proposed',
        body: 'Driver Budi Santoso proposed weekly Operational Fund top-up of Rp 500.000 (current balance Rp 180.000).',
      },
      {
        preset: 'OPERATIONAL_FUNDS_LOW',
        label: 'Driver / FM: Operational Funds Low Balance',
        category: 'DRIVER',
        targetRole: 'DRV / FM',
        tier: 'TIER_2_STANDARD_BANNER',
        triggerType: 'OPERATIONAL_FUNDS_LOW',
        title: 'Operational Funds Low Balance Alert',
        body: 'Remaining Operational Funds balance for Budi Santoso is Rp 180.000 (below threshold). Please propose a top-up.',
      },
      {
        preset: 'DRIVER_STANDBY_PENDING',
        label: 'Head of WS: Executive Standby Request',
        category: 'ADMIN_OPS',
        targetRole: 'HWS',
        tier: 'TIER_2_STANDARD_BANNER',
        triggerType: 'DRIVER_STANDBY_PENDING',
        title: 'Executive Standby Block Pending Approval',
        body: 'Fleet Manager requested Executive Standby for Driver Budi Santoso & B 1234 EV (VIP Guest Visit).',
      },
      {
        preset: 'DRIVER_HOME_REQUEST_PENDING',
        label: 'FM / HWS: Driver Home Base Registration',
        category: 'ADMIN_OPS',
        targetRole: 'FM / HWS',
        tier: 'TIER_2_STANDARD_BANNER',
        triggerType: 'DRIVER_HOME_REQUEST_PENDING',
        title: 'Driver Home Base Approval Needed',
        body: 'Driver Budi Santoso submitted a Home Base address update in Cikarang Baru for Smart Commute verification.',
      },
      {
        preset: 'PRETRIP_ISSUE_FLAGGED',
        label: 'FM: Daily Pre-Trip Check Issue Flagged',
        category: 'ADMIN_OPS',
        targetRole: 'FM',
        tier: 'TIER_2_STANDARD_BANNER',
        triggerType: 'PRETRIP_ISSUE_FLAGGED',
        title: 'Pre-Trip Inspection Issue Flagged',
        body: 'Driver Budi Santoso flagged low tire pressure on Hyundai Stargazer (B 2048 GF) during daily pre-trip check.',
      },
      {
        preset: 'DAMAGE_REPORTED',
        label: 'FM: Vehicle Damage Reported',
        category: 'ADMIN_OPS',
        targetRole: 'FM',
        tier: 'TIER_2_STANDARD_BANNER',
        triggerType: 'DAMAGE_REPORTED',
        title: 'Vehicle Damage Report Submitted',
        body: 'Minor scratch reported on rear bumper of Hyundai Stargazer (B 2048 GF). Photo attached in Maintenance.',
      },
      {
        preset: 'ETOLL_LOW_BALANCE',
        label: 'FM: e-Toll Card Low Balance',
        category: 'ADMIN_OPS',
        targetRole: 'FM',
        tier: 'TIER_2_STANDARD_BANNER',
        triggerType: 'ETOLL_LOW_BALANCE',
        title: 'e-Toll Balance Low Warning',
        body: 'e-Toll card for B 1234 EV has dropped to Rp 45.000. Please top up before the next tollway trip.',
      },
      {
        preset: 'TRIP_RATING_FLAGGED',
        label: 'FM: Low Trip Rating Flagged',
        category: 'ADMIN_OPS',
        targetRole: 'FM',
        tier: 'TIER_2_STANDARD_BANNER',
        triggerType: 'TRIP_RATING_FLAGGED',
        title: 'Low Trip Rating Flagged for Review',
        body: 'A completed trip received a 2-star rating with tag "AC Issue" on vehicle B 2048 GF.',
      },
      {
        preset: 'REPORT_APPROVAL',
        label: 'FM / HWS: Monthly Executive Report Approval',
        category: 'ADMIN_OPS',
        targetRole: 'FM / HWS',
        tier: 'TIER_2_STANDARD_BANNER',
        triggerType: 'REPORT_APPROVAL',
        title: 'Monthly Fleet Report Ready for Approval',
        body: 'Monthly Operational & Cost Report is ready for digital sign-off in Analytics & Reports.',
      },
      {
        preset: 'USER_REGISTRATION_PENDING',
        label: 'Admin: New User Registration Pending',
        category: 'ADMIN_OPS',
        targetRole: 'ADM',
        tier: 'TIER_2_STANDARD_BANNER',
        triggerType: 'USER_REGISTRATION_PENDING',
        title: 'New Account Registration Pending Approval',
        body: 'New user "Dina" (@dina_prod, Main Production G) registered and requires Administrator approval.',
      },
      {
        preset: 'PASSWORD_RESET_REQUESTED',
        label: 'Admin: Forgot Password Reset Request',
        category: 'ADMIN_OPS',
        targetRole: 'ADM',
        tier: 'TIER_2_STANDARD_BANNER',
        triggerType: 'PASSWORD_RESET_REQUESTED',
        title: 'Password Reset Request Received',
        body: 'User "Alex" (@emp_alex) submitted a Forgot Password request. Set a temporary password in Users panel.',
      },
    ];
  };

  app.get('/api/admin/notifications/test-catalog', requireAuth, requireRoles(['ADM']), (_req: Request, res: Response) => {
    res.set('Cache-Control', 'no-store');
    res.json({ presets: buildAdminNotificationTestCatalog() });
  });

  app.post('/api/admin/notifications/test', requireAuth, requireRoles(['ADM']), (req: Request, res: Response) => {
    const db = getDb();
    const catalog = buildAdminNotificationTestCatalog();
    const presetKey = String(req.body?.preset || '').trim().toUpperCase();
    const item = catalog.find((p) => p.preset === presetKey);
    if (!item) {
      res.status(400).json({ error: `Unknown notification test preset "${presetKey}".` });
      return;
    }

    const rawDelay = Number(req.body?.delaySeconds ?? 0);
    const delaySeconds = Number.isFinite(rawDelay) ? Math.min(15, Math.max(0, Math.round(rawDelay))) : 0;
    const targetUserId = req.user!.id;

    const dispatchNow = () => {
      const notifId = sendUserNotification(db, {
        userId: targetUserId,
        triggerType: item.triggerType,
        title: item.title,
        body: item.body,
        relatedEntityType: 'ADMIN_TEST',
        relatedEntityId: Date.now() % 100000,
      });
      if (item.triggerType === 'TRIP_10MIN_DEPARTURE_REMINDER') {
        liveEvents.broadcast({
          type: 'DEPARTURE_REMINDER',
          userId: targetUserId,
          data: {
            tripId: 90001,
            trip_id: 90001,
            notificationId: notifId,
            notification_id: notifId,
            title: item.title,
            body: item.body,
            minsToStart: 8,
            minsUntilCancel: 28,
          },
        });
      }
      return notifId;
    };

    recordAudit(db, req.user!, 'ADMIN_NOTIFICATION_TEST', 'NOTIFICATION', presetKey, null, {
      preset: item.preset,
      tier: item.tier,
      delaySeconds,
    });

    if (delaySeconds > 0) {
      const timer = setTimeout(() => {
        try {
          dispatchNow();
        } catch (err) {
          console.error('[GalaxyFleet Admin Test Notif Error]', err);
        }
      }, delaySeconds * 1000);
      if (typeof timer.unref === 'function') timer.unref();

      res.status(202).json({
        ok: true,
        scheduled: true,
        delaySeconds,
        preset: item.preset,
        label: item.label,
        tier: item.tier,
        targetRole: item.targetRole,
        triggerType: item.triggerType,
        title: item.title,
        body: item.body,
      });
      return;
    }

    const notificationId = dispatchNow();
    const notification = db.prepare('SELECT * FROM notifications WHERE id = ?').get(notificationId);
    res.status(201).json({
      ok: true,
      scheduled: false,
      delaySeconds: 0,
      notificationId,
      notification,
      preset: item.preset,
      label: item.label,
      tier: item.tier,
      targetRole: item.targetRole,
      triggerType: item.triggerType,
      title: item.title,
      body: item.body,
    });
  });

  // Revision #5: Send Booking & Dispatch Reminders for upcoming trips
  app.post('/api/notifications/send-reminders', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (req: Request, res: Response) => {
    const db = getDb();
    const upcomingTrips = db
      .prepare(
        `SELECT tr.id, tr.requester_id, tr.purpose, tr.origin, tr.destination, tr.start_time,
                v.registration_plate, dp.user_id as driver_user_id
         FROM trip_requests tr
         JOIN vehicles v ON v.id = tr.vehicle_id
         LEFT JOIN assignments a ON a.trip_request_id = tr.id AND a.is_current = 1
         LEFT JOIN driver_profiles dp ON dp.id = a.driver_profile_id
         WHERE tr.status IN ('PENDING_APPROVAL', 'APPROVED')`
      )
      .all() as Array<{
      id: number;
      requester_id: number;
      purpose: string;
      origin: string;
      destination: string;
      start_time: string;
      registration_plate: string;
      driver_user_id: number | null;
    }>;

    let sentCount = 0;
    for (const t of upcomingTrips) {
      sendUserNotification(db, {
        userId: t.requester_id,
        triggerType: 'BOOKING_REMINDER',
        title: 'Upcoming Vehicle Booking Reminder',
        body: `Reminder: Your booking "${t.purpose}" (${t.registration_plate}) is scheduled for ${t.start_time}.`,
        relatedEntityType: 'TRIP_REQUEST',
        relatedEntityId: t.id,
      });
      sentCount += 1;

      if (t.driver_user_id) {
        sendUserNotification(db, {
          userId: t.driver_user_id,
          triggerType: 'DISPATCH_REMINDER',
          title: 'Upcoming Dispatch Order Reminder',
          body: `Reminder: Dispatch order "${t.purpose}" (${t.origin} -> ${t.destination}) with ${t.registration_plate} starts at ${t.start_time}.`,
          relatedEntityType: 'TRIP_REQUEST',
          relatedEntityId: t.id,
        });
        sentCount += 1;
      }
    }

    recordAudit(db, req.user, 'BOOKING_REMINDERS_SENT', 'NOTIFICATION', null, null, { sentCount });
    res.json({ sentCount });
  });

  // Audit History (AUD-01 to AUD-05)
  app.get('/api/audit', requireAuth, requireRoles(['ADM', 'FM', 'HWS']), (_req: Request, res: Response) => {
    const db = getDb();
    const events = db.prepare('SELECT * FROM audit_events ORDER BY id DESC LIMIT 200').all();
    res.json({ auditEvents: events });
  });

  app.all('/api/audit/:id', requireAuth, (_req: Request, res: Response) => {
    res.status(405).json({ error: 'Audit events are immutable and cannot be modified or deleted (AUD-02)' });
  });

  // Data Import with Dry Run & Reconciliation (IMP-01 to IMP-03, TC-IMP-01)
  app.post('/api/import', requireAuth, requireRoles(['ADM']), (req: Request, res: Response) => {
    const db = getDb();
    const { dry_run, vehicles: importVehicles } = req.body ?? {};
    if (!Array.isArray(importVehicles)) {
      res.status(400).json({ error: 'vehicles array is required for import' });
      return;
    }

    const validRows: Array<Record<string, unknown>> = [];
    const invalidRows: Array<{ index: number; error: string; row: unknown }> = [];

    importVehicles.forEach((row: Record<string, unknown>, idx: number) => {
      if (!row?.registration_plate || !row?.make || !row?.model || !row?.vin || !['Gasoline', 'Electric'].includes(String(row?.energy_type))) {
        invalidRows.push({
          index: idx,
          error: 'Missing mandatory vehicle fields or invalid energy_type (must be Gasoline or Electric)',
          row,
        });
      } else {
        validRows.push(row);
      }
    });

    if (dry_run) {
      res.json({
        dryRun: true,
        sourceCount: importVehicles.length,
        validCount: validRows.length,
        invalidCount: invalidRows.length,
        importedCount: 0,
        invalidRows,
      });
      return;
    }

    let importedCount = 0;
    for (const r of validRows) {
      try {
        db.prepare(
          `INSERT INTO vehicles (registration_plate, make, model, car_type, year, vin, energy_type, seats, current_odometer, battery_percent, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Available')`
        ).run(
          String(r.registration_plate).trim(),
          String(r.make).trim(),
          String(r.model).trim(),
          String(r.car_type || 'Sedan'),
          Number(r.year || 2025),
          String(r.vin).trim(),
          String(r.energy_type),
          Number(r.seats || 5),
          Number(r.current_odometer || 0),
          r.energy_type === 'Electric' ? Number(r.battery_percent ?? 100) : null
        );
        importedCount += 1;
      } catch (e) {
        invalidRows.push({ index: -1, error: (e as Error).message, row: r });
      }
    }

    recordAudit(db, req.user, 'DATA_IMPORT_EXECUTED', 'IMPORT', null, null, {
      sourceCount: importVehicles.length,
      importedCount,
      exceptionCount: invalidRows.length,
    });

    res.json({
      dryRun: false,
      sourceCount: importVehicles.length,
      importedCount,
      exceptionCount: invalidRows.length,
      invalidRows,
    });
  });

  const appRoot = resolveAppRoot();
  const LATEST_APK_VERSION_CODE = 12;
  const LATEST_APK_VERSION_NAME = '1.9.0';
  const resolveApkPath = (): string | null => {
    const candidates = [
      path.join(appRoot, 'dist', 'GalaxyFleet.apk'),
      path.join(appRoot, 'public', 'GalaxyFleet.apk'),
      path.join(process.cwd(), 'dist', 'GalaxyFleet.apk'),
      path.join(process.cwd(), 'public', 'GalaxyFleet.apk'),
    ];
    let bestPath: string | null = null;
    let bestMtime = -1;
    for (const candidate of candidates) {
      try {
        if (fs.existsSync(candidate)) {
          const mtime = fs.statSync(candidate).mtimeMs;
          if (mtime > bestMtime) {
            bestMtime = mtime;
            bestPath = candidate;
          }
        }
      } catch {}
    }
    return bestPath;
  };

  const resolveSoundPath = (fileName: string): string | null => {
    const candidates = [
      path.join(appRoot, 'dist', 'sounds', fileName),
      path.join(appRoot, 'public', 'sounds', fileName),
      path.join(process.cwd(), 'dist', 'sounds', fileName),
      path.join(process.cwd(), 'public', 'sounds', fileName),
      path.join(appRoot, 'android', 'app', 'src', 'main', 'res', 'raw', fileName),
    ];
    return candidates.find((p) => fs.existsSync(p)) || null;
  };

  app.get('/api/app/version', (_req: Request, res: Response) => {
    const apkPath = resolveApkPath();
    const notifyPath = resolveSoundPath('fleet_notify_loud.wav');
    const urgentPath = resolveSoundPath('fleet_urgent_alarm.wav');
    const hash = crypto.createHash('sha256');
    for (const p of [notifyPath, urgentPath]) {
      if (p) {
        try {
          hash.update(fs.readFileSync(p));
        } catch {}
      }
    }
    const soundVersion = hash.digest('hex').slice(0, 12);
    let apkSize = 0;
    if (apkPath) {
      try {
        apkSize = fs.statSync(apkPath).size;
      } catch {}
    }
    const downloadUrl = `/api/app/download-apk?v=${LATEST_APK_VERSION_NAME}&c=${LATEST_APK_VERSION_CODE}`;
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.json({
      versionCode: LATEST_APK_VERSION_CODE,
      versionName: LATEST_APK_VERSION_NAME,
      apkUrl: '/GalaxyFleet.apk',
      downloadUrl,
      apkAvailable: Boolean(apkPath),
      apkSizeBytes: apkSize,
      soundVersion,
      notifySoundUrl: '/api/app/sound/notify.wav',
      urgentSoundUrl: '/api/app/sound/urgent.wav',
      releaseNotes:
        'Rilis v1.9.0: Update APK otomatis saat login + ringkasan fitur terbaru (What\'s New), pemesanan bus 3 langkah (batas H-1 14:30 WIB & pembatalan s/d 1 jam sebelum berangkat), pencarian titik jemput/turun individual dengan AI penggabungan rute terdekat, HUD navigasi multi-titik untuk pengemudi bus, serta penguatan keamanan lintas armada.',
      whatsNew: [
        {
          id: 'auto-apk-update',
          title: 'Automatic APK Update & Release Notes on Login',
          description:
            'Automatically checks and downloads the latest GalaxyFleet Android update upon sign-in while keeping your session active, and presents a clear summary of new improvements.',
        },
        {
          id: 'simple-booking-cutoff',
          title: 'Simplified 3-Tap Shuttle Booking & H-1 14:30 WIB Cut-Off',
          description:
            'Book up to 5 days in advance with closed waves automatically locked after H-1 14:30 WIB, free cancellation up to 1 hour before departure, and Emergency Production extra-time / late-booking approval.',
        },
        {
          id: 'individual-stops-ai',
          title: 'Individual Pick-Up / Drop-Off Search & Proximity AI Route Merging',
          description:
            'Search individual FM/Admin-approved main-road locations (To Work: Pick-Up -> SEIN-P; Go Home: SEIN-P -> Drop-Off) with GPS proximity AI suggestions to merge nearby routes.',
        },
        {
          id: 'driver-multistop-qr',
          title: 'Multi-Stop Bus Driver HUD, Fixed Route QR & Security Hardening',
          description:
            'Ordered PICKUP / DROP-OFF / PASS-THROUGH stop checklist with 1-tap Google Maps waypoints, <=300m approaching alerts, fixed printable Route QR posters, and stricter driver/manifest security.',
        },
      ],
    });
  });

  app.get('/api/app/sound/:kind', (req: Request, res: Response, next: NextFunction) => {
    const kind = String(req.params.kind || '').toLowerCase();
    const fileName =
      kind === 'urgent' || kind === 'urgent.wav' || kind === 'fleet_urgent_alarm.wav'
        ? 'fleet_urgent_alarm.wav'
        : kind === 'notify' || kind === 'notify.wav' || kind === 'fleet_notify_loud.wav'
        ? 'fleet_notify_loud.wav'
        : null;
    if (!fileName) {
      res.status(404).json({ error: 'Unknown alert sound asset.' });
      return;
    }
    const soundPath = resolveSoundPath(fileName);
    if (!soundPath) {
      res.status(404).json({ error: 'Alert sound asset not found on server.' });
      return;
    }
    res.setHeader('Content-Type', 'audio/wav');
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.sendFile(soundPath, (err) => {
      if (err && !res.headersSent) {
        next(err);
      }
    });
  });

  app.get(['/GalaxyFleet.apk', '/api/app/download-apk'], (req: Request, res: Response, next: NextFunction) => {
    const apkPath = resolveApkPath();
    if (!apkPath) {
      res.status(404).json({ error: 'Android APK package is not built yet on this server.' });
      return;
    }
    const isVersionedEndpoint = String(req.path || req.originalUrl || '').includes('/api/app/download-apk');
    const downloadFileName = isVersionedEndpoint ? `GalaxyFleet-v${LATEST_APK_VERSION_NAME}.apk` : 'GalaxyFleet.apk';
    res.setHeader('Content-Type', 'application/vnd.android.package-archive');
    res.setHeader('Content-Disposition', `attachment; filename="${downloadFileName}"`);
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.setHeader('X-GalaxyFleet-Version', LATEST_APK_VERSION_NAME);
    res.setHeader('X-GalaxyFleet-Version-Code', String(LATEST_APK_VERSION_CODE));
    res.sendFile(apkPath, (err) => {
      if (err && !res.headersSent) {
        next(err);
      }
    });
  });

  registerShuttleRoutes(app);
  registerBackupRoutes(app);

  // Catch-all for unknown /api routes (AUTH-01: unauthenticated requests get 401)
  app.use('/api', requireAuth, (_req: Request, res: Response) => {
    res.status(404).json({ error: 'API endpoint not found' });
  });

  // Serve built static frontend assets if dist/ exists (for local prod & preview)
  const candidateDistDir = path.join(appRoot, 'dist');
  const distDir = fs.existsSync(candidateDistDir) ? candidateDistDir : path.join(process.cwd(), 'dist');
  if (fs.existsSync(distDir)) {
    app.use(express.static(distDir, {
      setHeaders(res, filePath) {
        if (filePath.endsWith('index.html') || filePath.endsWith('sw.js')) {
          res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          res.setHeader('Pragma', 'no-cache');
          res.setHeader('Expires', '0');
        } else if (filePath.endsWith('.apk')) {
          res.setHeader('Content-Type', 'application/vnd.android.package-archive');
          res.setHeader('Content-Disposition', 'attachment; filename="GalaxyFleet.apk"');
          res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          res.setHeader('Pragma', 'no-cache');
          res.setHeader('Expires', '0');
        }
      },
    }));
    app.get(/^(?!\/api).*/, (_req: Request, res: Response, next: NextFunction) => {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
      res.sendFile(path.join(distDir, 'index.html'), (err) => {
        if (err && !res.headersSent) {
          next(err);
        }
      });
    });
  }

  // Periodic background check for 5-min reminders and 20-min auto-cancellations
  const alertTimer = setInterval(() => {
    if (!isSqlEngineReady()) return;
    try {
      checkTripAlertsAndAutoCancellations(getDb());
    } catch {}
  }, 30000);
  if (typeof alertTimer.unref === 'function') {
    alertTimer.unref();
  }

  // Global API JSON error handler: guarantees every /api error returns structured JSON (never Express default HTML 500)
  app.use('/api', (err: any, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }

    const status =
      typeof err?.status === 'number' && err.status >= 400 && err.status < 600
        ? err.status
        : typeof err?.statusCode === 'number' && err.statusCode >= 400 && err.statusCode < 600
        ? err.statusCode
        : 500;

    console.error(`[GalaxyFleet API Error] ${req.method} ${req.originalUrl} -> ${status}:`, err);

    if (err?.type === 'entity.too.large' || status === 413) {
      res.status(413).json({
        error: 'Uploaded payload exceeds the 12MB server limit. Please resize or compress your image/document.',
        code: 'PAYLOAD_TOO_LARGE',
      });
      return;
    }

    if (err?.type === 'entity.parse.failed' || (err instanceof SyntaxError && status === 400)) {
      res.status(400).json({
        error: 'Invalid JSON request payload.',
        code: 'INVALID_JSON',
      });
      return;
    }

    const message =
      typeof err?.message === 'string' && err.message.trim()
        ? err.message
        : 'Internal server error';

    res.status(status).json({
      error: message,
      ...(typeof err?.code === 'string' && err.code ? { code: err.code } : {}),
    });
  });

  app.use((err: any, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const status =
      typeof err?.status === 'number' && err.status >= 400 && err.status < 600
        ? err.status
        : typeof err?.statusCode === 'number' && err.statusCode >= 400 && err.statusCode < 600
        ? err.statusCode
        : 500;
    console.error(`[GalaxyFleet HTTP Error] ${req.method} ${req.originalUrl} -> ${status}:`, err);
    res.status(status).type('text/plain').send(status >= 500 ? 'Internal Server Error' : (err?.message || 'Request Error'));
  });

  return app;
}
