(() => {
  const dayMs = 24 * 60 * 60 * 1000;
  const historyDays = 90;
  const staleAfterMs = 15 * 60 * 1000;
  const number = new Intl.NumberFormat();
  const percent = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 3 });
  const dayFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });
  const checkFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });
  const monthFormat = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const announcementStates = {
    investigating: 'Investigating',
    identified: 'Identified',
    monitoring: 'Monitoring',
    resolved: 'Resolved',
    scheduled: 'Scheduled',
    in_progress: 'In progress',
    completed: 'Completed',
    canceled: 'Canceled',
  };
  const openIncidentStates = new Set(['investigating', 'identified', 'monitoring']);
  const archives = {
    '/incidents': {
      kind: 'incident', link: 'incidents-link', title: 'Incident history', intro: 'Published updates on service disruptions, grouped by the month they began.',
      empty: 'No incidents were published for this month.',
    },
    '/maintenance': {
      kind: 'maintenance', link: 'maintenance-link', title: 'Maintenance', intro: 'Published maintenance windows. All times are in UTC.',
      empty: 'No maintenance windows were published for this month.',
    },
  };
  const labels = {
    operational: 'Operational',
    degraded: 'Degraded',
    outage: 'Outage',
    not_configured: 'Not configured',
    unknown: 'Unknown',
    unobserved: 'Unobserved',
  };
  const summaries = {
    operational: 'All monitored services operational',
    degraded: 'Service degradation detected',
    outage: 'Service outage detected',
    unknown: 'Service health is unknown',
  };

  const byId = (id) => document.getElementById(id);
  const banner = byId('banner');
  const summary = byId('summary');
  const note = byId('update-note');
  const refresh = byId('refresh');
  const appLink = byId('app-link');
  const components = byId('components');
  const services = byId('services');
  const serviceLegend = byId('service-legend');
  const serviceHistoryTemplate = byId('service-history-template');
  const availabilityHistory = byId('availability-history');
  const activeAnnouncements = byId('active-announcements');

  let snapshot;
  let unreachable = false;
  let loading = false;
  let activeVersion;
  let serviceVersion;

  function element(tag, text) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function setText(node, text) {
    if (node.textContent !== text) node.textContent = text;
  }

  function count(value) {
    return Number.isSafeInteger(value) && value > 0 ? value : 0;
  }

  function state(value) {
    if (value === 'not-configured') return 'not_configured';
    return typeof value === 'string' && Object.hasOwn(labels, value) ? value : 'unknown';
  }

  function returnsTo(value) {
    try {
      const url = new URL(value);
      if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash) {
        return url.origin;
      }
    } catch {
      // A malformed application origin should never create a navigation target.
    }
    return null;
  }

  function renderAppLink(appOrigin) {
    const homepage = returnsTo(appOrigin);
    if (homepage) appLink.href = homepage;
    else appLink.removeAttribute('href');
    appLink.hidden = !homepage;
  }

  function announcementStatus(status) {
    return typeof status === 'string' && Object.hasOwn(announcementStates, status) ? announcementStates[status] : 'Update';
  }

  function utcTime(value) {
    const timestamp = typeof value === 'string' ? Date.parse(value) : NaN;
    if (!Number.isFinite(timestamp)) return null;
    const time = element('time', `${checkFormat.format(timestamp)} UTC`);
    time.dateTime = new Date(timestamp).toISOString();
    return time;
  }

  function announcementTiming(entry) {
    const isMaintenance = entry.kind === 'maintenance';
    const first = utcTime(isMaintenance ? entry.startsAt : entry.openedAt);
    if (!first) return null;
    const timing = element('p');
    timing.className = 'announcement-window';
    timing.append(isMaintenance ? 'Window ' : 'Opened ', first);
    const end = isMaintenance ? utcTime(entry.endsAt) : null;
    if (end) timing.append(' – ', end);
    return timing;
  }

  function announcementUpdate(update, includeStatus) {
    const node = element('div');
    const date = utcTime(update.at);
    if (date) {
      const time = element('p');
      time.className = 'announcement-time';
      if (includeStatus) time.append(element('strong', announcementStatus(update.status)), ' · ');
      time.append(date);
      node.append(time);
    }
    const message = element('p', update.message);
    message.className = 'announcement-message';
    node.append(message);
    return node;
  }

  function renderAnnouncements(list, entries) {
    const expanded = new Set(Array.from(list.querySelectorAll('details[open]'), details => details.parentElement.dataset.announcementId));
    const focused = list.contains(document.activeElement) ? document.activeElement.closest('[data-announcement-id]')?.dataset.announcementId : null;
    const rows = entries.filter(entry => typeof entry?.id === 'string' && typeof entry.title === 'string').map(entry => {
      const row = element('li');
      row.dataset.announcementId = entry.id;
      const head = element('div');
      head.className = 'announcement-head';
      const status = element('span', announcementStatus(entry.status));
      status.className = 'announcement-status';
      status.dataset.state = entry.status;
      head.append(element('h3', entry.title), status);
      row.append(head);

      const timing = announcementTiming(entry);
      if (timing) row.append(timing);
      const updates = Array.isArray(entry.updates) ? entry.updates
        .filter(update => typeof update?.message === 'string' && Number.isFinite(Date.parse(update.at)))
        .sort((first, second) => Date.parse(second.at) - Date.parse(first.at)) : [];
      if (updates.length) row.append(announcementUpdate(updates[0], false));

      if (updates.length > 1) {
        const details = element('details');
        details.open = expanded.has(entry.id);
        const older = element('ul');
        older.className = 'announcement-updates';
        for (const update of updates.slice(1)) {
          const item = element('li');
          item.append(announcementUpdate(update, true));
          older.append(item);
        }
        const disclosure = element('summary', 'Earlier updates');
        disclosure.setAttribute('aria-label', `Earlier updates for ${entry.title}`);
        details.append(disclosure, older);
        row.append(details);
      }
      return row;
    });
    list.replaceChildren(...rows);
    list.hidden = !rows.length;
    if (focused) rows.find(row => row.dataset.announcementId === focused)?.querySelector('summary')?.focus();
    return rows.length;
  }

  function renderActiveAnnouncements(entries) {
    if (!Array.isArray(entries)) return;
    const nextVersion = JSON.stringify(entries);
    if (activeVersion === nextVersion) return;
    activeVersion = nextVersion;
    byId('announcements-empty').hidden = Boolean(renderAnnouncements(activeAnnouncements, entries));
    byId('announcements').hidden = false;
  }

  function validMonth(value) {
    return typeof value === 'string' && !value.startsWith('0000') && !value.startsWith('9999') && /^\d{4}-(?:0[1-9]|1[0-2])$/.test(value);
  }

  function formatMonth(month) {
    return monthFormat.format(new Date(`${month}-01T00:00:00Z`));
  }

  function offsetMonth(month, offset) {
    const date = new Date(`${month}-01T00:00:00Z`);
    date.setUTCMonth(date.getUTCMonth() + offset);
    const next = date.toISOString().slice(0, 7);
    return validMonth(next) ? next : null;
  }

  function connectMonthLink(id, path, month) {
    const link = byId(id);
    link.hidden = !month;
    if (!month) return;
    link.href = `${path}?${new URLSearchParams({ month })}`;
    link.setAttribute('aria-label', `${link.textContent}, ${formatMonth(month)}`);
  }

  async function statusData(url) {
    const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error('Status endpoint returned an error');
    return response.json();
  }

  function openArchive(path, archive) {
    const currentMonth = new Date().toISOString().slice(0, 7);
    const requestedMonth = new URLSearchParams(location.search).get('month');
    const month = validMonth(requestedMonth) ? requestedMonth : currentMonth;
    const heading = byId('archive-month');
    const archiveState = byId('archive-state');
    const archiveList = byId('archived-announcements');
    const retry = byId('archive-retry');
    const retryWrap = byId('archive-retry-wrap');
    let busy = false;

    document.title = `${archive.title} · Forms4Web`;
    byId('status-link').removeAttribute('aria-current');
    byId(archive.link).setAttribute('aria-current', 'page');
    setText(byId('archive-title'), archive.title);
    setText(byId('archive-intro'), archive.intro);
    setText(heading, formatMonth(month));
    connectMonthLink('previous-month', path, offsetMonth(month, -1));
    connectMonthLink('next-month', path, offsetMonth(month, 1));
    connectMonthLink('current-month', path, month === currentMonth ? null : currentMonth);
    byId('status-view').hidden = true;
    byId('archive-view').hidden = false;

    async function load() {
      if (busy) return;
      busy = true;
      retry.setAttribute('aria-disabled', 'true');
      setText(archiveState, 'Loading published updates…');
      try {
        const query = new URLSearchParams({ kind: archive.kind, month });
        const data = await statusData(`/api/announcements?${query}`);
        if (data?.month !== month || !Array.isArray(data.announcements)) throw new Error('Unexpected announcement response');
        renderAppLink(data.appOrigin);
        const shown = renderAnnouncements(archiveList, data.announcements);
        setText(archiveState, shown ? `${number.format(shown)} ${shown === 1 ? 'entry' : 'entries'}` : archive.empty);
        if (document.activeElement === retry) heading.focus();
        retryWrap.hidden = true;
      } catch {
        setText(archiveState, 'Published updates are temporarily unavailable.');
        retryWrap.hidden = false;
      } finally {
        busy = false;
        retry.setAttribute('aria-disabled', 'false');
      }
    }

    retry.addEventListener('click', load);
    void load();
  }

  function renderBanner() {
    const checkedAt = snapshot?.checkedAt ? Date.parse(snapshot.checkedAt) : NaN;
    const observed = Number.isFinite(checkedAt);
    let condition = state(snapshot?.status);
    let heading = observed ? (summaries[condition] || summaries.unknown) : 'Waiting for the first check';
    let message = observed ? `Last external check ${checkFormat.format(checkedAt)} UTC` : '';

    if (unreachable) {
      condition = 'monitor-unavailable';
      heading = 'Status monitor unreachable';
      message = observed ? `${message}. Showing the last loaded observations.` : 'No current status is available.';
    } else if (observed && Date.now() - checkedAt > staleAfterMs) {
      condition = 'stale';
      heading = 'Status checks are delayed';
      message = `${message}. Showing the most recent observations.`;
    } else if (observed && condition === 'operational' && Array.isArray(snapshot.announcements)) {
      const incident = snapshot.announcements.some(entry => entry?.kind === 'incident' && openIncidentStates.has(entry.status));
      const maintenance = snapshot.announcements.some(entry => entry?.kind === 'maintenance' && entry.status === 'in_progress');
      if (incident || maintenance) {
        condition = 'degraded';
        heading = incident ? 'Service incident reported' : 'Maintenance in progress';
      }
    }

    banner.dataset.state = condition;
    setText(summary, heading);
    setText(note, message);
    note.hidden = !message;
  }

  function renderServices(entries) {
    const version = JSON.stringify([new Date().toISOString().slice(0, 10), entries]);
    if (serviceVersion === version) return;
    const expanded = new Set(Array.from(services.querySelectorAll('details[open]'), details => details.closest('[data-service-id]').dataset.serviceId));
    const focused = services.contains(document.activeElement) ? document.activeElement.closest('[data-service-id]')?.dataset.serviceId : null;
    let hasHistory = false;
    const rows = entries.filter((service) => typeof service?.name === 'string' && service.name.trim()).map((service) => {
      const row = element('li');
      row.dataset.serviceId = typeof service.id === 'string' ? service.id : service.name;
      const serviceState = state(service.status);
      row.dataset.state = serviceState;
      const heading = element('div');
      heading.className = 'service-heading';
      const detail = element('span');
      detail.className = 'service-state';
      const dot = element('i');
      dot.className = 'state-dot';
      dot.setAttribute('aria-hidden', 'true');
      detail.append(dot, document.createTextNode(labels[serviceState]));
      heading.append(element('h3', service.name), detail);
      row.append(heading);
      if (Array.isArray(service.history) && Object.hasOwn(service, 'uptimeChecks')) {
        hasHistory = true;
        const history = serviceHistoryTemplate.content.firstElementChild.cloneNode(true);
        history.querySelector('summary').setAttribute('aria-label', `View daily checks for ${service.name}`);
        history.querySelector('details').open = expanded.has(row.dataset.serviceId);
        renderHistory(service, history, { component: true });
        row.append(history);
      }
      return row;
    });
    services.replaceChildren(...rows);
    if (focused) rows.find(row => row.dataset.serviceId === focused)?.querySelector('summary')?.focus({ preventScroll: true });
    serviceVersion = version;
    serviceLegend.hidden = !hasHistory;
    components.hidden = !rows.length;
  }

  function observationsByDay(entries) {
    const observed = new Map(entries.map((item) => [item?.date, item]));
    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);
    const first = today.getTime() - (historyDays - 1) * dayMs;
    return Array.from({ length: historyDays }, (_, index) => {
      const time = new Date(first + index * dayMs);
      const date = time.toISOString().slice(0, 10);
      const item = observed.get(date);
      const checks = count(item?.observedChecks);
      const outages = Math.min(checks, count(item?.outageChecks));
      const degraded = Math.min(checks - outages, count(item?.degradedChecks));
      const condition = checks ? state(item?.status) : 'unobserved';
      return { time, date, checks, outages, degraded, state: condition };
    });
  }

  function checkDetails(day) {
    if (!day.checks) return 'No recorded checks';
    const observations = [`${number.format(day.checks)} ${day.checks === 1 ? 'check' : 'checks'}`];
    if (day.degraded) observations.push(`${number.format(day.degraded)} degraded`);
    if (day.outages) observations.push(`${number.format(day.outages)} ${day.outages === 1 ? 'outage' : 'outages'}`);
    return `${labels[day.state]} · ${observations.join(', ')}`;
  }

  function renderHistory(data, region, { component = false } = {}) {
    const uptime = region.querySelector('.observed-uptime');
    const coverage = region.querySelector('.coverage');
    const calendar = region.querySelector('.calendar');
    const range = region.querySelector('.calendar-range');
    const daily = region.querySelector('.history-details');
    const dailyChecks = region.querySelector('.daily-checks');
    const days = observationsByDay(data.history);
    const checkCount = count(data.uptimeChecks);
    const unobservedDays = days.filter((entry) => !entry.checks).length;
    const validUptime = checkCount > 0 && Number.isFinite(data.uptime) && data.uptime >= 0 && data.uptime <= 100;
    uptime.hidden = !validUptime;
    setText(uptime, validUptime ? `${percent.format(data.uptime / 100)} observed uptime` : '');

    const checkLabel = checkCount === 1 ? 'check' : 'checks';
    const probeLabel = component ? `${checkLabel} for this service` : `external ${checkLabel}`;
    const emptyNote = component ? 'No checks recorded for this service yet.' : 'No external checks recorded yet.';
    const observationNote = checkCount ? `Based on ${number.format(checkCount)} ${probeLabel}.` : emptyNote;
    const coverageNote = unobservedDays ? ` ${unobservedDays} of ${historyDays} days have no observations.` : '';
    const scope = component ? '' : 'Overall uptime tracks the main health endpoint. ';
    setText(coverage, scope + observationNote + coverageNote);

    const blocks = days.map((day) => {
      const block = element('div');
      block.dataset.state = day.state;
      block.title = `${day.date} UTC · ${checkDetails(day)}`;
      return block;
    });
    const details = [...days].reverse().map((day) => {
      const row = element('li');
      const date = element('time', dayFormat.format(day.time));
      date.dateTime = day.date;
      row.append(date, element('span', checkDetails(day)));
      return row;
    });
    calendar.replaceChildren(...blocks);
    range.replaceChildren(element('span', dayFormat.format(days[0].time)), element('span', `${dayFormat.format(days.at(-1).time)} UTC`));
    dailyChecks.replaceChildren(...details);
    calendar.hidden = range.hidden = daily.hidden = false;
    region.querySelector('.legend')?.removeAttribute('hidden');
  }

  async function reload() {
    if (loading) return;
    loading = true;
    refresh.setAttribute('aria-disabled', 'true');

    try {
      const data = await statusData('/api/status');
      if (!data || !Array.isArray(data.history) || !Array.isArray(data.services) || !Object.hasOwn(data, 'uptimeChecks')) {
        throw new Error('Unexpected status response');
      }

      snapshot = data;
      unreachable = false;
      renderAppLink(data.appOrigin);
      renderActiveAnnouncements(data.announcements);
      renderServices(data.services);
      renderHistory(data, availabilityHistory);
    } catch {
      unreachable = true;
    } finally {
      renderBanner();
      loading = false;
      refresh.setAttribute('aria-disabled', 'false');
    }
  }

  const path = location.pathname.replace(/\/+$/, '');
  if (Object.hasOwn(archives, path)) {
    openArchive(path, archives[path]);
    return;
  }

  refresh.addEventListener('click', reload);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void reload();
  });
  setInterval(() => {
    if (!document.hidden) void reload();
  }, 60000);
  void reload();
})();
