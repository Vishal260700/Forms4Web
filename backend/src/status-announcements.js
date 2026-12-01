import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const day = 24 * 60 * 60_000;
const transitions = {
  incident: {
    investigating: ['identified', 'monitoring', 'resolved'],
    identified: ['monitoring', 'resolved'],
    monitoring: ['identified', 'resolved'],
    resolved: [],
  },
  maintenance: {
    scheduled: ['in_progress', 'completed', 'canceled'],
    in_progress: ['completed', 'canceled'],
    completed: [],
    canceled: [],
  },
};

export function statusTargetOrigin(value) {
  let url;
  try { url = new URL(value); } catch {
    throw new Error('Set STATUS_TARGET_ORIGIN to the Forms4Web HTTPS origin.');
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('STATUS_TARGET_ORIGIN must be a bare HTTPS origin or a loopback HTTP origin.');
  }
  return url.origin;
}

export function openStatusDatabase(statePath) {
  if (statePath !== ':memory:') mkdirSync(dirname(resolve(statePath)), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(statePath);
  db.exec('PRAGMA busy_timeout = 3000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  return db;
}

function monthRange(value) {
  if (typeof value !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(value) || value.startsWith('0000') || value.startsWith('9999')) {
    throw new Error('Use a UTC calendar month in YYYY-MM format.');
  }
  const start = new Date(`${value}-01T00:00:00.000Z`);
  const end = new Date(start);
  end.setUTCMonth(end.getUTCMonth() + 1);
  return [start.toISOString(), end.toISOString()];
}

export function validAnnouncementMonth(value) {
  try { monthRange(value); return true; } catch { return false; }
}

function requiredText(value, limit, label) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > limit) throw new Error(`${label} must contain between 1 and ${limit} characters.`);
  return text;
}

function timestamp(value) {
  if (!z.iso.datetime({ offset: true }).safeParse(value).success || !Number.isFinite(Date.parse(value))) {
    throw new Error('Enter a full ISO 8601 date and time with a time zone.');
  }
  return new Date(value).toISOString();
}

export function createStatusAnnouncements(db, origin, now = Date.now) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS status_announcements (
      id TEXT PRIMARY KEY, origin TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('incident','maintenance')),
      title TEXT NOT NULL, status TEXT NOT NULL, opened_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      starts_at TEXT, ends_at TEXT
    );
    CREATE INDEX IF NOT EXISTS status_announcement_archive ON status_announcements (origin, kind, opened_at);
    CREATE TABLE IF NOT EXISTS status_announcement_updates (
      sequence INTEGER PRIMARY KEY, announcement_id TEXT NOT NULL REFERENCES status_announcements(id) ON DELETE CASCADE,
      status TEXT NOT NULL, message TEXT NOT NULL, published_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS status_announcement_timeline ON status_announcement_updates (announcement_id, sequence);
  `);

  const find = db.prepare('SELECT * FROM status_announcements WHERE origin = ? AND id = ?');
  const updatesFor = db.prepare(`
    SELECT status, message, published_at AS at FROM status_announcement_updates WHERE announcement_id = ? ORDER BY sequence DESC
  `);
  const insert = db.prepare(`
    INSERT INTO status_announcements (id, origin, kind, title, status, opened_at, updated_at, starts_at, ends_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertUpdate = db.prepare(`
    INSERT INTO status_announcement_updates (announcement_id, status, message, published_at) VALUES (?, ?, ?, ?)
  `);
  const saveStatus = db.prepare('UPDATE status_announcements SET status = ?, updated_at = ? WHERE id = ?');
  const incidentArchive = db.prepare(`
    SELECT * FROM status_announcements WHERE origin = ? AND kind = 'incident' AND opened_at >= ? AND opened_at < ?
    ORDER BY opened_at DESC, id
  `);
  const maintenanceArchive = db.prepare(`
    SELECT * FROM status_announcements WHERE origin = ? AND kind = 'maintenance' AND starts_at < ? AND ends_at > ?
    ORDER BY starts_at ASC, id
  `);
  const overview = db.prepare(`
    SELECT * FROM status_announcements WHERE origin = ? AND (
      (kind = 'incident' AND status <> 'resolved') OR
      (kind = 'maintenance' AND (status = 'in_progress' OR (status = 'scheduled' AND ends_at > ? AND starts_at <= ?)))
    ) ORDER BY kind, starts_at ASC, opened_at DESC, id
  `);

  function read(row) {
    return {
      id: row.id, kind: row.kind, title: row.title, status: row.status,
      openedAt: row.opened_at, updatedAt: row.updated_at, startsAt: row.starts_at, endsAt: row.ends_at,
      updates: updatesFor.all(row.id).map(update => ({ ...update })),
    };
  }

  function write(action) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function publish(kind, rawTitle, rawMessage, rawStart, rawEnd) {
    const title = requiredText(rawTitle, 120, 'Title');
    const message = requiredText(rawMessage, 2_000, 'Update');
    const at = new Date(now()).toISOString();
    const maintenance = kind === 'maintenance';
    const start = maintenance ? timestamp(rawStart) : null;
    const end = maintenance ? timestamp(rawEnd) : null;
    if (maintenance && (end <= start || end <= at)) throw new Error('The maintenance end must be after its start and in the future.');
    const id = randomUUID();
    const status = maintenance ? 'scheduled' : 'investigating';
    return write(() => {
      insert.run(id, origin, kind, title, status, at, at, start, end);
      insertUpdate.run(id, status, message, at);
      return read(find.get(origin, id));
    });
  }

  return {
    incident: (title, message) => publish('incident', title, message),
    maintenance: (start, end, title, message) => publish('maintenance', title, message, start, end),
    update(id, status, rawMessage) {
      const message = requiredText(rawMessage, 2_000, 'Update');
      return write(() => {
        const previous = find.get(origin, id);
        if (!previous) throw new Error('Announcement not found.');
        if (previous.status !== status && !transitions[previous.kind][previous.status].includes(status)) {
          throw new Error(`Cannot change ${previous.kind} from ${previous.status} to ${status}.`);
        }
        const at = new Date(Math.max(now(), Date.parse(previous.updated_at))).toISOString();
        saveStatus.run(status, at, id);
        insertUpdate.run(id, status, message, at);
        return read(find.get(origin, id));
      });
    },
    archive(kind, month = new Date(now()).toISOString().slice(0, 7)) {
      const [start, end] = monthRange(month);
      const rows = kind === 'incident' ? incidentArchive.all(origin, start, end) : maintenanceArchive.all(origin, end, start);
      return { month, announcements: rows.map(read) };
    },
    overview() {
      const time = now();
      return overview.all(origin, new Date(time).toISOString(), new Date(time + 30 * day).toISOString()).map(read);
    },
  };
}

const help = `status:announce commands
  list incident|maintenance [YYYY-MM]
  incident TITLE MESSAGE
  maintenance START_ISO END_ISO TITLE MESSAGE
  update ID STATUS MESSAGE`;

function runCli([action, ...args]) {
  if (action === '--help' || !action) return console.log(help);
  const origin = statusTargetOrigin(process.env.STATUS_TARGET_ORIGIN);
  const db = openStatusDatabase(process.env.STATUS_STATE_PATH || './data/public-status.sqlite');
  try {
    const announcements = createStatusAnnouncements(db, origin);
    let result;
    if (action === 'incident' && args.length === 2) result = announcements.incident(...args);
    else if (action === 'maintenance' && args.length === 4) result = announcements.maintenance(...args);
    else if (action === 'update' && args.length === 3) result = announcements.update(...args);
    else if (action === 'list' && args.length <= 2 && Object.hasOwn(transitions, args[0])) result = announcements.archive(...args);
    else throw new Error(help);
    console.log(JSON.stringify(result, null, 2));
  } finally {
    db.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { runCli(process.argv.slice(2)); } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
