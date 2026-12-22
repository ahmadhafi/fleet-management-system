/**
 * Zero-PID (Personal Identification Data) Privacy & Anti-Prototype-Pollution Guard.
 *
 * Ensures GalaxyFleet complies with strict no-DPA/no-MSA privacy posture:
 * - Zero personal contact data (email, phone number, WhatsApp, license number) leaked in API responses.
 * - Accounts carry only `nickname` + `group_username`.
 * - Department names are masked (e.g., "Purchasing G" -> "Pu******ng G") for all roles EXCEPT
 *   System Admin (ADM), Fleet Manager (FM), and Head of WS (HWS).
 * - Strips prototype-pollution keys (`__proto__`, `constructor`, `prototype`) from inbound payloads.
 */

import type { NextFunction, Request, Response } from 'express';
import type { AuthenticatedUser } from './auth.ts';

export function canSeeUnmaskedDepartment(user: AuthenticatedUser | null | undefined): boolean {
  if (!user) return false;
  return user.role === 'ADM' || user.role === 'FM' || user.role === 'HWS';
}

/**
 * Masks a department name while preserving recognizable structure without leaking full group identity.
 * Example: "Purchasing G" -> "Pu******ng G"
 */
export function maskDepartmentName(raw: string | null | undefined): string {
  const clean = String(raw || '').trim();
  if (!clean) return '';

  return clean
    .split(/\s+/)
    .map((token) => {
      // Preserve single-character suffix/connectors such as "G" or "&"
      if (token.length <= 1 || token === '&' || token === '-') return token;
      if (token.length === 2) return `${token[0]}*`;
      if (token.length <= 4) return `${token[0]}***${token.slice(-1)}`;
      // Length >= 5: keep first 2 chars + asterisks (min 4, exact len-4 for >=8 like "Purchasing" -> "Pu******ng") + last 2 chars
      const starCount = Math.max(4, token.length - 4);
      return `${token.slice(0, 2)}${'*'.repeat(starCount)}${token.slice(-2)}`;
    })
    .join(' ');
}

const PID_NULL_KEYS = new Set([
  'contact_number',
  'email',
  'phone',
  'driver_phone',
  'assigned_driver_phone',
  'default_driver_phone',
  'passenger_phone',
  'requester_contact',
  'resolved_phone',
  'stored_phone',
  'pic_phone',
  'whatsapp',
  'whatsapp_number',
  'whatsapp_url',
  'admin_whatsapp_url',
]);

const DEPT_NAME_KEYS = new Set([
  'department_name',
  'passenger_department',
  'requester_department',
  'dept_name',
]);

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Recursively strips prototype-pollution keys (`__proto__`, `constructor`, `prototype`) in-place. */
export function stripDangerousKeys(value: unknown, depth = 0): void {
  if (depth > 12 || value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) stripDangerousKeys(item, depth + 1);
    return;
  }
  const obj = value as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (DANGEROUS_KEYS.has(key)) {
      delete obj[key];
    } else {
      stripDangerousKeys(obj[key], depth + 1);
    }
  }
}

/**
 * Recursively enforces Zero-PID sanitization on outbound API JSON payloads:
 * - Removes/nulls personal contact fields (email, phone, WhatsApp) everywhere.
 * - Masks department names (`Purchasing G` -> `Pu******ng G`) for all non-privileged roles
 *   (only System Admin, FM, and HWS see unmasked passenger/account department names).
 * - Hides sensitive driver compliance fields (`home_address`, `licence_number`) from non-privileged roles.
 */
export function sanitizeZeroPidPayload(
  value: unknown,
  allowUnmaskedDept: boolean,
  depth = 0
): unknown {
  if (depth > 14 || value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (value instanceof Date || Buffer.isBuffer(value)) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeZeroPidPayload(item, allowUnmaskedDept, depth + 1));
  }

  const input = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};

  for (const [key, val] of Object.entries(input)) {
    if (DANGEROUS_KEYS.has(key)) continue;

    if (PID_NULL_KEYS.has(key)) {
      out[key] = null;
      continue;
    }

    if (!allowUnmaskedDept && DEPT_NAME_KEYS.has(key) && typeof val === 'string' && val.trim()) {
      out[key] = maskDepartmentName(val);
      continue;
    }

    // Never expose driver home_address or licence_number to non-privileged callers
    if (!allowUnmaskedDept && (key === 'home_address' || key === 'licence_number' || key === 'license_number')) {
      out[key] = null;
      continue;
    }

    out[key] = sanitizeZeroPidPayload(val, allowUnmaskedDept, depth + 1);
  }

  return out;
}

/** Express middleware: blocks prototype pollution on inbound body/query & scrubs PID on outbound JSON. */
export function securityAndZeroPidMiddleware(req: Request, res: Response, next: NextFunction): void {
  if (req.body && typeof req.body === 'object') {
    stripDangerousKeys(req.body);
  }
  if (req.query && typeof req.query === 'object') {
    stripDangerousKeys(req.query);
  }

  const reqPath = String(req.originalUrl || req.path || '');
  // Public registration group dropdown & department catalog list must keep readable department names for selection
  const isStaticDeptCatalog =
    req.method === 'GET' &&
    (reqPath.startsWith('/api/public/groups') || reqPath === '/api/departments' || reqPath.startsWith('/api/departments?'));

  if (reqPath.startsWith('/api') && !isStaticDeptCatalog) {
    const origJson = res.json.bind(res);
    res.json = ((body: unknown) => {
      const allowUnmasked = canSeeUnmaskedDepartment(req.user);
      const cleanBody = sanitizeZeroPidPayload(body, allowUnmasked);
      return origJson(cleanBody);
    }) as Response['json'];
  }

  next();
}
