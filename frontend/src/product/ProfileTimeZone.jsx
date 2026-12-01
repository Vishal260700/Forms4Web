import { useMemo, useState } from 'react';
import { ProductButton } from './components';
import WorkspaceDialog from './WorkspaceDialog';

const deviceTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const timeZones = ['UTC', ...(Intl.supportedValuesOf?.('timeZone') ?? []), deviceTimeZone].filter(Boolean);

function timeZoneInfo(zone, date) {
  try {
    const parts = new Intl.DateTimeFormat('en', { timeZone: zone, timeZoneName: 'longOffset', hour: 'numeric' }).formatToParts(date);
    const offset = parts.find(part => part.type === 'timeZoneName')?.value.replace(/^GMT/, 'UTC') ?? '';
    const match = /^UTC([+-])(\d{2}):(\d{2})$/.exec(offset);
    const minutes = match ? (Number(match[2]) * 60 + Number(match[3])) * (match[1] === '-' ? -1 : 1) : 0;
    return { zone, label: zone.replaceAll('_', ' '), offset, minutes };
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return null;
  }
}

export function timeZoneLabel(zone) {
  if (!zone) return 'Use device time zone';
  const info = timeZoneInfo(zone, new Date());
  return info?.offset && info.label !== info.offset ? `${info.offset} · ${info.label}` : zone.replaceAll('_', ' ');
}

export default function ProfileTimeZone({ current, onChoose, onClose }) {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(current);
  const [today] = useState(() => new Date());
  const options = useMemo(() => [...new Set([...timeZones, current].filter(Boolean))]
    .map(zone => timeZoneInfo(zone, today) ?? { zone, label: zone.replaceAll('_', ' '), offset: '', minutes: 0 })
    .sort((left, right) => left.minutes - right.minutes || left.label.localeCompare(right.label)), [current, today]);
  const device = timeZoneInfo(deviceTimeZone ?? 'UTC', today);
  const deviceLabel = 'Use device time zone';
  const term = query.trim().replaceAll('_', ' ').toLowerCase().replace(/^gmt/, 'utc');
  const tokens = term.split(/\s+/);
  const matches = text => tokens.every(token => text.toLowerCase().includes(token));
  const showDevice = matches(`${deviceLabel} ${device?.label ?? ''} ${device?.offset ?? ''}`);
  const added = selected && !options.some(option => option.zone === selected) ? timeZoneInfo(selected, today) : null;
  const searchable = added ? [added, ...options] : options;
  const visible = searchable.filter(({ label, offset }) => term === 'utc'
    ? offset === 'UTC'
    : matches(`${label} ${offset} ${offset.replace(/([+-])0/, '$1')}`));
  const typedZone = query.trim().replace(/\s+/g, '_');
  const canLookUp = /^[a-z][a-z0-9_+-]+(?:\/[a-z0-9_+-]+)*$/i.test(typedZone) &&
    !searchable.some(option => option.zone.toLowerCase() === typedZone.toLowerCase());
  const typed = canLookUp ? timeZoneInfo(typedZone, today) : null;

  return <WorkspaceDialog title="Choose time zone" description="Search by city, time zone ID, or current UTC offset." onClose={onClose}>
    {close => <div className="product-fields">
      <label>Search time zones<input type="search" value={query} maxLength={80} autoComplete="off"
        onChange={event => setQuery(event.target.value)} data-initial-focus /></label>
      <fieldset className="profile-timezone-options">
        <legend>Time zones</legend>
        {showDevice && <label className="profile-timezone-option">
          <input type="radio" name="timeZone" value="" checked={selected === ''} onChange={() => setSelected('')} />
          <span>{deviceLabel}{device && <small>{device.label}{device.offset !== device.label && ` · ${device.offset}`}</small>}</span>
        </label>}
        {[...(typed ? [typed] : []), ...visible].map(({ zone, label, offset }) => (
          <label className="profile-timezone-option" key={zone}>
            <input type="radio" name="timeZone" value={zone} checked={selected === zone} onChange={() => setSelected(zone)} />
            <span>{label}</span>
            {offset && offset !== label && <small>{offset}</small>}
          </label>
        ))}
        {!showDevice && !visible.length && !typed && <p className="product-field-hint" role="status">No matching time zones.</p>}
      </fieldset>
      <div className="product-actions">
        <ProductButton styleType="secondary" onClick={close}>Cancel</ProductButton>
        <ProductButton onClick={() => { onChoose(selected); close(); }}>Use time zone</ProductButton>
      </div>
    </div>}
  </WorkspaceDialog>;
}
