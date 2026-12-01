import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createPublicStatus } from '../src/public-status.js';
import { createStatusAnnouncements, openStatusDatabase } from '../src/status-announcements.js';

async function listen(server) {
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  return `http://127.0.0.1:${server.address().port}`;
}

async function close(server) {
  if (server.listening) await new Promise((done, fail) => server.close(error => error ? fail(error) : done()));
}

test('public status serves measured outage history even when the Forms4Web origin is offline', async () => {
  const frontend = await mkdtemp(join(tmpdir(), 'forms4web-status-'));
  await mkdir(join(frontend, 'service-status'));
  await writeFile(join(frontend, 'service-status', 'index.html'), '<h1>Forms4Web service status</h1>');
  let time = Date.parse('2026-10-31T23:55:24Z');
  let reportedTime = time;
  let available = true;
  let browserFormAvailable = true;
  const probes = [];
  const target = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/' || req.url === '/app/login') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      const marker = req.url === '/' ? 'website' : 'dashboard';
      return res.end(`<html><head><meta name="forms4web-surface" content="${marker}" /></head></html>`);
    }
    if (req.url === '/api/me') {
      res.statusCode = available ? 401 : 500;
      return res.end(JSON.stringify({ error: available ? 'Sign in to continue.' : 'Unexpected error' }));
    }
    if (req.url === '/api/v1/submissions') {
      let body = '';
      for await (const part of req) body += part;
      probes.push({ url: req.url, method: req.method, body, authorization: req.headers.authorization });
      res.statusCode = 401;
      if (available) res.setHeader('WWW-Authenticate', 'Bearer realm="Forms4Web"');
      return res.end(JSON.stringify({ error: 'Provide a valid API key.' }));
    }
    if (req.url === '/api/submit') {
      let body = '';
      for await (const part of req) body += part;
      const contentType = req.headers['content-type'];
      const accept = req.headers.accept;
      const native = contentType === 'application/x-www-form-urlencoded';
      const fields = native ? Object.fromEntries(new URLSearchParams(body)) : JSON.parse(body);
      probes.push({ method: req.method, contentType, accept, fields });
      res.statusCode = 404;
      if (native) {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        return res.end(browserFormAvailable
          ? '<h1>Your message could not be sent</h1><p>This form could not be found or is paused.</p>'
          : '<h1>Not found</h1>');
      }
      return res.end(JSON.stringify({ success: false, error: available ? 'This form could not be found or is paused.' : 'API route not found.' }));
    }
    res.end(JSON.stringify({
      status: 'operational', checkedAt: new Date(reportedTime).toISOString(),
      services: [{ id: 'storage', name: 'Submission storage', status: 'operational' }, { id: 'api', name: 'Submission API', status: 'operational' }],
    }));
  });
  const origin = await listen(target);
  const options = { origin, frontend, statePath: join(frontend, 'history.sqlite'), now: () => time };
  let observer = createPublicStatus(options);
  const monitor = createServer(observer.app);
  const monitorOrigin = await listen(monitor);
  try {
    const status = async () => (await fetch(`${monitorOrigin}/api/status`)).json();
    const service = (snapshot, id) => snapshot.services.find(entry => entry.id === id);
    const ids = ['submission-endpoint', 'form-submission-endpoint', 'authenticated-submissions', 'public-website', 'dashboard'];
    const empty = await status();
    assert.equal(empty.uptime, null);
    for (const id of ids) {
      assert.equal(service(empty, id).status, 'unknown');
      assert.equal(service(empty, id).uptime, null);
      assert.deepEqual(service(empty, id).history, []);
    }
    await Promise.all([observer.sample(), observer.sample()]);
    const first = await status();
    assert.equal(first.status, 'operational');
    assert.equal(first.checkedAt, '2026-10-31T23:55:24.000Z');
    assert.equal(first.uptimeChecks, 1);
    for (const id of ids) {
      assert.equal(service(first, id).status, 'operational');
      assert.equal(service(first, id).uptimeChecks, 1);
      assert.equal(service(first, id).uptime, 100);
    }
    assert.equal(service(first, 'storage').uptimeChecks, undefined);
    assert.equal(first.services.some(service => service.id === 'api'), false);
    assert.equal(probes.length, 3);
    const fields = { access_key: 'forms4web-monitor', message: 'Availability check' };
    assert.deepEqual(probes.find(entry => entry.accept === 'application/json'), { method: 'POST', contentType: 'application/json', accept: 'application/json', fields });
    assert.deepEqual(probes.find(entry => entry.accept === 'text/html'), { method: 'POST', contentType: 'application/x-www-form-urlencoded', accept: 'text/html', fields });
    assert.deepEqual(probes.find(entry => entry.url === '/api/v1/submissions'), {
      url: '/api/v1/submissions', method: 'POST', body: '{}', authorization: undefined,
    });

    time += 5 * 60_000;
    reportedTime -= 20 * 60_000;
    browserFormAvailable = false;
    await observer.sample();
    const degraded = await status();
    assert.equal(degraded.status, 'degraded');
    assert.equal(service(degraded, 'storage').status, 'unknown');
    assert.equal(service(degraded, 'submission-endpoint').status, 'operational');
    assert.equal(service(degraded, 'form-submission-endpoint').status, 'outage');
    assert.equal(degraded.uptime, 100);

    time += 5 * 60_000;
    reportedTime = time;
    available = false;
    browserFormAvailable = true;
    await observer.sample();
    const routeDegraded = await status();
    assert.equal(routeDegraded.status, 'degraded');
    assert.equal(service(routeDegraded, 'submission-endpoint').status, 'outage');
    assert.equal(service(routeDegraded, 'form-submission-endpoint').status, 'operational');
    assert.equal(service(routeDegraded, 'authenticated-submissions').status, 'outage');
    assert.equal(service(routeDegraded, 'dashboard').status, 'outage');
    assert.equal(service(routeDegraded, 'public-website').status, 'operational');
    assert.equal(service(routeDegraded, 'external-availability').status, 'operational');
    assert.equal(routeDegraded.uptime, 100);

    await close(target);
    time += 5 * 60_000;
    await observer.sample();
    const outage = await status();
    assert.equal(outage.status, 'outage');
    assert.equal(outage.history[1].outageChecks, 1);
    assert.equal(outage.history[1].degradedChecks, 2);
    assert.equal(outage.uptime, 75);
    for (const id of ids) {
      assert.equal(service(outage, id).status, 'outage');
      assert.equal(service(outage, id).uptimeChecks, 4);
      assert.equal(service(outage, id).uptime, id === 'public-website' ? 75 : 50);
    }
    assert.deepEqual(service(outage, 'form-submission-endpoint').history, [
      { date: '2026-10-31', observedChecks: 1, degradedChecks: 0, outageChecks: 0, status: 'operational' },
      { date: '2026-11-01', observedChecks: 3, degradedChecks: 0, outageChecks: 2, status: 'outage' },
    ]);
    assert.match(await (await fetch(`${monitorOrigin}/`)).text(), /Forms4Web service status/);

    await close(monitor);
    await observer.close();
    observer = createPublicStatus(options);
    const restarted = createServer(observer.app);
    const restartedOrigin = await listen(restarted);
    try {
      await observer.sample();
      assert.deepEqual(await (await fetch(`${restartedOrigin}/api/status`)).json(), outage);
    } finally {
      await close(restarted);
    }
  } finally {
    await close(monitor);
    await close(target);
    await observer.close();
    await rm(frontend, { recursive: true, force: true });
  }
});

test('only the previous JSON probe contributes legacy component coverage', async t => {
  const frontend = await mkdtemp(join(tmpdir(), 'forms4web-legacy-status-'));
  await mkdir(join(frontend, 'service-status'));
  await writeFile(join(frontend, 'service-status', 'index.html'), '<h1>Forms4Web service status</h1>');
  const origin = 'https://forms.example.test';
  const statePath = join(frontend, 'history.sqlite');
  let time = Date.parse('2026-11-27T12:00:00Z');
  const observer = createPublicStatus({ origin, statePath, frontend, now: () => time });
  const monitor = createServer(observer.app);
  const servedAt = await listen(monitor);
  const db = openStatusDatabase(statePath);
  t.after(async () => {
    db.close();
    await close(monitor);
    await observer.close();
    await rm(frontend, { recursive: true, force: true });
  });
  db.prepare('INSERT INTO availability_checks VALUES (?, ?, ?, ?, ?)').run(origin, time, new Date(time).toISOString(), 'degraded', JSON.stringify([
    { id: 'submission-endpoint', name: 'Submission endpoint', status: 'degraded' },
    { id: 'dashboard', name: 'Dashboard', status: 'operational' },
  ]));
  const snapshot = async () => (await fetch(servedAt + '/api/status')).json();
  const status = await snapshot();
  assert.equal(status.uptime, 100);
  assert.deepEqual(status.services.find(service => service.id === 'submission-endpoint'), {
    id: 'submission-endpoint', name: 'JSON submissions', status: 'outage', uptime: 0, uptimeChecks: 1,
    history: [{ date: '2026-11-27', observedChecks: 1, degradedChecks: 0, outageChecks: 1, status: 'outage' }],
  });
  assert.deepEqual(status.services.find(service => service.id === 'dashboard'), {
    id: 'dashboard', name: 'Dashboard', status: 'unknown', uptime: null, uptimeChecks: 0, history: [],
  });
  time += 90 * 24 * 60 * 60_000;
  assert.equal((await snapshot()).services.find(service => service.id === 'submission-endpoint').uptimeChecks, 0);
});

test('operator updates reach the public archives without restarting the independent monitor', async t => {
  const frontend = await mkdtemp(join(tmpdir(), 'forms4web-announcements-'));
  await mkdir(join(frontend, 'service-status'));
  await writeFile(join(frontend, 'service-status', 'index.html'), '<h1>Forms4Web service status</h1>');
  const origin = 'https://forms.example.test';
  const statePath = join(frontend, 'history.sqlite');
  let time = Date.parse('2026-11-27T12:00:00Z');
  const now = () => time;
  const monitor = createPublicStatus({ origin, statePath, frontend, now });
  const monitorServer = createServer(monitor.app);
  const servedAt = await listen(monitorServer);
  const db = openStatusDatabase(statePath);
  t.after(async () => {
    db.close();
    await close(monitorServer);
    await monitor.close();
    await rm(frontend, { recursive: true, force: true });
  });

  const snapshot = async () => (await fetch(servedAt + '/api/status')).json();
  const archive = async (kind, month) => (await fetch(servedAt + '/api/announcements?' + new URLSearchParams({ kind, ...(month ? { month } : {}) }))).json();
  assert.deepEqual((await snapshot()).announcements, []);
  assert.deepEqual(await archive('incident'), { appOrigin: origin, month: '2026-11', announcements: [] });
  assert.equal((await fetch(servedAt + '/api/announcements?kind=incident&month=2026-13')).status, 400);
  assert.equal((await fetch(servedAt + '/api/announcements?kind=incident&month=2026-11&month=2026-12')).status, 400);
  assert.equal((await fetch(servedAt + '/api/announcements?kind=other')).status, 400);

  const publisher = createStatusAnnouncements(db, origin, now);
  const alternate = createStatusAnnouncements(db, 'https://other.example.test', now);
  const issue = publisher.incident('Submission timeouts', 'Investigating delayed responses.');
  alternate.incident('An unrelated issue', 'Other instance only.');
  const window = publisher.maintenance('2026-12-01T03:30:00+05:30', '2026-12-01T08:15:00+05:30', 'Database maintenance', 'Some requests may need retrying.');
  assert.equal(window.startsAt, '2026-11-30T22:00:00.000Z');
  assert.equal(window.endsAt, '2026-12-01T02:45:00.000Z');
  assert.throws(() => publisher.maintenance('2026-12-01', '2026-12-02', 'Invalid', 'No zone'), /time zone/);
  assert.throws(() => publisher.maintenance('2026-12-02T00:00:00Z', '2026-12-01T00:00:00Z', 'Invalid', 'Reversed times'), /after its start/);
  assert.deepEqual((await snapshot()).announcements.map(item => item.id), [issue.id, window.id]);
  assert.deepEqual((await archive('maintenance', '2026-11')).announcements, [window]);
  assert.deepEqual((await archive('maintenance', '2026-12')).announcements, [window]);
  assert.deepEqual((await archive('maintenance', '2027-01')).announcements, []);

  time += 2 * 60_000;
  publisher.update(issue.id, 'identified', 'The cause has been identified.');
  time += 2 * 60_000;
  const resolved = publisher.update(issue.id, 'resolved', 'Submissions are processing normally.');
  assert.throws(() => publisher.update(issue.id, 'scheduled', 'Wrong lifecycle.'), /Cannot change/);
  assert.throws(() => alternate.update(issue.id, 'resolved', 'Wrong instance.'), /not found/);
  assert.deepEqual((await snapshot()).announcements.map(item => item.id), [window.id]);
  const saved = (await archive('incident', '2026-11')).announcements;
  assert.deepEqual(saved, [resolved]);
  assert.deepEqual(saved[0].updates.map(item => item.status), ['resolved', 'identified', 'investigating']);
  for (const pathname of ['/incidents', '/maintenance']) {
    const page = await fetch(servedAt + pathname);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Forms4Web service status/);
  }
  assert.equal((await fetch(servedAt + '/api/announcements', { method: 'POST' })).status, 404);
});
