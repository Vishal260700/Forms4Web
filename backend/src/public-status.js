import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { z } from 'zod';
import { createStatusAnnouncements, openStatusDatabase, statusTargetOrigin, validAnnouncementMonth } from './status-announcements.js';

const interval = 5 * 60_000;
const day = 24 * 60 * 60_000;
const externalId = 'external-availability';
const measuredServices = [
  { id: 'submission-endpoint', name: 'JSON submissions' },
  { id: 'form-submission-endpoint', name: 'HTML form submissions' },
  { id: 'authenticated-submissions', name: 'Authenticated submissions' },
  { id: 'public-website', name: 'Public website' },
  { id: 'dashboard', name: 'Dashboard' },
];
const reservedServiceIds = new Set([externalId, 'api', ...measuredServices.map(service => service.id)]);
const probeFields = { access_key: 'forms4web-monitor', message: 'Availability check' };
const missingForm = 'This form could not be found or is paused.';
const healthStatus = z.enum(['operational', 'degraded', 'outage', 'unavailable', 'unknown', 'not_configured']);
const health = z.object({
  status: healthStatus,
  checkedAt: z.string().nullable(),
  services: z.array(z.object({
    id: z.string().min(1).max(80),
    name: z.string().min(1).max(120),
    status: healthStatus,
  })).max(20),
});

async function checkResponse(url, options, { status, mime, matches }) {
  try {
    const response = await fetch(url, options);
    const contentType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if ((status ? response.status !== status : !response.ok) || contentType !== mime) {
      await response.body?.cancel();
      return false;
    }
    return await matches(response);
  } catch {
    return false;
  }
}

function checkSubmissionEndpoint(origin, options, native) {
  const mime = native ? 'text/html' : 'application/json';
  return checkResponse(`${origin}/api/submit`, {
    ...options,
    method: 'POST',
    headers: { Accept: mime, 'Content-Type': native ? 'application/x-www-form-urlencoded' : 'application/json' },
    // Issued access keys are UUIDs. This reaches the form lookup without writing a submission.
    body: native ? new URLSearchParams(probeFields).toString() : JSON.stringify(probeFields),
  }, {
    status: 404,
    mime,
    async matches(response) {
      if (native) {
        const html = await response.text();
        return html.includes('<h1>Your message could not be sent</h1>') && html.includes(`<p>${missingForm}</p>`);
      }
      const result = await response.json();
      return result?.success === false && result?.error === missingForm;
    },
  });
}

function checkAuthenticatedSubmissions(origin, options) {
  return checkResponse(`${origin}/api/v1/submissions`, {
    ...options,
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: '{}',
  }, {
    status: 401,
    mime: 'application/json',
    async matches(response) {
      const result = await response.json();
      return response.headers.get('www-authenticate') === 'Bearer realm="Forms4Web"' && result?.error === 'Provide a valid API key.';
    },
  });
}

function checkPage(origin, path, surface, options) {
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(new URL(origin).hostname);
  return checkResponse(origin + path, { ...options, headers: { Accept: 'text/html' } }, {
    mime: 'text/html',
    async matches(response) {
      const html = await response.text();
      const marker = html.match(/<meta\s+name=["']forms4web-surface["']\s+content=["'](website|dashboard|development)["']\s*\/?>/i)?.[1];
      return marker === surface || (local && marker === 'development');
    },
  });
}

async function checkDashboard(origin, options) {
  const [shell, auth] = await Promise.all([
    checkPage(origin, '/app/login', 'dashboard', options),
    checkResponse(`${origin}/api/me`, { ...options, headers: { Accept: 'application/json' } }, {
      status: 401,
      mime: 'application/json',
      async matches(response) { return (await response.json())?.error === 'Sign in to continue.'; },
    }),
  ]);
  return shell && auth;
}

async function checkHealth(origin, options, now) {
  try {
    const response = await fetch(`${origin}/api/status`, { ...options, headers: { Accept: 'application/json' } });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('Health endpoint unavailable');
    }
    const upstream = health.parse(await response.json());
    const age = now() - Date.parse(upstream.checkedAt ?? '');
    const fresh = Number.isFinite(age) && age >= -interval && age <= 3 * interval;
    const services = upstream.services.filter(service => !reservedServiceIds.has(service.id));
    return { operational: fresh && upstream.status === 'operational', services: services.map(service => fresh ? service : { ...service, status: 'unknown' }) };
  } catch {
    return null;
  }
}

async function observe(origin, now) {
  const options = { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(5_000) };
  const [upstream, ...checks] = await Promise.all([
    checkHealth(origin, options, now),
    checkSubmissionEndpoint(origin, options, false),
    checkSubmissionEndpoint(origin, options, true),
    checkAuthenticatedSubmissions(origin, options),
    checkPage(origin, '/', 'website', options),
    checkDashboard(origin, options),
  ]);
  const external = { id: externalId, name: 'External availability', status: upstream ? 'operational' : 'outage' };
  const measured = measuredServices.map((service, index) => ({ ...service, measured: true, status: checks[index] ? 'operational' : 'outage' }));
  const status = !upstream ? 'outage' : upstream.operational && checks.every(Boolean) ? 'operational' : 'degraded';
  return { status, services: [external, ...measured, ...(upstream?.services ?? [])] };
}

function summarizeHistory(rows) {
  const history = rows.map(record => ({
    ...record,
    status: record.outageChecks ? 'outage' : record.degradedChecks ? 'degraded' : 'operational',
  }));
  const uptimeChecks = history.reduce((count, record) => count + record.observedChecks, 0);
  const outageChecks = history.reduce((count, record) => count + record.outageChecks, 0);
  return { history, uptime: uptimeChecks ? (uptimeChecks - outageChecks) * 100 / uptimeChecks : null, uptimeChecks };
}

export function createPublicStatus({ origin, statePath, frontend, now = Date.now }) {
  const appOrigin = statusTargetOrigin(origin);
  const assets = resolve(frontend, 'service-status');
  const index = resolve(assets, 'index.html');
  if (!existsSync(index)) throw new Error('Build the Forms4Web frontend before starting its public status service.');
  const db = openStatusDatabase(statePath);
  const announcements = createStatusAnnouncements(db, appOrigin, now);
  db.exec(`
    CREATE TABLE IF NOT EXISTS availability_checks (
      origin TEXT NOT NULL, slot INTEGER NOT NULL, checked_at TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('operational', 'degraded', 'outage')),
      services TEXT NOT NULL, PRIMARY KEY (origin, slot)
    );
  `);
  const alreadyObserved = db.prepare('SELECT 1 FROM availability_checks WHERE origin = ? AND slot = ?');
  const insert = db.prepare('INSERT OR IGNORE INTO availability_checks (origin, slot, checked_at, status, services) VALUES (?, ?, ?, ?, ?)');
  const prune = db.prepare('DELETE FROM availability_checks WHERE slot < ?');
  const latest = db.prepare('SELECT checked_at, status, services FROM availability_checks WHERE origin = ? AND slot BETWEEN ? AND ? ORDER BY slot DESC LIMIT 1');
  const byDate = db.prepare(`
    SELECT substr(checked_at, 1, 10) AS date, count(*) AS observedChecks,
      sum(status = 'degraded') AS degradedChecks, sum(status = 'outage') AS outageChecks
    FROM availability_checks WHERE origin = ? AND slot BETWEEN ? AND ? GROUP BY date ORDER BY date
  `);
  // Earlier releases recorded failed JSON probes as "degraded". The probe was already binary.
  const byServiceDate = db.prepare(`
    SELECT json_extract(service.value, '$.id') AS serviceId, substr(checks.checked_at, 1, 10) AS date,
      count(*) AS observedChecks, 0 AS degradedChecks,
      sum(json_extract(service.value, '$.status') <> 'operational') AS outageChecks
    FROM availability_checks AS checks, json_each(checks.services) AS service
    WHERE checks.origin = ? AND checks.slot BETWEEN ? AND ?
      AND json_extract(service.value, '$.id') IN (${measuredServices.map(() => '?').join(', ')})
      AND json_extract(service.value, '$.status') IN ('operational', 'degraded', 'outage')
      AND (json_extract(service.value, '$.measured') = 1 OR json_extract(service.value, '$.id') = 'submission-endpoint')
    GROUP BY serviceId, date ORDER BY serviceId, date
  `);
  const historyStart = time => Math.floor(time / day) * day - 89 * day;

  let active;
  let timer;
  let cachedObservation;
  async function sample() {
    if (active) return active;
    const startedAt = now();
    const slot = Math.floor(startedAt / interval) * interval;
    if (alreadyObserved.get(appOrigin, slot)) return;
    active = observe(appOrigin, now).then(({ status, services }) => {
      insert.run(appOrigin, slot, new Date(startedAt).toISOString(), status, JSON.stringify(services));
      prune.run(historyStart(now()));
      cachedObservation = undefined;
    }).finally(() => { active = undefined; });
    return active;
  }

  function observations() {
    const time = now();
    const start = historyStart(time);
    const slot = Math.floor(time / interval) * interval;
    const current = latest.get(appOrigin, start, slot);
    const checkedAt = current?.checked_at ?? null;
    // Read once per new sample or UTC date. Announcements can change independently.
    if (cachedObservation && cachedObservation.start === start && cachedObservation.checkedAt === checkedAt && cachedObservation.slot === slot) {
      return cachedObservation.data;
    }
    const saved = current ? JSON.parse(current.services) : [];
    const savedById = new Map(saved.filter(service => service.measured || service.id === 'submission-endpoint').map(service => [service.id, service]));
    const grouped = new Map(measuredServices.map(service => [service.id, []]));
    for (const { serviceId, ...record } of byServiceDate.all(appOrigin, start, slot, ...grouped.keys())) grouped.get(serviceId).push(record);
    const measured = measuredServices.map(service => {
      const previous = savedById.get(service.id)?.status;
      return {
        ...service,
        status: previous === 'degraded' ? 'outage' : previous ?? 'unknown',
        ...summarizeHistory(grouped.get(service.id)),
      };
    });
    const data = {
      status: current?.status ?? 'unknown',
      checkedAt,
      services: [...saved.filter(service => service.id === externalId), ...measured,
        ...saved.filter(service => !reservedServiceIds.has(service.id))],
      ...summarizeHistory(byDate.all(appOrigin, start, slot)),
    };
    cachedObservation = { start, slot, checkedAt: data.checkedAt, data };
    return data;
  }

  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.set({
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    });
    next();
  });
  app.get('/api/status', (_req, res) => res.json({ appOrigin, ...observations(), announcements: announcements.overview() }));
  app.get('/api/announcements', (req, res) => {
    const { kind, month } = req.query;
    if (!['incident', 'maintenance'].includes(kind)) return res.status(400).json({ error: 'Choose incident or maintenance.' });
    if (month !== undefined && !validAnnouncementMonth(month)) return res.status(400).json({ error: 'Use a UTC calendar month in YYYY-MM format.' });
    return res.json({ appOrigin, ...announcements.archive(kind, month) });
  });
  app.get(['/', '/status', '/incidents', '/maintenance'], (_req, res) => res.sendFile(index, { cacheControl: false }));
  app.get('/favicon.svg', (_req, res) => res.sendFile(resolve(frontend, 'favicon.svg'), { cacheControl: false }));
  app.use('/service-status', express.static(assets, { index: false, redirect: false }));
  app.use('/fonts', express.static(resolve(frontend, 'fonts'), { index: false, redirect: false }));
  return {
    app,
    sample,
    start() {
      const tick = () => { void sample().catch(() => console.error('Could not record the external availability check.')); };
      tick();
      timer = setInterval(tick, interval);
      timer.unref();
    },
    async close() {
      clearInterval(timer);
      try { await active; } finally { db.close(); }
    },
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const service = createPublicStatus({
    origin: process.env.STATUS_TARGET_ORIGIN,
    statePath: process.env.STATUS_STATE_PATH || './data/public-status.sqlite',
    frontend: process.env.STATUS_FRONTEND_DIST || '../frontend/dist',
  });
  const host = process.env.STATUS_HOST || '127.0.0.1';
  const port = Number(process.env.STATUS_PORT || 8789);
  const server = service.app.listen(port, host, () => {
    console.log(`Forms4Web public status is listening on ${host}:${port}.`);
    service.start();
  });
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => server.close(() => {
      void service.close().catch(() => { process.exitCode = 1; });
    }));
  }
}
