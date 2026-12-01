export default function IntegrationDeliverySwitch({ name, enabled, disabled, opensDialog = false, describedBy, onChange }) {
  return <label className="form-settings-switch form-integration-switch">
    <input type="checkbox" role="switch" aria-label={`Send submissions to ${name}`} checked={enabled}
      aria-haspopup={opensDialog ? 'dialog' : undefined} aria-describedby={describedBy} disabled={disabled} onChange={event => onChange(event.target.checked)} />
    <span>Send new submissions</span>
  </label>;
}
