import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDatabaseEngine, type SqliteDatabaseEngine } from './sqlite-compat.ts';
import {
  DEFAULT_SHUTTLE_BUSES,
  DEFAULT_SHUTTLE_CORRIDORS,
  DEFAULT_SHUTTLE_STOPS,
} from '../utils/shuttleCatalog.ts';

export type AppDatabase = SqliteDatabaseEngine;

export function resolveAppRoot(): string {
  if (process.env.APP_ROOT && fs.existsSync(process.env.APP_ROOT)) {
    return path.resolve(process.env.APP_ROOT);
  }
  let moduleDir = '';
  try {
    if (typeof __dirname === 'string' && __dirname) {
      moduleDir = __dirname;
    } else if (typeof import.meta !== 'undefined' && import.meta.url) {
      moduleDir = path.dirname(fileURLToPath(import.meta.url));
    }
  } catch {
    // ignore resolution error
  }
  const candidates: string[] = [];
  if (moduleDir) {
    const base = path.basename(moduleDir);
    if (base === 'dist-server') {
      candidates.push(path.resolve(moduleDir, '..'));
    } else if (base === 'server' && path.basename(path.dirname(moduleDir)) === 'src') {
      candidates.push(path.resolve(moduleDir, '..', '..'));
    }
    candidates.push(
      path.resolve(moduleDir, '..'),
      path.resolve(moduleDir, '..', '..'),
      moduleDir
    );
  }
  candidates.push(process.cwd());

  for (const dir of candidates) {
    if (
      fs.existsSync(path.join(dir, 'app.js')) ||
      fs.existsSync(path.join(dir, 'package.json')) ||
      fs.existsSync(path.join(dir, 'dist'))
    ) {
      return dir;
    }
  }
  return process.cwd();
}

export function hashPassword(password: string, salt = crypto.randomBytes(16).toString('hex')): string {
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  try {
    const [salt, key] = String(storedHash || '').split(':');
    if (!salt || !key) return false;
    const derived = crypto.scryptSync(password, salt, 64);
    const keyBuf = Buffer.from(key, 'hex');
    if (keyBuf.length !== derived.length) return false;
    return crypto.timingSafeEqual(keyBuf, derived);
  } catch {
    return false;
  }
}

export function runInTransaction<T>(db: AppDatabase, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore rollback error
    }
    throw err;
  }
}

let dbInstance: AppDatabase | null = null;
let currentDbPath: string = '';

export function getDbFilePath(): string {
  return currentDbPath || process.env.DB_PATH || path.join(resolveAppRoot(), 'data', 'fleet-management-v2.db');
}

export function getDb(customPath?: string): AppDatabase {
  if (dbInstance && !customPath) return dbInstance;

  const resolvedPath =
    customPath ||
    process.env.DB_PATH ||
    path.join(resolveAppRoot(), 'data', 'fleet-management-v2.db');
  currentDbPath = resolvedPath;

  if (resolvedPath !== ':memory:') {
    const dir = path.dirname(resolvedPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  const db = createDatabaseEngine(resolvedPath);
  let walEnabled = false;
  if (resolvedPath !== ':memory:') {
    try {
      db.exec('PRAGMA journal_mode = WAL;');
      db.exec('PRAGMA synchronous = NORMAL;');
      walEnabled = true;
    } catch {
      try {
        db.exec('PRAGMA journal_mode = DELETE;');
        db.exec('PRAGMA synchronous = FULL;');
      } catch {
        // ignore if engine does not use journal PRAGMAs
      }
    }
  }
  try {
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec('PRAGMA busy_timeout = 10000;');
  } catch {
    // ignore pragma warnings
  }

  try {
    initializeSchema(db);
    seedDatabaseIfEmpty(db);
  } catch (initErr) {
    if (walEnabled && resolvedPath !== ':memory:') {
      // Some shared hosting filesystems (NFS/CageFS) allow WAL pragma but fail on -shm mmap during writes
      console.warn('[GalaxyFleet DB] Retrying initialization with journal_mode = DELETE:', (initErr as Error).message);
      try {
        db.exec('PRAGMA journal_mode = DELETE;');
        db.exec('PRAGMA synchronous = FULL;');
        initializeSchema(db);
        seedDatabaseIfEmpty(db);
      } catch (retryErr) {
        try {
          db.close();
        } catch {}
        throw retryErr;
      }
    } else {
      try {
        db.close();
      } catch {}
      throw initErr;
    }
  }

  if (!customPath) {
    dbInstance = db;
  }
  return db;
}

export function checkpointDb(): void {
  if (!dbInstance) return;
  try {
    dbInstance.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  } catch {
    // ignore if journal_mode is DELETE
  }
}

export function flushAndCloseDb(): void {
  if (!dbInstance) return;
  try {
    dbInstance.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  } catch {
    // ignore if not in WAL mode
  }
  try {
    dbInstance.close();
  } catch {
    // ignore close errors
  }
  dbInstance = null;
}

export function resetDbForTesting(customPath = ':memory:', includeTestFixtures = true): AppDatabase {
  flushAndCloseDb();
  dbInstance = getDb(customPath);
  if (includeTestFixtures) {
    seedTestFixturesForVitest(dbInstance);
  }
  return dbInstance;
}

function initializeSchema(db: AppDatabase) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS departments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      code TEXT NOT NULL UNIQUE,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nickname TEXT NOT NULL,
      group_username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('ADM', 'FM', 'HWS', 'DRV', 'EMP')),
      is_department_admin INTEGER NOT NULL DEFAULT 0,
      department_id INTEGER NOT NULL REFERENCES departments(id),
      approval_status TEXT NOT NULL DEFAULT 'PENDING_APPROVAL' CHECK (approval_status IN ('PENDING_APPROVAL', 'APPROVED', 'REJECTED')),
      approved_by INTEGER REFERENCES users(id),
      approved_at TEXT,
      rejection_reason TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      contact_number TEXT,
      photo_url TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id),
      created_at INTEGER NOT NULL,
      last_active_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      revoked INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS vehicles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      registration_plate TEXT NOT NULL UNIQUE,
      make TEXT NOT NULL,
      model TEXT NOT NULL,
      car_type TEXT NOT NULL DEFAULT 'Sedan',
      year INTEGER NOT NULL DEFAULT 2025,
      vin TEXT NOT NULL UNIQUE,
      energy_type TEXT NOT NULL CHECK (energy_type IN ('Gasoline', 'Electric')),
      seats INTEGER NOT NULL DEFAULT 5,
      current_odometer INTEGER NOT NULL DEFAULT 0,
      battery_percent INTEGER,
      status TEXT NOT NULL DEFAULT 'Available' CHECK (status IN ('Available', 'Standby', 'In Maintenance', 'Deactivated', 'Retired')),
      standby_reason TEXT,
      last_parking_spot TEXT DEFAULT 'HQ Main Lot',
      default_driver_id INTEGER REFERENCES driver_profiles(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS driver_profiles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL UNIQUE REFERENCES users(id),
      full_name TEXT NOT NULL,
      licence_number TEXT NOT NULL UNIQUE,
      licence_class TEXT NOT NULL DEFAULT 'A',
      licence_expiry TEXT NOT NULL,
      contact_number TEXT NOT NULL,
      availability_status TEXT NOT NULL DEFAULT 'Active' CHECK (availability_status IN ('Active', 'On Leave', 'Inactive')),
      photo_url TEXT,
      petty_cash_balance REAL NOT NULL DEFAULT 2500000,
      weekly_operational_budget REAL NOT NULL DEFAULT 2500000,
      home_address TEXT,
      home_lat REAL,
      home_lon REAL,
      home_verified INTEGER NOT NULL DEFAULT 0,
      commute_status TEXT NOT NULL DEFAULT 'OFFLINE',
      last_commute_in_at TEXT,
      last_commute_out_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS trip_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      requester_id INTEGER NOT NULL REFERENCES users(id),
      department_id INTEGER NOT NULL REFERENCES departments(id),
      vehicle_id INTEGER NOT NULL REFERENCES vehicles(id),
      preferred_driver_id INTEGER REFERENCES driver_profiles(id),
      passenger_nickname TEXT,
      passengers_json TEXT,
      purpose TEXT NOT NULL,
      origin TEXT NOT NULL,
      destination TEXT NOT NULL,
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      passenger_count INTEGER NOT NULL DEFAULT 1,
      notes TEXT,
      status TEXT NOT NULL DEFAULT 'PENDING_APPROVAL' CHECK (status IN ('PENDING_APPROVAL', 'APPROVED', 'IN_PROGRESS', 'COMPLETED', 'REJECTED', 'CANCELLED')),
      start_odometer INTEGER,
      start_odometer_photo_url TEXT,
      start_odometer_time TEXT,
      end_odometer INTEGER,
      end_odometer_photo_url TEXT,
      end_odometer_time TEXT,
      distance_km INTEGER,
      actual_start_time TEXT,
      actual_end_time TEXT,
      parking_return_note TEXT,
      is_urgent INTEGER NOT NULL DEFAULT 0,
      urgent_reason TEXT,
      reservation_type TEXT NOT NULL DEFAULT 'ONE_WAY',
      return_pickup_time TEXT,
      passenger_boarded_at TEXT,
      last_reminder_sent_at TEXT,
      last_driver_reminder_stage INTEGER NOT NULL DEFAULT 0,
      last_approval_reminder_at TEXT,
      commute_type TEXT,
      gps_verified INTEGER NOT NULL DEFAULT 0,
      gps_verification_note TEXT,
      commute_start_lat REAL,
      commute_start_lon REAL,
      commute_end_lat REAL,
      commute_end_lon REAL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS approval_decisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      trip_request_id INTEGER NOT NULL REFERENCES trip_requests(id),
      decider_id INTEGER NOT NULL REFERENCES users(id),
      decider_role TEXT NOT NULL,
      decision TEXT NOT NULL CHECK (decision IN ('APPROVED', 'REJECTED')),
      reason TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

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

    CREATE TABLE IF NOT EXISTS bookings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      trip_request_id INTEGER REFERENCES trip_requests(id),
      vehicle_id INTEGER NOT NULL REFERENCES vehicles(id),
      booked_by INTEGER NOT NULL REFERENCES users(id),
      purpose TEXT NOT NULL,
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      buffer_minutes INTEGER NOT NULL DEFAULT 15,
      recurrence_group_id TEXT,
      status TEXT NOT NULL DEFAULT 'PENDING_APPROVAL' CHECK (status IN ('PENDING_APPROVAL', 'ACTIVE', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED')),
      cancellation_reason TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS booking_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      booking_id INTEGER NOT NULL REFERENCES bookings(id),
      changed_by INTEGER NOT NULL REFERENCES users(id),
      action TEXT NOT NULL,
      previous_values_json TEXT NOT NULL,
      new_values_json TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS assignments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      trip_request_id INTEGER REFERENCES trip_requests(id),
      booking_id INTEGER REFERENCES bookings(id),
      vehicle_id INTEGER NOT NULL REFERENCES vehicles(id),
      driver_profile_id INTEGER NOT NULL REFERENCES driver_profiles(id),
      assigned_by INTEGER NOT NULL REFERENCES users(id),
      reason TEXT NOT NULL DEFAULT 'Initial dispatch assignment',
      effective_start TEXT NOT NULL,
      effective_end TEXT NOT NULL,
      is_current INTEGER NOT NULL DEFAULT 1,
      acknowledged_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TRIGGER IF NOT EXISTS prevent_assignment_delete
    BEFORE DELETE ON assignments
    BEGIN
      SELECT RAISE(ABORT, 'Assignment records are append-only and cannot be deleted (ASN-04)');
    END;

    CREATE TABLE IF NOT EXISTS trip_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      trip_request_id INTEGER NOT NULL REFERENCES trip_requests(id),
      assignment_id INTEGER REFERENCES assignments(id),
      driver_user_id INTEGER NOT NULL REFERENCES users(id),
      event_type TEXT NOT NULL CHECK (event_type IN ('ACKNOWLEDGED', 'TRIP_STARTED', 'ODOMETER_LOGGED', 'BATTERY_LOGGED', 'INSPECTION_SUBMITTED', 'DAMAGE_REPORTED', 'TRIP_COMPLETED', 'CORRECTION')),
      odometer_km INTEGER,
      battery_percent INTEGER,
      notes TEXT,
      payload_json TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TRIGGER IF NOT EXISTS prevent_trip_event_mutation
    BEFORE UPDATE ON trip_events
    BEGIN
      SELECT RAISE(ABORT, 'Trip events are append-only and cannot be modified (TRP-10)');
    END;

    CREATE TABLE IF NOT EXISTS fuel_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      vehicle_id INTEGER NOT NULL REFERENCES vehicles(id),
      trip_request_id INTEGER REFERENCES trip_requests(id),
      recorded_by INTEGER NOT NULL REFERENCES users(id),
      date_time TEXT NOT NULL,
      litres REAL NOT NULL CHECK (litres > 0),
      cost REAL NOT NULL CHECK (cost >= 0),
      odometer_km INTEGER NOT NULL CHECK (odometer_km >= 0),
      station TEXT,
      receipt_document_id INTEGER,
      override_reason TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS ev_charging_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      vehicle_id INTEGER NOT NULL REFERENCES vehicles(id),
      trip_request_id INTEGER REFERENCES trip_requests(id),
      recorded_by INTEGER NOT NULL REFERENCES users(id),
      date_time TEXT NOT NULL,
      kwh_added REAL NOT NULL CHECK (kwh_added > 0),
      cost REAL NOT NULL CHECK (cost >= 0),
      battery_start_pct INTEGER NOT NULL CHECK (battery_start_pct >= 0 AND battery_start_pct <= 100),
      battery_end_pct INTEGER NOT NULL CHECK (battery_end_pct >= 0 AND battery_end_pct <= 100),
      odometer_km INTEGER NOT NULL DEFAULT 0,
      station TEXT,
      receipt_document_id INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS maintenance_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      vehicle_id INTEGER NOT NULL REFERENCES vehicles(id),
      recorded_by INTEGER NOT NULL REFERENCES users(id),
      maintenance_type TEXT NOT NULL,
      applicable_energy_type TEXT NOT NULL DEFAULT 'Both' CHECK (applicable_energy_type IN ('Gasoline', 'Electric', 'Both')),
      service_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      odometer_km INTEGER NOT NULL DEFAULT 0,
      provider TEXT NOT NULL,
      cost REAL NOT NULL CHECK (cost >= 0),
      status TEXT NOT NULL DEFAULT 'Scheduled' CHECK (status IN ('Scheduled', 'In Progress', 'Completed')),
      blocks_availability INTEGER NOT NULL DEFAULT 1,
      next_due_date TEXT,
      next_due_odometer_km INTEGER,
      notes TEXT,
      document_id INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS expenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      vehicle_id INTEGER NOT NULL REFERENCES vehicles(id),
      trip_request_id INTEGER REFERENCES trip_requests(id),
      submitted_by INTEGER NOT NULL REFERENCES users(id),
      driver_profile_id INTEGER REFERENCES driver_profiles(id),
      date_time TEXT NOT NULL,
      category TEXT NOT NULL CHECK (category IN ('Parking', 'Toll', 'Gas', 'Charging', 'Gasoline', 'EV Charging', 'Car Care', 'Maintenance', 'Service', 'Cleaning', 'Accessories', 'Other')),
      amount REAL NOT NULL CHECK (amount > 0),
      submitted_amount REAL,
      fare_assigned_amount REAL,
      fare_assigned_by INTEGER REFERENCES users(id),
      fare_assigned_by_name TEXT,
      fare_assigned_at TEXT,
      fare_assignment_required INTEGER NOT NULL DEFAULT 0,
      description TEXT NOT NULL,
      payment_source TEXT NOT NULL DEFAULT 'OPERATIONAL_FUNDS',
      no_receipt INTEGER NOT NULL DEFAULT 0,
      is_scanned INTEGER NOT NULL DEFAULT 0,
      receipt_document_id INTEGER,
      receipt_data_url TEXT,
      receipt_filename TEXT,
      approval_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (approval_status IN ('PENDING', 'APPROVED', 'REJECTED')),
      reimbursement_status TEXT NOT NULL DEFAULT 'NOT_APPLICABLE' CHECK (reimbursement_status IN ('NOT_APPLICABLE', 'PENDING', 'REIMBURSED')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS expense_decisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      expense_id INTEGER NOT NULL REFERENCES expenses(id),
      decider_id INTEGER NOT NULL REFERENCES users(id),
      decision TEXT NOT NULL CHECK (decision IN ('APPROVED', 'REJECTED', 'REIMBURSED')),
      reason TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entity_type TEXT NOT NULL CHECK (entity_type IN ('VEHICLE', 'DRIVER', 'FUEL', 'EV', 'EXPENSE', 'DAMAGE', 'MAINTENANCE')),
      entity_id INTEGER NOT NULL,
      doc_type TEXT NOT NULL CHECK (doc_type IN ('Registration', 'Insurance', 'Inspection', 'Driver Licence', 'Receipt', 'Damage Photo', 'Other')),
      file_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      content_base64 TEXT NOT NULL,
      expiry_date TEXT,
      is_personal_restricted INTEGER NOT NULL DEFAULT 0,
      version_number INTEGER NOT NULL DEFAULT 1,
      replaced_by_id INTEGER REFERENCES documents(id),
      uploaded_by INTEGER NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS location_reports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      driver_profile_id INTEGER NOT NULL REFERENCES driver_profiles(id),
      driver_user_id INTEGER NOT NULL REFERENCES users(id),
      vehicle_id INTEGER REFERENCES vehicles(id),
      assignment_id INTEGER REFERENCES assignments(id),
      latitude REAL,
      longitude REAL,
      accuracy_meters REAL,
      capture_time TEXT NOT NULL,
      server_receipt_time TEXT NOT NULL,
      permission_state TEXT NOT NULL DEFAULT 'GRANTED' CHECK (permission_state IN ('GRANTED', 'DENIED', 'UNAVAILABLE')),
      phone_state TEXT DEFAULT 'FOREGROUND',
      is_flagged_implausible INTEGER NOT NULL DEFAULT 0,
      flag_reason TEXT
    );

    CREATE TRIGGER IF NOT EXISTS prevent_location_report_update
    BEFORE UPDATE ON location_reports
    BEGIN
      SELECT RAISE(ABORT, 'Location reports are append-only and cannot be updated (GPS-09)');
    END;

    CREATE TABLE IF NOT EXISTS user_locations (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      latitude REAL NOT NULL CHECK (latitude >= -90 AND latitude <= 90),
      longitude REAL NOT NULL CHECK (longitude >= -180 AND longitude <= 180),
      accuracy_meters REAL,
      address_label TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      trigger_type TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      related_entity_type TEXT,
      related_entity_id INTEGER,
      channel TEXT NOT NULL DEFAULT 'IN_APP_AND_PUSH',
      delivery_status TEXT NOT NULL DEFAULT 'DELIVERED',
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS negotiation_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      trip_request_id INTEGER NOT NULL REFERENCES trip_requests(id) ON DELETE CASCADE,
      notification_id INTEGER REFERENCES notifications(id) ON DELETE SET NULL,
      action_type TEXT NOT NULL CHECK (action_type IN ('HITCHHIKE', 'REQUEST_CANCEL')),
      requester_user_id INTEGER NOT NULL REFERENCES users(id),
      holder_user_id INTEGER NOT NULL REFERENCES users(id),
      passenger_nickname TEXT,
      origin TEXT,
      destination TEXT,
      purpose TEXT,
      message TEXT,
      status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'ACCEPTED', 'REJECTED')),
      decided_by INTEGER REFERENCES users(id),
      decided_at TEXT,
      transferred_trip_id INTEGER REFERENCES trip_requests(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS password_reset_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      group_username TEXT NOT NULL,
      contact_number TEXT NOT NULL,
      notes TEXT,
      status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'COMPLETED', 'DISMISSED')),
      handled_by INTEGER REFERENCES users(id),
      handled_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      endpoint TEXT NOT NULL UNIQUE,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      user_agent TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS audit_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor_user_id INTEGER,
      actor_username TEXT,
      actor_role TEXT,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT,
      previous_values_json TEXT,
      new_values_json TEXT,
      metadata_json TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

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

    CREATE TABLE IF NOT EXISTS system_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS report_approvals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      period_type TEXT NOT NULL CHECK (period_type IN ('WEEKLY', 'MONTHLY')),
      period_key TEXT NOT NULL UNIQUE,
      period_label TEXT NOT NULL,
      period_start TEXT NOT NULL,
      period_end TEXT NOT NULL,
      summary_json TEXT NOT NULL DEFAULT '{}',
      fm_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (fm_status IN ('PENDING', 'APPROVED', 'REJECTED')),
      fm_user_id INTEGER REFERENCES users(id),
      fm_approved_by_name TEXT,
      fm_approved_at TEXT,
      fm_notes TEXT,
      fm_signature_hash TEXT,
      hws_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (hws_status IN ('PENDING', 'APPROVED', 'REJECTED')),
      hws_user_id INTEGER REFERENCES users(id),
      hws_approved_by_name TEXT,
      hws_approved_at TEXT,
      hws_notes TEXT,
      hws_signature_hash TEXT,
      overall_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (overall_status IN ('PENDING', 'PARTIALLY_APPROVED', 'APPROVED', 'REJECTED')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  try {
    db.exec('ALTER TABLE vehicles ADD COLUMN default_driver_id INTEGER REFERENCES driver_profiles(id);');
  } catch {}
  try {
    db.exec('ALTER TABLE trip_requests ADD COLUMN passenger_nickname TEXT;');
  } catch {}
  try {
    db.exec('ALTER TABLE trip_requests ADD COLUMN passengers_json TEXT;');
  } catch {}
  try {
    db.exec('ALTER TABLE expenses ADD COLUMN receipt_data_url TEXT;');
  } catch {}
  try {
    db.exec('ALTER TABLE expenses ADD COLUMN receipt_filename TEXT;');
  } catch {}
  try {
    db.exec('ALTER TABLE trip_requests ADD COLUMN start_odometer_photo_url TEXT;');
  } catch {}
  try {
    db.exec('ALTER TABLE trip_requests ADD COLUMN start_odometer_time TEXT;');
  } catch {}
  try {
    db.exec('ALTER TABLE trip_requests ADD COLUMN end_odometer_photo_url TEXT;');
  } catch {}
  try {
    db.exec('ALTER TABLE trip_requests ADD COLUMN end_odometer_time TEXT;');
  } catch {}
  try {
    db.exec('ALTER TABLE driver_profiles ADD COLUMN photo_url TEXT;');
  } catch {}
  try {
    db.exec('ALTER TABLE users ADD COLUMN contact_number TEXT;');
  } catch {}
  try {
    db.exec('ALTER TABLE users ADD COLUMN photo_url TEXT;');
  } catch {}
  try {
    db.exec('ALTER TABLE trip_requests ADD COLUMN is_urgent INTEGER NOT NULL DEFAULT 0;');
  } catch {}
  try {
    db.exec('ALTER TABLE trip_requests ADD COLUMN urgent_reason TEXT;');
  } catch {}
  try {
    db.exec("ALTER TABLE trip_requests ADD COLUMN reservation_type TEXT NOT NULL DEFAULT 'ONE_WAY';");
  } catch {}
  try {
    db.exec('ALTER TABLE trip_requests ADD COLUMN return_pickup_time TEXT;');
  } catch {}
  try {
    db.exec('ALTER TABLE trip_requests ADD COLUMN passenger_boarded_at TEXT;');
  } catch {}
  try {
    db.exec('ALTER TABLE trip_requests ADD COLUMN last_reminder_sent_at TEXT;');
  } catch {}
  try {
    db.exec('ALTER TABLE trip_requests ADD COLUMN last_driver_reminder_stage INTEGER NOT NULL DEFAULT 0;');
  } catch {}
  try {
    db.exec('ALTER TABLE trip_requests ADD COLUMN last_approval_reminder_at TEXT;');
  } catch {}
  try {
    db.exec('ALTER TABLE trip_requests ADD COLUMN origin_lat REAL;');
  } catch {}
  try {
    db.exec('ALTER TABLE trip_requests ADD COLUMN origin_lon REAL;');
  } catch {}
  try {
    db.exec('ALTER TABLE trip_requests ADD COLUMN dest_lat REAL;');
  } catch {}
  try {
    db.exec('ALTER TABLE trip_requests ADD COLUMN dest_lon REAL;');
  } catch {}
  try {
    db.exec('ALTER TABLE driver_profiles ADD COLUMN petty_cash_balance REAL NOT NULL DEFAULT 500000;');
  } catch {}
  try {
    db.exec('ALTER TABLE driver_profiles ADD COLUMN home_address TEXT;');
  } catch {}
  try {
    db.exec('ALTER TABLE driver_profiles ADD COLUMN home_lat REAL;');
  } catch {}
  try {
    db.exec('ALTER TABLE driver_profiles ADD COLUMN home_lon REAL;');
  } catch {}
  try {
    db.exec('ALTER TABLE driver_profiles ADD COLUMN home_verified INTEGER NOT NULL DEFAULT 0;');
  } catch {}
  try {
    db.exec("ALTER TABLE driver_profiles ADD COLUMN commute_status TEXT NOT NULL DEFAULT 'OFFLINE';");
  } catch {}
  try {
    db.exec('ALTER TABLE driver_profiles ADD COLUMN last_commute_in_at TEXT;');
  } catch {}
  try {
    db.exec('ALTER TABLE driver_profiles ADD COLUMN last_commute_out_at TEXT;');
  } catch {}
  try {
    db.exec('ALTER TABLE trip_requests ADD COLUMN commute_type TEXT;');
  } catch {}
  try {
    db.exec('ALTER TABLE trip_requests ADD COLUMN gps_verified INTEGER NOT NULL DEFAULT 0;');
  } catch {}
  try {
    db.exec('ALTER TABLE trip_requests ADD COLUMN gps_verification_note TEXT;');
  } catch {}
  try {
    db.exec('ALTER TABLE trip_requests ADD COLUMN commute_start_lat REAL;');
  } catch {}
  try {
    db.exec('ALTER TABLE trip_requests ADD COLUMN commute_start_lon REAL;');
  } catch {}
  try {
    db.exec('ALTER TABLE trip_requests ADD COLUMN commute_end_lat REAL;');
  } catch {}
  try {
    db.exec('ALTER TABLE trip_requests ADD COLUMN commute_end_lon REAL;');
  } catch {}
  try {
    db.exec('ALTER TABLE negotiation_requests ADD COLUMN origin TEXT;');
  } catch {}
  try {
    db.exec('ALTER TABLE negotiation_requests ADD COLUMN purpose TEXT;');
  } catch {}
  try {
    db.exec("ALTER TABLE expenses ADD COLUMN payment_source TEXT NOT NULL DEFAULT 'PETTY_CASH';");
  } catch {}
  try {
    db.exec('ALTER TABLE expenses ADD COLUMN driver_profile_id INTEGER REFERENCES driver_profiles(id);');
  } catch {}
  try {
    db.exec('ALTER TABLE expenses ADD COLUMN no_receipt INTEGER NOT NULL DEFAULT 0;');
  } catch {}
  try {
    db.exec('ALTER TABLE expenses ADD COLUMN is_scanned INTEGER NOT NULL DEFAULT 0;');
  } catch {}
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS driver_home_change_requests (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        driver_profile_id INTEGER NOT NULL REFERENCES driver_profiles(id),
        requested_by_user_id INTEGER NOT NULL REFERENCES users(id),
        request_type TEXT NOT NULL DEFAULT 'REGISTER' CHECK (request_type IN ('REGISTER', 'CHANGE')),
        old_home_address TEXT,
        old_home_lat REAL,
        old_home_lon REAL,
        new_home_address TEXT NOT NULL,
        new_home_lat REAL NOT NULL,
        new_home_lon REAL NOT NULL,
        reason TEXT,
        fm_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (fm_status IN ('PENDING', 'APPROVED', 'REJECTED')),
        fm_user_id INTEGER REFERENCES users(id),
        fm_by_name TEXT,
        fm_decided_at TEXT,
        fm_notes TEXT,
        hws_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (hws_status IN ('PENDING', 'APPROVED', 'REJECTED')),
        hws_user_id INTEGER REFERENCES users(id),
        hws_by_name TEXT,
        hws_decided_at TEXT,
        hws_notes TEXT,
        overall_status TEXT NOT NULL DEFAULT 'PENDING_FM' CHECK (overall_status IN ('PENDING_FM', 'PENDING_HWS', 'APPROVED', 'REJECTED')),
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);
  } catch {}
  // Executive Standby / Special Driver Block & Flexible Expense Limit columns
  try {
    db.exec('ALTER TABLE driver_profiles ADD COLUMN is_standby_blocked INTEGER NOT NULL DEFAULT 0;');
  } catch {}
  try {
    db.exec('ALTER TABLE driver_profiles ADD COLUMN standby_purpose TEXT;');
  } catch {}
  try {
    db.exec('ALTER TABLE driver_profiles ADD COLUMN standby_expense_limit REAL NOT NULL DEFAULT 0;');
  } catch {}
  try {
    db.exec('ALTER TABLE driver_profiles ADD COLUMN standby_request_id INTEGER;');
  } catch {}
  try {
    db.exec('ALTER TABLE driver_profiles ADD COLUMN standby_started_at TEXT;');
  } catch {}
  try {
    db.exec('ALTER TABLE driver_profiles ADD COLUMN standby_until TEXT;');
  } catch {}
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS driver_standby_requests (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        driver_profile_id INTEGER NOT NULL REFERENCES driver_profiles(id),
        vehicle_id INTEGER REFERENCES vehicles(id),
        requested_by_user_id INTEGER NOT NULL REFERENCES users(id),
        requested_by_name TEXT NOT NULL,
        purpose TEXT NOT NULL,
        expense_limit REAL NOT NULL DEFAULT 0,
        start_time TEXT,
        end_time TEXT,
        notes TEXT,
        status TEXT NOT NULL DEFAULT 'PENDING_HWS' CHECK (status IN ('PENDING_HWS', 'ACTIVE', 'REJECTED', 'RELEASED')),
        hws_user_id INTEGER REFERENCES users(id),
        hws_by_name TEXT,
        hws_decided_at TEXT,
        hws_notes TEXT,
        released_by_user_id INTEGER REFERENCES users(id),
        released_by_name TEXT,
        released_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);
  } catch {}
  try {
    db.exec('ALTER TABLE expenses ADD COLUMN standby_request_id INTEGER REFERENCES driver_standby_requests(id);');
  } catch {}
  try {
    db.exec('ALTER TABLE expenses ADD COLUMN standby_purpose TEXT;');
  } catch {}
  try {
    db.exec('ALTER TABLE expenses ADD COLUMN is_over_limit INTEGER NOT NULL DEFAULT 0;');
  } catch {}
  try {
    db.exec('ALTER TABLE expenses ADD COLUMN over_limit_amount REAL NOT NULL DEFAULT 0;');
  } catch {}
  try {
    db.exec('ALTER TABLE expenses ADD COLUMN requires_hws_approval INTEGER NOT NULL DEFAULT 0;');
  } catch {}
  try {
    db.exec('ALTER TABLE expenses ADD COLUMN hws_approval_status TEXT;');
  } catch {}
  try {
    db.exec('ALTER TABLE expenses ADD COLUMN hws_approved_by INTEGER REFERENCES users(id);');
  } catch {}
  try {
    db.exec('ALTER TABLE expenses ADD COLUMN hws_approved_by_name TEXT;');
  } catch {}
  try {
    db.exec('ALTER TABLE expenses ADD COLUMN hws_approved_at TEXT;');
  } catch {}
  try {
    db.exec('ALTER TABLE expenses ADD COLUMN hws_notes TEXT;');
  } catch {}
  // Safely widen expenses.category CHECK constraint on existing databases to support Car Care & Maintenance
  try {
    const expTableDef = db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'expenses'")
      .get() as { sql?: string } | undefined;
    if (expTableDef?.sql && (!expTableDef.sql.includes("'Maintenance'") || !expTableDef.sql.includes("'Car Care'"))) {
      db.exec('PRAGMA foreign_keys = OFF;');
      db.exec(`
        CREATE TABLE expenses_migrated (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          vehicle_id INTEGER NOT NULL REFERENCES vehicles(id),
          trip_request_id INTEGER REFERENCES trip_requests(id),
          submitted_by INTEGER NOT NULL REFERENCES users(id),
          driver_profile_id INTEGER REFERENCES driver_profiles(id),
          date_time TEXT NOT NULL,
          category TEXT NOT NULL CHECK (category IN ('Parking', 'Toll', 'Gas', 'Charging', 'Gasoline', 'EV Charging', 'Car Care', 'Maintenance', 'Service', 'Cleaning', 'Accessories', 'Other')),
          amount REAL NOT NULL CHECK (amount > 0),
          description TEXT NOT NULL,
          payment_source TEXT NOT NULL DEFAULT 'PETTY_CASH',
          no_receipt INTEGER NOT NULL DEFAULT 0,
          is_scanned INTEGER NOT NULL DEFAULT 0,
          receipt_document_id INTEGER,
          receipt_data_url TEXT,
          receipt_filename TEXT,
          approval_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (approval_status IN ('PENDING', 'APPROVED', 'REJECTED')),
          reimbursement_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (reimbursement_status IN ('NOT_APPLICABLE', 'PENDING', 'REIMBURSED')),
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        INSERT INTO expenses_migrated (
          id, vehicle_id, trip_request_id, submitted_by, driver_profile_id, date_time, category, amount, description,
          payment_source, no_receipt, is_scanned, receipt_document_id, receipt_data_url, receipt_filename,
          approval_status, reimbursement_status, created_at, updated_at
        )
        SELECT id, vehicle_id, trip_request_id, submitted_by, driver_profile_id, date_time, category, amount, description,
               COALESCE(payment_source, 'PETTY_CASH'), COALESCE(no_receipt, 0), COALESCE(is_scanned, 0),
               receipt_document_id, receipt_data_url, receipt_filename,
               approval_status, reimbursement_status, created_at, updated_at
        FROM expenses;
        DROP TABLE expenses;
        ALTER TABLE expenses_migrated RENAME TO expenses;
      `);
      db.exec('PRAGMA foreign_keys = ON;');
    }
  } catch {
    try {
      db.exec('PRAGMA foreign_keys = ON;');
    } catch {}
  }
  // Operational Funds (Dana Operasional) — Rp 2,500,000/week per driver, Fare Assignment, Top-Up Requests & Ledger
  let addedWeeklyBudgetCol = false;
  try {
    db.exec('ALTER TABLE driver_profiles ADD COLUMN weekly_operational_budget REAL NOT NULL DEFAULT 2500000;');
    addedWeeklyBudgetCol = true;
  } catch {}
  if (addedWeeklyBudgetCol) {
    try {
      // One-time upgrade for existing drivers who still had the legacy Rp 500.000 Petty Cash default
      db.exec('UPDATE driver_profiles SET petty_cash_balance = 2500000 WHERE petty_cash_balance = 500000;');
    } catch {}
  }
  try {
    db.exec('ALTER TABLE expenses ADD COLUMN submitted_amount REAL;');
  } catch {}
  try {
    db.exec('ALTER TABLE expenses ADD COLUMN fare_assigned_amount REAL;');
  } catch {}
  try {
    db.exec('ALTER TABLE expenses ADD COLUMN fare_assigned_by INTEGER REFERENCES users(id);');
  } catch {}
  try {
    db.exec('ALTER TABLE expenses ADD COLUMN fare_assigned_by_name TEXT;');
  } catch {}
  try {
    db.exec('ALTER TABLE expenses ADD COLUMN fare_assigned_at TEXT;');
  } catch {}
  try {
    db.exec('ALTER TABLE expenses ADD COLUMN fare_assignment_required INTEGER NOT NULL DEFAULT 0;');
  } catch {}
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS operational_fund_topup_requests (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        driver_profile_id INTEGER NOT NULL REFERENCES driver_profiles(id),
        requested_by_user_id INTEGER NOT NULL REFERENCES users(id),
        requested_by_name TEXT NOT NULL,
        requested_by_role TEXT NOT NULL,
        request_type TEXT NOT NULL CHECK (request_type IN ('DRIVER_PROPOSAL', 'FM_DIRECT')),
        mode TEXT NOT NULL DEFAULT 'ADD' CHECK (mode IN ('ADD', 'SET')),
        requested_amount REAL NOT NULL CHECK (requested_amount >= 0),
        approved_amount REAL,
        notes TEXT,
        status TEXT NOT NULL DEFAULT 'PENDING_FM' CHECK (status IN ('PENDING_FM', 'PENDING_HWS', 'APPROVED', 'REJECTED')),
        requires_hws_approval INTEGER NOT NULL DEFAULT 0,
        weekly_topup_before REAL NOT NULL DEFAULT 0,
        weekly_topup_projected REAL NOT NULL DEFAULT 0,
        fm_user_id INTEGER REFERENCES users(id),
        fm_by_name TEXT,
        fm_decided_at TEXT,
        fm_notes TEXT,
        hws_user_id INTEGER REFERENCES users(id),
        hws_by_name TEXT,
        hws_decided_at TEXT,
        hws_notes TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS operational_fund_transactions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        driver_profile_id INTEGER NOT NULL REFERENCES driver_profiles(id),
        tx_type TEXT NOT NULL CHECK (tx_type IN (
          'EXPENSE_DEDUCT',
          'EXPENSE_REJECTED_REFUND',
          'EXPENSE_DELETED_REFUND',
          'FARE_ADJUSTMENT',
          'TOPUP_DRIVER_PROPOSAL',
          'TOPUP_FM_DIRECT',
          'BALANCE_SET'
        )),
        amount_delta REAL NOT NULL,
        balance_before REAL NOT NULL,
        balance_after REAL NOT NULL,
        related_expense_id INTEGER REFERENCES expenses(id),
        related_topup_id INTEGER REFERENCES operational_fund_topup_requests(id),
        actor_user_id INTEGER REFERENCES users(id),
        actor_name TEXT,
        note TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);
  } catch {}
  // In-Trip Quick Stops (Warung / Indomaret / Outlet) & Parkir Liar GPS + Passenger Confirmation linkage
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS trip_stops (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        trip_request_id INTEGER NOT NULL REFERENCES trip_requests(id),
        driver_user_id INTEGER NOT NULL REFERENCES users(id),
        stop_sequence INTEGER NOT NULL DEFAULT 1,
        stop_category TEXT NOT NULL DEFAULT 'Minimarket',
        place_name TEXT NOT NULL,
        notes TEXT,
        latitude REAL,
        longitude REAL,
        gps_verified INTEGER NOT NULL DEFAULT 0,
        arrived_at TEXT NOT NULL,
        departed_at TEXT,
        duration_minutes INTEGER,
        status TEXT NOT NULL DEFAULT 'STOPPED' CHECK (status IN ('STOPPED', 'RESUMED')),
        passenger_confirmed INTEGER NOT NULL DEFAULT 0,
        passenger_confirmed_by INTEGER REFERENCES users(id),
        passenger_confirmed_by_name TEXT,
        passenger_confirmed_at TEXT,
        stop_photo_data_url TEXT,
        stop_photo_filename TEXT,
        parking_expense_id INTEGER REFERENCES expenses(id),
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);
  } catch {}
  try {
    db.exec('ALTER TABLE expenses ADD COLUMN trip_stop_id INTEGER REFERENCES trip_stops(id);');
  } catch {}
  try {
    db.exec('ALTER TABLE expenses ADD COLUMN stop_place_name TEXT;');
  } catch {}
  try {
    db.exec('ALTER TABLE expenses ADD COLUMN stop_latitude REAL;');
  } catch {}
  try {
    db.exec('ALTER TABLE expenses ADD COLUMN stop_longitude REAL;');
  } catch {}
  try {
    db.exec('ALTER TABLE expenses ADD COLUMN stop_duration_minutes INTEGER;');
  } catch {}
  try {
    db.exec('ALTER TABLE expenses ADD COLUMN stop_passenger_confirmed INTEGER NOT NULL DEFAULT 0;');
  } catch {}

  // Compliance, Preventive Maintenance & Per-Car e-Toll Card columns
  try {
    db.exec('ALTER TABLE vehicles ADD COLUMN stnk_expiry_date TEXT;');
  } catch {}
  try {
    db.exec('ALTER TABLE vehicles ADD COLUMN stnk_5yr_expiry_date TEXT;');
  } catch {}
  try {
    db.exec('ALTER TABLE vehicles ADD COLUMN insurance_expiry_date TEXT;');
  } catch {}
  try {
    db.exec('ALTER TABLE vehicles ADD COLUMN kir_expiry_date TEXT;');
  } catch {}
  try {
    db.exec('ALTER TABLE vehicles ADD COLUMN last_service_odometer INTEGER NOT NULL DEFAULT 0;');
  } catch {}
  try {
    db.exec('ALTER TABLE vehicles ADD COLUMN service_interval_km INTEGER NOT NULL DEFAULT 10000;');
  } catch {}
  try {
    db.exec('ALTER TABLE vehicles ADD COLUMN next_service_due_date TEXT;');
  } catch {}
  try {
    db.exec('ALTER TABLE vehicles ADD COLUMN etoll_card_number TEXT;');
  } catch {}
  try {
    db.exec('ALTER TABLE vehicles ADD COLUMN etoll_balance REAL NOT NULL DEFAULT 0;');
  } catch {}
  try {
    db.exec("ALTER TABLE vehicles ADD COLUMN ganjil_genap_type TEXT NOT NULL DEFAULT 'AUTO';");
    db.exec("UPDATE vehicles SET ganjil_genap_type = 'EXEMPT' WHERE LOWER(energy_type) = 'electric';");
  } catch {}
  try {
    db.exec("ALTER TABLE driver_profiles ADD COLUMN sim_type TEXT NOT NULL DEFAULT 'SIM A';");
  } catch {}
  try {
    db.exec('ALTER TABLE driver_profiles ADD COLUMN sim_expiry_date TEXT;');
  } catch {}

  // Daily 15-Second Pre-Trip Check, Per-Car e-Toll Ledger, Emergency SOS Incidents & Post-Trip Passenger Ratings
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS driver_pretrip_checks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        driver_user_id INTEGER NOT NULL REFERENCES users(id),
        driver_profile_id INTEGER REFERENCES driver_profiles(id),
        vehicle_id INTEGER REFERENCES vehicles(id),
        check_date TEXT NOT NULL,
        tires_ok INTEGER NOT NULL DEFAULT 1,
        lights_ok INTEGER NOT NULL DEFAULT 1,
        brakes_ok INTEGER NOT NULL DEFAULT 1,
        ac_clean_ok INTEGER NOT NULL DEFAULT 1,
        etoll_ready INTEGER NOT NULL DEFAULT 1,
        overall_status TEXT NOT NULL DEFAULT 'PASS' CHECK (overall_status IN ('PASS', 'ISSUE_FLAGGED')),
        notes TEXT,
        issue_photo_data_url TEXT,
        issue_photo_filename TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS vehicle_etoll_transactions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        vehicle_id INTEGER NOT NULL REFERENCES vehicles(id),
        driver_user_id INTEGER REFERENCES users(id),
        trip_request_id INTEGER REFERENCES trip_requests(id),
        tx_type TEXT NOT NULL CHECK (tx_type IN ('TOPUP', 'TOLL_USAGE', 'ADJUSTMENT')),
        amount REAL NOT NULL,
        balance_before REAL NOT NULL DEFAULT 0,
        balance_after REAL NOT NULL DEFAULT 0,
        notes TEXT,
        actor_name TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS sos_incidents (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        driver_user_id INTEGER NOT NULL REFERENCES users(id),
        driver_profile_id INTEGER REFERENCES driver_profiles(id),
        vehicle_id INTEGER REFERENCES vehicles(id),
        trip_request_id INTEGER REFERENCES trip_requests(id),
        incident_type TEXT NOT NULL DEFAULT 'BREAKDOWN' CHECK (incident_type IN ('FLAT_TIRE', 'BREAKDOWN', 'BATTERY_LOW', 'ACCIDENT', 'MEDICAL', 'OTHER')),
        severity TEXT NOT NULL DEFAULT 'HIGH' CHECK (severity IN ('HIGH', 'CRITICAL')),
        description TEXT,
        latitude REAL,
        longitude REAL,
        photo_data_url TEXT,
        photo_filename TEXT,
        status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'ACKNOWLEDGED', 'RESOLVED')),
        acknowledged_by INTEGER REFERENCES users(id),
        acknowledged_by_name TEXT,
        acknowledged_at TEXT,
        resolution_notes TEXT,
        resolved_by INTEGER REFERENCES users(id),
        resolved_by_name TEXT,
        resolved_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS trip_ratings (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        trip_request_id INTEGER NOT NULL UNIQUE REFERENCES trip_requests(id),
        rater_user_id INTEGER NOT NULL REFERENCES users(id),
        rater_name TEXT,
        driver_profile_id INTEGER REFERENCES driver_profiles(id),
        vehicle_id INTEGER REFERENCES vehicles(id),
        stars INTEGER NOT NULL CHECK (stars BETWEEN 1 AND 5),
        tags_json TEXT NOT NULL DEFAULT '[]',
        comment TEXT,
        car_issue_flagged INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);
  } catch {}

  try {
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_bookings_vehicle_status_time ON bookings (vehicle_id, status, start_time, end_time);
      CREATE INDEX IF NOT EXISTS idx_assignments_driver_current_time ON assignments (driver_profile_id, is_current, effective_start, effective_end);
      CREATE INDEX IF NOT EXISTS idx_trip_requests_vehicle_status_time ON trip_requests (vehicle_id, status, start_time, end_time);
      CREATE INDEX IF NOT EXISTS idx_notifications_user_read ON notifications (user_id, is_read);
      CREATE INDEX IF NOT EXISTS idx_opfund_tx_driver ON operational_fund_transactions (driver_profile_id, id DESC);
      CREATE INDEX IF NOT EXISTS idx_opfund_topup_status ON operational_fund_topup_requests (status, driver_profile_id);
      CREATE INDEX IF NOT EXISTS idx_trip_stops_trip ON trip_stops (trip_request_id, stop_sequence);
      CREATE INDEX IF NOT EXISTS idx_pretrip_driver_date ON driver_pretrip_checks (driver_user_id, check_date DESC);
      CREATE INDEX IF NOT EXISTS idx_etoll_vehicle ON vehicle_etoll_transactions (vehicle_id, id DESC);
      CREATE INDEX IF NOT EXISTS idx_sos_status ON sos_incidents (status, id DESC);
      CREATE INDEX IF NOT EXISTS idx_trip_ratings_driver ON trip_ratings (driver_profile_id, id DESC);
    `);
  } catch {}

  // Shuttle Bus driver distinction on users + Shuttle Bus schema tables
  try {
    db.exec("ALTER TABLE users ADD COLUMN driver_kind TEXT NOT NULL DEFAULT 'COMPANY_CAR';");
  } catch {}
  try {
    db.exec('ALTER TABLE users ADD COLUMN shuttle_bus_id INTEGER;');
  } catch {}

  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS shuttle_corridors (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        code TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        super_region TEXT,
        anchor_waypoints_json TEXT NOT NULL DEFAULT '[]',
        is_active INTEGER NOT NULL DEFAULT 1,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS shuttle_stops (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        code TEXT NOT NULL UNIQUE,
        corridor_id INTEGER NOT NULL REFERENCES shuttle_corridors(id),
        name TEXT NOT NULL,
        short_label TEXT NOT NULL,
        sub_route_code TEXT,
        sub_route_label TEXT,
        road_name TEXT NOT NULL,
        road_type TEXT NOT NULL DEFAULT 'PRIMARY_ARTERIAL' CHECK (road_type IN ('FACTORY_HUB', 'TOLL_EXIT', 'PRIMARY_ARTERIAL')),
        latitude REAL NOT NULL CHECK (latitude >= -90 AND latitude <= 90),
        longitude REAL NOT NULL CHECK (longitude >= -180 AND longitude <= 180),
        sequence_order INTEGER NOT NULL DEFAULT 10,
        est_minutes_from_hub INTEGER NOT NULL DEFAULT 15,
        is_hub INTEGER NOT NULL DEFAULT 0,
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS shuttle_buses (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        bus_code TEXT NOT NULL UNIQUE,
        vendor_name TEXT NOT NULL DEFAULT 'Charter Bus',
        bus_category TEXT NOT NULL DEFAULT 'BIG_BUS' CHECK (bus_category IN ('BIG_BUS', 'MEDIUM_BUS')),
        seat_capacity INTEGER NOT NULL DEFAULT 45,
        registration_plate TEXT,
        default_route_label TEXT,
        default_corridor_code TEXT,
        default_sub_route_code TEXT,
        driver_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        is_active INTEGER NOT NULL DEFAULT 1,
        is_online INTEGER NOT NULL DEFAULT 0,
        last_lat REAL,
        last_lon REAL,
        last_accuracy_meters REAL,
        last_gps_at TEXT,
        last_phone_state TEXT,
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS shuttle_waves (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        service_date TEXT NOT NULL,
        departure_time TEXT NOT NULL,
        direction TEXT NOT NULL DEFAULT 'OUTBOUND' CHECK (direction IN ('INBOUND', 'OUTBOUND')),
        title TEXT NOT NULL,
        shift_code TEXT NOT NULL DEFAULT 'SHIFT_1',
        is_ot_active INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'DRAFTED', 'PUBLISHED', 'COMPLETED')),
        notes TEXT,
        published_at TEXT,
        published_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(service_date, departure_time, direction)
      );

      CREATE TABLE IF NOT EXISTS shuttle_schedule_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        wave_id INTEGER NOT NULL REFERENCES shuttle_waves(id) ON DELETE CASCADE,
        bus_id INTEGER REFERENCES shuttle_buses(id) ON DELETE SET NULL,
        bus_code TEXT NOT NULL,
        route_label TEXT NOT NULL,
        corridor_code TEXT,
        direction TEXT NOT NULL DEFAULT 'OUTBOUND' CHECK (direction IN ('INBOUND', 'OUTBOUND')),
        seat_capacity INTEGER NOT NULL DEFAULT 45,
        stop_ids_json TEXT NOT NULL DEFAULT '[]',
        geometry_json TEXT NOT NULL DEFAULT '[]',
        distance_km REAL NOT NULL DEFAULT 0,
        duration_min INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'PUBLISHED')),
        trip_status TEXT NOT NULL DEFAULT 'SCHEDULED' CHECK (trip_status IN ('SCHEDULED', 'IN_PROGRESS', 'COMPLETED')),
        current_stop_index INTEGER NOT NULL DEFAULT 0,
        reached_stop_ids_json TEXT NOT NULL DEFAULT '[]',
        started_at TEXT,
        completed_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS shuttle_orders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        wave_id INTEGER NOT NULL REFERENCES shuttle_waves(id) ON DELETE CASCADE,
        service_date TEXT NOT NULL,
        departure_time TEXT NOT NULL,
        direction TEXT NOT NULL DEFAULT 'OUTBOUND' CHECK (direction IN ('INBOUND', 'OUTBOUND')),
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        passenger_count INTEGER NOT NULL DEFAULT 1,
        pickup_stop_id INTEGER NOT NULL REFERENCES shuttle_stops(id),
        dropoff_stop_id INTEGER NOT NULL REFERENCES shuttle_stops(id),
        notes TEXT,
        status TEXT NOT NULL DEFAULT 'ORDERED' CHECK (status IN ('ORDERED', 'ASSIGNED', 'WAITLISTED', 'BOARDED', 'CANCELLED')),
        assigned_run_id INTEGER REFERENCES shuttle_schedule_runs(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS shuttle_bus_location_reports (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        shuttle_bus_id INTEGER NOT NULL REFERENCES shuttle_buses(id) ON DELETE CASCADE,
        driver_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        run_id INTEGER REFERENCES shuttle_schedule_runs(id) ON DELETE SET NULL,
        latitude REAL,
        longitude REAL,
        accuracy_meters REAL,
        capture_time TEXT NOT NULL,
        server_receipt_time TEXT NOT NULL,
        permission_state TEXT NOT NULL DEFAULT 'GRANTED' CHECK (permission_state IN ('GRANTED', 'DENIED', 'UNAVAILABLE')),
        phone_state TEXT DEFAULT 'FOREGROUND'
      );

      CREATE INDEX IF NOT EXISTS idx_shuttle_orders_wave_user ON shuttle_orders (wave_id, user_id, status);
      CREATE INDEX IF NOT EXISTS idx_shuttle_runs_wave ON shuttle_schedule_runs (wave_id, status, bus_id);
      CREATE INDEX IF NOT EXISTS idx_shuttle_gps_bus_id ON shuttle_bus_location_reports (shuttle_bus_id, id DESC);

      CREATE TABLE IF NOT EXISTS shuttle_vendors (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        code TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        legal_name TEXT,
        npwp TEXT,
        has_npwp INTEGER NOT NULL DEFAULT 1,
        pic_name TEXT,
        pic_phone TEXT,
        email TEXT,
        bank_name TEXT,
        bank_account_no TEXT,
        bank_account_name TEXT,
        contract_number TEXT,
        contract_start TEXT,
        contract_end TEXT,
        default_billing_mode TEXT NOT NULL DEFAULT 'HYBRID' CHECK (default_billing_mode IN ('PER_TRIP', 'MONTHLY_FIXED', 'HYBRID')),
        default_ppn_mode TEXT NOT NULL DEFAULT 'PPN_11' CHECK (default_ppn_mode IN ('EXEMPT_PUBLIC_TRANSPORT', 'PPN_11', 'PPN_12')),
        sla_penalty_per_late_idr INTEGER NOT NULL DEFAULT 50000,
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS shuttle_rate_cards (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        vendor_id INTEGER NOT NULL REFERENCES shuttle_vendors(id) ON DELETE CASCADE,
        corridor_code TEXT,
        bus_category TEXT NOT NULL DEFAULT 'BIG_BUS' CHECK (bus_category IN ('BIG_BUS', 'MEDIUM_BUS')),
        billing_mode TEXT NOT NULL DEFAULT 'PER_TRIP' CHECK (billing_mode IN ('PER_TRIP', 'MONTHLY_FIXED')),
        base_rate_idr INTEGER NOT NULL DEFAULT 0,
        ot_surcharge_idr INTEGER NOT NULL DEFAULT 0,
        shift2_surcharge_idr INTEGER NOT NULL DEFAULT 0,
        extra_trip_rate_idr INTEGER NOT NULL DEFAULT 0,
        included_monthly_trips INTEGER NOT NULL DEFAULT 44,
        effective_from TEXT,
        effective_to TEXT,
        notes TEXT,
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS shuttle_purchase_orders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        po_number TEXT NOT NULL UNIQUE,
        vendor_id INTEGER NOT NULL REFERENCES shuttle_vendors(id) ON DELETE RESTRICT,
        period_month TEXT NOT NULL,
        billing_mode TEXT NOT NULL DEFAULT 'HYBRID' CHECK (billing_mode IN ('PER_TRIP', 'MONTHLY_FIXED', 'HYBRID')),
        title TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'ISSUED' CHECK (status IN ('DRAFT', 'ISSUED', 'CLOSED', 'CANCELLED')),
        total_quota_trips INTEGER NOT NULL DEFAULT 0,
        total_amount_idr INTEGER NOT NULL DEFAULT 0,
        ppn_mode TEXT NOT NULL DEFAULT 'PPN_11' CHECK (ppn_mode IN ('EXEMPT_PUBLIC_TRANSPORT', 'PPN_11', 'PPN_12')),
        ppn_rate REAL NOT NULL DEFAULT 11,
        pph23_rate REAL NOT NULL DEFAULT 2,
        notes TEXT,
        issued_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        issued_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS shuttle_po_lines (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        po_id INTEGER NOT NULL REFERENCES shuttle_purchase_orders(id) ON DELETE CASCADE,
        rate_card_id INTEGER REFERENCES shuttle_rate_cards(id) ON DELETE SET NULL,
        corridor_code TEXT,
        bus_category TEXT NOT NULL DEFAULT 'BIG_BUS' CHECK (bus_category IN ('BIG_BUS', 'MEDIUM_BUS')),
        billing_mode TEXT NOT NULL DEFAULT 'PER_TRIP' CHECK (billing_mode IN ('PER_TRIP', 'MONTHLY_FIXED')),
        description TEXT NOT NULL,
        qty_units INTEGER NOT NULL DEFAULT 1,
        unit_price_idr INTEGER NOT NULL DEFAULT 0,
        ot_trips_est INTEGER NOT NULL DEFAULT 0,
        ot_unit_price_idr INTEGER NOT NULL DEFAULT 0,
        line_total_idr INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS shuttle_invoices (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        invoice_number TEXT NOT NULL UNIQUE,
        vendor_id INTEGER NOT NULL REFERENCES shuttle_vendors(id) ON DELETE RESTRICT,
        po_id INTEGER REFERENCES shuttle_purchase_orders(id) ON DELETE SET NULL,
        period_month TEXT NOT NULL,
        period_start TEXT NOT NULL,
        period_end TEXT NOT NULL,
        invoice_date TEXT NOT NULL,
        due_date TEXT NOT NULL,
        faktur_pajak_no TEXT,
        attachment_url TEXT,
        vendor_claimed_trips INTEGER NOT NULL DEFAULT 0,
        vendor_claimed_amount_idr INTEGER NOT NULL DEFAULT 0,
        system_verified_trips INTEGER NOT NULL DEFAULT 0,
        system_expected_amount_idr INTEGER NOT NULL DEFAULT 0,
        discrepancy_trips INTEGER NOT NULL DEFAULT 0,
        discrepancy_amount_idr INTEGER NOT NULL DEFAULT 0,
        sla_late_count INTEGER NOT NULL DEFAULT 0,
        sla_penalty_idr INTEGER NOT NULL DEFAULT 0,
        dpp_amount_idr INTEGER NOT NULL DEFAULT 0,
        ppn_mode TEXT NOT NULL DEFAULT 'PPN_11' CHECK (ppn_mode IN ('EXEMPT_PUBLIC_TRANSPORT', 'PPN_11', 'PPN_12')),
        ppn_rate REAL NOT NULL DEFAULT 11,
        ppn_amount_idr INTEGER NOT NULL DEFAULT 0,
        pph23_rate REAL NOT NULL DEFAULT 2,
        pph23_amount_idr INTEGER NOT NULL DEFAULT 0,
        net_payable_idr INTEGER NOT NULL DEFAULT 0,
        match_status TEXT NOT NULL DEFAULT 'MATCHED' CHECK (match_status IN ('MATCHED', 'DISCREPANCY', 'OVER_PO')),
        payment_status TEXT NOT NULL DEFAULT 'VERIFIED' CHECK (payment_status IN ('DRAFT', 'VERIFIED', 'PAID', 'DISPUTED')),
        paid_at TEXT,
        payment_reference TEXT,
        notes TEXT,
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS shuttle_invoice_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        invoice_id INTEGER NOT NULL REFERENCES shuttle_invoices(id) ON DELETE CASCADE,
        run_id INTEGER REFERENCES shuttle_schedule_runs(id) ON DELETE SET NULL,
        service_date TEXT,
        departure_time TEXT,
        bus_code TEXT,
        route_label TEXT,
        billing_type TEXT NOT NULL DEFAULT 'REGULAR',
        gps_points_count INTEGER NOT NULL DEFAULT 0,
        sla_late_minutes INTEGER NOT NULL DEFAULT 0,
        unit_amount_idr INTEGER NOT NULL DEFAULT 0,
        penalty_idr INTEGER NOT NULL DEFAULT 0,
        net_item_idr INTEGER NOT NULL DEFAULT 0,
        included INTEGER NOT NULL DEFAULT 1,
        note TEXT
      );

      CREATE TABLE IF NOT EXISTS shuttle_late_booking_requests (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        wave_id INTEGER NOT NULL REFERENCES shuttle_waves(id) ON DELETE CASCADE,
        service_date TEXT NOT NULL,
        departure_time TEXT NOT NULL,
        direction TEXT NOT NULL,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        pickup_stop_id INTEGER NOT NULL REFERENCES shuttle_stops(id),
        dropoff_stop_id INTEGER NOT NULL REFERENCES shuttle_stops(id),
        reason TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
        decided_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        decided_at TEXT,
        decision_note TEXT,
        created_order_id INTEGER REFERENCES shuttle_orders(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_shuttle_late_req_status_date ON shuttle_late_booking_requests (status, service_date);
      CREATE INDEX IF NOT EXISTS idx_shuttle_po_vendor_period ON shuttle_purchase_orders (vendor_id, period_month);
      CREATE INDEX IF NOT EXISTS idx_shuttle_inv_vendor_period ON shuttle_invoices (vendor_id, period_month);
      CREATE INDEX IF NOT EXISTS idx_shuttle_rc_vendor ON shuttle_rate_cards (vendor_id, corridor_code, bus_category);
    `);
  } catch {}
  const shuttleColumnMigrations = [
    "ALTER TABLE shuttle_waves ADD COLUMN shift_code TEXT NOT NULL DEFAULT 'SHIFT_1';",
    'ALTER TABLE shuttle_waves ADD COLUMN is_ot_active INTEGER NOT NULL DEFAULT 0;',
    'ALTER TABLE shuttle_waves ADD COLUMN cutoff_minutes INTEGER NOT NULL DEFAULT 0;',
    'ALTER TABLE shuttle_waves ADD COLUMN booking_deadline_days_before INTEGER NOT NULL DEFAULT 1;',
    "ALTER TABLE shuttle_waves ADD COLUMN booking_deadline_time TEXT NOT NULL DEFAULT '14:30';",
    'ALTER TABLE shuttle_waves ADD COLUMN booking_deadline_extended_until TEXT;',
    "ALTER TABLE shuttle_waves ADD COLUMN batch_approval_status TEXT NOT NULL DEFAULT 'DRAFT';",
    'ALTER TABLE shuttle_waves ADD COLUMN batch_submitted_by INTEGER;',
    'ALTER TABLE shuttle_waves ADD COLUMN batch_submitted_at TEXT;',
    'ALTER TABLE shuttle_waves ADD COLUMN batch_approved_by INTEGER;',
    'ALTER TABLE shuttle_waves ADD COLUMN batch_approved_at TEXT;',
    'ALTER TABLE shuttle_waves ADD COLUMN batch_approval_note TEXT;',
    "ALTER TABLE shuttle_waves ADD COLUMN ai_merge_decision TEXT NOT NULL DEFAULT 'PENDING';",
    'ALTER TABLE shuttle_waves ADD COLUMN ai_merge_decision_note TEXT;',
    'ALTER TABLE shuttle_waves ADD COLUMN ai_merge_decided_by INTEGER;',
    'ALTER TABLE shuttle_waves ADD COLUMN ai_merge_decided_at TEXT;',
    'ALTER TABLE shuttle_buses ADD COLUMN vendor_id INTEGER;',
    'ALTER TABLE shuttle_buses ADD COLUMN stnk_expiry TEXT;',
    'ALTER TABLE shuttle_buses ADD COLUMN kir_expiry TEXT;',
    'ALTER TABLE shuttle_buses ADD COLUMN driver_sim_expiry TEXT;',
    'ALTER TABLE shuttle_buses ADD COLUMN replacement_plate TEXT;',
    'ALTER TABLE shuttle_buses ADD COLUMN replacement_note TEXT;',
    "ALTER TABLE shuttle_buses ADD COLUMN driver_assignment_mode TEXT NOT NULL DEFAULT 'SAVED';",
    'ALTER TABLE shuttle_schedule_runs ADD COLUMN is_extra_bus INTEGER NOT NULL DEFAULT 0;',
    'ALTER TABLE shuttle_schedule_runs ADD COLUMN replacement_plate TEXT;',
    'ALTER TABLE shuttle_schedule_runs ADD COLUMN replacement_note TEXT;',
    "ALTER TABLE shuttle_schedule_runs ADD COLUMN fm_run_status TEXT NOT NULL DEFAULT 'PENDING';",
    "ALTER TABLE shuttle_schedule_runs ADD COLUMN billing_status TEXT NOT NULL DEFAULT 'UNVERIFIED';",
    'ALTER TABLE shuttle_schedule_runs ADD COLUMN billing_note TEXT;',
    'ALTER TABLE shuttle_schedule_runs ADD COLUMN sla_late_minutes INTEGER NOT NULL DEFAULT 0;',
    'ALTER TABLE shuttle_schedule_runs ADD COLUMN unit_rate_idr INTEGER NOT NULL DEFAULT 0;',
    'ALTER TABLE shuttle_schedule_runs ADD COLUMN driver_user_id INTEGER;',
    "ALTER TABLE shuttle_schedule_runs ADD COLUMN driver_assignment_mode TEXT NOT NULL DEFAULT 'SAVED';",
    "ALTER TABLE shuttle_schedule_runs ADD COLUMN incident_status TEXT NOT NULL DEFAULT 'NORMAL';",
    'ALTER TABLE shuttle_schedule_runs ADD COLUMN delay_minutes INTEGER NOT NULL DEFAULT 0;',
    'ALTER TABLE shuttle_schedule_runs ADD COLUMN delay_reason TEXT;',
    'ALTER TABLE shuttle_schedule_runs ADD COLUMN incident_reported_at TEXT;',
    'ALTER TABLE shuttle_orders ADD COLUMN ticket_code TEXT;',
    "ALTER TABLE shuttle_orders ADD COLUMN attendance_status TEXT NOT NULL DEFAULT 'PENDING';",
    'ALTER TABLE shuttle_orders ADD COLUMN boarded_at TEXT;',
    'ALTER TABLE shuttle_orders ADD COLUMN arriving_notified_at TEXT;',
    'ALTER TABLE shuttle_orders ADD COLUMN waitlist_position INTEGER;',
    'ALTER TABLE shuttle_orders ADD COLUMN boarding_method TEXT;',
    'ALTER TABLE shuttle_orders ADD COLUMN boarding_distance_m REAL;',
    'ALTER TABLE shuttle_orders ADD COLUMN boarding_lat REAL;',
    'ALTER TABLE shuttle_orders ADD COLUMN boarding_lon REAL;',
  ];
  for (const ddl of shuttleColumnMigrations) {
    try {
      db.exec(ddl);
    } catch {}
  }

  // Persistent System-Generated Route/Bus Boarding QR table (Admin & FM can Create, Regenerate/Rotate, and Delete)
  db.exec(`
    CREATE TABLE IF NOT EXISTS shuttle_route_qrs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      route_code TEXT NOT NULL UNIQUE,
      route_name TEXT NOT NULL,
      corridor_code TEXT NOT NULL,
      default_bus_code TEXT,
      bus_id INTEGER REFERENCES shuttle_buses(id) ON DELETE SET NULL,
      qr_version INTEGER NOT NULL DEFAULT 1,
      qr_token TEXT NOT NULL,
      route_qr_code TEXT NOT NULL UNIQUE,
      is_active INTEGER NOT NULL DEFAULT 1,
      regenerated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      regenerated_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_shuttle_route_qrs_active ON shuttle_route_qrs (is_active, route_code);
  `);

  // Upgrade existing upcoming waves created under the old 14:00 default to the new 14:30 WIB default
  try {
    db.exec(
      "UPDATE shuttle_waves SET booking_deadline_time = '14:30' WHERE booking_deadline_time = '14:00' AND service_date >= date('now', '+7 hours');"
    );
  } catch {}

  // Idempotently upgrade existing production shuttle_orders tables whose CHECK constraint predates 'WAITLISTED'
  try {
    const tbl = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'shuttle_orders'").get() as { sql?: string } | undefined;
    if (tbl?.sql && !tbl.sql.includes('WAITLISTED')) {
      db.exec('PRAGMA foreign_keys = OFF;');
      try {
        db.exec(`
          CREATE TABLE shuttle_orders_new (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            wave_id INTEGER NOT NULL REFERENCES shuttle_waves(id) ON DELETE CASCADE,
            service_date TEXT NOT NULL,
            departure_time TEXT NOT NULL,
            direction TEXT NOT NULL DEFAULT 'OUTBOUND' CHECK (direction IN ('INBOUND', 'OUTBOUND')),
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            passenger_count INTEGER NOT NULL DEFAULT 1,
            pickup_stop_id INTEGER NOT NULL REFERENCES shuttle_stops(id),
            dropoff_stop_id INTEGER NOT NULL REFERENCES shuttle_stops(id),
            notes TEXT,
            status TEXT NOT NULL DEFAULT 'ORDERED' CHECK (status IN ('ORDERED', 'ASSIGNED', 'WAITLISTED', 'BOARDED', 'CANCELLED')),
            assigned_run_id INTEGER REFERENCES shuttle_schedule_runs(id) ON DELETE SET NULL,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            ticket_code TEXT,
            attendance_status TEXT NOT NULL DEFAULT 'PENDING',
            boarded_at TEXT,
            arriving_notified_at TEXT,
            waitlist_position INTEGER
          );
          INSERT INTO shuttle_orders_new (
            id, wave_id, service_date, departure_time, direction, user_id, passenger_count,
            pickup_stop_id, dropoff_stop_id, notes, status, assigned_run_id, created_at, updated_at,
            ticket_code, attendance_status, boarded_at, arriving_notified_at, waitlist_position
          )
          SELECT
            id, wave_id, service_date, departure_time, direction, user_id, passenger_count,
            pickup_stop_id, dropoff_stop_id, notes, status, assigned_run_id, created_at, updated_at,
            ticket_code, attendance_status, boarded_at, arriving_notified_at, waitlist_position
          FROM shuttle_orders;
          DROP TABLE shuttle_orders;
          ALTER TABLE shuttle_orders_new RENAME TO shuttle_orders;
          CREATE INDEX IF NOT EXISTS idx_shuttle_orders_wave ON shuttle_orders(wave_id, status);
          CREATE INDEX IF NOT EXISTS idx_shuttle_orders_user ON shuttle_orders(user_id, service_date);
        `);
      } finally {
        db.exec('PRAGMA foreign_keys = ON;');
      }
    }
  } catch {}
}

/**
 * Idempotently seeds approved main-road corridors, main-road stops, charter vendors/rate cards, and the 14 charter buses.
 * Never seeds dummy users, vehicles, driver_profiles, or trips so clean production installs remain strict.
 */
export function seedShuttleCatalog(db: AppDatabase) {
  // Seed default Shuttle Bus Vendors (PO Bus)
  try {
    const insVendor = db.prepare(`
      INSERT OR IGNORE INTO shuttle_vendors (
        code, name, legal_name, npwp, has_npwp, pic_name, pic_phone,
        bank_name, bank_account_no, bank_account_name,
        contract_number, contract_start, contract_end,
        default_billing_mode, default_ppn_mode, sla_penalty_per_late_idr, is_active
      ) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, 'HYBRID', 'PPN_11', 50000, 1)
    `);
    insVendor.run(
      'PO-LANCAR',
      'Lancar Trans',
      'PT Lancar Trans Nusantara',
      '01.234.567.8-413.000',
      'PIC Operasional Lancar Trans',
      '+62-811-1000-3600',
      'Bank Mandiri',
      '156-00-0912345-6',
      'PT Lancar Trans Nusantara',
      'KTR/SEIN-P/LT/2026',
      '2026-01-01',
      '2027-12-31'
    );
    insVendor.run(
      'PO-STARBUS',
      'Starbus',
      'PT Starbus Transportasi Utama',
      '02.345.678.9-413.000',
      'PIC Operasional Starbus',
      '+62-811-1000-3100',
      'Bank BCA',
      '522-039-8811',
      'PT Starbus Transportasi Utama',
      'KTR/SEIN-P/SB/2026',
      '2026-01-01',
      '2027-12-31'
    );
  } catch {}

  const vendorRows = db.prepare('SELECT id, code, name FROM shuttle_vendors').all() as Array<{ id: number; code: string; name: string }>;
  const vendorIdByName = new Map<string, number>();
  for (const v of vendorRows) {
    vendorIdByName.set(v.name.toLowerCase(), v.id);
  }

  // Seed baseline rate cards (both PER_TRIP and MONTHLY_FIXED) only if none exist for a vendor
  try {
    const insRate = db.prepare(`
      INSERT INTO shuttle_rate_cards (
        vendor_id, corridor_code, bus_category, billing_mode,
        base_rate_idr, ot_surcharge_idr, shift2_surcharge_idr,
        extra_trip_rate_idr, included_monthly_trips, notes, is_active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
    `);
    for (const v of vendorRows) {
      const rcCount = (db.prepare('SELECT COUNT(*) as c FROM shuttle_rate_cards WHERE vendor_id = ?').get(v.id) as { c: number }).c;
      if (rcCount > 0) continue;
      // BIG_BUS Per Trip (all corridors default)
      insRate.run(v.id, null, 'BIG_BUS', 'PER_TRIP', 850_000, 175_000, 125_000, 850_000, 44, 'Tarif standar Big Bus 45 kursi per ritase');
      // MEDIUM_BUS Per Trip
      insRate.run(v.id, null, 'MEDIUM_BUS', 'PER_TRIP', 600_000, 125_000, 90_000, 600_000, 44, 'Tarif standar Medium Bus 29 kursi per ritase');
      // BIG_BUS Monthly Fixed Charter (44 trips/bulan + cas extra/OT)
      insRate.run(v.id, null, 'BIG_BUS', 'MONTHLY_FIXED', 32_000_000, 175_000, 125_000, 750_000, 44, 'Paket sewa bulanan tetap Big Bus (44 ritase/bln)');
      // MEDIUM_BUS Monthly Fixed Charter
      insRate.run(v.id, null, 'MEDIUM_BUS', 'MONTHLY_FIXED', 22_500_000, 125_000, 90_000, 520_000, 44, 'Paket sewa bulanan tetap Medium Bus (44 ritase/bln)');
    }
  } catch {}

  const insCorridor = db.prepare(`
    INSERT OR IGNORE INTO shuttle_corridors (code, name, super_region, anchor_waypoints_json, is_active, sort_order)
    VALUES (?, ?, ?, ?, 1, ?)
  `);
  for (const c of DEFAULT_SHUTTLE_CORRIDORS) {
    insCorridor.run(c.code, c.name, c.superRegion, JSON.stringify(c.anchorWaypoints), c.sortOrder);
  }

  const corridorRows = db.prepare('SELECT id, code FROM shuttle_corridors').all() as Array<{ id: number; code: string }>;
  const corrIdByCode = new Map<string, number>(corridorRows.map((r) => [r.code, r.id]));

  const insStop = db.prepare(`
    INSERT OR IGNORE INTO shuttle_stops (
      code, corridor_id, name, short_label, sub_route_code, sub_route_label,
      road_name, road_type, latitude, longitude, sequence_order, est_minutes_from_hub, is_hub, is_active
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
  `);
  for (const s of DEFAULT_SHUTTLE_STOPS) {
    const cid = corrIdByCode.get(s.corridorCode);
    if (!cid) continue;
    insStop.run(
      s.code,
      cid,
      s.name,
      s.shortLabel,
      s.subRouteCode,
      s.subRouteLabel,
      s.roadName,
      s.roadType,
      s.lat,
      s.lon,
      s.sequenceOrder,
      s.estMinutesFromHub,
      s.isHub ? 1 : 0
    );
  }

  const insBus = db.prepare(`
    INSERT OR IGNORE INTO shuttle_buses (
      bus_code, vendor_name, vendor_id, bus_category, seat_capacity, registration_plate,
      default_route_label, default_corridor_code, default_sub_route_code, is_active
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
  `);
  for (const b of DEFAULT_SHUTTLE_BUSES) {
    const vid = vendorIdByName.get(b.vendorName.toLowerCase()) ?? null;
    insBus.run(
      b.busCode,
      b.vendorName,
      vid,
      b.busCategory,
      b.seatCapacity,
      b.registrationPlate,
      b.defaultRouteLabel,
      b.defaultCorridorCode,
      b.defaultSubRouteCode
    );
  }

  // Backfill vendor_id on existing shuttle_buses rows where vendor_id is NULL
  try {
    for (const v of vendorRows) {
      db.prepare('UPDATE shuttle_buses SET vendor_id = ? WHERE vendor_id IS NULL AND LOWER(TRIM(vendor_name)) = LOWER(TRIM(?))').run(
        v.id,
        v.name
      );
    }
  } catch {}

  // One-time verified coordinate & catalog sync for existing production DBs:
  // - Removes obsolete Bundaran Jababeka (CIKARANG_BARU) cleanly (soft-disables if referenced by historical orders)
  // - Renames Plaza Jababeka -> Living Plaza Jababeka with exact verified coordinates (-6.29912, 107.14988)
  // - Syncs all default approved stop & corridor anchor coordinates once without overwriting future FM/Admin edits
  try {
    const syncFlag = db.prepare("SELECT value FROM system_settings WHERE key = 'shuttle_stops_geo_v2_synced'").get() as { value: string } | undefined;
    if (!syncFlag) {
      const bundaranRow = db.prepare("SELECT id FROM shuttle_stops WHERE code = 'CIKARANG_BARU'").get() as { id: number } | undefined;
      if (bundaranRow) {
        const orderRef = db
          .prepare('SELECT COUNT(*) as c FROM shuttle_orders WHERE pickup_stop_id = ? OR dropoff_stop_id = ?')
          .get(bundaranRow.id, bundaranRow.id) as { c: number };
        const lateRef = db
          .prepare('SELECT COUNT(*) as c FROM shuttle_late_booking_requests WHERE pickup_stop_id = ? OR dropoff_stop_id = ?')
          .get(bundaranRow.id, bundaranRow.id) as { c: number };
        if ((orderRef?.c || 0) === 0 && (lateRef?.c || 0) === 0) {
          db.prepare('DELETE FROM shuttle_stops WHERE id = ?').run(bundaranRow.id);
        } else {
          db.prepare('UPDATE shuttle_stops SET is_active = 0 WHERE id = ?').run(bundaranRow.id);
        }
      }

      const updCorridor = db.prepare('UPDATE shuttle_corridors SET anchor_waypoints_json = ? WHERE code = ?');
      for (const c of DEFAULT_SHUTTLE_CORRIDORS) {
        updCorridor.run(JSON.stringify(c.anchorWaypoints), c.code);
      }

      const updStop = db.prepare(`
        UPDATE shuttle_stops
        SET name = ?, short_label = ?, road_name = ?, latitude = ?, longitude = ?, est_minutes_from_hub = ?
        WHERE code = ?
      `);
      for (const s of DEFAULT_SHUTTLE_STOPS) {
        updStop.run(s.name, s.shortLabel, s.roadName, s.lat, s.lon, s.estMinutesFromHub, s.code);
      }

      db.prepare("INSERT OR REPLACE INTO system_settings (key, value, updated_at) VALUES ('shuttle_stops_geo_v2_synced', '1', datetime('now'))").run();
    }

    // One-time main-road v3 sync: move Summarecon Bekasi stop onto Jl. Jend. Sudirman main arterial road (removes side-road mall wrinkle)
    // and initialize driver_assignment_mode = 'POOL' for buses without a fixed driver
    const mainRoadV3Flag = db
      .prepare("SELECT value FROM system_settings WHERE key = 'shuttle_stops_mainroad_v3_synced'")
      .get() as { value: string } | undefined;
    if (!mainRoadV3Flag) {
      try {
        db.prepare(
          `UPDATE shuttle_stops
           SET name = 'Summarecon Bekasi (Jl. Jend. Sudirman / Simpang Flyover)',
               road_name = 'Jl. Jend. Sudirman – Simpang Flyover Summarecon Bekasi',
               latitude = -6.2356,
               longitude = 106.9934
           WHERE code = 'SUMMARECON_BEKASI'`
        ).run();
        db.exec("UPDATE shuttle_buses SET driver_assignment_mode = 'POOL' WHERE driver_user_id IS NULL;");
        db.exec("UPDATE shuttle_buses SET driver_assignment_mode = 'SAVED' WHERE driver_user_id IS NOT NULL;");
      } catch {}
      db.prepare("INSERT OR REPLACE INTO system_settings (key, value, updated_at) VALUES ('shuttle_stops_mainroad_v3_synced', '1', datetime('now'))").run();
    }

    // One-time Zero-PID privacy scrub: remove stored personal phone numbers from all accounts (no DPA/MSA risk)
    const zeroPidFlag = db.prepare("SELECT value FROM system_settings WHERE key = 'zero_pid_v1_scrubbed'").get() as { value: string } | undefined;
    if (!zeroPidFlag) {
      try {
        db.exec("UPDATE users SET contact_number = NULL WHERE contact_number IS NOT NULL;");
        db.exec("UPDATE password_reset_requests SET contact_number = '' WHERE contact_number IS NOT NULL AND contact_number != '';");
        db.exec("UPDATE driver_profiles SET contact_number = '' WHERE contact_number != '';");
      } catch {}
      db.prepare("INSERT OR REPLACE INTO system_settings (key, value, updated_at) VALUES ('zero_pid_v1_scrubbed', '1', datetime('now'))").run();
    }
  } catch {}
}

export const COMPANY_GROUPS: ReadonlyArray<readonly [string, string]> = [
  ['Innovation G', 'INNOV'],
  ['Management Support G', 'MSUP'],
  ['Utility & EHS G', 'UEHS'],
  ['People G', 'PEOPLE'],
  ['Main Production G', 'MPROD'],
  ['SMD Production G', 'SMDP'],
  ['CS G', 'CS'],
  ['PURCHASING G', 'PURCH'],
  ['BUSINESS SUPPORT G', 'BSUP'],
  ['PE G', 'PE'],
  ['ME G', 'ME'],
  ['PRODUCTION CONTROL G', 'PCTRL'],
  ['Driver G', 'DRV'],
];

export function findDriverGroupId(db: AppDatabase): number | null {
  const row = db
    .prepare(
      `SELECT id FROM departments
       WHERE is_active = 1
         AND (LOWER(TRIM(name)) IN ('driver g', 'driver', 'driver group')
              OR UPPER(TRIM(code)) IN ('DRV', 'DRIVER', 'DRIVER_G'))
       ORDER BY id ASC
       LIMIT 1`
    )
    .get() as { id: number } | undefined;
  return row ? row.id : null;
}

export function ensureDriverGroup(db: AppDatabase): number {
  const activeId = findDriverGroupId(db);
  if (activeId) return activeId;

  const existingAnyState = db
    .prepare(
      `SELECT id, is_active FROM departments
       WHERE LOWER(TRIM(name)) IN ('driver g', 'driver', 'driver group')
          OR UPPER(TRIM(code)) IN ('DRV', 'DRIVER', 'DRIVER_G')
       ORDER BY id ASC
       LIMIT 1`
    )
    .get() as { id: number; is_active: number } | undefined;

  if (existingAnyState) {
    if (existingAnyState.is_active !== 1) {
      db.prepare('UPDATE departments SET is_active = 1 WHERE id = ?').run(existingAnyState.id);
    }
    return existingAnyState.id;
  }

  try {
    const res = db.prepare('INSERT INTO departments (name, code, is_active) VALUES (?, ?, 1)').run('Driver G', 'DRV');
    return Number(res.lastInsertRowid) || findDriverGroupId(db) || 1;
  } catch {
    db.prepare('INSERT OR IGNORE INTO departments (name, code, is_active) VALUES (?, ?, 1)').run('Driver G', 'DRV');
    return findDriverGroupId(db) ?? 1;
  }
}

function seedDatabaseIfEmpty(db: AppDatabase) {
  const deptCount = (db.prepare('SELECT COUNT(*) as count FROM departments').get() as { count: number }).count;
  if (deptCount === 0) {
    const insertDept = db.prepare('INSERT INTO departments (name, code) VALUES (?, ?)');
    for (const [name, code] of COMPANY_GROUPS) {
      insertDept.run(name, code);
    }
  } else {
    // Idempotent upgrade for existing production databases created with the original 12 groups (or deactivated Driver G)
    ensureDriverGroup(db);
  }

  // Always ensure approved Shuttle Bus corridors, main-road stops & 14 charter buses exist
  seedShuttleCatalog(db);

  const insertSetting = db.prepare('INSERT OR IGNORE INTO system_settings (key, value) VALUES (?, ?)');
  insertSetting.run('gps_stale_threshold_minutes', '25');
  insertSetting.run('gps_retention_days', '90');
  insertSetting.run('booking_buffer_minutes', '15');
  insertSetting.run('session_idle_timeout_minutes', '540');
  db.prepare("UPDATE system_settings SET value = '540' WHERE key = 'session_idle_timeout_minutes' AND value IN ('30', '60')").run();
  insertSetting.run('tracking_rule', 'ASSIGNED_TRIP_OR_ACTIVE_DUTY');

  // Create initial Administrator account only once when no users exist in the database
  const userCount = (db.prepare('SELECT COUNT(*) as count FROM users').get() as { count: number }).count;
  if (userCount === 0) {
    const adminUsername = (process.env.ADMIN_USERNAME || 'admin').trim();
    const adminPassword = process.env.ADMIN_PASSWORD || 'Admin@123';
    const adminNickname = (process.env.ADMIN_NICKNAME || 'System Admin').trim();
    const firstDept = db.prepare('SELECT id FROM departments WHERE is_active = 1 ORDER BY id ASC LIMIT 1').get() as { id: number } | undefined;
    const adminDeptId = firstDept?.id ?? 1;

    db.prepare(`
      INSERT INTO users (nickname, group_username, password_hash, role, is_department_admin, department_id, approval_status, approved_at, is_active)
      VALUES (?, ?, ?, 'ADM', 1, ?, 'APPROVED', datetime('now'), 1)
    `).run(adminNickname, adminUsername, hashPassword(adminPassword), adminDeptId);
  }

  if (process.env.AUTO_SEED_DEMO === 'true' || process.env.SEED_DEMO_DATA === 'true') {
    seedDemoFixtures(db);
  }
}

export const seedTestFixturesForVitest = (db: AppDatabase) => seedDemoFixtures(db, { force: true });

export function seedDemoFixtures(db: AppDatabase, options?: { force?: boolean }) {
  if (!options?.force) {
    const suppressed = db
      .prepare("SELECT value FROM system_settings WHERE key = 'demo_seed_suppressed'")
      .get() as { value: string } | undefined;
    if (suppressed?.value === '1') return;

    const seeded = db
      .prepare("SELECT value FROM system_settings WHERE key = 'initial_demo_seeded'")
      .get() as { value: string } | undefined;
    if (seeded?.value === '1') return;
  }

  const userCount = (db.prepare('SELECT COUNT(*) as count FROM users').get() as { count: number }).count;
  const vehicleCount = (db.prepare('SELECT COUNT(*) as count FROM vehicles').get() as { count: number }).count;
  const driverCount = (db.prepare('SELECT COUNT(*) as count FROM driver_profiles').get() as { count: number }).count;
  const tripCount = (db.prepare('SELECT COUNT(*) as count FROM trip_requests').get() as { count: number }).count;
  if (userCount > 1 || vehicleCount > 0 || driverCount > 0 || tripCount > 0) return;

  const adminRow = db.prepare("SELECT id FROM users WHERE role = 'ADM' ORDER BY id ASC LIMIT 1").get() as { id: number } | undefined;
  if (!adminRow) return;
  const adminId = adminRow.id;

  const activeDepts = db.prepare('SELECT id, code FROM departments WHERE is_active = 1 ORDER BY id ASC').all() as Array<{ id: number; code: string }>;
  const fallbackDeptId = activeDepts[0]?.id ?? 1;
  const deptByCode = (code: string) => activeDepts.find((d) => d.code.toUpperCase() === code)?.id ?? fallbackDeptId;

  const innovDeptId = deptByCode('INNOV');
  const msupDeptId = deptByCode('MSUP');
  const uehsDeptId = deptByCode('UEHS');
  const smdpDeptId = deptByCode('SMDP');
  const driverDeptId = findDriverGroupId(db) ?? fallbackDeptId;

  runInTransaction(db, () => {
    const insertUser = db.prepare(`
      INSERT INTO users (nickname, group_username, password_hash, role, is_department_admin, department_id, approval_status, approved_at, is_active)
      VALUES (?, ?, ?, ?, ?, ?, 'APPROVED', datetime('now'), 1)
    `);

    insertUser.run('Rina (Fleet Manager)', 'fleetmgr', hashPassword('Fleet@123'), 'FM', 0, innovDeptId);
    insertUser.run('Hendra (Head of HWS)', 'hws_head', hashPassword('Hws@123'), 'HWS', 1, innovDeptId);
    const drvBudiUserId = Number(insertUser.run('Budi Santoso', 'drv_budi', hashPassword('Driver@123'), 'DRV', 0, driverDeptId).lastInsertRowid);
    const drvAndiUserId = Number(insertUser.run('Andi Wijaya', 'drv_andi', hashPassword('Driver@123'), 'DRV', 0, driverDeptId).lastInsertRowid);
    const drvCitraUserId = Number(insertUser.run('Citra Lestari', 'drv_citra', hashPassword('Driver@123'), 'DRV', 0, driverDeptId).lastInsertRowid);
    const drvDeniUserId = Number(insertUser.run('Deni Pratama', 'drv_deni', hashPassword('Driver@123'), 'DRV', 0, driverDeptId).lastInsertRowid);
    const deptAdminId = Number(insertUser.run('Nadia (Ops Dept Admin)', 'dept_admin', hashPassword('Dept@123'), 'EMP', 1, msupDeptId).lastInsertRowid);
    const empAlexId = Number(insertUser.run('Alex (Engineering)', 'emp_alex', hashPassword('Emp@123'), 'EMP', 1, uehsDeptId).lastInsertRowid);
    const empSaraId = Number(insertUser.run('Sara (Sales)', 'emp_sara', hashPassword('Emp@123'), 'EMP', 1, smdpDeptId).lastInsertRowid);
    insertUser.run('Bintang (Shuttle Staff)', 'emp_regular', hashPassword('Emp@123'), 'EMP', 0, deptByCode('MPROD'));

    const makeDriverSvg = (initial: string, bg: string, cap: string, skin: string) =>
      'data:image/svg+xml;utf8,' +
      encodeURIComponent(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="48" fill="${bg}"/><path d="M20 94 C20 74 34 68 50 68 C66 68 80 74 80 94 Z" fill="#0f172a"/><polygon points="50,68 44,78 50,88 56,78" fill="#ffffff"/><polygon points="50,78 47,94 53,94" fill="#0072de"/><rect x="44" y="54" width="12" height="16" rx="4" fill="${skin}"/><ellipse cx="50" cy="46" rx="16" ry="18" fill="${skin}"/><circle cx="44" cy="46" r="2" fill="#0f172a"/><circle cx="56" cy="46" r="2" fill="#0f172a"/><path d="M46 54 Q50 58 54 54" stroke="#0f172a" stroke-width="1.5" fill="none" stroke-linecap="round"/><path d="M30 36 C30 24 70 24 70 36 Z" fill="${cap}"/><rect x="28" y="34" width="44" height="4" rx="2" fill="#facc15"/><path d="M26 38 C32 40 68 40 74 38 Z" fill="#0f172a"/><circle cx="50" cy="30" r="5" fill="#facc15"/><text x="50" y="33" font-size="6" font-family="sans-serif" font-weight="bold" fill="#0f172a" text-anchor="middle">${initial}</text></svg>`
      );

    const insertDriver = db.prepare(`
      INSERT INTO driver_profiles (user_id, full_name, licence_number, licence_class, licence_expiry, contact_number, availability_status, photo_url)
      VALUES (?, ?, ?, ?, ?, ?, 'Active', ?)
    `);
    const drvBudiProfId = Number(insertDriver.run(drvBudiUserId, 'Budi Santoso', 'SIM-A-90811234', 'A', '2028-06-30', '+62-811-2233-4401', makeDriverSvg('B', '#0072de', '#005bb5', '#f6d1b1')).lastInsertRowid);
    const drvAndiProfId = Number(insertDriver.run(drvAndiUserId, 'Andi Wijaya', 'SIM-A-90815678', 'A', '2027-11-15', '+62-811-2233-4402', makeDriverSvg('A', '#059669', '#047857', '#e5b894')).lastInsertRowid);
    const drvCitraProfId = Number(insertDriver.run(drvCitraUserId, 'Citra Lestari', 'SIM-A-90819012', 'A', '2028-03-20', '+62-811-2233-4403', makeDriverSvg('C', '#4f46e5', '#3730a3', '#fcd34d')).lastInsertRowid);
    const drvDeniProfId = Number(insertDriver.run(drvDeniUserId, 'Deni Pratama', 'SIM-B1-90813456', 'B1', '2027-09-10', '+62-811-2233-4404', makeDriverSvg('D', '#d97706', '#b45309', '#f6c39a')).lastInsertRowid);

    const insertVehicle = db.prepare(`
      INSERT INTO vehicles (registration_plate, make, model, car_type, year, vin, energy_type, seats, current_odometer, battery_percent, status, last_parking_spot)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Available', ?)
    `);
    const veh1Id = Number(insertVehicle.run('B 1001 FMS', 'Toyota', 'Camry 2.5 V', 'Executive Sedan', 2024, 'MHF11CAMRY0001001', 'Gasoline', 4, 34200, null, 'Basement B1 - Slot A01').lastInsertRowid);
    const veh2Id = Number(insertVehicle.run('B 1002 FMS', 'Toyota', 'Kijang Innova Zenix', 'MPV 7-Seater', 2025, 'MHF11ZENIX0001002', 'Gasoline', 7, 28510, null, 'Basement B1 - Slot A02').lastInsertRowid);
    const veh3Id = Number(insertVehicle.run('B 1003 FMS', 'Honda', 'CR-V 1.5 Turbo', 'SUV', 2024, 'MHR11CRV000001003', 'Gasoline', 5, 41890, null, 'Basement B1 - Slot A03').lastInsertRowid);
    const veh4Id = Number(insertVehicle.run('B 1004 FMS', 'Mitsubishi', 'Xpander Ultimate', 'MPV 7-Seater', 2025, 'MMB11XPAND0001004', 'Gasoline', 7, 19340, null, 'Basement B1 - Slot A04').lastInsertRowid);
    const veh5Id = Number(insertVehicle.run('B 1005 FMS', 'Hyundai', 'Stargazer Prime', 'MPV 7-Seater', 2025, 'KMH11STARG0001005', 'Gasoline', 7, 24100, null, 'Basement B1 - Slot A05').lastInsertRowid);
    const veh6Id = Number(insertVehicle.run('B 2001 EV', 'Hyundai', 'Ioniq 5 Signature', 'Electric SUV', 2025, 'KMH11IONIQ0002001', 'Electric', 5, 15620, 88, 'Basement B1 - EV Charger 01').lastInsertRowid);
    const veh7Id = Number(insertVehicle.run('B 2002 EV', 'BYD', 'Atto 3 Extended', 'Electric SUV', 2025, 'LC011ATTO30002002', 'Electric', 5, 11400, 92, 'Basement B1 - EV Charger 02').lastInsertRowid);
    const veh8Id = Number(insertVehicle.run('B 2003 EV', 'Tesla', 'Model Y Long Range', 'Electric Crossover', 2025, '5YJ11MODLY0002003', 'Electric', 5, 22780, 79, 'Basement B1 - EV Charger 03').lastInsertRowid);

    // Assign fixed default drivers across vehicles
    const assignDefaultDrv = db.prepare('UPDATE vehicles SET default_driver_id = ? WHERE id = ?');
    assignDefaultDrv.run(drvBudiProfId, veh1Id);
    assignDefaultDrv.run(drvAndiProfId, veh2Id);
    assignDefaultDrv.run(drvCitraProfId, veh3Id);
    assignDefaultDrv.run(drvDeniProfId, veh4Id);
    assignDefaultDrv.run(drvBudiProfId, veh5Id);
    assignDefaultDrv.run(drvAndiProfId, veh6Id);
    assignDefaultDrv.run(drvCitraProfId, veh7Id);
    assignDefaultDrv.run(drvDeniProfId, veh8Id);

    // Separate Demo Bus Driver Accounts (inserted after #10 emp_sara so IDs #1..#10 stay unchanged, and isolated from driver_profiles)
    const bus36 = db.prepare("SELECT id FROM shuttle_buses WHERE bus_code = '36 XO' LIMIT 1").get() as { id: number } | undefined;
    const busL50 = db.prepare("SELECT id FROM shuttle_buses WHERE bus_code = 'L 50' LIMIT 1").get() as { id: number } | undefined;
    const insBusDriver = db.prepare(`
      INSERT INTO users (nickname, group_username, password_hash, role, driver_kind, shuttle_bus_id, is_department_admin, department_id, approval_status, approved_at, is_active, contact_number)
      VALUES (?, ?, ?, 'DRV', 'SHUTTLE_BUS', ?, 0, ?, 'APPROVED', datetime('now'), 1, ?)
    `);
    if (bus36) {
      const busDrv1Id = Number(insBusDriver.run('Slamet (Bus 36 XO)', 'bus_36xo', hashPassword('Bus@123'), bus36.id, driverDeptId, '+6281211003600').lastInsertRowid);
      db.prepare('UPDATE shuttle_buses SET driver_user_id = ? WHERE id = ?').run(busDrv1Id, bus36.id);
    }
    if (busL50) {
      const busDrv2Id = Number(insBusDriver.run('Yusuf (Bus L 50)', 'bus_l50', hashPassword('Bus@123'), busL50.id, driverDeptId, '+6281211005000').lastInsertRowid);
      db.prepare('UPDATE shuttle_buses SET driver_user_id = ? WHERE id = ?').run(busDrv2Id, busL50.id);
    }

    const now = new Date();
    const fmt = (d: Date) => d.toISOString();
    const daysAgo = (days: number, hoursOffset = 0) => {
      if (days === 0) {
        return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), Math.max(0, 10 + hoursOffset), 0, 0));
      }
      return new Date(now.getTime() - days * 86400000 + hoursOffset * 3600000);
    };

    const insertCompletedTrip = db.prepare(`
      INSERT INTO trip_requests (requester_id, department_id, vehicle_id, preferred_driver_id, purpose, origin, destination, start_time, end_time, passenger_count, notes, status, start_odometer, end_odometer, distance_km, actual_start_time, actual_end_time, parking_return_note, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'COMPLETED', ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertBooking = db.prepare(`
      INSERT INTO bookings (trip_request_id, vehicle_id, booked_by, purpose, start_time, end_time, buffer_minutes, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 15, 'COMPLETED', ?)
    `);
    const insertAssignment = db.prepare(`
      INSERT INTO assignments (trip_request_id, booking_id, vehicle_id, driver_profile_id, assigned_by, reason, effective_start, effective_end, is_current, acknowledged_at, created_at)
      VALUES (?, ?, ?, ?, ?, 'Approved dispatch', ?, ?, 1, ?, ?)
    `);
    const insertDecision = db.prepare(`
      INSERT INTO approval_decisions (trip_request_id, decider_id, decider_role, decision, reason, created_at)
      VALUES (?, ?, 'ADM', 'APPROVED', 'Approved and dispatched', ?)
    `);

    const sampleTrips = [
      { reqUser: empAlexId, dept: uehsDeptId, veh: veh1Id, drv: drvBudiProfId, purpose: 'Client Infrastructure Audit', origin: 'HQ Tower', dest: 'Data Center Cibitung', start: daysAgo(0, -5), end: daysAgo(0, -2), pax: 3, sOdo: 34115, eOdo: 34200 },
      { reqUser: empSaraId, dept: smdpDeptId, veh: veh6Id, drv: drvAndiProfId, purpose: 'Enterprise Sales Pitch', origin: 'HQ Tower', dest: 'SCBD District 8', start: daysAgo(0, -4), end: daysAgo(0, -2), pax: 2, sOdo: 15582, eOdo: 15620 },
      { reqUser: deptAdminId, dept: msupDeptId, veh: veh2Id, drv: drvCitraProfId, purpose: 'Regional Warehouse Inspection', origin: 'HQ Tower', dest: 'Tangerang Logistics Hub', start: daysAgo(2, -6), end: daysAgo(2, -2), pax: 5, sOdo: 28390, eOdo: 28510 },
      { reqUser: empAlexId, dept: uehsDeptId, veh: veh7Id, drv: drvDeniProfId, purpose: 'Vendor Hardware Acceptance', origin: 'HQ Tower', dest: 'Kemayoran Tech Park', start: daysAgo(3, -5), end: daysAgo(3, -3), pax: 2, sOdo: 11345, eOdo: 11400 },
      { reqUser: empSaraId, dept: smdpDeptId, veh: veh3Id, drv: drvBudiProfId, purpose: 'Key Account Executive Visit', origin: 'HQ Tower', dest: 'BSD Green Office Park', start: daysAgo(12, -6), end: daysAgo(12, -2), pax: 4, sOdo: 41795, eOdo: 41890 },
      { reqUser: deptAdminId, dept: msupDeptId, veh: veh8Id, drv: drvAndiProfId, purpose: 'Airport VIP Transfer', origin: 'HQ Tower', dest: 'Soekarno-Hatta Terminal 3', start: daysAgo(15, -5), end: daysAgo(15, -2), pax: 3, sOdo: 22710, eOdo: 22780 },
    ];

    const tripIds: number[] = [];
    const asnIds: number[] = [];

    for (const t of sampleTrips) {
      const dist = t.eOdo - t.sOdo;
      const res = insertCompletedTrip.run(
        t.reqUser, t.dept, t.veh, t.drv, t.purpose, t.origin, t.dest,
        fmt(t.start), fmt(t.end), t.pax, 'Completed without issue',
        t.sOdo, t.eOdo, dist, fmt(t.start), fmt(t.end), 'Basement B1', fmt(t.start)
      );
      const reqId = Number(res.lastInsertRowid);
      tripIds.push(reqId);
      insertDecision.run(reqId, adminId, fmt(t.start));
      const bRes = insertBooking.run(reqId, t.veh, t.reqUser, t.purpose, fmt(t.start), fmt(t.end), fmt(t.start));
      const aRes = insertAssignment.run(reqId, Number(bRes.lastInsertRowid), t.veh, t.drv, adminId, fmt(t.start), fmt(t.end), fmt(t.start), fmt(t.start));
      asnIds.push(Number(aRes.lastInsertRowid));
    }

    db.prepare(`
      INSERT INTO fuel_records (vehicle_id, trip_request_id, recorded_by, date_time, litres, cost, odometer_km, station)
      VALUES
        (?, ?, ?, ?, 42.5, 58.20, 34200, 'Shell MT Haryono'),
        (?, ?, ?, ?, 48.0, 64.80, 28510, 'Pertamina Kuningan'),
        (?, ?, ?, ?, 39.0, 53.40, 41890, 'Shell BSD')
    `).run(
      veh1Id, tripIds[0], drvBudiUserId, fmt(daysAgo(0, -2)),
      veh2Id, tripIds[2], drvCitraUserId, fmt(daysAgo(2, -2)),
      veh3Id, tripIds[4], drvBudiUserId, fmt(daysAgo(12, -2))
    );

    db.prepare(`
      INSERT INTO ev_charging_records (vehicle_id, trip_request_id, recorded_by, date_time, kwh_added, cost, battery_start_pct, battery_end_pct, odometer_km, station)
      VALUES
        (?, ?, ?, ?, 38.4, 14.50, 34, 88, 15620, 'SPKLU Ultra Fast SCBD'),
        (?, ?, ?, ?, 31.0, 11.80, 41, 92, 11400, 'HQ Basement EV Charger 02'),
        (?, ?, ?, ?, 44.2, 16.90, 22, 79, 22780, 'SPKLU Airport T3')
    `).run(
      veh6Id, tripIds[1], drvAndiUserId, fmt(daysAgo(0, -1)),
      veh7Id, tripIds[3], drvDeniUserId, fmt(daysAgo(3, -2)),
      veh8Id, tripIds[5], drvAndiUserId, fmt(daysAgo(15, -1))
    );

    const insertGps = db.prepare(`
      INSERT INTO location_reports (driver_profile_id, driver_user_id, vehicle_id, assignment_id, latitude, longitude, accuracy_meters, capture_time, server_receipt_time, permission_state, phone_state)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'GRANTED', 'FOREGROUND')
    `);
    const recentTime = new Date(now.getTime() - 6 * 60000).toISOString();
    const staleTime = new Date(now.getTime() - 48 * 60000).toISOString();
    insertGps.run(drvBudiProfId, drvBudiUserId, veh1Id, asnIds[0], -6.2249, 106.8096, 11.4, recentTime, recentTime);
    insertGps.run(drvAndiProfId, drvAndiUserId, veh6Id, asnIds[1], -6.2275, 106.8085, 8.2, recentTime, recentTime);
    insertGps.run(drvCitraProfId, drvCitraUserId, veh2Id, asnIds[2], -6.1783, 106.6319, 18.0, staleTime, staleTime);

    db.prepare("INSERT OR REPLACE INTO system_settings (key, value, updated_at) VALUES ('initial_demo_seeded', '1', datetime('now'))").run();
    db.prepare("INSERT OR REPLACE INTO system_settings (key, value, updated_at) VALUES ('demo_seed_suppressed', '0', datetime('now'))").run();
  });
}
