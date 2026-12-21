import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Express, Request, Response } from 'express';
import { getDb, getDbFilePath, type AppDatabase } from './db.ts';
import { requireAuth, requireRoles } from './auth.ts';
import { recordAudit } from './audit.ts';

const BACKUP_FILE_RE = /^galaxyfleet-backup-[a-zA-Z0-9._-]+\.db$/;
const MAX_ROTATED_BACKUPS = 7;

export interface BackupFileInfo {
  filename: string;
  size_bytes: number;
  created_at: string;
}

export function resolveBackupDir(): string {
  const dbPath = getDbFilePath();
  if (!dbPath || dbPath === ':memory:') {
    const dir = path.join(os.tmpdir(), 'galaxyfleet-backups');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }
  const dir = path.join(path.dirname(dbPath), 'backups');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function listBackupSnapshots(): BackupFileInfo[] {
  const dir = resolveBackupDir();
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir).filter((f) => BACKUP_FILE_RE.test(f));
  const out: BackupFileInfo[] = [];
  for (const filename of entries) {
    try {
      const stat = fs.statSync(path.join(dir, filename));
      if (!stat.isFile()) continue;
      out.push({
        filename,
        size_bytes: stat.size,
        created_at: stat.mtime.toISOString(),
      });
    } catch {}
  }
  return out.sort((a, b) => b.created_at.localeCompare(a.created_at));
}

export function pruneOldBackups(keepCount = MAX_ROTATED_BACKUPS): number {
  const dir = resolveBackupDir();
  const list = listBackupSnapshots();
  let removed = 0;
  for (const item of list.slice(keepCount)) {
    try {
      fs.unlinkSync(path.join(dir, item.filename));
      removed++;
    } catch {}
  }
  return removed;
}

export function createSqliteBackupSnapshot(db: AppDatabase, label = 'manual'): {
  filename: string;
  fullPath: string;
  size_bytes: number;
  created_at: string;
} {
  const dir = resolveBackupDir();
  const safeLabel = String(label || 'manual')
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, 20) || 'manual';
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filename = `galaxyfleet-backup-${stamp}-${safeLabel}.db`;
  const fullPath = path.join(dir, filename);
  if (fs.existsSync(fullPath)) {
    fs.unlinkSync(fullPath);
  }

  // SQLite VACUUM INTO creates a clean, consistent hot online snapshot without blocking active readers.
  const escapedPath = fullPath.replace(/'/g, "''");
  db.exec(`VACUUM INTO '${escapedPath}';`);

  const stat = fs.statSync(fullPath);
  pruneOldBackups(MAX_ROTATED_BACKUPS);

  return {
    filename,
    fullPath,
    size_bytes: stat.size,
    created_at: stat.mtime.toISOString(),
  };
}

let dailyBackupTimer: NodeJS.Timeout | null = null;

export function ensureDailyBackupRotation(): void {
  const dbPath = getDbFilePath();
  if (!dbPath || dbPath === ':memory:') return;

  const maybeRunDaily = () => {
    try {
      const todayPrefix = new Date().toISOString().slice(0, 10);
      const existing = listBackupSnapshots();
      const alreadyHasToday = existing.some((b) => b.filename.includes(todayPrefix) && b.filename.includes('-daily.db'));
      if (!alreadyHasToday) {
        createSqliteBackupSnapshot(getDb(), 'daily');
      }
    } catch {
      // Non-fatal: hosting environment may restrict writes temporarily
    }
  };

  maybeRunDaily();
  if (!dailyBackupTimer) {
    dailyBackupTimer = setInterval(maybeRunDaily, 6 * 3600_000);
    dailyBackupTimer.unref?.();
  }
}

export function registerBackupRoutes(app: Express): void {
  ensureDailyBackupRotation();

  app.get('/api/admin/system/backups', requireAuth, requireRoles(['ADM']), (_req: Request, res: Response) => {
    const backups = listBackupSnapshots();
    res.json({
      backups,
      retention_days: MAX_ROTATED_BACKUPS,
      db_mode: getDbFilePath() === ':memory:' ? 'memory' : 'file',
    });
  });

  app.post('/api/admin/system/backups/create', requireAuth, requireRoles(['ADM']), (req: Request, res: Response) => {
    try {
      const db = getDb();
      const snap = createSqliteBackupSnapshot(db, 'manual');
      recordAudit(db, req.user, 'SYSTEM_DB_BACKUP_CREATED', 'SYSTEM', 0, null, {
        filename: snap.filename,
        size_bytes: snap.size_bytes,
      });
      res.status(201).json({
        backup: {
          filename: snap.filename,
          size_bytes: snap.size_bytes,
          created_at: snap.created_at,
        },
        backups: listBackupSnapshots(),
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Failed to create SQLite database backup.' });
    }
  });

  app.get('/api/admin/system/backups/download', requireAuth, requireRoles(['ADM']), (req: Request, res: Response) => {
    try {
      const db = getDb();
      const requested = req.query.filename ? String(req.query.filename).trim() : '';
      let targetPath = '';
      let targetName = '';

      if (requested) {
        if (!BACKUP_FILE_RE.test(requested) || path.basename(requested) !== requested || requested.includes('..')) {
          res.status(400).json({ error: 'Invalid backup filename' });
          return;
        }
        const candidate = path.join(resolveBackupDir(), requested);
        if (!fs.existsSync(candidate)) {
          res.status(404).json({ error: 'Backup snapshot not found' });
          return;
        }
        targetPath = candidate;
        targetName = requested;
      } else {
        const snap = createSqliteBackupSnapshot(db, 'download');
        targetPath = snap.fullPath;
        targetName = snap.filename;
      }

      const buf = fs.readFileSync(targetPath);
      recordAudit(db, req.user, 'SYSTEM_DB_BACKUP_DOWNLOADED', 'SYSTEM', 0, null, {
        filename: targetName,
        size_bytes: buf.length,
      });
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename="${targetName}"`);
      res.send(buf);
    } catch (err: any) {
      res.status(500).json({ error: err?.message || 'Failed to download SQLite database backup.' });
    }
  });
}
